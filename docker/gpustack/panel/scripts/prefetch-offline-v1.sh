#!/usr/bin/env bash
# =============================================================================
# Q90-IMPL-S2 离线预取脚本 v1（联网一次性，2026-12-27）
#   - Q97 修订：panel wheelhouse 增 websockets==15.0.1（uvicorn 0.58.0 测速 WebSocket 后端）
#   - 在构建主机（可联网，Docker 29）上运行；只做 docker pull/save 与依赖下载，
#     不部署、不起长期容器、不触碰在役容器/卷/网络/旧 ai-search 栈。
#   - 输入布局（先由调用方放到 $Q90_WORK/src）：
#       $Q90_WORK/src/firecrawl   <- <repo>/开源参考\firecrawl-latest (HEAD f9f78be)
#       $Q90_WORK/src/searxng     <- <repo>/开源参考\searxng-latest   (HEAD 34c1913)
#       $Q90_WORK/src/panel       <- 源码树 docker/gpustack/panel
#   - 产出：$Q90_WORK/offline/{images,firecrawl,searxng,panel,licenses,base-dockerfiles,src-tars}
#           + BUILDINFO.json + SHA256SUMS.txt
#   - 可重复跑（覆盖重写）；任一步失败立即退出（set -euo pipefail），不静默替换版本。
#   - 不打印任何凭据；脚本不含凭据。
# 用法：bash prefetch-offline-v1.sh
# =============================================================================
set -euo pipefail

WORK="${Q90_WORK:-/opt/sm75/q90-offline-20261227}"
SRC="$WORK/src"
OFF="$WORK/offline"
PRE="$WORK/prefetch"
LOGS="$WORK/logs"

# ---- 上游基线常量（与上游 Dockerfile / 研究-窗口Q90 raw 上游源码版本记录一致）----
FC_SHA="f9f78beab42ab2d645514b072b978137822a5146"
FC_TAG="v2.11.987"
SX_SHA="34c191342322802232b0769e07c3bf5c48e22a93"
SX_DOCKER_TAG="2026.12.26-34c1913"
SX_VERSION_STRING="2026.12.26+34c1913"
NODE22_TAG="node:22.23.5-slim"
NODE22_DIGEST="sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee"
GO127_TAG="golang:1.27"
GO127_DIGEST="sha256:6c84d962396dfb090cedb41e7ec9e9f979888641bb159a317a2bcb11c4f99bd5"

log() { echo "[$(date -u +%FT%TZ)] $*"; }

# ---- 0. 前置检查 ----
for c in docker sha256sum tar awk find sort xargs; do
  command -v "$c" >/dev/null 2>&1 || { echo "缺少命令: $c" >&2; exit 1; }
done
[ -f "$SRC/firecrawl/apps/api/Dockerfile" ] || { echo "缺源码: $SRC/firecrawl/apps/api/Dockerfile" >&2; exit 1; }
[ -f "$SRC/firecrawl/apps/playwright-service-ts/Dockerfile" ] || { echo "缺源码: $SRC/firecrawl/apps/playwright-service-ts/Dockerfile" >&2; exit 1; }
[ -f "$SRC/firecrawl/apps/nuq-postgres/Dockerfile" ] || { echo "缺源码: $SRC/firecrawl/apps/nuq-postgres/Dockerfile" >&2; exit 1; }
[ -f "$SRC/searxng/container/Dockerfile" ] || { echo "缺源码: $SRC/searxng/container/Dockerfile" >&2; exit 1; }
[ -f "$SRC/searxng/requirements.txt" ] || { echo "缺源码: $SRC/searxng/requirements.txt" >&2; exit 1; }
[ -f "$SRC/panel/Dockerfile.sm75-panel" ] || { echo "缺源码: $SRC/panel/Dockerfile.sm75-panel" >&2; exit 1; }

mkdir -p "$OFF"/{images,firecrawl,searxng,panel,licenses,base-dockerfiles,src-tars} "$PRE/bases/empty" "$LOGS"
df -h "$WORK" > "$LOGS/prefetch-df-start.txt"
: > "$LOGS/prefetch-pull.log"
log "WORK=$WORK 开始预取"

