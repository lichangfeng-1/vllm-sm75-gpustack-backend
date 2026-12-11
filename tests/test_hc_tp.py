"""P1 hc_tp 单测。CPU 可跑部分不加标记；需真机 8-rank 或镜像内真 vllm 的加 @pytest.mark.gpu8。"""
import os
_ARCHIVE_ROOT = os.environ.get("SM75_ARCHIVE_ROOT", "/nonexistent-archive（设置 SM75_ARCHIVE_ROOT 以运行内部治理件）")
import json
import pathlib

import pytest

torch = pytest.importorskip("torch")

ROOT = pathlib.Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "vllm_sm75" / "manifest.json"
UPSTREAM_GATES = ("G-1", "G-2", "G-3", "G-4", "G-5", "G-6", "G-7")


def test_upstream_gate_ids_are_exactly_seven():
    from tools import hc_tp_verify_upstream as v
    assert tuple(v.GATE_IDS) == UPSTREAM_GATES


def _manifest():
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def _baseline_manifest():
    """★C6 修法：权威基线＝T1 Step5 落盘的 manifest-before 件，**不依赖 git 历史位置**。

    v2 用 `git show HEAD~1:` ⇒ T2 提交后 HEAD~1 变成已追加 hc_tp 的 T1 提交，
    「恰追加一键」断言恒假，使 T3/T4/T6 的「全 PASS」门不可达。
    改由环境变量 HC_TP_BASELINE_MANIFEST 指定，或自动取最新一件基线。
    """
    import os
    env = os.environ.get("HC_TP_BASELINE_MANIFEST")
    if env:
        return json.loads(pathlib.Path(env).read_text(encoding="utf-8"))
    # ★D19：按「日期目录＋版本号整数」自然序选取，不用字典序 sorted()[-1]
    #   （-v10 字典序排在 -v2 之前会取错基线；跨日期目录混排同病）。
    import re

    def _ver(p):
        m = re.search(r"-v(\d+)\.json$", p.name)
        return int(m.group(1)) if m else -1

    cands = sorted(
        pathlib.Path(_ARCHIVE_ROOT).glob("*-P1实现/manifest-before-*-v*.json"),
        key=lambda p: (p.parent.name, _ver(p)))
    if not cands:
        pytest.skip("基线件未落盘：须先跑 T1 Step5")
    return json.loads(cands[-1].read_text(encoding="utf-8"))


def test_manifest_appends_hc_tp_without_touching_existing_keys():
    """B13：不得硬编码 10/11/12；既有键数与键序从落盘基线现读派生。"""
    b = _baseline_manifest()
    a = _manifest()
    assert len(a["items"]) == len(b["items"]) + 1, "必须恰好追加一键"
    assert list(a["items"])[:len(b["items"])] == list(b["items"]), "既有键序被改动"
    assert list(a["items"])[-1] == "hc_tp", "hc_tp 必须追加在末尾"
    for k in b["items"]:
        assert a["items"][k] == b["items"][k], f"既有键 {k} 的值被改动"
    assert a["auto_enabled"] == b["auto_enabled"], "hc_tp 不得进 auto_enabled"
    assert a["verified_items"] == b["verified_items"], "hc_tp 不得进 verified_items（O3）"
    for k in b:
        if k != "items":
            assert a[k] == b[k], f"顶层键 {k} 被改动"
    hc = a["items"]["hc_tp"]
    assert set(hc) == {"default", "status", "note", "l4_gain_pct"}
    assert hc["default"] == "off"
    assert hc["status"] == "implemented_pending_gate", "B3：不得用 not implemented（会被 _SKIP）"
    assert hc["l4_gain_pct"] is None


def test_hc_tp_status_not_in_skip():
    """B3 负控①：status 不得落在 registry._SKIP。"""
    from vllm_sm75 import registry
    assert _manifest()["items"]["hc_tp"]["status"] not in registry._SKIP


