#!/usr/bin/env bash
# prefetch-panel-assets-v1.sh — Route B2 (self-build) asset prefetch for the local source-baseline build
# (tag the built image sm75-panel:v54-src; do NOT occupy sm75-panel:v58 — that tag belongs to the prebuilt Release image).
#
# Downloads and verifies the large panel build assets from public GitHub Releases
# (no credentials required), unpacks them into vendor/{lo26,ipsenav} (under the
# panel/ folder), places the harness tarball under vendor/harness/ and unpacks it
# into the build context (ctx/harness/node_modules), then assembles the build
# context ($BUILD_CTX/{panel,vendor,harness}); the ctx/panel copy excludes
# .panel-build-ctx and .panel-assets so the default in-panel ctx never nests itself.
#
# Assets (checked against ASSETS-SHA256SUMS-v1.txt from the Release or --sums-file):
#   vendor-lo26-v58.tar[.zst]     -> vendor/lo26      (inner SHA256SUMS verified)
#   vendor-ipsenav-v58.tar[.zst]  -> vendor/ipsenav   (inner SHA256SUMS verified)
#   harness: panel-v58 vendor-harness-0.3.0-rc.4.tar.gz -> vendor/harness/
#            dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz (renamed, sha 0cd7fb6d...)
#
# Usage: panel/scripts/prefetch-panel-assets-v1.sh [options]
#   --only lo26|ipsenav|harness|all   step selection (default: all)
#   --dry-run                         print URLs/sha/targets only; touch nothing
#   --prune-cache                     delete downloaded archives in ASSETS_DIR after a successful run
#                                     (default: keep the cache so reruns do not re-download)
#   --keep-cache                      keep downloaded archives (default; kept for backward compatibility)
#   --sums-file FILE                  local ASSETS-SHA256SUMS-v1.txt
#   --assets-dir DIR                  cache dir (default: <panel>/.panel-assets)
#   --ctx-dir DIR                     build context dir (default: <panel>/.panel-build-ctx)
#   -h, --help
#
# Exit codes: 0 ok; 2 missing dependency/bad argument; 3 sha mismatch.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GH_REPO="${GH_REPO:-lichangfeng-1/vllm-sm75-gpustack-backend}"
ASSETS_TAG="${ASSETS_TAG:-panel-v58}"
ASSETS_DIR="${ASSETS_DIR:-$ROOT/.panel-assets}"
BUILD_CTX="${BUILD_CTX:-$ROOT/.panel-build-ctx}"
SUMS_FILE=""
ONLY="all"
KEEP_CACHE=1
DRY_RUN=0

HARNESS_TAG="panel-v58"
HARNESS_ASSET="vendor-harness-0.3.0-rc.4.tar.gz"
HARNESS_SHA="0cd7fb6dfb4bd822220b4bfba54234991dab2c08a8fda1b53a8d6583cfb552ce"
HARNESS_DEST_REL="vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz"
RELEASE_URL="https://github.com/$GH_REPO/releases/download/$ASSETS_TAG"
HARNESS_URL="https://github.com/$GH_REPO/releases/download/$HARNESS_TAG/$HARNESS_ASSET"

usage() {
  awk 'NR>1 && /^# Exit codes:/ {exit} NR>1 {sub(/^# ?/, ""); print}' "${BASH_SOURCE[0]}"
}

fail() { local code="$1"; shift; echo "PREFETCH_FAIL $*" >&2; exit "$code"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --only) [ $# -ge 2 ] || fail 2 missing_value=--only; ONLY="$2"; shift 2 ;;
    --only=*) ONLY="${1#*=}"; shift ;;
    --keep-cache) KEEP_CACHE=1; shift ;;
    --prune-cache) KEEP_CACHE=0; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --sums-file) [ $# -ge 2 ] || fail 2 missing_value=--sums-file; SUMS_FILE="$2"; shift 2 ;;
    --sums-file=*) SUMS_FILE="${1#*=}"; shift ;;
    --assets-dir) [ $# -ge 2 ] || fail 2 missing_value=--assets-dir; ASSETS_DIR="$2"; shift 2 ;;
    --assets-dir=*) ASSETS_DIR="${1#*=}"; shift ;;
    --ctx-dir) [ $# -ge 2 ] || fail 2 missing_value=--ctx-dir; BUILD_CTX="$2"; shift 2 ;;
    --ctx-dir=*) BUILD_CTX="${1#*=}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail 2 unknown_arg="$1" ;;
  esac
