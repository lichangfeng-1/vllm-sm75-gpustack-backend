#!/bin/bash
# verify-v4.sh｜窗口RT-P3 零卡验证（100.10）：panel-v3 P8 链补回＋适配器取消禁用＋D1/D2 不回归
# 用法: verify-v4.sh <image> <console_port> <mock_port> <taglabel>
# 安全审查：docker run --rm 风格临时容器（--restart=no，测完 docker rm -f），无 --gpus、无 GPUStack API、
#   mockbin 为自写 shim（假 nvidia-smi/nvidia-pstated，只 sleep/echo），无外网。
set -u
IMAGE=$1; CP=$2; MP=$3; LB=$4
NAME=rtp3-${LB}-$$
DIR=/home/laryyli/rt-panel-v3-20261225/mockbin
docker rm -f "$NAME" >/dev/null 2>&1
echo "== [$LB] 容器 $NAME image=$IMAGE console=$CP engine=$MP =="
docker run -d --name "$NAME" --restart=no \
  -v "$DIR:/opt/mockbin:ro" \
  -e PATH="/opt/mockbin:/usr/local/bin:/usr/local/sbin:/usr/bin:/usr/sbin:/bin" \
  -e SM75_PANEL_AUTOSTART=1 \
  -e SM75_CONSOLE_HOST=127.0.0.1 -e SM75_CONSOLE_PORT=$CP \
  -e SM75_CONSOLE_ROOT=/tmp/panel -e SM75_EXTENSIONS=panel,speedtest,sql \
  -e POWER_MODE=pstate -e PSTATE_GPUS=0,1 -e PSTATE_IDLE_TIMEOUT=5 -e PSTATE_POLL=2 \
  --entrypoint python3 "$IMAGE" /opt/vllm-sm75/panel-sidecar.py /opt/sm75-rt-gpustack/rt-runtime-entrypoint.py \
  /models/mock --mock-engine --host 127.0.0.1 --port $MP --served-model-name rtp3-$LB
sleep 16
echo "A1 PID1 argv（应=bash rt-pstate-entrypoint.sh，即 v3 未走 fast-path）:"
docker exec "$NAME" bash -c 'tr "\0" " " </proc/1/cmdline; echo'
echo "A2 PID1 env 无强制 SM75_PSTATE_DISABLE:"
docker exec "$NAME" bash -c 'tr "\0" "\n" < /proc/1/environ | grep -c "^SM75_PSTATE_DISABLE" || true'
echo "A3 libnvidia-api 烘入＋sha＋NOTICE＋ldd 可读:"
docker exec "$NAME" bash -c 'L=/usr/local/nvidia/lib64/libnvidia-api.so.1; test -s "$L" && echo EXIST size=$(stat -c %s "$L"); sha256sum "$L"; head -3 /opt/vllm-sm75/nvidia-pstated.NOTICE; readelf -h "$L" >/dev/null 2>&1 && echo ELF-READABLE || echo ELF-CHECK-UNAVAILABLE'
echo "A4 supervisor 可执行＋进程在跑＋mock pstated 子进程:"
docker exec "$NAME" bash -c 'test -x /opt/vllm-sm75/pstate-supervisor.sh && echo SUPERVISOR-EXEC; pgrep -af "pstate-supervisor.sh" | head -2; pgrep -af "nvidia-pstated" | head -3'
echo "A5 /tmp/pstate-state.json 存在且 JSON 有效:"
docker exec "$NAME" bash -c 'cat /tmp/pstate-state.json 2>&1; python3 -c "import json;d=json.load(open(\"/tmp/pstate-state.json\"));print(\"JSON-OK mode=\",d.get(\"mode\"),\"runtime=\",d.get(\"engine_runtime\"))" 2>&1'
echo "A6 启动日志（supervisor 接线＋无 NvAPI 错＋无挂载报错）:"
docker logs "$NAME" 2>&1 | grep -inE "\[pstate\]|nvapi|P-State|libnvidia" | head -8
docker logs "$NAME" 2>&1 | grep -icE "需要挂载宿主 libnvidia-api" || echo NO-MOUNT-ERROR
echo "A7 面板页（/ speedtest sql）＋注入绝对 URL:"
docker exec -i "$NAME" python3 - <<PYEOF
import re, urllib.request, urllib.error
KEY=open("/tmp/panel/key").read().strip()
def get(url):
    req=urllib.request.Request(url); req.add_header("Authorization","Bearer "+KEY)
    try:
        r=urllib.request.urlopen(req,timeout=10); return r.status,r.read().decode("utf8","replace")
    except urllib.error.HTTPError as e: return e.code,e.read().decode("utf8","replace")[:120]
