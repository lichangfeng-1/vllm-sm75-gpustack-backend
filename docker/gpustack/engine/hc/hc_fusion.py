# SPDX-License-Identifier: Apache-2.0
"""SM75 FP16 decode fusion for HC down projection and scaled SiLU.

形状全部由 config 派生（R=hc_lowrank、H=hidden_size、C=hc_count、N=C*H），
不写死任何一代模型的常量；不满足调优范围时经 `_inactive()` 显式报出原因，
禁止静默 return（12-05 的 HC 死代码教训：开关开着、代码在、执行零，从成绩里看不出来）。
"""

import os

import torch
import triton
import triton.language as tl

_seen = set()
_inactive_seen = set()

# up 投影按 stream 分块，要求 H 可被 ROWS 整除；R 与 N 受 Triton 块尺寸上限约束。
# Tunables default to the pre-config-pack values; env backfilled by config pack.
def _env_int(name, default):
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return int(default)


_ROWS = _env_int("VLLM_SM75_HC_FUSION_ROWS", 4)
_MAX_LOWRANK = _env_int("VLLM_SM75_HC_FUSION_MAX_LOWRANK", 512)
_MAX_N = _env_int("VLLM_SM75_HC_FUSION_MAX_N", 16384)
# Multi-token shapes (decode batches / cudagraph sizes / small prefill chunks).
_MAX_M = _env_int("VLLM_SM75_HC_FUSION_MAX_M", 32)


