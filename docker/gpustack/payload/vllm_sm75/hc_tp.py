"""hc_tp — 把复制的 HC 投影按 TP8 切分（纯追加、env 门控、关时零突变）。

接管接缝＝实例级 quant_method._gemm_impl（照 hc_gemv_next.install_hc_candidate 先例）。
install 期零 CUDA：只 wrap GatedResidual.__init__ 登记实例。
切分发生在模型级 process_weights_after_loading 钩子内（T6），即 capture_model 之前。
"""
import logging
import os

logger = logging.getLogger(__name__)

TARGET_CLASS_MODULE = "vllm.models.qwen4_exp.nvidia.hyperconnection"
TARGET_CLASS_NAME = "GatedResidual"

IDENTITY_SET = frozenset(
    {f"language_model.model.layers.{i}.{a}"
     for i in range(48) for a in ("attn_hyper_connection", "mlp_hyper_connection")}
    | {"language_model.model.hyper_connection_mixer"}
)

PENDING = []
_SHARDED_COMMITTED = False
_IRRECOVERABLE = False
_SHARD_INVOKED = False
_ORIG_INIT = None
_ORIG_POST_LOAD = {}
_HOOK_ATTACHED = False      # ★C11/C13：T6 使用，在此统一初始化避免 NameError
_LAST_STATS = None          # ★C11：模块级初始化（v2 只在函数内赋值且缺 global ⇒ 恒 None）
_ORIG_SLEEP = []            # ★C16：sleep 哨兵的还原记录（uninstall 须一并还原）


def last_stats():
    """★C11／W6：切分统计访问器（v2 注记要求但无代码块，此处补齐）。"""
    return _LAST_STATS


def eligible(name, mod, tp_size, capability, dtype, batch_invariant):
    """正向枚举身份 ＋ 逐项守卫；任一不满足即不切分，保持原复制模块。"""
    if name not in IDENTITY_SET:
        return False
    if tp_size != 8 or capability != (7, 5) or dtype != "float16":
        return False
    if batch_invariant:
        return False
    return True


def install():
    """幂等；只登记，不改行为、不分配显存、不建 CUDA 上下文。"""
    global _ORIG_INIT
    import importlib

    from vllm import envs

    if envs.VLLM_BATCH_INVARIANT:
        raise RuntimeError(
            "hc_tp: VLLM_BATCH_INVARIANT bypasses _gemm_impl (linear.py:234-237); "
            "sharded weights would be computed without collectives. Refusing."
        )
    mod = importlib.import_module(TARGET_CLASS_MODULE)
    cls = getattr(mod, TARGET_CLASS_NAME)
    if getattr(cls, "_sm75_hc_tp_patched", False):
        return
    _ORIG_INIT = cls.__init__

    def patched_init(self, *a, **kw):
        _ORIG_INIT(self, *a, **kw)   # 原实现（含末尾 install_hc_candidate）先跑完
        PENDING.append(self)
        _attach_model_hook_once()      # ★T6 追加：首次登记时挂模型钩子

    cls.__init__ = patched_init
    cls._sm75_hc_tp_patched = True
    logger.info("hc_tp: registered GatedResidual.__init__ (no CUDA work at install time)")


