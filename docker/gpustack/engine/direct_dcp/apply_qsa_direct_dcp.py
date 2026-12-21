#!/usr/bin/env python3
"""C4: SM75 direct symmetric-memory DCP merge for QSA (upstream P1.2, env-gated).

Applies on top of r33decff (10i r33wmma + 10j r33decode already applied):
* NEW  vllm/models/qwen4_exp/nvidia/ops/qsa_direct_dcp_fp32.py
  (+ qwen4_sm75_dcp_direct_fp32.so beside it, installed by the Dockerfile)
* EDIT vllm/models/qwen4_exp/nvidia/qsa.py
  - Qwen4ExpQSAImpl._attend_dcp: short-circuit `cp_lse_ag_out_rs` with
    `workspace.lse_reduce(partial_out, partial_lse, self.lse_base_on_e)` when
    the workspace exists, the batch fits and partial_out is fp32.
  - Qwen4ExpQSAAttention.__init__: build the workspace after the N33
    `_fp8_lut` warmup block behind VLLM_SM75_DIRECT_DCP=1 (default 0).
  - module logger: r33decff qsa.py has no logger; inject init_logger(__name__)
    the same way upstream beta2 does (import after _custom_ops, def before
    _request_spans).

Adaptations vs upstream beta2 (r33decff has no vllm.sm75_config):
* env read directly: os.environ.get("VLLM_SM75_DIRECT_DCP", "0") == "1".
* sm75_p2p_ok(ranks) -> len(_dcp_grp.ranks) in (2, 4); workspace build is
  wrapped in try/except, failure leaves the workspace None and the merge
  falls back to cp_lse_ag_out_rs.
* workspace module lives in nvidia/ops/ (with qsa_sm75_paged.py), so the
  import is `from .ops.qsa_direct_dcp_fp32 import get_fp32_workspace`.

Exactly-once: refuses when the marker is already present; anchor counts must
be exactly 1 each. Output keeps LF line endings.

Usage: python3 apply_qsa_direct_dcp.py <site_packages> [<direct_dcp_dir>]
"""
import pathlib
import py_compile
import shutil
import sys

MARKER = "VLLM_SM75_DIRECT_DCP"
NEW_FILE = "qsa_direct_dcp_fp32.py"
SO_FILE = "qwen4_sm75_dcp_direct_fp32.so"

LOGGER_IMPORT_ANCHOR = "from vllm import _custom_ops as ops\n"
LOGGER_IMPORT_REPLACEMENT = (
    "from vllm import _custom_ops as ops\n"
    "from vllm.logger import init_logger\n"
)

LOGGER_DEF_ANCHOR = "def _request_spans(cm, num_decodes, num_decode_tokens):\n"
LOGGER_DEF_REPLACEMENT = (
    "logger = init_logger(__name__)\n"
    "\n"
    "\n"
    "def _request_spans(cm, num_decodes, num_decode_tokens):\n"
)

MERGE_ANCHOR = (
    "        merged = cp_lse_ag_out_rs(\n"
    "            partial_out,\n"
    "            partial_lse,\n"
    "            group,\n"
    "            ctx=self._dcp_combine_ctx,\n"
    "            is_lse_base_on_e=self.lse_base_on_e,\n"
    "        )\n"
    "        output.copy_(merged * torch.sigmoid(output_gate.view_as(merged).float()))\n"
)
MERGE_SHORTCUT = (
    "        workspace = getattr(self, 'direct_sm75_dcp_workspace', None)\n"
    "        if (\n"
    "            workspace is not None\n"
    "            and query.shape[0] <= workspace.max_tokens\n"
    "            and partial_out.dtype == torch.float32\n"
    "        ):\n"
    "            logger.info_once(\n"
    '                "SM75 QSA direct DCP%d merge, %d rows (max=%d).",\n'
    "                self.dcp_world_size, query.shape[0], workspace.max_tokens,\n"
    "            )\n"
    "            merged = workspace.lse_reduce(partial_out, partial_lse, self.lse_base_on_e)\n"
    "            output.copy_(merged * torch.sigmoid(output_gate.view_as(merged).float()))\n"
    "            return\n"
)
MERGE_REPLACEMENT = MERGE_SHORTCUT + MERGE_ANCHOR

