import inspect

import pytest

torch = pytest.importorskip("torch")


@pytest.mark.parametrize("attr,shape,expect", [
    ("input_mix_weight_up", (10240, 320), (1280, 320)),
    ("input_mix_weight_down_block_inject", (336, 10240), (336, 1280)),
    ("input_mix_weight_down", (320, 10240), (320, 1280)),
])
def test_slice_shapes_match_probe_census(attr, shape, expect):
    from vllm_sm75 import hc_tp_shard
    w = torch.zeros(shape, dtype=torch.float16)
    for rank in range(8):
        s = hc_tp_shard.slice_weight(w, attr, rank, 8)
        assert tuple(s.shape) == expect
        assert s.is_contiguous()


def test_slice_reassembles_to_original():
    """甲：up 按输出行切、down 按输入列切；拼回须逐位等于原张量。"""
    from vllm_sm75 import hc_tp_shard
    for attr, shape, dim in [("input_mix_weight_up", (10240, 320), 0),
                             ("input_mix_weight_down_block_inject", (336, 10240), 1),
                             ("input_mix_weight_down", (320, 10240), 1)]:
        w = torch.randn(shape, dtype=torch.float16)
        parts = [hc_tp_shard.slice_weight(w, attr, r, 8) for r in range(8)]
        assert torch.equal(torch.cat(parts, dim=dim), w)


@pytest.mark.parametrize("attr,shape,dim", [
    ("input_mix_weight_up", (10240, 320), 0),
    ("input_mix_weight_down_block_inject", (336, 10240), 1),
    ("input_mix_weight_down", (320, 10240), 1),
])
def test_slice_materializes_not_a_view_of_input(attr, shape, dim):
    """★修批新增真判据（裁甲・flag-on 阻断根因）：分片须**确已物化**——不与输入共享 storage。

    为什么需要本断言：原测试只断言 `is_contiguous()` 与形状，而**视图亦满足连续**⇒
    `slice_weight` dim0 分支对「本已连续之行切片」调 `.contiguous()` 是**空操作**（返回自身视图），
    分片与原全量权重共享 storage ⇒ 全量份未释放 ⇒ `hc_tp.shard_all` 之
    「full weights still held … refusing to serve」fail-closed 守卫正确拒起服（flag-on 起服失败根因）。
    本断言对 3 attr × 8 rank 全格核 storage 身份＋连续＋值等⇒**修前 dim0 全 rank 必红・修后全绿**。
    """
    from vllm_sm75 import hc_tp_shard
    w = torch.randn(shape, dtype=torch.float16)
    base_storage = w.untyped_storage().data_ptr()
    n = shape[dim] // 8
    for rank in range(8):
        s = hc_tp_shard.slice_weight(w, attr, rank, 8)
        assert s.untyped_storage().data_ptr() != base_storage, (
            f"{attr} rank{rank}: 分片与输入共享 storage⇒未物化（视图）⇒全量权重不会被释放"
        )
        assert s.is_contiguous(), f"{attr} rank{rank}: 分片须连续（下游 kernel 前提）"
        want = w[rank * n:(rank + 1) * n, :] if dim == 0 else w[:, rank * n:(rank + 1) * n]
        assert torch.equal(s, want), f"{attr} rank{rank}: 分片值须逐位等于对应切片"


def test_slice_rejects_shape_not_in_census():
    """W15：形状恰整除但不是 census 钉死值 ⇒ 拒。"""
    from vllm_sm75 import hc_tp_shard
    w = torch.zeros((2048, 320), dtype=torch.float16)
    with pytest.raises(RuntimeError, match="census"):
        hc_tp_shard.slice_weight(w, "input_mix_weight_up", 0, 8)


