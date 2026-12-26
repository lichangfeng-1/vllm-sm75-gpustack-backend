#!/usr/bin/env python3
"""r23fp16: SM75 QSA prefill GEMM raw-logits fp16 variant (env-gated).

Builds on the r23gemm injection in qsa_indexer.py. Only when
VLLM_SM75_QSA_PREFILL_GEMM_FP16=1, the per-slab raw score buffer switches
from fp32 to fp16:

* torch.mm(..., out_dtype=torch.float16): cuBLAS keeps fp32 accumulation
  (allow_fp16_accumulation stays False); only the output store is rounded.
* clamp_min_(0) runs on the fp16 buffer. Round-to-nearest is monotone, so
  relu commutes with the cast.
* .sum(1, dtype=torch.float32) keeps the head reduction in fp32.

Effect: raw intermediate traffic halves (mm store + clamp R/W + sum R) while
selection stays exact top-k over per-slab candidates, -1 padded. Unset env
keeps the r23gemm fp32 raw path byte-for-byte.

Gates: inherited from r23gemm (env GEMM=1, max_seq_len>32768, single
request, SM75 fp16 Q/K, outside graph capture). This patch adds the FP16
sub-gate inside the GEMM path only.

Usage: python3 apply_qsa_gemm_fp16.py <site_packages_dir> [--dry-run]
"""
import hashlib
import pathlib
import sys

MARKER = "R23FP16_PATCH_APPLIED"
R23_MARKER = "R23GEMM_PATCH_APPLIED"

ANCHOR_ENV = '_GEMM_DEBUG_ENV = "VLLM_SM75_QSA_PREFILL_GEMM_DEBUG"\n'

REPL_ENV = (
    '_GEMM_DEBUG_ENV = "VLLM_SM75_QSA_PREFILL_GEMM_DEBUG"\n'
    "# R23FP16_PATCH_APPLIED\n"
    '_GEMM_FP16_ENV = "VLLM_SM75_QSA_PREFILL_GEMM_FP16"\n'
)

ANCHOR_DOC = (
    "    token_topk // compress_ratio block indices per row, -1 padded.\n"
    '    """\n'
    "    block_topk = token_topk // compress_ratio\n"
)

REPL_DOC = (
    "    token_topk // compress_ratio block indices per row, -1 padded.\n"
    '    """\n'
    "    import os\n"
    "\n"
    "    # r23fp16: raw score storage switch "
    "(VLLM_SM75_QSA_PREFILL_GEMM_FP16).\n"
    '    fp16_raw = os.environ.get(_GEMM_FP16_ENV, "0") == "1"\n'
    "    block_topk = token_topk // compress_ratio\n"
)

ANCHOR_MM = (
    "                scores = torch.mm(\n"
    "                    q_flat[start * heads : stop * heads],\n"
    "                    keys.t(),\n"
    "                    out_dtype=torch.float32,\n"
    "                )\n"
    "                scores.clamp_min_(0.0)\n"
    "                scores = scores.view(count, heads, slab_stop - slab).sum(1)\n"
)

REPL_MM = (
    "                if fp16_raw:\n"
    "                    scores = torch.mm(\n"
    "                        q_flat[start * heads : stop * heads],\n"
    "                        keys.t(),\n"
    "                        out_dtype=torch.float16,\n"
    "                    )\n"
    "                    scores.clamp_min_(0.0)\n"
    "                    scores = scores.view(\n"
    "                        count, heads, slab_stop - slab\n"
    "                    ).sum(1, dtype=torch.float32)\n"
    "                else:\n"
    "                    scores = torch.mm(\n"
    "                        q_flat[start * heads : stop * heads],\n"
    "                        keys.t(),\n"
    "                        out_dtype=torch.float32,\n"
    "                    )\n"
    "                    scores.clamp_min_(0.0)\n"
    "                    scores = scores.view(count, heads, slab_stop - slab).sum(1)\n"
)

ANCHOR_LOG = (
    '            "SM75 QSA prefill GEMM indexer active: rows=%d shard=[%d,%d) "\n'
    '            "row_block=%d slab=%d block_topk=%d",\n'
    "            rows, shard_start, shard_end, row_block, _GEMM_COL_SLAB,\n"
    "            token_topk // compress_ratio,\n"
)

REPL_LOG = (
    '            "SM75 QSA prefill GEMM indexer active: rows=%d shard=[%d,%d) "\n'
    '            "row_block=%d slab=%d block_topk=%d fp16_raw=%d",\n'
    "            rows, shard_start, shard_end, row_block, _GEMM_COL_SLAB,\n"
    "            token_topk // compress_ratio,\n"
    '            int(os.environ.get(_GEMM_FP16_ENV, "0") == "1"),\n'
)

EDITS = (
    ("env", ANCHOR_ENV, REPL_ENV),
    ("doc", ANCHOR_DOC, REPL_DOC),
    ("mm", ANCHOR_MM, REPL_MM),
    ("log", ANCHOR_LOG, REPL_LOG),
)


def main() -> int:
    dry = "--dry-run" in sys.argv
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    site = pathlib.Path(args[0])
    target = site / "vllm/models/qwen4_exp/nvidia/ops/qsa_indexer.py"
    if not target.is_file():
        raise SystemExit("unexpected layout: %s" % target)
    text = target.read_text(encoding="utf-8")
    if MARKER in text:
        raise SystemExit("%s already carries the r23fp16 patch" % target.name)
    if R23_MARKER not in text:
        raise SystemExit("%s lacks the r23gemm base patch" % target.name)
    for name, anchor, _ in EDITS:
        count = text.count(anchor)
        if count != 1:
            raise SystemExit("%s anchor count=%d (expect 1)" % (name, count))
    patched = text
    for _, anchor, repl in EDITS:
        patched = patched.replace(anchor, repl)

    if dry:
        digest = hashlib.sha256(patched.encode("utf-8")).hexdigest()
        print("QSA_GEMM_FP16_DRYRUN ok lines=%d sha256_after=%s"
              % (patched.count("\n"), digest))
        return 0

    target.write_text(patched, encoding="utf-8", newline="\n")
    text = target.read_text(encoding="utf-8")
    markers = text.count(MARKER)
    if markers != 1:
        raise SystemExit("marker count=%d (expect 1)" % markers)
    if "\r" in text:
        raise SystemExit("%s contains CR bytes" % target.name)
    import py_compile

    py_compile.compile(str(target), doraise=True)
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    print("QSA_GEMM_FP16_APPLIED ok marker=%d lines=%d sha256=%s"
          % (markers, text.count("\n"), digest))
    return 0


if __name__ == "__main__":
    sys.exit(main())
