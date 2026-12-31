#!/usr/bin/env python3
"""r23gemm: SM75 QSA prefill indexer GEMM scoring (env-gated).

Adds to nvidia/ops/qsa_indexer.py:
* _prefill_logits_gemm: torch-GEMM scoring of one query row band, streamed in
  column slabs so each visible compressed K row is read once per call.
  score = sum_heads(relu(q_h . k)) matches _qsa_mqa_paged_prefill_kernel;
  selection is the exact top-k over the union of per-slab top-k sets, padded
  with -1 like persistent_topk.
* _qsa_prefill_select_gemm: driver; replicates qsa_select_paged_prefill's TP8
  row sharding + all_gather, then fills block_indices. Optional debug env
  compares selection sets against the Triton reference.

Gates (all required, else the original Triton path runs unchanged):
* VLLM_SM75_QSA_PREFILL_LOGITS_GEMM=1
* max_seq_len > 32768, single request (page_table rows == 1)
* SM75 FP16 indexer Q/K, head_dim 128, outside CUDA graph capture

Optional env:
* VLLM_SM75_QSA_PREFILL_GEMM_ROWS: query rows per GEMM band (default 256).
* VLLM_SM75_QSA_PREFILL_GEMM_DEBUG=1: also run the Triton reference and log
  per-call selection overlap statistics (SM75_GEMM_DIFF).

Usage: python3 apply_qsa_gemm_logits.py <site_packages_dir>
"""
import pathlib
import sys

MARKER = "R23GEMM_PATCH_APPLIED"

