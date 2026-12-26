#!/bin/bash
# pfix-verify-v1.sh｜窗口SM75-PFIX 零卡验证（r33df6-panel-v2）：D2 正/负控＋P8 链直跑＋通用面板探针
# 安全审查：临时容器 --restart=no 测完即删；无 --gpus；无 GPUStack API 写；mockbin 假件驱动 supervisor。
# 用法: pfix-verify-v1.sh <image> <console_port> <mock_port>
set -u
IMAGE=$1; CP=$2; MP=$3
CTX=/home/laryyli/sm75-panel-fix-20261225
NAME=pfix-v1-$$
docker rm -f "$NAME" >/dev/null 2>&1
echo "== 容器 $NAME image=$IMAGE console=$CP engine=$MP =="
docker run -d --name "$NAME" --restart=no \
  -v "$CTX/mock:/opt/mock:ro" -v "$CTX/mockbin:/opt/mockbin:ro" \
  -e PATH="/opt/mockbin:/usr/local/bin:/usr/local/sbin:/usr/bin:/usr/sbin:/bin" \
  -e SM75_PANEL_AUTOSTART=1 \
  -e SM75_CONSOLE_HOST=127.0.0.1 -e SM75_CONSOLE_PORT=$CP \
  -e SM75_CONSOLE_ROOT=/tmp/panel -e SM75_EXTENSIONS=panel,speedtest,sql \
  --entrypoint python3 "$IMAGE" /opt/vllm-sm75/panel-sidecar.py python3 /opt/mock/mock-engine.py \
  serve --host 127.0.0.1 --port $MP --served-model-name pfix-mock
sleep 16
echo "-- PID1:"; docker exec "$NAME" bash -c 'tr "\0" " " </proc/1/cmdline; echo'
echo "-- V1 文件断言:"
docker exec "$NAME" bash -c 'for f in /usr/local/nvidia/lib64/libnvidia-api.so.1 /opt/vllm-sm75/pstate-supervisor.sh /opt/vllm-sm75/nvidia-pstated.NOTICE; do test -s "$f" && echo "PASS exists $f" || echo "FAIL exists $f"; done; test -x /opt/vllm-sm75/pstate-supervisor.sh && echo "PASS exec supervisor" || echo "FAIL exec supervisor"; test -x /usr/local/bin/nvidia-pstated && echo "PASS exec pstated(mock)" || echo "NOTE pstated-exec-mockbin"; ls -la /usr/local/bin/nvidia-pstated'
echo "-- V2 node existsSync（standalone:271 等价）:"
docker exec "$NAME" node -e "console.log('P8A_NODIERR', require('fs').existsSync('/usr/local/nvidia/lib64/libnvidia-api.so.1'))"
echo "-- V3-V9 面板/D2 探针:"
docker exec -i "$NAME" python3 - <<PYEOF
import json, re, subprocess, time, urllib.request, urllib.error
KEY=open("/tmp/panel/key").read().strip()
def get(url, hdr=True):
    req=urllib.request.Request(url)
    if hdr: req.add_header("Authorization","Bearer "+KEY)
    try:
        r=urllib.request.urlopen(req,timeout=10); return r.status,r.read().decode("utf8","replace")
    except urllib.error.HTTPError as e: return e.code,e.read().decode("utf8","replace")[:150]
    except Exception as e: return "ERR",repr(e)[:150]
st,_=get("http://127.0.0.1:$CP/"); print("PAGE_ROOT",st)
st,html=get("http://127.0.0.1:$CP/bench-app/speedtest/")
m=re.search(r"let d_openai_apiUrl = [\"']([^\"']*)[\"']",html)
m2=re.search(r"let d_openai_modelName = [\"']([^\"']*)[\"']",html)
absurl=m.group(1) if m else "NOTFOUND"
print("PAGE_SPEEDTEST",st,"apiUrl="+absurl,"model="+(m2.group(1) if m2 else "NOTFOUND"))
print("D2_INJECT_ABS","PASS" if absurl=="http://127.0.0.1:$MP/v1/chat/completions" else "FAIL:"+absurl)
st,b=get("http://127.0.0.1:$CP/bench-app/sql/"); print("PAGE_SQL",st,"has_align="+str("data-sm75-sql-align" in b))
st,b=get("http://127.0.0.1:$CP/console-api/profiles"); print("API_PROFILES",st,"has_external="+str("gpustack-external" in b or "pfix-mock" in b))
# 同源代理（console→engine）
req=urllib.request.Request("http://127.0.0.1:$CP/bench-app/speedtest/model/v1/models")
req.add_header("Host","127.0.0.1:$CP"); req.add_header("Origin","http://127.0.0.1:$CP"); req.add_header("Authorization","Bearer "+KEY)
try:
    r=urllib.request.urlopen(req,timeout=10); print("SAMESOURCE_GET",r.status,r.read()[:120])