@pytest.mark.parametrize("attr,full,local", [
    ("input_mix_weight_up", (4, 320), (4, 320)),
    ("input_mix_weight_down_block_inject", (4, 10240), (4, 1280)),
    ("input_mix_weight_down", (4, 10240), (4, 1280)),
])
def test_down_slices_input_up_does_not(attr, full, local):
    """★B14：切 K 的 down 类必须切输入；切 N 的 up 不切。"""
    from vllm_sm75 import hc_tp_shard
    x = torch.randn(full, dtype=torch.float16)
    for r in range(8):
        assert tuple(hc_tp_shard.slice_input(x, attr, r, 8).shape) == local


def test_input_slices_reassemble_to_original():
    from vllm_sm75 import hc_tp_shard
    x = torch.randn(4, 10240, dtype=torch.float16)
    parts = [hc_tp_shard.slice_input(x, "input_mix_weight_down", r, 8) for r in range(8)]
    assert torch.equal(torch.cat(parts, dim=-1), x)


def test_materialization_guard_present_and_no_redundant_copy():
    """★硬约束 B 修订（裁甲・flag-on 阻断修批）：原「只 .contiguous()・禁 .clone() 字样」是**错误实现**。

    辨明：其意图正当（恰一次物化・不做第二次拷贝），但 `.contiguous()` 对「本已连续之切片」
    是**空操作**（返回视图）⇒「无 clone 字样」≠「已物化」⇒dim0 行切片下全量权重未被释放，
    而原测试只断言 is_contiguous（视图亦满足）⇒恒绿掩盖根因。
    **正确不变量＝输出不共享输入 storage 且恰一次物化**。本测试静态核两条：
      ① 源件须含 storage 身份判定之补拷贝守卫（防回归到裸 contiguous）；
      ② 不得出现 `.contiguous().clone()` 链式双拷贝（那才是真冗余第二次拷贝）。
    行为面「不共享 storage／连续／值等」由 test_slice_materializes_not_a_view_of_input
    对 3 attr × 8 rank 全格承载（修前 dim0 必红・修后全绿）。
    """
    from vllm_sm75 import hc_tp_shard
    src = inspect.getsource(hc_tp_shard)
    assert "untyped_storage().data_ptr()" in src, \
        "须有 storage 身份判定以确已物化（防回归裸 contiguous 之空操作）"
    assert ".contiguous().clone()" not in src, "不得链式双拷贝（真冗余第二次拷贝）"


def test_increment_budget_two_tier():
    """O5：182 是告警线、502 是硬停线，两级都须参与运行时判定。"""
    from vllm_sm75 import hc_tp_shard as s
    assert s.INCREMENT_BUDGET_MI == 182
    assert s.SAFETY_BOUND_MI == 502
    assert s.HEADROOM_MI == s.SAFETY_BOUND_MI - s.INCREMENT_BUDGET_MI == 320


def test_analytic_saving_is_locked_to_probe_value():
    from vllm_sm75 import hc_tp_shard as s
    assert s.ANALYTIC_SAVING_B == 1139998720
    assert s.CLAIMABLE_GIB == pytest.approx(1.0617, abs=5e-5)


def _real_param(t):
    """★用真 ModelWeightParameter 外壳（不是替身）：否则 B15 的外壳断言会把测试打红。

    构造形制照 vllm linear.py:191-200 的既有调用；CPU 单测须注入 TP rank/size。
    """
    from vllm.model_executor.parameter import ModelWeightParameter
    return ModelWeightParameter(data=t, input_dim=1, output_dim=0,
                                weight_loader=lambda *a, **k: None)


class _FakeLin(torch.nn.Module):
    """最小 Linear 替身：只保留 weight 与 update_param_tp_status 计数。"""
    def __init__(self, shape):
        super().__init__()
        self.weight = _real_param(torch.zeros(shape, dtype=torch.float16))
        self.tp_calls = 0

    def update_param_tp_status(self):
        self.tp_calls += 1