FUNCS = '''# R23GEMM_PATCH_APPLIED
# r23gemm: SM75 QSA prefill GEMM logits (VLLM_SM75_QSA_PREFILL_LOGITS_GEMM).
_GEMM_ENV = "VLLM_SM75_QSA_PREFILL_LOGITS_GEMM"
_GEMM_ROWS_ENV = "VLLM_SM75_QSA_PREFILL_GEMM_ROWS"
_GEMM_DEBUG_ENV = "VLLM_SM75_QSA_PREFILL_GEMM_DEBUG"
_GEMM_MIN_SEQ_ENV = "VLLM_SM75_QSA_PREFILL_GEMM_MIN_SEQ"
_GEMM_COL_SLAB_ENV = "VLLM_SM75_QSA_PREFILL_GEMM_COL_SLAB"
import os as _sm75_gemm_os
_GEMM_MIN_SEQ = int(_sm75_gemm_os.environ.get(_GEMM_MIN_SEQ_ENV, "32768"))
_GEMM_COL_SLAB = int(_sm75_gemm_os.environ.get(_GEMM_COL_SLAB_ENV, "4096"))
_gemm_logged = 0
_gemm_debug_calls = 0


def _prefill_gemm_enabled(q, k_cache, page_table, max_seq_len):
    import os

    if os.environ.get(_GEMM_ENV, "0") != "1":
        return False
    if max_seq_len <= _GEMM_MIN_SEQ:
        return False
    if current_platform.get_device_capability() != (7, 5):
        return False
    if torch.cuda.is_current_stream_capturing():
        return False
    if q.dtype != torch.float16 or q.ndim != 3 or q.shape[-1] != 128:
        return False
    if page_table.shape[0] != 1:
        return False
    return True


def _prefill_logits_gemm(
    q,
    k_cache,
    page_table,
    visible_blocks,
    token_topk,
    compress_ratio,
    block_indices,
    row_block,
):
    """Score a row band with torch GEMM and select top-k compressed blocks.

    Column slabs make each visible K row read once per call; per-slab top-k
    candidates merge exactly (top-k of the union of per-slab top-k sets is
    the global top-k). Output matches persistent_topk's contract: up to
    token_topk // compress_ratio block indices per row, -1 padded.
    """
    block_topk = token_topk // compress_ratio
    rows = q.shape[0]
    heads = q.shape[1]
    head_dim = q.shape[2]
    page_size = k_cache.shape[1]
    table_width = page_table.shape[1]
    max_columns = table_width * page_size
    device = q.device
    neg_inf = float("-inf")

    best_val = torch.full(
        (rows, block_topk), neg_inf, dtype=torch.float32, device=device
    )
    best_idx = torch.zeros((rows, block_topk), dtype=torch.int64, device=device)

    q_flat = q.reshape(rows * heads, head_dim)
    bands = []
    for start in range(0, rows, row_block):
        stop = min(start + row_block, rows)
        vis = visible_blocks[start:stop]
        bands.append((start, stop, vis, int(vis.max())))
    max_visible = min(max(hi for _, _, _, hi in bands), max_columns)
    if max_visible <= 0:
        block_indices.fill_(-1)
        return
    slab_width = min(_GEMM_COL_SLAB, max_visible)
    previous_reduction = (
        torch.backends.cuda.matmul.allow_fp16_reduced_precision_reduction
    )
    previous_accum = torch.backends.cuda.matmul.allow_fp16_accumulation
    try:
        torch.backends.cuda.matmul.allow_fp16_reduced_precision_reduction = False
        torch.backends.cuda.matmul.allow_fp16_accumulation = False
        for slab in range(0, max_visible, slab_width):
            slab_stop = min(slab + slab_width, max_visible)
            columns = torch.arange(slab, slab_stop, device=device)
            logical = (columns // page_size).clamp(max=table_width - 1)
            physical = page_table[0].index_select(0, logical).long()
            keys = k_cache[physical, columns % page_size, 0]
            for start, stop, vis, hi in bands:
                if slab >= hi:
                    continue
                count = stop - start
                scores = torch.mm(
                    q_flat[start * heads : stop * heads],
                    keys.t(),
                    out_dtype=torch.float32,
                )
                scores.clamp_min_(0.0)
                scores = scores.view(count, heads, slab_stop - slab).sum(1)
                scores.masked_fill_(
                    columns.unsqueeze(0) >= vis.unsqueeze(1), neg_inf
                )
                width = min(block_topk, slab_stop - slab)
                values, indices = torch.topk(scores, width, dim=1)
                merged_val = torch.cat((best_val[start:stop], values), 1)
                merged_idx = torch.cat((best_idx[start:stop], indices + slab), 1)
                if merged_val.shape[1] > block_topk:
                    merged_val, pick = torch.topk(
                        merged_val, block_topk, dim=1
                    )
                    merged_idx = torch.gather(merged_idx, 1, pick)
                elif merged_val.shape[1] < block_topk:
                    pad = block_topk - merged_val.shape[1]
                    merged_val = torch.cat(
                        (merged_val,
                         torch.full((count, pad), neg_inf, device=device)), 1
                    )
                    merged_idx = torch.cat(
                        (merged_idx,
                         torch.zeros((count, pad), dtype=torch.int64,
                                     device=device)), 1
                    )
                best_val[start:stop] = merged_val
                best_idx[start:stop] = merged_idx
    finally:
        torch.backends.cuda.matmul.allow_fp16_reduced_precision_reduction = (
            previous_reduction
        )
        torch.backends.cuda.matmul.allow_fp16_accumulation = previous_accum

    chosen = torch.full((rows, block_topk), -1, dtype=torch.int32, device=device)
    finite = best_val > neg_inf
    chosen[finite] = best_idx[finite].to(torch.int32)
    block_indices.copy_(chosen)


def _gemm_selection_diff(reference, got):
    """Log per-call overlap of two block_indices buffers (debug env only)."""
    global _gemm_debug_calls
    _gemm_debug_calls += 1
    if _gemm_debug_calls > 3 and _gemm_debug_calls % 50 != 0:
        return
    rows = got.shape[0]
    per_row = torch.empty(rows, dtype=torch.float32, device=got.device)
    for start in range(0, rows, 64):
        stop = min(start + 64, rows)
        ref = reference[start:stop].to(torch.int64)
        cur = got[start:stop].to(torch.int64)
        common = (ref.unsqueeze(2) == cur.unsqueeze(1)).any(dim=2).sum(dim=1)
        per_row[start:stop] = common.to(torch.float32) / got.shape[1]
    from vllm.logger import init_logger

    init_logger(__name__).info(
        "SM75_GEMM_DIFF call=%d rows=%d mean_overlap=%.4f min_overlap=%.4f "
        "rows_below_99pct=%d",
        _gemm_debug_calls,
        rows,
        float(per_row.mean()),
        float(per_row.min()),
        int((per_row < 0.99).sum()),
    )


def _qsa_prefill_select_gemm(
    q,
    k_cache,
    page_table,
    query_start_loc,
    visible_blocks,
    token_topk,
    compress_ratio,
    max_query_len,
    block_indices,
    max_seq_len,
    topk_backend,
):
    """Env-gated replacement for the chunked Triton prefill selection."""
    import os

    global _gemm_logged
    rows = q.shape[0]
    row_block = int(os.environ.get(_GEMM_ROWS_ENV, "256"))
    row_block = max(64, min(row_block, 2048))

    shard_start = 0
    shard_end = rows
    group = None
    if (
        q.dtype == torch.float16
        and q.shape[-1] == 128
        and q.shape[-2] in (2, 4)
        and rows >= 1024
        and rows % 64 == 0
        and max_seq_len >= 16384
        and current_platform.get_device_capability() == (7, 5)
    ):
        from vllm.distributed.parallel_state import get_tp_group

        tp_group = get_tp_group()
        if tp_group.world_size in (2, 4, 8):
            assert rows % tp_group.world_size == 0, (
                "SM75_GEMM_TP_GATE_FAIL rows=%d world=%d"
                % (rows, tp_group.world_size)
            )
            shard_rows = rows // tp_group.world_size
            if shard_rows >= 1024:
                group = tp_group
                shard_start = group.rank_in_group * shard_rows
                shard_end = shard_start + shard_rows

    _prefill_logits_gemm(
        q[shard_start:shard_end],
        k_cache,
        page_table,
        visible_blocks[shard_start:shard_end],
        token_topk,
        compress_ratio,
        block_indices[shard_start:shard_end],
        row_block,
    )
    if group is not None:
        gathered = group.all_gather(
            block_indices[shard_start:shard_end].contiguous(), dim=0
        )
        block_indices.copy_(gathered)

    if not _gemm_logged:
        from vllm.logger import init_logger

        init_logger(__name__).info(
            "SM75 QSA prefill GEMM indexer active: rows=%d shard=[%d,%d) "
            "row_block=%d slab=%d block_topk=%d",
            rows, shard_start, shard_end, row_block, _GEMM_COL_SLAB,
            token_topk // compress_ratio,
        )
        _gemm_logged = 1

    if os.environ.get(_GEMM_DEBUG_ENV, "0") == "1":
        reference = torch.empty_like(block_indices)
        os.environ[_GEMM_ENV] = "0"
        try:
            qsa_select_paged_prefill(
                q,
                k_cache,
                page_table,
                query_start_loc,
                visible_blocks,
                token_topk,
                compress_ratio,
                max_query_len,
                reference,
                max_seq_len,
                topk_backend,
            )
        finally:
            os.environ[_GEMM_ENV] = "1"
        _gemm_selection_diff(reference, block_indices)
'''

