#!/usr/bin/env python3
"""r27win: test-only env switch to skip the KV cache memory-fit gate.

``vllm/v1/core/kv_cache_planning.py`` ``_check_enough_kv_cache_memory``
returns early after one ``SM75_KV_MEMORY_CHECK_SKIPPED`` line when
``VLLM_SM75_SKIP_KV_MEMORY_CHECK=1``.  Default (unset or any other value)
behaves exactly as upstream.  Diagnostics only: final configurations must
keep the gate enabled and confirm no ``SM75_KV_MEMORY_CHECK_SKIPPED`` in
startup logs.

Usage: python3 apply_kvmem_switch.py <site_packages_dir>
"""
import sys
from pathlib import Path

KV_REL = "vllm/v1/core/kv_cache_planning.py"

EDITS = [
    (
        "import_os",
        "import math\nfrom collections import defaultdict\n",
        "import math\nimport os\nfrom collections import defaultdict\n",
    ),
    (
        "skip_switch",
        "    after_warmup: bool = False,\n"
        ") -> None:\n"
        "    hint = _more_kv_cache_memory_hint(vllm_config, after_warmup=after_warmup)\n",
        "    after_warmup: bool = False,\n"
        ") -> None:\n"
        '    if os.environ.get("VLLM_SM75_SKIP_KV_MEMORY_CHECK") == "1":\n'
        "        print(\n"
        '            "SM75_KV_MEMORY_CHECK_SKIPPED available_memory=%s after_warmup=%s"\n'
        "            % (available_memory, after_warmup),\n"
        "            flush=True,\n"
        "        )\n"
        "        return\n"
        "    hint = _more_kv_cache_memory_hint(vllm_config, after_warmup=after_warmup)\n",
    ),
]


def _edit(text, name, old, new):
    old_hits = text.count(old)
    new_hits = text.count(new)
    if old_hits == 1 and new_hits == 0:
        return text.replace(old, new, 1), True
    if old_hits == 0 and new_hits == 1:
        return text, False
    print("SM75_KVMEM_EDIT_MISS %s old=%d new=%d" % (name, old_hits, new_hits))
    return None, False


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: apply_kvmem_switch.py <site_packages_dir>")
        return 2
    site = Path(sys.argv[1])
    path = site / KV_REL
    if not path.is_file():
        print("SM75_KVMEM_MISS %s" % path)
        return 1
    text = path.read_text(encoding="utf-8")
    changed = False
    for name, old, new in EDITS:
        text, edited = _edit(text, name, old, new)
        if text is None:
            return 1
        changed = changed or edited
    if changed:
        path.write_text(text, encoding="utf-8", newline="\n")
    text = path.read_text(encoding="utf-8")
    if text.count('VLLM_SM75_SKIP_KV_MEMORY_CHECK') != 1:
        print("SM75_KVMEM_CHECK_BAD env_refs=%d" % text.count("VLLM_SM75_SKIP_KV_MEMORY_CHECK"))
        return 1
    if text.count("SM75_KV_MEMORY_CHECK_SKIPPED") != 1:
        print("SM75_KVMEM_CHECK_BAD marker count=%d" % text.count("SM75_KV_MEMORY_CHECK_SKIPPED"))
        return 1
    if "import math\nimport os\n" not in text:
        print("SM75_KVMEM_CHECK_BAD import_os")
        return 1

    import py_compile

    py_compile.compile(str(path), doraise=True)
    print("SM75_KVMEM_SWITCH_APPLIED ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
