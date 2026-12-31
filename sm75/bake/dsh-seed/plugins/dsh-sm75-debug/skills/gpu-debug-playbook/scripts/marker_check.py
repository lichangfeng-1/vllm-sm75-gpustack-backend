#!/usr/bin/env python3
"""marker_check.py — 日志三态判定（必有 / 必无 / 计数）。

用法:
  marker_check.py --log <file> \
      --must "Using opt-in SM75 CUDA recurrent GDN prefill kernel" \
      --must-not "Falling back to Triton" \
      --count "mixed grouped attention=3" \
      [--must "另一条必须出现的标记"] [--since-line N]

规则:
  --must      该正则在日志中必须 >=1 命中（缺 = FAIL）
  --must-not  该正则在日志中必须 0 命中（有 = FAIL）
  --count     "正则=最小次数"，命中数 < 最小 = FAIL
退出码: 0=全过; 1=有 FAIL; 2=输入错误。
提示: 本工具只做“正证”；日志缺席不能否证任何事（见 references/evidence-and-gates.md 缺证禁令）。
"""
import re
import sys


def scan(lines, pattern):
    rx = re.compile(pattern)
    hits = [i for i, ln in enumerate(lines) if rx.search(ln)]
    return hits


def main(argv):
    if "--log" not in argv:
        print(__doc__)
        return 2
    log_path = argv[argv.index("--log") + 1]
    since = 0
    if "--since-line" in argv:
        since = int(argv[argv.index("--since-line") + 1])
    with open(log_path, encoding="utf-8", errors="replace") as f:
        lines = f.read().splitlines()[since:]

    fails = 0
    total = 0
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("--must", "--must-not", "--count") and i + 1 < len(argv):
            spec = argv[i + 1]
            i += 2
        else:
            i += 1
            continue
        total += 1
        if a == "--count":
            if "=" not in spec:
                print("BAD_COUNT_SPEC", spec)
                fails += 1
                continue
            pat, need = spec.rsplit("=", 1)
            need = int(need)
            n = len(scan(lines, pat))
            ok = n >= need
            print(f"{'PASS' if ok else 'FAIL'} count>={need} hits={n} :: {pat}")
        else:
            n = len(scan(lines, spec))
            if a == "--must":
                ok = n >= 1
            else:
                ok = n == 0
            print(f"{'PASS' if ok else 'FAIL'} {a} hits={n} :: {spec}")
        if not ok:
            fails += 1

    print("MARKER_CHECK", "GREEN" if fails == 0 else f"RED fails={fails}/{total}")
    return 0 if fails == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))