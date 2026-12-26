#!/usr/bin/env python3
# mock-engine.py｜窗口SM75-PFIX 零卡假 vllm 引擎：/v1/models /v1/chat/completions /metrics /health
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

A = sys.argv


def flag(name, default=None):
    return A[A.index(name) + 1] if name in A else default


HOST = flag("--host", "127.0.0.1")
PORT = int(flag("--port", "40009"))
MODEL = flag("--served-model-name", "pfix-mock")


class H(BaseHTTPRequestHandler):
    def log_message(self, *x):
        pass

    def _send(self, code, body, ctype="application/json"):
        b = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path.startswith("/v1/models"):
            self._send(200, json.dumps({"object": "list", "data": [{"id": MODEL, "object": "model"}]}))
        elif self.path == "/metrics":
            self._send(200, "vllm:num_requests_running 0\nvllm:prompt_tokens_total 0\nvllm:generation_tokens_total 0\n", "text/plain")
        elif self.path == "/health":
            self._send(200, "ok", "text/plain")
        else:
            self._send(404, "{}")

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        self.rfile.read(n)
        if self.path.startswith("/v1/chat/completions"):
            self._send(200, json.dumps({"id": "cmpl-mock", "object": "chat.completion", "model": MODEL,
                                        "choices": [{"index": 0, "message": {"role": "assistant", "content": "mock"}, "finish_reason": "stop"}],
                                        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}))
        else:
            self._send(404, "{}")


ThreadingHTTPServer((HOST, PORT), H).serve_forever()