def test_installable_contains_hc_tp_only_when_flag_on(monkeypatch):
    """B3 负控②③：开时入选、auto 时不入选。"""
    import vllm_sm75
    from vllm_sm75 import registry
    monkeypatch.setattr(vllm_sm75, "_capability_ok", lambda: True)
    monkeypatch.setenv("VLLM_SM75_OPT", "1")
    monkeypatch.setenv("VLLM_SM75_HC_TP", "1")
    assert "hc_tp" in registry.installable(vllm_sm75.enabled)
    monkeypatch.setenv("VLLM_SM75_HC_TP", "auto")
    assert "hc_tp" not in registry.installable(vllm_sm75.enabled)


def test_off_state_does_not_import_item(monkeypatch):
    """B3 负控④：关时 install() 不得 import hc_tp。"""
    import sys
    import vllm_sm75
    monkeypatch.setattr(vllm_sm75, "_INSTALLED", False)
    monkeypatch.setattr(vllm_sm75, "_capability_ok", lambda: True)
    monkeypatch.setenv("VLLM_SM75_OPT", "1")
    monkeypatch.setenv("VLLM_SM75_HC_TP", "auto")
    sys.modules.pop("vllm_sm75.hc_tp", None)
    vllm_sm75.install()
    assert "vllm_sm75.hc_tp" not in sys.modules


def _reset_gate(monkeypatch, hc_tp_flag):
    import vllm_sm75
    monkeypatch.setattr(vllm_sm75, "_INSTALLED", False)
    monkeypatch.setattr(vllm_sm75, "_capability_ok", lambda: True)
    monkeypatch.setenv("VLLM_SM75_OPT", "1")
    monkeypatch.setenv("VLLM_SM75_HC_TP", hc_tp_flag)
    return vllm_sm75


def test_hc_tp_install_failure_aborts_startup(monkeypatch):
    """N6：半安装态＝分片权重＋原 forward＝静默算错，必须拒绝起服。"""
    from vllm_sm75 import registry
    v = _reset_gate(monkeypatch, "1")
    monkeypatch.setattr(registry, "install_all", lambda fn, importer=None: ["hc_tp"])
    with pytest.raises(RuntimeError, match="hc_tp install failed"):
        v.install()


def test_post_load_sharding_exception_propagates_to_refuse_startup(monkeypatch):
    """★C2：切分期失败的真实 fail-closed 路径＝异常经**无守卫**的官方钩子上抛，拒起服。

    模拟 base_loader.load_model 三步 ＋ utils.py:156-158 的钩子调用（均无 try），
    断言 _run_sharding 抛错会一路传播出 load_model，而不是被吞掉继续起服。
    ★取代 v2 的「install 期读 _IRRECOVERABLE」装饰测试（那是生产不可达态）。
    """
    from vllm_sm75 import hc_tp

    def boom(model):
        raise RuntimeError(
            "hc_tp: rollback failed — process state untrustworthy, refusing to serve")

    monkeypatch.setattr(hc_tp, "_run_sharding", boom)

    class FakeModel:
        def process_weights_after_loading(self):
            hc_tp._run_sharding(self)            # 钩子体，无 try

    def fake_load_model(model):
        model.process_weights_after_loading()    # utils.py:158，无守卫
        return model                             # base_loader.py:93

    with pytest.raises(RuntimeError, match="untrustworthy"):
        fake_load_model(FakeModel())


def test_irrecoverable_flag_still_refuses_uninstall():
    """C2：_IRRECOVERABLE 降级为状态标记后，仍须使 uninstall 拒绝（不是被删掉）。"""
    from vllm_sm75 import hc_tp
    hc_tp._IRRECOVERABLE = True
    try:
        with pytest.raises(RuntimeError, match="untrustworthy"):
            hc_tp.uninstall()
    finally:
        hc_tp._IRRECOVERABLE = False


