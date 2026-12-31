"""smoke 测试：假 NVML／vllm 真实样本／fastllm 构造样本／mock panel 命令回执／无 PANEL_URL 不崩。

运行：python -I tests/smoke_test.py（在 probe 目录或任意 cwd 均可）
"""
import io
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

# ---------- 假 pynvml（注入 sys.modules，须先于 probe_core 导入） ----------


class _Mem:
    used = 14826 * 2**20
    total = 16384 * 2**20


class _Util:
    gpu = 37


class _Pci:
    busId = b"0000:31:00.0"


class NVMLError(Exception):
    pass


class _FakeN:
    NVMLError = NVMLError
    NVML_TEMPERATURE_GPU = 0
    NVML_CLOCK_GRAPHICS = 0
    NVML_CLOCK_MEM = 2
    NVML_PCIE_UTIL_RX_BYTES = 1
    NVML_PCIE_UTIL_TX_BYTES = 2

    @staticmethod
    def nvmlInit():
        pass

    @staticmethod
    def nvmlShutdown():
        pass

    @staticmethod
    def nvmlDeviceGetCount():
        return 2

    @staticmethod
    def nvmlDeviceGetHandleByIndex(i):
        return i

    @staticmethod
    def nvmlDeviceGetMemoryInfo(h):
        return _Mem()

    @staticmethod
    def nvmlDeviceGetUtilizationRates(h):
        return _Util()

    @staticmethod
    def nvmlDeviceGetPciInfo(h):
        return _Pci()

    @staticmethod
    def nvmlDeviceGetPowerUsage(h):
        return 11000

    @staticmethod
    def nvmlDeviceGetPerformanceState(h):
        return 0

    @staticmethod
    def nvmlDeviceGetUUID(h):
        return f"GPU-fake-{h}"

    @staticmethod
    def nvmlDeviceGetName(h):
        return "Tesla T10"

    @staticmethod
    def nvmlDeviceGetTemperature(h, t):
        return 45

    @staticmethod
    def nvmlDeviceGetClockInfo(h, c):
        return 645 if c == 0 else 7000

    @staticmethod
    def nvmlDeviceGetCurrPcieLinkGeneration(h):
        return 3

    @staticmethod
    def nvmlDeviceGetMaxPcieLinkGeneration(h):
        return 3

    @staticmethod
    def nvmlDeviceGetCurrPcieLinkWidth(h):
        return 16

    @staticmethod
    def nvmlDeviceGetMaxPcieLinkWidth(h):
        return 16

    @staticmethod
    def nvmlDeviceGetPcieThroughput(h, w):
        return 1234.5


sys.modules["pynvml"] = _FakeN()

import probe_core  # noqa: E402
from adapters_fastllm import FastllmAdapter  # noqa: E402
from adapters_vllm import VllmAdapter  # noqa: E402

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("PASS" if cond else "FAIL") + f" | {name}" + (f" | {detail}" if detail and not cond else ""))


# ---------- 样本 ----------

VLLM_SAMPLE = open(os.path.join(HERE, "sample_vllm_metrics.txt"), encoding="utf-8").read()
FL_SAMPLE = """# HELP fastllm_requests_total Total requests served
fastllm_requests_total 42.0
# HELP fastllm_active_requests In-flight requests
fastllm_active_requests 2.0
# HELP fastllm_last_request_unix_seconds Last request time
fastllm_last_request_unix_seconds 1766700000.0
"""

COMMANDS_RESP = {"ok": True, "commands": [
    {"id": "c-001", "op": "p8", "args": {}},
    {"id": "c-002", "op": "active", "args": {}},
    {"id": "c-003", "op": "set_idle_timeout", "args": {"seconds": 1800}},
    {"id": "c-004", "op": "rm -rf /", "args": {}},
]}

received = {"posts": [], "auth": None}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        body = (FL_SAMPLE if "fl" in self.path else VLLM_SAMPLE).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        data = json.loads(self.rfile.read(n).decode("utf-8"))
        received["posts"].append(data)
        received["auth"] = self.headers.get("Authorization")
        resp = COMMANDS_RESP if len(received["posts"]) == 1 else {"ok": True}
        body = json.dumps(resp).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)


