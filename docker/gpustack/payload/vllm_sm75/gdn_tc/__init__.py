"""Tensor-core GDN chunked prefill (gdn_tc/csrc/gdn_chunk.cu).

Borrowed from vllm-turing (cookjohn, commit 290fa9c), kept verbatim apart from the
package path and the switch wiring (the gate now lives in vllm_sm75.registry). Only ADDED code: FLA and flashqla are untouched.
Original docstring follows.

(Tensor-core GDN chunked prefill (csrc/gdn_chunk.cu) in place of FLA's Triton chunk_gated_delta_rule_fwd_h and
chunk_fwd_o (vllm.third_party.flash_linear_attention.ops.chunk calls them by module-level name). Same signatures and
results; anything outside the supported case (fp16, K = 128, chunk 64, natural-exp scalar gating, no gk) goes to the
original Triton function. VLLM_SM75_GDN_TC=0 disables.
chunk_gated_delta_rule_fwd itself is replaced too: the WY preparation (FLA's chunk_scaled_dot_kkt_fwd, solve_tril and
recompute_w_u_fwd, three Triton kernels) runs as one kernel (gdn_wu) that keeps A and its inverse in shared memory;
A is returned as None (the autograd forward does not use it). VLLM_SM75_GDN_TC_WU=0 keeps FLA's three kernels.

The item switch itself (VLLM_SM75_GDN_TC / VLLM_SM75_OPT) is owned by ``vllm_sm75.registry``; this module is only
imported when that gate says yes, so it must not read the item env again."""

import ctypes
import logging
import os

import torch

from . import _build

logger = logging.getLogger(__name__)

_lib = None
_orig = {}
# Sub-option of this item (not a gate): read again in install() so the registry
# stays the only place that decides whether gdn_tc runs at all.
WU = True

_diag_seen = set()
_FILL_DIAG = []


def _diag(key, msg):
    if key in _diag_seen:
        return
    _diag_seen.add(key)
    print("SM75_GDN_TC_DIAG %s: %s" % (key, msg), flush=True)


def _fmt(t):
    if t is None:
        return "None"
    return "%s/%s/c%d" % (tuple(t.shape), t.dtype, int(t.is_contiguous()))


def lib():
    global _lib
    if _lib is None:
        _lib = _build.load("gdn_chunk")
        _lib.gdn_h_fp16.argtypes = [ctypes.c_void_p] * 10 + [ctypes.c_int] * 5 + [ctypes.c_void_p]
        _lib.gdn_h_fp16.restype = ctypes.c_int
        _lib.gdn_o_fp16.argtypes = [ctypes.c_void_p] * 8 + [ctypes.c_float] + [ctypes.c_int] * 5 + [ctypes.c_void_p]
        _lib.gdn_o_fp16.restype = ctypes.c_int
        _lib.gdn_wu_fp16.argtypes = [ctypes.c_void_p] * 8 + [ctypes.c_int] * 4 + [ctypes.c_void_p]
        _lib.gdn_wu_fp16.restype = ctypes.c_int
    return _lib


def _ptr(t):
    return t.data_ptr() if t is not None else None


def _i32(t):
    return t if t is None or t.dtype == torch.int32 else t.to(torch.int32)


