#!/usr/bin/env python3
"""Widen SpecDecodingStats.num_verified_tokens_per_pos to n+1 (pure bugfix).

v1/spec_decode/metrics.py allocates the per-position lists with n entries but
observe_draft_stats_per_req() indexes num_verified_tokens_per_pos[i] for
i in range(num_verified_tokens), which can reach n+1. Only the verified list
is widened; accepted/draft stay n (assert num_accepted_tokens <= n bounds them).

Usage: python3 apply_spec_metrics_fix.py <site-packages>
"""
import pathlib
import sys

OLD = "num_verified_tokens_per_pos=[0] * num_spec_tokens,"
NEW = "num_verified_tokens_per_pos=[0] * (num_spec_tokens + 1),"


def main() -> int:
    site = pathlib.Path(sys.argv[1])
    met = site / "vllm/v1/spec_decode/metrics.py"
    if not met.is_file():
        raise SystemExit("unexpected layout: %s" % site)
    text = met.read_text()
    if NEW in text:
        raise SystemExit("spec metrics fix already applied")
    if text.count(OLD) != 1:
        raise SystemExit("metrics anchor count=%d" % text.count(OLD))
    met.write_text(text.replace(OLD, NEW))
    after = met.read_text()
    if after.count(NEW) != 1:
        raise SystemExit("metrics fix insertion failed")
    if after.count("num_accepted_tokens_per_pos=[0] * num_spec_tokens,") != 1:
        raise SystemExit("accepted list unexpectedly changed")
    if after.count("num_draft_tokens_per_pos=[0] * num_spec_tokens,") != 1:
        raise SystemExit("draft list unexpectedly changed")
    import py_compile
    py_compile.compile(str(met), doraise=True)
    print("SPEC_METRICS_FIX_APPLIED ok (num_verified_tokens_per_pos = [0] * (n + 1))")
    return 0


if __name__ == "__main__":
    sys.exit(main())
