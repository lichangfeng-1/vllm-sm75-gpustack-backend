#!/usr/bin/env bash
# load-search-stack-v1.sh — download the search-stack image bundle (6 images) from a
# public GitHub Release, verify sha256, docker load and assert the expected image tags.
# No build needed, no credentials needed.
#
# Release assets (default tag panel-v58):
#   ASSETS-SHA256SUMS-v1.txt
#   sm75-search-stack-v58.tar.gz.part-aa|ab|... (default --format gz; split -b 1900M)
#   sm75-search-stack-v58.tar.part-aa|...       (only if --format raw)
#
# Usage: panel/scripts/load-search-stack-v1.sh [options]
#   --dry-run         print URLs/targets/expected tags only; download nothing
#   --verify-only     download + sha256 verify only (do not docker load)
#   --clean-parts     remove downloaded part files after a successful load
#   --format gz|raw   archive format of the parts (default: gz)
#   --sums-file FILE  local ASSETS-SHA256SUMS-v1.txt
#   --assets-dir DIR  cache dir (default: <panel>/.panel-assets)
#   --part-glob GLOB  basenames glob under ASSETS_DIR (default: derived from sums)
#   -h, --help
#
# Expected tags after load (6):
#   sm75-firecrawl:v2.11.987-f9f78be
#   sm75-firecrawl-playwright:2.0-20261225
#   sm75-firecrawl-nuq-postgres:17
#   sm75-searxng:2026.12.26-34c1913-cnfix1
#   redis:alpine
#   rabbitmq:3-management
#
# Exit codes: 0 ok; 2 missing dependency/argument/sums entry; 3 sha or tag assert mismatch.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GH_REPO="${GH_REPO:-lichangfeng-1/vllm-sm75-gpustack-backend}"
ASSETS_TAG="${ASSETS_TAG:-panel-v58}"
ASSETS_DIR="${ASSETS_DIR:-$ROOT/.panel-assets}"
SUMS_FILE=""
FORMAT="gz"
DRY_RUN=0
VERIFY_ONLY=0
CLEAN_PARTS=0
PART_GLOB=""

EXPECTED_TAGS=(
  "sm75-firecrawl:v2.11.987-f9f78be"
  "sm75-firecrawl-playwright:2.0-20261225"
  "sm75-firecrawl-nuq-postgres:17"
  "sm75-searxng:2026.12.26-34c1913-cnfix1"
  "redis:alpine"
  "rabbitmq:3-management"
)
RELEASE_URL="https://github.com/$GH_REPO/releases/download/$ASSETS_TAG"

usage() {
  sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

fail() { local code="$1"; shift; echo "SEARCH_LOAD_FAIL $*" >&2; exit "$code"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --verify-only) VERIFY_ONLY=1; shift ;;
    --clean-parts) CLEAN_PARTS=1; shift ;;
    --format) [ $# -ge 2 ] || fail 2 missing_value=--format; FORMAT="$2"; shift 2 ;;
    --format=*) FORMAT="${1#*=}"; shift ;;
    --sums-file) [ $# -ge 2 ] || fail 2 missing_value=--sums-file; SUMS_FILE="$2"; shift 2 ;;
    --sums-file=*) SUMS_FILE="${1#*=}"; shift ;;
    --assets-dir) [ $# -ge 2 ] || fail 2 missing_value=--assets-dir; ASSETS_DIR="$2"; shift 2 ;;
    --assets-dir=*) ASSETS_DIR="${1#*=}"; shift ;;
    --part-glob) [ $# -ge 2 ] || fail 2 missing_value=--part-glob; PART_GLOB="$2"; shift 2 ;;
    --part-glob=*) PART_GLOB="${1#*=}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail 2 unknown_arg="$1" ;;
  esac
done

case "$FORMAT" in gz|raw) ;; *) fail 2 bad_format="$FORMAT" ;; esac

for tool in curl sha256sum; do
  command -v "$tool" >/dev/null 2>&1 || fail 2 "missing=$tool"
done
if [ "$DRY_RUN" != 1 ] && [ "$VERIFY_ONLY" != 1 ]; then
  command -v docker >/dev/null 2>&1 || fail 2 "missing=docker"
  if [ "$FORMAT" = "gz" ]; then
    command -v gzip >/dev/null 2>&1 || fail 2 "missing=gzip"
  fi
fi

if [ -n "$SUMS_FILE" ]; then
  [ -f "$SUMS_FILE" ] || fail 2 "missing=$SUMS_FILE"
