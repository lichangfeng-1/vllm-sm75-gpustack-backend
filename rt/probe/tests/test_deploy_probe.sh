#!/usr/bin/env bash
# 单测：deploy-probe.sh（sidecar/overlay/check/uninstall/verify-bundle）＋P8 打包＋manifest＋wrapper。
# 全程 PATH 前置 mock docker（不触真实 Docker/GPU/网络）；临时目录 mktemp -d。
# 运行：bash tests/test_deploy_probe.sh （Git Bash 或 Linux bash 均可）
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PROBE_DIR="$(cd "$HERE/.." && pwd)"
DEPLOY="$PROBE_DIR/deploy/deploy-probe.sh"
ENTRY="$PROBE_DIR/deploy/probe-entrypoint.sh"
BUILDMAN="$PROBE_DIR/deploy/build-manifest.sh"
MANIFEST="$PROBE_DIR/manifest.json"
WORK="$(mktemp -d)"
MOCKBIN="$WORK/mockbin"
MOCKSTATE="$WORK/mockstate"
MOCKLOG="$MOCKSTATE/docker.log"
mkdir -p "$MOCKBIN" "$MOCKSTATE"
PASS=0; FAIL=0
OUT=""; RC=0

ok() { echo "PASS | $1"; PASS=$((PASS + 1)); }
bad() { echo "FAIL | $1"; FAIL=$((FAIL + 1)); }
check_rc() {
  local exp="$1" desc="$2"
  if [[ "$RC" == "$exp" ]]; then ok "$desc"; else bad "$desc（rc=$RC 期望=$exp）"; fi
}
has() { # pattern text desc
  if grep -qF -- "$1" <<< "$2"; then ok "$3"; else bad "$3"; fi
}
hasnt() { # pattern text desc
  if grep -qF -- "$1" <<< "$2"; then bad "$3"; else ok "$3"; fi
}
file_has() { if grep -qF -- "$1" "$2" 2>/dev/null; then ok "$3"; else bad "$3"; fi; }
file_hasnt() { if grep -qF -- "$1" "$2" 2>/dev/null; then bad "$3"; else ok "$3"; fi; }

cleanup() {
  rm -rf "$WORK" 2>/dev/null || { sleep 1; rm -rf "$WORK" 2>/dev/null || echo "WARN 临时目录残留: $WORK"; }
}
trap cleanup EXIT

# ---------- mock docker ----------
cat > "$MOCKBIN/docker" <<'MOCKDOCKER_EOF'
#!/usr/bin/env bash
set -u
STATE="${MOCK_DOCKER_STATE:?MOCK_DOCKER_STATE 未设置}"
LOG="${MOCK_DOCKER_LOG:-$STATE/docker.log}"
mkdir -p "$STATE"
touch "$STATE/images.list" "$STATE/containers.list"
printf 'docker %s\n' "$*" >> "$LOG"

safe() { printf '%s' "$1" | tr '/:' '__'; }
kv_get() {
  local f="$1" k="$2" d="${3:-}" line
  if [[ -f "$f" ]]; then
    line="$(grep -E "^${k}=" "$f" | tail -n 1 || true)"
    if [[ -n "$line" ]]; then printf '%s' "${line#*=}"; return 0; fi
  fi
  printf '%s' "$d"
}
inspect_image() {
  local fmt="$1" tag="$2" f
  grep -qxF "$tag" "$STATE/images.list" || return 1
  case "$fmt" in
    *'json .Config.Entrypoint'*) f="$STATE/ep.$(safe "$tag")"; if [[ -f "$f" ]]; then cat "$f"; else printf '["mock-entry"]'; fi ;;
    *'json .Config.Cmd'*) f="$STATE/cmd.$(safe "$tag")"; if [[ -f "$f" ]]; then cat "$f"; else printf 'null'; fi ;;
    *'io.sm75.probe.base'*) f="$STATE/base.$(safe "$tag")"; if [[ -f "$f" ]]; then cat "$f"; else printf '<no value>'; fi ;;
    *) printf 'sha256:mock-%s\n' "$(safe "$tag")" ;;
  esac
  return 0
}
container_line() { awk -F'|' -v n="$1" '$1==n {print; exit}' "$STATE/containers.list" 2>/dev/null; }
inspect_container() {
  local fmt="$1" name="$2" line cname image running managed fp
  line="$(container_line "$name")"
  [[ -n "$line" ]] || return 1
  IFS='|' read -r cname image running managed fp <<< "$line"
  case "$fmt" in
    *io.sm75.probe.managed*) printf '%s\n' "$managed" ;;
    *io.sm75.probe.fp*) printf '%s\n' "$fp" ;;
    *State.Running*) printf '%s\n' "$running" ;;
    *) printf 'mockctr-%s\n' "$name" ;;
  esac
  return 0
}