def uninstall():
    """运行态一律拒绝：完整份已在阶段C 释放，还原原 forward 会静默算错。"""
    if _SHARDED_COMMITTED or _IRRECOVERABLE:
        raise RuntimeError(
            "hc_tp: uninstall refused at runtime — full weights were released or "
            "rollback left the process untrustworthy; restoring the original "
            "forward would silently compute on 1/8 shards. "
            "Stop the instance and roll back via env/image instead."
        )
    global _ORIG_INIT
    import importlib
    mod = importlib.import_module(TARGET_CLASS_MODULE)
    cls = getattr(mod, TARGET_CLASS_NAME)
    if _ORIG_INIT is not None:
        cls.__init__ = _ORIG_INIT
        _ORIG_INIT = None
    if hasattr(cls, "_sm75_hc_tp_patched"):
        delattr(cls, "_sm75_hc_tp_patched")
    for mcls, orig in list(_ORIG_POST_LOAD.items()):
        if orig is None:
            if hasattr(mcls, "process_weights_after_loading"):
                delattr(mcls, "process_weights_after_loading")
        else:
            mcls.process_weights_after_loading = orig
        if hasattr(mcls, "_sm75_hc_tp_hooked"):
            delattr(mcls, "_sm75_hc_tp_hooked")
    _ORIG_POST_LOAD.clear()
    PENDING.clear()
    # ★C13：模块级旗标也须清，否则卸载再安装后 _attach_model_hook_once 早退、
    # 模型钩子永不重挂 ⇒ 旗标开而零切分的静默空转；_SHARD_INVOKED 不清则误拒首次切分。
    # ★D15：_ORIG_SLEEP 并入本 global 声明，还原 sleep 哨兵（947 注释承诺「uninstall 须一并还原」）。
    global _HOOK_ATTACHED, _SHARD_INVOKED, _LAST_STATS, _ORIG_SLEEP
    _HOOK_ATTACHED = False
    _SHARD_INVOKED = False
    _LAST_STATS = None
    # ★D15：把 Worker.sleep 换回原实现、清 _sm75_hc_tp_sleep_blocked、清 _ORIG_SLEEP，
    #   否则卸载再装后 sleep 拒绝态语义漂移。运行态（已提交）uninstall 先拒绝，不到这里。
    for wcls, orig_sleep in list(_ORIG_SLEEP):
        wcls.sleep = orig_sleep
        if hasattr(wcls, "_sm75_hc_tp_sleep_blocked"):
            delattr(wcls, "_sm75_hc_tp_sleep_blocked")
    _ORIG_SLEEP.clear()


