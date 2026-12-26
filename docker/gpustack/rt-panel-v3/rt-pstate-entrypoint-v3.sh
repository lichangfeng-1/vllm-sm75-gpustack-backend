#!/usr/bin/env bash
# rt-pstate-entrypoint-v3.sh｜窗口RT-P3（2026-12-25）：在 v2（RT base 实物）基础上做两处补链改动，
#   其余逐字节保留 v2 语义（fast-path 门控、GPU_IDS 解析、stop/term 逻辑）。
# 变更 1：当 /opt/vllm-sm75/pstate-supervisor.sh 可执行时，起 supervisor（而非裸 pstated）。
#   supervisor 每轮写 /tmp/pstate-state.json（面板角标数据源）、消费 /tmp/pstate-command.json
#   （面板 P8 按钮指令，POST /api/power/p8 写入）、按 /metrics 流量与 nvidia-smi 利用率
#   在 active(-psl 16)/idle(-psl 8) 间切换内部 pstated；其 TERM trap 自清理子进程与状态文件，
#   故沿用 PSTATE_PID 变量即可被本脚本 stop_pstated 收尾。
# 变更 2：从引擎 argv 推导 PSTATE_METRICS_URL（--host/--port/--http-port），使 supervisor
#   能探到 GPUStack 注入端口上的 /metrics；行 env 已显式给定 PSTATE_METRICS_URL 时不覆盖。
# 无 supervisor 时回退 v2 裸 pstated 行为（不回归）。
set -euo pipefail

# Fast-path bypass: zero delay for config/help/version checks or explicit opt-out.
if [[ "${SM75_PSTATE_DISABLE:-0}" == "1" || "${POWER_MODE:-pstate}" != "pstate" ]]; then
  exec /usr/local/bin/sm75-rt "$@"
fi
case "${1:-}" in
  doctor|plan|audit-ptx)
    exec /usr/local/bin/sm75-rt "$@"
    ;;
esac
for arg in "$@"; do
  case "${arg}" in
    --check-config|-h|--help|-V|--version)
      exec /usr/local/bin/sm75-rt "$@"
      ;;
  esac
done