cmd="${1:-}"; shift || true
case "$cmd" in
  image)
    sub="${1:-}"; shift || true
    if [[ "$sub" == "inspect" ]]; then
      fmt=""; tag=""
      while [[ $# -gt 0 ]]; do
        case "$1" in -f|--format) fmt="${2:-}"; shift 2 ;; *) tag="$1"; shift ;; esac
      done
      inspect_image "$fmt" "$tag"; exit $?
    fi
    exit 0 ;;
  build)
    tag=""; df=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        -t) tag="${2:-}"; shift 2 ;;
        -f) df="${2:-}"; shift 2 ;;
        *) shift ;;
      esac
    done
    if [[ -z "$tag" ]]; then echo "MOCK_BUILD_FAIL no tag" >&2; exit 1; fi
    grep -qxF "$tag" "$STATE/images.list" || printf '%s\n' "$tag" >> "$STATE/images.list"
    if [[ -n "$df" && -f "$df" ]]; then
      base="$(sed -n 's/.*io\.sm75\.probe\.base="\([^"]*\)".*/\1/p' "$df" | head -n 1)"
      if [[ -n "$base" ]]; then printf '%s\n' "$base" > "$STATE/base.$(safe "$tag")"; fi
    fi
    echo "MOCK_BUILD_OK $tag"
    exit 0 ;;
  container)
    sub="${1:-}"; shift || true
    if [[ "$sub" == "inspect" ]]; then
      fmt=""; name=""
      while [[ $# -gt 0 ]]; do
        case "$1" in -f|--format) fmt="${2:-}"; shift 2 ;; *) name="$1"; shift ;; esac
      done
      inspect_container "$fmt" "$name"; exit $?
    fi
    exit 0 ;;
  inspect)
    fmt=""; target=""
    while [[ $# -gt 0 ]]; do
      case "$1" in -f|--format) fmt="${2:-}"; shift 2 ;; *) target="$1"; shift ;; esac
    done
    if [[ -n "$(container_line "$target")" ]]; then inspect_container "$fmt" "$target"; exit $?; fi
    inspect_image "$fmt" "$target"; exit $? ;;
  run)
    args=("$@")
    script=""; image=""; name=""; detach=0; managed=""; fp=""
    i=0
    while [[ $i -lt ${#args[@]} ]]; do
      a="${args[$i]}"
      case "$a" in
        --rm) i=$((i + 1)) ;;
        -d) detach=1; i=$((i + 1)) ;;
        --entrypoint) i=$((i + 2)) ;;
        -c) script="${args[$((i + 1))]:-}"; i=$((i + 2)) ;;
        --name) name="${args[$((i + 1))]:-}"; i=$((i + 2)) ;;
        --label)
          lbl="${args[$((i + 1))]:-}"
          case "$lbl" in
            io.sm75.probe.managed=*) managed="${lbl#*=}" ;;
            io.sm75.probe.fp=*) fp="${lbl#*=}" ;;
          esac
          i=$((i + 2)) ;;
        --restart|--gpus|-e|--network|--env-file) i=$((i + 2)) ;;
        -*) i=$((i + 1)) ;;
        *) image="$a"; i=$((i + 1)) ;;
      esac
    done
    if [[ "$detach" == 1 ]]; then
      grep -qxF "$image" "$STATE/images.list" || { echo "MOCK_RUN_FAIL image missing: $image" >&2; exit 1; }
      awk -F'|' -v n="$name" '$1!=n' "$STATE/containers.list" > "$STATE/containers.list.tmp" || true
      mv "$STATE/containers.list.tmp" "$STATE/containers.list"
      printf '%s|%s|%s|%s|%s\n' "$name" "$image" "true" "$managed" "$fp" >> "$STATE/containers.list"
      echo "mockcontainer-$name"
      exit 0
    fi
    grep -qxF "$image" "$STATE/images.list" || { echo "MOCK_RUN_FAIL image missing: $image" >&2; exit 1; }
    if [[ "$script" == *PSTATED_EXEC* ]]; then
      P="${MOCK_PROBE_DIR:?}"
      core_sha="$(sha256sum "$P/probe_core.py" | awk '{print $1}')"
      sup_sha="$(sha256sum "$P/pstate-supervisor.sh" | awk '{print $1}')"
      pst_sha="$(sha256sum "$P/p8/nvidia-pstated" | awk '{print $1}')"
      if [[ "${MOCK_BAD_SHA:-0}" == 1 ]]; then core_sha="deadbeef0000"; fi
      count="$(find "$P" -type f ! -path '*/__pycache__/*' ! -name '*.pyc' | wc -l | tr -d ' ')"
      echo "PROBE_CORE_SHA=$core_sha"
      echo "SUPERVISOR_SHA=$sup_sha"
      echo "PSTATED_SHA=$pst_sha"
      echo "PROBE_FILE_COUNT=$count"
      echo "PYCACHE_COUNT=0"
      echo "MANIFEST_PRESENT=1"
      echo "PSTATED_EXEC=1"
      echo "SUPERVISOR_EXEC=1"
      echo "ENTRYPOINT_EXEC=1"
      echo "NOTICE_PRESENT=1"
      echo "LICENSE_PRESENT=1"
      echo "SUPERVISOR_SYNTAX=1"
      echo "ENTRYPOINT_SYNTAX=1"
      exit 0
    fi
    if [[ "$script" == *sha256sum* ]]; then
      P="${MOCK_PROBE_DIR:?}"
      printf '%s  /opt/sm75-workbench/probe/probe_core.py\n' "$(sha256sum "$P/probe_core.py" | awk '{print $1}')"
      printf '%s  /opt/sm75-workbench/probe/pstate-supervisor.sh\n' "$(sha256sum "$P/pstate-supervisor.sh" | awk '{print $1}')"
      printf '%s  /usr/local/bin/nvidia-pstated\n' "$(sha256sum "$P/p8/nvidia-pstated" | awk '{print $1}')"
      exit 0
    fi
    exit 0 ;;
  exec)
    cname="${1:-}"; shift || true
    [[ -n "$(container_line "$cname")" ]] || { echo "MOCK_EXEC_FAIL no container $cname" >&2; exit 1; }
    facts="$STATE/container-facts"
    envf="$STATE/container-env"
    echo "PANEL_URL=$(kv_get "$envf" SM75_PANEL_URL "")"
    tok="$(kv_get "$envf" SM75_PANEL_TOKEN "")"
    echo "PANEL_TOKEN_LEN=${#tok}"
    echo "ENGINE_URL=$(kv_get "$envf" SM75_ENGINE_URL "")"
    echo "ENGINE_ADVERTISE_URL=$(kv_get "$envf" SM75_ENGINE_ADVERTISE_URL "")"
    echo "ENGINE_MODEL=$(kv_get "$envf" SM75_ENGINE_MODEL "")"
    echo "ENGINE_ID=$(kv_get "$envf" SM75_ENGINE_ID "")"
    echo "POWER_MODE=$(kv_get "$envf" POWER_MODE "")"
    echo "PSTATE_GPUS=$(kv_get "$envf" PSTATE_GPUS "")"
    echo "P8_STUB=$(kv_get "$envf" SM75_PROBE_P8_STUB "0")"
    echo "PSTATE_DISABLE=$(kv_get "$envf" SM75_PSTATE_DISABLE "0")"
    echo "PROBE_PROCS=$(kv_get "$facts" PROBE_PROCS "1")"
    echo "SUPERVISOR_PROCS=$(kv_get "$facts" SUPERVISOR_PROCS "0")"
    echo "STATE_MODE=$(kv_get "$facts" STATE_MODE "absent")"
    echo "LIB_NVIDIA_API=$(kv_get "$facts" LIB_NVIDIA_API "1")"
    exit 0 ;;
  ps)
    anc=""
    for a in "$@"; do
      case "$a" in ancestor=*) anc="${a#ancestor=}" ;; esac
    done
    [[ -n "$anc" ]] || exit 0
    awk -F'|' -v img="$anc" '$2==img {print $1}' "$STATE/containers.list"
    exit 0 ;;
  rm)
    target=""
    for a in "$@"; do
      case "$a" in -*) ;; *) target="$a" ;; esac
    done
    if [[ -n "$target" ]]; then
      if [[ -z "$(container_line "$target")" ]]; then echo "MOCK_RM_FAIL no container $target" >&2; exit 1; fi
      awk -F'|' -v n="$target" '$1!=n' "$STATE/containers.list" > "$STATE/containers.list.tmp" || true
      mv "$STATE/containers.list.tmp" "$STATE/containers.list"
      echo "$target"
    fi
    exit 0 ;;
  rmi)
    tag=""
    for a in "$@"; do case "$a" in -*) ;; *) tag="$a" ;; esac; done
    if grep -qxF "$tag" "$STATE/images.list"; then
      grep -vxF "$tag" "$STATE/images.list" > "$STATE/images.list.tmp" || true
      mv "$STATE/images.list.tmp" "$STATE/images.list"
      echo "Untagged: $tag"
    else
      echo "MOCK_RMI_FAIL no image $tag" >&2
      exit 1
    fi
    exit 0 ;;
  *) exit 0 ;;
esac
MOCKDOCKER_EOF
chmod +x "$MOCKBIN/docker"

export PATH="$MOCKBIN:$PATH"
export MOCK_DOCKER_STATE="$MOCKSTATE" MOCK_DOCKER_LOG="$MOCKLOG" MOCK_PROBE_DIR="$PROBE_DIR"
export SM75_NVAPI_AUTO_DETECT=0
unset SM75_PANEL_URL SM75_PANEL_TOKEN SM75_PANEL_TOKEN_FILE SM75_ENGINE_URL SM75_ENGINE_ID SM75_ENGINE_MODEL \
  SM75_ENGINE_ADVERTISE_URL SM75_ENGINE_ADVERTISE_HOST SM75_ENGINE_KEY SM75_ENGINE_KEY_FILE SM75_ENGINE_RUNTIME \
  SM75_DEPLOY_DRY_RUN SM75_NVAPI_LIB SM75_PANEL_TOKEN_FILE PSTATE_GPUS PSTATE_HIGH PSTATE_LOW PSTATE_IDLE_TIMEOUT \
  POWER_MODE SM75_PSTATE_DISABLE SM75_PROBE_DISABLE SM75_PROBE_LOG_DIR SM75_PROBE_DIR 2>/dev/null || true

reset_mock() {
  : > "$MOCKLOG"
  : > "$MOCKSTATE/images.list"
  : > "$MOCKSTATE/containers.list"
  rm -f "$MOCKSTATE"/ep.* "$MOCKSTATE"/cmd.* "$MOCKSTATE"/base.* "$MOCKSTATE"/container-facts "$MOCKSTATE"/container-env 2>/dev/null || true
}
run_dep() {
  OUT="$(bash "$DEPLOY" "$@" 2>&1)"
  RC=$?
}

# 清理历史字节码（设计 PYCACHE_DIRS=0 断言）
find "$PROBE_DIR" -type d -name '__pycache__' -prune -exec rm -rf {} + 2>/dev/null || true