def test_other_item_failure_still_does_not_abort(monkeypatch):
    """既有行为不得被改变：其它 item 失败仍只告警、继续起服。"""
    from vllm_sm75 import registry
    v = _reset_gate(monkeypatch, "0")
    monkeypatch.setattr(registry, "install_all", lambda fn, importer=None: ["gemv_m1"])
    v.install()


def test_hc_tp_success_does_not_abort(monkeypatch):
    from vllm_sm75 import registry
    v = _reset_gate(monkeypatch, "1")
    monkeypatch.setattr(registry, "install_all", lambda fn, importer=None: [])
    v.install()


IDENTITY = (
    {f"language_model.model.layers.{i}.{a}"
     for i in range(48) for a in ("attn_hyper_connection", "mlp_hyper_connection")}
    | {"language_model.model.hyper_connection_mixer"}
)


def test_identity_set_is_exactly_97_measured_names():
    from vllm_sm75 import hc_tp
    assert hc_tp.IDENTITY_SET == frozenset(IDENTITY)
    assert len(hc_tp.IDENTITY_SET) == 97


@pytest.mark.parametrize("kw", [
    {"tp_size": 4}, {"tp_size": 16}, {"capability": (8, 0)},
    {"dtype": "bfloat16"}, {"batch_invariant": True},
])
def test_guard_rejects_each_condition(kw):
    from vllm_sm75 import hc_tp
    base = dict(name="language_model.model.layers.0.attn_hyper_connection",
                mod=None, tp_size=8, capability=(7, 5), dtype="float16",
                batch_invariant=False)
    base.update(kw)
    assert hc_tp.eligible(**base) is False


def test_guard_rejects_non_enumerated_identity():
    """N11：未普查到、形状恰匹配的分支实例不得被切（正向枚举，不靠黑名单）。"""
    from vllm_sm75 import hc_tp
    for n in ("language_model.model.layers.48.attn_hyper_connection",
              "mtp.layers.0.attn_hyper_connection",
              "language_model.model.layers.0.attn_hyper_connection.extra"):
        assert hc_tp.eligible(n, None, 8, (7, 5), "float16", False) is False


def test_patched_class_is_nvidia_variant():
    """E34：同名两处定义，须钉全限定名，common 变体不得被 wrap。"""
    from vllm_sm75 import hc_tp
    assert hc_tp.TARGET_CLASS_MODULE == "vllm.models.qwen4_exp.nvidia.hyperconnection"
    assert hc_tp.TARGET_CLASS_NAME == "GatedResidual"


def test_uninstall_refuses_at_runtime():
    from vllm_sm75 import hc_tp
    hc_tp._SHARDED_COMMITTED = True
    try:
        with pytest.raises(RuntimeError, match="runtime"):
            hc_tp.uninstall()
    finally:
        hc_tp._SHARDED_COMMITTED = False


def test_uninstall_refuses_when_irrecoverable():
    from vllm_sm75 import hc_tp
    hc_tp._IRRECOVERABLE = True
    try:
        with pytest.raises(RuntimeError, match="untrustworthy"):
            hc_tp.uninstall()
    finally:
        hc_tp._IRRECOVERABLE = False


def test_uninstall_restores_sleep_sentinel(monkeypatch):
    """★D15：uninstall 须还原 _ORIG_SLEEP（947 注释承诺），否则卸载再装 sleep 拒绝态漂移。

    构造未提交态（_SHARDED_COMMITTED=False）＋已装 sleep 哨兵 ⇒ uninstall 允许且须还原 sleep。
    """
    import sys
    import types
    from vllm_sm75 import hc_tp
    fake_worker_mod = types.ModuleType("vllm.v1.worker.gpu_worker")

    class Worker:
        def sleep(self, level=1):
            return "slept"

    fake_worker_mod.Worker = Worker
    monkeypatch.setitem(sys.modules, "vllm.v1.worker.gpu_worker", fake_worker_mod)
    fake_hc_mod = types.ModuleType(hc_tp.TARGET_CLASS_MODULE)

    class GR:
        pass

    fake_hc_mod.GatedResidual = GR
    monkeypatch.setitem(sys.modules, hc_tp.TARGET_CLASS_MODULE, fake_hc_mod)
    hc_tp._ORIG_SLEEP.clear()
    hc_tp._SHARDED_COMMITTED = False
    hc_tp._IRRECOVERABLE = False
    hc_tp.install_sleep_sentinel()
    assert Worker._sm75_hc_tp_sleep_blocked is True
    hc_tp.uninstall()                          # 未提交态允许卸载
    assert Worker().sleep(1) == "slept", "sleep 须还原原行为"
    assert not hasattr(Worker, "_sm75_hc_tp_sleep_blocked")
    assert hc_tp._ORIG_SLEEP == []