def shard_all(mods, rank, tp, takeover, sentinel):
    """三阶段：A 建全部分片（完整份全保留）→ B 原子提交 → C 全部成功后才释放。

    mods: [(name, GatedResidual 实例)]，须已过 eligible 与 census 门。
    takeover(lin, attr, rank, tp) -> restore_callable：安装 _gemm_impl 接管（T5 产出，注入）。
    sentinel(lin) -> restore_callable：安装 reload 拒绝哨兵（T6 产出，注入）。
    ★C20：两者均返回还原函数，供 LIFO 回滚调用；返回 None 会导致哨兵与接管不被还原。
    ★依赖注入而非自行 import：让三阶段逻辑可在 CPU 上用假对象完整测试。
    """
    import torch
    from . import hc_tp_shard

    def used():
        free, total = torch.cuda.mem_get_info()
        return total - free, total

    u_before, driver_total = used()
    plan = []
    # ★C3 修法：完整份的字节数与 data_ptr 必须在 B 之前做「值快照」。
    # B 用 param.data=new 原地换外壳后，外壳的 numel/data_ptr 已变成分片，
    # 若 C 阶段再从外壳读就会得到 freed=0、old_ptrs=分片指针 ⇒ 切分恒败。
    full_snapshot = []
    # ---- A：只构建，完整份一个都不动 ----
    for name, mo in mods:
        for attr in hc_tp_shard.SPLIT_DIM:
            lin = getattr(mo, attr, None)
            if lin is None:
                continue
            w = lin.weight
            full_snapshot.append((w.numel() * w.element_size(), w.data_ptr(),
                                  w.untyped_storage().data_ptr()))
            new = hc_tp_shard.slice_weight(w, attr, rank, tp)
            plan.append((lin, attr, w, new))
    assert len(full_snapshot) == len(plan)
    # ★B15：提交前一次性断言参数外壳类型（不得用新建 nn.Parameter 替换）
    from vllm.model_executor.parameter import ModelWeightParameter
    for lin, attr, old, new in plan:
        if not isinstance(old, ModelWeightParameter):
            raise RuntimeError(
                f"hc_tp: {attr} weight is {type(old).__name__}, expected "
                "ModelWeightParameter (shell must be preserved)"
            )
    torch.cuda.synchronize()
    u_a, _ = used()
    inc_mi = (u_a - u_before) / 1048576.0
    if inc_mi > hc_tp_shard.SAFETY_BOUND_MI:
        raise RuntimeError(
            f"hc_tp: phase A increment {inc_mi:.2f} MiB exceeds hard bound "
            f"{hc_tp_shard.SAFETY_BOUND_MI} MiB; aborting before any commit"
        )
    if inc_mi > hc_tp_shard.INCREMENT_BUDGET_MI:
        logger.warning(
            "hc_tp: phase A increment %.2f MiB exceeds measured budget %d MiB "
            "(headroom %d MiB); proceeding but record this in the run report",
            inc_mi, hc_tp_shard.INCREMENT_BUDGET_MI, hc_tp_shard.HEADROOM_MI)
    # ---- B：原子提交；★旗标在 B 的第一步就置真（修 B7）----
    global _SHARDED_COMMITTED, _IRRECOVERABLE
    _SHARDED_COMMITTED = True
    done = []
    try:
        for lin, attr, old, new in plan:
            # ★先压栈再动手：任一步抛错时本条目已在栈上，可被 LIFO 还原
            e = {"lin": lin, "attr": attr, "old": old, "old_data": old.data,
                 "committed": False, "restore_s": None, "restore_t": None}
            done.append(e)
            old.data = new                      # ★保留 ModelWeightParameter 外壳（修 B15）
            e["committed"] = True
            lin.update_param_tp_status()        # E20 官方要求
            e["restore_s"] = sentinel(lin)      # reload 拒绝哨兵（T6），返回还原函数
            e["restore_t"] = takeover(lin, attr, rank, tp)   # _gemm_impl 接管（T5）
        torch.cuda.synchronize()
    except Exception:
        try:
            for e in reversed(done):
                if e["restore_t"] is not None:
                    e["restore_t"]()
                if e["restore_s"] is not None:
                    e["restore_s"]()
                if e["committed"]:
                    e["old"].data = e["old_data"]
                    e["lin"].update_param_tp_status()
            for e in done:
                # ★C10：外壳 is 在 param.data 方案下恒真（装饰性），真判据是 data 引用
                assert e["lin"].weight is e["old"]   # ★D1：外壳 is 须用 lin.weight（lin 是 Linear 子模块、attr 是父 GatedResidual 级名，getattr(lin,attr) 必 AttributeError 误判不可恢复）
                if e["committed"]:
                    assert e["old"].data is e["old_data"], \
                        "还原须把 data 引用换回原张量，不是等值新对象"
            _SHARDED_COMMITTED = False
        except Exception:
            _IRRECOVERABLE = True
            raise RuntimeError(
                "hc_tp: rollback failed — process state untrustworthy, refusing to serve"
            )
        raise
    u_b, _ = used()
    # ---- C：全部提交成功后才释放完整份 ----
    n_tensors = len(plan)
    # ★C3：用 A 阶段的值快照算，不从已换 data 的外壳读
    freed = sum(fb - n.numel() * n.element_size()
                for (fb, _, _), (_, _, _, n) in zip(full_snapshot, plan))
    old_ptrs = {ptr for _, ptr, _ in full_snapshot}
    # ★修批（裁甲）：holder 判据增 **storage 身份**——原仅比 data_ptr，对「偏移≠0 之视图」
    #   （rank≠0 的 dim0 行切片）ptr 不同却仍钉住原全量 storage⇒漏检⇒守卫放行但解析节省未实现。
    #   比 storage 身份可抓所有 rank 之视图钉住（CPU 微验证已证 rank1/7 shared_storage=True 而 ptr_eq=False）。
    old_storages = {sp for _, _, sp in full_snapshot}
    del plan, done, full_snapshot
    torch.cuda.synchronize()
    torch.cuda.empty_cache()
    torch.cuda.synchronize()
    u_c, _ = used()

    def _pins_old(v):
        """是否仍钉住原全量份：指针相同**或** storage 相同（后者抓偏移≠0 之视图）。"""
        return v.data_ptr() in old_ptrs or v.untyped_storage().data_ptr() in old_storages

    holders = []
    for name, mo in mods:
        stack = [(name, mo)]
        while stack:
            nm, cur = stack.pop()
            for bucket in ("_parameters", "_buffers"):
                for k, v in (getattr(cur, bucket, None) or {}).items():
                    if v is not None and _pins_old(v):
                        holders.append(f"{nm}.{bucket}:{k}")
            for k, v in vars(cur).items():
                if torch.is_tensor(v) and _pins_old(v):
                    holders.append(f"{nm}.attr:{k}")
            for k, sub in (getattr(cur, "_modules", None) or {}).items():
                if sub is not None:
                    stack.append((nm + "." + k, sub))
    if holders:
        raise RuntimeError(
            f"hc_tp: full weights still held at {holders[:8]}; refusing to serve "
            "(analytic saving would not be realised)"
        )
    if freed != hc_tp_shard.ANALYTIC_SAVING_B:
        raise RuntimeError(
            f"hc_tp: analytic freed {freed} B != locked {hc_tp_shard.ANALYTIC_SAVING_B} B"
        )
    return {
        "rank": rank, "tp": tp, "n_modules": len(mods), "n_tensors": n_tensors,
        "driver_total": driver_total,
        "driver_used_before": u_before, "driver_used_afterA": u_a,
        "driver_used_afterB": u_b, "driver_used_afterC": u_c,
        "increment_A_bytes": u_a - u_before,
        "net_saving_bytes": u_before - u_c,
        "analytic_freed_bytes": freed,
        "old_weight_holders": holders,
        "saving_gap_bytes": freed - (u_before - u_c),
    }