echo "== T0 环境 =="
case "$(command -v docker)" in *mockbin*) ok "T0 docker 指向 mockbin" ;; *) bad "T0 docker 指向 mockbin: $(command -v docker)" ;; esac
if command -v python3 >/dev/null 2>&1; then ok "T0 python3 可用"; else bad "T0 python3 可用"; fi
bash -n "$DEPLOY" && ok "T0 deploy-probe.sh bash -n" || bad "T0 deploy-probe.sh bash -n"
bash -n "$ENTRY" && ok "T0 probe-entrypoint.sh bash -n" || bad "T0 probe-entrypoint.sh bash -n"
bash -n "$BUILDMAN" && ok "T0 build-manifest.sh bash -n" || bad "T0 build-manifest.sh bash -n"
bash -n "$PROBE_DIR/pstate-supervisor.sh" && ok "T0 pstate-supervisor.sh bash -n" || bad "T0 pstate-supervisor.sh bash -n"

echo ""
echo "== T1 帮助/参数/退出码 =="
OUT="$(bash "$DEPLOY" --help 2>&1)"; RC=$?
check_rc 0 "T1 --help rc=0"
has "sidecar" "$OUT" "T1 --help 含 sidecar"
has "overlay" "$OUT" "T1 --help 含 overlay"
has "uninstall" "$OUT" "T1 --help 含 uninstall"
has "退出码" "$OUT" "T1 --help 含退出码说明"
OUT="$(bash "$DEPLOY" 2>&1)"; RC=$?
check_rc 2 "T1 无模式 rc=2"
OUT="$(bash "$DEPLOY" bogus 2>&1)"; RC=$?
check_rc 2 "T1 未知模式 rc=2"
OUT="$(bash "$DEPLOY" sidecar --bogus-opt 2>&1)"; RC=$?
check_rc 2 "T1 未知参数 rc=2"
OUT="$(bash "$DEPLOY" sidecar --gpus 2>&1)"; RC=$?
check_rc 2 "T1 选项缺值 rc=2"
OUT="$(bash "$DEPLOY" --version 2>&1)"; RC=$?
check_rc 0 "T1 --version rc=0"
has "package_version=1.1.0-r6c" "$OUT" "T1 --version 含 package_version=1.1.0-r6c"
has "panel_release=panel-v15" "$OUT" "T1 --version 含 panel_release=panel-v15"

echo ""
echo "== T2 P8 资产/manifest/离线包 =="
CORE_ACT="$(sha256sum "$PROBE_DIR/probe_core.py" | awk '{print $1}')"
SUP_ACT="$(sha256sum "$PROBE_DIR/pstate-supervisor.sh" | awk '{print $1}')"
PST_ACT="$(sha256sum "$PROBE_DIR/p8/nvidia-pstated" | awk '{print $1}')"
PST_SIZE="$(stat -c '%s' "$PROBE_DIR/p8/nvidia-pstated")"
[[ "$CORE_ACT" == "8c4585e212c73106452fb36d285eede36ecb8599c3d9e0bfd7be7d3e825e5a32" ]] && ok "T2 probe_core.py sha=1.1.0 钉值（8c4585e2…）" || bad "T2 probe_core.py sha 变化：$CORE_ACT"
[[ "$PST_ACT" == "4bf5b5eba202c65f5955e2981d184b4b4baa833d1d5df36b062445d736d1eda6" ]] && ok "T2 p8/nvidia-pstated sha = 4bf5b5eb…（v1.0.9）" || bad "T2 p8/nvidia-pstated sha=$PST_ACT"
[[ "$PST_SIZE" == "26472" ]] && ok "T2 p8/nvidia-pstated 大小 26472" || bad "T2 p8/nvidia-pstated 大小=$PST_SIZE"
[[ -f "$PROBE_DIR/p8/NOTICE" && -f "$PROBE_DIR/p8/nvidia-pstated.NOTICE" && -f "$PROBE_DIR/p8/LICENSE-GPL-3.0.txt" && -f "$PROBE_DIR/p8/env.p8.example" ]] && ok "T2 p8/ NOTICE/NOTICE/GPL/env 模板齐" || bad "T2 p8/ 附件缺件"
file_has "GPL-3.0-only" "$PROBE_DIR/p8/nvidia-pstated.NOTICE" "T2 NOTICE 标注 GPL-3.0-only"
file_has "GNU GENERAL PUBLIC LICENSE" "$PROBE_DIR/p8/LICENSE-GPL-3.0.txt" "T2 LICENSE-GPL-3.0.txt 为 GPL-3 全文"
file_has "POWER_MODE=pstate" "$PROBE_DIR/p8/env.p8.example" "T2 env.p8.example 含 POWER_MODE=pstate"
file_has "SM75_PROBE_PSTATE_STATE_FILE=/tmp/pstate-state.json" "$PROBE_DIR/p8/env.p8.example" "T2 env 模板与探针默认 state 路径一致"
f_meta="$(python3 - "$MANIFEST" <<'PY'
import json, sys
m = json.load(open(sys.argv[1], encoding="utf-8"))
print("|".join([
    m.get("schema", ""),
    m.get("probe_version", ""),
    m.get("package_version", ""),
    m.get("protocol", ""),
    m.get("panel_release", ""),
    m.get("probe_core_sha256", ""),
    (m.get("p8") or {}).get("supervisor_sha256", ""),
    ((m.get("p8") or {}).get("nvidia_pstated") or {}).get("sha256", ""),
    ((m.get("p8") or {}).get("nvidia_pstated") or {}).get("version", ""),
    ((m.get("p8") or {}).get("nvidia_pstated") or {}).get("license", ""),
    str(len(m.get("files") or [])),
]))
PY
)"
IFS='|' read -r M_SCHEMA M_PV M_PKG M_PROTO M_REL M_CORE M_SUP M_PST M_PSTV M_PSTL M_NFILES <<< "$f_meta"
[[ "$M_SCHEMA" == "sm75.probe.bundle.v1" ]] && ok "T2 manifest schema=sm75.probe.bundle.v1" || bad "T2 manifest schema=$M_SCHEMA"
[[ "$M_PV" == "1.1.0" && "$M_PKG" == "1.1.0-r6c" ]] && ok "T2 manifest 版本 probe=1.1.0 package=1.1.0-r6c" || bad "T2 manifest 版本 $M_PV/$M_PKG"
[[ "$M_PROTO" == "sm75.probe.v1" && "$M_REL" == "panel-v15" ]] && ok "T2 manifest protocol/panel_release 正确" || bad "T2 manifest protocol=$M_PROTO rel=$M_REL"
[[ "$M_CORE" == "$CORE_ACT" ]] && ok "T2 manifest probe_core_sha256 == 实际文件" || bad "T2 manifest probe_core_sha256 失配"
[[ "$M_SUP" == "$SUP_ACT" ]] && ok "T2 manifest supervisor_sha256 == 实际文件" || bad "T2 manifest supervisor_sha256 失配"
[[ "$M_PST" == "$PST_ACT" && "$M_PSTV" == "1.0.9" && "$M_PSTL" == "GPL-3.0-only" ]] && ok "T2 manifest p8.nvidia_pstated 版本/许可/sha 一致" || bad "T2 manifest p8 字段失配"
actual_files="$(cd "$PROBE_DIR" && find . -type f ! -path './manifest.json' ! -path '*/__pycache__/*' ! -name '*.pyc' | wc -l | tr -d ' ')"
[[ "$M_NFILES" == "$actual_files" ]] && ok "T2 manifest files 数（$M_NFILES）== 实际文件数" || bad "T2 manifest files 数=$M_NFILES 实际=$actual_files"
MAN_BEFORE="$(sha256sum "$MANIFEST" | awk '{print $1}')"
OUT="$(bash "$BUILDMAN" --check 2>&1)"; RC=$?
check_rc 0 "T2 build-manifest --check rc=0"
has "MANIFEST_CHECK_PASS" "$OUT" "T2 build-manifest --check 输出 PASS"
OUT="$(bash "$BUILDMAN" 2>&1)"; RC=$?
check_rc 0 "T2 build-manifest 重跑 rc=0"
has "manifest.json unchanged" "$OUT" "T2 build-manifest 幂等（unchanged）"
MAN_AFTER="$(sha256sum "$MANIFEST" | awk '{print $1}')"
[[ "$MAN_BEFORE" == "$MAN_AFTER" ]] && ok "T2 manifest 重跑前后逐字节一致" || bad "T2 manifest 重跑后变化"
run_dep verify-bundle
check_rc 0 "T2 verify-bundle rc=0"
has "BUNDLE_VERIFY_PASS" "$OUT" "T2 verify-bundle 输出 BUNDLE_VERIFY_PASS"
TAMPER="$WORK/tamper"
mkdir -p "$TAMPER"
cp -R "$PROBE_DIR"/. "$TAMPER/"
printf '\n# tamper\n' >> "$TAMPER/probe_core.py"
OUT="$(bash "$DEPLOY" verify-bundle --bundle "$TAMPER" 2>&1)"; RC=$?
check_rc 3 "T2 verify-bundle 篡改副本 rc=3"
has "BUNDLE_VERIFY_FAIL" "$OUT" "T2 verify-bundle 篡改判 FAIL"
has "probe_core.py" "$OUT" "T2 verify-bundle 指出 probe_core.py"
run_dep check --bundle "$PROBE_DIR"
check_rc 0 "T2 check --bundle rc=0"
has "CHECK_PASS" "$OUT" "T2 check --bundle 输出 CHECK_PASS"