done

case "$ONLY" in lo26|ipsenav|harness|all) ;; *) fail 2 bad_only="$ONLY" ;; esac

# 1) dependency check
for tool in curl tar sha256sum; do
  command -v "$tool" >/dev/null 2>&1 || fail 2 "missing=$tool"
done
if [ "$DRY_RUN" != 1 ]; then
  command -v docker >/dev/null 2>&1 || fail 2 "missing=docker"
fi

# 2) resolve sums file (only the lo26/ipsenav assets need ASSETS-SHA256SUMS-v1.txt;
#    harness uses the pinned HARNESS_SHA above)
if [ "$ONLY" != "harness" ]; then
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
fi

sums_lookup() { # $1=asset name -> prints sha or empty
  [ -n "$SUMS_FILE" ] || return 0
  awk -v n="$1" '!/^#/ && NF>=2 { f=$2; sub(/^\*/, "", f); if (f == n) { print $1; exit } }' "$SUMS_FILE"
}

find_asset() { # $1=regex -> prints first matching asset name
  [ -n "$SUMS_FILE" ] || return 0
  awk -v re="$1" '!/^#/ && NF>=2 { f=$2; sub(/^\*/, "", f); if (f ~ re) { print f; exit } }' "$SUMS_FILE"
}

verify_sha_line() { # $1=file, $2=expected sha, $3=label
  local actual
  actual="$(sha256sum "$1" | awk '{print $1}')"
  if [ "$actual" != "$2" ]; then
    fail 3 "sha_mismatch=$3 expected=$2 actual=$actual"
  fi
}

download_asset() { # $1=asset name, $2=url ; sets DOWNLOADED_FILE
  local name="$1" url="$2" sha path
  sha="$(sums_lookup "$name")"
  [ -n "$sha" ] || fail 2 "sums_entry_missing=$name"
  path="$ASSETS_DIR/$name"
  if [ -f "$path" ] && [ "$(sha256sum "$path" | awk '{print $1}')" = "$sha" ]; then
    echo "HAVE $name sha256=$sha"
    return 0
  fi
  if [ "$DRY_RUN" = 1 ]; then
    echo "GET $url -> $path sha256=$sha"
    return 0
  fi
  mkdir -p "$ASSETS_DIR"
  echo "GET $url -> $path"
  curl -fL --retry 3 --retry-delay 5 -C - -o "$path" "$url" || fail 2 "download_failed=$name"
  verify_sha_line "$path" "$sha" "$name"
  echo "PREFETCH_ASSET_OK $name sha256=$sha"
}

extract_vendor_asset() { # $1=lo26|ipsenav, $2=asset name
  local sub="$1" name="$2" url work src dest up
  dest="$ROOT/vendor/$sub"
  url="$RELEASE_URL/$name"
  download_asset "$name" "$url"
  if [ "$DRY_RUN" = 1 ]; then
    echo "UNPACK $name -> $dest"
    return 0
  fi
  work="$(mktemp -d)"
  case "$name" in
    *.zst)
      command -v zstd >/dev/null 2>&1 || { rm -rf "$work"; fail 2 "missing=zstd"; }
      tar --zstd -xf "$ASSETS_DIR/$name" -C "$work" || { rm -rf "$work"; fail 2 "unpack_failed=$name"; }
      ;;
    *.tar.gz|*.tgz) tar -xzf "$ASSETS_DIR/$name" -C "$work" || { rm -rf "$work"; fail 2 "unpack_failed=$name"; } ;;
    *.tar) tar -xf "$ASSETS_DIR/$name" -C "$work" || { rm -rf "$work"; fail 2 "unpack_failed=$name"; } ;;
    *) rm -rf "$work"; fail 2 "unknown_archive=$name" ;;
  esac
  if [ -d "$work/vendor/$sub" ]; then
    src="$work/vendor/$sub"
  elif [ -d "$work/$sub" ]; then
    src="$work/$sub"
  else
    rm -rf "$work"; fail 2 "bad_archive_layout=$name"
  fi
  [ -f "$src/SHA256SUMS" ] || { rm -rf "$work"; fail 2 "missing_inner_sums=$name"; }
  if ! ( cd "$src" && sha256sum -c SHA256SUMS >/dev/null ); then
    rm -rf "$work"; fail 3 "inner_sha_mismatch=$sub"
  fi
  mkdir -p "$(dirname "$dest")" || { rm -rf "$work"; fail 2 "dest_mkdir_failed=$dest"; }
  rm -rf "$dest" || { rm -rf "$work"; fail 2 "dest_clean_failed=$dest"; }
  mv "$src" "$dest" || { rm -rf "$work"; fail 2 "move_failed=$sub"; }
  rm -rf "$work"
  up="$(printf '%s' "$sub" | tr '[:lower:]' '[:upper:]')"
  echo "PREFETCH_${up}_OK dest=$dest"
}