MODEL_CLASSES = (
    ("vllm.models.qwen4_exp.nvidia.model", "Qwen4ExpForConditionalGeneration"),
    ("vllm.models.qwen4_exp.nvidia.model", "Qwen4ExpForCausalLM"),
)
_HOOK_ATTACHED = False


def _attach_model_hook_once():
    """首次登记时挂模型级 post-load 钩子。此时模型类必然已 import ⇒ 零 import 成本、零 CUDA。"""
    global _HOOK_ATTACHED
    if _HOOK_ATTACHED:
        return
    import sys

    for mod_name, cls_name in MODEL_CLASSES:
        mod = sys.modules.get(mod_name)
        if mod is None:
            raise RuntimeError(f"hc_tp: model module {mod_name} not imported yet")
        cls = getattr(mod, cls_name, None)
        if cls is None:
            raise RuntimeError(f"hc_tp: model class {cls_name} not found")
        if getattr(cls, "_sm75_hc_tp_hooked", False):
            continue
        orig = getattr(cls, "process_weights_after_loading", None)
        _ORIG_POST_LOAD[cls] = orig

        def make_hook(orig_fn):
            def _post_load_hook(self):
                if orig_fn is not None:
                    orig_fn(self)
                _run_sharding(self)
            return _post_load_hook

        cls.process_weights_after_loading = make_hook(orig)
        cls._sm75_hc_tp_hooked = True
    _HOOK_ATTACHED = True
    logger.info("hc_tp: attached model-level process_weights_after_loading hook")