@pytest.mark.gpu8
def test_install_touches_no_cuda(monkeypatch):
    """install 期零 CUDA（gemv_m1.py:14-18 记载的 ~2 GiB 教训）。"""
    import torch
    from vllm_sm75 import hc_tp

    def boom(*a, **kw):
        raise AssertionError("install 期不得触碰 CUDA")

    for n in ("init", "is_available", "get_device_capability", "mem_get_info",
              "synchronize", "empty_cache"):
        monkeypatch.setattr(torch.cuda, n, boom, raising=False)
    monkeypatch.setattr(hc_tp, "_ORIG_INIT", None)
    hc_tp.install()


def test_model_hook_attached_to_both_classes(monkeypatch):
    """B2：钩子须真的挂到模型类上，且两个类都挂。"""
    import sys, types
    from vllm_sm75 import hc_tp
    fake_mod = types.ModuleType("vllm.models.qwen4_exp.nvidia.model")

    class A:
        pass

    class B:
        pass

    fake_mod.Qwen4ExpForConditionalGeneration = A
    fake_mod.Qwen4ExpForCausalLM = B
    monkeypatch.setitem(sys.modules, "vllm.models.qwen4_exp.nvidia.model", fake_mod)
    hc_tp._ORIG_POST_LOAD.clear()
    hc_tp._attach_model_hook_once()
    assert hasattr(A, "process_weights_after_loading")
    assert hasattr(B, "process_weights_after_loading")
    assert A._sm75_hc_tp_hooked is True
    hc_tp._attach_model_hook_once()          # 幂等
    assert hc_tp._ORIG_POST_LOAD[A] is None  # 原本无该方法 ⇒ 记录 None


def test_model_hook_wraps_existing_method(monkeypatch):
    """G-2 若发现已有该方法 ⇒ wrap 保留原实现，不得覆盖。"""
    import sys, types
    from vllm_sm75 import hc_tp
    fake_mod = types.ModuleType("vllm.models.qwen4_exp.nvidia.model")
    calls = []

    class A:
        def process_weights_after_loading(self):
            calls.append("orig")

    fake_mod.Qwen4ExpForConditionalGeneration = A
    fake_mod.Qwen4ExpForCausalLM = A
    monkeypatch.setitem(sys.modules, "vllm.models.qwen4_exp.nvidia.model", fake_mod)
    hc_tp._ORIG_POST_LOAD.clear()
    hc_tp._HOOK_ATTACHED = False        # ★C12：前一条测试已置 True，不重置则本测试恒红
    hc_tp._attach_model_hook_once()
    monkeypatch.setattr(hc_tp, "_run_sharding", lambda self: calls.append("shard"))
    A().process_weights_after_loading()
    assert calls == ["orig", "shard"]
    hc_tp._HOOK_ATTACHED = False        # 收尾复位，避免污染后续测试


def test_second_shard_invocation_raises(monkeypatch):
    """B4：一次性单调旗标。"""
    from vllm_sm75 import hc_tp
    monkeypatch.setattr(hc_tp, "_SHARD_INVOKED", True)
    with pytest.raises(RuntimeError, match="already"):
        hc_tp._assert_before_capture()
    hc_tp._SHARD_INVOKED = False