def _align_up(value, multiple):
    return ((value + multiple - 1) // multiple) * multiple


def _next_pow2(value):
    return 1 << max(0, value - 1).bit_length()


def _derived(hc):
    """(C, H, R, N, n_plain, n_combine)——两代模型共用同一派生式。"""
    C = int(hc.hc_count)
    H = int(hc.hidden_size)
    R = int(hc.hc_lowrank)
    N = C * H
    return C, H, R, N, R, _align_up(R + C, 16)


def _inactive(reason, hc=None):
    """未激活必须可见：同一原因只报一次，避免启动日志刷屏。"""
    if hc is None:
        key = reason
    else:
        key = "%s C=%s H=%s R=%s" % (reason, hc.hc_count, hc.hidden_size, hc.hc_lowrank)
    if key in _inactive_seen:
        return
    _inactive_seen.add(key)
    print("SM75_HC_FUSION_INACTIVE %s" % key, flush=True)


def _shape_in_range(hc):
    """独立可验证的形状范围守卫（夹具须能对越界实参翻红）。"""
    C, H, R, N, _n_plain, _n_combine = _derived(hc)
    if R > _MAX_LOWRANK:
        _inactive("lowrank_out_of_range(R=%d>%d)" % (R, _MAX_LOWRANK), hc)
        return False
    if N > _MAX_N:
        _inactive("hyper_hidden_out_of_range(N=%d>%d)" % (N, _MAX_N), hc)
        return False
    if H % _ROWS:
        _inactive("hidden_not_divisible(H=%d%%%d!=0)" % (H, _ROWS), hc)
        return False
    if N % C:
        _inactive("inconsistent_derivation(N=%d C=%d)" % (N, C), hc)
        return False
    return True


@triton.jit
def _down_silu_kernel(
    X, W, Y, N: tl.constexpr, K: tl.constexpr, HC: tl.constexpr, R: tl.constexpr,
    BK: tl.constexpr,
):
    rows = tl.program_id(0) + tl.arange(0, 1)
    m = tl.program_id(1)
    cols = tl.arange(0, BK)
    x = tl.load(X + m * K + cols, cols < K, 0).to(tl.float32)
    w = tl.load(
        W + rows[:, None] * K + cols[None, :],
        (rows[:, None] < N) & (cols[None, :] < K), 0,
    ).to(tl.float32)
    values = tl.sum(w * x[None, :], axis=1)
    rounded = values.to(tl.float16).to(tl.float32)
    scaled = rounded / HC
    activated = scaled * tl.sigmoid(scaled)
    tl.store(Y + m * N + rows, tl.where(rows < R, activated, rounded), rows < N)


def _linear_is_unquantized(layer, layer_type):
    from vllm.model_executor.layers.linear import UnquantizedLinearMethod

    return (
        type(layer) is layer_type
        and layer.bias is None
        and getattr(layer, "quant_config", None) is None
        and type(layer.quant_method) is UnquantizedLinearMethod
    )


def enabled_for(hc):
    if os.environ.get("VLLM_SM75_HC_FUSION", "0") != "1":
        return False
    if os.environ.get("VLLM_SM75_HC_TP", "0") != "0":
        return False
    from vllm import envs
    from vllm.model_executor.layers.linear import (
        MergedColumnParallelLinear,
        ReplicatedLinear,
    )

    if envs.VLLM_BATCH_INVARIANT:
        _inactive("batch_invariant")
        return False
    C, H, R, N, _n_plain, n_combine = _derived(hc)
    if not _shape_in_range(hc):
        return False
    down = (
        hc.input_mix_weight_down_block_inject
        if hc.use_combine else hc.input_mix_weight_down
    )
    down_type = (
        MergedColumnParallelLinear if hc.use_combine else ReplicatedLinear
    )
    pad_expect = n_combine - (R + C) if hc.use_combine else 0
    if hc.pad_size != pad_expect:
        _inactive("pad_size=%s expect=%s" % (hc.pad_size, pad_expect), hc)
        return False
    if not (
        _linear_is_unquantized(down, down_type)
        and _linear_is_unquantized(hc.input_mix_weight_up, ReplicatedLinear)
    ):
        _inactive("layers_quantized_or_wrong_type", hc)
        return False
    return True


def _eligible(x, weight, shape, N):
    return (
        x.is_cuda and weight.is_cuda and x.device == weight.device
        and x.dtype == weight.dtype == torch.float16
        and x.is_contiguous() and weight.is_contiguous()
        and 0 < x.shape[0] <= _MAX_M and x.shape[1] == N and tuple(weight.shape) == shape
        and torch.cuda.get_device_capability(x.device) == (7, 5)
    )


@torch.library.custom_op("sm75_hc::down_silu", mutates_args=())
def down_silu(x: torch.Tensor, weight: torch.Tensor, lowrank: int, hc_count: int) -> torch.Tensor:
    global _seen
    n, k = weight.shape
    n_combine = _align_up(lowrank + hc_count, 16)
    m = int(x.shape[0])
    if (
        x.shape[1] != k
        or not 0 < m <= _MAX_M
        or k != hc_count * (k // hc_count)
        or n not in (lowrank, n_combine)
    ):
        raise ValueError(
            "unsupported HC down projection: x=%s weight=%s lowrank=%d hc_count=%d"
            % (tuple(x.shape), (n, k), lowrank, hc_count)
        )
    output = x.new_empty((m, n))
    _down_silu_kernel[(n, m)](
        x, weight, output, n, k, hc_count, lowrank, _next_pow2(k), num_warps=8,
    )
    if (n, m) not in _seen:
        _seen.add((n, m))
        print(f"SM75_HC_FUSED_DOWN_ACTIVE N={n} K={k} R={lowrank} M={m}", flush=True)
    return output


@down_silu.register_fake
def _fake_down(x, weight, lowrank, hc_count):
    return x.new_empty((x.shape[0], weight.shape[0]))


def try_fused_down(hc, x):
    if not getattr(hc, "_use_hc_fusion", False):
        return None
    from vllm.model_executor.layers.linear import (
        MergedColumnParallelLinear,
        ReplicatedLinear,
    )

    C, H, R, N, n_plain, n_combine = _derived(hc)
    layer = (
        hc.input_mix_weight_down_block_inject
        if hc.use_combine else hc.input_mix_weight_down
    )
    layer_type = (
        MergedColumnParallelLinear if hc.use_combine else ReplicatedLinear
    )
    if not _linear_is_unquantized(layer, layer_type):
        return None
    weight = layer.weight
    n = n_combine if hc.use_combine else n_plain
    if not _eligible(x, weight, (n, N), N):
        return None
    output = down_silu(x, weight, R, C)
    return output[:, :R], output[:, R:R + C] if hc.use_combine else None
