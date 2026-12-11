"""W0 备料单测试工具（仅测试用・不进生产路径）。

提供三类依赖替身，均只替换「外部依赖」，不实现任何被验判据：
1. CharTokenizer：合成精确计数分词器（每字符 1 token・decode 为逐字拼接）。
   ★非在役模型分词器。只用于验生成器的计数/往返/种子逻辑，
   不证明在役分词器往返成立（该项是门禁 G-TOK，须真 tokenizer 实跑）。
2. FakeEngine：127.0.0.1 回环 HTTP 假引擎，镜像真实响应结构（全字段）。
   故障注入只改「引擎返回的数据」，洁净度门/尺子门/投影门等判据逐字真跑。
3. TorchModuleDouble：真实 torch.nn.Module（真 Linear・真 forward hook・真张量），
   只替 GatedResidual 的 isinstance 类型（本地无在役 vllm 全量树）。
"""
import http.server
import json
import threading


class CharTokenizer:
    """合成精确计数分词器：encode 逐字符 ord・decode 逐 id chr。"""

    def __call__(self, text, add_special_tokens=False):
        return {"input_ids": [ord(c) for c in text]}

    def decode(self, ids):
        return "".join(chr(i) for i in ids)


class LossyTokenizer(CharTokenizer):
    """负控用：decode 丢一个字符 ⇒ 往返计数失配（生成器须判红）。"""

    def decode(self, ids):
        return "".join(chr(i) for i in ids)[:-1]


METRIC_FAMILIES = (
    "vllm:inter_token_latency_seconds",
    "vllm:iteration_tokens_total",
    "vllm:request_decode_time_seconds",
    "vllm:request_prefill_time_seconds",
    "vllm:time_to_first_token_seconds",
    "vllm:generation_tokens_total",
    "vllm:prompt_tokens_total",
    "vllm:prompt_tokens_cached_total",
    "vllm:prefix_cache_hits_total",
    "vllm:prefix_cache_queries_total",
    "vllm:num_preemptions_total",
)


