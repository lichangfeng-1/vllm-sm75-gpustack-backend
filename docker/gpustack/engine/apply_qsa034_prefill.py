#!/usr/bin/env python3
"""Port the v0.34 single-request QSA prefill fast paths into 0.35.

Adds NEW modules beside the existing 0.35 ops and inserts ONE gated branch in
front of the prefill dispatch in qsa.py (before `flashinfer_prefill = ...`).
The branch is off by default (VLLM_SM75_QSA_SELECTED_PAGES_PREFILL=0) so stock
behaviour is unchanged; the launch line opts in. No existing 0.35 file is
overwritten; DCP>1 stays on the existing paths.

Usage: python3 apply_qsa034_prefill.py <site-packages> <src-dir>
"""
import pathlib
import shutil
import sys

NEW_FILES = (
    "qsa_flashinfer_prefill.py",
    "qsa_fp8_storage.py",
    "qsa_indexer_cublas.py",
    "qsa_selected_prefill.py",
    "qsa_selected_prefill_fp8.py",
)

BRANCH = '''            # v0.34 port: single-request prefill fast paths (gated, default off).
            if (
                os.environ.get("VLLM_SM75_QSA_SELECTED_PAGES_PREFILL", "0") == "1"
                and self.dcp_world_size == 1
                and nvidia_metadata.num_decodes == 0
                and nvidia_metadata.num_prefills == 1
                and num_tokens >= int(os.environ.get("VLLM_SM75_QSA_MIXED_MIN_TOKENS", "128"))
                and query.shape[2] == 256
                and selected.shape[1] >= 2052
                and nvidia_metadata.block_table.shape[0] == 1
            ):
                _v034_seq = int(nvidia_metadata.max_seq_len)
                _k034, _v034 = kv_cache.transpose(1, 2).split(self.storage_dim, dim=-1)
                _v034_fp8 = self.kv_cache_dtype in ("fp8", "fp8_e4m3")
                _ks034 = None
                _vs034 = None
                if _v034_fp8:
                    _ks034 = getattr(layer, "_k_scale", None)
                    _vs034 = getattr(layer, "_v_scale", None)
                    if _ks034 is None:
                        _ks034 = torch.tensor(float(layer._k_scale_float), dtype=torch.float32, device=query.device)
                    if _vs034 is None:
                        _vs034 = torch.tensor(float(layer._v_scale_float), dtype=torch.float32, device=query.device)
                _q034 = query[:num_tokens].contiguous()
                if _q034.dtype != torch.float16:
                    _q034 = _q034.to(torch.float16)
                if not getattr(self, "_v034_dbg", False):
                    self._v034_dbg = True
                    print("SM75_QSA_V034_DEBUG q=%s/%s k=%s/%s v=%s/%s seq=%s idx=%s/%s tbl=%s/%s" % (
                        tuple(_q034.shape), _q034.dtype,
                        tuple(_k034.shape), _k034.dtype, tuple(_v034.shape), _v034.dtype,
                        _v034_seq, tuple(selected[:num_tokens, :2052].shape), selected.dtype,
                        tuple(nvidia_metadata.block_table.shape), nvidia_metadata.block_table.dtype), flush=True)
                _ok034 = False
                _v034_short = int(os.environ.get("VLLM_SM75_QSA_SHORT_PREFILL_MAX_SEQ", "16384"))
                _v034_long = int(os.environ.get("VLLM_SM75_QSA_LONG_PREFILL_MAX_SEQ", "262144"))
                try:
                    if _v034_seq <= _v034_short:
                        from .ops.qsa_flashinfer_prefill import run as _v034_run
                        _v034_run(_q034, _k034, _v034, selected[:num_tokens, :2052],
                                  nvidia_metadata.block_table, _v034_seq,
                                  output_gate[:num_tokens], out[:num_tokens],
                                  k_scale=_ks034, v_scale=_vs034)
                        _ok034 = True
                    elif _v034_seq <= _v034_long:
                        if _k034.dtype == torch.uint8:
                            from .ops.qsa_selected_prefill_fp8 import run as _v034_run
                            _v034_run(_q034, _k034, _v034, selected[:num_tokens, :2052],
                                      nvidia_metadata.block_table, _v034_seq,
                                      output_gate[:num_tokens], out[:num_tokens],
                                      k_scale=float(layer._k_scale_float),
                                      v_scale=float(layer._v_scale_float))
                        else:
                            from .ops.qsa_selected_prefill import run as _v034_run
                            _v034_run(_q034, _k034, _v034, selected[:num_tokens, :2052],
                                      nvidia_metadata.block_table, _v034_seq,
                                      output_gate[:num_tokens], out[:num_tokens])
                        _ok034 = True
                except (AssertionError, RuntimeError, ValueError) as _v034_exc:
                    if not getattr(self, "_v034_sel_warned", False):
                        self._v034_sel_warned = True
                        import traceback as _v034_tb
                        _v034_frames = _v034_tb.extract_tb(_v034_exc.__traceback__)
                        _v034_last = _v034_frames[-1] if _v034_frames else None
                        print("SM75_QSA_V034_PREFILL_FALLBACK %s: %r at %s:%s | %s" % (
                            type(_v034_exc).__name__, _v034_exc,
                            (_v034_last.filename.rsplit("/", 1)[-1] if _v034_last else "?"),
                            _v034_last.lineno if _v034_last else "?",
                            (_v034_last.line or "").strip() if _v034_last else ""), flush=True)
                if _ok034:
                    return output
'''

ANCHOR = """            prefill_rows = slice(num_decode_tokens, num_tokens)
            flashinfer_prefill = nvidia_metadata.flashinfer_prefill
"""

