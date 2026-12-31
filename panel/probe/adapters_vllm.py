"""vLLM 适配器（SM75 与 RT 共用；RT 额外含 sm75_rt_* 但 vllm:* 同名口径一致）。

真实样本对照：生产 /metrics（2026-12-25 抓取，139 个 vllm 指标族）。
速率/百分比用 core.RollingWindow 最近 60s 累计值差分；直方图给当前累计快照（面板侧可差分）。
"""
import time

from probe_core import RollingWindow, fetch_metrics, hist_snapshot, parse_prometheus, sum_family

V = "vllm:"


class VllmAdapter:
    name = "vllm"

    def __init__(self, log=print, rt=False):
        self.log = log
        self.rt = rt

    def new_state(self):
        # r3：ever_ok/pending_logged/last_fail_log —— 启动竞态不再每 2s 打旧错误签名刷屏
        return {"window": RollingWindow(window_s=60.0), "last_model": None,
                "ever_ok": False, "pending_logged": False, "last_fail_log": 0.0}

    def collect(self, engine_url, engine_key, state):
        # state 由 core 注入 window（见 Probe.engine_state 初始化补丁）
        window = state.get("window")
        out = {
            "up": False, "metrics_available": False, "model": state.get("last_model"),
            "requests": {"running": None, "waiting": None},
            "kv_cache_pct": None, "prefill_tps": None, "decode_tps": None,
            "prefix_cache_hit_pct": None,
            "ssd_kv": None, "cache_seconds": None,
            "tokens": {"prompt_total": None, "generation_total": None},
            "spec_decode": {"accept_rate_pct": None, "avg_accept_len": None,
                            "accepted_tokens": None, "drafted_tokens": None,
                            "verify_rounds": None},
            "latency": {"ttft_ms_hist": None, "itl_ms_hist": None,
                        "e2e_ms_hist": None, "queue_ms_hist": None},
            "token_len_hist": {"prompt": None, "generation": None},
        }
        try:
            text = fetch_metrics(engine_url, engine_key)
        except Exception as exc:
            out["capabilities"] = {"adapter": self.name, "fields": []}
            now = time.time()
            if state.get("ever_ok"):
                # 曾经可用后异常：真故障，限频 60s 报「抓取异常」（引擎恢复后自动静音）
                if now - state.get("last_fail_log", 0.0) >= 60.0:
                    state["last_fail_log"] = now
                    self.log(f"[probe-vllm] /metrics 抓取异常（曾可用，疑重启中）: "
                             f"{type(exc).__name__}: {exc}")
            elif not state.get("pending_logged"):
                # 启动竞态：引擎尚未 listen，属预期；只在首次报一行，不刷屏；旧错误签名已停用
                state["pending_logged"] = True
                self.log(f"[probe-vllm] 引擎 metrics 未就绪（等待引擎首次监听，不重复打印）: "
                         f"{type(exc).__name__}: {exc}")
            return out
        if not state.get("ever_ok"):
            state["ever_ok"] = True
            if state.get("pending_logged"):
                self.log("[probe-vllm] 引擎 metrics 就绪，开始正常采集")
        fams = parse_prometheus(text)
        out["up"] = True
        out["metrics_available"] = any(k.startswith(V) for k in fams)

        # model：取任一 vllm 样本的 model_name label
        for k, f in fams.items():
            for labels, _v in f["samples"]:
                if labels.get("model_name"):
                    out["model"] = state["last_model"] = labels["model_name"]
                    break
            if out["model"]:
                break

        running = sum_family(fams, V + "num_requests_running")
        waiting = sum_family(fams, V + "num_requests_waiting")
        out["requests"]["running"] = running
        out["requests"]["waiting"] = waiting
        kv = sum_family(fams, V + "kv_cache_usage_perc")
        out["kv_cache_pct"] = kv * 100.0 if kv is not None else None

        prompt = sum_family(fams, V + "prompt_tokens_total")
        gen = sum_family(fams, V + "generation_tokens_total")
        out["tokens"]["prompt_total"] = prompt
        out["tokens"]["generation_total"] = gen

        totals = {}
        for key, val in (("prompt_tokens", prompt), ("generation_tokens", gen),
                         ("prefix_hits", sum_family(fams, V + "prefix_cache_hits_total")),
                         ("prefix_queries", sum_family(fams, V + "prefix_cache_queries_total")),
                         ("spec_accepted", sum_family(fams, V + "spec_decode_num_accepted_tokens_total")),
                         ("spec_draft", sum_family(fams, V + "spec_decode_num_draft_tokens_total")),
                         ("spec_drafts", sum_family(fams, V + "spec_decode_num_drafts_total"))):
            if val is not None:
                totals[key] = val
        if totals:
            window.add(time.time(), totals)
        if window is not None:
            d_prompt, dt = window.delta("prompt_tokens")
            d_gen, _ = window.delta("generation_tokens")
            if d_prompt is not None and dt:
                out["prefill_tps"] = d_prompt / dt
            if d_gen is not None and dt:
                out["decode_tps"] = d_gen / dt
            d_h, dt_h = window.delta("prefix_hits")
            d_q, dt_q = window.delta("prefix_queries")
            if d_h is not None and d_q and d_q >= 0:
                out["prefix_cache_hit_pct"] = 100.0 * d_h / d_q
                dt_win = dt_q if dt_q else dt_h
                if dt_win:
                    # r3：cacheHit 实际窗口秒数（面板 live-summary data.cacheSeconds 契约）
                    out["cache_seconds"] = round(dt_win, 3)
            d_acc, _ = window.delta("spec_accepted")
            d_dft, _ = window.delta("spec_draft")
            d_drs, _ = window.delta("spec_drafts")
            sd = out["spec_decode"]
            if d_acc is not None:
                sd["accepted_tokens"] = d_acc
            if d_dft is not None:
                sd["drafted_tokens"] = d_dft
            if d_drs is not None:
                sd["verify_rounds"] = d_drs
            if d_acc is not None and d_dft:
                sd["accept_rate_pct"] = 100.0 * d_acc / d_dft
            if d_acc is not None and d_drs:
                sd["avg_accept_len"] = d_acc / d_drs

        out["latency"]["ttft_ms_hist"] = _hist_ms(fams, V + "time_to_first_token_seconds")
        out["latency"]["itl_ms_hist"] = _hist_ms(fams, V + "inter_token_latency_seconds")
        out["latency"]["e2e_ms_hist"] = _hist_ms(fams, V + "e2e_request_latency_seconds")
        out["latency"]["queue_ms_hist"] = _hist_ms(fams, V + "request_queue_time_seconds")
        out["token_len_hist"]["prompt"] = hist_snapshot(fams, V + "request_prompt_tokens")
        out["token_len_hist"]["generation"] = hist_snapshot(fams, V + "request_generation_tokens")

        # r3：L3 SSD 前缀缓存口径（面板 live-summary.js ssd_kv 契约：used_bytes/quota_bytes/
        # restore_bytes_total/hit_tokens_total；数据源＝引擎 /metrics sm75_ssd_kv_*；
        # 指标族缺失 → 键不出、ssd_kv=None（缺席≠0，不造假）；active 仅在真有用量/配额时为 true）。
        ssd = {}
        for key, fam in (("used_bytes", "sm75_ssd_kv_used_bytes"),
                         ("quota_bytes", "sm75_ssd_kv_quota_bytes"),
                         ("restore_bytes_total", "sm75_ssd_kv_restore_bytes_total"),
                         ("hit_tokens_total", "sm75_ssd_kv_hit_tokens_total")):
            v = sum_family(fams, fam)
            if v is not None:
                ssd[key] = v
        if ssd:
            ssd["active"] = bool(
                ssd.get("quota_bytes", 0) > 0 or ssd.get("used_bytes", 0) > 0
                or ssd.get("restore_bytes_total", 0) > 0 or ssd.get("hit_tokens_total", 0) > 0)
            ssd["source"] = "engine:/metrics sm75_ssd_kv_*"
            out["ssd_kv"] = ssd

        fields = [k for k, v in (
            ("requests", running), ("kv_cache_pct", kv), ("tokens", prompt),
            ("prefill_tps", out["prefill_tps"]), ("decode_tps", out["decode_tps"]),
            ("prefix_cache_hit_pct", out["prefix_cache_hit_pct"]),
            ("ssd_kv", out["ssd_kv"]), ("cache_seconds", out["cache_seconds"]),
            ("spec_decode", out["spec_decode"]["accepted_tokens"]),
            ("latency", out["latency"]["ttft_ms_hist"]),
            ("token_len_hist", out["token_len_hist"]["prompt"]),
        ) if v is not None]
        out["capabilities"] = {"adapter": self.name, "fields": fields}
        return out


def _hist_ms(fams, name):
    h = hist_snapshot(fams, name)
    if not h:
        return None
    return {"buckets": {le: c for le, c in h["buckets"].items()},
            "sum": h["sum"] * 1000.0 if h["sum"] is not None else None,
            "count": h["count"]}