# ---- 1. 拉取基础镜像 ----
# 实况（2026-12-27 实况）：dockerd 配置的 docker.io 镜像站（docker.1panel.live 等）
# 拉未缓存镜像仅 ~60–130 KB/s；直连 registry-1.docker.io 约 1.4 MB/s+。
# 故显式从 registry-1.docker.io 拉取（绕过 docker.io 镜像站），校验 digest 后打规范 tag。
HUB="registry-1.docker.io"

# 拉取重试（构建主机实况：CloudFront 偶发 connection reset；一次失败即重试，最多 4 次）
retry_cmd() { # $1=max-attempts ; 其余 = 命令
  local n="$1"; shift
  local i=0 rc=1
  while [ "$i" -lt "$n" ]; do
    i=$((i + 1))
    if "$@"; then return 0; fi
    rc=$?
    if [ "$i" -lt "$n" ]; then log "重试($i/$n): $*"; sleep 8; fi
  done
  return "$rc"
}

pull_by_digest() { # $1=hub-path(e.g. library/node) $2=digest $3=canonical-tag
  local rp="$1" digest="$2" tag="$3" id
  log "docker pull $HUB/$rp@$digest"
  retry_cmd 4 docker pull "$HUB/$rp@$digest" >> "$LOGS/prefetch-pull.log" 2>&1 \
    || { echo "docker pull 失败(已重试): $HUB/$rp@$digest" >&2; exit 1; }
  id="$(docker images --digests --format '{{.Repository}}|{{.Digest}}|{{.ID}}' \
        | awk -F'|' -v d="$digest" '$2==d {print $3; exit}')"
  [ -n "$id" ] || { echo "按 digest 未找到拉取结果: $rp@$digest" >&2; exit 1; }
  docker tag "$id" "$tag"
  docker image inspect "$tag" --format '{{join .RepoDigests ","}}' | grep -q "$digest" \
    || { echo "digest 断言失败: $tag 期望 $digest" >&2; exit 1; }
  log "OK $tag <= $HUB/$rp@$digest (id=$id)"
}

pull_by_tag() { # $1=hub-path(e.g. library/postgres:17, searxng/base:searxng) $2=canonical-tag
  log "docker pull $HUB/$1"
  retry_cmd 4 docker pull "$HUB/$1" >> "$LOGS/prefetch-pull.log" 2>&1 \
    || { echo "docker pull 失败(已重试): $HUB/$1" >&2; exit 1; }
  docker tag "$HUB/$1" "$2"
}

log "===== 1/9 拉取基础镜像 ====="
pull_by_digest "library/node" "$NODE22_DIGEST" "$NODE22_TAG"
pull_by_digest "library/golang" "$GO127_DIGEST" "$GO127_TAG"
pull_by_tag "library/postgres:17" "postgres:17"
pull_by_tag "searxng/base:searxng-builder" "docker.io/searxng/base:searxng-builder"
pull_by_tag "searxng/base:searxng" "docker.io/searxng/base:searxng"
pull_by_tag "library/node:24-bookworm-slim" "node:24-bookworm-slim"
# 基础设施镜像：构建主机已有则直接用本地镜像（不重拉，避免旧栈 tag 漂移）；缺则拉取
for t in redis:alpine rabbitmq:3-management; do
  if docker image inspect "$t" >/dev/null 2>&1; then
    log "使用本机已有 $t（不重拉）"
  else
    pull_by_tag "library/$t" "$t"
  fi
done

# 记录基础镜像 RepoDigests（审计用；docker save/load 后 RepoDigests 会丢失）
{
  echo "# base image RepoDigests at prefetch time ($(date -u +%FT%TZ))"
  for t in "$NODE22_TAG" "$GO127_TAG" postgres:17 docker.io/searxng/base:searxng-builder \
           docker.io/searxng/base:searxng node:24-bookworm-slim redis:alpine rabbitmq:3-management; do
    echo "$t -> $(docker image inspect "$t" --format '{{join .RepoDigests ","}}')"
  done
} > "$OFF/images/IMAGE-DIGESTS.txt"