def _fake_mods(monkeypatch):
    """用假 mods 驱动三阶段；把 CUDA、TP 查询与形状检查注入掉，外壳保持真实。"""
    from vllm.model_executor import parameter as pmod
    from vllm_sm75 import hc_tp, hc_tp_shard
    monkeypatch.setattr(pmod, "get_tensor_model_parallel_rank", lambda: 0)
    monkeypatch.setattr(pmod, "get_tensor_model_parallel_world_size", lambda: 1)
    monkeypatch.setattr(hc_tp_shard, "_check", lambda attr, w: None)
    lin = _FakeLin((10240, 320))
    mo = torch.nn.Module()
    mo.input_mix_weight_up = lin
    monkeypatch.setattr(torch.cuda, "synchronize", lambda *a, **k: None)
    monkeypatch.setattr(torch.cuda, "empty_cache", lambda *a, **k: None)
    return hc_tp, hc_tp_shard, lin, mo


@pytest.mark.gpu8
def test_phase_a_over_bound_aborts_before_any_commit(monkeypatch):
    """N8 行为负控：超 502 MiB ⇒ 在任何 data 替换之前 raise，权重与 data 均 is 原对象。"""
    hc_tp, s, lin, mo = _fake_mods(monkeypatch)
    total = 1 << 30
    # ★C4 修法：mem_get_info 返回 (free, total)，used() = total - free。
    # 要让 used 增加 600 MiB，free 必须从 total 降到 total - 600MiB（v2 写反了方向）。
    seq = iter([(total, total), (total - 600 * 1048576, total)])
    monkeypatch.setattr(torch.cuda, "mem_get_info", lambda *a, **k: next(seq))
    orig, orig_data = lin.weight, lin.weight.data
    with pytest.raises(RuntimeError, match="hard bound"):
        hc_tp.shard_all([("m", mo)], 0, 8, lambda *a: None, lambda *a: None)
    assert lin.weight is orig
    assert lin.weight.data is orig_data, "★C10：data 未被替换才是真判据（外壳 is 恒真）"
    assert hc_tp._SHARDED_COMMITTED is False


@pytest.mark.gpu8
def test_single_fault_rolls_back_to_original_references(monkeypatch):
    """N5：提交第 k 步抛错 ⇒ 整批还原，所有对象 is 原引用，旗标已清。"""
    hc_tp, s, lin, mo = _fake_mods(monkeypatch)
    monkeypatch.setattr(torch.cuda, "mem_get_info", lambda *a, **k: (0, 1 << 30))
    orig_data = lin.weight.data
    calls = []

    def takeover(l, attr, rank, tp):
        calls.append(attr)
        if len(calls) == 1:
            raise RuntimeError("injected commit fault")
        return lambda: None

    with pytest.raises(RuntimeError, match="injected"):
        hc_tp.shard_all([("m", mo)], 0, 8, takeover, lambda *a: None)
    assert lin.weight.data is orig_data
    assert hc_tp._SHARDED_COMMITTED is False
    assert hc_tp._IRRECOVERABLE is False


@pytest.mark.gpu8
def test_double_fault_marks_irrecoverable(monkeypatch):
    """N6：提交异常 ＋ 还原再异常 ⇒ _IRRECOVERABLE 且抛 untrustworthy。"""
    hc_tp, s, lin, mo = _fake_mods(monkeypatch)
    monkeypatch.setattr(torch.cuda, "mem_get_info", lambda *a, **k: (0, 1 << 30))

    def takeover(l, attr, rank, tp):
        raise RuntimeError("injected commit fault")

    def boom(self):
        raise RuntimeError("injected rollback fault")

    monkeypatch.setattr(_FakeLin, "update_param_tp_status", boom)
    with pytest.raises(RuntimeError, match="untrustworthy"):
        hc_tp.shard_all([("m", mo)], 0, 8, takeover, lambda *a: None)
    assert hc_tp._IRRECOVERABLE is True
    hc_tp._IRRECOVERABLE = False