PSTATE_PID=""
if [[ -x /usr/local/bin/nvidia-pstated ]]; then
  GPU_IDS="${PSTATE_GPUS:-}"
  if [[ -z "${GPU_IDS}" && -n "${CUDA_VISIBLE_DEVICES:-}" ]]; then
    cvd="${CUDA_VISIBLE_DEVICES//[[:space:]]/}"
    case "${cvd}" in
      all|ALL|"")
        if command -v nvidia-smi >/dev/null 2>&1; then
          GPU_IDS="$(nvidia-smi --query-gpu=index --format=csv,noheader 2>/dev/null | tr -d ' \r' | grep -E '^[0-9]+$' | paste -sd, - || true)"
        fi
        ;;
      none|void|NONE|VOID)
        GPU_IDS=""
        ;;
      *)
        if [[ "${cvd}" =~ ^[0-9]+(,[0-9]+)*$ ]]; then
          GPU_IDS="${cvd}"
        elif command -v nvidia-smi >/dev/null 2>&1; then
          GPU_IDS="$(nvidia-smi --query-gpu=index --format=csv,noheader -i "${cvd}" 2>/dev/null | tr -d ' \r' | grep -E '^[0-9]+$' | paste -sd, - || true)"
        fi
        ;;
    esac
  elif [[ -z "${GPU_IDS}" ]] && command -v nvidia-smi >/dev/null 2>&1; then
    GPU_IDS="$(nvidia-smi --query-gpu=index --format=csv,noheader 2>/dev/null | tr -d ' \r' | grep -E '^[0-9]+$' | paste -sd, - || true)"
  fi
  if [[ -n "${GPU_IDS}" ]]; then
    PSTATE_LOW="${PSTATE_LOW:-8}"
    PSTATE_HIGH="${PSTATE_HIGH:-16}"
    if [[ "${PSTATE_LOW}" == "0" && "${PSTATE_HIGH}" == "0" ]]; then
      echo "[pstate] refusing -psl 0 -psh 0 (pins T10 at ~645MHz)" >&2
      exit 2
    fi
    if [[ -x /opt/vllm-sm75/pstate-supervisor.sh ]]; then
      # 从引擎 argv 推导 metrics URL（GPUStack 注入 --host/--port；rt-entrypoint.sh 已把 --port 译为 --http-port）
      mhost="127.0.0.1"
      mport="8000"
      prev=""
      for arg in "$@"; do
        case "${prev}" in
          --host|--listen-host) mhost="$arg" ;;
          --port|--http-port) mport="$arg" ;;
        esac
        case "${arg}" in
          --host=*) mhost="${arg#*=}" ;;
          --port=*) mport="${arg#*=}" ;;
          --http-port=*) mport="${arg#*=}" ;;
        esac
        prev="$arg"
      done
      case "${mhost}" in
        0.0.0.0|"::"|"") mhost="127.0.0.1" ;;
      esac
      case "${mport}" in
        ''|*[!0-9]*) mport="8000" ;;
      esac
      export PSTATE_METRICS_URL="${PSTATE_METRICS_URL:-http://${mhost}:${mport}/metrics}"
      bash /opt/vllm-sm75/pstate-supervisor.sh >&2 &
      PSTATE_PID=$!
      echo "[pstate] started supervisor pid=${PSTATE_PID} gpus=${GPU_IDS} metrics=${PSTATE_METRICS_URL}" >&2
    else
      PSTATE_UTIL="${PSTATE_UTIL:-0}"
      PSTATE_IBS="${PSTATE_IBS:-5}"
      PSTATE_POLL_MS="${PSTATE_POLL_MS:-100}"
      /usr/local/bin/nvidia-pstated \
        -i "${GPU_IDS}" \
        -psl "${PSTATE_LOW}" \
        -psh "${PSTATE_HIGH}" \
        -ut "${PSTATE_UTIL}" \
        -ibs "${PSTATE_IBS}" \
        -si "${PSTATE_POLL_MS}" >&2 &
      PSTATE_PID=$!
      echo "[pstate] started nvidia-pstated pid=${PSTATE_PID} gpus=${GPU_IDS} (-psl ${PSTATE_LOW} -psh ${PSTATE_HIGH} -ut ${PSTATE_UTIL} -ibs ${PSTATE_IBS} -si ${PSTATE_POLL_MS})" >&2
    fi
  fi
fi

/usr/local/bin/sm75-rt "$@" &
RT_PID=$!

stop_pstated() {
  if [[ -n "${PSTATE_PID}" ]] && kill -0 "${PSTATE_PID}" 2>/dev/null; then
    local i
    kill -INT "${PSTATE_PID}" 2>/dev/null || true
    for ((i = 0; i < 20; i++)); do
      kill -0 "${PSTATE_PID}" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 "${PSTATE_PID}" 2>/dev/null; then
      kill -TERM "${PSTATE_PID}" 2>/dev/null || true
      for ((i = 0; i < 5; i++)); do
        kill -0 "${PSTATE_PID}" 2>/dev/null || break
        sleep 0.1
      done
    fi
    if kill -0 "${PSTATE_PID}" 2>/dev/null; then
      kill -KILL "${PSTATE_PID}" 2>/dev/null || true
    fi
    wait "${PSTATE_PID}" 2>/dev/null || true
  fi
  PSTATE_PID=""
}
on_term() {
  kill -TERM "${RT_PID}" 2>/dev/null || true
}
trap on_term TERM INT

rc=0
while true; do
  if wait "${RT_PID}"; then
    rc=0
    break
  else
    rc=$?
    kill -0 "${RT_PID}" 2>/dev/null || break
  fi
done
stop_pstated
exit "${rc}"
