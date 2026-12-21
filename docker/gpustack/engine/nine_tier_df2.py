import asyncio, json, os, sys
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
MODEL = "Qwen4-FP8-16seq-tileT8-dcp2-df2-exp"

async def main():
    print("len | prefill tok/s | out tok/s | ttft ms | pt | ct", flush=True)
    for t in (512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072):
        r = await B.execute_single_request(
            api_url=API, api_key="", api_type="openai",
            model_name=MODEL,
            prompt_length=t, output_length=512,
            timeout=B.calculate_dynamic_timeout(t, 30000),
            temperature=1, top_p=0.95,
            presence_penalty=0, frequency_penalty=0,
            seed=7,
        )
        print("TIER %6d | %8.2f | %6.2f | %8.1f | %s | %s" % (
            t, r.get("prefill_speed") or -1, r.get("output_speed") or -1,
            r.get("ttft_ms") or -1, r.get("prompt_tokens"), r.get("output_tokens")), flush=True)
        await asyncio.sleep(1.5)

asyncio.run(main())
