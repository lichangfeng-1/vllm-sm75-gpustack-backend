"""fastllm 适配器（FL 线）：源码已知仅 3 指标，其余按协议填 null。

fastllm_requests_total（累计请求数）→ tokens 无、requests.waiting null
fastllm_active_requests（当前在途）→ requests.running
fastllm_last_request_unix_seconds → 用于 up 判定辅助，不映射到协议字段
"""
from probe_core import fetch_metrics, parse_prometheus, sum_family


class FastllmAdapter:
    name = "fastllm"

    def __init__(self, log=print, rt=False):
        self.log = log

    def new_state(self):
        return {"last_seen": None}

    def collect(self, engine_url, engine_key, state):
        out = {
            "up": False, "metrics_available": False,
            "requests": {"running": None, "waiting": None},
            "kv_cache_pct": None, "prefill_tps": None, "decode_tps": None,
            "prefix_cache_hit_pct": None,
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
            self.log(f"[probe-fl] /metrics 抓取失败: {type(exc).__name__}: {exc}")
            return out
        fams = parse_prometheus(text)
        active = sum_family(fams, "fastllm_active_requests")
        total = sum_family(fams, "fastllm_requests_total")
        last = sum_family(fams, "fastllm_last_request_unix_seconds")
        out["metrics_available"] = any(k.startswith("fastllm_") for k in fams)
        out["up"] = out["metrics_available"]
        out["requests"]["running"] = active
        fields = []
        if active is not None or total is not None:
            fields.append("requests")
        if last is not None:
            state["last_seen"] = last
        out["capabilities"] = {"adapter": self.name, "fields": fields}
        return out