@pytest.mark.gpu8
def test_monitor_flag_true_does_not_block(monkeypatch):
    """★C1 正控：monitor 旗标初值 True（＝允许捕获）时，合法切分时点须**放行**。

    v2 把该旗标误当「捕获进行中」探测器 ⇒ 对一切合法切分恒拒。本正控钉住语义防回归。
    """
    import torch
    from vllm.compilation import monitor
    from vllm_sm75 import hc_tp
    monkeypatch.setattr(monitor, "cudagraph_capturing_enabled", True, raising=False)
    monkeypatch.setattr(torch.cuda, "is_current_stream_capturing", lambda: False)
    monkeypatch.setattr(hc_tp, "_SHARD_INVOKED", False)
    hc_tp._assert_before_capture()          # 不得抛


def test_refuses_when_stream_is_capturing(monkeypatch):
    """C1 负控：真·捕获进行中（官方 API）须拒。"""
    import torch
    from vllm_sm75 import hc_tp
    monkeypatch.setattr(hc_tp, "_SHARD_INVOKED", False)
    monkeypatch.setattr(torch.cuda, "is_current_stream_capturing", lambda: True)
    with pytest.raises(RuntimeError, match="capture"):
        hc_tp._assert_before_capture()


def test_hook_fires_at_post_load_step_not_capture(monkeypatch):
    """★C21 正控：切分须发生在 loader 第三步（process_weights_after_loading），且非捕获中。

    模拟 base_loader.py:68/75/91 的三步时序 ＋ utils.py:156-158 的官方钩子调用。
    ★覆盖边界（诚实标注）：本测试验「钩子体在第三步被调时门放行」；
    「vLLM 真的在第三步调钩子」由源码结构（E16/E17/E18）＋ T0 的 G-1 镜像对拍覆盖，
    不由本 CPU 测试证明。
    """
    import torch
    from vllm_sm75 import hc_tp
    steps, fired = [], {}

    def fake_shard(model):
        fired["steps"] = list(steps)
        fired["capturing"] = torch.cuda.is_current_stream_capturing()

    monkeypatch.setattr(hc_tp, "_run_sharding", fake_shard)
    monkeypatch.setattr(torch.cuda, "is_current_stream_capturing", lambda: False)
    monkeypatch.setattr(hc_tp, "_SHARD_INVOKED", False)

    class FakeModel:
        def process_weights_after_loading(self):
            hc_tp._assert_before_capture()
            hc_tp._run_sharding(self)

    m = FakeModel()
    steps.append("create_model")                 # base_loader.py:68
    steps.append("load_weights")                 # base_loader.py:75
    steps.append("process_weights_after_loading")  # base_loader.py:91
    if hasattr(m, "process_weights_after_loading"):   # utils.py:157
        m.process_weights_after_loading()             # utils.py:158
    assert fired["steps"] == ["create_model", "load_weights",
                              "process_weights_after_loading"]
    assert fired["capturing"] is False


def test_census_mismatch_raises(monkeypatch):
    """B6：身份集不恰等 ⇒ 拒绝，不得部分切分。"""
    from vllm_sm75 import hc_tp
    partial = [("language_model.model.layers.0.attn_hyper_connection", object())]
    with pytest.raises(RuntimeError, match="census"):
        hc_tp._check_census(partial)


def test_census_empty_raises():
    from vllm_sm75 import hc_tp
    with pytest.raises(RuntimeError, match="census"):
        hc_tp._check_census([])


def test_census_same_count_wrong_names_raises():
    """B6：计数相等但名字不同也须拒（集合相等，不只计数）。"""
    from vllm_sm75 import hc_tp
    wrong = [(n.replace("layers.0.", "layers.99."), object())
             if n.endswith("layers.0.attn_hyper_connection") else (n, object())
             for n in sorted(hc_tp.IDENTITY_SET)]
    with pytest.raises(RuntimeError, match="census"):
        hc_tp._check_census(wrong)