@pytest.mark.gpu8
def test_lifo_restore_callbacks_are_invoked(monkeypatch):
    """★D20：钉住 LIFO 还原回调「确被调用」——takeover/sentinel 返回的 restore 须被调。

    既有故障测试里 restore_t 未压栈（takeover 首次即抛）、restore_s 恒 None（sentinel 注入 lambda *a:None），
    漏调 restore_t 的 bug 可全绿通过。本测试造两条 plan：第一条成功压栈 restore、第二条注入故障，
    断言第一条的 restore_t 与两条的 restore_s 确被调用。
    """
    hc_tp, s, lin, mo = _fake_mods(monkeypatch)
    monkeypatch.setattr(torch.cuda, "mem_get_info", lambda *a, **k: (0, 1 << 30))
    lin2 = _FakeLin((336, 10240))
    mo.input_mix_weight_down_block_inject = lin2
    restored = []

    def takeover(l, attr, rank, tp):
        if attr == "input_mix_weight_down_block_inject":
            raise RuntimeError("injected commit fault on 2nd")
        return lambda: restored.append(("t", attr))

    def sentinel(l):
        return lambda: restored.append(("s", id(l)))

    with pytest.raises(RuntimeError, match="injected"):
        hc_tp.shard_all([("m", mo)], 0, 8, takeover, sentinel)
    assert ("t", "input_mix_weight_up") in restored, "漏调 takeover 的还原回调 restore_t"
    assert restored.count(("s", id(lin))) == 1, "漏调 up 的 sentinel 还原回调 restore_s"
    assert restored.count(("s", id(lin2))) == 1, "漏调 down 的 sentinel 还原回调 restore_s"
    assert hc_tp._SHARDED_COMMITTED is False
    assert hc_tp._IRRECOVERABLE is False


@pytest.mark.gpu8
def test_parameter_shell_preserved(monkeypatch):
    """★B15：切分只换 param.data；ModelWeightParameter 外壳与 input_dim/output_dim 不变。"""
    from vllm.model_executor.parameter import ModelWeightParameter
    hc_tp, s, lin, mo = _fake_mods(monkeypatch)
    monkeypatch.setattr(torch.cuda, "mem_get_info", lambda *a, **k: (0, 1 << 30))
    # ★D9：本正控只造一个模块一个张量，C 阶段 freed=5734400 B（单张量 (10240,320)→(1280,320) 解析省），
    #   须把恰等常量注入为该值，否则 freed != ANALYTIC_SAVING_B(1139998720) 必 raise ⇒ 正控恒红。
    #   恰等门本身由 test_analytic_saving_is_locked_to_probe_value 与真机 G4 N13 钉住，本测试只验外壳保留。
    monkeypatch.setattr(s, "ANALYTIC_SAVING_B", 5734400)
    param = lin.weight
    assert isinstance(param, ModelWeightParameter)
    before_dims = (param.input_dim, param.output_dim)
    before_loader = param.weight_loader
    hc_tp.shard_all([("m", mo)], 0, 8, lambda *a: None, lambda *a: None)
    assert lin.weight is param, "不得新建 Parameter 对象替换"
    assert isinstance(lin.weight, ModelWeightParameter)
    assert (lin.weight.input_dim, lin.weight.output_dim) == before_dims
    assert lin.weight.weight_loader is before_loader
    assert tuple(lin.weight.data.shape) == (1280, 320)
    assert lin.tp_calls >= 1, "须调 update_param_tp_status（E20 官方要求）"


@pytest.mark.gpu8
def test_non_model_weight_parameter_shell_is_rejected(monkeypatch):
    """B15 负控：外壳不是 ModelWeightParameter ⇒ 提交前拒绝（不得静默换类型）。"""
    hc_tp, s, lin, mo = _fake_mods(monkeypatch)
    monkeypatch.setattr(torch.cuda, "mem_get_info", lambda *a, **k: (0, 1 << 30))
    lin.weight = torch.nn.Parameter(torch.zeros((10240, 320), dtype=torch.float16),
                                    requires_grad=False)
    with pytest.raises(RuntimeError, match="ModelWeightParameter"):
        hc_tp.shard_all([("m", mo)], 0, 8, lambda *a: None, lambda *a: None)
    assert hc_tp._SHARDED_COMMITTED is False