echo ""
echo "== T3 overlay =="
reset_mock
OV_DRY="$WORK/ov-dry"
OUT="$(bash "$DEPLOY" overlay --image mock-engine:v1 --tag mock-ov:probe --workdir "$OV_DRY" \
  --panel-token "TOKEN_OV_SECRET" --engine-key "KEY_OV_SECRET" \
  --advertise-url http://10.0.0.5:8000 --dry-run 2>&1)"; RC=$?
check_rc 0 "T3 overlay --dry-run rc=0"
if [[ ! -e "$OV_DRY" ]]; then ok "T3 overlay dry-run 不创建 workdir"; else bad "T3 overlay dry-run 创建了 workdir"; fi
if [[ ! -s "$MOCKLOG" ]]; then ok "T3 overlay dry-run 不调用 docker"; else bad "T3 overlay dry-run 调用了 docker"; fi
has 'FROM ${BASE_ENGINE}' "$OUT" "T3 overlay dry-run 输出 FROM \${BASE_ENGINE}"
has "COPY probe/ /opt/sm75-workbench/probe/" "$OUT" "T3 overlay dry-run 输出 COPY probe/"
has "COPY probe/p8/nvidia-pstated /usr/local/bin/nvidia-pstated" "$OUT" "T3 overlay dry-run 输出 COPY p8 二进制"
has "probe-entrypoint.sh" "$OUT" "T3 overlay dry-run 输出 wrapper 入口"
has "8c4585e212c73106452fb36d285eede36ecb8599c3d9e0bfd7be7d3e825e5a32" "$OUT" "T3 overlay dry-run 含 probe_core sha 断言"
has "4bf5b5eba202c65f5955e2981d184b4b4baa833d1d5df36b062445d736d1eda6" "$OUT" "T3 overlay dry-run 含 pstated sha 断言"
has "libnvidia-api.so.1" "$OUT" "T3 overlay dry-run 提示 libnvidia-api 缺失告警"
has "WARN" "$OUT" "T3 overlay libnvidia-api 缺失为 WARN 不失败"
hasnt "TOKEN_OV_SECRET" "$OUT" "T3 overlay dry-run 输出不泄 token"
hasnt "KEY_OV_SECRET" "$OUT" "T3 overlay dry-run 输出不泄 engine key"
OUT="$(bash "$DEPLOY" overlay --image mock-engine:v1 --workdir "$WORK/ov-default-tag" --dry-run 2>&1)"; RC=$?
check_rc 0 "T3 overlay dry-run（默认 tag）rc=0"
has "mock-engine:v1-probe-1.1.0" "$OUT" "T3 overlay 默认 tag=<image>-probe-1.1.0"

OUT="$(bash "$DEPLOY" overlay --dry-run 2>&1)"; RC=$?
check_rc 2 "T3 overlay 缺 --image rc=2"

reset_mock
printf 'mock-engine:v1\n' >> "$MOCKSTATE/images.list"
printf '["mock-engine-entrypoint","--flag"]\n' > "$MOCKSTATE/ep.mock-engine_v1"
printf '["--model","/models/m","--port","8000"]\n' > "$MOCKSTATE/cmd.mock-engine_v1"
OV_REAL="$WORK/ov-real"
OUT="$(bash "$DEPLOY" overlay --image mock-engine:v1 --tag mock-ov:probe --workdir "$OV_REAL" \
  --panel-token "TOKEN_OV_SECRET" --engine-url http://127.0.0.1:8000 \
  --advertise-url http://10.0.0.5:8000 2>&1)"; RC=$?
check_rc 0 "T3 overlay 实跑（mock）rc=0"
[[ -f "$OV_REAL/Dockerfile.overlay" ]] && ok "T3 生成 Dockerfile.overlay" || bad "T3 缺 Dockerfile.overlay"
file_has 'FROM ${BASE_ENGINE}' "$OV_REAL/Dockerfile.overlay" "T3 Dockerfile 含 FROM"
file_has "COPY probe/p8/nvidia-pstated /usr/local/bin/nvidia-pstated" "$OV_REAL/Dockerfile.overlay" "T3 Dockerfile 含 p8 COPY"
file_has "ENTRYPOINT [\"/opt/sm75-workbench/probe/deploy/probe-entrypoint.sh\"]" "$OV_REAL/Dockerfile.overlay" "T3 Dockerfile ENTRYPOINT=wrapper"
file_has 'io.sm75.probe.base="mock-engine:v1"' "$OV_REAL/Dockerfile.overlay" "T3 Dockerfile LABEL base"
file_has 'io.sm75.probe.package="1.1.0-r6c"' "$OV_REAL/Dockerfile.overlay" "T3 Dockerfile LABEL package"
file_has "$SUP_ACT" "$OV_REAL/Dockerfile.overlay" "T3 Dockerfile 含 supervisor sha 断言"
file_has '"Entrypoint":["mock-engine-entrypoint","--flag"]' "$OV_REAL/orig-exec.json" "T3 orig-exec.json 写入原 Entrypoint"
file_has '"Cmd":["--model","/models/m","--port","8000"]' "$OV_REAL/orig-exec.json" "T3 orig-exec.json 写入原 Cmd"
[[ -f "$OV_REAL/probe/deploy/probe-entrypoint.sh" ]] && ok "T3 workdir/probe 含 wrapper" || bad "T3 workdir/probe 缺 wrapper"
if [[ ! -d "$OV_REAL/probe/__pycache__" ]]; then ok "T3 workdir/probe 无 __pycache__"; else bad "T3 workdir/probe 含 __pycache__"; fi
file_has "SM75_PANEL_TOKEN=<与面板 SM75_PROBE_TOKEN 同值>" "$OV_REAL/env.gpustack-row.example" "T3 env 示例含 token 占位"
file_hasnt "TOKEN_OV_SECRET" "$OV_REAL/env.gpustack-row.example" "T3 env 示例不写真实 token"
has "构建后 sha 复核 PASS" "$OUT" "T3 构建后 sha 复核 PASS"
grep -qxF "mock-ov:probe" "$MOCKSTATE/images.list" && ok "T3 mock 记录新镜像 tag" || bad "T3 mock 未记录新 tag"
hasnt "TOKEN_OV_SECRET" "$OUT" "T3 overlay 实跑输出不泄 token"
hasnt "TOKEN_OV_SECRET" "$(cat "$MOCKLOG" 2>/dev/null)" "T3 overlay docker 日志不泄 token"

reset_mock
printf 'mock-engine:v1\n' >> "$MOCKSTATE/images.list"
LIB="$WORK/libnvidia-api.so.1"
printf 'fake-nvapi\n' > "$LIB"
OV_NV="$WORK/ov-nvapi"
OUT="$(bash "$DEPLOY" overlay --image mock-engine:v1 --tag mock-ov:nv --workdir "$OV_NV" \
  --nvapi-lib "$LIB" --engine-url http://127.0.0.1:8000 2>&1)"; RC=$?