INIT_ANCHOR = (
    "        if (\n"
    "            fp16_sm75\n"
    '            and os.environ.get("VLLM_SM75_QSA_ATTN_CUDA", "0") == "1"\n'
    '            and os.environ.get("VLLM_SM75_QSA_ATTN_DECODE", "0") == "1"\n'
    "        ):\n"
    "            from .ops.qsa_sm75_paged import _fp8_lut\n"
    "            _fp8_lut(\n"
    '                torch.device("cuda", torch.cuda.current_device()),\n'
    "                self.impl.nvfp4,\n"
    "            )\n"
)
INIT_BLOCK = (
    "        self.impl.direct_sm75_dcp_workspace = None\n"
    "        _dcp_sz = parallel_config.decode_context_parallel_size\n"
    "        if (\n"
    "            fp16_sm75\n"
    '            and os.environ.get("VLLM_SM75_DIRECT_DCP", "0") == "1"\n'
    "            and tp_size in (4, 8)\n"
    "            and _dcp_sz in (2, 4)\n"
    "            and vllm_config.scheduler_config.max_num_seqs <= 16\n"
    "            and 1 <= self._max_decode_query_len <= 16\n"
    "            and self.head_dim == 256\n"
    "            and self.num_heads * _dcp_sz in (4, 8)\n"
    "            and not parallel_config.use_ubatching\n"
    "        ):\n"
    "            from vllm.distributed.parallel_state import get_dcp_group\n"
    "            _dcp_grp = get_dcp_group()\n"
    "            if len(_dcp_grp.ranks) in (2, 4):\n"
    "                try:\n"
    "                    from .ops.qsa_direct_dcp_fp32 import get_fp32_workspace\n"
    "                    max_direct_tokens = max(\n"
    "                        8,\n"
    "                        vllm_config.scheduler_config.max_num_seqs\n"
    "                        * self._max_decode_query_len,\n"
    "                    )\n"
    "                    self.impl.direct_sm75_dcp_workspace = get_fp32_workspace(\n"
    "                        _dcp_grp.device_group,\n"
    '                        torch.device("cuda", torch.cuda.current_device()),\n'
    "                        max_direct_tokens, self.num_heads, self.head_dim,\n"
    "                    )\n"
    "                except Exception as exc:\n"
    "                    logger.warning_once(\n"
    '                        "SM75 direct DCP workspace init failed: %r", exc\n'
    "                    )\n"
)
INIT_REPLACEMENT = INIT_ANCHOR + INIT_BLOCK

PATCHES = (
    ("logger-import", LOGGER_IMPORT_ANCHOR, LOGGER_IMPORT_REPLACEMENT),
    ("logger-def", LOGGER_DEF_ANCHOR, LOGGER_DEF_REPLACEMENT),
    ("merge-shortcut", MERGE_ANCHOR, MERGE_REPLACEMENT),
    ("init-workspace", INIT_ANCHOR, INIT_REPLACEMENT),
)

POST_COUNTS = (
    ("marker", MARKER, 1),
    ("direct-workspace-attr", "direct_sm75_dcp_workspace", 3),
    ("lse-reduce-call", "workspace.lse_reduce(", 1),
    ("workspace-import", "from .ops.qsa_direct_dcp_fp32 import get_fp32_workspace", 1),
    ("logger-import", "from vllm.logger import init_logger", 1),
    ("logger-def", "logger = init_logger(__name__)", 1),
    ("logger-info-once", "logger.info_once(", 1),
    ("logger-warning-once", "logger.warning_once(", 1),
    ("fallback-call", "merged = cp_lse_ag_out_rs(", 1),
)


