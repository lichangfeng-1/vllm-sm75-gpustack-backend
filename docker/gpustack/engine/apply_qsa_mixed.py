#!/usr/bin/env python3
"""SM75 QSA mixed prefill: port the 0.34 grouped multi-request prefill path
into the 0.35 (v0.1.7-cn r22mixed) tree. Unset env => upstream behaviour.

What the injected module does (0.34 ops/qsa_mixed_prefill.py, verbatim logic):
* try_grouped_attention: for a multi-request prefill batch, split the packed
  rows into exact per-request spans and run each span's fast prefill kernel
  (FlashInfer <=16K / selected-pages <=262K / sparse fallback) instead of one
  lumped sparse launch.
* try_grouped_indexer: for a multi-request prefill batch, run the single-
  request cuBLAS indexer per request (triton per-request fallback) instead of
  the lumped prefill selector.

0.35 adaptations (interface deltas only, logic unchanged):
* qsa.py Qwen4ExpQSANvidiaMetadata lacks 0.34's query_start_loc/seq_lens; the
  builder now attaches both tensors (zero-copy refs) so the module reads the
  same names as 0.34.
* QSAIndexer lost the _sm75_mixed_target gate; re-added (TP8 target layers).
* ops/qsa_indexer_cublas + qsa_select_paged_prefill gained topk_backend; the
  injected calls pass the indexer's configured backend.

Call-site gating: the attention hook runs only when dcp_world_size == 1
(0.34's territory). Under DCP2 the per-span windows branch in qsa.py already
decomposes multi-prefill attention with one collective per span, and the 0.34
raw kernels would bypass the DCP merge. The indexer hook is DCP-agnostic
(the selection runs on the replicated compressed cache in both versions).

Usage: python3 apply_qsa_mixed.py <site_packages_dir>
"""
import pathlib
import sys

MARKER = "VLLM_SM75_QSA_MIXED_PREFILL"

INJECT_REL = "vllm/models/qwen4_exp/nvidia/ops/qsa_mixed_prefill.py"