else
  local_sums="$ROOT/scripts/ASSETS-SHA256SUMS-v1.txt"
  if [ -f "$local_sums" ]; then
    SUMS_FILE="$local_sums"
  elif [ -f "$ASSETS_DIR/ASSETS-SHA256SUMS-v1.txt" ]; then
    SUMS_FILE="$ASSETS_DIR/ASSETS-SHA256SUMS-v1.txt"
  elif [ "$DRY_RUN" = 1 ]; then
    echo "SUM_URL=$RELEASE_URL/ASSETS-SHA256SUMS-v1.txt"
    SUMS_FILE=""
  else
    mkdir -p "$ASSETS_DIR"
    SUMS_FILE="$ASSETS_DIR/ASSETS-SHA256SUMS-v1.txt"
    curl -fL --retry 3 --retry-delay 5 -o "$SUMS_FILE" "$RELEASE_URL/ASSETS-SHA256SUMS-v1.txt" \
      || fail 2 "cannot_fetch=ASSETS-SHA256SUMS-v1.txt"
  fi
fi

sums_lines_for() {
  awk -v n="$1" '!/^#/ && NF>=2 { f=$2; sub(/^\*/, "", f); if (f == n) { print $1 "  " f } }' "$SUMS_FILE"
}
sums_names_matching() {
  awk -v re="$1" '!/^#/ && NF>=2 { f=$2; sub(/^\*/, "", f); if (f ~ re) print f }' "$SUMS_FILE"
}

parts=()
if [ -n "$PART_GLOB" ]; then
  while IFS= read -r f; do
    [ -n "$f" ] && parts+=("$f")
  done < <(cd "$ASSETS_DIR" 2>/dev/null && ls -1 $PART_GLOB 2>/dev/null | sort || true)
elif [ -n "$SUMS_FILE" ]; then
  if [ "$FORMAT" = "gz" ]; then
    re='^sm75-search-stack-v58[.]tar[.]gz[.]part-'
    single_re='^sm75-search-stack-v58[.]tar[.]gz$'
  else
    re='^sm75-search-stack-v58[.]tar[.]part-'
    single_re='^sm75-search-stack-v58[.]tar$'
  fi
  while IFS= read -r f; do
    [ -n "$f" ] && parts+=("$f")
  done < <(sums_names_matching "$re" | sort)
  if [ "${#parts[@]}" -eq 0 ]; then
    while IFS= read -r f; do
      [ -n "$f" ] && parts+=("$f")
    done < <(sums_names_matching "$single_re" | sort)
  fi
fi

if [ "${#parts[@]}" -eq 0 ]; then
  if [ "$DRY_RUN" = 1 ]; then
    echo "GET $RELEASE_URL/sm75-search-stack-v58.tar.gz.part-* -> $ASSETS_DIR/"
    echo "LOAD cat parts | $([ "$FORMAT" = gz ] && echo 'gzip -dc | ')docker load"
    echo "ASSERT tags: ${EXPECTED_TAGS[*]}"
    echo "SEARCH_LOAD_DRY_RUN_OK format=$FORMAT"
    exit 0
  fi
  [ -n "$SUMS_FILE" ] || fail 2 "sums_file_missing"
  fail 2 "no_search_parts_in_sums (looked for sm75-search-stack-v58.tar part entries)"
fi

filtered_sums="$ASSETS_DIR/.sm75-search-stack-v58.sha256"
mkdir -p "$ASSETS_DIR"
: > "$filtered_sums.tmp"
for name in "${parts[@]}"; do
  line="$(sums_lines_for "$name")"
  [ -n "$line" ] || fail 2 "sums_entry_missing=$name"
  echo "$line" >> "$filtered_sums.tmp"
  expect="${line%% *}"
  path="$ASSETS_DIR/$name"
  if [ -f "$path" ] && [ "$(sha256sum "$path" | awk '{print $1}')" = "$expect" ]; then
    echo "HAVE $name"
  elif [ "$DRY_RUN" = 1 ]; then
    echo "GET $RELEASE_URL/$name -> $path sha256=$expect"
  else
    echo "GET $RELEASE_URL/$name -> $path"
    curl -fL --retry 3 --retry-delay 5 -C - -o "$path" "$RELEASE_URL/$name" || fail 2 "download_failed=$name"
    actual="$(sha256sum "$path" | awk '{print $1}')"
    [ "$actual" = "$expect" ] || fail 3 "sha_mismatch=$name expected=$expect actual=$actual"
    echo "SEARCH_PART_OK $name sha256=$expect"
  fi