prefetch_harness() {
  local tmp dest
  tmp="$ASSETS_DIR/$HARNESS_ASSET"
  dest="$ROOT/$HARNESS_DEST_REL"
  if [ "$DRY_RUN" = 1 ]; then
    echo "GET $HARNESS_URL -> $dest sha256=$HARNESS_SHA"
    echo "UNPACK $dest -> $BUILD_CTX/harness"
    return 0
  fi
  mkdir -p "$ASSETS_DIR" "$(dirname "$dest")"
  if [ -f "$tmp" ] && [ "$(sha256sum "$tmp" | awk '{print $1}')" = "$HARNESS_SHA" ]; then
    echo "HAVE $HARNESS_ASSET sha256=$HARNESS_SHA"
  else
    echo "GET $HARNESS_URL -> $tmp"
    curl -fL --retry 3 --retry-delay 5 -C - -o "$tmp" "$HARNESS_URL" || fail 2 "download_failed=$HARNESS_ASSET"
  fi
  verify_sha_line "$tmp" "$HARNESS_SHA" "$HARNESS_ASSET"
  cp -f "$tmp" "$dest" || fail 2 "copy_failed=$HARNESS_ASSET"
  rm -rf "$BUILD_CTX/harness"
  mkdir -p "$BUILD_CTX/harness"
  tar -xzf "$dest" -C "$BUILD_CTX/harness" || fail 2 "unpack_failed=$HARNESS_ASSET"
  [ -d "$BUILD_CTX/harness/node_modules" ] || fail 2 "bad_archive_layout=$HARNESS_ASSET"
  echo "PREFETCH_HARNESS_OK dest=$dest ctx=$BUILD_CTX/harness"
}