INJECTED = '''"""SM75 TP8 grouped QSA execution, preserving each request's learned selection.

Only non-captured multi-request target batches enter this path. Decode-only,
MTP draft, other head layouts and other devices retain their existing paths.
"""
import os
import torch
from vllm.forward_context import get_forward_context
from vllm.logger import init_logger
from vllm.platforms import current_platform

logger = init_logger(__name__)
_logged = set()
_MIXED_MIN_TOKENS = int(os.getenv('VLLM_SM75_QSA_MIXED_MIN_TOKENS', '128'))
_SHORT_MAX_SEQ = int(os.getenv('VLLM_SM75_QSA_SHORT_PREFILL_MAX_SEQ', '16384'))
_LONG_MAX_SEQ = int(os.getenv('VLLM_SM75_QSA_LONG_PREFILL_MAX_SEQ', '262144'))


def enabled():
    return (os.getenv('VLLM_SM75_QSA_MIXED_PREFILL', '0') == '1'
            and current_platform.is_device_capability(75)
            and not torch.cuda.is_current_stream_capturing())


def segments(query_start_loc, seq_lens, num_tokens):
    """Read exact GPU lengths once per forward, not CPU speculative upper bounds.

    The cache belongs to ForwardContext, so CUDA buffer reuse across iterations
    cannot reuse stale boundaries. It contains only small host tuples.
    """
    if query_start_loc.ndim != 1 or seq_lens.ndim != 1:
        return None
    requests = query_start_loc.numel()-1
    if requests < 2 or seq_lens.numel() < requests:
        return None
    context = get_forward_context()
    cache = getattr(context, '_sm75_qsa_mixed_segments', None)
    if cache is None:
        cache = {}
        context._sm75_qsa_mixed_segments = cache
    key = (query_start_loc.data_ptr(), seq_lens.data_ptr(), requests, num_tokens)
    if key not in cache:
        packed = torch.cat((query_start_loc, seq_lens[:requests])).detach().cpu().tolist()
        starts, lengths = packed[:requests+1], packed[requests+1:]
        if starts[0] != 0 or starts[-1] != num_tokens:
            return None
        spans = []
        for req, (start, stop, seq) in enumerate(zip(starts, starts[1:], lengths)):
            if not (0 <= start <= stop <= num_tokens and seq >= stop-start):
                return None
            if stop > start:
                spans.append((req, int(start), int(stop), int(seq)))
        cache[key] = tuple(spans)
    return cache[key]


def try_grouped_indexer(indexer, q, cache, metadata, visible_blocks, block_indices):
    if (not enabled() or not getattr(indexer, '_sm75_mixed_target', False)
            or metadata.num_prefills == 0
            or metadata.num_decodes + metadata.num_prefills < 2
            or q.dtype != torch.float16 or cache.dtype != torch.float16
            or q.shape[1:] != (4, 128)):
        return False
    spans = segments(metadata.query_start_loc, metadata.seq_lens, q.shape[0])
    if spans is None:
        return False
    from .qsa_indexer import qsa_select_paged_prefill
    from .qsa_indexer_cublas import try_qsa_select_paged_prefill_cublas
    fast_count = 0
    for req, start, stop, seq in spans:
        if req < metadata.num_decodes:
            continue  # Leading decode rows have already used the original path.
        count = stop-start
        local_starts = metadata.query_start_loc[req:req+2]-start
        table = metadata.block_table[req:req+1]
        kwargs = (q[start:stop], cache, table, local_starts,
                  visible_blocks[start:stop], indexer.token_topk,
                  indexer.compress_ratio, count, block_indices[start:stop], seq)
        # v0.35 signatures take topk_backend explicitly; keep the model's
        # configured backend instead of the function default.
        backend = getattr(indexer, 'topk_backend', 'auto')
        used = try_qsa_select_paged_prefill_cublas(
            *kwargs, single_request_prefill=True, topk_backend=backend)
        if not used:
            qsa_select_paged_prefill(*kwargs, topk_backend=backend)
        fast_count += int(used)
    if 'indexer' not in _logged:
        logger.info('SM75 QSA mixed grouped indexer active: requests=%d, cuBLAS groups=%d',
                    len(spans), fast_count)
        _logged.add('indexer')
    return True


def try_grouped_attention(layer, q, k, v, indices, table, query_start_loc,
                          seq_lens, token_to_req, gate, output):
    if (not enabled() or q.dtype != torch.float16 or q.shape[2] != 256
            or k.dtype not in (torch.float16, torch.uint8) or k.dtype != v.dtype
            or k.shape[2:] != (1, 256) or not gate.is_contiguous()
            or not output.is_contiguous()
            or not getattr(layer.indexer, '_sm75_mixed_target', False)):
        return False
    spans = segments(query_start_loc, seq_lens, q.shape[0])
    if spans is None or not any(stop-start >= _MIXED_MIN_TOKENS for _, start, stop, _ in spans):
        return False
    from .qsa import qsa_sparse_paged_attention
    from .qsa_flashinfer_prefill import run as short_prefill
    from .qsa_selected_prefill_fp8 import run as long_fp8
    from .qsa_selected_prefill import run as long_fp16
    fast_count = 0
    for req, start, stop, seq in spans:
        count = stop-start
        eligible = count >= _MIXED_MIN_TOKENS and 0 < seq <= _LONG_MAX_SEQ
        if eligible and seq <= _SHORT_MAX_SEQ and os.getenv('VLLM_SM75_QSA_FLASHINFER_PREFILL', '1') == '1':
            short_prefill(q[start:stop].contiguous(), k, v, indices[start:stop],
                          table[req:req+1], seq, gate[start:stop], output[start:stop],
                          k_scale=layer._k_scale, v_scale=layer._v_scale)
            fast_count += 1
        elif (eligible and seq > _SHORT_MAX_SEQ and k.shape[1] % 4 == 0
              and os.getenv('VLLM_SM75_QSA_SELECTED_PAGES_PREFILL', '1') == '1'):
            if k.dtype == torch.uint8:
                long_fp8(q[start:stop].contiguous(), k, v, indices[start:stop],
                         table[req:req+1], seq, gate[start:stop], output[start:stop],
                         k_scale=layer._k_scale_float, v_scale=layer._v_scale_float)
            else:
                long_fp16(q[start:stop].contiguous(), k, v, indices[start:stop],
                          table[req:req+1], seq, gate[start:stop], output[start:stop])
            fast_count += 1
        else:
            qsa_sparse_paged_attention(q[start:stop], k, v, indices[start:stop], table,
                token_to_req[start:stop], count > layer._max_decode_query_len,
                output[start:stop], output_gate=gate[start:stop],
                k_scale=layer._k_scale, v_scale=layer._v_scale)
    if 'attention' not in _logged:
        logger.info('SM75 QSA mixed grouped attention active: requests=%d, fast prefill groups=%d',
                    len(spans), fast_count)
        _logged.add('attention')
    return True
'''

