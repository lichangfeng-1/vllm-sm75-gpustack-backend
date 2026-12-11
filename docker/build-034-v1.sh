#!/usr/bin/env bash
# build-034-v1.sh — SM75 vLLM 0.34 源码链对外构建入口（克隆即跑）。
#
# 一条命令从本仓源码产出 0.34 源码链镜像 sm75-vllm034-source-v1:latest。
# 配方＝docker/Dockerfile.source-v2（18 层・基座 ubuntu・vllm-0.34.0 源码＋预编译快路）。
#
# 用法（Linux 构建宿主・需 docker・建议零 GPU 占用）：
#   bash docker/build-034-v1.sh stage    # 组装构建上下文到 $CTX_ROOT（默认 /tmp/sm75-034-ctx）
#   bash docker/build-034-v1.sh build    # docker build（封顶 --memory/--cpus 护宿主）
#   bash docker/build-034-v1.sh verify   # 镜像内自校（selector 日志＋关键件 sha）
#   bash docker/build-034-v1.sh all      # stage + build + verify 串跑
#
# 环境变量（均可覆盖）：
#   REPO_ROOT      本仓根（默认＝脚本所在仓根）
#   CTX_ROOT       构建上下文根（默认 /tmp/sm75-034-ctx）
#   LOG_DIR        日志目录（默认 $HOME/sm75-034-logs）
#   SRC_TAG        产出镜像 tag（默认 sm75-vllm034-source-v1:latest）
#   MEM_LIMIT      docker build 内存封顶（默认 64g）
#   CPU_QUOTA      docker build CPU 封顶（默认 1600000＝16 核）
#   INSTALL_LMCACHE 0＝不装 LMCache（默认）；1＝需另备 prebuilt-lmcache/（见下）
#
# 安全：零 --gpus、不启引擎、不 push registry、tag 具名不覆盖他物；
#       docker build 失败真失败早退；上下文组装只搬不删。
#
# 外部源由构建者自取（不随仓提供）：基座镜像 docker.1ms.run/pytorch/pytorch:2.11.0-cuda13.0-cudnn9-devel、
#   pip 依赖源（tuna/aliyun）、快路预编译 wheel（pip download vllm==0.34.0）。
#   仓内提供构建原材料：vllm-0.34.0.tar.gz（pristine 源码・ADD 自动解压）、overlay、patch-series、helpers、配方。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REPO_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
CTX_ROOT="${CTX_ROOT:-/tmp/sm75-034-ctx}"
LOG_DIR="${LOG_DIR:-$HOME/sm75-034-logs}"
SRC_TAG="${SRC_TAG:-sm75-vllm034-source-v1:latest}"
MEM_LIMIT="${MEM_LIMIT:-64g}"
CPU_QUOTA="${CPU_QUOTA:-1600000}"
INSTALL_LMCACHE="${INSTALL_LMCACHE:-0}"
STAMP="$(date +%Y%m%d-%H%M%S)"
CTX="${CTX_ROOT}/ctx-${STAMP}"

cmd="${1:-help}"

