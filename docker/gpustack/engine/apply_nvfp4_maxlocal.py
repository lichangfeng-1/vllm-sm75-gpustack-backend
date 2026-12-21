#!/usr/bin/env python3
"""r34nvfp4: SM75_NVFP4_MAX_LOCAL length gate on the NVFP4 (non-fp8) prefill path (post-seal, exactly-once).

Edits on the sealed/r33nofm engine tree:
* vllm/models/qwen4_exp/nvidia/ops/qsa_prefill_sm75.py
  - module level: ``_NLIM = int(os.environ.get("SM75_NVFP4_MAX_LOCAL", "16384"))``
    plus one ``SM75_NVFP4_MAX_LOCAL=<n>`` line at import.
  - prefill_dcp: non-fp8 only: when ``not fp8`` and ``_MODE != "fa2"`` and
    ``_NLIM > 0`` and the rank-0 local length exceeds ``_NLIM`` return None so
    long histories fall back to the sparse split-K path. The rank-0 local
    length is the maximum across the DCP ranks, so every rank takes the same
    branch. ``_NLIM=0`` restores the old behavior.

Usage: python3 apply_nvfp4_maxlocal.py <site_packages_dir>
"""
import sys
from pathlib import Path

PREFILL_REL = "vllm/models/qwen4_exp/nvidia/ops/qsa_prefill_sm75.py"

EDITS = [
    (
        "nlim_decl",
        '_MODE = os.environ.get("SM75_NVFP4_PREFILL", "auto")\n'
        '_WINDOW = int(os.environ.get("SM75_NVFP4_WINDOW", "16384"))\n'
        'if _MODE not in ("auto", "off", "fa2") or _WINDOW not in (8192, 16384):\n',
        '_MODE = os.environ.get("SM75_NVFP4_PREFILL", "auto")\n'
        '_WINDOW = int(os.environ.get("SM75_NVFP4_WINDOW", "16384"))\n'
        '_NLIM = int(os.environ.get("SM75_NVFP4_MAX_LOCAL", "16384"))\n'
        'print("SM75_NVFP4_MAX_LOCAL=%d" % _NLIM, flush=True)\n'
        'if _MODE not in ("auto", "off", "fa2") or _WINDOW not in (8192, 16384):\n',
    ),
    (
        "nlim_gate",
        "    if (fp8 or _MODE == \"auto\") and length > 65536:\n"
        "        return None\n"
        "    if length == 0 or not local_indices.shape[1]:\n",
        "    if (fp8 or _MODE == \"auto\") and length > 65536:\n"
        "        return None\n"
        "    if (not fp8) and _MODE != \"fa2\" and _NLIM > 0:\n"
        "        # Rank-consistent gate: rank-0 local length (max across ranks).\n"
        "        if local_length(global_seq, dcp_world_size, 0, interleave_size) > _NLIM:\n"
        "            return None\n"
        "    if length == 0 or not local_indices.shape[1]:\n",
    ),
]


def _edit(text, name, old, new):
    old_hits = text.count(old)
    new_hits = text.count(new)
    if old_hits == 1 and new_hits == 0:
        return text.replace(old, new, 1), True
    if old_hits == 0 and new_hits == 1:
        return text, False
    print("SM75_NVFP4_MAXLOCAL_EDIT_MISS %s old=%d new=%d" % (name, old_hits, new_hits))
    return None, False


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: apply_nvfp4_maxlocal.py <site_packages_dir>")
        return 2
    site = Path(sys.argv[1])
    prefill_path = site / PREFILL_REL
    if not prefill_path.is_file():
        print("SM75_NVFP4_MAXLOCAL_MISS %s" % prefill_path)
        return 1

    prefill = prefill_path.read_text(encoding="utf-8")
    changed = False
    for name, old, new in EDITS:
        prefill, edited = _edit(prefill, name, old, new)
        if prefill is None:
            return 1
        changed = changed or edited
    if changed:
        prefill_path.write_text(prefill, encoding="utf-8", newline="\n")

    prefill = prefill_path.read_text(encoding="utf-8")
    if prefill.count('_NLIM = int(os.environ.get("SM75_NVFP4_MAX_LOCAL", "16384"))') != 1:
        print("SM75_NVFP4_MAXLOCAL_CHECK_BAD nlim_decl")
        return 1
    if prefill.count('if (not fp8) and _MODE != "fa2" and _NLIM > 0:') != 1:
        print("SM75_NVFP4_MAXLOCAL_CHECK_BAD nlim_gate")
        return 1
    if prefill.count("local_length(global_seq, dcp_world_size, 0, interleave_size) > _NLIM") != 1:
        print("SM75_NVFP4_MAXLOCAL_CHECK_BAD rank0_len")
        return 1
    if prefill.count('if (fp8 or _MODE == "auto") and length > 65536:') != 1:
        print("SM75_NVFP4_MAXLOCAL_CHECK_BAD nvfp4_65536_gate")
        return 1
    if prefill.count("dcp_world_size not in (2, 4)") != 1:
        print("SM75_NVFP4_MAXLOCAL_CHECK_BAD r27win_gate")
        return 1
    if prefill.count('_MODE = os.environ.get("SM75_NVFP4_PREFILL", "auto")') != 1:
        print("SM75_NVFP4_MAXLOCAL_CHECK_BAD nvfp4_mode")
        return 1

    import py_compile

    py_compile.compile(str(prefill_path), doraise=True)
    print("SM75_NVFP4_MAXLOCAL_APPLIED ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
