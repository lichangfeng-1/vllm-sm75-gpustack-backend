#!/usr/bin/env python3
"""selfband.py — 自复现带标定与两臂对拍（logprob 带内判据）。

用法:
  selfband.py selfband <arm.json> [--reps]         # 同臂多跑 → 标定噪声带
  selfband.py compare  <armA.json> <armB.json> [--band band.json]
  selfband.py selftest                              # 内置自测（无需外部数据）

输入 JSON: {"samples": [[lp1, lp2, ...], [lp1, ...], ...]}   # 每跑一份 logprob 序列
       或 {"logprobs": [lp1, lp2, ...]}                     # 单份

默认带内判据: 无非有限值 ∧ p50<=max(6e-3,2*band_p50) ∧ p99<=max(1.0,2*band_p99)
              ∧ 不存在 >=32 位连续段 |Δ|>2
PASS 仅表示“无灾难级差异”，不得宣称“已修复”。
"""
import json
import math
import sys


def _load_samples(path):
    with open(path, encoding="utf-8") as f:
        js = json.load(f)
    if "samples" in js:
        return [list(map(float, s)) for s in js["samples"]]
    if "logprobs" in js:
        return [list(map(float, js["logprobs"]))]
    raise SystemExit("BAD_INPUT: need samples or logprobs")


def _delta(a, b):
    n = min(len(a), len(b))
    out = []
    for i in range(n):
        x, y = a[i], b[i]
        if any(math.isnan(v) or math.isinf(v) for v in (x, y)):
            out.append(float("nan"))
        else:
            out.append(abs(x - y))
    return out


def _stats(deltas):
    finite = [d for d in deltas if not math.isnan(d)]
    nan_cnt = len(deltas) - len(finite)
    if not finite:
        return {"n": 0, "nan": nan_cnt, "p50": None, "p99": None, "long2": 0}
    s = sorted(finite)
    def pct(q):
        return s[min(len(s) - 1, max(0, int(round(q * (len(s) - 1)))))]
    long2 = best = 0
    for d in deltas:
        if not math.isnan(d) and d > 2:
            best += 1
            long2 = max(long2, best)
        else:
            best = 0
    return {"n": len(finite), "nan": nan_cnt, "p50": pct(0.5),
            "p99": pct(0.99), "long2": long2}


def selfband(path):
    samples = _load_samples(path)
    if len(samples) < 2:
        raise SystemExit("SELFBAND_NEEDS>=2 samples")
    pairs = []
    for i in range(len(samples)):
        for j in range(i + 1, len(samples)):
            pairs.append(_stats(_delta(samples[i], samples[j])))
    worst = {
        "pairs": len(pairs),
        "nan": max(p["nan"] for p in pairs),
        "p50": max(p["p50"] or 0 for p in pairs),
        "p99": max(p["p99"] or 0 for p in pairs),
        "long2": max(p["long2"] for p in pairs),
    }
    print(json.dumps(worst, ensure_ascii=False))
    if worst["nan"] > 0:
        print("SELFBAND_INVALID: non-finite values in same-arm repeats")
        return 2
    print("SELFBAND_OK band_p50=%.3e band_p99=%.3e" % (worst["p50"], worst["p99"]))
    return 0


def compare(pa, pb, band_path=None):
    a = _load_samples(pa)[0]
    b = _load_samples(pb)[0]
    st = _stats(_delta(a, b))
    band = None
    if band_path:
        with open(band_path, encoding="utf-8") as f:
            band = json.load(f)
    th_p50 = max(6e-3, 2 * band["p50"]) if band else 6e-3
    th_p99 = max(1.0, 2 * band["p99"]) if band else 1.0
    ok = (st["nan"] == 0 and st["p50"] is not None
          and st["p50"] <= th_p50 and st["p99"] <= th_p99 and st["long2"] < 32)
    print(json.dumps(st, ensure_ascii=False))
    print("THRESH p50<=%.3e p99<=%.3e long2<32" % (th_p50, th_p99))
    print("VERDICT", "PASS_NO_CATASTROPHIC_DIFF" if ok else "FAIL")
    return 0 if ok else 1


def selftest():
    # 构造：同臂噪声小、两臂差异小 → compare PASS；两臂大段差异 → FAIL
    import tempfile, os
    base = [math.log(0.9) + i * 1e-6 for i in range(200)]
    noisy = [v + (1e-3 if i % 2 else -1e-3) for i, v in enumerate(base)]
    shifted = [v + 3.0 for v in base[:50]] + base[50:]
    with tempfile.TemporaryDirectory() as td:
        p1 = os.path.join(td, "a.json")
        p2 = os.path.join(td, "b.json")
        p3 = os.path.join(td, "c.json")
        json.dump({"samples": [base, noisy]}, open(p1, "w"))
        json.dump({"logprobs": noisy}, open(p2, "w"))
        json.dump({"logprobs": shifted}, open(p3, "w"))
        rc1 = selfband(p1)
        rc2 = compare(p2, p3)
        rc3 = compare(p1, p2)
    ok = rc1 == 0 and rc2 == 1 and rc3 == 0
    print("SELFTEST", "GREEN" if ok else "RED")
    return 0 if ok else 3


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 1
    cmd = argv[1]
    if cmd == "selftest":
        return selftest()
    if cmd == "selfband":
        return selfband(argv[2])
    if cmd == "compare":
        band = None
        if "--band" in argv:
            band = argv[argv.index("--band") + 1]
        return compare(argv[2], argv[3], band)
    print("UNKNOWN_CMD", cmd)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))