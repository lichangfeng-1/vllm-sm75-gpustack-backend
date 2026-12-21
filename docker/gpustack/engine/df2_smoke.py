import json
import sys
import time
import urllib.request

import os

# experimental historical script; legacy default only as fallback
def _engine_base():
    if len(sys.argv) > 1 and sys.argv[1].strip():
        return "http://%s:%s" % (os.environ.get("SM75_ENGINE_HOST") or "172.17.100.10", sys.argv[1].strip())
    url = os.environ.get("SM75_ENGINE_URL", "").strip().rstrip("/")
    if url:
        return url
    port = os.environ.get("SM75_ENGINE_PORT") or "40000"
    return "http://%s:%s" % (os.environ.get("SM75_ENGINE_HOST") or "172.17.100.10", port)

API = _engine_base() + "/v1/chat/completions"
METRICS = _engine_base() + "/metrics"
MODEL = "Qwen4-FP8-16seq-tileT8-dcp2-df2-exp"


def chat(prompt, max_tokens=64, temperature=0.0):
    body = json.dumps({
        "model": MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": temperature,
    }).encode()
    req = urllib.request.Request(API, data=body, headers={"Content-Type": "application/json"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=600) as r:
        d = json.load(r)
    dt = time.time() - t0
    msg = d["choices"][0].get("message") or {}
    txt = (msg.get("content") or "") + " |REASON:" + (msg.get("reasoning") or "")
    usage = d.get("usage") or {}
    ct = usage.get("completion_tokens") or 0
    return txt.strip(), ct, dt, (ct / dt if dt else 0)


def metrics():
    out = {}
    with urllib.request.urlopen(METRICS, timeout=10) as r:
        for line in r.read().decode("utf8", "replace").splitlines():
            if line.startswith("vllm:spec_decode"):
                k = line.split("{")[0]
                out[k] = out.get(k, 0.0) + float(line.rsplit(" ", 1)[-1])
    return out


m0 = metrics()
cases = [
    ("B0-normal", "Explain photosynthesis in two sentences."),
    ("B1-bang", "\uff01" * 4 + " Repeat the following character many times: \uff01"),
    ("B2-repeat", "Please output the character 'A' exactly 200 times, then stop."),
]
for name, p in cases:
    txt, ct, dt, tps = chat(p)
    head = txt[:90].replace("\n", " ")
    print("%s | ct=%d %.1fs %.1f tok/s | %s" % (name, ct, dt, tps, head), flush=True)
m1 = metrics()
for k in sorted(set(m0) | set(m1)):
    print("METRIC %s %+g" % (k, m1.get(k, 0.0) - m0.get(k, 0.0)))