check_rc 0 "T3 overlay --nvapi-lib rc=0"
file_has "COPY libnvidia-api.so.1 /usr/local/nvidia/lib64/libnvidia-api.so.1" "$OV_NV/Dockerfile.overlay" "T3 指定 nvapi 时 Dockerfile COPY lib"
file_has 'io.sm75.p8.nvapi="present"' "$OV_NV/Dockerfile.overlay" "T3 LABEL nvapi=present"
file_has "/etc/ld.so.conf.d/sm75-nvidia-lib64.conf" "$OV_NV/Dockerfile.overlay" "T3 Dockerfile 写 ld.so.conf"
[[ -f "$OV_NV/libnvidia-api.so.1" ]] && ok "T3 workdir 含 libnvidia-api.so.1" || bad "T3 workdir 缺 libnvidia-api.so.1"

reset_mock
printf 'mock-engine:v1\n' >> "$MOCKSTATE/images.list"
printf 'mock-ov:exists\n' >> "$MOCKSTATE/images.list"
OV_EX="$WORK/ov-exists"
OUT="$(bash "$DEPLOY" overlay --image mock-engine:v1 --tag mock-ov:exists --workdir "$OV_EX" 2>&1)"; RC=$?
check_rc 3 "T3 overlay 目标 tag 已存在 rc=3"
has "不覆盖" "$OUT" "T3 现有 tag 输出不覆盖提示"
if grep -q "^docker build" "$MOCKLOG"; then bad "T3 现有 tag 仍触发 build"; else ok "T3 现有 tag 未触发 build"; fi
run_dep overlay --image mock-engine:v1 --tag t --workdir "$WORK/ov-err" --nvapi-lib "$WORK/no-such-lib" --dry-run
check_rc 2 "T3 --nvapi-lib 不存在 rc=2"

echo ""
echo "== T4 sidecar =="
reset_mock
SC_DRY="$WORK/sc-dry"
OUT="$(bash "$DEPLOY" sidecar --workdir "$SC_DRY" \
  --panel-url http://panel.example:1615/api/engine/v1/report \
  --panel-token "TOKEN_SC_SECRET" --engine-key "KEY_SC_SECRET" \
  --engine-url http://127.0.0.1:8000 --engine-model m1 --engine-id eng1 \
  --advertise-url http://10.0.0.5:8000 --print-compose --dry-run 2>&1)"; RC=$?
check_rc 0 "T4 sidecar --dry-run rc=0"
if [[ ! -e "$SC_DRY" ]]; then ok "T4 sidecar dry-run 不建 workdir"; else bad "T4 sidecar dry-run 建了 workdir"; fi
if [[ ! -s "$MOCKLOG" ]]; then ok "T4 sidecar dry-run 不调 docker"; else bad "T4 sidecar dry-run 调了 docker"; fi
has "FROM python:3.12-slim-bookworm" "$OUT" "T4 dry-run Dockerfile FROM python slim"
has "COPY probe/ /opt/sm75-workbench/probe/" "$OUT" "T4 dry-run Dockerfile COPY probe/"
has "HEALTHCHECK" "$OUT" "T4 dry-run Dockerfile HEALTHCHECK"
has '"--sidecar"' "$OUT" "T4 dry-run Dockerfile ENTRYPOINT --sidecar"
has "P8：默认关闭" "$OUT" "T4 sidecar 默认 P8 关闭提示"
has "SM75_PANEL_TOKEN=<redacted len=" "$OUT" "T4 dry-run token 打码为 redacted len"
has "SM75_ENGINE_KEY=<redacted len=" "$OUT" "T4 dry-run engine key 打码"
has "SM75_PSTATE_DISABLE=1" "$OUT" "T4 P8 默认关闭写 SM75_PSTATE_DISABLE=1"
hasnt "POWER_MODE=pstate" "$OUT" "T4 P8 默认不启（无 POWER_MODE=pstate）"
hasnt "TOKEN_SC_SECRET" "$OUT" "T4 dry-run 不泄 token"
hasnt "KEY_SC_SECRET" "$OUT" "T4 dry-run 不泄 engine key"
has "container_name: sm75-probe" "$OUT" "T4 --print-compose 含 container_name"
has "network_mode: host" "$OUT" "T4 --print-compose 含 network_mode host"
has "env_file:" "$OUT" "T4 --print-compose 含 env_file"

OUT="$(bash "$DEPLOY" sidecar --workdir "$WORK/sc-dry-p8" --panel-url http://p:1615/api/engine/v1/report --with-p8 experimental --dry-run 2>&1)"; RC=$?
check_rc 0 "T4 sidecar --with-p8 experimental dry-run rc=0"
has "experimental" "$OUT" "T4 experimental 输出实验性提示"
has "WARN" "$OUT" "T4 experimental 输出风险 WARN"
has "POWER_MODE=pstate" "$OUT" "T4 experimental env 含 POWER_MODE=pstate"
has "PSTATE_GPUS=0,1,2,3" "$OUT" "T4 experimental env 含默认 PSTATE_GPUS"
run_dep sidecar --with-p8 bogus --dry-run
check_rc 2 "T4 --with-p8 非法值 rc=2"

reset_mock
SC_REAL="$WORK/sc-real"
TOKFILE="$WORK/panel-token.txt"
printf 'FILE_TOKEN_SECRET_9\n' > "$TOKFILE"
KEYFILE="$WORK/engine-key.txt"
printf 'FILE_KEY_SECRET_9\n' > "$KEYFILE"
TOK_LEN="$(printf '%s' 'FILE_TOKEN_SECRET_9' | wc -c | tr -d ' ')"
SC_ARGS=(sidecar --workdir "$SC_REAL" --panel-url http://panel.example:1615/api/engine/v1/report
  --panel-token-file "$TOKFILE" --engine-key-file "$KEYFILE"
  --engine-url http://127.0.0.1:8000 --engine-model m1 --engine-id eng1
  --advertise-url http://10.0.0.5:8000 --print-compose)
OUT="$(bash "$DEPLOY" "${SC_ARGS[@]}" 2>&1)"; RC=$?
check_rc 0 "T4 sidecar 实跑（mock）rc=0"
[[ -f "$SC_REAL/probe.env" ]] && ok "T4 生成 probe.env" || bad "T4 缺 probe.env"
[[ -f "$SC_REAL/Dockerfile.probe-sidecar" ]] && ok "T4 生成 Dockerfile.probe-sidecar" || bad "T4 缺 Dockerfile.probe-sidecar"
if [[ ! -d "$SC_REAL/probe/__pycache__" ]]; then ok "T4 workdir/probe 无 __pycache__"; else bad "T4 workdir/probe 含 __pycache__"; fi
file_has "SM75_PANEL_TOKEN=FILE_TOKEN_SECRET_9" "$SC_REAL/probe.env" "T4 probe.env 写入 token（供 --env-file）"
file_has "SM75_ENGINE_KEY=FILE_KEY_SECRET_9" "$SC_REAL/probe.env" "T4 probe.env 写入 engine key"
file_has "SM75_PANEL_URL=http://panel.example:1615/api/engine/v1/report" "$SC_REAL/probe.env" "T4 probe.env 含 SM75_PANEL_URL"
file_has "SM75_ENGINE_ID=eng1" "$SC_REAL/probe.env" "T4 probe.env 含 SM75_ENGINE_ID"
file_has "SM75_ENGINE_URL=http://127.0.0.1:8000" "$SC_REAL/probe.env" "T4 probe.env 含 SM75_ENGINE_URL"
file_has "SM75_ENGINE_ADVERTISE_URL=http://10.0.0.5:8000" "$SC_REAL/probe.env" "T4 probe.env 含 SM75_ENGINE_ADVERTISE_URL"
file_has "SM75_ENGINE_MODEL=m1" "$SC_REAL/probe.env" "T4 probe.env 含 SM75_ENGINE_MODEL"
file_has "SM75_PROBE_P8_STUB=0" "$SC_REAL/probe.env" "T4 probe.env 含 SM75_PROBE_P8_STUB=0"
file_has "SM75_PSTATE_DISABLE=1" "$SC_REAL/probe.env" "T4 probe.env 默认 P8 关闭标记"
if [[ "$(stat -c '%a' "$SC_REAL/probe.env" 2>/dev/null)" == "600" ]]; then
  ok "T4 probe.env 权限 600"
elif [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* || "$(uname -s)" == CYGWIN* ]] && grep -qF 'chmod 600 "$env_path"' "$DEPLOY"; then
  ok "T4 probe.env chmod 600 已调用（Windows 模拟层不保留 mode：$(stat -c '%a' "$SC_REAL/probe.env" 2>/dev/null)）"