# ---- 2. 保存基础镜像 tar ----
log "===== 2/9 docker save 基础镜像 ====="
save_img() { docker save -o "$OFF/images/$2" "$1"; log "saved $2 <- $1"; }
save_img "$NODE22_TAG" node-22.23.5-slim.tar
save_img "$GO127_TAG" golang-1.27.tar
save_img postgres:17 postgres-17.tar
save_img docker.io/searxng/base:searxng-builder searxng-base-builder.tar
save_img docker.io/searxng/base:searxng searxng-base.tar
save_img node:24-bookworm-slim node-24-bookworm-slim.tar
save_img redis:alpine redis-alpine.tar
save_img rabbitmq:3-management rabbitmq-3-management.tar

# ---- 3. 预烘焙基镜像（联网一次；离线构建时只 FROM 这些本地镜像）----
log "===== 3/9 预烘焙基镜像 ====="

cat > "$PRE/bases/Dockerfile.firecrawl-build-base" <<'EOF'
FROM node:22.23.5-slim
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV CI=true
ENV COREPACK_HOME=/usr/local/share/corepack
RUN corepack enable && corepack prepare pnpm@11.4.0 --activate && chmod -R a+rX /usr/local/share/corepack
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl build-essential pkg-config python3 ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ARG FDB_VERSION=7.3.63
ARG FDB_SHA256_AMD64=4241d43395d74f229b232e3dd2e71a693013db96d4924010cf403ee93119b423
RUN set -eu; \
    ARCH="$(dpkg --print-architecture)"; \
    case "$ARCH" in \
      amd64) FDB_ARCH=amd64; FDB_SHA256="$FDB_SHA256_AMD64" ;; \
      *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;; \
    esac; \
    curl --proto '=https' --tlsv1.2 -fsSL -o /tmp/fdb-clients.deb \
      "https://github.com/apple/foundationdb/releases/download/${FDB_VERSION}/foundationdb-clients_${FDB_VERSION}-1_${FDB_ARCH}.deb"; \
    echo "${FDB_SHA256}  /tmp/fdb-clients.deb" | sha256sum -c -; \
    dpkg -i /tmp/fdb-clients.deb; \
    rm -f /tmp/fdb-clients.deb
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH
ARG RUSTUP_VERSION=1.29.3
ARG RUSTUP_SHA256_AMD64=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55
RUN set -eu; \
    ARCH="$(dpkg --print-architecture)"; \
    case "$ARCH" in \
      amd64) RUSTUP_ARCH=x86_64-unknown-linux-gnu; RUSTUP_SHA256="$RUSTUP_SHA256_AMD64" ;; \
      *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;; \
    esac; \
    curl --proto '=https' --tlsv1.2 -fsSL -o /tmp/rustup-init \
      "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/${RUSTUP_ARCH}/rustup-init"; \
    echo "${RUSTUP_SHA256}  /tmp/rustup-init" | sha256sum -c -; \
    chmod +x /tmp/rustup-init; \
    /tmp/rustup-init -y --no-modify-path --profile minimal; \
    rm -f /tmp/rustup-init; \
    chmod -R a+w "$RUSTUP_HOME" "$CARGO_HOME"
# toolchain pinned by apps/api/native/rust-toolchain.toml (1.99.0, minimal + clippy + rustfmt)
RUN rustup toolchain install 1.99.0 --profile minimal --component clippy --component rustfmt \
    && rustup default 1.99.0
# warm cargo registry from apps/api/native/Cargo.lock
COPY native/ /prefetch-native/
RUN cd /prefetch-native && cargo fetch --locked && rm -rf /prefetch-native
EOF

cat > "$PRE/bases/Dockerfile.firecrawl-runtime-base" <<'EOF'
FROM node:22.23.5-slim
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV CI=true
ENV COREPACK_HOME=/usr/local/share/corepack
RUN corepack enable && corepack prepare pnpm@11.4.0 --activate && chmod -R a+rX /usr/local/share/corepack
RUN apt-get update && apt-get install -y --no-install-recommends \
    git procps curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ARG FDB_VERSION=7.3.63