E_META = (
    "qsa.metadata.fields",
    "    # CPU bounds steer dispatch. Device lengths guard all KV loads.\n"
    "    prefill_spans: tuple[tuple[int, int, int, int], ...] = ()\n"
    "    live_seq_lens: torch.Tensor | None = None\n",
    "    # CPU bounds steer dispatch. Device lengths guard all KV loads.\n"
    "    prefill_spans: tuple[tuple[int, int, int, int], ...] = ()\n"
    "    live_seq_lens: torch.Tensor | None = None\n"
    "    # Exact request boundaries/gather lengths for the grouped mixed\n"
    "    # prefill path (zero-copy references; written by the builder).\n"
    "    query_start_loc: torch.Tensor | None = None\n"
    "    seq_lens: torch.Tensor | None = None\n",
)

E_BUILD = (
    "qsa.metadata.build",
    "            prefill_spans=spans,\n"
    "            live_seq_lens=cm.seq_lens if spans else None,\n",
    "            prefill_spans=spans,\n"
    "            live_seq_lens=cm.seq_lens if spans else None,\n"
    "            query_start_loc=cm.query_start_loc,\n"
    "            seq_lens=cm.seq_lens,\n",
)

E_ATTN = (
    "qsa.forward.hook",
    "            if num_decode_tokens == num_tokens:\n"
    "                return output\n",
    "            if num_decode_tokens == num_tokens:\n"
    "                return output\n"
    "            # SM75 QSA mixed prefill (v0.34 port, VLLM_SM75_QSA_MIXED_PREFILL):\n"
    "            # grouped per-request prefill attention for multi-request batches.\n"
    "            # DCP>1 declines here: the windows branch below already decomposes\n"
    "            # multi-prefill batches into one collective-bearing span each.\n"
    "            if (\n"
    "                use_prefill_config\n"
    "                and self.dcp_world_size == 1\n"
    "                and nvidia_metadata.query_start_loc is not None\n"
    "                and nvidia_metadata.query_start_loc.numel() > 2\n"
    "            ):\n"
    "                from .ops.qsa_mixed_prefill import try_grouped_attention\n"
    "\n"
    "                mixed_key, mixed_value = kv_cache.transpose(1, 2).split(\n"
    "                    self.storage_dim, dim=-1\n"
    "                )\n"
    "                if try_grouped_attention(\n"
    "                    layer,\n"
    "                    query,\n"
    "                    mixed_key,\n"
    "                    mixed_value,\n"
    "                    selected,\n"
    "                    nvidia_metadata.block_table,\n"
    "                    nvidia_metadata.query_start_loc,\n"
    "                    nvidia_metadata.seq_lens,\n"
    "                    token_to_req,\n"
    "                    output_gate,\n"
    "                    out,\n"
    "                ):\n"
    "                    return output\n",
)

