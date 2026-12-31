#!/usr/bin/env bash
# load-panel-image-v1.sh — Route B1: download the sm75-panel:v54 image parts from a
# public GitHub Release, verify sha256, docker load and assert the image Id.
# No build needed, no credentials needed.
#
# Release assets (default tag panel-v54):
#   ASSETS-SHA256SUMS-v1.txt             (sha256sum format; commented lines allowed)
#   sm75-panel-v54.tar.gz.part-aa|ab|... (default --format gz; split -b 1900M)
#   sm75-panel-v54.tar.part-aa|...       (only if --format raw)
#
# Usage: panel/scripts/load-panel-image-v1.sh [options]
#   --dry-run         print URLs/targets/expected Id only; download nothing
#   --verify-only     download + sha256 verify only (do not docker load)
#   --clean-parts     remove downloaded part files after a successful load
#   --format gz|raw   archive format of the parts (default: gz)
#   --sums-file FILE  local ASSETS-SHA256SUMS-v1.txt
#   --assets-dir DIR  cache dir (default: <panel>/.panel-assets)
#   --part-glob GLOB basenames glob under ASSETS_DIR (default: derived from sums)
#   -h, --help
#
# Exit codes: 0 ok; 2 missing dependency/argument/sums entry; 3 sha or image assert mismatch.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GH_REPO="${GH_REPO:-lichangfeng-1/vllm-sm75-gpustack-backend}"
ASSETS_TAG="${ASSETS_TAG:-panel-v54}"
ASSETS_DIR="${ASSETS_DIR:-$ROOT/.panel-assets}"
SUMS_FILE=""
FORMAT="gz"
DRY_RUN=0
VERIFY_ONLY=0
CLEAN_PARTS=0
PART_GLOB=""

PANEL_TAG="sm75-panel:v54"
EXPECT_ID="sha256:e574058b36dbac3ea485cd06ad72054e9c000fa81175822fe3f4f2f9fb12de97"
SIZE_REF="4925378413"
RELEASE_URL="https://github.com/$GH_REPO/releases/download/$ASSETS_TAG"

usage() {
  sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

fail() { local code="$1"; shift; echo "PANEL_LOAD_FAIL $*" >&2; exit "$code"; }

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

# resolve sums file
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

sums_lines_for() { # $1=filename -> <sha>  <name>\n
  awk -v n="$1" '!/^#/ && NF>=2 { f=$2; sub(/^\*/, "", f); if (f == n) { print $1 "  " f } }' "$SUMS_FILE"
}

sums_names_matching() { # $1=regex
  awk -v re="$1" '!/^#/ && NF>=2 { f=$2; sub(/^\*/, "", f); if (f ~ re) print f }' "$SUMS_FILE"
}

parts=()
if [ -n "$PART_GLOB" ]; then
  while IFS= read -r f; do
    [ -n "$f" ] && parts+=("$f")
  done < <(cd "$ASSETS_DIR" 2>/dev/null && ls -1 $PART_GLOB 2>/dev/null | sort || true)
elif [ -n "$SUMS_FILE" ]; then
  if [ "$FORMAT" = "gz" ]; then
    re='^sm75-panel-v54[.]tar[.]gz[.]part-'
    single_re='^sm75-panel-v54[.]tar[.]gz$'
  else
    re='^sm75-panel-v54[.]tar[.]part-'
    single_re='^sm75-panel-v54[.]tar$'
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
    if [ "$FORMAT" = "gz" ]; then
      echo "GET $RELEASE_URL/sm75-panel-v54.tar.gz.part-* -> $ASSETS_DIR/"
    else
      echo "GET $RELEASE_URL/sm75-panel-v54.tar.part-* -> $ASSETS_DIR/"
    fi
    echo "LOAD cat parts | $([ "$FORMAT" = gz ] && echo 'gzip -dc | ')docker load"
    echo "ASSERT $PANEL_TAG == $EXPECT_ID (size reference $SIZE_REF; Id is authoritative)"
    echo "PANEL_LOAD_DRY_RUN_OK format=$FORMAT"
    exit 0
  fi
  [ -n "$SUMS_FILE" ] || fail 2 "sums_file_missing"
  fail 2 "no_panel_parts_in_sums (looked for sm75-panel-v54.tar part entries)"
fi

# Verify every part has a sums entry (fail-closed) and download/verify each.
filtered_sums="$ASSETS_DIR/.sm75-panel-v54.sha256"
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
    echo "PANEL_PART_OK $name sha256=$expect"
  fi
done
if [ "$DRY_RUN" = 1 ]; then
  echo "LOAD cat ${#parts[@]} parts | $([ "$FORMAT" = gz ] && echo 'gzip -dc | ')docker load"
  echo "ASSERT $PANEL_TAG == $EXPECT_ID (size reference $SIZE_REF; Id is authoritative)"
  echo "PANEL_LOAD_DRY_RUN_OK format=$FORMAT parts=${#parts[@]}"
  rm -f "$filtered_sums.tmp"
  exit 0
fi
mv "$filtered_sums.tmp" "$filtered_sums"
( cd "$ASSETS_DIR" && sha256sum -c .sm75-panel-v54.sha256 >/dev/null ) || fail 3 "panel_parts_sha_mismatch"
echo "PANEL_VERIFY_OK parts=${#parts[@]}"

if [ "$VERIFY_ONLY" = 1 ]; then
  echo "PANEL_LOAD_VERIFY_ONLY parts=${#parts[@]}"
  exit 0
fi

# docker load
part_paths=()
for name in "${parts[@]}"; do part_paths+=("$ASSETS_DIR/$name"); done
if [ "$FORMAT" = "gz" ]; then
  cat "${part_paths[@]}" | gzip -dc | docker load || fail 2 "docker_load_failed"
else
  cat "${part_paths[@]}" | docker load || fail 2 "docker_load_failed"
fi

# image assertion: Id only. (Docker 29 with containerd image store may report a
# compressed .Size; the reference size is printed for information only.)
actual_id="$(docker image inspect "$PANEL_TAG" --format '{{.Id}}' 2>/dev/null || true)"
actual_size="$(docker image inspect "$PANEL_TAG" --format '{{.Size}}' 2>/dev/null || true)"
[ "$actual_id" = "$EXPECT_ID" ] || fail 3 "image_id_mismatch tag=$PANEL_TAG expected=$EXPECT_ID actual=${actual_id:-none}"
if [ -n "$actual_size" ] && [ "$actual_size" != "$SIZE_REF" ]; then
  echo "PANEL_SIZE_NOTE tag=$PANEL_TAG actual=$actual_size ref=$SIZE_REF (informational; Docker 29 containerd may report compressed size; Id is authoritative)"
fi
echo "PANEL_LOAD_OK id=$actual_id size=${actual_size:-unknown}"

if [ "$CLEAN_PARTS" = 1 ]; then
  for name in "${parts[@]}"; do rm -f "$ASSETS_DIR/$name"; done
  rm -f "$filtered_sums"
  echo "PANEL_CLEAN_PARTS_OK count=${#parts[@]} (image kept)"
fi

echo "NEXT: bash panel/scripts/load-search-stack-v1.sh   # search-stack 6 images (for panel+search deployment)"
echo "NEXT: bash panel/scripts/deploy-panel-stack-v1.sh  # default panel+search; --panel-only for panel only"
echo "NOTE: see panel/docs/panel-deploy-from-zero.md (or panel/docs/agent-deploy-prompt.md for AI agents)."