else
  bad "T4 probe.env 权限=$(stat -c '%a' "$SC_REAL/probe.env" 2>/dev/null)"
fi
if grep -q "^docker run -d" "$MOCKLOG" && grep -q -- "--env-file $SC_REAL/probe.env" "$MOCKLOG"; then ok "T4 docker run 使用 --env-file（token 不进 argv）"; else bad "T4 docker run 未用 --env-file"; fi
hasnt "FILE_TOKEN_SECRET_9" "$(cat "$MOCKLOG" 2>/dev/null)" "T4 docker 日志不泄 token"
hasnt "FILE_KEY_SECRET_9" "$(cat "$MOCKLOG" 2>/dev/null)" "T4 docker 日志不泄 engine key"
hasnt "FILE_TOKEN_SECRET_9" "$OUT" "T4 sidecar 输出不泄 token"
hasnt "FILE_KEY_SECRET_9" "$OUT" "T4 sidecar 输出不泄 engine key"
has "token=set(len=$TOK_LEN)" "$OUT" "T4 输出 token 摘要 set(len=N)"
has "hasKey=true" "$OUT" "T4 输出 hasKey=true"
has "container_name: sm75-probe" "$OUT" "T4 实跑 --print-compose 含 container_name"
if [[ -f "$SC_REAL/.sm75-probe-deploy" ]]; then ok "T4 workdir 含 .sm75-probe-deploy 标记"; else bad "T4 workdir 缺标记"; fi

OUT="$(bash "$DEPLOY" "${SC_ARGS[@]}" 2>&1)"; RC=$?
check_rc 0 "T4 sidecar 重跑 rc=0"
has "[SKIP] running" "$OUT" "T4 sidecar 重跑幂等 [SKIP] running"
RUNS="$(grep -c "^docker run -d" "$MOCKLOG" 2>/dev/null || true)"
[[ "$RUNS" == "1" ]] && ok "T4 重跑未再次 docker run（count=1）" || bad "T4 重跑 docker run count=$RUNS"

SC_ARGS2=("${SC_ARGS[@]}" --engine-model m2)
OUT="$(bash "$DEPLOY" "${SC_ARGS2[@]}" 2>&1)"; RC=$?
check_rc 3 "T4 同名容器参数变化未 --recreate rc=3"
has "--recreate" "$OUT" "T4 参数变化提示 --recreate"
OUT="$(bash "$DEPLOY" "${SC_ARGS2[@]}" --recreate 2>&1)"; RC=$?
check_rc 0 "T4 --recreate 重建 rc=0"
has "已删除旧容器" "$OUT" "T4 --recreate 输出删除旧容器"
RUNS2="$(grep -c "^docker run -d" "$MOCKLOG" 2>/dev/null || true)"
[[ "$RUNS2" == "2" ]] && ok "T4 --recreate 后第二次 docker run（count=2）" || bad "T4 --recreate docker run count=$RUNS2"

reset_mock
printf 'sm75-probe-p8|placeholder|false||\n' >> "$MOCKSTATE/containers.list"
SC_P8="$WORK/sc-p8-real"
OUT="$(bash "$DEPLOY" sidecar --name sm75-probe-p8 --with-p8 experimental --workdir "$SC_P8" \
  --panel-url http://p:1615/api/engine/v1/report --panel-token-file "$TOKFILE" \
  --engine-url http://127.0.0.1:8000 2>&1)"; RC=$?
check_rc 3 "T4 非受管同名容器拒绝覆盖 rc=3"
has "不是本脚本创建" "$OUT" "T4 非受管容器拒绝提示"
reset_mock
OUT="$(bash "$DEPLOY" sidecar --name sm75-probe-p8 --with-p8 experimental --workdir "$SC_P8" \
  --panel-url http://p:1615/api/engine/v1/report --panel-token-file "$TOKFILE" \
  --engine-url http://127.0.0.1:8000 2>&1)"; RC=$?
check_rc 0 "T4 sidecar --with-p8 experimental 实跑 rc=0"
file_has "POWER_MODE=pstate" "$SC_P8/probe.env" "T4 experimental probe.env 含 POWER_MODE=pstate"
file_has "PSTATE_GPUS=0,1,2,3" "$SC_P8/probe.env" "T4 experimental probe.env 含 PSTATE_GPUS"
has "WARN" "$OUT" "T4 experimental 实跑输出 WARN"

echo ""
echo "== T5 check =="
reset_mock
run_dep check
check_rc 2 "T5 check 无目标 rc=2"
run_dep check --image a --container b
check_rc 2 "T5 check 多目标 rc=2"

reset_mock
printf 'mock-ov:probe\n' >> "$MOCKSTATE/images.list"
OUT="$(bash "$DEPLOY" check --image mock-ov:probe 2>&1)"; RC=$?
check_rc 0 "T5 check --image rc=0"
has "CHECK_PASS 13/13" "$OUT" "T5 check --image 13/13 PASS"
has "[PASS] /usr/local/bin/nvidia-pstated sha = manifest" "$OUT" "T5 check --image 校验 pstated sha"
has "[PASS] probe/ 文件数 = manifest files+1" "$OUT" "T5 check --image 校验文件数"
has "[PASS] __pycache__/*.pyc = 0" "$OUT" "T5 check --image 校验 pycache=0"

reset_mock
printf 'mock-ov:probe\n' >> "$MOCKSTATE/images.list"
OUT="$(MOCK_BAD_SHA=1 bash "$DEPLOY" check --image mock-ov:probe 2>&1)"; RC=$?
check_rc 1 "T5 check --image sha 失配 rc=1"
has "CHECK_FAIL" "$OUT" "T5 check --image 失配输出 CHECK_FAIL"
has "[FAIL] probe_core.py sha = manifest" "$OUT" "T5 check --image 指出 probe_core.py 失配"

reset_mock
printf 'mock-ov:probe\n' >> "$MOCKSTATE/images.list"
OUT="$(bash "$DEPLOY" check --image mock-ov:probe --json 2>&1)"; RC=$?
check_rc 0 "T5 check --image --json rc=0"
if python3 - "$OUT" <<'PY'
import json, sys
try:
    data = json.loads(sys.argv[1])
except Exception:
    sys.exit(1)
sys.exit(0 if data.get("ok") is True and data.get("pass") == 13 and data.get("fail") == 0 else 1)
PY
then ok "T5 check --json 为合法 JSON（ok=true pass=13）"; else bad "T5 check --json 解析/字段不符"; fi

reset_mock
printf 'mock-ov:probe\n' >> "$MOCKSTATE/images.list"
OUT="$(MOCK_BAD_SHA=1 bash "$DEPLOY" check --image mock-ov:probe --json 2>&1)"; RC=$?
check_rc 1 "T5 check --image --json 失配 rc=1"
if python3 - "$OUT" <<'PY'
import json, sys
try:
    data = json.loads(sys.argv[1])
except Exception:
    sys.exit(1)
sys.exit(0 if data.get("ok") is False and data.get("fail") >= 1 else 1)
PY
then ok "T5 check --json 失配 ok=false"; else bad "T5 check --json 失配字段不符"; fi

