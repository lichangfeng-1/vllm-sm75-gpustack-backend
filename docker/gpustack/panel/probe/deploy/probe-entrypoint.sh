#!/usr/bin/env bash
# sm75-probe 薄 wrapper（overlay 与 sidecar 共用）：
#   --sidecar：独立探针容器（不 exec 引擎；拉起探针/可选 P8 后常驻 PID1）
#   默认 overlay 模式：推导 env、按 env 拉起 P8 supervisor 与探针，再 exec 原镜像入口
# 约定（与 panel-sidecar.py launch_engine_sidecars 同口径）：
#   SM75_PANEL_URL 空或 SM75_PROBE_DISABLE=1 → 不起探针；
#   POWER_MODE!=pstate 或 PSTATE_GPUS 空或 SM75_PSTATE_DISABLE=1 → 不起 supervisor；
#   SM75_PSTATE_ALREADY_IN_ENTRYPOINT=1 → 原入口已含 supervisor，不重复拉起。
# 选项 env（诊断/测试用，默认值即生产路径）：
#   SM75_PROBE_DIR 探针目录（默认 /opt/sm75-workbench/probe，否则脚本上级目录）
#   SM75_PROBE_LOG_DIR 日志目录（默认 /var/log，不可写回退 /tmp）
#   SM75_ORIG_EXEC_JSON 原入口快照（默认 <probe_dir>/orig-exec.json）
#   SM75_PROBE_SIDECAR_HOLD 仅 --sidecar：替换常驻命令（默认 sleep infinity）
set -u

SIDECAR=0
if [[ "${1:-}" == "--sidecar" ]]; then
  SIDECAR=1
  shift
fi

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROBE_DIR="${SM75_PROBE_DIR:-}"
if [[ -z "$PROBE_DIR" ]]; then
  if [[ -f "/opt/sm75-workbench/probe/probe_core.py" ]]; then
    PROBE_DIR="/opt/sm75-workbench/probe"
  else
    PROBE_DIR="$(cd "$SELF_DIR/.." && pwd)"
  fi
fi

LOG_DIR="${SM75_PROBE_LOG_DIR:-/var/log}"
if ! { mkdir -p "$LOG_DIR" 2>/dev/null && : >> "$LOG_DIR/.sm75-probe-write-test" 2>/dev/null; }; then
  LOG_DIR="${SM75_PROBE_LOG_DIR:-/tmp}"
  mkdir -p "$LOG_DIR" 2>/dev/null || true
fi
rm -f "$LOG_DIR/.sm75-probe-write-test" 2>/dev/null || true
PROBE_LOG="$LOG_DIR/sm75-probe.log"
PSTATE_LOG="$LOG_DIR/sm75-pstate.log"

log_msg() {
  printf '[probe-entrypoint] %s\n' "$*" >&2
}

start_supervisor() {
  [[ "${POWER_MODE:-}" == "pstate" ]] || return 0
  [[ -n "${PSTATE_GPUS:-}" ]] || return 0
  [[ "${SM75_PSTATE_DISABLE:-0}" != "1" ]] || return 0
  [[ "${SM75_PSTATE_ALREADY_IN_ENTRYPOINT:-0}" != "1" ]] || return 0
  local script="$PROBE_DIR/pstate-supervisor.sh"
  if [[ ! -f "$script" ]]; then
    log_msg "WARN 缺少 $script，不启动 P8 supervisor"
    return 0
  fi
  if [[ -z "${PSTATE_METRICS_URL:-}" ]]; then
    local engine_url="${SM75_ENGINE_URL:-http://127.0.0.1:8000}"
    export PSTATE_METRICS_URL="${engine_url%/}/metrics"
  fi
  export PSTATE_CMD_FILE="${PSTATE_CMD_FILE:-/tmp/pstate-command.json}"
  export PSTATE_STATE_FILE="${PSTATE_STATE_FILE:-/tmp/pstate-state.json}"
  export PSTATE_PID_FILE="${PSTATE_PID_FILE:-/tmp/pstate-supervisor.pid}"
  export SM75_PROBE_P8_CMD_FILE="${SM75_PROBE_P8_CMD_FILE:-$PSTATE_CMD_FILE}"
  export SM75_PROBE_PSTATE_STATE_FILE="${SM75_PROBE_PSTATE_STATE_FILE:-$PSTATE_STATE_FILE}"
  export SM75_PROBE_IDLE_TIMEOUT_S="${SM75_PROBE_IDLE_TIMEOUT_S:-${PSTATE_IDLE_TIMEOUT:-1800}}"
  bash "$script" >> "$PSTATE_LOG" 2>&1 < /dev/null &
  local pid=$!
  log_msg "P8 supervisor started pid=$pid log=$PSTATE_LOG gpus=$PSTATE_GPUS"
}

