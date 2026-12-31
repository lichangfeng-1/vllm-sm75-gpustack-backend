"""测试：panel-sidecar.py 跨机 advertise env 透传（不覆盖/不猜测）。

运行：python -I tests/test_panel_sidecar_advertise.py（stdlib；importlib 加载同级 panel-sidecar.py）
覆盖：engine_environment 保留 SM75_ENGINE_ADVERTISE_URL/HOST（env 已给原样透传、未设不猜）、
      内部 SM75_ENGINE_URL 仍把 --host 0.0.0.0/:: 映 127.0.0.1、--api-key 剥离旧行为、
      launch_engine_sidecars 传给探针子进程的 env 含 advertise 键且内部地址不变、
      SM75_PROBE_DISABLE=1 不起探针但返回 env 仍保留 advertise。
"""
import importlib.util
import json
import os
import sys
import tempfile
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
PROBE_DIR = os.path.dirname(HERE)
PANEL_DIR = os.path.dirname(PROBE_DIR)
SIDECAR_PATH = os.path.join(PANEL_DIR, "panel-sidecar.py")

spec = importlib.util.spec_from_file_location("panel_sidecar_s74test", SIDECAR_PATH)
sidecar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sidecar)

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("PASS" if cond else "FAIL") + f" | {name}" + (f" | {detail}" if detail and not cond else ""))


ARGV = ["vllm", "serve", "/models/my-model", "--host", "0.0.0.0",
        "--port", "8000", "--served-model-name", "m1"]
TEST_KEY = "sk-sidecar-advertise-test-constant-not-real"
ADV_URL = "http://10.0.0.5:8000"
ADV_HOST = "10.0.0.5"

# ---------- ① engine_environment：无 advertise 时不猜（旧行为不回归） ----------
r_plain = sidecar.engine_environment(ARGV, {})
check("① 无 advertise env → 不写 advertise 键",
      "SM75_ENGINE_ADVERTISE_URL" not in r_plain and "SM75_ENGINE_ADVERTISE_HOST" not in r_plain,
      str(sorted(r_plain)))
check("① --host 0.0.0.0 → 内部 SM75_ENGINE_URL=http://127.0.0.1:8000",
      r_plain.get("SM75_ENGINE_URL") == "http://127.0.0.1:8000" and r_plain.get("SM75_ENGINE_PORT") == "8000",
      str(r_plain.get("SM75_ENGINE_URL")))
check("① 模型名与参数旧行为不变",
      r_plain.get("SM75_ENGINE_MODEL") == "m1" and "/models/my-model" in r_plain.get("SM75_ENGINE_ARGS", ""),
      str(r_plain.get("SM75_ENGINE_MODEL")))

# ---------- ② advertise URL/HOST 已设：原样透传、不被内部 URL 覆盖 ----------
r_url = sidecar.engine_environment(ARGV, {"SM75_ENGINE_ADVERTISE_URL": ADV_URL})
check("② ADVERTISE_URL 透传",
      r_url.get("SM75_ENGINE_ADVERTISE_URL") == ADV_URL,
      str(r_url.get("SM75_ENGINE_ADVERTISE_URL")))
check("② 透传 advertise 不改内部 SM75_ENGINE_URL",
      r_url.get("SM75_ENGINE_URL") == "http://127.0.0.1:8000")
r_host = sidecar.engine_environment(ARGV, {"SM75_ENGINE_ADVERTISE_HOST": ADV_HOST})
check("② 仅 ADVERTISE_HOST 透传且不自动拼 URL",
      r_host.get("SM75_ENGINE_ADVERTISE_HOST") == ADV_HOST
      and "SM75_ENGINE_ADVERTISE_URL" not in r_host, str(sorted(r_host)))
r_both = sidecar.engine_environment(
    ARGV, {"SM75_ENGINE_ADVERTISE_URL": "  " + ADV_URL + "  ",
           "SM75_ENGINE_ADVERTISE_HOST": " " + ADV_HOST + " "})
check("② URL/HOST 同设均透传并 trim",
      r_both.get("SM75_ENGINE_ADVERTISE_URL") == ADV_URL
      and r_both.get("SM75_ENGINE_ADVERTISE_HOST") == ADV_HOST, str(r_both))

# ---------- ③ --api-key 旧行为＋advertise 共存 ----------
argv_key = ARGV + ["--api-key", TEST_KEY]
r_key = sidecar.engine_environment(argv_key, {"SM75_ENGINE_ADVERTISE_URL": ADV_URL})
check("③ --api-key 提取到 SM75_ENGINE_KEY 且从 SM75_ENGINE_ARGS 剥离（旧行为）",
      r_key.get("SM75_ENGINE_KEY") == TEST_KEY
      and TEST_KEY not in r_key.get("SM75_ENGINE_ARGS", "")
      and "--api-key" not in r_key.get("SM75_ENGINE_ARGS", ""),
      str(r_key.get("SM75_ENGINE_ARGS")))