reset_mock
printf 'probe1|img|true|1|fp\n' >> "$MOCKSTATE/containers.list"
CONTAINER_TOK="CONTAINER_TOKEN_SECRET"
cat > "$MOCKSTATE/container-env" <<EOF
SM75_PANEL_URL=http://panel:1615/api/engine/v1/report
SM75_PANEL_TOKEN=$CONTAINER_TOK
SM75_ENGINE_URL=http://127.0.0.1:8000
SM75_ENGINE_MODEL=m1
SM75_PROBE_P8_STUB=0
SM75_PSTATE_DISABLE=1
EOF
cat > "$MOCKSTATE/container-facts" <<'EOF'
PROBE_PROCS=1
SUPERVISOR_PROCS=0
STATE_MODE=absent
LIB_NVIDIA_API=1
EOF
OUT="$(bash "$DEPLOY" check --container probe1 2>&1)"; RC=$?
check_rc 0 "T5 check --container rc=0"
has "CHECK_PASS" "$OUT" "T5 check --container 输出 CHECK_PASS"
has "SM75_PANEL_TOKEN=set(len=${#CONTAINER_TOK})" "$OUT" "T5 check --container 输出 token=set(len=N)"
hasnt "$CONTAINER_TOK" "$OUT" "T5 check --container 不泄 token"
has "[WARN]" "$OUT" "T5 check --container 输出 WARN"
has "SM75_ENGINE_ADVERTISE_URL 缺失" "$OUT" "T5 check --container WARN advertise 缺失"
has "[PASS] 探针进程运行" "$OUT" "T5 check --container 判定探针进程运行"

cat > "$MOCKSTATE/container-env" <<EOF
SM75_PANEL_URL=http://panel:1615/api/engine/v1/report
SM75_PANEL_TOKEN=$CONTAINER_TOK
SM75_ENGINE_URL=http://127.0.0.1:8000
SM75_ENGINE_ADVERTISE_URL=http://10.0.0.5:8000
POWER_MODE=pstate
PSTATE_GPUS=
SM75_PROBE_P8_STUB=0
EOF
cat > "$MOCKSTATE/container-facts" <<'EOF'
PROBE_PROCS=0
SUPERVISOR_PROCS=0
STATE_MODE=absent
LIB_NVIDIA_API=0
EOF
OUT="$(bash "$DEPLOY" check --container probe1 2>&1)"; RC=$?
check_rc 1 "T5 check --container 探针进程缺失 rc=1"
has "CHECK_FAIL" "$OUT" "T5 check --container 缺失输出 CHECK_FAIL"
has "[FAIL] 探针进程运行" "$OUT" "T5 check --container 指出探针进程缺失"
has "libnvidia-api.so.1 缺失" "$OUT" "T5 check --container WARN libnvidia-api 缺失"
has "PSTATE_GPUS 为空" "$OUT" "T5 check --container WARN PSTATE_GPUS 为空"

OUT="$(bash "$DEPLOY" check --container probe1 --json 2>&1)"; RC=$?
check_rc 1 "T5 check --container --json 失配 rc=1"
if python3 - "$OUT" <<'PY'
import json, sys
try:
    data = json.loads(sys.argv[1])
except Exception:
    sys.exit(1)
sys.exit(0 if data.get("ok") is False and data.get("fail") == 1 and data.get("warn", 0) >= 2 else 1)
PY
then ok "T5 check --container --json 字段（ok=false fail=1）"; else bad "T5 check --container --json 字段不符"; fi

run_dep check --container no-such-container
check_rc 3 "T5 check --container 不存在 rc=3"
run_dep check --image no-such-image
check_rc 3 "T5 check --image 不存在 rc=3"

echo ""
echo "== T6 uninstall =="
reset_mock
OUT="$(bash "$DEPLOY" uninstall --name nope 2>&1)"; RC=$?
check_rc 0 "T6 uninstall 不存在容器 rc=0"
has "not present" "$OUT" "T6 uninstall 不存在输出 not present"

reset_mock
printf 'sm75-probe|img|true|1|fp\n' >> "$MOCKSTATE/containers.list"
OUT="$(bash "$DEPLOY" uninstall 2>&1)"; RC=$?
check_rc 0 "T6 uninstall 默认 sm75-probe rc=0"
has "已删除容器 sm75-probe" "$OUT" "T6 uninstall 输出已删除容器"
if grep -q "^sm75-probe|" "$MOCKSTATE/containers.list" 2>/dev/null; then bad "T6 uninstall 后容器仍在"; else ok "T6 uninstall 后容器已移除"; fi

reset_mock
printf 'keep|img|true||\n' >> "$MOCKSTATE/containers.list"
OUT="$(bash "$DEPLOY" uninstall --name keep 2>&1)"; RC=$?
check_rc 3 "T6 uninstall 非受管容器拒绝 rc=3"
if grep -q "^keep|" "$MOCKSTATE/containers.list" 2>/dev/null; then ok "T6 非受管容器未删除"; else bad "T6 非受管容器被删"; fi

reset_mock
printf 'mock-ov:probe\n' >> "$MOCKSTATE/images.list"
printf 'mock-engine:v1\n' > "$MOCKSTATE/base.mock-ov_probe"
OUT="$(bash "$DEPLOY" uninstall --remove-image mock-ov:probe 2>&1)"; RC=$?
check_rc 0 "T6 uninstall --remove-image 无引用 rc=0"
has "回退 base 镜像：mock-engine:v1" "$OUT" "T6 uninstall 输出回退 base"
if grep -qxF "mock-ov:probe" "$MOCKSTATE/images.list"; then bad "T6 镜像未被删除"; else ok "T6 镜像已删除"; fi

reset_mock
printf 'mock-ov:probe\n' >> "$MOCKSTATE/images.list"
printf 'c1|mock-ov:probe|true|1|fp\n' >> "$MOCKSTATE/containers.list"
OUT="$(bash "$DEPLOY" uninstall --remove-image mock-ov:probe 2>&1)"; RC=$?
check_rc 3 "T6 uninstall --remove-image 被引用 rc=3"
has "仍被容器引用" "$OUT" "T6 uninstall 被引用提示"
if grep -qxF "mock-ov:probe" "$MOCKSTATE/images.list"; then ok "T6 被引用镜像仍保留"; else bad "T6 被引用镜像被删"; fi

reset_mock
printf 'sm75-probe|img|true|1|fp\n' >> "$MOCKSTATE/containers.list"
OUT="$(bash "$DEPLOY" uninstall --name sm75-probe --clean-workdir --workdir "$SC_REAL" --dry-run 2>&1)"; RC=$?
check_rc 0 "T6 uninstall --dry-run rc=0"
has "[dry-run]" "$OUT" "T6 uninstall --dry-run 输出预览"
if [[ ! -s "$MOCKLOG" ]]; then ok "T6 uninstall --dry-run 不调 docker"; else bad "T6 uninstall --dry-run 调了 docker"; fi
if grep -q "^sm75-probe|" "$MOCKSTATE/containers.list" 2>/dev/null; then ok "T6 uninstall --dry-run 未删容器"; else bad "T6 uninstall --dry-run 删了容器"; fi
if [[ -d "$SC_REAL" ]]; then ok "T6 uninstall --dry-run 未删 workdir"; else bad "T6 uninstall --dry-run 删了 workdir"; fi

reset_mock
CLEAN_OK="$WORK/clean-me"
mkdir -p "$CLEAN_OK"
printf 'mode=sidecar\n' > "$CLEAN_OK/.sm75-probe-deploy"
OUT="$(bash "$DEPLOY" uninstall --name nope --clean-workdir --workdir "$CLEAN_OK" 2>&1)"; RC=$?
check_rc 0 "T6 uninstall --clean-workdir（有标记）rc=0"
if [[ ! -d "$CLEAN_OK" ]]; then ok "T6 有标记 workdir 已删除"; else bad "T6 有标记 workdir 未删除"; fi