done
if [ "$DRY_RUN" = 1 ]; then
  echo "LOAD cat ${#parts[@]} parts | $([ "$FORMAT" = gz ] && echo 'gzip -dc | ')docker load"
  echo "ASSERT tags: ${EXPECTED_TAGS[*]}"
  # 预检：列出已存在的同名 tag（尤其通用 tag redis:alpine / rabbitmq:3-management）
  if command -v docker >/dev/null 2>&1; then
    for tag in "${EXPECTED_TAGS[@]}"; do
      _cid="$(docker image inspect "$tag" --format '{{.Id}}' 2>/dev/null || true)"
      [ -n "$_cid" ] && echo "SEARCH_EXISTING_TAG tag=$tag id=$_cid (加载后若 Id 变化会提示恢复命令)"
    done
  fi
  echo "SEARCH_LOAD_DRY_RUN_OK format=$FORMAT parts=${#parts[@]}"
  rm -f "$filtered_sums.tmp"
  exit 0
fi
mv "$filtered_sums.tmp" "$filtered_sums"
( cd "$ASSETS_DIR" && sha256sum -c .sm75-search-stack-v58.sha256 >/dev/null ) || fail 3 "search_parts_sha_mismatch"
echo "SEARCH_VERIFY_OK parts=${#parts[@]}"

if [ "$VERIFY_ONLY" = 1 ]; then
  echo "SEARCH_LOAD_VERIFY_ONLY parts=${#parts[@]}"
  exit 0
fi

# —— 通用 tag 冲突预检（F5）：加载前记录已存在的同名 tag（如 redis:alpine / rabbitmq:3-management）——
declare -A PRE_TAG_ID=()
for tag in "${EXPECTED_TAGS[@]}"; do
  _pid="$(docker image inspect "$tag" --format '{{.Id}}' 2>/dev/null || true)"
  if [ -n "$_pid" ]; then
    PRE_TAG_ID["$tag"]="$_pid"
    echo "SEARCH_PRE_TAG tag=$tag current_id=$_pid"
  fi
done

part_paths=()
for name in "${parts[@]}"; do part_paths+=("$ASSETS_DIR/$name"); done
if [ "$FORMAT" = "gz" ]; then
  cat "${part_paths[@]}" | gzip -dc | docker load || fail 2 "docker_load_failed"
else
  cat "${part_paths[@]}" | docker load || fail 2 "docker_load_failed"
fi

missing=()
for tag in "${EXPECTED_TAGS[@]}"; do
  id="$(docker image inspect "$tag" --format '{{.Id}}' 2>/dev/null || true)"
  if [ -z "$id" ]; then
    missing+=("$tag")
  else
    echo "SEARCH_TAG_OK $tag id=$id"
  fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  fail 3 "search_tags_missing=${missing[*]}"
fi
echo "SEARCH_LOAD_OK images=${#EXPECTED_TAGS[@]}"

# —— 若既有 tag 被包内同 tag 改指（典型：通用 tag redis:alpine / rabbitmq:3-management），给出恢复命令 ——
_conflicts=0
for tag in "${EXPECTED_TAGS[@]}"; do
  _old="${PRE_TAG_ID[$tag]:-}"
  [ -n "$_old" ] || continue
  _new="$(docker image inspect "$tag" --format '{{.Id}}' 2>/dev/null || true)"
  if [ -n "$_new" ] && [ "$_new" != "$_old" ]; then
    _conflicts=$((_conflicts + 1))
    echo "WARN_SEARCH_TAG_CONFLICT tag=$tag old_id=$_old new_id=$_new"
    echo "  ↳ tag $tag 原指向 $_old，加载后被包内镜像改指为 $_new（运行中容器按 Image Id 绑定不受影响；旧镜像仍在盘上）"
    echo "  ↳ 恢复命令: docker tag $_old $tag"
  fi
done
[ "$_conflicts" -eq 0 ] && echo "SEARCH_TAG_CONFLICT none"

if [ "$CLEAN_PARTS" = 1 ]; then
  for name in "${parts[@]}"; do rm -f "$ASSETS_DIR/$name"; done
  rm -f "$filtered_sums"
  echo "SEARCH_CLEAN_PARTS_OK count=${#parts[@]} (images kept)"
fi

echo "NEXT: bash panel/scripts/deploy-panel-stack-v1.sh --components panel,search   # or --panel-only / --with-bench"
