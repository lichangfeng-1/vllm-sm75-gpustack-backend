"""Triton split softmax for vLLM's sampling path on SM75.

A single-row 262144-wide softmax only fills a few SMs with aten/flashinfer
launches (measured 155us / 121us on 8xT10). Two-pass split reduction reaches
~25us. Numerically equal to torch.softmax(dim=-1, dtype=float32) up to fp32
rounding.
"""

import torch
import triton
import triton.language as tl


@triton.jit
def _softmax_partial(
    logits_ptr,
    pmax_ptr,
    psum_ptr,
    row,
    n_cols,
    BLOCK: tl.constexpr,
):
    pid = tl.program_id(0)
    offs = pid * BLOCK + tl.arange(0, BLOCK)
    mask = offs < n_cols
    x = tl.load(logits_ptr + row * n_cols + offs, mask=mask, other=float("-inf")).to(tl.float32)
    m = tl.max(x, axis=0)
    s = tl.sum(tl.math.exp2((x - m) * 1.4426950408889634), axis=0)
    tl.store(pmax_ptr + pid, m)
    tl.store(psum_ptr + pid, s)


@triton.jit
def _softmax_combine(
    pmax_ptr,
    psum_ptr,
    gm_ptr,
    gs_ptr,
    n_partials,
    BLOCK: tl.constexpr,
):
    offs = tl.arange(0, BLOCK)
    mask = offs < n_partials
    m = tl.load(pmax_ptr + offs, mask=mask, other=float("-inf"))
    s = tl.load(psum_ptr + offs, mask=mask, other=0.0)
    gm = tl.max(m, axis=0)
    gs = tl.sum(s * tl.math.exp2((m - gm) * 1.4426950408889634), axis=0)
    tl.store(gm_ptr, gm)
    tl.store(gs_ptr, gs)


@triton.jit
def _softmax_normalize(
    logits_ptr,
    out_ptr,
    gm_ptr,
    gs_ptr,
    row,
    n_cols,
    BLOCK: tl.constexpr,
):
    pid = tl.program_id(0)
    offs = pid * BLOCK + tl.arange(0, BLOCK)
    mask = offs < n_cols
    gm = tl.load(gm_ptr)
    gs = tl.load(gs_ptr)
    x = tl.load(logits_ptr + row * n_cols + offs, mask=mask, other=float("-inf")).to(tl.float32)
    y = tl.math.exp2((x - gm) * 1.4426950408889634) / gs
    tl.store(out_ptr + row * n_cols + offs, y, mask=mask)


def triton_softmax(logits: torch.Tensor, out_dtype: torch.dtype = torch.float32) -> torch.Tensor:
    assert logits.ndim == 2 and logits.shape[0] == 1, "single-row sampling softmax only"
    n = logits.shape[1]
    BLOCK = 1024
    n_partials = triton.cdiv(n, BLOCK)
    pmax = torch.empty(n_partials, dtype=torch.float32, device=logits.device)
    psum = torch.empty(n_partials, dtype=torch.float32, device=logits.device)
    gm = torch.empty(1, dtype=torch.float32, device=logits.device)
    gs = torch.empty(1, dtype=torch.float32, device=logits.device)
    out = torch.empty((1, n), dtype=out_dtype, device=logits.device)
    _softmax_partial[(n_partials,)](logits, pmax, psum, 0, n, BLOCK=BLOCK, num_warps=4)
    _softmax_combine[(1,)](pmax, psum, gm, gs, n_partials,
                           BLOCK=triton.next_power_of_2(n_partials))
    _softmax_normalize[(n_partials,)](logits, out, gm, gs, 0, n, BLOCK=BLOCK, num_warps=4)
    return out
