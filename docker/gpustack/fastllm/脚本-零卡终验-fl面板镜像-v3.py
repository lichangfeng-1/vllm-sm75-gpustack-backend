#!/usr/bin/env python3
"""FL-P4 零卡终验探针 v3（2026-12-25，容器内跑；派生自 FL-P3 v2 形制）。

基线 11 项不变（P0 启用 speedtest、P1 /、P2 speedtest 页、P3 WS 101 带 Origin、
P4/P5 同源代理 GET/POST、P6 SQL、P7 profiles 含 gpustack-external、P8 PANEL_STARTED、
D1 import pynvml／ftllm.cli）。新增：
  D2＋  补丁文件 sha 对拍（env EXP_SHA）＋注入绝对 URL 断言（页面 apiUrl）
  D2±   后端 18001 /api/models：绝对 URL→200 含行名（正控）；相对 URL→502（负控）
  P9    /usr/local/nvidia/lib64/libnvidia-api.so.1 存在且为 ELF
  P10   supervisor 进程在位（POWER_MODE=pstate 起 mock 后 pidfile＋/proc 存活）
  P11   /tmp/pstate-state.json 生成且 JSON 可解析
  P12   /api/power 报 nvapi=true；POST /api/power/p8 →200 且命令文件被消费
  P13   console/panel 日志无「P-State 需要挂载」报错；NvAPI 真调用失败仅记录（零卡预期）
逐项 PASS/FAIL，末行 SUMMARY。
"""
import hashlib
import http.client
import json
import os
import socket
import subprocess
import sys
import time

P = int(os.environ.get("SM75_CONSOLE_PORT", "16167"))
MP = int(os.environ.get("FLP_MOCK_PORT", "40016"))
KEY = open("/tmp/panel/key").read().strip()
EXP_SHA = os.environ.get("EXP_SHA", "").strip()
results = []


def rec(name, ok, note=""):
    results.append((name, "PASS" if ok else "FAIL", note))
    print("%-46s %s %s" % (name, "PASS" if ok else "FAIL", note))


def req(method, path, body=None, port=None, headers=None):
    c = http.client.HTTPConnection("127.0.0.1", port or P, timeout=20)
    hd = {"Host": "127.0.0.1:%d" % (port or P),
          "Origin": "http://127.0.0.1:%d" % (port or P),
          "Authorization": "Bearer " + KEY}
    if headers:
        hd.update(headers)
    data = json.dumps(body).encode() if isinstance(body, dict) else (body or None)
    if data is not None and "Content-Type" not in hd:
        hd["Content-Type"] = "application/json"
    c.request(method, path, body=data, headers=hd)
    r = c.getresponse()
    txt = r.read().decode("utf-8", "replace")
    c.close()
    return r.status, txt


print("-- PID1 argv:", open("/proc/1/cmdline").read().replace("\0", " ").strip())

st, _ = req("POST", "/console-api/benchmarks/extension?type=speedtest", {"enabled": True})
rec("P0 启用 speedtest", st == 200, "HTTP %d" % st)

st, _ = req("GET", "/")
rec("P1 console /", st == 200, "HTTP %d" % st)

st, txt2 = req("GET", "/bench-app/speedtest/")
rec("P2 speedtest 页", st == 200, "HTTP %d" % st)

# D2＋ 注入绝对 apiUrl（页面含 engineUrl 形态，且 reset 标记存在）
import re as _re
m = _re.search(r"let d_openai_apiUrl = [\"']([^\"']*)[\"']", txt2)
apiu = m.group(1) if m else ""
rec("D2＋ apiUrl 绝对含端口", apiu.startswith("http://127.0.0.1:%d/v1/chat/completions" % MP)
    if apiu else False, "apiUrl=%s" % apiu[:90])

# 补丁文件 sha 对拍
F = "/opt/sm75-workbench/console/original-tests.mjs"
sha = hashlib.sha256(open(F, "rb").read()).hexdigest() if os.path.exists(F) else ""
rec("D2＋ console 补丁 sha 对拍", (not EXP_SHA) or sha == EXP_SHA, "sha=%s…" % sha[:12])

try:
    s = socket.create_connection(("127.0.0.1", P), timeout=15)
    hs = ("GET /bench-app/speedtest/ws/test HTTP/1.1\r\n"
          "Host: 127.0.0.1:%d\r\nOrigin: http://127.0.0.1:%d\r\n"
          "Authorization: Bearer %s\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
          % (P, P, KEY))
    s.sendall(hs.encode())
    first = s.recv(256).split(b"\r\n")[0].decode("ascii", "replace")
    s.close()
except Exception as exc:  # noqa: BLE001
    first = "ERR %s" % exc
rec("P3 WS 101（带 Origin）", first.startswith("HTTP/1.1 101"), first)

st, txt = req("GET", "/bench-app/speedtest/model/v1/models")
rec("P4 同源代理 GET models", st == 200 and "flp-mock" in txt, "HTTP %d" % st)

st, txt = req("POST", "/bench-app/speedtest/model/v1/chat/completions",
              {"model": "flp-mock", "messages": [{"role": "user", "content": "hi"}],
               "max_tokens": 4, "stream": False})
rec("P5 同源代理 POST chat", st == 200 and "mock" in txt, "HTTP %d" % st)

st, _ = req("GET", "/bench-app/sql/")
rec("P6 SQL 页", st == 200, "HTTP %d" % st)

st, txt = req("GET", "/console-api/profiles")
rec("P7 profiles 含 gpustack-external", st == 200 and "gpustack-external" in txt, "HTTP %d" % st)

