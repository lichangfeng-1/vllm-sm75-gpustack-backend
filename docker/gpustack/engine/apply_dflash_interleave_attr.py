#!/usr/bin/env python3
"""Declare Qwen4ExpQSAImpl.supports_mtp_with_cp_non_trivial_interleave_size (env-gated).

vllm/v1/worker/cp_utils.py asserts layer_impl.supports_mtp_with_cp_non_trivial_interleave_size
when speculative_config is set and cp_kv_cache_interleave_size > 1. QSA's DCP path is
parameterized by interleave (indexer drives causality; 8-token verify rows run as
prefill rows), so declare it on Qwen4ExpQSAImpl behind VLLM_SM75_QWEN4_DFLASH=1
(default off = stock False; non-speculative paths are untouched either way).

Usage: python3 apply_dflash_interleave_attr.py <site-packages>
"""
import pathlib
import sys

ANCHOR = (
    "    can_return_lse_for_decode = True\n"
    "    supports_dcp = True\n"
    "    lse_base_on_e = False\n"
)
ATTR = "supports_mtp_with_cp_non_trivial_interleave_size"
INSERT = (
    "    supports_mtp_with_cp_non_trivial_interleave_size = (\n"
    '        os.environ.get("VLLM_SM75_QWEN4_DFLASH", "0") == "1"\n'
    "    )\n"
)


def main() -> int:
    site = pathlib.Path(sys.argv[1])
    qsa = site / "vllm/models/qwen4_exp/nvidia/qsa.py"
    if not qsa.is_file():
        raise SystemExit("unexpected layout: %s" % site)
    text = qsa.read_text()
    if ATTR in text:
        raise SystemExit("dflash interleave attr already applied")
    if "\nimport os\n" not in "\n" + text:
        raise SystemExit("qsa.py has no top-level 'import os'")
    if text.count(ANCHOR) != 1:
        raise SystemExit("qsa anchor count=%d" % text.count(ANCHOR))
    qsa.write_text(text.replace(ANCHOR, ANCHOR + INSERT))
    after = qsa.read_text()
    if after.count(ATTR) != 1:
        raise SystemExit("attr insertion failed: count=%d" % after.count(ATTR))
    if after.count(ANCHOR) != 1:
        raise SystemExit("anchor unexpectedly changed after insert")
    if after.count(ANCHOR + INSERT) != 1:
        raise SystemExit("attr is not placed directly after the anchor")
    import py_compile
    py_compile.compile(str(qsa), doraise=True)
    print("DFLASH_INTERLEAVE_ATTR_APPLIED ok (Qwen4ExpQSAImpl supports_mtp_with_cp_non_trivial_interleave_size env-gated)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