INDEXER_ANCHOR = """            qsa_select_paged_prefill(
                q[prefill_slice],
                compressed_key_cache,
                compressed_metadata.block_table[num_decodes:],
                compressed_metadata.query_start_loc[num_decodes:],
                visible_blocks[prefill_slice],
                self.token_topk,
                self.compress_ratio,
                compressed_metadata.max_query_len,
                block_indices[prefill_slice],
                compressed_metadata.max_seq_len,
                self.topk_backend,
            )
"""

TILES_ANCHOR = """def _decode_tiles_per_program(num_requests: int, columns: int) -> int:
    programs = num_requests * triton.cdiv(columns, _DECODE_BLOCK_N)
"""

TILES_INSERT = """def _decode_tiles_per_program(num_requests: int, columns: int) -> int:
    # v0.34 port: 2026-12-10 SM75 decode-indexer tile A/B (+1.1% decode on
    # 8xT10, nine c4 tiers). Opt-in via VLLM_SM75_QSA_DECODE_TILES_PER_PROG.
    import os as _v034_os
    _v034_override = _v034_os.environ.get("VLLM_SM75_QSA_DECODE_TILES_PER_PROG", "")
    if _v034_override:
        return int(_v034_override)
    programs = num_requests * triton.cdiv(columns, _DECODE_BLOCK_N)
"""

INDEXER_BRANCH = """            _v14_used = False
            if num_decode_tokens == 0 and compressed_metadata.num_prefills == 1:
                import os as _v14_os
                if _v14_os.environ.get("VLLM_SM75_QSA_CUBLAS_INDEXER", "1") == "1":
                    try:
                        from .ops.qsa_indexer_cublas import (
                            try_qsa_select_paged_prefill_cublas as _v14_cublas,
                        )
                        _v14_used = _v14_cublas(
                            q[prefill_slice],
                            compressed_key_cache,
                            compressed_metadata.block_table[num_decodes:],
                            compressed_metadata.query_start_loc[num_decodes:],
                            visible_blocks[prefill_slice],
                            self.token_topk,
                            self.compress_ratio,
                            compressed_metadata.max_query_len,
                            block_indices[prefill_slice],
                            compressed_metadata.max_seq_len,
                            single_request_prefill=True,
                            topk_backend=self.topk_backend,
                        )
                    except (AssertionError, RuntimeError, ValueError, ImportError, TypeError) as _v14_exc:
                        print("SM75_QSA_CUBLAS_INDEXER_FALLBACK %s: %r" % (
                            type(_v14_exc).__name__, _v14_exc), flush=True)
            if not _v14_used:
                qsa_select_paged_prefill(
                    q[prefill_slice],
                    compressed_key_cache,
                    compressed_metadata.block_table[num_decodes:],
                    compressed_metadata.query_start_loc[num_decodes:],
                    visible_blocks[prefill_slice],
                    self.token_topk,
                    self.compress_ratio,
                    compressed_metadata.max_query_len,
                    block_indices[prefill_slice],
                    compressed_metadata.max_seq_len,
                    self.topk_backend,
                )
"""



def main() -> int:
    site = pathlib.Path(sys.argv[1])
    src = pathlib.Path(sys.argv[2])
    ops = site / "vllm/models/qwen4_exp/nvidia/ops"
    qsa = site / "vllm/models/qwen4_exp/nvidia/qsa.py"
    if not ops.is_dir() or not qsa.is_file():
        raise SystemExit("unexpected vllm layout: %s" % site)
    for name in NEW_FILES:
        target = ops / name
        if target.exists():
            raise SystemExit("refusing to overwrite existing %s" % target)
        shutil.copyfile(src / name, target)
    text = qsa.read_text()
    if "VLLM_SM75_QSA_SELECTED_PAGES_PREFILL" in text:
        raise SystemExit("qsa.py already contains the v0.34 branch")
    if text.count(ANCHOR) != 1:
        raise SystemExit("prefill dispatch anchor count=%d" % text.count(ANCHOR))
    qsa.write_text(text.replace(ANCHOR, BRANCH + ANCHOR))
    patched = qsa.read_text()
    if patched.count("VLLM_SM75_QSA_SELECTED_PAGES_PREFILL") != 1:
        raise SystemExit("prefill branch insertion failed")
    idx = site / "vllm/models/qwen4_exp/nvidia/qsa_indexer.py"
    itext = idx.read_text()
    if "VLLM_SM75_QSA_CUBLAS_INDEXER" in itext:
        raise SystemExit("qsa_indexer.py already contains the cublas branch")
    if itext.count(INDEXER_ANCHOR) != 1:
        raise SystemExit("indexer prefill anchor count=%d" % itext.count(INDEXER_ANCHOR))
    idx.write_text(itext.replace(INDEXER_ANCHOR, INDEXER_BRANCH))
    if idx.read_text().count("VLLM_SM75_QSA_CUBLAS_INDEXER") != 1:
        raise SystemExit("indexer branch insertion failed")
    opsidx = ops / "qsa_indexer.py"
    ttext = opsidx.read_text()
    if "VLLM_SM75_QSA_DECODE_TILES_PER_PROG" in ttext:
        raise SystemExit("ops/qsa_indexer.py already contains the decode tiles override")
    if ttext.count(TILES_ANCHOR) != 1:
        raise SystemExit("decode tiles anchor count=%d" % ttext.count(TILES_ANCHOR))
    opsidx.write_text(ttext.replace(TILES_ANCHOR, TILES_INSERT))
    if opsidx.read_text().count("VLLM_SM75_QSA_DECODE_TILES_PER_PROG") != 2:
        raise SystemExit("decode tiles override insertion failed")
    print("QSA034_PREFILL_APPLIED files=%d" % len(NEW_FILES))
    return 0


if __name__ == "__main__":
    sys.exit(main())