ARG FDB_SHA256_AMD64=4241d43395d74f229b232e3dd2e71a693013db96d4924010cf403ee93119b423
RUN set -eu; \
    ARCH="$(dpkg --print-architecture)"; \
    case "$ARCH" in \
      amd64) FDB_ARCH=amd64; FDB_SHA256="$FDB_SHA256_AMD64" ;; \
      *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;; \
    esac; \
    curl --proto '=https' --tlsv1.2 -fsSL -o /tmp/fdb-clients.deb \
      "https://github.com/apple/foundationdb/releases/download/${FDB_VERSION}/foundationdb-clients_${FDB_VERSION}-1_${FDB_ARCH}.deb"; \
    echo "${FDB_SHA256}  /tmp/fdb-clients.deb" | sha256sum -c -; \
    dpkg -i /tmp/fdb-clients.deb; \
    rm -f /tmp/fdb-clients.deb
EOF

cat > "$PRE/bases/Dockerfile.playwright-base" <<'EOF'
FROM node:22.23.5-slim
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV CI=true
ENV COREPACK_HOME=/usr/local/share/corepack
RUN corepack enable && corepack prepare pnpm@11.4.0 --activate && chmod -R a+rX /usr/local/share/corepack
WORKDIR /usr/src/app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --store-dir /tmp/pw-store
ENV PLAYWRIGHT_BROWSERS_PATH=/usr/local/share/playwright
RUN pnpm exec playwright install chromium --with-deps
RUN rm -rf node_modules /tmp/pw-store && chmod -R a+rX /usr/local/share/playwright
EOF

build_base() { # $1=image-name $2=dockerfile $3=context
  local name="$1" df="$2" ctx="$3"
  log "预烘焙 $name:q90"
  DOCKER_BUILDKIT=1 docker build -t "$name:q90" -f "$df" "$ctx" > "$LOGS/prefetch-base-$name.log" 2>&1
  cp "$df" "$OFF/base-dockerfiles/"
  docker save -o "$OFF/images/$name.tar" "$name:q90"
  log "预烘焙完成 $name:q90 (id=$(docker image inspect "$name:q90" --format '{{.Id}}'))"
}

build_base sm75-firecrawl-build-base "$PRE/bases/Dockerfile.firecrawl-build-base" "$SRC/firecrawl/apps/api"
build_base sm75-firecrawl-runtime-base "$PRE/bases/Dockerfile.firecrawl-runtime-base" "$PRE/bases/empty"
build_base sm75-playwright-base "$PRE/bases/Dockerfile.playwright-base" "$SRC/firecrawl/apps/playwright-service-ts"

# ---- 4. Firecrawl 依赖预取：pnpm store x2 / go mod cache / nuq-postgres debs ----
log "===== 4/9 Firecrawl 依赖预取 ====="

fetch_pnpm_store() { # $1=src dir $2=out store dir $3=log
  local src="$1" out="$2" lg="$3"
  rm -rf "$out"; mkdir -p "$out"
  log "pnpm fetch $src -> $out"
  docker run --rm --network bridge \
    -v "$src:/src:ro" -v "$out:/store" \
    sm75-firecrawl-build-base:q90 bash -c '
      set -eux
      rm -rf /tmp/p && mkdir -p /tmp/p
      cp /src/package.json /src/pnpm-lock.yaml /src/pnpm-workspace.yaml /tmp/p/
      if [ -d /src/native ]; then cp -r /src/native /tmp/p/native; fi
      cd /tmp/p
      pnpm fetch --frozen-lockfile --store-dir /store
    ' > "$lg" 2>&1
  [ -n "$(find "$out" -type f -print -quit)" ] || { echo "pnpm store 为空: $out" >&2; exit 1; }
  log "pnpm store OK: $out ($(find "$out" -type f | wc -l) files)"
}

fetch_pnpm_store "$SRC/firecrawl/apps/api" "$OFF/firecrawl/pnpm-store-api" "$LOGS/prefetch-pnpm-api.log"
fetch_pnpm_store "$SRC/firecrawl/apps/playwright-service-ts" "$OFF/firecrawl/pnpm-store-playwright" "$LOGS/prefetch-pnpm-playwright.log"

