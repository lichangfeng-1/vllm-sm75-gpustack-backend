import json
import urllib.request

import os

# experimental historical script; legacy default only as fallback
def _engine_base():
    url = os.environ.get("SM75_ENGINE_URL", "").strip().rstrip("/")
    if url:
        return url
    port = os.environ.get("SM75_ENGINE_PORT") or "40001"
    host = os.environ.get("SM75_ENGINE_HOST") or "172.17.100.10"
    return "http://%s:%s" % (host, port)

API = _engine_base() + "/v1/chat/completions"
MODEL = "Qwen4-FP8-16seq-tileT8-dcp2-exp"

filler = ("The quick brown fox jumps over the lazy dog near the river bank at dawn. " * 400)  # ~ 8k tokens-ish
question = "\n\nSummarize the sentence above in exactly five words."


def ask(prompt):
    body = json.dumps({
        "model": MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": 32,
        "temperature": 0,
    }).encode()
    req = urllib.request.Request(API, data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as r:
        d = json.load(r)
    ch = d["choices"][0]
    msg = ch.get("message") or {}
    txt = (msg.get("content") or "") + "|REASON:" + (msg.get("reasoning") or "")
    usage = d.get("usage") or {}
    return txt, usage.get("prompt_tokens"), usage.get("completion_tokens")


a, pt1, ct1 = ask(filler + question)
print("A prompt_tokens=%s completion=%s :: %s" % (pt1, ct1, a[:120]), flush=True)
b, pt2, ct2 = ask(filler + question)
print("B prompt_tokens=%s completion=%s :: %s" % (pt2, ct2, b[:120]), flush=True)
print("SAME_OUTPUT:", a == b, flush=True)
