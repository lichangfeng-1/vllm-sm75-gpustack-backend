import asyncio, os, sys
sys.path.insert(0, "/var/lib/gpustack/panel/extensions/speedtest/deps")
sys.path.insert(0, "/var/lib/gpustack/panel/extensions/speedtest")
import llm_test_backend as B

# experimental historical script; legacy default only as fallback
def _engine_base():
    url = os.environ.get("SM75_ENGINE_URL", "").strip().rstrip("/")
    if url:
        return url
    port = os.environ.get("SM75_ENGINE_PORT") or "40000"
    host = os.environ.get("SM75_ENGINE_HOST") or "172.17.100.10"
    return "http://%s:%s" % (host, port)

API = _engine_base() + "/v1/chat/completions"
MODEL = "Qwen4-FP8-16seq-tileT8-dcp2-exp"


async def one(i, t, out_len):
    r = await B.execute_single_request(
        api_url=API, api_key="", api_type="openai", model_name=MODEL,
        prompt_length=t, output_length=out_len,
        timeout=B.calculate_dynamic_timeout(t, 30000),
        temperature=1, top_p=0.95, presence_penalty=0, frequency_penalty=0,
        seed=100 + i,
    )
    return r


async def main():
    t = int(sys.argv[1]) if len(sys.argv) > 1 else 8192
    c = int(sys.argv[2]) if len(sys.argv) > 2 else 4
    rs = await asyncio.gather(*[one(i, t, 512) for i in range(c)])
    outs = [(r.get("output_speed") or -1) for r in rs]
    itls = [(r.get("itl_ms") or r.get("itl_mean_ms") or -1) for r in rs]
    for i, r in enumerate(rs):
        print("C4_RESULT seg=%d prompt=%s out=%s tok=%s prefill=%.2f out_speed=%.2f ttft=%.1f itl=%s" % (
            i, t, r.get("output_tokens"), r.get("prompt_tokens"),
            r.get("prefill_speed") or -1, r.get("output_speed") or -1,
            r.get("ttft_ms") or -1, r.get("itl_ms") or r.get("itl_mean_ms")), flush=True)
    ok = [v for v in outs if v > 0]
    print("C4_SUMMARY t=%d c=%d n_ok=%d mean_out=%.2f" % (t, c, len(ok), sum(ok) / len(ok) if ok else -1), flush=True)

asyncio.run(main())