except Exception as e: print("SAMESOURCE_GET ERR",repr(e)[:150])
body=json.dumps({"model":"pfix-mock","messages":[{"role":"user","content":"hi"}],"max_tokens":4}).encode()
req=urllib.request.Request("http://127.0.0.1:$CP/bench-app/speedtest/model/v1/chat/completions",data=body,headers={"Content-Type":"application/json"})
req.add_header("Origin","http://127.0.0.1:$CP"); req.add_header("Authorization","Bearer "+KEY)
try:
    r=urllib.request.urlopen(req,timeout=10); print("SAMESOURCE_POST",r.status,r.read()[:140])
except Exception as e: print("SAMESOURCE_POST ERR",repr(e)[:150])
# WS 升级
import socket
s=socket.create_connection(("127.0.0.1",$CP),timeout=8)
s.sendall(("GET /bench-app/speedtest/ws/test HTTP/1.1\r\nHost: 127.0.0.1:$CP\r\nOrigin: http://127.0.0.1:$CP\r\nAuthorization: Bearer "+KEY+"\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
time.sleep(1.5); head=s.recv(200).decode("utf8","replace").split("\r\n")[0]; s.close()
print("WS_HANDSHAKE",head,"PASS" if "101" in head else "FAIL")
# pynvml
try:
    import pynvml; print("PYNVML import OK")
except Exception as e: print("PYNVML FAIL",repr(e)[:100])
# D2 专项：起 harness server(18001) 再正/负控
subprocess.Popen(["python3","/opt/sm75-workbench/console/original-test-server.py","speedtest","/tmp/panel/extensions/speedtest"],start_new_session=True)
time.sleep(6)
for u,tag in [("http://127.0.0.1:$MP/v1/chat/completions","ABS_POS"),("/bench-app/speedtest/model/v1/chat/completions","REL_NEG")]:
    body=json.dumps({"api_url":u,"timeout_ms":5000}).encode()
    req=urllib.request.Request("http://127.0.0.1:18001/api/models",data=body,headers={"Content-Type":"application/json"})
    try:
        r=urllib.request.urlopen(req,timeout=10)
        b=r.read().decode("utf8","replace")
        ok=r.status==200 and "pfix-mock" in b
        print("D2_PROBE",tag,"->",r.status,("PASS(model-list-has-pfix-mock)" if ok else "CHECK"),b[:110])
    except urllib.error.HTTPError as e:
        b=e.read().decode("utf8","replace")
        print("D2_PROBE",tag,"->",e.code,("PASS(expected-fail-negative)" if tag=="REL_NEG" and ("protocol" in b or "Failed to fetch" in b) else "FAIL"),b[:150])
    except Exception as e:
        print("D2_PROBE",tag,"->ERR",repr(e)[:140])
PYEOF
echo "-- V10 P8 链直跑（mockbin 驱动 supervisor）:"
docker exec -i "$NAME" bash -c '
rm -f /tmp/pstate-state.json /tmp/mock-pstated.log /tmp/pstate-command.json
PSTATE_GPUS=0,1 PSTATE_METRICS_URL=http://127.0.0.1:'"$MP"'/metrics PSTATE_IDLE_TIMEOUT=3 PSTATE_POLL=2 PSTATE_CONFIRM=0 PSTATE_LOW=8 PSTATE_HIGH=16 \
  setsid bash /opt/vllm-sm75/pstate-supervisor.sh >/tmp/sup.log 2>&1 &
SUP=$!; sleep 4
echo STATE_ACTIVE:; cat /tmp/pstate-state.json 2>/dev/null || echo NOFILE
echo CMD_PSTATED:; cat /tmp/mock-pstated.log 2>/dev/null | head -2
sleep 7
echo STATE_IDLE:; cat /tmp/pstate-state.json 2>/dev/null || echo NOFILE
echo "{\"action\":\"p8\",\"at\":0}" > /tmp/pstate-command.json; chmod 600 /tmp/pstate-command.json; sleep 3
echo CMD_FILE_GONE: test ! -f /tmp/pstate-command.json && echo PASS || echo "FAIL still-there"
echo PSTATED_CMD_TRAIL:; tail -2 /tmp/mock-pstated.log 2>/dev/null
kill $SUP 2>/dev/null; pkill -f pstate-supervisor 2>/dev/null; true'
echo "-- V11 日志无 libnvidia-api 缺失 Error:"
docker logs "$NAME" 2>&1 | grep -ic "P-State 需要挂载宿主 libnvidia-api" || echo "PASS_COUNT_0"
echo "-- 清理:"
docker rm -f "$NAME" >/dev/null && echo removed "$NAME"