ANCHOR_FUNCS = "    return logits\n\n\ndef expand_qsa_block_indices("

ANCHOR_BRANCH = (
    "    rows = q.shape[0]\n"
    "    logits_width = qsa_prefill_logits_width(\n"
    "        max_seq_len, compress_ratio, page_table.shape[1] * k_cache.shape[1]\n"
    "    )\n"
)

BRANCH = (
    "\n"
    "    # r23gemm: SM75 QSA prefill GEMM logits "
    "(VLLM_SM75_QSA_PREFILL_LOGITS_GEMM).\n"
    "    # Env-gated torch-GEMM scoring for long single-request prefill;\n"
    "    # unset env keeps the Triton kernel path below byte-identical.\n"
    "    if _prefill_gemm_enabled(q, k_cache, page_table, max_seq_len):\n"
    "        _qsa_prefill_select_gemm(\n"
    "            q,\n"
    "            k_cache,\n"
    "            page_table,\n"
    "            query_start_loc,\n"
    "            visible_blocks,\n"
    "            token_topk,\n"
    "            compress_ratio,\n"
    "            max_query_len,\n"
    "            block_indices,\n"
    "            max_seq_len,\n"
    "            topk_backend,\n"
    "        )\n"
    "        return\n"
)


def main() -> int:
    site = pathlib.Path(sys.argv[1])
    target = site / "vllm/models/qwen4_exp/nvidia/ops/qsa_indexer.py"
    if not target.is_file():
        raise SystemExit("unexpected layout: %s" % target)
    text = target.read_text(encoding="utf-8")
    if MARKER in text:
        raise SystemExit("%s already carries the r23gemm patch" % target.name)
    count = text.count(ANCHOR_FUNCS)
    if count != 1:
        raise SystemExit("funcs anchor count=%d (expect 1)" % count)
    count = text.count(ANCHOR_BRANCH)
    if count != 1:
        raise SystemExit("branch anchor count=%d (expect 1)" % count)
    text = text.replace(
        ANCHOR_FUNCS, "    return logits\n\n\n" + FUNCS + "\n\ndef expand_qsa_block_indices("
    )
    text = text.replace(ANCHOR_BRANCH, ANCHOR_BRANCH + BRANCH)
    target.write_text(text, encoding="utf-8", newline="\n")
    import py_compile

    text = target.read_text(encoding="utf-8")
    markers = text.count(MARKER)
    if markers != 1:
        raise SystemExit("marker count=%d (expect 1)" % markers)
    if "\r" in text:
        raise SystemExit("%s contains CR bytes" % target.name)
    py_compile.compile(str(target), doraise=True)
    import hashlib

    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    print("QSA_GEMM_APPLIED ok marker=%d lines=%d sha256=%s"
          % (markers, text.count("\n"), digest))
    return 0


if __name__ == "__main__":
    sys.exit(main())