@pytest.mark.gpu8
def test_hc_shapes_disjoint_from_gemv_plans():
    """E15：HC 完整份与分片形状都不得落在 gemv_m1.PLANS（否则类级 apply 会抢先命中）。"""
    from vllm_sm75 import gemv_m1, hc_tp_shard
    hc = set(hc_tp_shard.FULL_SHAPES.values()) | set(hc_tp_shard.SHARD_SHAPES.values())
    assert hc.isdisjoint(set(gemv_m1.PLANS))


def test_plans_starts_empty():
    from vllm_sm75 import hc_tp_kernels
    assert hc_tp_kernels.PLANS == {}


@pytest.mark.gpu8
def test_takeover_sets_instance_gemm_impl_and_restore():
    """甲档：接管发生在实例级 _gemm_impl，quant_method 类不变（N3）。"""
    from vllm.model_executor.layers.linear import UnquantizedLinearMethod
    from vllm_sm75 import hc_tp_kernels
    lin = torch.nn.Linear(320, 10240, bias=False, dtype=torch.float16)
    lin.quant_method = UnquantizedLinearMethod()
    orig_impl = lin.quant_method._gemm_impl
    restore = hc_tp_kernels.takeover(lin, "input_mix_weight_up", 0, 8)
    assert lin.quant_method._gemm_impl is hc_tp_kernels._sharded_gemm_impl
    assert type(lin.quant_method) is UnquantizedLinearMethod
    restore()
    assert lin.quant_method._gemm_impl is orig_impl


def test_gemm_impl_returns_full_shape_single_tensor():
    """N9：归约后形状 == 完整份输出形状，且返回单张量（非 tuple）。"""
    from vllm_sm75 import hc_tp_kernels, hc_tp_shard
    calls = []

    def fake_collective(t, attr):
        calls.append((tuple(t.shape), attr))
        if hc_tp_shard.SPLIT_DIM[attr] == 0:
            return t.repeat(1, 8)          # 模拟 all-gather（新张量）
        return t + 0                        # ★Q4：模拟 out-of-place all-reduce（新张量，值不变）

    for attr, full, out_shape in [
        ("input_mix_weight_up", (10240, 320), (1, 10240)),
        ("input_mix_weight_down_block_inject", (336, 10240), (1, 336)),
        ("input_mix_weight_down", (320, 10240), (1, 320)),
    ]:
        w_full = torch.randn(full, dtype=torch.float16)
        lin = torch.nn.Linear(full[1], full[0], bias=False, dtype=torch.float16)
        lin.weight.data = hc_tp_shard.slice_weight(w_full, attr, 0, 8)
        lin._sm75_hc_tp_attr = attr
        lin._sm75_hc_tp_rank, lin._sm75_hc_tp_tp = 0, 8   # ★D6：实现直读 rank/tp（无 getattr 默认），正控须设否则 AttributeError 恒红
        lin._sm75_hc_tp_collective = fake_collective
        x = torch.randn(1, full[1], dtype=torch.float16)
        out = hc_tp_kernels._sharded_gemm_impl(lin, x, lin.weight, None)
        assert isinstance(out, torch.Tensor)
        assert tuple(out.shape) == out_shape
        assert len(calls) == 1, "恰一次归约"
        calls.clear()


def test_down_feeds_sliced_input_to_kernel():
    """★B14：down 类喂给内核的 x 必须是 (M,1280)，不是 (M,10240)。"""
    from vllm_sm75 import hc_tp_kernels, hc_tp_shard
    seen = []
    orig = hc_tp_kernels.gemv

    def spy(x, w):
        seen.append(tuple(x.shape))
        return orig(x, w)

    hc_tp_kernels.gemv = spy
    try:
        attr = "input_mix_weight_down_block_inject"
        w = hc_tp_shard.slice_weight(torch.randn((336, 10240), dtype=torch.float16),
                                     attr, 0, 8)
        lin = torch.nn.Linear(10240, 336, bias=False, dtype=torch.float16)
        lin.weight.data = w
        lin._sm75_hc_tp_attr = attr
        lin._sm75_hc_tp_rank, lin._sm75_hc_tp_tp = 0, 8   # ★D6：实现直读 rank/tp，正控须设否则 AttributeError 恒红
        # ★Q4：假 collective 须模拟 out-of-place（已实读 all_reduce 恒非原地），
        #      否则会被「返回值身份 ≠ local」守卫拦下，正控变假红。
        lin._sm75_hc_tp_collective = lambda t, a: t + 0
        hc_tp_kernels._sharded_gemm_impl(lin, torch.randn(1, 10240, dtype=torch.float16),
                                         w, None)
        assert seen == [(1, 1280)]
    finally:
        hc_tp_kernels.gemv = orig


