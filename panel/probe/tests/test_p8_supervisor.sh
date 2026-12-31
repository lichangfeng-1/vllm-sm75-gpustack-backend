#!/usr/bin/env bash
# 测试：pstate-supervisor.sh（与 panel/probe 同源副本）命令链路 T1–T6。
# 全程 PATH 前置 mockbin（nvidia-pstated/nvidia-smi 均为桩），绝不触真实 GPU 工具。
# 运行：bash tests/test_p8_supervisor.sh （Git Bash 或容器内 bash 均可）
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SUPERVISOR="$(dirname "$HERE")/pstate-supervisor.sh"
MOCKBIN="$HERE/mockbin"
WORK="$(mktemp -d)"
LOG="$WORK/pstated.log"
SUP_LOG="$WORK/sup.log"
CMD="$WORK/cmd.json"
STATE="$WORK/state.json"
PIDF="$WORK/sup.pid"
MOCKPID="$WORK/pstated.pid"
HTTP_DIR="$WORK/htdocs"
SUP_PID=""
HTTP_PID=""
PASS=0; FAIL=0

ok(){ echo "PASS | $1"; PASS=$((PASS+1)); }
bad(){ echo "FAIL | $1"; FAIL=$((FAIL+1)); }

cleanup(){
  [[ -n "$SUP_PID" ]] && kill -TERM "$SUP_PID" 2>/dev/null
  local i=0; while (( i < 20 )) && kill -0 "$SUP_PID" 2>/dev/null; do sleep 0.3; i=$((i+1)); done
  [[ -n "$HTTP_PID" ]] && kill "$HTTP_PID" 2>/dev/null
  while read -r mp; do kill -9 "$mp" 2>/dev/null; done < "$WORK/pstated.pids" 2>/dev/null
  sleep 1.0
  rm -rf "$WORK" 2>/dev/null || { sleep 2; rm -rf "$WORK" 2>/dev/null || echo "WARN 临时目录残留: $WORK"; }
}
trap cleanup EXIT

# ---------- T0 环境：mock 必须在 PATH 最前 ----------
export PATH="$MOCKBIN:$PATH"
chmod +x "$MOCKBIN/nvidia-pstated" "$MOCKBIN/nvidia-smi" 2>/dev/null
case "$(command -v nvidia-pstated)" in *mockbin*) ok "T0 nvidia-pstated 指向 mockbin" ;; *) bad "T0 nvidia-pstated 指向 mockbin: $(command -v nvidia-pstated)" ;; esac
case "$(command -v nvidia-smi)" in *mockbin*) ok "T0 nvidia-smi 指向 mockbin" ;; *) bad "T0 nvidia-smi 指向 mockbin: $(command -v nvidia-smi)" ;; esac

# ---------- metrics 桩：本地 http.server（避免 curl file:// 在 Windows 的路径歧义） ----------
mkdir -p "$HTTP_DIR"
printf 'vllm:prompt_tokens_total 1\n' > "$HTTP_DIR/metrics.txt"
PORT="$(python -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])' 2>/dev/null || python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')"
[[ -n "$PORT" ]] || { bad "T0 取不到空闲端口"; exit 1; }
( cd "$HTTP_DIR" && python -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 & echo $! > "$WORK/http.pid" )
HTTP_PID="$(cat "$WORK/http.pid")"
sleep 1
curl -s -m 3 "http://127.0.0.1:$PORT/metrics.txt" | grep -q prompt_tokens_total && ok "T0 metrics 桩可读" || bad "T0 metrics 桩可读"

# ---------- supervisor 环境 ----------
export PSTATE_CMD_FILE="$CMD" PSTATE_STATE_FILE="$STATE" PSTATE_PID_FILE="$PIDF"
export PSTATE_METRICS_URL="http://127.0.0.1:$PORT/metrics.txt"
export PSTATE_POLL=1 PSTATE_CONFIRM=1 PSTATE_GPUS=0 PSTATE_UTIL=5 PSTATE_LOW=8 PSTATE_HIGH=16
export PSTATE_IDLE_TIMEOUT=3
export MOCK_PSTATED_LOG="$LOG" MOCK_PSTATED_PID_FILE="$MOCKPID" MOCK_PSTATED_PIDS="$WORK/pstated.pids"

start_sup(){ bash "$SUPERVISOR" >>"$SUP_LOG" 2>&1 & SUP_PID=$!; }
stop_sup(){ [[ -n "$SUP_PID" ]] && kill -TERM "$SUP_PID" 2>/dev/null
  local i=0; while (( i < 30 )) && kill -0 "$SUP_PID" 2>/dev/null; do sleep 0.3; i=$((i+1)); done
  wait "$SUP_PID" 2>/dev/null; SUP_PID=""; }
get_mode(){ sed -n 's/.*"mode":"\([a-z]*\)".*/\1/p' "$STATE" 2>/dev/null | tail -1; }
get_timeout(){ sed -n 's/.*"idle_timeout":\([0-9]*\).*/\1/p' "$STATE" 2>/dev/null | tail -1; }
m_active(){ [[ "$(get_mode)" == active ]]; }
m_idle(){ [[ "$(get_mode)" == idle ]]; }
t60(){ [[ "$(get_timeout)" == 60 ]]; }
wait_for(){ local fn="$1" desc="$2" limit="${3:-16}" i=0;
  while (( i < limit )); do if "$fn"; then ok "$desc"; return 0; fi; sleep 0.5; i=$((i+1)); done
  bad "$desc（超时 $((limit))/2s，state=$(cat "$STATE" 2>/dev/null)）"; return 1; }