def _assert_before_capture():
    """结构保证（LOADER-UTILS:158 早于 WORKER:816）＋ 一次性旗标 ＋ 真·捕获进行中探测。

    ★C1 修法（v2 在此处读反了语义，会使 flag on 恒拒起服）：
    实读 monitor.py:87 `cudagraph_capturing_enabled: bool = True` —— 初值 True，
    语义是「**允许**捕获」（validate_cudagraph_capturing_enabled 在 **False** 时才抛错，
    注释明写 should be called before any cudagraph capturing）。
    post-load 切分发生在首次捕获**之前**，旗标仍为初值 True ⇒ 用它当「捕获进行中」门会恒拒。
    **也不得在切分后把它置 False**：那会破坏上游语义，使后续合法捕获被 validate 拒绝。
    ⇒ 该旗标从本门**移除**；「捕获进行中」只用 torch.cuda.is_current_stream_capturing()。
    """
    import torch

    if _SHARD_INVOKED:
        raise RuntimeError("hc_tp: sharding already invoked once; refusing re-entry")
    if torch.cuda.is_current_stream_capturing():
        raise RuntimeError("hc_tp: refusing to shard during CUDA graph capture")


def _assert_compatible_loading_path():
    """★C16／delta v2 E12：与切分不兼容的加载/休眠路径须运行时拒绝（不是只写禁止字符串）。

    G-4：weight-cache IPC loader 会跳过 tensor transforms（utils.py:113-120），
         与「我方在 post-load 切分」不兼容 ⇒ 启用即拒。
    G-3：sleep(level=1) 若保存/恢复权重，则 wake 后须 reload，而 reload 已被哨兵拒 ⇒
         该场景存在时须直接拒 sleep（由 install_sleep_sentinel 装）。
    ★即使 T0 判定「当前不存在该场景」，检查代码仍须保留（防上游将来启用），
      负控用 monkeypatch 构造条件 ⇒ 断言 raise。
    """
    from vllm.model_executor.model_loader.utils import is_weights_pre_processed

    if is_weights_pre_processed():
        raise RuntimeError(
            "hc_tp: weight-cache IPC loader is active (pre-processed weights); "
            "it skips the post-load hook path this item relies on. Refusing."
        )


def install_sleep_sentinel():
    """G-3 判定「suspend 保存权重」时须装：wrap gpu_worker.sleep，被调即 raise。

    ★实现者须先由 T0 的 G-3 实读判定决定是否调用本函数；
      判定为「不保存权重」时不装（避免无谓侵入），但本函数与负控仍须存在以备上游变更。
    """
    from vllm.v1.worker.gpu_worker import Worker

    if getattr(Worker, "_sm75_hc_tp_sleep_blocked", False):
        return
    orig_sleep = Worker.sleep

    def refuse_sleep(self, *a, **kw):
        raise RuntimeError(
            "hc_tp: sleep is forbidden after sharding (weights would need a reload "
            "that the sentinels reject); stop the instance and roll back via env/image"
        )

    Worker.sleep = refuse_sleep
    Worker._sm75_hc_tp_sleep_blocked = True
    _ORIG_SLEEP.append((Worker, orig_sleep))


def _check_census(mods):
    names = {n for n, _ in mods}
    if not mods:
        raise RuntimeError("hc_tp: census empty — refusing to start with flag on")
    if names != IDENTITY_SET:
        missing = sorted(IDENTITY_SET - names)[:8]
        extra = sorted(names - IDENTITY_SET)[:8]
        raise RuntimeError(
            f"hc_tp: census mismatch ({len(names)} of {len(IDENTITY_SET)}); "
            f"missing={missing} extra={extra}; refusing partial sharding"
        )
    if len(PENDING) < len(IDENTITY_SET):
        raise RuntimeError(
            f"hc_tp: registered {len(PENDING)} instances < {len(IDENTITY_SET)} identities"
        )