def test_missing_collective_raises_never_falls_back():
    """N1b：collective 缺失 ⇒ 抛错，绝不返回未归约部分和（回落 F.linear 不是 fail-closed）。"""
    from vllm_sm75 import hc_tp_kernels, hc_tp_shard
    attr = "input_mix_weight_up"
    w = hc_tp_shard.slice_weight(torch.randn((10240, 320), dtype=torch.float16), attr, 0, 8)
    lin = torch.nn.Linear(320, 10240, bias=False, dtype=torch.float16)
    lin.weight.data = w
    lin._sm75_hc_tp_attr = attr
    lin._sm75_hc_tp_collective = None
    with pytest.raises(RuntimeError, match="collective"):
        hc_tp_kernels._sharded_gemm_impl(lin, torch.randn(1, 320, dtype=torch.float16),
                                         w, None)


def test_bias_not_none_raises():
    from vllm_sm75 import hc_tp_kernels, hc_tp_shard
    attr = "input_mix_weight_up"
    w = hc_tp_shard.slice_weight(torch.randn((10240, 320), dtype=torch.float16), attr, 0, 8)
    lin = torch.nn.Linear(320, 10240, bias=False, dtype=torch.float16)
    lin.weight.data = w
    lin._sm75_hc_tp_attr = attr
    lin._sm75_hc_tp_collective = lambda t, a: t
    with pytest.raises(RuntimeError, match="bias"):
        hc_tp_kernels._sharded_gemm_impl(lin, torch.randn(1, 320, dtype=torch.float16),
                                         w, torch.zeros(1280, dtype=torch.float16))


def test_fake_collective_returning_local_is_rejected_for_up():
    """★C7／N1b-2：假 collective 原样返回未归约 local ⇒ up 类须被**形状守卫**拦下。"""
    from vllm_sm75 import hc_tp_kernels, hc_tp_shard
    attr = "input_mix_weight_up"
    w = hc_tp_shard.slice_weight(torch.randn((10240, 320), dtype=torch.float16), attr, 0, 8)
    lin = torch.nn.Linear(320, 10240, bias=False, dtype=torch.float16)
    lin.weight.data = w
    lin._sm75_hc_tp_attr = attr
    lin._sm75_hc_tp_rank, lin._sm75_hc_tp_tp = 0, 8
    lin._sm75_hc_tp_collective = lambda t, a: t        # 假归约：原样返回 (1,1280)
    with pytest.raises(RuntimeError, match="unreduced"):
        hc_tp_kernels._sharded_gemm_impl(lin, torch.randn(1, 320, dtype=torch.float16),
                                         w, None)


def test_down_fake_collective_rejected_by_identity():
    """★Q4（主控已批）：down 类部分和与完整份**同形** ⇒ 形状守卫无效，
    但**返回值身份 ≠ local** 守卫须拦下假归约。

    依据（已实读核实，非推断）：parallel_state.py:721 的 GroupCoordinator.all_reduce
    docstring 明写「we always make the all-reduce operation out-of-place」。
    """
    from vllm_sm75 import hc_tp_kernels, hc_tp_shard
    attr = "input_mix_weight_down_block_inject"
    w = hc_tp_shard.slice_weight(torch.randn((336, 10240), dtype=torch.float16), attr, 0, 8)
    lin = torch.nn.Linear(10240, 336, bias=False, dtype=torch.float16)
    lin.weight.data = w
    lin._sm75_hc_tp_attr = attr
    lin._sm75_hc_tp_rank, lin._sm75_hc_tp_tp = 0, 8
    lin._sm75_hc_tp_collective = lambda t, a: t        # 假归约：原样返回 (1,336)，同形
    with pytest.raises(RuntimeError, match="identity"):
        hc_tp_kernels._sharded_gemm_impl(lin, torch.randn(1, 10240, dtype=torch.float16),
                                         w, None)