check("③ 提取 api-key 同时 advertise 透传保留",
      r_key.get("SM75_ENGINE_ADVERTISE_URL") == ADV_URL)

# ---------- ④ host 映射旧行为回归 ----------
r_v6 = sidecar.engine_environment(["vllm", "serve", "/models/m", "--host", "::", "--port", "9000"], {})
check("④ --host :: → 127.0.0.1 内部地址保留",
      r_v6.get("SM75_ENGINE_URL") == "http://127.0.0.1:9000", str(r_v6.get("SM75_ENGINE_URL")))
r_explicit = sidecar.engine_environment(["vllm", "serve", "/models/m", "--host", "10.1.1.1", "--port", "9001"], {})
check("④ 显式 --host 10.1.1.1 仍用于内部 SM75_ENGINE_URL",
      r_explicit.get("SM75_ENGINE_URL") == "http://10.1.1.1:9001", str(r_explicit.get("SM75_ENGINE_URL")))
check("④ 空 argv → 返回 {}（旧行为）", sidecar.engine_environment([], {"SM75_ENGINE_ADVERTISE_URL": ADV_URL}) == {})

# ---------- ⑤ environ=None 时读 os.environ（launch 实际调用方式） ----------
with mock.patch.dict(os.environ, {"SM75_ENGINE_ADVERTISE_URL": ADV_URL,
                                  "SM75_ENGINE_ADVERTISE_HOST": ADV_HOST}, clear=False):
    r_env = sidecar.engine_environment(ARGV)
check("⑤ 默认从 os.environ 读 advertise 并透传",
      r_env.get("SM75_ENGINE_ADVERTISE_URL") == ADV_URL
      and r_env.get("SM75_ENGINE_ADVERTISE_HOST") == ADV_HOST, str(sorted(r_env)))


# ---------- ⑥ launch_engine_sidecars：探针子进程 env 含 advertise ----------
class FakeProc:
    pid = 43210


def run_launch(extra_env):
    calls = []

    def fake_popen(cmd, **kwargs):
        calls.append((list(cmd), dict(kwargs)))
        return FakeProc()

    root = tempfile.mkdtemp(prefix="sidecar-adv-")
    base_env = {
        "SM75_CONSOLE_ROOT": root,
        "SM75_PANEL_URL": "http://panel.example:1615/api/engine/v1/report",
        "SM75_PANEL_TOKEN": "tok-sidecar-adv-test",
    }
    base_env.update(extra_env)
    with mock.patch.dict(os.environ, base_env, clear=True), \
            mock.patch.object(sidecar.subprocess, "Popen", side_effect=fake_popen):
        returned = sidecar.launch_engine_sidecars(ARGV, base_env["SM75_PANEL_URL"])
    return calls, returned


calls, returned = run_launch({"SM75_ENGINE_ADVERTISE_URL": ADV_URL,
                              "SM75_ENGINE_ADVERTISE_HOST": ADV_HOST})
check("⑥ launch 起 1 个探针子进程（无 P8 时不起 supervisor）", len(calls) == 1, str(len(calls)))
probe_cmd, probe_kwargs = calls[0] if calls else ([], {})
probe_env = probe_kwargs.get("env") or {}
check("⑥ 探针 cmd 为 -I -c 注入 probe_core.main",
      "-I" in probe_cmd and any("from probe_core import main" in str(c) for c in probe_cmd),
      str(probe_cmd))
check("⑥ 探针 env 含 ADVERTISE_URL/HOST（行 env 透传）",
      probe_env.get("SM75_ENGINE_ADVERTISE_URL") == ADV_URL
      and probe_env.get("SM75_ENGINE_ADVERTISE_HOST") == ADV_HOST, str(sorted(probe_env)))
check("⑥ 探针 env 内部地址仍 127.0.0.1:8000（--host 0.0.0.0 映射保留）",
      probe_env.get("SM75_ENGINE_URL") == "http://127.0.0.1:8000"
      and probe_env.get("SM75_ENGINE_MODEL") == "m1"
      and probe_env.get("SM75_ENGINE_RUNTIME") == "sm75", str(probe_env.get("SM75_ENGINE_URL")))
check("⑥ launch 返回值 env 含 advertise 键",
      returned.get("SM75_ENGINE_ADVERTISE_URL") == ADV_URL
      and returned.get("SM75_ENGINE_ADVERTISE_HOST") == ADV_HOST)

calls_off, returned_off = run_launch({"SM75_PROBE_DISABLE": "1",
                                      "SM75_ENGINE_ADVERTISE_URL": ADV_URL})
check("⑥ SM75_PROBE_DISABLE=1 → 不起探针子进程", len(calls_off) == 0, str(len(calls_off)))
check("⑥ 禁用探针时返回 env 仍保留 advertise", returned_off.get("SM75_ENGINE_ADVERTISE_URL") == ADV_URL)

print(f"\n== PANEL-SIDECAR advertise 汇总: {len(PASS)} PASS / {len(FAIL)} FAIL ==")
if FAIL:
    print("失败项:", FAIL)
sys.exit(1 if FAIL else 0)
