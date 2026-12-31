#!/usr/bin/env bash
# =============================================================================
# Q90 离线构建脚本 v1（S2 2026-12-27；S5 修订：面板步骤对齐 v17；S5B 修订：面板对齐 v18＋searxng 三引擎补丁；Q97 修订：面板 v20）
#   - 在构建主机上运行（0 卡）；只构建新 tag，不部署、不起长期容器/端口/挂卷。
#   - 输入：$OFFLINE_WORK/offline（由 prefetch-offline-v1.sh 生成，含 SHA256SUMS.txt）
#           $OFFLINE_WORK/src/（旧版（v53 前）构建上下文布局）：
#             panel/       当前 v20 源码树（含 5 个 offline Dockerfile＋searxng/patches 三补丁）
#             vendor/lo26/ Q91 D1 LibreOffice 26.8.4.1 离线物料（含 SHA256SUMS）
#             harness/     构建机从 sm75-panel:v16 镜像 docker create+cp+rm 暂存的 /opt/harness
#             firecrawl/、searxng/  仅 all 模式构建其余 4 镜像时需要（与 panel/ 同层；
#                           searxng 构建前复制为 $SRC/searxng-patched 并应用 panel/searxng/patches 三补丁）
#   - 输出：all 模式 5 镜像／panel 模式仅面板镜像（新 tag）
#           ＋ $OFFLINE_WORK/logs/build-offline-*.log / results / assert / shas
#   - 逐镜像记录成功/失败；任一失败则脚本最终退出码 1，不伪造结果。
# 用法：bash build-offline-v1.sh [all|panel]   # 默认 all；panel 仅构建 sm75-panel:v20-offline
# =============================================================================
set -uo pipefail

WORK="${OFFLINE_WORK:-/opt/sm75/offline-20261227}"
SRC="$WORK/src"
OFF="$WORK/offline"
LOGS="$WORK/logs"
export DOCKER_BUILDKIT=1
MODE="${1:-all}"

FC_SHA="f9f78beab42ab2d645514b072b978137822a5146"
SX_SHA="34c191342322802232b0769e07c3bf5c48e22a93"
SX_DOCKER_TAG="2026.12.26-34c1913"
SX_VERSION_STRING="2026.12.26+34c1913"
SX_PATCH_DIR="$SRC/panel/searxng/patches"
SX_PATCHED="$SRC/searxng-patched"
SX_BAIDU_SHA="eef98d561b53aec8e8239b2c48ac231cddb5cf8146baf769b5f941e3634fe7b7"
SX_SOGOU_SHA="9ba6918a939efd77d8b47e7728a71af0676c58bafdb3daeb1d058b893a27b3ac"
SX_QUARK_SHA="cbb7ab564ffc0b8f727453c710b42d6f6cd7c6943f37bf4edb85de9be6f3f2e8"
SX_BAIDU_ORIG="0c4ed6933d7b88a060c14aff5fc8d9436706c43fe1a8e25c00d3e479ae836729"
SX_SOGOU_ORIG="480bfe2e9c2a17b0c8b04496c92dc480d3921664b94d1def23db3c59546c52d6"
SX_QUARK_ORIG="7bd999240af93e21f45d176d8419b48d9d0723cbd4ae71fdfaf1c6f11ca365e9"
PANEL_EXPECT_VERSION="panel-20261227-v3"

IMG_FC="sm75-firecrawl:v2.11.987-f9f78be"
IMG_PW="sm75-firecrawl-playwright:2.0-20261225"
IMG_NQ="sm75-firecrawl-nuq-postgres:17"
IMG_SX="sm75-searxng:2026.12.26-34c1913-cnfix1"
IMG_PN="sm75-panel:v20-offline"

RESULTS="$LOGS/build-offline-results.txt"
SHAS="$LOGS/build-offline-shas.txt"
FAILED=()
LAST_RC=0

log() { echo "[$(date -u +%FT%TZ)] $*"; }
record_fail() { FAILED+=("$1"); }

: > "$RESULTS"
: > "$SHAS"

# ---- 0. 前置检查 ----
case "$MODE" in
  all|panel) ;;
  *) echo "用法: bash build-offline-v1.sh [all|panel]" >&2; exit 2 ;;
