# SPDX-License-Identifier: Apache-2.0
"""SM75 FP16 decode fusion for HC up projection and four-stream gate mix.

形状由 `hc_fusion._derived(hc)` 派生（C=hc_count、H=hidden_size、R=hc_lowrank、N=C*H），
不写死任何一代模型的常量。down 与 up 的输入门**各自独立**：down 收 `(1, N)`，
up 收 lowrank `(1, R)` 与 norm `(1, N)`——12-05 之前的 T4 v1 事故就是 up 误复用
down 的 `(1,10240)` 门而永不命中，此处以独立门＋夹具负控防同族复发。
"""

import os

import torch
import triton
import triton.language as tl

_logged = set()

# up 核按 stream 分块，每块 ROWS 行；要求 H 可被 ROWS 整除（由 hc_fusion._shape_in_range 把关）。
try:
    _ROWS = int(os.environ.get("VLLM_SM75_HC_FUSION_ROWS", "4"))
except ValueError:
    _ROWS = 4


@triton.jit
def _up_mix(
    X, W, NORM, OUT, ROWS: tl.constexpr, H: tl.constexpr, R: tl.constexpr,
    C: tl.constexpr, BR: tl.constexpr,
):
    rows = tl.program_id(0) * ROWS + tl.arange(0, ROWS)
    m = tl.program_id(1)
    cols = tl.arange(0, BR)
    x = tl.load(X + m * R + cols, cols < R, 0).to(tl.float32)
    result = tl.full((ROWS,), 0, tl.float32)
    for stream in tl.static_range(C):
        index = stream * H + rows
        weight = tl.load(
            W + index[:, None] * R + cols[None, :],
            cols[None, :] < R, 0,
        ).to(tl.float32)
        gate = tl.sum(weight * x[None, :], axis=1).to(tl.float16).to(tl.float32)
        norm = tl.load(NORM + m * (C * H) + index).to(tl.float32)
        result += tl.sigmoid(gate) * norm
    tl.store(OUT + m * H + rows, result / C)


@torch.library.custom_op("sm75_hc::up_mix", mutates_args=())
def up_mix(
    x: torch.Tensor, weight: torch.Tensor, norm: torch.Tensor,
    lowrank: int, hidden: int, hc_count: int,
) -> torch.Tensor:
    global _logged
    m = int(x.shape[0])
    output = norm.new_empty((m, hidden))
    _up_mix[(hidden // _ROWS, m)](
        x, weight, norm, output, _ROWS, hidden, lowrank, hc_count,
        triton.next_power_of_2(lowrank), num_warps=4,
    )
    if m not in _logged:
        _logged.add(m)
        print(
            "SM75_HC_FUSED_UP_ACTIVE N=%d K=%d H=%d M=%d"
            % (hc_count * hidden, lowrank, hidden, m),
            flush=True,
        )
    return output


@up_mix.register_fake
def _fake_up(x, weight, norm, lowrank, hidden, hc_count):
    return norm.new_empty((x.shape[0], hidden))


def _up_eligible(x, weight, lowrank, hyper_hidden):
    """up 的独立输入门：x 是 lowrank `(1, R)`，weight 是 `(N, R)`。"""
    from .hc_fusion import _MAX_M
    return (
        x.is_cuda and weight.is_cuda and x.device == weight.device
        and x.dtype == weight.dtype == torch.float16
        and x.is_contiguous() and weight.is_contiguous()
        and 0 < x.shape[0] <= _MAX_M and x.shape[1] == lowrank
        and tuple(weight.shape) == (hyper_hidden, lowrank)
        and torch.cuda.get_device_capability(x.device) == (7, 5)
    )


def try_fused_up(hc, lowrank, norm):
    if not getattr(hc, "_use_hc_fusion", False):
        return None
    from vllm.model_executor.layers.linear import ReplicatedLinear
    from .hc_fusion import _derived, _inactive, _linear_is_unquantized

    C, H, R, N, _n_plain, _n_combine = _derived(hc)
    layer = hc.input_mix_weight_up
    weight = layer.weight
    if not _linear_is_unquantized(layer, ReplicatedLinear):
        _inactive("up_layer_quantized_or_wrong_type", hc)
        return None
    if not _up_eligible(lowrank, weight, R, N):
        _inactive(
            "up_gate_mismatch(x=%s weight=%s expect=(M<=32,%d) and (%d,%d))"
            % (tuple(lowrank.shape), tuple(weight.shape), R, N, R),
            hc,
        )
        return None
    if (
        not norm.is_cuda or norm.device != weight.device
        or norm.dtype != torch.float16 or norm.shape != (lowrank.shape[0], N)
        or not norm.is_contiguous()
    ):
        _inactive("up_norm_gate_mismatch(norm=%s expect=(M,%d))"
                  % (tuple(norm.shape), N), hc)
        return None
    return up_mix(lowrank, weight, norm, R, H, C)