def test_counted_collective_must_record_exactly_one_call():
    """★Q4：带计数标记的 collective 若未记录恰一次调用 ⇒ 抛错（第二道归约证据）。"""
    from vllm_sm75 import hc_tp_kernels, hc_tp_shard
    attr = "input_mix_weight_down"
    w = hc_tp_shard.slice_weight(torch.randn((320, 10240), dtype=torch.float16), attr, 0, 8)
    lin = torch.nn.Linear(10240, 320, bias=False, dtype=torch.float16)
    lin.weight.data = w
    lin._sm75_hc_tp_attr = attr
    lin._sm75_hc_tp_rank, lin._sm75_hc_tp_tp = 0, 8

    def lying_collective(t, a):
        return t + 0                      # 形状对、身份对，但**不递增计数**

    lying_collective.calls = {"n": 0}
    lying_collective._sm75_hc_tp_counted = True
    lin._sm75_hc_tp_collective = lying_collective
    with pytest.raises(RuntimeError, match="exactly one reduction"):
        hc_tp_kernels._sharded_gemm_impl(lin, torch.randn(1, 10240, dtype=torch.float16),
                                         w, None)


def test_tp1_identity_exception_is_unreachable():
    """★Q4 前提负控：all_reduce 在 world_size==1 时返回入参（身份判据的唯一例外），
    但 eligible 守卫拒 tp≠8 ⇒ 该例外在本 item 不可达。本测试钉住该前提。
    """
    from vllm_sm75 import hc_tp
    assert hc_tp.eligible("language_model.model.layers.0.attn_hyper_connection",
                          None, 1, (7, 5), "float16", False) is False


@pytest.mark.gpu8
def test_holder_guard_catches_offset_view_sharing_storage(monkeypatch):
    """★修批新增（裁甲・flag-on 阻断连带守卫弱点）：守卫须抓「偏移≠0 之视图」。

    修前：holder 判据仅比 data_ptr⇒rank≠0 的 dim0 行切片视图（ptr 不同但仍共享原全量 storage）
    **漏检**⇒守卫放行但解析节省未实现（静默保留全量份）。修后增 storage 身份判据⇒抓住⇒raise。
    本测试以 monkeypatch 注入「返回偏移视图」之 slice_weight 模拟该形态（不依赖真实 rank／GPU），
    **修前必红（不 raise）・修后绿（raise）**。CUDA 与 TP 查询沿用 _fake_mods 注入⇒CPU 可跑。
    """
    hc_tp, s, lin, mo = _fake_mods(monkeypatch)
    total = 1 << 30
    monkeypatch.setattr(torch.cuda, "mem_get_info", lambda *a, **k: (total, total))

    def view_slice(w, attr, rank, tp):
        n = w.shape[0] // tp
        return w[n:2 * n, :]          # 偏移≠0 行切片视图：共享 storage・data_ptr 不同

    monkeypatch.setattr(s, "slice_weight", view_slice)
    v = view_slice(lin.weight, "input_mix_weight_up", 1, 8)
    assert v.untyped_storage().data_ptr() == lin.weight.untyped_storage().data_ptr()
    assert v.data_ptr() != lin.weight.data_ptr()      # 前提自证：确为「ptr不同但storage同」形态
    with pytest.raises(RuntimeError, match="full weights still held"):
        hc_tp.shard_all([("m", mo)], 1, 8, lambda *a: None, lambda *a: None)
