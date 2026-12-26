#!/bin/bash
# 脚本-buildit-v3｜panel-v3 构建（100.10，后台跑＋日志）。安全审查：仅 docker build 本地上下文，无网络推送。
set -u
cd /home/laryyli/rt-panel-v3-20261225
for f in Dockerfile.rt-gpustack-panel-v3 rt-pstate-entrypoint-v3.sh rt-runtime-entrypoint-v3.py; do sed -i 's/\r$//' "$f"; done
DRIVER=$(cat /sys/module/nvidia/version)
sudo -n docker build -f Dockerfile.rt-gpustack-panel-v3 \
  --build-arg DRIVER_VERSION="$DRIVER" \
  -t vllm-sm75-rt:v0.2.0.0-standard-gpustack-panel-v3 . > build-v3.log 2>&1
echo "build_rc=$?" >> build-v3.log
tail -5 build-v3.log