def test_reload_sentinel_raises_on_call():
    """B5：哨兵须被调用即抛错，不是字符串常量。"""
    from vllm_sm75 import hc_tp
    lin = torch.nn.Linear(4, 4, bias=False)
    restore = hc_tp.install_reload_sentinel(lin)
    with pytest.raises(RuntimeError, match="reload"):
        lin.weight.weight_loader(lin.weight, torch.zeros(4, 4))
    restore()
    # ★C15：原本无 weight_loader 的 nn.Parameter，还原后哨兵须被删除（不得残留）
    assert not hasattr(lin.weight, "weight_loader") or lin.weight._weight_loader is None


@pytest.mark.gpu8
def test_pre_processed_weights_path_is_refused(monkeypatch):
    """★Q3/C16 负控：weight-cache IPC loader 启用 ⇒ **运行时拒绝**（不是只写禁止字符串）。"""
    from vllm.model_executor.model_loader import utils as loader_utils
    from vllm_sm75 import hc_tp
    monkeypatch.setattr(loader_utils, "is_weights_pre_processed", lambda: True)
    with pytest.raises(RuntimeError, match="pre-processed"):
        hc_tp._assert_compatible_loading_path()


@pytest.mark.gpu8
def test_pre_processed_weights_off_passes(monkeypatch):
    """★Q3 正控：未启用 ⇒ 放行（每门须 ≥2 负控 ＋ 1 正控）。"""
    from vllm.model_executor.model_loader import utils as loader_utils
    from vllm_sm75 import hc_tp
    monkeypatch.setattr(loader_utils, "is_weights_pre_processed", lambda: False)
    hc_tp._assert_compatible_loading_path()      # 不得抛


def test_sleep_sentinel_refuses_call_and_is_idempotent(monkeypatch):
    """★Q3/C16 负控：sleep 哨兵被调即抛错；重复安装幂等；还原后原行为恢复。"""
    import sys
    import types
    from vllm_sm75 import hc_tp
    fake = types.ModuleType("vllm.v1.worker.gpu_worker")

    class Worker:
        def sleep(self, level=1):
            return "slept"

    fake.Worker = Worker
    monkeypatch.setitem(sys.modules, "vllm.v1.worker.gpu_worker", fake)
    hc_tp._ORIG_SLEEP.clear()
    if hasattr(Worker, "_sm75_hc_tp_sleep_blocked"):
        delattr(Worker, "_sm75_hc_tp_sleep_blocked")
    hc_tp.install_sleep_sentinel()
    with pytest.raises(RuntimeError, match="sleep"):
        Worker().sleep(1)
    hc_tp.install_sleep_sentinel()                 # 幂等
    assert len(hc_tp._ORIG_SLEEP) == 1
    cls, orig = hc_tp._ORIG_SLEEP[0]
    cls.sleep = orig                               # 还原
    assert Worker().sleep(1) == "slept"
    hc_tp._ORIG_SLEEP.clear()