KEEP_OK="$WORK/keep-me"
mkdir -p "$KEEP_OK"
printf 'x\n' > "$KEEP_OK/data.txt"
OUT="$(bash "$DEPLOY" uninstall --name nope --clean-workdir --workdir "$KEEP_OK" 2>&1)"; RC=$?
check_rc 0 "T6 uninstall --clean-workdir（无标记）rc=0"
has "未删除" "$OUT" "T6 无标记 workdir 拒绝删除并提示"
if [[ -d "$KEEP_OK" && -f "$KEEP_OK/data.txt" ]]; then ok "T6 无标记 workdir 保留"; else bad "T6 无标记 workdir 被删"; fi

echo ""
echo "== T7 wrapper（probe-entrypoint.sh） =="
W1="$WORK/wrap1"
mkdir -p "$W1/logs"
cat > "$W1/orig-exec.json" <<'EOF'
{"image":"mock","Entrypoint":["sh","-c","echo URL=$SM75_ENGINE_URL MODEL=$SM75_ENGINE_MODEL KEY_SET=${SM75_ENGINE_KEY:+yes} ADV=${SM75_ENGINE_ADVERTISE_URL:-unset}; echo ARGC=$#; echo ARGS=$*"],"Cmd":["--host","0.0.0.0","--port","9000","--served-model-name","m1","--api-key","k-secret-123"]}
EOF
OUT="$(SM75_ORIG_EXEC_JSON="$W1/orig-exec.json" SM75_PROBE_LOG_DIR="$W1/logs" SM75_PROBE_DISABLE=1 SM75_PSTATE_DISABLE=1 timeout 20 bash "$ENTRY" 2>&1)"; RC=$?
check_rc 0 "T7 wrapper overlay 转发原入口 rc=0"
has "URL=http://127.0.0.1:9000" "$OUT" "T7 wrapper 推导 SM75_ENGINE_URL（0.0.0.0→127.0.0.1）"
has "MODEL=m1" "$OUT" "T7 wrapper 推导 SM75_ENGINE_MODEL（--served-model-name）"
has "KEY_SET=yes" "$OUT" "T7 wrapper 提取 --api-key 到 SM75_ENGINE_KEY"
has "ADV=unset" "$OUT" "T7 wrapper 未设 advertise 时不伪造"
has "ARGC=5" "$OUT" "T7 wrapper 剥离 --api-key 后转发 6 个参数（含 \$0=--host）"
has "ARGS=0.0.0.0 --port 9000 --served-model-name m1" "$OUT" "T7 wrapper 转发原参数（--api-key 已剥离）"
hasnt "k-secret-123" "$OUT" "T7 wrapper 输出不泄 --api-key 值"
hasnt "--api-key" "$OUT" "T7 wrapper 转发参数已剥离 --api-key"

W2="$WORK/wrap2"
mkdir -p "$W2/logs"
cat > "$W2/orig-exec.json" <<'EOF'
{"Entrypoint":["sh","-c","echo ADV=${SM75_ENGINE_ADVERTISE_URL:-unset}"],"Cmd":["--port","9001"]}
EOF
OUT="$(SM75_ORIG_EXEC_JSON="$W2/orig-exec.json" SM75_PROBE_LOG_DIR="$W2/logs" SM75_ENGINE_ADVERTISE_HOST=10.1.2.3 SM75_PROBE_DISABLE=1 SM75_PSTATE_DISABLE=1 timeout 20 bash "$ENTRY" 2>&1)"; RC=$?
check_rc 0 "T7 wrapper ADVERTISE_HOST 组合 rc=0"
has "ADV=http://10.1.2.3:9001" "$OUT" "T7 wrapper ADVERTISE_HOST + port 拼出 advertise URL"

W3="$WORK/wrap3"
mkdir -p "$W3/probe" "$W3/logs"
cat > "$W3/probe/probe_core.py" <<'EOF'
import os, pathlib
def main():
    pathlib.Path(os.environ["MOCK_PROBE_MARK"]).write_text("probe-started")
    return 0
EOF
cat > "$W3/probe/pstate-supervisor.sh" <<'EOF'
#!/usr/bin/env bash
printf 'metrics=%s\ngpus=%s\n' "${PSTATE_METRICS_URL:-}" "${PSTATE_GPUS:-}" > "${MOCK_PSTATE_MARK:-/tmp/pstate-mark}"
EOF
cat > "$W3/probe/orig-exec.json" <<'EOF'
{"Entrypoint":["sh","-c","sleep 1; echo ENGINE_STARTED"],"Cmd":["--port","8123"]}
EOF
winpath() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}
WP3_PROBE="$(winpath "$W3/probe")"
WP3_PMARK="$(winpath "$W3/probe.mark")"
WP3_SMARK="$(winpath "$W3/pstate.mark")"
OUT="$(SM75_PROBE_DIR="$WP3_PROBE" SM75_PROBE_LOG_DIR="$W3/logs" MOCK_PROBE_MARK="$WP3_PMARK" MOCK_PSTATE_MARK="$WP3_SMARK" \
  SM75_PANEL_URL=http://127.0.0.1:1615/api/engine/v1/report SM75_PANEL_TOKEN=SECRET_WRAP_TOKEN \
  SM75_ENGINE_URL=http://127.0.0.1:8123 POWER_MODE=pstate PSTATE_GPUS=0,1 \
  timeout 20 bash "$ENTRY" 2>&1)"; RC=$?
check_rc 0 "T7 wrapper 拉起探针+P8 后 exec 引擎 rc=0"
has "ENGINE_STARTED" "$OUT" "T7 wrapper exec 原引擎入口"
if [[ -f "$W3/probe.mark" ]]; then ok "T7 wrapper 启动探针子进程"; else bad "T7 wrapper 未启动探针子进程"; fi
if [[ -f "$W3/pstate.mark" ]]; then ok "T7 wrapper 启动 P8 supervisor"; else bad "T7 wrapper 未启动 P8 supervisor"; fi
file_has "metrics=http://127.0.0.1:8123/metrics" "$W3/pstate.mark" "T7 supervisor 默认 PSTATE_METRICS_URL 由 ENGINE_URL 派生"
file_has "gpus=0,1" "$W3/pstate.mark" "T7 supervisor 收到 PSTATE_GPUS"
hasnt "SECRET_WRAP_TOKEN" "$OUT" "T7 wrapper 输出不泄 token"
if [[ -f "$W3/logs/sm75-probe.log" ]]; then
  file_hasnt "SECRET_WRAP_TOKEN" "$W3/logs/sm75-probe.log" "T7 探针日志不泄 token"
else
  bad "T7 缺探针日志文件"
fi

rm -f "$W3/probe.mark" "$W3/pstate.mark"
OUT="$(SM75_PROBE_DIR="$WP3_PROBE" SM75_PROBE_LOG_DIR="$W3/logs" MOCK_PROBE_MARK="$WP3_PMARK" MOCK_PSTATE_MARK="$WP3_SMARK" \
  SM75_PANEL_URL=http://127.0.0.1:1615/api/engine/v1/report SM75_ENGINE_URL=http://127.0.0.1:8123 \
  POWER_MODE=pstate PSTATE_GPUS=0,1 SM75_PROBE_DISABLE=1 SM75_PSTATE_DISABLE=1 \
  timeout 20 bash "$ENTRY" 2>&1)"; RC=$?
check_rc 0 "T7 wrapper 禁用开关 rc=0"
if [[ ! -f "$W3/probe.mark" && ! -f "$W3/pstate.mark" ]]; then ok "T7 SM75_PROBE_DISABLE/SM75_PSTATE_DISABLE 生效（不启探针/supervisor）"; else bad "T7 禁用开关未生效"; fi

W4="$WORK/wrap4"
mkdir -p "$W4/logs"
OUT="$(SM75_PROBE_LOG_DIR="$W4/logs" SM75_PROBE_SIDECAR_HOLD="sleep 0.3" timeout 20 bash "$ENTRY" --sidecar 2>&1)"; RC=$?
check_rc 0 "T7 wrapper --sidecar 常驻路径 rc=0"

echo ""
echo "== 汇总: $PASS PASS / $FAIL FAIL =="
if [[ "$FAIL" -gt 0 ]]; then exit 1; fi
exit 0