def main() -> int:
    if len(sys.argv) not in (2, 3):
        print("usage: apply_qsa_direct_dcp.py <site_packages_dir> [<direct_dcp_dir>]")
        return 2
    site = pathlib.Path(sys.argv[1])
    if len(sys.argv) == 3:
        src = pathlib.Path(sys.argv[2])
    else:
        here = pathlib.Path(__file__).resolve().parent
        src = here / "direct_dcp" if (here / "direct_dcp").is_dir() else here
    nvidia = site / "vllm/models/qwen4_exp/nvidia"
    ops = nvidia / "ops"
    nqsa = nvidia / "qsa.py"
    if not nqsa.is_file() or not ops.is_dir():
        print("DIRECT_DCP_FAIL unexpected vllm layout: %s" % site)
        return 1
    if not (src / NEW_FILE).is_file():
        print("DIRECT_DCP_FAIL missing %s" % (src / NEW_FILE))
        return 1
    if not (ops / SO_FILE).is_file():
        print("DIRECT_DCP_FAIL missing %s" % (ops / SO_FILE))
        return 1
    if (ops / NEW_FILE).exists():
        print("DIRECT_DCP_FAIL refusing to overwrite existing ops/%s" % NEW_FILE)
        return 1

    text = nqsa.read_bytes().decode("utf-8")
    if "\r" in text:
        print("DIRECT_DCP_FAIL nvidia/qsa.py is not LF-only")
        return 1
    if MARKER in text or "direct_sm75_dcp_workspace" in text:
        print("DIRECT_DCP_FAIL nvidia/qsa.py already contains the direct DCP layer")
        return 1
    if "from .ops.qsa_sm75_paged import _fp8_lut" not in text:
        print("DIRECT_DCP_FAIL nvidia/qsa.py lacks the N33 _fp8_lut warmup block")
        return 1
    fallback_before = text.count("cp_lse_ag_out_rs")
    for name, anchor, _ in PATCHES:
        count = text.count(anchor)
        if count != 1:
            print("DIRECT_DCP_FAIL %s anchor count=%d" % (name, count))
            return 1

    for _, anchor, replacement in PATCHES:
        text = text.replace(anchor, replacement, 1)

    for label, needle, expected in POST_COUNTS:
        count = text.count(needle)
        if count != expected:
            print("DIRECT_DCP_FAIL post-patch %s=%d (expected %d)" % (
                label, count, expected))
            return 1
    if text.count("cp_lse_ag_out_rs") != fallback_before:
        print("DIRECT_DCP_FAIL cp_lse_ag_out_rs count changed: %d -> %d" % (
            fallback_before, text.count("cp_lse_ag_out_rs")))
        return 1
    if "\r" in text:
        print("DIRECT_DCP_FAIL output is not LF-only")
        return 1
    compile(text, str(nqsa), "exec")

    py_text = (src / NEW_FILE).read_bytes().decode("utf-8")
    if "\r" in py_text:
        print("DIRECT_DCP_FAIL %s is not LF-only" % NEW_FILE)
        return 1
    if py_text.count('_LIBRARY = "%s"' % SO_FILE) != 1:
        print("DIRECT_DCP_FAIL %s missing _LIBRARY = \"%s\"" % (NEW_FILE, SO_FILE))
        return 1
    if "Path(__file__).with_name(_LIBRARY)" not in py_text:
        print("DIRECT_DCP_FAIL %s missing Path(__file__).with_name(_LIBRARY)" % NEW_FILE)
        return 1
    if "direct_dcp_a2a_lse_reduce" not in py_text:
        print("DIRECT_DCP_FAIL %s missing direct_dcp_a2a_lse_reduce op" % NEW_FILE)
        return 1
    compile(py_text, str(ops / NEW_FILE), "exec")

    shutil.copyfile(src / NEW_FILE, ops / NEW_FILE)
    nqsa.write_bytes(text.encode("utf-8"))
    py_compile.compile(str(nqsa), doraise=True)
    py_compile.compile(str(ops / NEW_FILE), doraise=True)
    print("DIRECT_DCP_APPLIED nvidia/qsa.py lines=%d ops/%s lines=%d" % (
        len(text.splitlines()), NEW_FILE, len(py_text.splitlines())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