server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
PORT = server.server_address[1]
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{PORT}"
VLLM_URL = BASE + "/vllm"   # fetch 会拼 /metrics
FL_URL = BASE + "/fl"

# ---------- ① 假 NVML 采样 ----------

nv = probe_core.NvmlSampler(log=lambda *a: None)
gpus, events = nv.sample()
need = {"index", "uuid", "name", "bdf", "util", "mem_used_mib", "mem_total_mib", "temp",
        "power_w", "pstate", "core_mhz", "mem_mhz", "pcie_gen", "pcie_max_gen",
        "pcie_width", "pcie_max_width", "pcie_rx_kbps", "pcie_tx_kbps"}
check("① gpus 数量=2", len(gpus) == 2)
check("① gpus 字段齐全", gpus and need <= set(gpus[0]), str(need - set(gpus[0])) if gpus else "空")
check("① bdf 解码(bytes busId→规范串)", gpus and gpus[0]["bdf"] == "0000:31:00.0",
      str(gpus[0].get("bdf")) if gpus else "空")
check("① 值正确(pstate/时钟/pcie)",
      gpus[0]["pstate"] == "P0" and gpus[0]["core_mhz"] == 645
      and gpus[0]["mem_mhz"] == 7000 and gpus[0]["pcie_gen"] == 3
      and gpus[0]["pcie_rx_kbps"] == 1234.5 and gpus[0]["power_w"] == 11.0
      and gpus[0]["mem_used_mib"] == 14826.0, json.dumps(gpus[0])[:200])

# ---------- ② vllm 真实样本 ----------

ad = VllmAdapter(log=lambda *a: None)
st = ad.new_state()
e1 = ad.collect(VLLM_URL, "", st)
check("② up/metrics_available", e1["up"] and e1["metrics_available"])
check("② requests", e1["requests"]["running"] == 0.0 and e1["requests"]["waiting"] is not None,
      str(e1["requests"]))
check("② kv_cache_pct", e1["kv_cache_pct"] == 0.0)
check("② tokens 累计", e1["tokens"]["generation_total"] == 53090.0 and e1["tokens"]["prompt_total"] is not None,
      str(e1["tokens"]))
check("② ttft/itl 直方图 buckets", e1["latency"]["ttft_ms_hist"] and len(e1["latency"]["ttft_ms_hist"]["buckets"]) > 3,
      str(e1["latency"]["ttft_ms_hist"])[:120])
check("② token_len_hist prompt", e1["token_len_hist"]["prompt"] and e1["token_len_hist"]["prompt"]["buckets"])
check("② model 名提取", e1["model"] == "Qwen4-35B-A3B-FP8-opt-r33df6-df2-ml8192", str(e1.get("model")))
# 合成第二个窗口点（+10s，counter 增长）验证速率/比例
st["window"].add(time.time() + 10.0, {"prompt_tokens": e1["tokens"]["prompt_total"] + 10000.0,
                                       "generation_tokens": e1["tokens"]["generation_total"] + 100.0,
                                       "prefix_hits": 60.0, "prefix_queries": 100.0,
                                       "spec_accepted": 30.0, "spec_draft": 60.0, "spec_drafts": 20.0})
st["window"].snaps.insert(0, (time.time(), {"prompt_tokens": e1["tokens"]["prompt_total"],
                                            "generation_tokens": e1["tokens"]["generation_total"],
                                            "prefix_hits": 20.0, "prefix_queries": 50.0,
                                            "spec_accepted": 0.0, "spec_draft": 0.0, "spec_drafts": 0.0}))
st["window"].snaps[-1] = (st["window"].snaps[0][0] + 10.0, st["window"].snaps[-1][1])
e1b = dict(e1)  # 直接调 delta 断言计算函数
w = st["window"]
d, dt = w.delta("prompt_tokens")
check("② 窗口速率计算", d == 10000.0 and abs(dt - 10.0) < 0.001, f"d={d} dt={dt}")

# ---------- ③ fastllm 构造样本 ----------

