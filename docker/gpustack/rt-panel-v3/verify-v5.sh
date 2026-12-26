#!/bin/bash
# verify-v5.sh｜RT-P3 按钮口补测（python urllib 替代容器内缺失的 curl）：/console-api/power GET + /power/p8 POST + command 消费
# 安全审查：临时容器 --restart=no 测完即删；无 --gpus；无 API 写。
set -u
IMAGE=$1; CP=$2; MP=$3
NAME=rtp3-btn-$$
docker rm -f "$NAME" >/dev/null 2>&1
docker run -d --name "$NAME" --restart=no \
  -v /home/laryyli/rt-panel-v3-20261225/mockbin:/opt/mockbin:ro \
  -e PATH="/opt/mockbin:/usr/local/bin:/usr/local/sbin:/usr/bin:/usr/sbin:/bin" \
  -e SM75_PANEL_AUTOSTART=1 \
  -e SM75_CONSOLE_HOST=127.0.0.1 -e SM75_CONSOLE_PORT=$CP \
  -e SM75_CONSOLE_ROOT=/tmp/panel -e SM75_EXTENSIONS=panel \
  -e POWER_MODE=pstate -e PSTATE_GPUS=0,1 -e PSTATE_IDLE_TIMEOUT=600 -e PSTATE_POLL=2 \
  --entrypoint python3 "$IMAGE" /opt/vllm-sm75/panel-sidecar.py /opt/sm75-rt-gpustack/rt-runtime-entrypoint.py \
  /models/mock --mock-engine --host 127.0.0.1 --port $MP --served-model-name rtp3-btn >/dev/null
sleep 16
docker exec -i "$NAME" python3 - <<PYEOF
import json, time, urllib.request, urllib.error
KEY=open("/tmp/panel/key").read().strip()
def call(path, data=None):
    req=urllib.request.Request("http://127.0.0.1:$CP"+path)
    req.add_header("Authorization","Bearer "+KEY)
    if data is not None:
        req.data=b"{}"; req.add_header("Content-Type","application/json"); req.method="POST"
    try:
        r=urllib.request.urlopen(req,timeout=8); return r.status, r.read().decode("utf8","replace")[:300]
    except urllib.error.HTTPError as e: return e.code, e.read().decode("utf8","replace")[:200]
    except Exception as e: return "ERR", repr(e)[:160]
st,body=call("/console-api/power"); print("GET_POWER", st, body)
st0=open("/tmp/pstate-state.json").read() if __import__("os").path.exists("/tmp/pstate-state.json") else "NOFILE"
print("STATE_BEFORE", st0)
st,body=call("/console-api/power/p8", data={}); print("POST_P8", st, body)
for i in range(8):
    time.sleep(2)
    try:
        s=open("/tmp/pstate-state.json").read()
        m=json.loads(s).get("mode")
        if m=="idle": break
    except Exception: pass
print("STATE_AFTER", s)
print("CMD_FILE_GONE", not __import__("os").path.exists("/tmp/pstate-command.json"))
print("PSTATED_LOG")
print(open("/tmp/mock-pstated.log").read()[-300:])
PYEOF
docker rm -f "$NAME" >/dev/null && echo removed "$NAME"