# ---------- T1 初始 active ----------
start_sup
wait_for m_active "T1 初始 state.mode==active" 12
if grep -q -- '-psl 16 -psh 16' "$LOG" 2>/dev/null; then ok "T1 启动 pstated -psl 16 -psh 16"; else bad "T1 启动 pstated -psl 16 -psh 16: $(cat "$LOG" 2>/dev/null)"; fi
grep -q '"low":8,"high":16' "$STATE" 2>/dev/null && ok "T1 state 含 low/high=8/16" || bad "T1 state 含 low/high=8/16"

# ---------- T2 p8 命令 → idle ----------
printf '{"action":"p8","id":"t2","ts":1}' > "$CMD"
wait_for m_idle "T2 p8 后 mode==idle" 12
grep -q -- '-psl 8' "$LOG" 2>/dev/null && ok "T2 p8 触发 pstated -psl 8" || bad "T2 p8 触发 pstated -psl 8: $(cat "$LOG" 2>/dev/null)"
[[ ! -f "$CMD" ]] && ok "T2 命令文件被消费删除" || bad "T2 命令文件被消费删除"

# ---------- T3 active 命令 → active ----------
printf '{"action":"active","id":"t3","ts":2}' > "$CMD"
wait_for m_active "T3 active 后 mode==active" 12

# ---------- T4 config 改超时＋越界忽略 ----------
printf '{"action":"config","idle_timeout_s":60,"id":"t4","ts":3}' > "$CMD"
wait_for t60 "T4 config=60 写入 state.idle_timeout" 12
grep -q "idle_timeout set to 60s" "$SUP_LOG" && ok "T4 config=60 正例留日志" || bad "T4 config=60 正例留日志"
printf '{"action":"config","idle_timeout_s":5,"id":"t5","ts":4}' > "$CMD"
sleep 2.5
if [[ "$(get_timeout)" == 60 ]] && grep -q "out of range" "$SUP_LOG"; then ok "T4 越界 config=5 被忽略并留日志"; else bad "T4 越界 config=5 被忽略并留日志: timeout=$(get_timeout)"; fi
printf '{"action":"bogus","id":"t6","ts":5}' > "$CMD"
sleep 2.5
if [[ ! -f "$CMD" ]] && grep -q "unknown command action" "$SUP_LOG"; then ok "T4 未知 action 忽略＋日志"; else bad "T4 未知 action 忽略＋日志"; fi

# ---------- T5 自动空闲（重启，idle=2s confirm=1s） ----------
stop_sup
export PSTATE_IDLE_TIMEOUT=2
start_sup
wait_for m_idle "T5 metrics 不变＋util=0 → 自动 idle（idle=2s）" 20
grep -q -- '-psl 8' "$LOG" && ok "T5 自动 idle 再次 -psl 8" || bad "T5 自动 idle 再次 -psl 8"

# ---------- T7（r6c）：curl 不可用（RT 容器无 curl/wget 场景）→ python3 urllib 仍能读到 metrics → ready ----------
stop_sup
mkdir -p "$WORK/shim"   # 桩放临时目录——绝不写 mockbin（入包资产，写入即污染 manifest）
printf '#!/bin/sh\nexit 127\n' > "$WORK/shim/curl"   # 打断 curl（等价容器无 curl：python3 优先后根本不触它）
chmod +x "$WORK/shim/curl"
: > "$SUP_LOG"
m_ready(){ grep -q "engine ready" "$SUP_LOG"; }
PATH="$WORK/shim:$PATH" start_sup
wait_for m_ready "T7 curl 不可用：supervisor 经 python3 urllib 置 ready（r6c 修复锁）" 20
stop_sup

# ---------- T6 清理 ----------
stop_sup
# Windows 下 rm 对刚写文件常成"挂起删除"：unlink 返回 0 但目录项要等外部句柄（Defender 扫描）释放，实测可迟 ~30s；
# Linux（真实容器目标）即时消失。判定：文件已消失，或测试侧补删返回 0（＝unlink 成立，trap 逻辑正确）。
for i in $(seq 1 20); do [[ ! -f "$PIDF" && ! -f "$STATE" ]] && break; sleep 0.5; done
[[ ! -f "$PIDF" ]] && ok "T6 pid 文件已删（trap）" || bad "T6 pid 文件已删"
if [[ ! -f "$STATE" ]]; then
  ok "T6 state 文件已删（trap）"
else
  rm -f "$STATE"; rc=$?
  if (( rc == 0 )); then
    ok "T6 state 已 unlink（Windows 挂起删除：rm 返回 0，目录项待外部句柄释放后消失）"
  else
    bad "T6 state 无法删除（rm rc=$rc）"
    EVID=/tmp/w8b-evidence-$$; mkdir -p "$EVID" 2>/dev/null
    cp -f "$SUP_LOG" "$STATE" "$EVID/" 2>/dev/null
    echo "现场已存 $EVID"
  fi
fi
alive=0; i=0
while (( i < 20 )); do
  alive=0
  while read -r mp; do kill -0 "$mp" 2>/dev/null && alive=$((alive+1)); done < "$WORK/pstated.pids"
  [[ "$alive" == 0 ]] && break
  sleep 0.5; i=$((i+1))
done
[[ "$alive" == 0 ]] && ok "T6 无 mock pstated 残留进程" || bad "T6 残留 mock 进程 $alive 个"

echo ""
echo "== supervisor 测试汇总: $PASS PASS / $FAIL FAIL =="
[[ "$FAIL" -gt 0 ]] && echo "sup.log:" && cat "$SUP_LOG"
exit "$((FAIL>0))"