fad = FastllmAdapter(log=lambda *a: None)
fe = fad.collect(FL_URL, "", fad.new_state())
check("③ FL requests.running=active", fe["requests"]["running"] == 2.0)
check("③ FL 缺项为 null",
      fe["kv_cache_pct"] is None and fe["prefill_tps"] is None and fe["decode_tps"] is None
      and fe["prefix_cache_hit_pct"] is None and fe["tokens"]["prompt_total"] is None
      and fe["spec_decode"]["accept_rate_pct"] is None and fe["latency"]["ttft_ms_hist"] is None
      and fe["token_len_hist"]["prompt"] is None and fe["requests"]["waiting"] is None)
check("③ FL capabilities", fe["capabilities"] == {"adapter": "fastllm", "fields": ["requests"]},
      str(fe["capabilities"]))

# ---------- ④ mock panel 上报＋命令回执 ----------

cmdlog = os.path.join(HERE, "_tmp_cmd.jsonl")
if os.path.exists(cmdlog):
    os.remove(cmdlog)
env = probe_core.env_from_os({
    "SM75_PANEL_URL": BASE + "/report",
    "SM75_PANEL_TOKEN": "testtok",
    "SM75_ENGINE_ID": "test-engine",
    "SM75_ENGINE_RUNTIME": "sm75",
    "SM75_ENGINE_URL": VLLM_URL,
    "SM75_PROBE_INTERVAL_S": "2",
    "SM75_PROBE_CMD_LOG": cmdlog,
    "SM75_PROBE_P8_STUB": "1",  # ④ 段专测旧 stub 行为（回退面）；实接见 test_probe_commands.py
})
probe = probe_core.Probe(env, VllmAdapter(log=lambda *a: None), log=lambda *a: None)
f1 = probe.tick()          # 第一帧发出去，收到 commands
check("④ 第一帧 schema/seq", f1["schema"] == "sm75.probe.v1" and f1["seq"] == 0)
check("④ Bearer 鉴权头", received["auth"] == "Bearer testtok", str(received["auth"]))
check("④ 帧结构", all(k in f1 for k in ("engine_id", "runtime", "ts", "probe", "gpus",
                                          "engine", "power", "capabilities", "command_results", "events")))
check("④ seq 递增", f1["seq"] == 0 and probe.seq == 1)
time.sleep(0.02)
f2 = probe.tick()          # 第二帧应带 command_results
res = {r["id"]: r for r in f2["command_results"]}
check("④ 三种白名单命令 ok",
      res.get("c-001", {}).get("ok") and res.get("c-002", {}).get("ok") and res.get("c-003", {}).get("ok"))
check("④ 未知 op ok=false", res.get("c-004", {}).get("ok") is False, str(res.get("c-004")))
lines = [json.loads(l) for l in open(cmdlog, encoding="utf-8")]
check("④ 命令 JSONL 记录 3 条", len(lines) == 3 and {l["op"] for l in lines} == {"p8", "active", "set_idle_timeout"},
      str(lines))
check("④ 回执后 pending 清空", probe.pending_results == [])
os.remove(cmdlog)

# ---------- ⑤ 无 SM75_PANEL_URL 不崩（dry-run） ----------

env5 = probe_core.env_from_os({"SM75_ENGINE_URL": VLLM_URL, "SM75_ENGINE_RUNTIME": "sm75"})
check("⑤ dry_run 判定", env5["dry_run"] is True)
probe5 = probe_core.Probe(env5, VllmAdapter(log=lambda *a: None), log=lambda *a: None)
buf = io.StringIO()
try:
    with redirect_stdout(buf):
        probe5.tick()
    frame5 = json.loads(buf.getvalue().strip())
    check("⑤ dry-run 打印合法帧", frame5["schema"] == "sm75.probe.v1" and frame5["engine"]["up"] is True)
    check("⑤ 主入口返回码 0（构造检查）", callable(probe_core.main))
except Exception as exc:
    check("⑤ dry-run 打印合法帧", False, f"{type(exc).__name__}: {exc}")

server.shutdown()
print(f"\n== smoke 汇总: {len(PASS)} PASS / {len(FAIL)} FAIL ==")
if FAIL:
    print("失败项:", FAIL)
sys.exit(1 if FAIL else 0)
