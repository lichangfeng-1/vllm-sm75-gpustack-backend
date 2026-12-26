#!/usr/bin/env python3
"""FL-P4 面板镜像入口适配器 v3（2026-12-25，派生自 FL-P3 v2）。

v3 相对 v2 唯一新增＝P8 链补回（用户批注 Q13 同 RT-P3 方向，禁用代替修复＝错修）：
外部模式（SM75_EXTERNAL_ENGINE=1）下面板 server.mjs 的 start() 直接抛
「GPUStack 托管模型由平台启停」⇒ standalone 永不 spawn pstate-supervisor，
FL 引擎又不经 vLLM 线的 pstate-entrypoint.sh 包装——容器内没有任何进程起 supervisor，
P8 按钮写的 /tmp/pstate-command.json 无人消费、角标读的 /tmp/pstate-state.json 永不生成。
本适配器在 POWER_MODE=pstate 且未显式 SM75_PSTATE_DISABLE 时，起
bash /opt/vllm-sm75/pstate-supervisor.sh（PSTATE_* env 原样透传；
PSTATE_METRICS_URL 缺省改指真实引擎端口，fastllm mock/真引擎有 /metrics），
随后照旧 exec 引擎，行为与 vLLM 线 pstate-entrypoint.sh 等价（容器停止时 supervisor
随 PID namespace 终止，与 vLLM 线后台起法一致）。

翻译表与 v2 完全一致（见 FL-P3 交付注释）：
  首个非-位置参数 -> server 位置参数（模型目录）
  --tensor-parallel-size N/=N -> --tp auto；--served-model-name X -> --model_name X；
  --max-model-len / 两枚 vLLM 注入旗标 -> 丢弃；其余透传。
env 钩子：FLP_PYTHON（默认 python3）、FLP_MODULE（默认 ftllm.cli）、
FLP_TRANSLATE_ONLY=1＝只打印翻译 JSON 并退出（零卡干跑断言，不起 supervisor 不 exec）。
命名以 "runtime-entrypoint.py" 结尾＝刻意匹配 panel-sidecar.py engine_args() 剥离规则。
"""
import json
import os
import re
import subprocess
import sys

DROP_WITH_OPT_VALUE = (
    "--disable-access-log-for-endpoints",
    "--enable-prompt-tokens-details",
)

SUPERVISOR = "/opt/vllm-sm75/pstate-supervisor.sh"
PSTATE_LOG = "/tmp/pstate-supervisor.log"
PSTATE_LIB = "/usr/local/nvidia/lib64/libnvidia-api.so.1"


def translate(argv):
    """返回最终 exec 的 argv 列表；缺模型路径抛 ValueError。"""
    py = os.environ.get("FLP_PYTHON") or "python3"
    module = os.environ.get("FLP_MODULE") or "ftllm.cli"
    tokens = list(argv)
    model = ""
    out = []
    i = 0
    n = len(tokens)
    while i < n:
        tok = tokens[i]
        if tok in DROP_WITH_OPT_VALUE:
            if i + 1 < n and not tokens[i + 1].startswith("-"):
                i += 2
            else:
                i += 1
        elif tok.startswith("--disable-access-log-for-endpoints=") or tok.startswith(
            "--enable-prompt-tokens-details="
        ):
            i += 1
        elif tok == "--tensor-parallel-size":
            if i + 1 < n and not tokens[i + 1].startswith("-"):
                i += 2
            else:
                i += 1
            out += ["--tp", "auto"]
        elif tok.startswith("--tensor-parallel-size="):
            out += ["--tp", "auto"]
            i += 1
        elif tok == "--max-model-len":
            if i + 1 < n and not tokens[i + 1].startswith("-"):
                i += 2
            else:
                i += 1
        elif tok.startswith("--max-model-len="):
            i += 1
        elif tok == "--served-model-name":
            if i + 1 < n:
                out += ["--model_name", tokens[i + 1]]
                i += 2
            else:
                i += 1
        elif tok.startswith("--served-model-name="):
            out += ["--model_name", tok.split("=", 1)[1]]
            i += 1
        elif tok.startswith("-"):
            out.append(tok)
            i += 1
        else:
            if not model:
                model = tok
            else:
                out.append(tok)
            i += 1
    if not model:
        raise ValueError("缺少模型路径位置参数")
    return [py, "-m", module, "server", model] + out


def truthy(name):
    return str(os.environ.get(name) or "").strip().lower() in ("1", "true", "yes", "on")


def start_pstate_supervisor(cmd_argv=None):
    """POWER_MODE=pstate 时后台拉起 pstate-supervisor；一切失败只告警不拦引擎。"""
    if os.environ.get("POWER_MODE", "").strip().lower() != "pstate":
        return
    if truthy("SM75_PSTATE_DISABLE"):
        print("[fl-runtime-entrypoint] SM75_PSTATE_DISABLE set; container supervisor off (host owns P8)", file=sys.stderr)
        return
    if not os.path.exists(SUPERVISOR):
        print("[fl-runtime-entrypoint] WARN %s missing; P8 chain incomplete" % SUPERVISOR, file=sys.stderr)
        return
    if not os.path.exists(PSTATE_LIB):
        print("[fl-runtime-entrypoint] WARN %s missing; NvAPI will fail until mounted/baked" % PSTATE_LIB, file=sys.stderr)
    env = dict(os.environ)
    if not env.get("PSTATE_METRICS_URL"):
        port = env.get("SM75_ENGINE_PORT") or ""
        if not port:
            m = re.search(r":(\d+)", env.get("SM75_ENGINE_URL", ""))
            port = m.group(1) if m else ""
        if not port and cmd_argv:
            for i, tok in enumerate(cmd_argv):
                if tok == "--port" and i + 1 < len(cmd_argv):
                    port = cmd_argv[i + 1]
                    break
                if tok.startswith("--port="):
                    port = tok.split("=", 1)[1]
                    break
        if port:
            env["PSTATE_METRICS_URL"] = "http://127.0.0.1:%s/metrics" % port
    try:
        log = open(PSTATE_LOG, "ab", buffering=0)
        proc = subprocess.Popen(
            ["bash", SUPERVISOR], env=env, stdout=log, stderr=log, start_new_session=True
        )
        print("[fl-runtime-entrypoint] pstate supervisor started pid=%d (POWER_MODE=pstate)" % proc.pid, file=sys.stderr)
    except Exception as exc:  # noqa: BLE001
        print("[fl-runtime-entrypoint] WARN supervisor start failed: %r" % exc, file=sys.stderr)


if __name__ == "__main__":
    try:
        cmd = translate(sys.argv[1:])
    except ValueError as exc:
        print("[fl-runtime-entrypoint] %s" % exc, file=sys.stderr)
        sys.exit(2)
    if truthy("FLP_TRANSLATE_ONLY"):
        print(json.dumps({"argv": cmd}, ensure_ascii=False))
        sys.exit(0)
    start_pstate_supervisor(cmd)
    os.execvp(cmd[0], cmd)
