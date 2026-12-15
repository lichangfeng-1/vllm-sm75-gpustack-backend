"""HC 分片接管：实例级 _gemm_impl ＋ collective ＋ M=1 GEMV（形状白名单初始为空）。

接缝照 hc_gemv_next.install_hc_candidate（实例级 _gemm_impl）与 gemv_m1（PLANS 纪律）。
★绝不回落 F.linear 来「兜底」：分片权重的未归约部分和逃出模块＝静默算错。
"""
import logging

import torch
import torch.nn.functional as F

logger = logging.getLogger(__name__)

PLANS = {}


@torch.library.custom_op("vllm_sm75::hc_tp_gemv", mutates_args=())
def gemv(x: torch.Tensor, w: torch.Tensor) -> torch.Tensor:
    """x:(M,K) fp16, w:(N,K) fp16 -> (M,N)。未登记形状走 cuBLAS（这是完整份算法，对分片权重合法）。

    ★C30①/D26（主控已批）：照在役先例 hc_gemv_next.py:27-50 用 custom_op＋register_fake，
    CUDA graph 捕获下更稳（opaque op 把形状分支挡在 torch.compile tracing 外）；
    SM75 兼容性已由该在役先例实证（custom_op×Triton×capability(7,5)），无需新探针。
    """
    cfg = PLANS.get((w.shape[0], w.shape[1]))
    if cfg is None:
        return F.linear(x, w)
    raise NotImplementedError(
        "登记形状时须同时给出 Triton 内核与同尺实测依据（照 gemv_m1.PLANS 纪律）"
    )


@gemv.register_fake
def _gemv_fake(x, w):
    return x.new_empty((*x.shape[:-1], w.shape[0]))


def make_collective(attr, tp):
    """down 类（切 K）＝all-reduce 求和；up（切 N）＝all-gather 沿 dim=-1 拼回。

    ★Q4：返回的函数带调用计数器与标记，供接管函数断言「归约确已发生」。
    ★已实读核实（不再是未验项）：
      - `tensor_model_parallel_all_gather(input_, dim=-1)` **确实接受 dim 参数**
        （communication_op.py:18-22）。
      - `GroupCoordinator.all_reduce`（parallel_state.py:721）docstring 明写
        「we **always** make the all-reduce operation **out-of-place**」⇒ 返回值不是入参对象
        ⇒ **身份判据 `out is not local` 可用**。
      - **唯一例外**：`if self.world_size == 1: return input_`（同函数体）⇒ tp=1 时返回入参。
        我方 `eligible` 守卫已拒 tp≠8 ⇒ tp 恒 8 ⇒ 该例外不可达；**但须有负控钉住该前提**。
    """
    from vllm.distributed import (
        tensor_model_parallel_all_gather,
        tensor_model_parallel_all_reduce,
    )
    from .hc_tp_shard import SPLIT_DIM

    calls = {"n": 0}
    if SPLIT_DIM[attr] == 1:
        def _reduce(local, _attr):
            out = tensor_model_parallel_all_reduce(local)
            calls["n"] += 1
            return out
        fn = _reduce
    else:
        def _gather(local, _attr):
            out = tensor_model_parallel_all_gather(local, dim=-1)
            calls["n"] += 1
            return out
        fn = _gather
    fn.calls = calls
    fn._sm75_hc_tp_counted = True
    fn._sm75_hc_tp_tp = tp
    return fn


def _sharded_gemm_impl(layer, x, weight, bias):
    """签名与 vllm linear.py:238 的调用逐字同：(layer, x, weight, bias)。"""
    from .hc_tp_shard import SHARD_SHAPES, slice_input

    if bias is not None:
        raise RuntimeError("hc_tp: HC projections are bias-free; got a bias")
    attr = getattr(layer, "_sm75_hc_tp_attr", None)
    if attr is None:
        raise RuntimeError("hc_tp: layer is not marked as sharded")
    if tuple(weight.shape) != SHARD_SHAPES[attr]:
        raise RuntimeError(
            f"hc_tp: {attr} weight {tuple(weight.shape)} != shard {SHARD_SHAPES[attr]}"
        )
    collective = getattr(layer, "_sm75_hc_tp_collective", None)
    if collective is None:
        raise RuntimeError(
            "hc_tp: collective unavailable — refusing to return an unreduced "
            "partial sum (falling back to F.linear would silently compute 1/8)"
        )
    rank = layer._sm75_hc_tp_rank
    tp = layer._sm75_hc_tp_tp
    x_local = slice_input(x, attr, rank, tp)
    local = gemv(x_local, weight)
    counted = getattr(collective, "_sm75_hc_tp_counted", False)
    before = collective.calls["n"] if counted else 0
    out = collective(local, attr)
    # ★C7＋Q4（主控已批）：三道归约证据守卫，未归约的部分和绝不逃出模块。
    from .hc_tp_shard import FULL_SHAPES
    # ① 形状守卫：对 up 有效（部分和 1280 ≠ 完整份 10240）；down 同形 ⇒ 靠 ②③。
    want_n = FULL_SHAPES[attr][0]
    if out.shape[-1] != want_n:
        raise RuntimeError(
            f"hc_tp: {attr} reduced output last dim {out.shape[-1]} != {want_n}; "
            "refusing to return an unreduced partial sum"
        )
    # ② 调用计数：只对我方 make_collective 产出的函数生效（带标记），
    #    测试注入的假 collective 无标记则跳过本条，由 ①③ 覆盖。
    if counted and collective.calls["n"] != before + 1:
        raise RuntimeError(
            "hc_tp: collective did not record exactly one reduction call"
        )
    # ③ 返回值身份 ≠ local。★已实读核实可用（不再是未验项）：
    #    parallel_state.py:721 的 GroupCoordinator.all_reduce docstring 明写
    #    「we always make the all-reduce operation out-of-place」⇒ 返回值不是入参对象。
    #    唯一例外 `if self.world_size == 1: return input_` ⇒ tp=1 时返回入参，
    #    但我方 eligible 守卫已拒 tp≠8 ⇒ tp 恒 8 ⇒ 例外不可达（须有负控钉住该前提）。
    if out is local:
        raise RuntimeError(
            "hc_tp: collective returned the local tensor unchanged (identity) — "
            "reduction did not happen"
        )
    return out


def takeover(lin, attr, rank, tp):
    """安装实例级接管；返回还原函数（供三阶段 LIFO 调用）。"""
    qm = lin.quant_method
    orig_impl = qm._gemm_impl
    lin._sm75_hc_tp_attr = attr
    lin._sm75_hc_tp_rank = rank
    lin._sm75_hc_tp_tp = tp
    lin._sm75_hc_tp_collective = make_collective(attr, tp)
    qm._gemm_impl = _sharded_gemm_impl

    def restore():
        qm._gemm_impl = orig_impl
        for k in ("_sm75_hc_tp_attr", "_sm75_hc_tp_rank", "_sm75_hc_tp_tp",
                  "_sm75_hc_tp_collective"):
            if hasattr(lin, k):
                delattr(lin, k)

    return restore
