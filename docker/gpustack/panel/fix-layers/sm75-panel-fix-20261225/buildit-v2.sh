#!/usr/bin/env bash
# buildit-v1.sh｜窗口SM75-PFIX：组装构建上下文（宿主lib＋RT镜像pstated）＋后台构建 r33df6-panel-v2
set -euo pipefail
CTX=/home/laryyli/sm75-panel-fix-20261225
cd "$CTX"
# 上下文补件：宿主 libnvidia-api（620.70.10）＋ RT panel-v2 镜像内 nvidia-pstated
cp -f /usr/lib/x86_64-linux-gnu/libnvidia-api.so.1 libnvidia-api.so.1
CID=$(sudo -n docker create vllm-sm75-rt:v0.2.0.0-standard-gpustack-panel-v2 true)
sudo -n docker cp "$CID:/usr/local/bin/nvidia-pstated" nvidia-pstated
sudo -n docker rm -f "$CID" >/dev/null
sudo -n chmod 0755 nvidia-pstated libnvidia-api.so.1
LIB_SHA=$(sha256sum libnvidia-api.so.1 | cut -d' ' -f1)
SUP_SHA=$(sha256sum pstate-supervisor.sh | cut -d' ' -f1)
OT_SHA=$(sha256sum original-tests.mjs | cut -d' ' -f1)
echo "CTX_SHA lib=$LIB_SHA sup=$SUP_SHA ot=$OT_SHA"
sudo -n docker build -f Dockerfile.sm75-panel-fix-v1 \
  --build-arg LIB_SHA256="$LIB_SHA" --build-arg SUP_SHA256="$SUP_SHA" --build-arg OT_SHA256="$OT_SHA" \
  -t vllm-sm75-gpustack:v0.1.7-cn-r33df6-panel-v2 .
echo BUILD_RC=$?
sudo -n docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep r33df6