assemble_ctx() {
  if [ "$DRY_RUN" = 1 ]; then
    echo "CTX $BUILD_CTX/panel <- $ROOT (excluding .panel-build-ctx/.panel-assets)"
    echo "CTX $BUILD_CTX/vendor <- $ROOT/vendor"
    return 0
  fi
  local rel src_count ctx_count
  local -a excl prune
  excl=(--exclude=./.panel-build-ctx --exclude=./.panel-assets)
  prune=( -path ./.panel-build-ctx -o -path ./.panel-assets )
  case "$BUILD_CTX" in
    "$ROOT"/*) rel="${BUILD_CTX#"$ROOT"/}"; excl+=("--exclude=./$rel"); prune+=( -o -path "./$rel" ) ;;
  esac
  case "$ASSETS_DIR" in
    "$ROOT"/*) rel="${ASSETS_DIR#"$ROOT"/}"; if [ "$rel" != ".panel-assets" ]; then excl+=("--exclude=./$rel"); prune+=( -o -path "./$rel" ); fi ;;
  esac
  rm -rf "$BUILD_CTX/panel" "$BUILD_CTX/vendor" || fail 2 "ctx_clean_failed=$BUILD_CTX"
  mkdir -p "$BUILD_CTX/panel" || fail 2 "ctx_mkdir_failed=$BUILD_CTX/panel"
  ( set -o pipefail; tar -C "$ROOT" "${excl[@]}" -cf - . | tar -C "$BUILD_CTX/panel" -xf - ) \
    || fail 2 "ctx_copy_panel_failed root=$ROOT ctx=$BUILD_CTX/panel"
  cp -a "$ROOT/vendor" "$BUILD_CTX/vendor" || fail 2 "ctx_copy_vendor_failed=$ROOT/vendor"
  [ -d "$BUILD_CTX/panel" ] && [ -d "$BUILD_CTX/vendor" ] || fail 2 "ctx_assembly_failed"
  if [ -e "$BUILD_CTX/panel/.panel-build-ctx" ] || [ -e "$BUILD_CTX/panel/.panel-assets" ]; then
    fail 2 "ctx_nested_dirs=1 ctx=$BUILD_CTX/panel"
  fi
  ctx_count="$( cd "$BUILD_CTX/panel" && find . -type f | wc -l | tr -d '[:space:]' )"
  src_count="$( cd "$ROOT" && find . \( "${prune[@]}" \) -prune -o -type f -print | wc -l | tr -d '[:space:]' )"
  [ "$src_count" = "$ctx_count" ] || fail 2 "ctx_file_count_mismatch src=$src_count ctx=$ctx_count"
  echo "PREFETCH_CTX_OK ctx=$BUILD_CTX files=$ctx_count nested=0"
}

lo26_name=""
ipsenav_name=""
if [ "$ONLY" = "lo26" ] || [ "$ONLY" = "all" ] || [ "$ONLY" = "ipsenav" ]; then
  if [ -n "$SUMS_FILE" ]; then
    lo26_name="$(find_asset '^vendor-lo26-v58[.]tar([.]zst)?$')"
    ipsenav_name="$(find_asset '^vendor-ipsenav-v58[.]tar([.]zst)?$')"
  fi
fi

if [ "$ONLY" = "lo26" ] || [ "$ONLY" = "all" ]; then
  [ -n "$lo26_name" ] || { [ "$DRY_RUN" = 1 ] && echo "GET $RELEASE_URL/vendor-lo26-v58.tar.zst (or .tar) -> vendor/lo26" ; [ "$DRY_RUN" = 1 ] || fail 2 "sums_entry_missing=vendor-lo26-v58"; }
  [ -z "$lo26_name" ] || extract_vendor_asset lo26 "$lo26_name"
fi
if [ "$ONLY" = "ipsenav" ] || [ "$ONLY" = "all" ]; then
  [ -n "$ipsenav_name" ] || { [ "$DRY_RUN" = 1 ] && echo "GET $RELEASE_URL/vendor-ipsenav-v58.tar.zst (or .tar) -> vendor/ipsenav" ; [ "$DRY_RUN" = 1 ] || fail 2 "sums_entry_missing=vendor-ipsenav-v58"; }
  [ -z "$ipsenav_name" ] || extract_vendor_asset ipsenav "$ipsenav_name"
fi
if [ "$ONLY" = "harness" ] || [ "$ONLY" = "all" ]; then
  prefetch_harness
fi

if [ "$ONLY" = "all" ]; then
  assemble_ctx
fi

if [ "$KEEP_CACHE" = 0 ] && [ "$DRY_RUN" = 0 ] && [ -d "$ASSETS_DIR" ]; then
  rm -f "$ASSETS_DIR"/vendor-lo26-v58.tar* "$ASSETS_DIR"/vendor-ipsenav-v58.tar* "$ASSETS_DIR/$HARNESS_ASSET" \
    || fail 2 "cache_prune_failed=$ASSETS_DIR"
  echo "PREFETCH_CACHE_PRUNED dir=$ASSETS_DIR"
fi

echo "PREFETCH_OK only=$ONLY lo26=${lo26_name:-none} ipsenav=${ipsenav_name:-none} harness=$HARNESS_ASSET ctx=$BUILD_CTX"
echo "NEXT: docker build -f $BUILD_CTX/panel/Dockerfile.sm75-panel -t sm75-panel:v54-src $BUILD_CTX"
echo "NOTE: local source-baseline build tag is sm75-panel:v54-src (NOT sm75-panel:v58; for the prebuilt v58 image use panel/scripts/load-panel-image-v1.sh, Route B1)."
echo "NOTE: B2 build still needs network for base image, apt python3/pip, pip installs and npm (see README B2 / panel/docs/panel-deploy.md)."