log "go mod download -> $OFF/firecrawl/go-mod-cache"
rm -rf "$OFF/firecrawl/go-mod-cache"; mkdir -p "$OFF/firecrawl/go-mod-cache"
docker run --rm --network bridge \
  -v "$SRC/firecrawl/apps/api/sharedLibs/go-html-to-md:/src:ro" \
  -v "$OFF/firecrawl/go-mod-cache:/gomodcache" \
  golang:1.27 bash -c '
    set -eux
    rm -rf /work && cp -r /src /work && cd /work
    GOMODCACHE=/gomodcache go mod download
  ' > "$LOGS/prefetch-go-mod.log" 2>&1
[ -d "$OFF/firecrawl/go-mod-cache/cache/download" ] || { echo "go mod cache 为空" >&2; exit 1; }
log "go mod cache OK ($(find "$OFF/firecrawl/go-mod-cache" -type f | wc -l) files)"

log "nuq-postgres: 下载 postgresql-17-cron deb 闭包"
rm -rf "$OFF/firecrawl/debs-nuq-postgres"; mkdir -p "$OFF/firecrawl/debs-nuq-postgres"
docker run --rm --network bridge \
  -v "$OFF/firecrawl/debs-nuq-postgres:/debs" \
  postgres:17 bash -c '
    set -eux
    apt-get update
    apt-get -o Dir::Cache::archives=/debs -o APT::Sandbox::User=root \
      -y --download-only --no-install-recommends install postgresql-17-cron
  ' > "$LOGS/prefetch-nuq-debs.log" 2>&1
ls "$OFF/firecrawl/debs-nuq-postgres/"*.deb >/dev/null 2>&1 || { echo "nuq-postgres debs 为空" >&2; exit 1; }
log "nuq debs OK ($(ls "$OFF/firecrawl/debs-nuq-postgres/"*.deb | wc -l) 个)"

# ---- 5. SearXNG：uv cache + version_frozen.py ----
log "===== 5/9 SearXNG 预取 ====="
rm -rf "$OFF/searxng/uv-cache"; mkdir -p "$OFF/searxng/uv-cache"
# 注意：docker.io/searxng/base:* 为 Void Linux（busybox sh）且 ENTRYPOINT=["/usr/bin/sh"]，
# 必须 --entrypoint sh 覆盖，否则 docker run 的 args 会被当作脚本文件名。
docker run --rm --network bridge \
  -v "$SRC/searxng:/src:ro" -v "$OFF/searxng/uv-cache:/uv-cache" \
  --entrypoint sh \
  docker.io/searxng/base:searxng-builder -c '
    set -eux
    rm -rf /work && mkdir -p /work && cd /work
    cp /src/requirements.txt /src/requirements-server.txt ./
    export UV_NO_MANAGED_PYTHON=true
    export UV_CACHE_DIR=/uv-cache
    uv venv
    uv pip install --requirements ./requirements.txt --requirements ./requirements-server.txt
  ' > "$LOGS/prefetch-searxng-uv.log" 2>&1
[ -n "$(find "$OFF/searxng/uv-cache" -type f -print -quit)" ] || { echo "uv cache 为空" >&2; exit 1; }
log "uv cache OK ($(find "$OFF/searxng/uv-cache" -type f | wc -l) files)"

cat > "$OFF/searxng/version_frozen.py" <<EOF
# SPDX-License-Identifier: AGPL-3.0-or-later
# pylint: disable=missing-module-docstring
# this file is generated automatically by searx/version.py

VERSION_STRING = "$SX_VERSION_STRING"
VERSION_TAG = "$SX_VERSION_STRING"
DOCKER_TAG = "$SX_DOCKER_TAG"
GIT_URL = "https://github.com/searxng/searxng"
GIT_BRANCH = "master"
EOF
log "version_frozen.py 写入完成"

# ---- 6. 面板：apt debs + pip wheelhouse ----
log "===== 6/9 面板 debs + wheels ====="
rm -rf "$OFF/panel/debs"; mkdir -p "$OFF/panel/debs"
docker run --rm --network bridge \
  -v "$OFF/panel/debs:/debs" \
  node:24-bookworm-slim bash -c '
    set -eux
    apt-get update
    apt-get -o Dir::Cache::archives=/debs -o APT::Sandbox::User=root \
      -y --download-only --no-install-recommends install python3 python3-pip ca-certificates curl
  ' > "$LOGS/prefetch-panel-debs.log" 2>&1