start_probe() {
  [[ -n "${SM75_PANEL_URL:-}" ]] || return 0
  [[ "${SM75_PROBE_DISABLE:-0}" != "1" ]] || return 0
  if [[ ! -f "$PROBE_DIR/probe_core.py" ]]; then
    printf 'PROBE_START_FAILED 缺少 %s/probe_core.py\n' "$PROBE_DIR" >> "$PROBE_LOG" 2>/dev/null || true
    log_msg "PROBE_START_FAILED missing probe_core.py"
    return 0
  fi
  local py=""
  if command -v python3 >/dev/null 2>&1; then py="python3"; elif command -v python >/dev/null 2>&1; then py="python"; fi
  if [[ -z "$py" ]]; then
    printf 'PROBE_START_FAILED python3/python 不可用\n' >> "$PROBE_LOG" 2>/dev/null || true
    log_msg "PROBE_START_FAILED python3 missing"
    return 0
  fi
  local pdir_esc="${PROBE_DIR//\'/\\\'}"
  local code="import sys; sys.path.insert(0, '$pdir_esc'); from probe_core import main; sys.exit(main())"
  "$py" -I -c "$code" >> "$PROBE_LOG" 2>&1 < /dev/null &
  local pid=$!
  log_msg "probe started pid=$pid log=$PROBE_LOG"
}

if (( SIDECAR == 0 )); then
  ORIG_EXEC="${SM75_ORIG_EXEC_JSON:-$PROBE_DIR/orig-exec.json}"
  ENTRY_ARGS=()
  FORWARD_ARGS=()
  if command -v python3 >/dev/null 2>&1 || command -v python >/dev/null 2>&1; then
    PY="$(command -v python3 || command -v python)"
    TMPD="$(mktemp -d "${TMPDIR:-/tmp}/sm75-probe-entry.XXXXXX" 2>/dev/null || echo "/tmp/sm75-probe-entry.$$")"
    mkdir -p "$TMPD" 2>/dev/null || true
    if "$PY" - "$ORIG_EXEC" "$TMPD/ep.nul" "$TMPD/args.nul" "$TMPD/env.kv" "$@" <<'PY'
import json, os, sys

orig_path, ep_out, args_out, env_out = sys.argv[1:5]
argv = [str(a) for a in sys.argv[5:]]

try:
    with open(orig_path, encoding="utf-8") as fh:
        raw = json.load(fh)
    orig = raw if isinstance(raw, dict) else {}
except Exception:
    orig = {}

def as_list(value):
    if isinstance(value, list):
        return [str(x) for x in value]
    if isinstance(value, str) and value.strip():
        return [value]
    return []

entry = as_list(orig.get("Entrypoint"))
cmd = as_list(orig.get("Cmd"))
forward = list(argv) if argv else list(cmd)

def flag_value(args, name):
    for i, a in enumerate(args):
        if a == name and i + 1 < len(args):
            return args[i + 1]
        if a.startswith(name + "="):
            return a.split("=", 1)[1]
    return None

eng = list(forward)
if "serve" in eng:
    eng = eng[eng.index("serve") + 1:]
elif eng and eng[0].endswith("vllm"):
    eng = eng[1:]
elif len(eng) > 1 and eng[0].endswith("runtime-entrypoint.py"):
    eng = eng[1:]

api_key = flag_value(eng, "--api-key")
if api_key:
    stripped, skip = [], False
    for a in forward:
        if skip:
            skip = False
            continue
        if a == "--api-key":
            skip = True
            continue
        if a.startswith("--api-key="):
            continue
        stripped.append(a)
    forward = stripped

