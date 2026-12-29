#!/usr/bin/env python3
"""bench_probe.py — 并发×档位测速骨架（纯 stdlib，OpenAI 兼容端点）。

用途: 在没有面板/测速工具的机器上快速做「并发 N × 输入档」粗测；口径见
     references/perf-measurement.md（首趟弃用、三趟取中位、报极差）。

用法:
  bench_probe.py --base-url http://<HOST>:<PORT> --model <名> \
      --concurrency 4 --prompt-tokens 8192 --max-tokens 256 --reps 3 \
      [--timeout 300] [--dry-run]

说明:
  - prompt 由重复中文短句近似构造（真实 token 数由服务端 usage 回报）；
  - 非流式测量：per-request 总时长与 tokens/s（含 prefill 摊薄，属“粗测”）；
  - 输出 JSON 摘要到 stdout 并逐字节落盘（--out 可选）；
  - --dry-run 只打印配置并自检参数，不联网（用于离线验证）。
"""
import argparse
import json
import threading
import time
import urllib.request


def build_prompt(tokens_approx):
    unit = "大海很大，天空很蓝。"
    n = max(1, tokens_approx // 7)
    return unit * n


def fire(base, model, prompt, max_tokens, timeout, results, idx):
    body = json.dumps({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": 0,
    }).encode()
    req = urllib.request.Request(base + "/v1/chat/completions", data=body,
                                 headers={"Content-Type": "application/json"})
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            js = json.loads(r.read().decode())
        results.append({
            "idx": idx, "status": 200,
            "prompt_tokens": js.get("usage", {}).get("prompt_tokens"),
            "completion_tokens": js.get("usage", {}).get("completion_tokens"),
            "sec": round(time.time() - t, 3),
        })
    except Exception as e:  # noqa: BLE001 - 探针要带回所有失败形态
        results.append({"idx": idx, "status": "ERR",
                        "err": str(e)[:200], "sec": round(time.time() - t, 3)})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--concurrency", type=int, default=4)
    ap.add_argument("--prompt-tokens", type=int, default=8192)
    ap.add_argument("--max-tokens", type=int, default=256)
    ap.add_argument("--reps", type=int, default=1, help="重复趟数；首趟弃用，建议>=3")
    ap.add_argument("--timeout", type=int, default=300)
    ap.add_argument("--out", default="")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    prompt = build_prompt(a.prompt_tokens)
    if a.dry_run:
        print(json.dumps({"dry_run": True, "base_url": a.base_url, "model": a.model,
                          "concurrency": a.concurrency, "prompt_chars": len(prompt),
                          "max_tokens": a.max_tokens, "reps": a.reps}, ensure_ascii=False))
        print("DRY_RUN_OK")
        return 0

    all_reps = []
    for rep in range(a.reps):
        results = []
        ths = [threading.Thread(target=fire,
                                args=(a.base_url, a.model, prompt, a.max_tokens,
                                      a.timeout, results, i))
               for i in range(a.concurrency)]
        t0 = time.time()
        [t.start() for t in ths]
        [t.join() for t in ths]
        wall = round(time.time() - t0, 3)
        ok = [r for r in results if r["status"] == 200]
        per = [r["completion_tokens"] / r["sec"] for r in ok if r.get("sec")]
        all_reps.append({
            "rep": rep, "wall_sec": wall, "ok": len(ok), "fail": len(results) - len(ok),
            "prompt_tokens": ok[0]["prompt_tokens"] if ok else None,
            "per_req_tok_s_mean": round(sum(per) / len(per), 1) if per else None,
            "per_req_tok_s_min": round(min(per), 1) if per else None,
            "per_req_tok_s_max": round(max(per), 1) if per else None,
            "warmup_note": "首趟不作数（冷缓存）" if rep == 0 else "",
        })
        print(json.dumps(all_reps[-1], ensure_ascii=False))

    summary = {
        "config": {"base_url": a.base_url, "model": a.model,
                   "concurrency": a.concurrency, "max_tokens": a.max_tokens,
                   "prompt_tokens_reported": all_reps[0]["prompt_tokens"]},
        "reps": all_reps,
        "note": "非流式粗测：per_req_tok_s 含 prefill 摊薄；判据须同尺、首趟弃用。",
    }
    text = json.dumps(summary, ensure_ascii=False, indent=1)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(text)
        print("SAVED", a.out)
    bad = sum(r["fail"] for r in all_reps)
    print("BENCH_DONE", "ALL_OK" if bad == 0 else f"HAS_FAIL n={bad}")
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())