@pytest.mark.gpu8
def test_call_graph_closes_end_to_end_on_fake_model(monkeypatch):
    """§A 调用图闭合：install → 实例化 → 钩子就位 → post-load 触发切分 → _gemm_impl 被接管。

    用假模型与假 CUDA 走完整链，任何一跳断开即 FAIL。这是 B1+B2 的正面验证。
    """
    import sys, types
    import torch
    from vllm_sm75 import hc_tp, hc_tp_kernels

    # 假 GatedResidual（带三个 Linear 子模块与 quant_method）
    from vllm.model_executor.layers.linear import UnquantizedLinearMethod

    class FakeGR(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.input_mix_weight_up = torch.nn.Linear(320, 10240, bias=False,
                                                       dtype=torch.float16)
            self.input_mix_weight_up.quant_method = UnquantizedLinearMethod()

    fake_hc_mod = types.ModuleType(hc_tp.TARGET_CLASS_MODULE)
    fake_hc_mod.GatedResidual = FakeGR
    monkeypatch.setitem(sys.modules, hc_tp.TARGET_CLASS_MODULE, fake_hc_mod)

    fake_model_mod = types.ModuleType("vllm.models.qwen4_exp.nvidia.model")

    class FakeModel(torch.nn.Module):
        config = types.SimpleNamespace(dtype=torch.float16)

        def __init__(self):
            super().__init__()
            self.language_model = torch.nn.Module()
            self.language_model.model = torch.nn.Module()
            self.language_model.model.hyper_connection_mixer = FakeGR()

    fake_model_mod.Qwen4ExpForConditionalGeneration = FakeModel
    fake_model_mod.Qwen4ExpForCausalLM = FakeModel
    monkeypatch.setitem(sys.modules, "vllm.models.qwen4_exp.nvidia.model", fake_model_mod)

    # 只验「链路是否闭合」，不验真实切分数学 ⇒ 把 shard_all 换成记录器
    seen = {}

    def fake_shard_all(mods, rank, tp, takeover, sentinel):
        seen["mods"] = mods
        seen["takeover"] = takeover
        seen["sentinel"] = sentinel
        for _, mo in mods:
            takeover(mo.input_mix_weight_up, "input_mix_weight_up", rank, tp)
        return {"n_modules": len(mods), "n_tensors": len(mods),
                "analytic_freed_bytes": 1139998720, "net_saving_bytes": 0,
                "saving_gap_bytes": 0, "old_weight_holders": []}

    monkeypatch.setattr(hc_tp, "shard_all", fake_shard_all)   # shard_all 是下游协作者非被验门，可换记录器
    # ★D10：不得把被验门 _check_census/_assert_before_capture mock 成 no-op——
    #   改为让它们真跑，用夹具使其放行（调整 IDENTITY_SET 到假模型单身份、复位旗标、mock 上游依赖）。
    #   门本体的正/负控由 test_census_*／test_second_shard_invocation_raises／test_refuses_when_stream_is_capturing 独立覆盖；
    #   调用点是否真被 _run_sharding 调用由下方三条 call-point 负控钉住（删调用点即变红）。
    monkeypatch.setattr(hc_tp, "IDENTITY_SET",
                        frozenset({"language_model.model.hyper_connection_mixer"}))
    monkeypatch.setattr(hc_tp, "install_sleep_sentinel",
                        lambda: seen.__setitem__("sleep_sentinel", True))   # 记录器钉 D16 调用点，避免真 wrap Worker.sleep
    monkeypatch.setattr(torch.cuda, "is_current_stream_capturing", lambda: False)
    monkeypatch.setattr(torch.cuda, "get_device_capability", lambda *a: (7, 5))
    monkeypatch.setattr(torch.distributed, "get_world_size", lambda *a: 8)
    monkeypatch.setattr(torch.distributed, "get_rank", lambda *a: 0)
    monkeypatch.setattr(hc_tp_kernels, "make_collective",
                        lambda attr, tp: (lambda t, a: t.repeat(1, 8)))
    from vllm.model_executor.model_loader import utils as loader_utils
    monkeypatch.setattr(loader_utils, "is_weights_pre_processed", lambda: False)

    hc_tp._SHARD_INVOKED = False        # ★D10：_INSTALLED 属 vllm_sm75 包，hc_tp 无此旗标；复位切分旗标
    hc_tp._HOOK_ATTACHED = False
    hc_tp._ORIG_POST_LOAD.clear()
    hc_tp.PENDING.clear()
    hc_tp.install()
    m = FakeModel()                                  # 触发 patched_init → 挂钩子
    assert hasattr(FakeModel, "process_weights_after_loading"), "B2：钩子未就位"
    m.process_weights_after_loading()                # 触发切分
    assert seen["takeover"] is hc_tp_kernels.takeover, "B1：接管函数未被传入三阶段"
    assert seen.get("sleep_sentinel") is True, "★D16：_run_sharding 须调 install_sleep_sentinel"
    lin = m.language_model.model.hyper_connection_mixer.input_mix_weight_up
    assert lin.quant_method._gemm_impl is hc_tp_kernels._sharded_gemm_impl, \
        "B1：_gemm_impl 未被接管 ⇒ 分片权重会走原实现静默算错"
    hc_tp._SHARD_INVOKED = False        # 收尾复位，避免污染后续测试


@pytest.mark.gpu8
def test_run_sharding_invokes_assert_before_capture(monkeypatch):
    """★D10 call-point 负控：_run_sharding 须真调 _assert_before_capture——
    置 _SHARD_INVOKED=True ⇒ 经 _run_sharding 必抛 already；删调用点则不抛 ⇒ 本测试红。"""
    from vllm_sm75 import hc_tp
    monkeypatch.setattr(hc_tp, "_SHARD_INVOKED", True)
    with pytest.raises(RuntimeError, match="already"):
        hc_tp._run_sharding(object())


@pytest.mark.gpu8
def test_run_sharding_invokes_compatible_loading_path(monkeypatch):
    """★D10 call-point 负控：_run_sharding 须真调 _assert_compatible_loading_path——
    is_weights_pre_processed=True ⇒ 经 _run_sharding 必抛 pre-processed；删调用点则不抛 ⇒ 红。"""
    import torch
    from vllm.model_executor.model_loader import utils as loader_utils
    from vllm_sm75 import hc_tp
    monkeypatch.setattr(hc_tp, "_SHARD_INVOKED", False)
    monkeypatch.setattr(torch.cuda, "is_current_stream_capturing", lambda: False)
    monkeypatch.setattr(loader_utils, "is_weights_pre_processed", lambda: True)
    with pytest.raises(RuntimeError, match="pre-processed"):
        hc_tp._run_sharding(object())


@pytest.mark.gpu8
def test_run_sharding_invokes_check_census(monkeypatch):
    """★D10 call-point 负控：_run_sharding 须真调 _check_census——
    假模型身份不在 IDENTITY_SET ⇒ mods 空 ⇒ 经 _run_sharding 必抛 census；删调用点则继续切分 ⇒ 红。"""
    import sys
    import types
    import torch
    from vllm.model_executor.model_loader import utils as loader_utils
    from vllm_sm75 import hc_tp

    class FakeGR(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.input_mix_weight_up = torch.nn.Linear(320, 10240, bias=False,
                                                       dtype=torch.float16)

    fake_hc_mod = types.ModuleType(hc_tp.TARGET_CLASS_MODULE)
    fake_hc_mod.GatedResidual = FakeGR
    monkeypatch.setitem(sys.modules, hc_tp.TARGET_CLASS_MODULE, fake_hc_mod)

    class FakeModel(torch.nn.Module):
        config = types.SimpleNamespace(dtype=torch.float16)

        def __init__(self):
            super().__init__()
            self.language_model = torch.nn.Module()
            self.language_model.model = torch.nn.Module()
            self.language_model.model.wrong_name = FakeGR()   # 身份不在 IDENTITY_SET（97）内

    monkeypatch.setattr(hc_tp, "_SHARD_INVOKED", False)
    monkeypatch.setattr(torch.cuda, "is_current_stream_capturing", lambda: False)
    monkeypatch.setattr(torch.cuda, "get_device_capability", lambda *a: (7, 5))
    monkeypatch.setattr(torch.distributed, "get_world_size", lambda *a: 8)
    monkeypatch.setattr(torch.distributed, "get_rank", lambda *a: 0)
    monkeypatch.setattr(loader_utils, "is_weights_pre_processed", lambda: False)
    monkeypatch.setattr(hc_tp, "PENDING", [object()])
    with pytest.raises(RuntimeError, match="census"):
        hc_tp._run_sharding(FakeModel())