host = flag_value(eng, "--host") or "127.0.0.1"
if host in ("0.0.0.0", "::", "[::]", ""):
    host = "127.0.0.1"
port = flag_value(eng, "--port") or "8000"
served = flag_value(eng, "--served-model-name")
model_path = flag_value(eng, "--model")
if not model_path:
    for i, a in enumerate(eng):
        if a.startswith("-"):
            continue
        if i > 0 and eng[i - 1] in (
            "--host", "--port", "--served-model-name", "--api-key",
            "--dtype", "--max-model-len", "--tensor-parallel-size",
        ):
            continue
        model_path = a
        break
model = served or (os.path.basename(model_path.rstrip("/")) if model_path else "model")
derived = {
    "SM75_ENGINE_URL": "http://%s:%s" % (host, port),
    "SM75_ENGINE_PORT": port,
    "SM75_ENGINE_MODEL": model,
}
if api_key:
    derived["SM75_ENGINE_KEY"] = api_key
for a in forward:
    if "rt-runtime-entrypoint" in a:
        derived["SM75_ENGINE_RUNTIME"] = "rt"
        break
    if "fl-runtime-entrypoint" in a:
        derived["SM75_ENGINE_RUNTIME"] = "fl"
        break

def write_nul(path, items):
    with open(path, "wb") as fh:
        for item in items:
            fh.write(item.encode("utf-8", "surrogateescape") + b"\0")

write_nul(ep_out, entry)
write_nul(args_out, forward)
with open(env_out, "w", encoding="utf-8") as fh:
    for key, value in derived.items():
        fh.write("%s=%s\n" % (key, str(value).replace("\n", " ")))
PY
    then
      if [[ -s "$TMPD/ep.nul" ]]; then
        while IFS= read -r -d '' _item; do ENTRY_ARGS+=("$_item"); done < "$TMPD/ep.nul"
      fi
      if [[ -s "$TMPD/args.nul" ]]; then
        while IFS= read -r -d '' _item; do FORWARD_ARGS+=("$_item"); done < "$TMPD/args.nul"
      fi
      while IFS= read -r _line; do
        [[ -z "$_line" ]] && continue
        _k="${_line%%=*}"
        _v="${_line#*=}"
        _cur="$(printenv "$_k" 2>/dev/null || true)"
        if [[ -z "$_cur" ]]; then
          export "$_k=$_v"
        fi
      done < "$TMPD/env.kv"
    else
      log_msg "WARN 原入口/env 推导失败，保留现有 env 与原始参数"
      if (( $# > 0 )); then FORWARD_ARGS=("$@"); fi
    fi
    rm -rf "$TMPD" 2>/dev/null || true
  else
    log_msg "WARN 无 python3/python：跳过 env 推导（使用已有 env 与原始参数）"
    if (( $# > 0 )); then FORWARD_ARGS=("$@"); fi
  fi

  if [[ -z "${SM75_ENGINE_ADVERTISE_URL:-}" && -n "${SM75_ENGINE_ADVERTISE_HOST:-}" ]]; then
    export SM75_ENGINE_ADVERTISE_URL="http://${SM75_ENGINE_ADVERTISE_HOST}:${SM75_ENGINE_PORT:-8000}"
  fi
else
  if (( $# > 0 )); then
    log_msg "忽略 --sidecar 后的多余参数：$*"
  fi
fi

start_supervisor
start_probe

if (( SIDECAR == 1 )); then
  if [[ -n "${SM75_PROBE_SIDECAR_HOLD:-}" ]]; then
    read -r -a _hold_cmd <<< "$SM75_PROBE_SIDECAR_HOLD"
    exec "${_hold_cmd[@]}"
  fi
  exec sleep infinity
fi

if (( ${#ENTRY_ARGS[@]} > 0 )); then
  exec "${ENTRY_ARGS[@]}" "${FORWARD_ARGS[@]}"
elif (( ${#FORWARD_ARGS[@]} > 0 )); then
  exec "${FORWARD_ARGS[@]}"
else
  log_msg "无可执行入口（orig-exec.json 缺 Entrypoint/Cmd 且无参数）"
  exit 127
fi