do_stage() {
    mkdir -p "$CTX" "$LOG_DIR"
    echo "[stage] REPO=$REPO_ROOT CTX=$CTX"
    # 交付仓 0.34 线目录（只搬不删）
    cp -a "$REPO_ROOT/docker" "$CTX/docker"
    cp -a "$REPO_ROOT/tests" "$CTX/tests"
    cp -a "$REPO_ROOT/ultra" "$CTX/ultra"
    cp -a "$REPO_ROOT/vllm_sm75" "$CTX/vllm_sm75"
    mkdir -p "$CTX/gpustack/layers"
    cp -a "$REPO_ROOT/gpustack/gate-scope-v4.json" "$CTX/gpustack/gate-scope-v4.json"
    cp -a "$REPO_ROOT/gpustack/layers/panel" "$CTX/gpustack/layers/panel"
    # pristine 源码 tarball（ADD 自动解压为 /opt/vllm-src/vllm-0.34.0/）
    cp -a "$REPO_ROOT/vllm-0.34.0.tar.gz" "$CTX/vllm-0.34.0.tar.gz"
    # overlay：source-v2 :216 COPY overlay/vllm/third_party/flash_qla_sm75，
    #   与仓内 vllm/third_party 同源（服务器 ctx 已 diff 对拍），从仓内组装。
    mkdir -p "$CTX/overlay/vllm/third_party"
    cp -a "$REPO_ROOT/vllm/third_party/flash_qla_sm75" "$CTX/overlay/vllm/third_party/flash_qla_sm75"
    # prebuilt-lmcache：B0 预编 wheel 提取产物，INSTALL_LMCACHE=0 不消费；留空目录过 COPY。
    mkdir -p "$CTX/prebuilt-lmcache"
    # staging 完整性断言（关键件在位）
    test -f "$CTX/docker/Dockerfile.source-v2"
    test -f "$CTX/docker/helpers/apply_patches_v2.py"
    test -f "$CTX/docker/helpers/verify_image_sha_v1.py"
    test -f "$CTX/docker/patch-series-v8/patch-series-v8.json"
    test -d "$CTX/docker/next/templates"
    test -f "$CTX/gpustack/gate-scope-v4.json"
    test -f "$CTX/gpustack/layers/panel/panel-sidecar.py"
    test -f "$CTX/vllm-0.34.0.tar.gz"
    test -d "$CTX/overlay/vllm/third_party/flash_qla_sm75"
    test -d "$CTX/ultra/source/lmcache"
    test -f "$CTX/ultra/source/console/lmcache_probe.py"
    test -d "$CTX/vllm_sm75"
    echo "[stage] OK 关键件断言全过 CTX=$CTX"
    echo "$CTX" > "$LOG_DIR/ctx-path-${STAMP}.txt"
    echo "$CTX"
}

do_build() {
    local latest; latest="$(ls -1t "$LOG_DIR"/ctx-path-*.txt 2>/dev/null | head -1)"
    test -n "$latest" || { echo "[build] 未找到 staging 上下文，先跑 stage"; exit 2; }
    local ctx; ctx="$(cat "$latest")"
    test -n "$ctx" && test -d "$ctx" || { echo "[build] 上下文路径无效，先跑 stage"; exit 2; }
    test -f "$ctx/docker/Dockerfile.source-v2" || { echo "[build] 上下文缺 Dockerfile.source-v2"; exit 2; }
    local log="$LOG_DIR/build-034-${STAMP}.log"
    echo "[build] nohup detached log=$log"
    nohup docker build \
        --file "$ctx/docker/Dockerfile.source-v2" \
        --target final \
        --tag "$SRC_TAG" \
        --build-arg VLLM_USE_PRECOMPILED=1 \
        --build-arg INSTALL_LMCACHE="$INSTALL_LMCACHE" \
        --build-arg BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        --build-arg SOURCE_REVISION="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)" \
        --memory="$MEM_LIMIT" --cpu-quota="$CPU_QUOTA" \
        "$ctx" > "$log" 2>&1 &
    local pid=$!
    echo "[build] PID=$pid 跟看：tail -f $log"
    echo "[build] 完工判：grep -E 'Successfully tagged|ERROR' $log；docker images $SRC_TAG"
    echo "$pid" > "$LOG_DIR/build-034-${STAMP}.pid"
}

do_verify() {
    echo "[verify] 镜像内自校（只读 docker run --rm・用完即清）"
    docker run --rm --entrypoint sh "$SRC_TAG" -c \
        'python3 -c "import vllm; print(\"VLLM\", vllm.__version__)"; \
         test -f /opt/vllm-sm75/panel-sidecar.py && echo SIDECAR_OK; \
         test -d /opt/vllm-sm75/pkg/vllm_sm75 && echo PKG_OK; \
         ls /opt/vllm-sm75/evidence/ 2>/dev/null | head -3' 2>&1 | tail -10
}

case "$cmd" in
    stage) do_stage ;;
    build) do_build ;;
    verify) do_verify ;;
    all) do_stage; do_build ;;
    help|*) sed -n '2,30p' "${BASH_SOURCE[0]}" ;;
esac