esac
for f in \
  "$SRC/panel/firecrawl/Dockerfile.api.offline" \
  "$SRC/panel/firecrawl/Dockerfile.playwright.offline" \
  "$SRC/panel/firecrawl/Dockerfile.nuq-postgres.offline" \
  "$SRC/panel/searxng/Dockerfile.offline" \
  "$SRC/panel/Dockerfile.sm75-panel.offline" \
  "$SRC/vendor/lo26/SHA256SUMS" \
  "$SRC/harness/node_modules/@deepseek-ai/dsh/package.json" \
  "$OFF/SHA256SUMS.txt"; do
  [ -f "$f" ] || { echo "缺少输入: $f" >&2; exit 1; }
done
if [ "$MODE" = "all" ]; then
  for d in "$SRC/firecrawl/apps/api" "$SRC/firecrawl/apps/playwright-service-ts" "$SRC/firecrawl/apps/nuq-postgres" "$SRC/searxng"; do
    [ -d "$d" ] || { echo "缺少源码目录（仅 all 模式需要）: $d" >&2; exit 1; }
  done
  for p in "$SX_PATCH_DIR/SHA256SUMS" "$SX_PATCH_DIR"/0001-*.patch "$SX_PATCH_DIR"/0002-*.patch "$SX_PATCH_DIR"/0003-*.patch; do
    [ -f "$p" ] || { echo "缺少 searxng 补丁（仅 all 模式需要）: $p" >&2; exit 1; }
  done
fi
mkdir -p "$LOGS"

# ---- 1. 离线包 SHA256 校验 ----
log "===== 1/4 校验 offline/SHA256SUMS.txt ====="
if ! ( cd "$OFF" && sha256sum -c SHA256SUMS.txt > "$LOGS/build-offline-sha-check.txt" 2>&1 ); then
  tail -20 "$LOGS/build-offline-sha-check.txt" >&2
  echo "SHA256SUMS 校验失败" >&2
  exit 1
fi
log "SHA256SUMS OK ($(wc -l < "$OFF/SHA256SUMS.txt") files)"

# ---- 2. docker load 离线镜像 tar（all 全量；panel 仅确保 node:24-bookworm-slim 在盘）----
log "===== 2/4 docker load 离线镜像 (MODE=$MODE) ====="
: > "$LOGS/build-offline-load.log"
if [ "$MODE" = "panel" ]; then
  if ! docker image inspect node:24-bookworm-slim >/dev/null 2>&1; then
    [ -f "$OFF/images/node-24-bookworm-slim.tar" ] || { echo "缺离线镜像 tar: $OFF/images/node-24-bookworm-slim.tar" >&2; exit 1; }
    docker load -i "$OFF/images/node-24-bookworm-slim.tar" >> "$LOGS/build-offline-load.log" 2>&1 || { echo "docker load 失败: node-24-bookworm-slim.tar" >&2; exit 1; }
  fi
  docker image inspect node:24-bookworm-slim --format 'base=node:24-bookworm-slim id={{.Id}}' | tee -a "$LOGS/build-offline-load.log"
else
  for t in \
    node-22.23.5-slim.tar golang-1.27.tar postgres-17.tar \
    searxng-base-builder.tar searxng-base.tar node-24-bookworm-slim.tar \
    redis-alpine.tar rabbitmq-3-management.tar \
    sm75-firecrawl-build-base.tar sm75-firecrawl-runtime-base.tar sm75-playwright-base.tar; do
    [ -f "$OFF/images/$t" ] || { echo "缺离线镜像 tar: $OFF/images/$t" >&2; exit 1; }
    docker load -i "$OFF/images/$t" >> "$LOGS/build-offline-load.log" 2>&1 || { echo "docker load 失败: $t" >&2; exit 1; }
  done
fi
log "docker load 完成"

# ---- 3. 逐镜像离线构建（--network=none）----
log "===== 3/4 离线构建（MODE=$MODE）====="

do_build() { # $1=key $2=image $3=log ; 其余参数 = docker build 参数
  local key="$1" img="$2" lg="$3"; shift 3
  local -a cmd=(docker build --network=none "$@")
  log "BUILD[$key] -> $img"
  local rc=0
  "${cmd[@]}" > "$lg" 2>&1 || rc=$?
  {
    echo "key=$key image=$img exit=$rc log=$lg"
    echo "cmd=${cmd[*]}"
    if [ "$rc" -eq 0 ]; then
      docker image inspect "$img" --format 'image_id={{.Id}} size={{.Size}} created={{.Created}}'
    else
      echo "--- log tail ---"
      tail -30 "$lg"
    fi
  } >> "$RESULTS"
  LAST_RC=$rc
}

# --- 其余 4 镜像（仅 all 模式；panel 模式跳过）---
if [ "$MODE" = "all" ]; then

