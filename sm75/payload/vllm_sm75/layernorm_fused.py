"""Fused RMSNorm for SM75 (single Triton kernel).

vLLM 0.35 ships only the PyTorch-expanded RMSNorm under ``ir.ops.rms_norm``
(provider ``native``: mean/rsqrt/pow/mul, 5-6 kernels per call). The 0.34 line
dispatched to a fused kernel (FlashInfer 0.7.3 ``rmsnorm``); FlashInfer 0.7.6
dropped that API and PyTorch's aten ``rms_norm`` is itself a composite on this
build, so we restore the fused path with a small Triton kernel.

Scope and safety:
* Only the plain ``rms_norm`` op is touched; ``fused_add_rms_norm`` keeps the
  reference expansion.
* ``variance_size`` overrides (partial-variance norms) fall back unchanged.
* fp32 accumulation matches the reference expansion numerics.
* Any exception falls back to the reference expansion.
Item gate: ``VLLM_SM75_LAYERNORM_FUSED`` (registry).
"""

import torch
import triton
import triton.language as tl

_installed = False


@triton.jit
def _rms_norm_fwd(x_ptr, w_ptr, out_ptr, n_cols, eps, HAS_W: tl.constexpr, BLOCK: tl.constexpr):
    row = tl.program_id(0)
    cols = tl.arange(0, BLOCK)
    mask = cols < n_cols
    x = tl.load(x_ptr + row * n_cols + cols, mask=mask, other=0.0).to(tl.float32)
    var = tl.sum(x * x, axis=0) / n_cols
    rstd = 1.0 / tl.sqrt(var + eps)
    if HAS_W:
        w = tl.load(w_ptr + cols, mask=mask, other=0.0).to(tl.float32)
        y = x * rstd * w
    else:
        y = x * rstd
    tl.store(out_ptr + row * n_cols + cols, y, mask=mask)


def _fused_rms_norm(x, weight, epsilon):
    x2 = x.contiguous()
    out = torch.empty_like(x2)
    n_cols = x2.shape[-1]
    rows = x2.numel() // n_cols
    block = triton.next_power_of_2(n_cols)
    _rms_norm_fwd[(rows,)](
        x2, weight if weight is not None else x2,
        out, n_cols, float(epsilon),
        HAS_W=weight is not None, BLOCK=block,
        num_warps=8 if block >= 4096 else 4,
    )
    return out


def install() -> None:
    global _installed
    if _installed:
        return
    from vllm.ir import ops as ir_ops

    impl = ir_ops.rms_norm.impls["native"]
    orig = impl.impl_fn

    def fused_rms_norm(x, weight=None, epsilon=1e-6, variance_size=None):
        if variance_size is not None or not x.is_cuda or x.dim() < 1:
            return orig(x, weight, epsilon, variance_size)
        try:
            return _fused_rms_norm(x, weight, epsilon)
        except Exception:  # noqa: BLE001 - optional fast path, keep the engine alive
            return orig(x, weight, epsilon, variance_size)

    impl.impl_fn = fused_rms_norm
    _installed = True
    print("SM75_LAYERNORM_FUSED installed (triton single-kernel rms_norm)", flush=True)