def chunk_gated_delta_rule_fwd_h(k, w, u, g=None, gk=None, initial_state=None, output_final_state=False,
                                 chunk_size=64, save_new_value=True, cu_seqlens=None, chunk_indices=None,
                                 chunk_offsets=None, use_exp2=False,
                                 checkpoint_state=None, checkpoint_offsets=None):
    B, T, Hg, K = k.shape
    H, V = u.shape[-2], u.shape[-1]
    _ok = (k.dtype == torch.float16 and w.dtype == k.dtype and u.dtype == k.dtype and g is not None
           and g.dtype == torch.float32 and gk is None and not use_exp2 and K == 128 and V % 64 == 0
           and chunk_size == 64 and save_new_value and k.is_contiguous() and w.is_contiguous()
           and u.is_contiguous() and g.is_contiguous() and H % Hg == 0
           and checkpoint_state is None and checkpoint_offsets is None)
    _diag("h", "ok=%s k=%s w=%s u=%s g=%s gk=%s exp2=%s save=%s ckpt=%s/%s K=%d V=%d H=%d Hg=%d" % (
        _ok, _fmt(k), _fmt(w), _fmt(u), _fmt(g), gk is not None, use_exp2, save_new_value,
        _fmt(checkpoint_state), _fmt(checkpoint_offsets), K, V, H, Hg))
    if not _ok:
        return _orig["h"](k, w, u, g=g, gk=gk, initial_state=initial_state, output_final_state=output_final_state,
                          chunk_size=chunk_size, save_new_value=save_new_value, cu_seqlens=cu_seqlens,
                          chunk_indices=chunk_indices, chunk_offsets=chunk_offsets, use_exp2=use_exp2,
                          checkpoint_state=checkpoint_state, checkpoint_offsets=checkpoint_offsets)
    from vllm.third_party.flash_linear_attention.ops.index import prepare_chunk_indices, prepare_chunk_offsets
    if cu_seqlens is None:
        N, NT = B, (T + 63) // 64
    else:
        N = len(cu_seqlens) - 1
        if chunk_indices is None:
            chunk_indices = prepare_chunk_indices(cu_seqlens, 64)
        NT = len(chunk_indices)
        if chunk_offsets is None:
            chunk_offsets = prepare_chunk_offsets(cu_seqlens, 64)
    h = k.new_empty(B, NT, H, V, K)
    final_state = k.new_empty(N, H, V, K, dtype=torch.float32) if output_final_state else None
    v_new = torch.empty_like(u)
    h0 = initial_state
    if h0 is not None and (h0.dtype != torch.float32 or not h0.is_contiguous()):
        h0 = h0.float().contiguous()
    rc = lib().gdn_h_fp16(_ptr(k), _ptr(w), _ptr(u), _ptr(g), _ptr(h0), _ptr(h), _ptr(v_new), _ptr(final_state),
                          _ptr(_i32(cu_seqlens)), _ptr(_i32(chunk_offsets)), N, T, H, Hg, V,
                          torch.cuda.current_stream().cuda_stream)
    if rc != 0:
        raise RuntimeError(f"gdn_h launch failed: {rc}")
    return h, v_new, final_state


def chunk_fwd_o(q, k, v, h, g=None, scale=None, cu_seqlens=None, chunk_indices=None, chunk_size=64,
                core_attn_out=None):
    B, T, Hg, K = q.shape
    H, V = v.shape[-2], v.shape[-1]
    _ok = (q.dtype == torch.float16 and k.dtype == q.dtype and v.dtype == q.dtype and h.dtype == q.dtype
           and g is not None and g.dtype == torch.float32 and K == 128 and V % 64 == 0 and chunk_size == 64
           and q.is_contiguous() and k.is_contiguous() and v.is_contiguous() and h.is_contiguous()
           and g.is_contiguous() and H % Hg == 0)
    _diag("o", "ok=%s q=%s k=%s v=%s h=%s g=%s" % (_ok, _fmt(q), _fmt(k), _fmt(v), _fmt(h), _fmt(g)))
    if not _ok:
        return _orig["o"](q, k, v, h, g=g, scale=scale, cu_seqlens=cu_seqlens, chunk_indices=chunk_indices,
                          chunk_size=chunk_size, core_attn_out=core_attn_out)
    from vllm.third_party.flash_linear_attention.ops.index import prepare_chunk_indices
    if cu_seqlens is not None and chunk_indices is None:
        chunk_indices = prepare_chunk_indices(cu_seqlens, 64)
    NT = (T + 63) // 64 * B if cu_seqlens is None else len(chunk_indices)
    if scale is None:
        scale = K ** -0.5
    if core_attn_out is not None:
        assert core_attn_out.numel() >= v.numel()
        o = core_attn_out[: v.numel()].view(*v.shape)
    else:
        o = torch.empty_like(v)
    ci = None if chunk_indices is None else _i32(chunk_indices).contiguous()
    rc = lib().gdn_o_fp16(_ptr(q), _ptr(k), _ptr(v), _ptr(h), _ptr(g), _ptr(o), _ptr(_i32(cu_seqlens)), _ptr(ci),
                          float(scale), NT, T, H, Hg, V, torch.cuda.current_stream().cuda_stream)
    if rc != 0:
        raise RuntimeError(f"gdn_o launch failed: {rc}")
    return o