E_INIT = (
    "indexer.init.target",
    "        self.layer_id = int(layer_id)\n"
    "        self.index_n_heads = int(config.indexer_n_heads)\n",
    "        self.layer_id = int(layer_id)\n"
    "        # v0.34 mixed-prefill target gate: TP8 target layers only.\n"
    "        self._sm75_mixed_target = (\n"
    "            vllm_config.parallel_config.tensor_parallel_size\n"
    "            == int(__import__(\"os\").environ.get(\"VLLM_SM75_QSA_MIXED_TARGET_TP\", \"8\"))\n"
    "            and self.layer_id < int(config.num_hidden_layers)\n"
    "        )\n"
    "        self.index_n_heads = int(config.indexer_n_heads)\n",
)

E_INDEX = (
    "indexer.prefill.hook",
    "        if num_decode_tokens < num_tokens:\n"
    "            num_decodes = compressed_metadata.num_decodes\n"
    "            prefill_slice = slice(num_decode_tokens, num_tokens)\n"
    "            _v14_used = False\n",
    "        if num_decode_tokens < num_tokens:\n"
    "            num_decodes = compressed_metadata.num_decodes\n"
    "            prefill_slice = slice(num_decode_tokens, num_tokens)\n"
    "            _v14_used = False\n"
    "            # SM75 QSA mixed prefill (v0.34 port, VLLM_SM75_QSA_MIXED_PREFILL):\n"
    "            # per-request cuBLAS indexer for multi-request prefill batches.\n"
    "            if compressed_metadata.num_decodes + compressed_metadata.num_prefills > 1:\n"
    "                from .ops.qsa_mixed_prefill import try_grouped_indexer\n"
    "\n"
    "                _v14_used = try_grouped_indexer(\n"
    "                    self, q, compressed_key_cache, compressed_metadata,\n"
    "                    visible_blocks, block_indices)\n",
)

QSA_EDITS = [E_META, E_BUILD, E_ATTN]
INDEX_EDITS = [E_INIT, E_INDEX]


def main() -> int:
    site = pathlib.Path(sys.argv[1])
    nvidia = site / "vllm/models/qwen4_exp/nvidia"
    qsa_path = nvidia / "qsa.py"
    index_path = nvidia / "qsa_indexer.py"
    inject_path = site / INJECT_REL
    if not qsa_path.is_file() or not index_path.is_file():
        raise SystemExit("unexpected layout: %s" % site)
    if inject_path.exists():
        raise SystemExit("%s already present" % INJECT_REL)
    for path, edits in ((qsa_path, QSA_EDITS), (index_path, INDEX_EDITS)):
        text = path.read_text(encoding="utf-8")
        if MARKER in text:
            raise SystemExit("%s already carries a mixed prefill patch" % path.name)
        for name, old, new in edits:
            count = text.count(old)
            if count != 1:
                raise SystemExit("%s anchor count=%d (expect 1)" % (name, count))
            text = text.replace(old, new)
        path.write_text(text, encoding="utf-8", newline="\n")
    inject_path.write_text(INJECTED, encoding="utf-8", newline="\n")
    import py_compile

    counts = {}
    for path in (qsa_path, index_path, inject_path):
        text = path.read_text(encoding="utf-8")
        counts[path.name] = text.count(MARKER)
        if "\r" in text:
            raise SystemExit("%s contains CR bytes" % path.name)
        py_compile.compile(str(path), doraise=True)
    if counts["qsa.py"] != 1 or counts["qsa_indexer.py"] != 1:
        raise SystemExit("marker counts unexpected: %s" % counts)
    if counts["qsa_mixed_prefill.py"] != 1:
        raise SystemExit("injected marker count unexpected: %s" % counts)
    print("QSA_MIXED_APPLIED ok (%d qsa edits, %d indexer edits, markers %s)"
          % (len(QSA_EDITS), len(INDEX_EDITS), counts))
    return 0


if __name__ == "__main__":
    sys.exit(main())