def install_reload_sentinel(lin):
    """B5：把 weight_loader 与 load_*_weight 方法族换成被调用即抛错的哨兵（不依赖 assert）。"""
    param = lin.weight
    orig_loader = getattr(param, "weight_loader", None)
    # ★D30：实读 parameter.py 确认 load 方法族为四名（load_replicated_weight 全文不存在，
    #   旧列五名属取证不精；getattr 取不到本会跳过，无害但须诚实改四名）。
    names = ("load_column_parallel_weight", "load_merged_column_weight",
             "load_row_parallel_weight", "load_qkv_weight")
    orig_methods = {n: getattr(param, n, None) for n in names}

    def refuse(*a, **kw):
        raise RuntimeError(
            "hc_tp: weight reload / RL weight-refit is forbidden after sharding "
            "(loaders narrow by full-tensor offsets); roll back via env/image instead"
        )

    param.weight_loader = refuse
    for n in names:
        if orig_methods[n] is not None:
            setattr(param, n, refuse)

    def restore():
        # ★C15：原本无 weight_loader 时须删除哨兵，否则还原后 refuse 残留
        #   （★D29：按函数锚＝BasevLLMParameter.weight_loader deleter，置 _weight_loader=None；
        #    实读在 parameter.py:84-86，setter 80-82，旧引 83-84 漂移）
        if orig_loader is not None:
            param.weight_loader = orig_loader
        else:
            if hasattr(param, "weight_loader"):
                del param.weight_loader
        for n, f in orig_methods.items():
            if f is not None:
                setattr(param, n, f)
            elif hasattr(param, n):
                delattr(param, n)      # 原本无该方法（继承而来）⇒ 删实例属性恢复继承

    return restore


def _run_sharding(model):
    """模型级 post-load 钩子体：census → 三阶段 → 解析省恰等。"""
    import torch
    from vllm.models.qwen4_exp.nvidia.hyperconnection import GatedResidual

    from . import hc_tp_kernels

    global _SHARD_INVOKED, _LAST_STATS      # ★C11：缺 _LAST_STATS 会使其成为局部变量
    _assert_before_capture()
    _assert_compatible_loading_path()       # ★C16／delta v2 E12：G-3/G-4 运行时拒绝
    _SHARD_INVOKED = True
    tp = torch.distributed.get_world_size()
    rank = torch.distributed.get_rank()
    cap = torch.cuda.get_device_capability()
    dtype = str(model.config.dtype).replace("torch.", "")
    from vllm import envs
    bi = bool(envs.VLLM_BATCH_INVARIANT)
    mods = [(n, m) for n, m in model.named_modules()
            if isinstance(m, GatedResidual) and eligible(n, m, tp, cap, dtype, bi)]
    _check_census(mods)
    stats = shard_all(mods, rank, tp, hc_tp_kernels.takeover, install_reload_sentinel)
    # ★D16/delta v2 E12：切分成功后装 sleep 拒绝哨兵（生产调用点，闭合「有产出无消费跳」）。
    #   理由：完整份已在 C 阶段释放，sleep→wake 须 reload 而 reload 已被哨兵拒 ⇒ sleep 后无法恢复权重。
    #   G-3 判 ok=false（suspend 保存权重）时此为强制；ok=true 时 wake 仍须 reload ⇒ 同样拒（fail-closed 兜底）。
    #   仅在 flag on 且切分成功路径装；关时 _run_sharding 不跑 ⇒ 零侵入。uninstall 还原（D15）。
    install_sleep_sentinel()
    logger.info(
        "hc_tp: sharded %d modules / %d tensors; analytic freed %d B (claimable %.4f GiB); "
        "driver net %d B (gap %d B — do NOT claim the driver number)",
        stats["n_modules"], stats["n_tensors"], stats["analytic_freed_bytes"],
        stats["analytic_freed_bytes"] / 1073741824.0,
        stats["net_saving_bytes"], stats["saving_gap_bytes"])
    if abs(stats["saving_gap_bytes"]) > 0.05 * stats["analytic_freed_bytes"]:
        logger.warning("hc_tp: driver saving differs from analytic by >5%% (gate 5)")
    _LAST_STATS = stats