for path in ["/","/bench-app/speedtest/","/bench-app/sql/"]:
    st,body=get("http://127.0.0.1:$CP"+path)
    extra=""
    if path=="/bench-app/speedtest/":
        m=re.search(r"let d_openai_apiUrl = [\"']([^\"']*)[\"']",body)
        extra=" apiUrl="+(m.group(1) if m else "NOTFOUND")
    print("PAGE",path,st,"len",len(body),extra)
PYEOF
echo "A8 WS 升级（Origin＋Bearer）:"
docker exec "$NAME" bash -c 'K=$(cat /tmp/panel/key); exec 3<>/dev/tcp/127.0.0.1/'"$CP"'; printf "GET /bench-app/speedtest/ws/test HTTP/1.1\r\nHost: 127.0.0.1:'"$CP"'\r\nOrigin: http://127.0.0.1:'"$CP"'\r\nAuthorization: Bearer $K\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n" >&3; head -n 1 <&3'
echo "A9 import pynvml:"
docker exec "$NAME" python3 -c 'import pynvml; print("pynvml import OK")'
echo "A10 GET /console-api/power（应 state 非空＋nvapi=true）:"
docker exec "$NAME" bash -c 'K=$(cat /tmp/panel/key); curl -s -m 5 -H "Authorization: Bearer $K" http://127.0.0.1:'"$CP"'/console-api/power'
echo; echo "A11 POST /console-api/power/p8（按钮链路）:"
docker exec "$NAME" bash -c 'K=$(cat /tmp/panel/key); curl -s -m 5 -X POST -H "Authorization: Bearer $K" http://127.0.0.1:'"$CP"'/console-api/power/p8; echo'
echo "A12 等 12s 后状态应转 idle＋pstated 调用轨迹:"
sleep 12
docker exec "$NAME" bash -c 'cat /tmp/pstate-state.json; echo; cat /tmp/mock-pstated.log 2>/dev/null | head -5'
docker exec "$NAME" bash -c 'K=$(cat /tmp/panel/key); curl -s -m 5 -H "Authorization: Bearer $K" http://127.0.0.1:'"$CP"'/console-api/power'
echo; echo "A13 清理:"
docker rm -f "$NAME" >/dev/null && echo removed "$NAME"
echo "== [neg] 负控容器 SM75_PSTATE_DISABLE=1（应回 fast-path：PID1=sm75-rt，无 supervisor，state 文件无）=="
N2=rtp3-neg-$$
docker rm -f "$N2" >/dev/null 2>&1
docker run -d --name "$N2" --restart=no \
  -v "$DIR:/opt/mockbin:ro" \
  -e PATH="/opt/mockbin:/usr/local/bin:/usr/local/sbin:/usr/bin:/usr/sbin:/bin" \
  -e SM75_PANEL_AUTOSTART=1 \
  -e SM75_CONSOLE_HOST=127.0.0.1 -e "SM75_CONSOLE_PORT=$((CP+1))" \
  -e SM75_CONSOLE_ROOT=/tmp/panel -e SM75_EXTENSIONS=panel \
  -e POWER_MODE=pstate -e SM75_PSTATE_DISABLE=1 -e PSTATE_GPUS=0,1 \
  --entrypoint python3 "$IMAGE" /opt/vllm-sm75/panel-sidecar.py /opt/sm75-rt-gpustack/rt-runtime-entrypoint.py \
  /models/mock --mock-engine --host 127.0.0.1 --port $((MP+1)) --served-model-name rtp3-neg
sleep 12
docker exec "$N2" bash -c 'tr "\0" " " </proc/1/cmdline; echo; echo sup=$(pgrep -cf pstate-supervisor.sh || true); echo state=$(ls /tmp/pstate-state.json 2>/dev/null | wc -l)'
docker logs "$N2" 2>&1 | grep -icE "\[pstate\]" || echo NEG-NO-PSTATE-LINES
docker rm -f "$N2" >/dev/null && echo removed "$N2"
