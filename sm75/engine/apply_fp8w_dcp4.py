#!/usr/bin/env python3
"""r27win: SM75_FP8_WINDOWS gates adapted to DCP4 (post-seal, exactly-once).

Edits on the sealed/r26cfg engine tree:
* vllm/models/qwen4_exp/nvidia/qsa.py
  - Qwen4ExpQSANvidiaMetadataBuilder.__init__: ``enable_prefill_windows``
    gate ``decode_context_parallel_size == 2`` -> ``in (2, 4)``; one-shot
    ``SM75_FP8_WINDOWS_ACTIVE`` print with the builder flag.
  - Qwen4ExpQSAImpl.__init__: ``self.fp8_windows`` gate
    ``self.dcp_world_size == 2`` -> ``in (2, 4)``; one-shot
    ``SM75_FP8_WINDOWS_ACTIVE`` print with the impl flag.
  - NVFP4-only DCP2 gates (``qsa.py:523`` / ``:889``) stay untouched.
* vllm/models/qwen4_exp/nvidia/ops/qsa_prefill_sm75.py
  - prefill_dcp: ``dcp_world_size != 2`` -> ``dcp_world_size not in (2, 4)``.

Usage: python3 apply_fp8w_dcp4.py <site_packages_dir>
"""
import re
import sys
from pathlib import Path

MARKER = "SM75_FP8_WINDOWS_ACTIVE"
QSA_REL = "vllm/models/qwen4_exp/nvidia/qsa.py"
PREFILL_REL = "vllm/models/qwen4_exp/nvidia/ops/qsa_prefill_sm75.py"

QSA_EDITS = [
    (
        "builder_gate",
        "            and vllm_config.parallel_config.decode_context_parallel_size == 2\n",
        "            and vllm_config.parallel_config.decode_context_parallel_size in (2, 4)\n",
    ),
    (
        "builder_log",
        '            and os.getenv("SM75_PREFILL_ROUTE", "auto") != "legacy"\n'
        "        )\n"
        "        self.block_size = text_config.indexer_compress_ratio\n",
        '            and os.getenv("SM75_PREFILL_ROUTE", "auto") != "legacy"\n'
        "        )\n"
        '        if not getattr(type(self), "_sm75_fp8w_builder_logged", False):\n'
        "            type(self)._sm75_fp8w_builder_logged = True\n"
        "            print(\n"
        '                "SM75_FP8_WINDOWS_ACTIVE stage=builder dcp=%s enable_prefill_windows=%s"\n'
        "                % (\n"
        "                    vllm_config.parallel_config.decode_context_parallel_size,\n"
        "                    self.enable_prefill_windows,\n"
        "                ),\n"
        "                flush=True,\n"
        "            )\n"
        "        self.block_size = text_config.indexer_compress_ratio\n",
    ),
    (
        "impl_gate",
        "            and self.dcp_world_size == 2 and index_group is None and head_size == 256\n",
        "            and self.dcp_world_size in (2, 4) and index_group is None and head_size == 256\n",
    ),
    (
        "impl_log",
        "            and num_kv_heads == 1 and current_platform.get_device_capability() == (7, 5)\n"
        "        )\n"
        "        self.storage_dim = nvfp4_kv_cache_full_dim(head_size) if self.nvfp4 else head_size\n",
        "            and num_kv_heads == 1 and current_platform.get_device_capability() == (7, 5)\n"
        "        )\n"
        '        if not getattr(type(self), "_sm75_fp8w_impl_logged", False):\n'
        "            type(self)._sm75_fp8w_impl_logged = True\n"
        "            print(\n"
        '                "SM75_FP8_WINDOWS_ACTIVE stage=impl dcp=%s fp8_windows=%s"\n'
        "                % (self.dcp_world_size, self.fp8_windows),\n"
        "                flush=True,\n"
        "            )\n"
        "        self.storage_dim = nvfp4_kv_cache_full_dim(head_size) if self.nvfp4 else head_size\n",
    ),
]

PREFILL_EDIT = (
    "prefill_dcp_gate",
    "            or req_idx < 0 or global_seq <= 0 or dcp_world_size != 2\n",
    "            or req_idx < 0 or global_seq <= 0 or dcp_world_size not in (2, 4)\n",
)


def _edit(text, name, old, new):
    old_hits = text.count(old)
    new_hits = text.count(new)
    if old_hits == 1 and new_hits == 0:
        return text.replace(old, new, 1), True
    if old_hits == 0 and new_hits == 1:
        return text, False
    print("SM75_FP8W_EDIT_MISS %s old=%d new=%d" % (name, old_hits, new_hits))
    return None, False


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: apply_fp8w_dcp4.py <site_packages_dir>")
        return 2
    site = Path(sys.argv[1])
    qsa_path = site / QSA_REL
    prefill_path = site / PREFILL_REL
    for path in (qsa_path, prefill_path):
        if not path.is_file():
            print("SM75_FP8W_MISS %s" % path)
            return 1

    qsa = qsa_path.read_text(encoding="utf-8")
    changed = False
    for name, old, new in QSA_EDITS:
        qsa, edited = _edit(qsa, name, old, new)
        if qsa is None:
            return 1
        changed = changed or edited
    if changed:
        qsa_path.write_text(qsa, encoding="utf-8", newline="\n")
    qsa = qsa_path.read_text(encoding="utf-8")
    if qsa.count("decode_context_parallel_size in (2, 4)") != 1:
        print("SM75_FP8W_CHECK_BAD builder_gate")
        return 1
    if qsa.count("self.dcp_world_size in (2, 4) and index_group is None and head_size == 256") != 1:
        print("SM75_FP8W_CHECK_BAD impl_gate")
        return 1
    if qsa.count(MARKER) != 2:
        print("SM75_FP8W_CHECK_BAD marker count=%d" % qsa.count(MARKER))
        return 1
    if qsa.count("decode_context_parallel_size == 2") != 0:
        print("SM75_FP8W_CHECK_BAD old_builder_gate")
        return 1
    if qsa.count("self.dcp_world_size == 2") != 0:
        print("SM75_FP8W_CHECK_BAD old_impl_gate")
        return 1
    # NVFP4-only DCP2 gates must stay untouched (qsa.py:523 / :889).
    if len(re.findall(r"self\.dcp_world_size != 2", qsa)) != 2:
        print("SM75_FP8W_CHECK_BAD nvfp4_gates count=%d" % qsa.count("self.dcp_world_size != 2"))
        return 1

    prefill = prefill_path.read_text(encoding="utf-8")
    prefill, edited = _edit(prefill, *PREFILL_EDIT)
    if prefill is None:
        return 1
    if edited:
        prefill_path.write_text(prefill, encoding="utf-8", newline="\n")
    prefill = prefill_path.read_text(encoding="utf-8")
    if prefill.count("dcp_world_size not in (2, 4)") != 1:
        print("SM75_FP8W_CHECK_BAD prefill_gate")
        return 1
    if prefill.count("dcp_world_size != 2") != 0:
        print("SM75_FP8W_CHECK_BAD old_prefill_gate")
        return 1

    import py_compile

    py_compile.compile(str(qsa_path), doraise=True)
    py_compile.compile(str(prefill_path), doraise=True)
    print("SM75_FP8W_DCP4_APPLIED ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