# D2± 后端 18001 /api/models 正控（绝对）＋负控（相对）
for tag, url, want in (("D2± 18001 绝对→200", "http://127.0.0.1:%d/v1/chat/completions" % MP, 200),
                       ("D2± 18001 相对→502", "/bench-app/speedtest/model/v1/chat/completions", 502)):
    try:
        st3, txt3 = req("POST", "/api/models", {"api_url": url, "timeout_ms": 5000},
                        port=18001, headers={"Authorization": ""})
        okp = (st3 == want) and (want != 200 or "flp-mock" in txt3)
        rec(tag, okp, "HTTP %d %s" % (st3, txt3[:120].replace("\n", " ")))
    except Exception as exc:  # noqa: BLE001
        rec(tag, False, "ERR %s" % exc)

for mod in ("pynvml", "ftllm.cli"):
    r = subprocess.run([sys.executable, "-c", "import %s" % mod], capture_output=True, timeout=30)
    rec("D1 import %s" % mod, r.returncode == 0, r.stderr.decode()[:80])

npid = subprocess.run(["pgrep", "-f", "console/server.mjs"], capture_output=True).stdout.decode().split("\n")[0]
if npid:
    env = open("/proc/%s/environ" % npid, "rb").read().decode("utf-8", "replace").split("\0")
    for line in sorted(x for x in env if x.startswith(("SM75_ENGINE", "SM75_EXTERNAL", "POWER_MODE", "PSTATE"))):
        print("  node-env:", line)
pl = open("/tmp/panel/panel.log").read() if os.path.exists("/tmp/panel/panel.log") else ""
rec("P8 PANEL_STARTED", "PANEL_STARTED" in pl)

# P9 libnvidia-api
LP = "/usr/local/nvidia/lib64/libnvidia-api.so.1"
magic = open(LP, "rb").read(4) == b"\x7fELF" if os.path.exists(LP) else False
rec("P9 libnvidia-api 存在且ELF", magic, LP if magic else "MISSING")

# P10 supervisor 进程（等待上限 60s）
sup_pid = ""
deadline = time.time() + 60
while time.time() < deadline:
    if os.path.exists("/tmp/pstate-supervisor.pid"):
        cand = open("/tmp/pstate-supervisor.pid").read().strip()
        if cand and os.path.exists("/proc/%s" % cand):
            sup_pid = cand
            break
    time.sleep(2)
rec("P10 supervisor 进程在位", bool(sup_pid), "pid=%s" % (sup_pid or "NONE"))
if sup_pid:
    senv = open("/proc/%s/environ" % sup_pid, "rb").read().decode("utf-8", "replace").split("\0")
    for line in sorted(x for x in senv if x.startswith(("PSTATE_", "POWER_MODE"))):
        print("  sup-env:", line)

# P11 state 文件（supervisor 每 POLL 秒写一次；上限 90s）
state = None
deadline = time.time() + 90
while time.time() < deadline:
    try:
        state = json.loads(open("/tmp/pstate-state.json").read())
        break
    except Exception:  # noqa: BLE001
        time.sleep(3)
rec("P11 pstate-state.json 生成", isinstance(state, dict) and "mode" in state, str(state)[:120])

# P12 /api/power nvapi 标志＋P8 按钮消费（harness 启动期 503 门：重试至 150s）
pw = None
st4 = 0
txt4 = ""
deadline = time.time() + 150
while time.time() < deadline:
    try:
        st4, txt4 = req("GET", "/console-api/power")
        pw = json.loads(txt4)
        break
    except Exception as exc:  # noqa: BLE001
        txt4 = "ERR %s" % exc
        time.sleep(5)
rec("P12a /api/power nvapi=true", st4 == 200 and isinstance(pw, dict) and pw.get("nvapi") is True, txt4[:120])
btn_ok = False
st5 = 0
txt5 = ""
deadline = time.time() + 60
while time.time() < deadline:
    try:
        st5, txt5 = req("POST", "/console-api/power/p8", {})
        if st5 == 200:
            btn_ok = True
            break
    except Exception as exc:  # noqa: BLE001
        txt5 = "ERR %s" % exc
    time.sleep(5)
consumed = False
if btn_ok:
    dl = time.time() + 20
    while time.time() < dl:
        slog = open("/tmp/pstate-supervisor.log").read() if os.path.exists("/tmp/pstate-supervisor.log") else ""
        if "manual P8 requested" in slog or not os.path.exists("/tmp/pstate-command.json"):
            consumed = True
            break
        time.sleep(1)
rec("P12b P8 按钮 200＋命令被消费", btn_ok and consumed, "HTTP %d %s" % (st5, txt5[:80]))

# P13 日志无缺 lib 报错；NvAPI 失败仅记录
bad = "P-State 需要挂载" in pl
slog_all = open("/tmp/pstate-supervisor.log").read() if os.path.exists("/tmp/pstate-supervisor.log") else ""
rec("P13 console 无缺lib报错", not bad, "found-in-panel-log" if bad else "clean")
print("-- P13-记录 零卡预期 NvAPI/NVML 失败行（不计分）:",
      [l for l in slog_all.splitlines() if "NvAPI" in l or "nvml" in l.lower()][:3])

fails = [x for x in results if x[1] == "FAIL"]
print("SUMMARY total=%d pass=%d fail=%d %s" % (len(results), len(results) - len(fails), len(fails),
      "ALL_GREEN" if not fails else "FAILED:" + ",".join(x[0] for x in fails)))