class FakeEngine:
    """回环假引擎。faults 只改返回数据，不改任何判据。

    faults 键：
      cached_tokens        每请求 usage.prompt_tokens_details.cached_tokens（默认 0）
      omit_cached_details  True ⇒ 整个 prompt_tokens_details 缺失（洁净度门须红）
      prefix_hits          每请求 prefix_cache_hits_total 增量（默认 0）
      preemptions          每请求 num_preemptions_total 增量（默认 0）
      omit_metric          要整体抹掉的 metric 家族名（缺键须红不得当 0）
      drop_logprob_key     True ⇒ prompt_logprobs 里不放实际 token 键（须红）
      short_logprobs       True ⇒ prompt_logprobs 少一项（长度门须红）
      itl_s                每 token 间隔秒（默认 0.010 ⇒ 10ms）
      itl_seq              逐请求 ITL 秒序列（循环取用・优先于 itl_s・供中位数口径负控）
      n_out                chat 流式输出 token 数（默认 256）
      reasoning_only       True ⇒ delta 只给 reasoning 键（SSE 键门须能取到样本）
      http_error           非 None ⇒ 该码 HTTPError
    """

    def __init__(self, model="fake-model", faults=None):
        self.model = model
        self.faults = dict(faults or {})
        self.counters = {}
        for fam in METRIC_FAMILIES:
            if fam.endswith("_total"):
                self.counters[fam] = 0.0
            else:
                self.counters[fam + "_sum"] = 0.0
                self.counters[fam + "_count"] = 0.0
        self.requests = []
        self._itl_cursor = 0
        self.lock = threading.Lock()
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, code, body, ctype="application/json"):
                raw = body if isinstance(body, bytes) else body.encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                if self.path == "/v1/models":
                    self._send(200, json.dumps({"data": [{"id": outer.model}]}))
                elif self.path == "/metrics":
                    self._send(200, outer.metrics_text(), "text/plain; version=0.0.4")
                else:
                    self._send(404, json.dumps({"error": "not found"}))

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(n).decode("utf-8"))
                with outer.lock:
                    outer.requests.append({"path": self.path, "body": body})
                err = outer.faults.get("http_error")
                if err:
                    self._send(err, json.dumps({"error": "injected"}))
                    return
                if self.path == "/v1/completions":
                    self._send(200, json.dumps(outer.completion(body)))
                elif self.path == "/v1/chat/completions":
                    self._send(200, outer.chat_stream(body), "text/event-stream")
                else:
                    self._send(404, json.dumps({"error": "not found"}))

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    @property
    def base_url(self):
        return "http://127.0.0.1:%d" % self.httpd.server_address[1]

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()
        return False

    def metrics_text(self):
        omit = self.faults.get("omit_metric")
        lines = ["# HELP fake engine", "# TYPE fake counter"]
        with self.lock:
            items = sorted(self.counters.items())
        for name, val in items:
            if omit and name.split("_sum")[0].split("_count")[0].split("_total")[0] == omit:
                continue
            if name.endswith("_sum") or name.endswith("_count"):
                lines.append("%s %r" % (name, val))
            elif name.endswith("_total"):
                lines.append('%s{model="%s"} %r' % (name, self.model, val))
            else:
                lines.append("%s %r" % (name, val))
        lines.append('vllm:kv_cache_usage_perc{model="%s"} 0.1' % self.model)
        lines.append('vllm:num_requests_running{model="%s"} 0.0' % self.model)
        lines.append('vllm:num_requests_waiting{model="%s"} 0.0' % self.model)
        return "\n".join(lines) + "\n"

    def _account(self, n_prompt, n_out, cached):
        f = self.faults
        seq = f.get("itl_seq")
        if seq:
            with self.lock:
                idx = self._itl_cursor
                self._itl_cursor += 1
            itl = float(seq[idx % len(seq)])
        else:
            itl = float(f.get("itl_s", 0.010))
        with self.lock:
            c = self.counters
            c["vllm:prompt_tokens_total"] += n_prompt
            c["vllm:generation_tokens_total"] += n_out
            c["vllm:prompt_tokens_cached_total"] += cached
            c["vllm:prefix_cache_queries_total"] += n_prompt
            c["vllm:prefix_cache_hits_total"] += float(f.get("prefix_hits", 0))
            c["vllm:num_preemptions_total"] += float(f.get("preemptions", 0))
            c["vllm:inter_token_latency_seconds_sum"] += itl * max(n_out - 1, 0)
            c["vllm:inter_token_latency_seconds_count"] += max(n_out - 1, 0)
            c["vllm:time_to_first_token_seconds_sum"] += 0.05
            c["vllm:time_to_first_token_seconds_count"] += 1
            c["vllm:request_prefill_time_seconds_sum"] += 0.04
            c["vllm:request_prefill_time_seconds_count"] += 1
            c["vllm:request_decode_time_seconds_sum"] += itl * n_out
            c["vllm:request_decode_time_seconds_count"] += 1
            c["vllm:iteration_tokens_total"] += n_out

    def completion(self, body):
        """镜像 /v1/completions 非流式响应全字段结构。"""
        f = self.faults
        text = body.get("prompt")
        if isinstance(text, list):
            ids = list(text)
        else:
            ids = [ord(c) for c in text]
        n = len(ids)
        n_out = int(body.get("max_tokens") or 1)
        cached = int(f.get("cached_tokens", 0))
        self._account(n, n_out, cached)
        plp = [None]
        for i in range(1, n):
            entry = {str(ids[i]): {"logprob": -1.0 - i * 1e-6, "rank": 1,
                                   "decoded_token": chr(ids[i])}}
            if f.get("drop_logprob_key"):
                entry = {"999999": {"logprob": -1.0, "rank": 1, "decoded_token": "x"}}
            plp.append(entry)
        if f.get("short_logprobs"):
            plp = plp[:-1]
        usage = {"prompt_tokens": n, "completion_tokens": n_out, "total_tokens": n + n_out}
        if not f.get("omit_cached_details"):
            usage["prompt_tokens_details"] = {"cached_tokens": cached}
        choice = {"index": 0, "text": "x" * n_out, "prompt_token_ids": ids,
                  "logprobs": None, "prompt_logprobs": plp, "finish_reason": "length"}
        if body.get("logprobs") and n_out > 1:
            # 镜像 vLLM CompletionLogProbs 全字段结构（decode 路径）
            choice["logprobs"] = {"tokens": ["x"] * n_out,
                                  "token_logprobs": [-0.5] * n_out,
                                  "top_logprobs": [None] * n_out,
                                  "text_offset": list(range(0, n_out * 2, 2))}
        return {"id": "cmpl-fake", "object": "text_completion", "model": self.model,
                "choices": [choice], "usage": usage}

    def chat_stream(self, body):
        """镜像 /v1/chat/completions 流式 SSE（含 usage 尾块）。"""
        f = self.faults
        content = body["messages"][0]["content"]
        n_prompt = len([ord(c) for c in content])
        n_out = int(f.get("n_out", body.get("max_tokens") or 256))
        cached = int(f.get("cached_tokens", 0))
        self._account(n_prompt, n_out, cached)
        chunks = []
        for i in range(n_out):
            if f.get("reasoning_only"):
                delta = {"reasoning": "r%d " % i}
            elif i % 3 == 0:
                delta = {"reasoning_content": "r%d " % i}
            else:
                delta = {"content": "c%d " % i}
            chunks.append("data: " + json.dumps(
                {"id": "chat-fake", "object": "chat.completion.chunk", "model": self.model,
                 "choices": [{"index": 0, "delta": delta, "finish_reason": None}]}) + "\n\n")
        usage = {"prompt_tokens": n_prompt, "completion_tokens": n_out,
                 "total_tokens": n_prompt + n_out}
        if not f.get("omit_cached_details"):
            usage["prompt_tokens_details"] = {"cached_tokens": cached}
        chunks.append("data: " + json.dumps(
            {"id": "chat-fake", "object": "chat.completion.chunk", "model": self.model,
             "choices": [], "usage": usage}) + "\n\n")
        chunks.append("data: [DONE]\n\n")
        return "".join(chunks)