def gdn_wu(k, v, beta, g, cu_seqlens=None, chunk_indices=None):
    """w, u of FLA's WY representation (= recompute_w_u_fwd(k, v, beta, solve_tril(chunk_scaled_dot_kkt_fwd(k, beta,
    g)), g)) in one kernel; k [B, T, Hg, 128], v [B, T, H, 128] fp16, beta [B, T, H] fp32, g the chunk-local cumsum."""
    B, T, Hg, K = k.shape
    H = v.shape[-2]
    if cu_seqlens is not None:
        if chunk_indices is None:
            from vllm.third_party.flash_linear_attention.ops.index import prepare_chunk_indices
            chunk_indices = prepare_chunk_indices(cu_seqlens, 64)
        NT = len(chunk_indices)
    else:
        NT = B * ((T + 63) // 64)
    w = k.new_empty(B, T, H, K)
    u = torch.empty_like(v)
    rc = lib().gdn_wu_fp16(_ptr(k), _ptr(v), _ptr(beta), _ptr(g), _ptr(w), _ptr(u), _ptr(_i32(cu_seqlens)),
                           _ptr(_i32(chunk_indices)), NT, T, H, Hg, torch.cuda.current_stream().cuda_stream)
    if rc != 0:
        raise RuntimeError(f"gdn_wu launch failed: {rc}")
    return w, u


def chunk_gated_delta_rule_fwd(q, k, v, g, beta, scale, initial_state, output_final_state, cu_seqlens=None,
                               chunk_indices=None, chunk_offsets=None, core_attn_out=None,
                               checkpoint_state=None, checkpoint_offsets=None):
    from vllm.third_party.flash_linear_attention.ops import chunk as fla_chunk
    B, T, Hg, K = k.shape
    H, V = v.shape[-2], v.shape[-1]
    # 0.35 mambact coexistence: the TC path also serves real export rows and
    # writes the checkpoint buffer from its h output (probe-verified parity
    # 1e-4..6e-4, i.e. inside FLA's own noise band). VLLM_SM75_GDN_TC_CKPT=0
    # falls back to the FLA reference path for export rows.
    if checkpoint_state is not None or checkpoint_offsets is not None:
        export_rows = False
        if checkpoint_offsets is not None:
            try:
                export_rows = any(checkpoint_offsets.tolist())
            except Exception:  # noqa: BLE001 - fall back to the reference path
                export_rows = True
        _ck_ref = export_rows and os.environ.get("VLLM_SM75_GDN_TC_CKPT", "1") != "1"
        _ck_ok = (k.dtype == torch.float16 and v.dtype == k.dtype and beta.dtype == torch.float32 and K == 128
                  and V == 128 and H % Hg == 0 and tuple(beta.shape) == (B, T, H) and k.is_contiguous()
                  and v.is_contiguous() and beta.is_contiguous() and (cu_seqlens is None or B == 1))
        if _ck_ref or not _ck_ok:
            return _orig["fwd"](q, k, v, g, beta, scale, initial_state, output_final_state, cu_seqlens=cu_seqlens,
                                chunk_indices=chunk_indices, chunk_offsets=chunk_offsets, core_attn_out=core_attn_out,
                                checkpoint_state=checkpoint_state, checkpoint_offsets=checkpoint_offsets)
        _diag("fwd-ckpt-tc", "tc path, export_rows=%s k=%s v=%s beta=%s" % (export_rows, _fmt(k), _fmt(v), _fmt(beta)))
    _ok = (k.dtype == torch.float16 and v.dtype == k.dtype and beta.dtype == torch.float32 and K == 128
           and V == 128 and H % Hg == 0 and tuple(beta.shape) == (B, T, H) and k.is_contiguous()
           and v.is_contiguous() and beta.is_contiguous() and (cu_seqlens is None or B == 1))
    _diag("fwd", "ok=%s k=%s v=%s beta=%s g=%s ckpt=%s/%s K=%d V=%d H=%d Hg=%d cu=%s" % (
        _ok, _fmt(k), _fmt(v), _fmt(beta), _fmt(g), _fmt(checkpoint_state), _fmt(checkpoint_offsets),
        K, V, H, Hg, "None" if cu_seqlens is None else "set"))
    if not _ok:
        return _orig["fwd"](q, k, v, g, beta, scale, initial_state, output_final_state, cu_seqlens=cu_seqlens,
                            chunk_indices=chunk_indices, chunk_offsets=chunk_offsets, core_attn_out=core_attn_out,
                            checkpoint_state=checkpoint_state, checkpoint_offsets=checkpoint_offsets)
    g = fla_chunk.chunk_local_cumsum(g, chunk_size=64, cu_seqlens=cu_seqlens, chunk_indices=chunk_indices)
    if not g.is_contiguous():
        g = g.contiguous()
    w, u = gdn_wu(k, v, beta, g, cu_seqlens, chunk_indices)
    h, v_new, final_state = fla_chunk.chunk_gated_delta_rule_fwd_h(
        k=k, w=w, u=u, g=g, initial_state=initial_state, output_final_state=output_final_state,
        cu_seqlens=cu_seqlens, chunk_indices=chunk_indices, chunk_offsets=chunk_offsets)
    o = fla_chunk.chunk_fwd_o(q=q, k=k, v=v_new, h=h, g=g, scale=scale, cu_seqlens=cu_seqlens,
                              chunk_indices=chunk_indices, core_attn_out=core_attn_out)
    if checkpoint_state is not None and checkpoint_offsets is not None:
        _fill_checkpoint(h, checkpoint_state, checkpoint_offsets, cu_seqlens, chunk_offsets)
    if getattr(fla_chunk, "SUPPRESS_LEVEL", 0) < 3:
        return g, o, None, final_state, None, None, None
    return g, o, None, final_state, w, h, v_new


def _fill_checkpoint(h, checkpoint_state, checkpoint_offsets, cu_seqlens, chunk_offsets):
    """Write the mambact export rows from the TC h buffer.

    FLA semantics: row n = sequence n's state after checkpoint_offsets[n]
    tokens; the TC h slot before chunk j holds the state after j*64 tokens.
    h is [B, NT, H, V, K]: packed rows (cu_seqlens given, B=1) live in the NT
    dim via chunk_offsets, so the batch index is always 0 there; the un-packed
    path keeps one batch row per sequence.
    """
    try:
        offs = checkpoint_offsets.tolist()
    except Exception:  # noqa: BLE001 - never break a prefill over the export
        return
    if not _FILL_DIAG:
        _FILL_DIAG.append((tuple(h.shape), tuple(checkpoint_state.shape), list(offs)))
    for n, off in enumerate(offs):
        if not off:
            continue
        if n >= checkpoint_state.shape[0]:
            continue
        base = int(chunk_offsets[n]) if (cu_seqlens is not None and chunk_offsets is not None) else 0
        row = n if cu_seqlens is None else 0
        idx = base + int(off) // 64
        if 0 <= idx < h.shape[1]:
            checkpoint_state[n].copy_(h[row, idx])


def install():
    global WU
    from vllm.platforms import current_platform
    cap = current_platform.get_device_capability()
    if cap is None or cap.to_int() != 75:
        return
    # Build now rather than inside the first prefill: a missing nvcc or a broken
    # toolchain must degrade to the stock kernels, not 500 the first request.
    try:
        lib()
    except Exception:  # noqa: BLE001 - optional item, keep FLA/flashqla working
        logger.exception("vllm_sm75: gdn_tc preflight build failed; keeping the stock GDN kernels")
        return
    WU = os.environ.get("VLLM_SM75_GDN_TC_WU", "1") != "0"
    from vllm.third_party.flash_linear_attention.ops import chunk as fla_chunk
    if "h" in _orig:
        return
    _orig["h"] = fla_chunk.chunk_gated_delta_rule_fwd_h
    _orig["o"] = fla_chunk.chunk_fwd_o
    fla_chunk.chunk_gated_delta_rule_fwd_h = chunk_gated_delta_rule_fwd_h
    fla_chunk.chunk_fwd_o = chunk_fwd_o
    if WU:
        _orig["fwd"] = fla_chunk.chunk_gated_delta_rule_fwd
        fla_chunk.chunk_gated_delta_rule_fwd = chunk_gated_delta_rule_fwd
    print("SM75_GDN_TC_INSTALLED wu=%s h=%s o=%s fwd=%s" % (
        WU,
        getattr(fla_chunk, "chunk_gated_delta_rule_fwd_h", None) is chunk_gated_delta_rule_fwd_h,
        getattr(fla_chunk, "chunk_fwd_o", None) is chunk_fwd_o,
        getattr(fla_chunk, "chunk_gated_delta_rule_fwd", None) is chunk_gated_delta_rule_fwd,
    ), flush=True)