# --- 5.1 firecrawl-api ---
do_build firecrawl-api "$IMG_FC" "$LOGS/build-offline-firecrawl-api.log" \
  --build-context "offline=$OFF/firecrawl" \
  --build-arg "GIT_SHA=$FC_SHA" \
  -f "$SRC/panel/firecrawl/Dockerfile.api.offline" \
  -t "$IMG_FC" \
  "$SRC/firecrawl/apps/api"
if [ "$LAST_RC" -ne 0 ]; then
  record_fail firecrawl-api
else
  A="$LOGS/assert-firecrawl-api.txt"
  {
    echo "== BUILD_SHA =="
    docker run --rm --network=none --entrypoint cat "$IMG_FC" /app/BUILD_SHA
    echo "== ENV =="
    docker image inspect "$IMG_FC" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E '^FIRECRAWL_BUILD_SHA='
    echo "== FILES =="
    docker run --rm --network=none --entrypoint sh "$IMG_FC" -c '
      cd /app || exit 1
      for f in dist/src/harness.js dist/src/controllers/v2/crawl-status.js sharedLibs/go-html-to-md/libhtml-to-markdown.so BUILD_SHA; do
        if [ -s "$f" ]; then echo "FILE_OK $f $(stat -c %s "$f")"; else echo "FILE_MISSING $f"; fi
      done
      ls -1 native/*.node 2>/dev/null || echo NODE_MISSING
      node -e "const n=require(\"@mendable/firecrawl-rs\"); console.log(\"NATIVE transformHtml=\"+typeof n.transformHtml)"
    '
  } > "$A" 2>&1
  ok=1
  grep -qx "$FC_SHA" "$A" || ok=0
  grep -q '^FIRECRAWL_BUILD_SHA='"$FC_SHA"'$' "$A" || ok=0
  grep -q 'NATIVE transformHtml=function' "$A" || ok=0
  grep -q 'FILE_MISSING\|NODE_MISSING' "$A" && ok=0
  [ "$(grep -c '^FILE_OK ' "$A")" -eq 4 ] || ok=0
  if [ "$ok" -eq 1 ]; then echo "assert=firecrawl-api PASS" >> "$RESULTS"; else echo "assert=firecrawl-api FAIL" >> "$RESULTS"; record_fail firecrawl-api-assert; fi
fi

# --- 5.2 firecrawl-playwright ---
do_build firecrawl-playwright "$IMG_PW" "$LOGS/build-offline-playwright.log" \
  --build-context "offline=$OFF/firecrawl" \
  -f "$SRC/panel/firecrawl/Dockerfile.playwright.offline" \
  -t "$IMG_PW" \
  "$SRC/firecrawl/apps/playwright-service-ts"
if [ "$LAST_RC" -ne 0 ]; then
  record_fail firecrawl-playwright
else
  A="$LOGS/assert-firecrawl-playwright.txt"
  {
    echo "== FILES =="
    docker run --rm --network=none --entrypoint sh "$IMG_PW" -c '
      cd /usr/src/app || exit 1
      test -s dist/api.js && echo DIST_API_OK || echo DIST_API_MISSING
      ls -1 /usr/local/share/playwright 2>/dev/null | head -10
      ls -d /usr/local/share/playwright/chromium* 2>/dev/null || echo PW_CHROMIUM_MISSING
      node -e "console.log(\"PLAYWRIGHT_VERSION=\"+require(\"playwright/package.json\").version)"
      echo "USER=$(id -un)"
    '
  } > "$A" 2>&1
  ok=1
  grep -q 'DIST_API_OK' "$A" || ok=0
  grep -q 'PW_CHROMIUM_MISSING' "$A" && ok=0
  grep -q '^PLAYWRIGHT_VERSION=1\.66\.' "$A" || ok=0
  grep -q '^USER=node$' "$A" || ok=0
  if [ "$ok" -eq 1 ]; then echo "assert=firecrawl-playwright PASS" >> "$RESULTS"; else echo "assert=firecrawl-playwright FAIL" >> "$RESULTS"; record_fail firecrawl-playwright-assert; fi
fi

# --- 5.3 firecrawl-nuq-postgres ---
do_build firecrawl-nuq-postgres "$IMG_NQ" "$LOGS/build-offline-nuq-postgres.log" \
  --build-context "offline=$OFF/firecrawl" \
  -f "$SRC/panel/firecrawl/Dockerfile.nuq-postgres.offline" \
  -t "$IMG_NQ" \
  "$SRC/firecrawl/apps/nuq-postgres"
if [ "$LAST_RC" -ne 0 ]; then
  record_fail firecrawl-nuq-postgres
else
  A="$LOGS/assert-firecrawl-nuq-postgres.txt"
  {
    echo "== PACKAGE =="
    docker run --rm --network=none --entrypoint sh "$IMG_NQ" -c '
      dpkg-query -W -f="\${Status} \${Package} \${Version}\n" postgresql-17-cron
      grep -n "shared_preload_libraries" /usr/share/postgresql/17/postgresql.conf.sample
      grep -n "cron.database_name" /usr/share/postgresql/17/postgresql.conf.sample
      test -s /docker-entrypoint-initdb.d/010-nuq.sql && echo NUQ_SQL_OK || echo NUQ_SQL_MISSING
      postgres --version
    '
  } > "$A" 2>&1
  ok=1
  grep -q 'postgresql-17-cron' "$A" || ok=0
  grep -q "shared_preload_libraries = 'pg_cron'" "$A" || ok=0
  grep -q "cron.database_name = 'postgres'" "$A" || ok=0
  grep -q 'NUQ_SQL_OK' "$A" || ok=0
  grep -q 'PostgreSQL) 17' "$A" || ok=0
  if [ "$ok" -eq 1 ]; then echo "assert=firecrawl-nuq-postgres PASS" >> "$RESULTS"; else echo "assert=firecrawl-nuq-postgres FAIL" >> "$RESULTS"; record_fail firecrawl-nuq-postgres-assert; fi
fi

# --- 5.4 searxng（上游源码副本＋三引擎补丁确定性应用；Q93 deploy-v4 移植）---
sx_src_ok=1
if ( cd "$SX_PATCH_DIR" && sha256sum -c SHA256SUMS > "$LOGS/build-offline-searxng-patches-sha.txt" 2>&1 ); then
  echo "patch_dir_sha=PASS" >> "$RESULTS"
else
  echo "patch_dir_sha=FAIL" >> "$RESULTS"
  record_fail searxng-patches-sha
  sx_src_ok=0
fi
if [ "$sx_src_ok" -eq 1 ]; then
  rm -rf "$SX_PATCHED"
  if ! cp -a "$SRC/searxng" "$SX_PATCHED"; then
    echo "searxng_src_copy=FAIL" >> "$RESULTS"
    record_fail searxng-src-copy
    sx_src_ok=0
  fi
fi
if [ "$sx_src_ok" -eq 1 ]; then
  SXA="$LOGS/assert-searxng-src.txt"
  cur_baidu=$( cd "$SX_PATCHED" && sha256sum searx/engines/baidu.py | awk '{print $1}' )
  cur_sogou=$( cd "$SX_PATCHED" && sha256sum searx/engines/sogou.py | awk '{print $1}' )
  cur_quark=$( cd "$SX_PATCHED" && sha256sum searx/engines/quark.py | awk '{print $1}' )
  {
    echo "src_before_baidu=$cur_baidu"
    echo "src_before_sogou=$cur_sogou"
    echo "src_before_quark=$cur_quark"
  } > "$SXA"
  if [ "$cur_baidu" = "$SX_BAIDU_SHA" ] && [ "$cur_sogou" = "$SX_SOGOU_SHA" ] && [ "$cur_quark" = "$SX_QUARK_SHA" ]; then
    echo "searxng_patch=SKIP_ALREADY_APPLIED" | tee -a "$SXA" >> "$RESULTS"
  else
    if [ "$cur_baidu" = "$SX_BAIDU_ORIG" ] && [ "$cur_sogou" = "$SX_SOGOU_ORIG" ] && [ "$cur_quark" = "$SX_QUARK_ORIG" ]; then
      prc=0
      for p in "$SX_PATCH_DIR"/0001-*.patch "$SX_PATCH_DIR"/0002-*.patch "$SX_PATCH_DIR"/0003-*.patch; do
        if ( cd "$SX_PATCHED" && patch -p1 --batch --forward < "$p" ) >> "$SXA" 2>&1; then
          echo "patch_applied $(basename "$p")" | tee -a "$SXA" >> "$RESULTS"
        else
          echo "patch_failed $(basename "$p")" >> "$RESULTS"
          prc=1
        fi
      done
      [ "$prc" -eq 0 ] || sx_src_ok=0
    else
      echo "searxng_src_unexpected_base baidu=$cur_baidu sogou=$cur_sogou quark=$cur_quark" >> "$RESULTS"
      sx_src_ok=0
    fi
  fi
fi
if [ "$sx_src_ok" -eq 1 ]; then
  p_baidu=$( cd "$SX_PATCHED" && sha256sum searx/engines/baidu.py | awk '{print $1}' )
  p_sogou=$( cd "$SX_PATCHED" && sha256sum searx/engines/sogou.py | awk '{print $1}' )
  p_quark=$( cd "$SX_PATCHED" && sha256sum searx/engines/quark.py | awk '{print $1}' )
  {
    echo "src_patched_baidu=$p_baidu"
    echo "src_patched_sogou=$p_sogou"
    echo "src_patched_quark=$p_quark"
  } >> "$SXA"
  if [ "$p_baidu" != "$SX_BAIDU_SHA" ] || [ "$p_sogou" != "$SX_SOGOU_SHA" ] || [ "$p_quark" != "$SX_QUARK_SHA" ]; then
    echo "searxng_patched_src_sha=FAIL" | tee -a "$SXA" >> "$RESULTS"
    record_fail searxng-patched-src-sha
    sx_src_ok=0
  else
    echo "searxng_patched_src_sha=PASS" | tee -a "$SXA" >> "$RESULTS"
  fi
fi
if [ "$sx_src_ok" -ne 1 ]; then
  record_fail searxng
else
  do_build searxng "$IMG_SX" "$LOGS/build-offline-searxng.log" \
    --build-context "offline=$OFF/searxng" \
    --build-arg "CREATED=$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --build-arg "VERSION=$SX_DOCKER_TAG" \
    --build-arg "VCS_URL=https://github.com/searxng/searxng" \
    --build-arg "VCS_REVISION=$SX_SHA" \
    -f "$SRC/panel/searxng/Dockerfile.offline" \
    -t "$IMG_SX" \
    "$SX_PATCHED"
  if [ "$LAST_RC" -ne 0 ]; then
    record_fail searxng
  else
    A="$LOGS/assert-searxng.txt"
    {
      echo "== version_frozen.py =="
      docker run --rm --network=none --entrypoint cat "$IMG_SX" /usr/local/searxng/searx/version_frozen.py
      echo "== LABELS =="
      docker image inspect "$IMG_SX" --format 'version={{index .Config.Labels "org.opencontainers.image.version"}} revision={{index .Config.Labels "org.opencontainers.image.revision"}}'
      echo "== ENGINE SHAS =="
      docker run --rm --network=none --entrypoint sh "$IMG_SX" -c '
        sha256sum /usr/local/searxng/searx/engines/baidu.py /usr/local/searxng/searx/engines/sogou.py /usr/local/searxng/searx/engines/quark.py
      '
      echo "== FILES =="
      docker run --rm --network=none --entrypoint sh "$IMG_SX" -c '
        test -x /usr/local/searxng/.venv/bin/python && echo VENV_PY_OK || echo VENV_PY_MISSING
        test -f /usr/local/searxng/searx/settings.yml && echo SETTINGS_OK || echo SETTINGS_MISSING
        ls -1 /usr/local/searxng/searx/static/themes 2>/dev/null | head -3
      '
    } > "$A" 2>&1
    ok=1
    grep -qF "VERSION_STRING = \"$SX_VERSION_STRING\"" "$A" || ok=0
    grep -qF "VERSION_TAG = \"$SX_VERSION_STRING\"" "$A" || ok=0
    grep -qF "DOCKER_TAG = \"$SX_DOCKER_TAG\"" "$A" || ok=0
    grep -qF 'GIT_BRANCH = "master"' "$A" || ok=0
    grep -q "version=$SX_DOCKER_TAG revision=$SX_SHA" "$A" || ok=0
    grep -q "^$SX_BAIDU_SHA  /usr/local/searxng/searx/engines/baidu.py$" "$A" || ok=0
    grep -q "^$SX_SOGOU_SHA  /usr/local/searxng/searx/engines/sogou.py$" "$A" || ok=0
    grep -q "^$SX_QUARK_SHA  /usr/local/searxng/searx/engines/quark.py$" "$A" || ok=0
    grep -q 'VENV_PY_OK' "$A" || ok=0
    grep -q 'SETTINGS_OK' "$A" || ok=0
    if [ "$ok" -eq 1 ]; then echo "assert=searxng PASS" >> "$RESULTS"; else echo "assert=searxng FAIL" >> "$RESULTS"; record_fail searxng-assert; fi
  fi
fi

fi  # MODE=all（5.1–5.4）

# --- 5.5 panel v20 offline image (Q97；旧 sm75-panel:v18-offline 保留) ---
# 上下文 = $SRC（旧版（v53 前）构建上下文布局：panel/ + vendor/lo26/ + harness/）
do_build panel-offline "$IMG_PN" "$LOGS/build-offline-panel-offline.log" \
  --build-context "offline=$OFF/panel" \
  -f "$SRC/panel/Dockerfile.sm75-panel.offline" \
  -t "$IMG_PN" \
  "$SRC"
if [ "$LAST_RC" -ne 0 ]; then
  record_fail panel-offline
else
  A="$LOGS/assert-panel-offline.txt"
  {
    echo "== PANEL_VERSION =="
    docker run --rm --network=none --entrypoint cat "$IMG_PN" /opt/sm75-workbench/PANEL_VERSION
    echo "== LO26 / HARNESS / PLUGIN / TESTS =="
    docker run --rm --network=none --entrypoint sh "$IMG_PN" -c '
      VER=$(/opt/libreoffice26.8/program/soffice -env:UserInstallation=file:///tmp/lo26-v --headless --version 2>/dev/null | head -n1)
      echo "LO26_VERSION=$VER"
      rm -rf /tmp/lo26-v
      NF=$(ldd /opt/libreoffice26.8/program/soffice.bin /opt/libreoffice26.8/program/libmergedlo.so /opt/libreoffice26.8/program/oosplash 2>&1 | grep -c "not found" || true)
      echo "LO26_LDD_NOT_FOUND=$NF"
      echo "WHICH_SOFFICE=$(command -v soffice || true)"
      test ! -e /usr/bin/soffice && echo USR_BIN_SOFFICE_ABSENT || echo USR_BIN_SOFFICE_EXISTS
      echo "KIT_SHA=$(sha256sum /opt/harness/node_modules/@deepseek-ai/libreoffice-kit-linux-x64-glibc/bin/dsoffice | cut -d" " -f1)"
      node -e "console.log(\"KIT_VER=\"+require(\"/opt/harness/node_modules/@deepseek-ai/libreoffice-kit/package.json\").version+\"/\"+require(\"/opt/harness/node_modules/@deepseek-ai/libreoffice-kit-linux-x64-glibc/package.json\").version+\" DSH=\"+require(\"/opt/harness/node_modules/@deepseek-ai/dsh/package.json\").version)"
      test -f /opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js && echo HARNESS_BIN_OK || echo HARNESS_BIN_MISSING
      test -s /opt/sm75-workbench/dsh-seed/plugins-pkg/dsh-lo26-1.1.0.tgz && echo LO26_TGZ_OK || echo LO26_TGZ_MISSING
      echo "LO26_TGZ_SHA=$(sha256sum /opt/sm75-workbench/dsh-seed/plugins-pkg/dsh-lo26-1.1.0.tgz | cut -d" " -f1)"
      echo "LO26_PLUGIN_VERSION=$(node -e "console.log(require(\"/opt/sm75-workbench/dsh-seed/plugins/dsh-lo26/package.json\").version)")"
      node -e "const m=require(\"/opt/sm75-workbench/dsh-seed/plugins/dsh-lo26/package.json\");console.log(\"LO26_EXPORTS=\"+JSON.stringify(m.exports))"
      test -f /opt/sm75-workbench/dsh-seed/plugins/dsh-lo26/locale/zh.json && echo LO26_LOCALE_OK || echo LO26_LOCALE_MISSING
      test -f /opt/sm75-workbench/dsh-seed/plugins/dsh-lo26/icon.svg && echo LO26_ICON_OK || echo LO26_ICON_MISSING
      echo "DSH_SEED_SHA=$(sha256sum /opt/sm75-workbench/console/dsh-seed.mjs | cut -d" " -f1)"
      test -f /etc/fonts/local.conf && grep -q "<dir>/dsh/workspace/.local/share/fonts</dir>" /etc/fonts/local.conf && echo LOCAL_CONF_OK || echo LOCAL_CONF_MISSING
      node --check /opt/sm75-workbench/console/server.mjs && echo NODE_CHECK_OK || echo NODE_CHECK_FAIL
      python3 -c "import fastapi, uvicorn, httpx, pydantic, slowapi, limits, deprecated, importlib.metadata as m; print(\"PY_DEPS_OK\", m.version(\"fastapi\"), m.version(\"slowapi\"))" || echo PY_DEPS_FAIL
      python3 -c "import websockets; print(\"WEBSOCKETS_VERSION=\"+websockets.__version__)"
      python3 -c "import uvicorn.protocols.websockets.auto as a; print(\"AUTO_WS_PROTOCOL=\"+str(a.AutoWebSocketsProtocol))"
      echo "CLIENT_LEGACY_COUNT=$(grep -c "/harness-ui/open-in-app/" /opt/harness/node_modules/@deepseek-ai/dsh-client-ui-open-in-app/lib/client.js || true)"
      echo "CLIENT_OPEN_COUNT=$(grep -c "/open-in-app/" /opt/harness/node_modules/@deepseek-ai/dsh-client-ui-open-in-app/lib/client.js || true)"
      node -e "import(\"/opt/harness/node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js\").then(m=>{if(typeof m.stream!==\"function\")process.exit(1);console.log(\"PI_AI_ANTHROPIC_STREAM_OK\")})"
      test -f /opt/sm75-workbench/extensions/speedtest/LLM_Speed_Test_v3_Python_Backend.html && echo ASSET_OK || echo ASSET_MISSING
      cd /opt/sm75-workbench/console && node --test test/*.test.mjs > /tmp/nt.log 2>&1
      echo "NODE_TEST_RC=$?"
      NT_TESTS=$(grep -aE "tests [0-9]+$" /tmp/nt.log | tail -1 | awk "{print \$NF}")
      NT_PASS=$(grep -aE "pass [0-9]+$" /tmp/nt.log | tail -1 | awk "{print \$NF}")
      NT_FAIL=$(grep -aE "fail [0-9]+$" /tmp/nt.log | tail -1 | awk "{print \$NF}")
      NT_SKIP=$(grep -aE "skipped [0-9]+$" /tmp/nt.log | tail -1 | awk "{print \$NF}")
      echo "IMAGE_NODE_TEST tests=$NT_TESTS pass=$NT_PASS fail=$NT_FAIL skipped=$NT_SKIP"
      sha256sum /opt/sm75-workbench/console/server.mjs /opt/sm75-workbench/console/public/app.js /opt/sm75-workbench/console/public/style.css /opt/sm75-workbench/console/dsh-seed.mjs
    '
    echo "== COMPARE sm75-panel:v19 (informational) =="
    if docker image inspect sm75-panel:v19 >/dev/null 2>&1; then
      docker run --rm --network=none --entrypoint sh sm75-panel:v19 -c 'cat /opt/sm75-workbench/PANEL_VERSION; sha256sum /opt/sm75-workbench/console/server.mjs /opt/sm75-workbench/console/public/app.js /opt/sm75-workbench/console/public/style.css /opt/sm75-workbench/console/dsh-seed.mjs' || true
    else
      echo "sm75-panel:v19 not present"
    fi
  } > "$A" 2>&1
  ok=1
  grep -qx "$PANEL_EXPECT_VERSION" "$A" || ok=0
  grep -q '^LO26_VERSION=LibreOffice 26\.8\.4\.1 ' "$A" || ok=0
  grep -q '^LO26_LDD_NOT_FOUND=0$' "$A" || ok=0
  grep -q '^WHICH_SOFFICE=$' "$A" || ok=0
  grep -q '^USR_BIN_SOFFICE_ABSENT$' "$A" || ok=0
  grep -q '^KIT_SHA=9b4fcfbb3e10e7f64d339f988a7be0bd4531724405de8d0842716f452bdf2859$' "$A" || ok=0
  grep -q '^KIT_VER=0\.2\.5/0\.2\.4 DSH=0\.3\.0-rc\.4$' "$A" || ok=0
  grep -q '^HARNESS_BIN_OK$' "$A" || ok=0
  grep -q '^LO26_TGZ_OK$' "$A" || ok=0
  grep -q '^LO26_TGZ_SHA=1829e3a1f6bf571129f151d6921b6dd8ecb11d31327733e508c6fd0d3d08c176$' "$A" || ok=0
  grep -qx 'LO26_PLUGIN_VERSION=1.0.1' "$A" || ok=0
  grep -qF 'LO26_EXPORTS={".":"./index.js","./package.json":"./package.json","./locale/*.json":"./locale/*.json","./icon":"./icon.svg"}' "$A" || ok=0
  grep -qx 'LO26_LOCALE_OK' "$A" || ok=0
  grep -qx 'LO26_ICON_OK' "$A" || ok=0
  grep -q '^DSH_SEED_SHA=63d266a89480836bd49470d72d35319338239d1c43f3ca366a947660190ef703$' "$A" || ok=0
  grep -q '^LOCAL_CONF_OK$' "$A" || ok=0
  grep -q '^NODE_CHECK_OK$' "$A" || ok=0
  grep -q '^PY_DEPS_OK' "$A" || ok=0
  grep -qx 'WEBSOCKETS_VERSION=15.0.1' "$A" || ok=0
  grep -q '^AUTO_WS_PROTOCOL=' "$A" || ok=0
  grep -q '^AUTO_WS_PROTOCOL=None$' "$A" && ok=0
  grep -qx 'CLIENT_LEGACY_COUNT=0' "$A" || ok=0
  grep -q '^CLIENT_OPEN_COUNT=[1-9][0-9]*$' "$A" || ok=0
  grep -qx 'PI_AI_ANTHROPIC_STREAM_OK' "$A" || ok=0
  grep -q '^ASSET_OK$' "$A" || ok=0
  grep -q '^NODE_TEST_RC=0$' "$A" || ok=0
  NT_LINE=$(grep -a '^IMAGE_NODE_TEST ' "$A" | tail -1)
  echo "assert_panel_node_tests $NT_LINE" >> "$RESULTS"
  echo "$NT_LINE" | grep -qE '^IMAGE_NODE_TEST tests=193 pass=193 fail=0 skipped=0$' || ok=0
  if [ "$ok" -eq 1 ]; then echo "assert=panel-offline PASS" >> "$RESULTS"; else echo "assert=panel-offline FAIL" >> "$RESULTS"; record_fail panel-offline-assert; fi
fi

# ---- 4. 汇总：镜像表、日志/Dockerfile sha、离线性 grep 证据 ----
log "===== 4/4 汇总 ====="
{
  echo "# docker images (Q90 offline tags + bases) $(date -u +%FT%TZ)"
  docker images --format '{{.Repository}}:{{.Tag}}\t{{.ID}}\t{{.Size}}\t{{.CreatedAt}}' | grep -E '^(sm75-firecrawl|sm75-searxng|sm75-panel:v(18|20)-offline|sm75-firecrawl-build-base|sm75-firecrawl-runtime-base|sm75-playwright-base|node:22\.23\.5-slim|golang:1\.27|postgres:17|searxng/base|node:24-bookworm-slim)' | sort
} > "$LOGS/build-offline-docker-images.txt"

{
  echo "# sha256 of offline Dockerfiles / scripts / logs $(date -u +%FT%TZ)"
  sha256sum \
    "$SRC/panel/firecrawl/Dockerfile.api.offline" \
    "$SRC/panel/firecrawl/Dockerfile.playwright.offline" \
    "$SRC/panel/firecrawl/Dockerfile.nuq-postgres.offline" \
    "$SRC/panel/searxng/Dockerfile.offline" \
    "$SRC/panel/Dockerfile.sm75-panel.offline" \
    "$SRC/panel/scripts/prefetch-offline-v1.sh" \
    "$SRC/panel/scripts/build-offline-v1.sh" \
    "$SRC/panel/README-stack.md" \
    "$SRC/panel/offline/README.md" \
    "$OFF/SHA256SUMS.txt" \
    "$LOGS"/build-offline-*.log "$LOGS"/assert-*.txt 2>/dev/null
  echo "# image ids"
  for img in "$IMG_FC" "$IMG_PW" "$IMG_NQ" "$IMG_SX" "$IMG_PN"; do
    docker image inspect "$img" --format "$img {{.Id}} {{.Size}}" 2>/dev/null || echo "$img MISSING"
  done
} > "$SHAS"

# 有效联网行 grep（离线 Dockerfile 中应当 0）
{
  echo "# grep network-ish lines in offline Dockerfiles (expect 0)"
  for f in "$SRC/panel/firecrawl/Dockerfile.api.offline" \
           "$SRC/panel/firecrawl/Dockerfile.playwright.offline" \
           "$SRC/panel/firecrawl/Dockerfile.nuq-postgres.offline" \
           "$SRC/panel/searxng/Dockerfile.offline" \
           "$SRC/panel/Dockerfile.sm75-panel.offline"; do
    n="$(grep -vE '^[[:space:]]*#' "$f" \
          | grep -E 'apt-get update|apt-get install|curl |wget |pip3? install|corepack prepare|playwright install|pnpm install' \
          | grep -vE -- '--offline|--no-index' | wc -l)"
    echo "$(basename "$f"): active_network_lines=$n"
  done
} >> "$RESULTS"

log "摘要写入 $RESULTS / $SHAS / $LOGS/build-offline-docker-images.txt"

if [ "${#FAILED[@]}" -gt 0 ]; then
  echo "BUILD_OFFLINE_FAILED: ${FAILED[*]}" | tee -a "$RESULTS"
  exit 1
fi
echo "BUILD_OFFLINE_ALL_OK" | tee -a "$RESULTS"
exit 0