def hand_salt_seen(engine):
    """取假引擎收到的 cache_salt 序列（用于断言每请求唯一・属边界契约）。"""
    return [r["body"].get("cache_salt") for r in engine.requests
            if r["path"] in ("/v1/completions", "/v1/chat/completions")]


def build_census_model(n_layers=48):
    """真实 torch 模块树，身份名逐字按 census（v4:208-211）：
    layers.{0..47}.attn_hyper_connection / mlp_hyper_connection（use_combine=True）
    ＋ language_model.model.hyper_connection_mixer（use_combine=False）。
    只替 GatedResidual 的类型与权重维度（本地无在役 vllm 全量树），
    forward hook / 张量 / named_modules 全是真 torch 行为。
    """
    import torch
    from torch import nn

    class HCDouble(nn.Module):
        def __init__(self, use_combine=True):
            super().__init__()
            self.use_combine = use_combine
            if use_combine:
                self.input_mix_weight_down_block_inject = nn.Linear(8, 12, bias=False)
            else:
                self.input_mix_weight_down = nn.Linear(8, 4, bias=False)
            self.input_mix_weight_up = nn.Linear(4, 8, bias=False)

        def forward(self, x):
            if self.use_combine:
                lora = self.input_mix_weight_down_block_inject(x)[:, :4]
            else:
                lora = self.input_mix_weight_down(x)
            return self.input_mix_weight_up(lora)

    class Layer(nn.Module):
        def __init__(self):
            super().__init__()
            self.attn_hyper_connection = HCDouble(True)
            self.mlp_hyper_connection = HCDouble(True)

        def forward(self, x):
            return self.mlp_hyper_connection(self.attn_hyper_connection(x))

    class Inner(nn.Module):
        def __init__(self):
            super().__init__()
            self.layers = nn.ModuleList([Layer() for _ in range(n_layers)])
            self.hyper_connection_mixer = HCDouble(False)

        def forward(self, x):
            for ly in self.layers:
                x = ly(x)
            return self.hyper_connection_mixer(x)

    class Outer(nn.Module):
        def __init__(self):
            super().__init__()
            self.language_model = nn.Module()
            self.language_model.model = Inner()

        def forward(self, x):
            return self.language_model.model(x)

    return Outer(), HCDouble, torch


class WorkerDouble:
    """替 collective_rpc 的 worker 入参（真 model_runner.model 路径・probe v6:174）。

    entry_kind: 'mr_edb'（model_runner.execute_dummy_batch）／'worker_edb'／
                'mr_dummy_run'／'none'（无任何前向入口⇒须判未核实）
    """

    def __init__(self, model, torch_mod, entry_kind="worker_edb"):
        import types
        self._torch = torch_mod
        mr = types.SimpleNamespace(model=model)
        if entry_kind == "mr_edb":
            mr.execute_dummy_batch = lambda: model(torch_mod.zeros(1, 8))
        elif entry_kind == "mr_dummy_run":
            mr.uniform_decode_query_len = 1
            mr._dummy_run = lambda n, uniform_decode=True: model(torch_mod.zeros(n, 8))
        self.model_runner = mr
        if entry_kind == "worker_edb":
            self.execute_dummy_batch = lambda: model(torch_mod.zeros(1, 8))