ls "$OFF/panel/debs/"*.deb >/dev/null 2>&1 || { echo "panel debs 为空" >&2; exit 1; }
log "panel debs OK ($(ls "$OFF/panel/debs/"*.deb | wc -l) 个)"

rm -rf "$OFF/panel/wheels"; mkdir -p "$OFF/panel/wheels"
docker run --rm --network bridge \
  -v "$OFF/panel/debs:/debs:ro" -v "$OFF/panel/wheels:/wheels" \
  node:24-bookworm-slim bash -c '
    set -e
    ok=0
    for i in 1 2 3 4; do
      if dpkg -i /debs/*.deb >/tmp/dpkg.log 2>&1; then ok=1; break; fi
      dpkg --configure -a >/dev/null 2>&1 || true
    done
    [ "$ok" = 1 ] || { echo "dpkg 安装失败"; cat /tmp/dpkg.log; exit 1; }
    pip3 download --only-binary=:all: --dest /wheels \
      fastapi uvicorn httpx pydantic "slowapi==0.1.9" "limits>=4.2,<5" "deprecated<2" "websockets==15.0.1"
  ' > "$LOGS/prefetch-panel-wheels.log" 2>&1
ls "$OFF/panel/wheels/"*.whl >/dev/null 2>&1 || { echo "panel wheels 为空" >&2; exit 1; }
log "panel wheels OK ($(ls "$OFF/panel/wheels/"*.whl | wc -l) 个)"

# ---- 7. 许可证 + 源码 tar + BUILDINFO ----
log "===== 7/9 licenses + src-tars + BUILDINFO ====="
cp "$SRC/firecrawl/LICENSE" "$OFF/licenses/LICENSE-firecrawl"
cp "$SRC/searxng/LICENSE" "$OFF/licenses/LICENSE-searxng"

tar -C "$SRC" -czf "$OFF/src-tars/firecrawl-src.tar.gz" firecrawl
tar -C "$SRC" -czf "$OFF/src-tars/searxng-src.tar.gz" searxng
tar -C "$SRC" -czf "$OFF/src-tars/panel-src.tar.gz" panel

cat > "$OFF/BUILDINFO.json" <<EOF
{
  "task": "Q90-IMPL-S2",
  "created_utc": "$(date -u +%FT%TZ)",
  "host": "$(hostname)",
  "docker_server_version": "$(docker version --format '{{.Server.Version}}')",
  "firecrawl": {"sha": "$FC_SHA", "tag": "$FC_TAG", "repo": "https://github.com/firecrawl/firecrawl"},
  "searxng": {"sha": "$SX_SHA", "version_string": "$SX_VERSION_STRING", "docker_tag": "$SX_DOCKER_TAG", "repo": "https://github.com/searxng/searxng"},
  "image_tags": {
    "firecrawl_api": "sm75-firecrawl:v2.11.987-f9f78be",
    "firecrawl_playwright": "sm75-firecrawl-playwright:2.0-20261225",
    "firecrawl_nuq_postgres": "sm75-firecrawl-nuq-postgres:17",
    "searxng": "sm75-searxng:2026.12.26-34c1913",
    "panel_offline": "sm75-panel:v16-q90-offline"
  }
}
EOF

# ---- 8. SHA256SUMS.txt（覆盖离线包全部文件与源码 tar）----
log "===== 8/9 SHA256SUMS ====="
( cd "$OFF" && find . -type f ! -name 'SHA256SUMS.txt' -printf '%P\0' | sort -z | xargs -0 sha256sum > SHA256SUMS.txt )
( cd "$OFF" && sha256sum -c SHA256SUMS.txt > "$LOGS/prefetch-sha256-check.txt" 2>&1 )
log "SHA256SUMS 行数=$(wc -l < "$OFF/SHA256SUMS.txt")"

# ---- 9. 摘要 ----
log "===== 9/9 完成 ====="
du -sh "$OFF"/* > "$LOGS/prefetch-offline-du.txt"
cat "$LOGS/prefetch-offline-du.txt"
log "PREFETCH_DONE $(date -u +%FT%TZ)"
