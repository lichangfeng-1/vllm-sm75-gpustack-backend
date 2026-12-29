#!/usr/bin/env bash
# sm75-probe 部署脚本（探针包随面板/引擎发布）
# 模式：sidecar | overlay | check | uninstall | verify-bundle
# 通用：--dry-run 只打印将执行命令/生成内容（不执行 docker、不写文件）；幂等；
#       不覆盖旧 tag（目标 tag 已存在 rc=3）；不打印 token/Key 原值（仅 set(len=N)/hasKey）。
# 退出码：0 成功；2 参数错误；3 前置/冲突（docker 不可用/镜像不存在/tag 已存在/manifest 失配）；
#         4 执行失败（构建/启动/校验失败）；5 部分完成需人工。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROBE_DIR_DEFAULT="$(cd "$SCRIPT_DIR/.." && pwd)"

# ---------- 全局默认值（env 等价见设计 §2.2） ----------
MODE=""
DRY_RUN=0
[[ "${SM75_DEPLOY_DRY_RUN:-0}" == "1" ]] && DRY_RUN=1
PANEL_URL="${SM75_PANEL_URL:-}"
PANEL_TOKEN="${SM75_PANEL_TOKEN:-}"
PANEL_TOKEN_FILE="${SM75_PANEL_TOKEN_FILE:-}"
ENGINE_ID="${SM75_ENGINE_ID:-}"
ENGINE_URL="${SM75_ENGINE_URL:-http://127.0.0.1:8000}"
ADVERTISE_URL="${SM75_ENGINE_ADVERTISE_URL:-}"
ENGINE_MODEL="${SM75_ENGINE_MODEL:-}"
ENGINE_KEY="${SM75_ENGINE_KEY:-}"
ENGINE_KEY_FILE="${SM75_ENGINE_KEY_FILE:-}"
ENGINE_RUNTIME="${SM75_ENGINE_RUNTIME:-}"
IMAGE=""
TAG=""
NAME="sm75-probe"
CONTAINER=""
WORKDIR="./sm75-probe-deploy"
PROBE_DIR="$PROBE_DIR_DEFAULT"
PROBE_DIR_ARG=""
GPUS="all"
NETWORK="host"
PROBE_IMAGE=""
NO_BUILD=0
WITH_P8="off"
PRINT_COMPOSE=0
WRITE_COMPOSE=""
FORCE=0
RECREATE=0
CLEAN_WORKDIR=0
JSON=0
NVAPI_LIB="${SM75_NVAPI_LIB:-}"
PSTATE_GPUS="${PSTATE_GPUS:-0,1,2,3}"
PSTATE_HIGH="${PSTATE_HIGH:-16}"
PSTATE_LOW="${PSTATE_LOW:-8}"
PSTATE_IDLE_TIMEOUT="${PSTATE_IDLE_TIMEOUT:-1800}"
PSTATE_UTIL="${PSTATE_UTIL:-5}"
PSTATE_CONFIRM="${PSTATE_CONFIRM:-60}"
PSTATE_POLL="${PSTATE_POLL:-5}"
PSTATE_METRICS_URL="${PSTATE_METRICS_URL:-}"
REMOVE_IMAGE=""
BUNDLE=""
NAME_EXPLICIT=0
CONTAINER_EXPLICIT=0
PANEL_TOKEN_ARG=0
ENGINE_KEY_ARG=0

MANIFEST=""
PROBE_VERSION=""
PKG_VERSION=""
PANEL_RELEASE=""
CORE_SHA=""
SUP_SHA=""
PSTATED_SHA=""
PSTATED_VER=""
IMAGE_TAG=""
PROBE_IN_IMAGE="/opt/sm75-workbench/probe"

PASS_N=0
FAIL_N=0
WARN_N=0
CHECK_STATUS=()
CHECK_NAME=()
CHECK_DETAIL=()
WARNINGS=()

# ---------- 输出与工具函数 ----------
step() { printf '\n【%s】\n' "$*"; }
info() { printf '%s\n' "$*"; }
ok() { printf '[OK] %s\n' "$*"; }
skip() { printf '[SKIP] %s\n' "$*"; }
warn() { printf '[WARN] %s\n' "$*"; }
fail() { printf '[FAIL] %s\n' "$*" >&2; }
die() { local rc="$1"; shift; printf '[FAIL] %s\n' "$*" >&2; exit "$rc"; }

token_summary() {
  if [[ -n "$PANEL_TOKEN" ]]; then printf 'token=set(len=%d)' "${#PANEL_TOKEN}"; else printf 'token=unset'; fi
}
key_summary() {
  if [[ -n "$ENGINE_KEY" ]]; then printf 'hasKey=true'; else printf 'hasKey=false'; fi
}
sha256_of() { sha256sum "$1" 2>/dev/null | awk '{print $1}'; }

usage_short() {
  cat <<'EOF'
用法：deploy-probe.sh <sidecar|overlay|check|uninstall|verify-bundle> [选项]
用 --help 查看中文完整帮助。
EOF
}

usage() {
  cat <<'EOF'
sm75-probe 部署脚本（探针包随面板/引擎发布，v1）
用法：bash deploy-probe.sh <模式> [选项]

模式：
  sidecar         起独立 sm75-probe 容器（接原版 vLLM 0.35 / 任意 OpenAI 兼容引擎）；P8 默认关闭
  overlay         从引擎镜像生成薄层（探针＋P8＋wrapper），默认支持 P8；不覆盖已有 tag
  check           校验镜像（--image）/运行中容器（--container）/离线包（--bundle）
  uninstall       清理 sidecar 容器 / 按需删 overlay 镜像并给出回退 base 指引 / 清理 workdir
  verify-bundle   校验探针包 manifest 与逐件 sha（离线包完整性）

通用选项：
  --dry-run                 只打印将执行命令与生成内容（不执行 docker、不写文件；env: SM75_DEPLOY_DRY_RUN=1）
  --panel-url <url>         面板上报地址（跨机：http://<控制机>:1615/api/engine/v1/report；env: SM75_PANEL_URL）
  --panel-token-file <f>    面板 Bearer token 文件（推荐；env: SM75_PANEL_TOKEN）
  --panel-token <tok>       面板 Bearer token（不推荐：会进入 shell 历史；输出仅 token=set(len=N)）
  --engine-id <id>          引擎/模型行标识（env: SM75_ENGINE_ID）
  --engine-url <url>        探针抓取引擎地址（默认 http://127.0.0.1:8000；env: SM75_ENGINE_URL）
  --advertise-url <url>     面板可达引擎地址（写 model_access.baseUrl；跨机必填；env: SM75_ENGINE_ADVERTISE_URL）
  --engine-model <name>     模型名（env: SM75_ENGINE_MODEL）
  --engine-key-file <f>     引擎 Key 文件（只进 env，不打印；env: SM75_ENGINE_KEY）
  --engine-key <key>        引擎 Key（不推荐；输出仅 hasKey=true/false）
  --engine-runtime <sm75|rt|fl>  引擎运行时（缺省自动探测；env: SM75_ENGINE_RUNTIME）
  --workdir <dir>           生成物目录（默认 ./sm75-probe-deploy）
  --probe-dir <dir>         探针包目录（默认脚本上级目录）
  --force                   uninstall/清理/覆盖非受管容器用；不用于覆盖镜像 tag
  --help                    显示本帮助
  --version                 显示版本

sidecar 专用：
  --gpus <spec>             透传 --gpus（默认 all）
  --network <net>           容器网络（默认 host）
  --name <name>             容器名（默认 sm75-probe）
  --probe-image <tag>       复用已有探针镜像（不构建）
  --no-build                不构建，要求本地已有 sm75-probe:<package_version>
  --with-p8 <off|experimental>  sidecar P8 开关：默认 off（降级，帧 power.state=null）；
                            experimental 显式开启并打印风险告警（要 P8 推荐 overlay 模式）
  --pstate-gpus <ids> / --pstate-high <n> / --pstate-low <n> / --pstate-idle-timeout <s>
                            P8 env 参数（默认 0,1,2,3 / 16 / 8 / 1800）
  --print-compose           输出 sidecar compose 片段到 stdout
  --write-compose <file>    写 sidecar compose 片段到文件
  --recreate                同名容器参数不一致时删除重建（仅删受管的该容器）

overlay 专用：
  --image <tag>             要叠加的引擎镜像（必填）
  --tag <new-tag>           输出 tag（默认 <image>-probe-<probe_version>）；已存在即早退 rc=3
  --nvapi-lib <path>        宿主 libnvidia-api.so.1 路径（env: SM75_NVAPI_LIB）；缺省自动探测
  （--pstate-* 影响生成的 env 模板与提示；P8 在运行时由 env 启用）

check 专用（三选一）：
  --image <tag>             镜像内探针/P8 sha、文件数、__pycache__、可执行/语法断言
  --container <name>        容器内进程、env 摘要、state 文件、P8 状态与 WARN
  --bundle <dir>            离线包 manifest/SHA256SUMS 校验
  --json                    以 JSON 输出结果

uninstall 专用：
  --name <name>             要清理的 sidecar 容器名（默认 sm75-probe）
  --remove-image <tag>      删除 overlay 生成的镜像（检查无容器引用；打印回退 base）
  --clean-workdir           删除生成物目录（仅含 .sm75-probe-deploy 标记或 --force）

verify-bundle 专用：
  --bundle <dir>            待校验探针包目录（默认脚本上级 probe/）

退出码：0 成功；2 参数错误；3 前置/冲突；4 执行失败；5 部分完成需人工；check 失败 rc=1。

示例：
  # sidecar 预演（不执行 docker、不写文件）
  bash deploy-probe.sh sidecar --gpus all --network host \
    --engine-url http://127.0.0.1:8000 --engine-model <模型名> \
    --advertise-url http://<GPU机>:8000 \
    --panel-url http://<控制机>:1615/api/engine/v1/report \
    --panel-token-file ./panel-token.txt --engine-id vllm035-gpu --dry-run

  # overlay（原版 vLLM 0.35；输出 tag 已存在会 rc=3）
  bash deploy-probe.sh overlay --image vllm/vllm-openai:v0.35.0 \
    --tag vllm-v035-probe-1.1.0 --pstate-gpus 0,1,2,3 --pstate-idle-timeout 1800 \
    --advertise-url http://<GPU机>:8000 --panel-token-file ./panel-token.txt --dry-run

  # 校验与回退
  bash deploy-probe.sh check --image vllm-v035-probe-1.1.0
  bash deploy-probe.sh check --container sm75-probe
  bash deploy-probe.sh uninstall --name sm75-probe --clean-workdir
EOF
}

version_line() {
  local pv="$PROBE_VERSION" pkg="$PKG_VERSION" rel="$PANEL_RELEASE"
  if [[ -z "$pv" && -f "$PROBE_DIR/manifest.json" ]]; then
    MANIFEST="$PROBE_DIR/manifest.json"
    pv="$(manifest_value probe_version)"
    pkg="$(manifest_value package_version)"
    rel="$(manifest_value panel_release)"
  fi
  printf 'deploy-probe.sh（sm75-probe 部署脚本） probe_version=%s package_version=%s panel_release=%s\n' \
    "${pv:-unknown}" "${pkg:-unknown}" "${rel:-unknown}"
}

# ---------- 参数解析 ----------
set_opt() {
  case "$1" in
    --panel-url) PANEL_URL="$2" ;;
    --panel-token) PANEL_TOKEN="$2"; PANEL_TOKEN_ARG=1 ;;
    --panel-token-file) PANEL_TOKEN_FILE="$2" ;;
    --engine-id) ENGINE_ID="$2" ;;
    --engine-url) ENGINE_URL="$2" ;;
    --advertise-url) ADVERTISE_URL="$2" ;;
    --engine-model) ENGINE_MODEL="$2" ;;
    --engine-key) ENGINE_KEY="$2"; ENGINE_KEY_ARG=1 ;;
    --engine-key-file) ENGINE_KEY_FILE="$2" ;;
    --engine-runtime) ENGINE_RUNTIME="$2" ;;
    --image) IMAGE="$2" ;;
    --probe-image) PROBE_IMAGE="$2" ;;
    --tag) TAG="$2" ;;
    --name) NAME="$2"; NAME_EXPLICIT=1 ;;
    --container) CONTAINER="$2"; CONTAINER_EXPLICIT=1 ;;
    --workdir) WORKDIR="$2" ;;
    --probe-dir) PROBE_DIR_ARG="$2" ;;
    --gpus) GPUS="$2" ;;
    --network) NETWORK="$2" ;;
    --with-p8) WITH_P8="$2" ;;
    --pstate-gpus) PSTATE_GPUS="$2" ;;
    --pstate-high) PSTATE_HIGH="$2" ;;
    --pstate-low) PSTATE_LOW="$2" ;;
    --pstate-idle-timeout) PSTATE_IDLE_TIMEOUT="$2" ;;
    --nvapi-lib) NVAPI_LIB="$2" ;;
    --write-compose) WRITE_COMPOSE="$2" ;;
    --remove-image) REMOVE_IMAGE="$2" ;;
    --bundle) BUNDLE="$2" ;;
  esac
}

parse_cli() {
  while (( $# > 0 )); do
    local opt="$1"
    case "$opt" in
      --help|-h) usage; exit 0 ;;
      --version) version_line; exit 0 ;;
      sidecar|overlay|check|uninstall|verify-bundle)
        if [[ -n "$MODE" ]]; then
          printf '[FAIL] 只能指定一个模式（已有 %s，又给 %s）\n' "$MODE" "$opt" >&2
          exit 2
        fi
        MODE="$opt"; shift ;;
      --dry-run) DRY_RUN=1; shift ;;
      --json) JSON=1; shift ;;
      --force) FORCE=1; shift ;;
      --no-build) NO_BUILD=1; shift ;;
      --print-compose) PRINT_COMPOSE=1; shift ;;
      --clean-workdir) CLEAN_WORKDIR=1; shift ;;
      --recreate) RECREATE=1; shift ;;
      --panel-url|--panel-token|--panel-token-file|--engine-id|--engine-url|--advertise-url|--engine-model|--engine-key|--engine-key-file|--engine-runtime|--image|--probe-image|--tag|--name|--container|--workdir|--probe-dir|--gpus|--network|--with-p8|--pstate-gpus|--pstate-high|--pstate-low|--pstate-idle-timeout|--nvapi-lib|--write-compose|--remove-image|--bundle)
        if [[ $# -lt 2 ]]; then
          printf '[FAIL] 参数 %s 需要取值\n' "$opt" >&2
          usage_short >&2
          exit 2
        fi
        set_opt "$opt" "$2"
        shift 2 ;;
      -*) printf '[FAIL] 未知参数：%s（用 --help 查看用法）\n' "$opt" >&2; exit 2 ;;
      *) printf '[FAIL] 未知参数：%s（模式须为 sidecar/overlay/check/uninstall/verify-bundle）\n' "$opt" >&2; exit 2 ;;
    esac
  done
  if [[ -z "$MODE" ]]; then
    printf '[FAIL] 缺少模式（sidecar/overlay/check/uninstall/verify-bundle）\n' >&2
    usage_short >&2
    exit 2
  fi
}

validate_http_url() {
  local label="$1" value="$2"
  if [[ ! "$value" =~ ^https?://[^[:space:]]+$ ]]; then
    die 2 "$label 必须是 http:// 或 https:// 地址（当前值非法）"
  fi
}

finalize_common() {
  if [[ -n "$PROBE_DIR_ARG" ]]; then
    PROBE_DIR="$PROBE_DIR_ARG"
  fi
  if [[ ! -d "$PROBE_DIR" ]]; then
    die 3 "探针包目录不存在：$PROBE_DIR"
  fi
  PROBE_DIR="$(cd "$PROBE_DIR" && pwd)"

  if [[ -n "$PANEL_TOKEN_FILE" ]]; then
    if [[ ! -r "$PANEL_TOKEN_FILE" ]]; then
      die 2 "无法读取 --panel-token-file：$PANEL_TOKEN_FILE"
    fi
    PANEL_TOKEN="$(tr -d '\r\n' < "$PANEL_TOKEN_FILE")"
  elif [[ "$PANEL_TOKEN_ARG" == 1 ]]; then
    warn "通过 --panel-token 传参可能在 shell 历史/进程列表中可见；推荐 --panel-token-file 或 env SM75_PANEL_TOKEN"
  fi
  if [[ -n "$ENGINE_KEY_FILE" ]]; then
    if [[ ! -r "$ENGINE_KEY_FILE" ]]; then
      die 2 "无法读取 --engine-key-file：$ENGINE_KEY_FILE"
    fi
    ENGINE_KEY="$(tr -d '\r\n' < "$ENGINE_KEY_FILE")"
  elif [[ "$ENGINE_KEY_ARG" == 1 ]]; then
    warn "通过 --engine-key 传参可能在 shell 历史/进程列表中可见；推荐 --engine-key-file 或 env SM75_ENGINE_KEY"
  fi

  if [[ -n "$PANEL_URL" ]]; then validate_http_url "--panel-url" "$PANEL_URL"; fi
  validate_http_url "--engine-url" "$ENGINE_URL"
  if [[ -n "$ADVERTISE_URL" ]]; then validate_http_url "--advertise-url" "$ADVERTISE_URL"; fi

  if [[ -n "$ENGINE_RUNTIME" && ! "$ENGINE_RUNTIME" =~ ^(sm75|rt|fl)$ ]]; then
    die 2 "--engine-runtime 只接受 sm75|rt|fl"
  fi
  if [[ "$WITH_P8" != "off" && "$WITH_P8" != "experimental" ]]; then
    die 2 "--with-p8 只接受 off|experimental（当前：$WITH_P8）"
  fi
  local v
  for v in "$PSTATE_HIGH" "$PSTATE_LOW" "$PSTATE_IDLE_TIMEOUT" "$PSTATE_UTIL" "$PSTATE_CONFIRM" "$PSTATE_POLL"; do
    if [[ ! "$v" =~ ^[0-9]+$ ]]; then
      die 2 "PSTATE 数值参数必须是非负整数（当前：$v）"
    fi
  done
  if [[ "$PSTATE_LOW" == "0" && "$PSTATE_HIGH" == "0" ]]; then
    die 2 "PSTATE_LOW 与 PSTATE_HIGH 不能同时为 0（会把显卡钉在低频）"
  fi
  if [[ -n "$NVAPI_LIB" && ! -f "$NVAPI_LIB" ]]; then
    die 2 "--nvapi-lib 指定文件不存在：$NVAPI_LIB"
  fi
  if [[ ! "$NAME" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]]; then
    die 2 "容器名非法：$NAME"
  fi
  if [[ -z "$WORKDIR" ]]; then
    die 2 "--workdir 不能为空"
  fi
  if [[ "$MODE" == "sidecar" && -n "$IMAGE" ]]; then
    die 2 "--image 仅用于 overlay；sidecar 复用探针镜像请用 --probe-image"
  fi
  if [[ "$MODE" == "overlay" && -n "$PROBE_IMAGE" ]]; then
    die 2 "--probe-image 仅用于 sidecar；overlay 用 --image 指定引擎基础镜像"
  fi
  if [[ "$MODE" != "sidecar" && "$PRINT_COMPOSE" == 1 ]]; then
    die 2 "--print-compose 仅 sidecar 模式支持"
  fi
  if [[ "$MODE" != "sidecar" && -n "$WRITE_COMPOSE" ]]; then
    die 2 "--write-compose 仅 sidecar 模式支持"
  fi
}

# ---------- manifest ----------
manifest_value() {
  local key="$1"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$MANIFEST" "$key" <<'PY'
import json, sys
path, key = sys.argv[1], sys.argv[2]
try:
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
except Exception:
    sys.exit(0)
cur = data
for part in key.split("."):
    if isinstance(cur, dict) and part in cur:
        cur = cur[part]
    else:
        sys.exit(0)
if isinstance(cur, (dict, list)):
    print(json.dumps(cur, ensure_ascii=False))
elif cur is None:
    print("")
else:
    print(str(cur))
PY
    return 0
  fi
  case "$key" in
    probe_version) sed -n 's/^[[:space:]]*"probe_version":[[:space:]]*"\([^"]*\)".*/\1/p' "$MANIFEST" | head -n 1 ;;
    package_version) sed -n 's/^[[:space:]]*"package_version":[[:space:]]*"\([^"]*\)".*/\1/p' "$MANIFEST" | head -n 1 ;;
    panel_release) sed -n 's/^[[:space:]]*"panel_release":[[:space:]]*"\([^"]*\)".*/\1/p' "$MANIFEST" | head -n 1 ;;
    probe_core_sha256) sed -n 's/^[[:space:]]*"probe_core_sha256":[[:space:]]*"\([0-9a-f]*\)".*/\1/p' "$MANIFEST" | head -n 1 ;;
    p8.supervisor_sha256) sed -n 's/^[[:space:]]*"supervisor_sha256":[[:space:]]*"\([0-9a-f]*\)".*/\1/p' "$MANIFEST" | head -n 1 ;;
    p8.nvidia_pstated.sha256) awk '/"nvidia_pstated"/{f=1} f && /"sha256"/{ if (match($0, /"[0-9a-f]+"/)) { s=substr($0,RSTART+1,RLENGTH-2); print s; exit } }' "$MANIFEST" ;;
    p8.nvidia_pstated.version) awk '/"nvidia_pstated"/{f=1} f && /"version"/{ if (match($0, /"[^"]+"/)) { s=substr($0,RSTART+1,RLENGTH-2); print s; exit } }' "$MANIFEST" ;;
    *) echo "" ;;
  esac
}

manifest_files_count() {
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$MANIFEST" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
    print(len(data.get("files") or []))
except Exception:
    print(0)
PY
  else
    grep -c '"path":' "$MANIFEST" 2>/dev/null || echo 0
  fi
}

load_manifest_meta() {
  MANIFEST="${PROBE_DIR}/manifest.json"
  if [[ ! -f "$MANIFEST" ]]; then
    die 3 "缺少探针包 manifest：$MANIFEST（先运行 deploy/build-manifest.sh 生成）"
  fi
  PROBE_VERSION="$(manifest_value probe_version)"
  PKG_VERSION="$(manifest_value package_version)"
  PANEL_RELEASE="$(manifest_value panel_release)"
  CORE_SHA="$(manifest_value probe_core_sha256)"
  SUP_SHA="$(manifest_value p8.supervisor_sha256)"
  PSTATED_SHA="$(manifest_value p8.nvidia_pstated.sha256)"
  PSTATED_VER="$(manifest_value p8.nvidia_pstated.version)"
  if [[ -z "$PROBE_VERSION" || -z "$PKG_VERSION" || -z "$PANEL_RELEASE" || -z "$CORE_SHA" || -z "$SUP_SHA" || -z "$PSTATED_SHA" ]]; then
    die 3 "manifest 关键字段缺失：$MANIFEST"
  fi
}

verify_local_anchors() {
  local bad=0 a b c
  a="$(sha256_of "$PROBE_DIR/probe_core.py" || true)"
  b="$(sha256_of "$PROBE_DIR/pstate-supervisor.sh" || true)"
  c="$(sha256_of "$PROBE_DIR/p8/nvidia-pstated" || true)"
  if [[ "$a" != "$CORE_SHA" ]]; then
    fail "probe_core.py sha 与 manifest 不一致（实=${a:-缺失} 期望=$CORE_SHA）"
    bad=1
  fi
  if [[ "$b" != "$SUP_SHA" ]]; then
    fail "pstate-supervisor.sh sha 与 manifest 不一致（实=${b:-缺失} 期望=$SUP_SHA）"
    bad=1
  fi
  if [[ "$c" != "$PSTATED_SHA" ]]; then
    fail "p8/nvidia-pstated sha 与 manifest 不一致（实=${c:-缺失} 期望=$PSTATED_SHA）"
    bad=1
  fi
  if [[ "$bad" != 0 ]]; then
    die 3 "探针包 sha 与 manifest 失配（核对包完整性或重跑 deploy/build-manifest.sh）"
  fi
  ok "探针包 sha 与 manifest 一致（probe_core/supervisor/nvidia-pstated）"
}

# ---------- 离线包校验（python3） ----------
bundle_verify_py() {
  python3 - "$1" <<'PY'
import hashlib, json, os, sys

root = sys.argv[1]
results = []

def add(ok, name, detail=""):
    results.append(("PASS" if ok else "FAIL", name, detail))

def sha_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

mp = os.path.join(root, "manifest.json")
if not os.path.isfile(mp):
    add(False, "manifest.json 存在", mp)
else:
    try:
        data = json.load(open(mp, encoding="utf-8"))
    except Exception as exc:
        add(False, "manifest.json 可解析", str(exc))
        data = None
    if data is not None:
        add(data.get("schema") == "sm75.probe.bundle.v1", "schema = sm75.probe.bundle.v1", str(data.get("schema")))
        add(data.get("probe_version") == "1.1.0", "probe_version = 1.1.0", str(data.get("probe_version")))
        add(data.get("package_version") == "1.1.0-r6b", "package_version = 1.1.0-r6b", str(data.get("package_version")))
        add(data.get("protocol") == "sm75.probe.v1", "protocol = sm75.probe.v1", str(data.get("protocol")))
        add(data.get("panel_release") == "panel-v15", "panel_release = panel-v15", str(data.get("panel_release")))
        core = os.path.join(root, "probe_core.py")
        core_sha = sha_of(core) if os.path.isfile(core) else ""
        add(core_sha == data.get("probe_core_sha256"), "probe_core_sha256 与实测一致", core_sha[:12])
        p8 = data.get("p8") or {}
        sup_rel = p8.get("supervisor") or "pstate-supervisor.sh"
        sup_path = os.path.join(root, sup_rel)
        sup_sha = sha_of(sup_path) if os.path.isfile(sup_path) else ""
        add(sup_sha == p8.get("supervisor_sha256"), "p8.supervisor_sha256 与实测一致", sup_sha[:12])
        np = p8.get("nvidia_pstated") or {}
        np_path = os.path.join(root, np.get("file") or "p8/nvidia-pstated")
        np_sha = sha_of(np_path) if os.path.isfile(np_path) else ""
        add(np_sha == np.get("sha256") and np.get("sha256") == "4bf5b5eba202c65f5955e2981d184b4b4baa833d1d5df36b062445d736d1eda6",
            "p8.nvidia_pstated sha = 4bf5b5eb…（v1.0.9）", np_sha[:12])
        add(np.get("version") == "1.0.9" and np.get("license") == "GPL-3.0-only",
            "p8.nvidia_pstated 版本/许可钉值", "%s/%s" % (np.get("version"), np.get("license")))
        et = p8.get("env_template") or ""
        add(bool(et) and os.path.isfile(os.path.join(root, et)), "p8.env_template 存在", et)

        files = data.get("files") or []
        listed = set()
        for entry in files:
            rel = entry.get("path") or ""
            if not rel:
                add(False, "files[] 条目缺 path")
                continue
            listed.add(rel)
            fp = os.path.join(root, rel)
            if not os.path.isfile(fp):
                add(False, "file %s" % rel, "缺失")
                continue
            good = os.path.getsize(fp) == entry.get("size") and sha_of(fp) == entry.get("sha256")
            add(good, "file %s" % rel, "" if good else "sha/size 失配")
        listed.add("manifest.json")
        if os.path.isfile(os.path.join(root, "SHA256SUMS.txt")):
            listed.add("SHA256SUMS.txt")
        extras = []
        pycache = []
        for dirpath, dirnames, filenames in os.walk(root):
            for d in dirnames:
                if d == "__pycache__":
                    pycache.append(os.path.relpath(os.path.join(dirpath, d), root).replace(os.sep, "/"))
            for fn in filenames:
                rel = os.path.relpath(os.path.join(dirpath, fn), root).replace(os.sep, "/")
                if fn.endswith(".pyc"):
                    pycache.append(rel)
                if rel not in listed:
                    extras.append(rel)
        add(not extras, "files[] 覆盖全部文件（无遗漏/多余）", ",".join(sorted(extras))[:200])
        add(not pycache, "__pycache__/*.pyc = 0", ",".join(sorted(pycache))[:200])
        sums = os.path.join(root, "SHA256SUMS.txt")
        if os.path.isfile(sums):
            bad = []
            for line in open(sums, encoding="utf-8"):
                parts = line.strip().split()
                if len(parts) < 2:
                    continue
                h, rel = parts[0], parts[-1].lstrip("*")
                fp = os.path.join(root, rel)
                if not os.path.isfile(fp) or sha_of(fp) != h:
                    bad.append(rel)
            add(not bad, "SHA256SUMS.txt 校验", ",".join(bad)[:200])

for status, name, detail in results:
    print("%s|%s|%s" % (status, name, detail))
PY
}

add_check() {
  local status="$1" name="$2" detail="${3:-}"
  CHECK_STATUS+=("$status")
  CHECK_NAME+=("$name")
  CHECK_DETAIL+=("$detail")
  if [[ "$status" == PASS ]]; then
    PASS_N=$((PASS_N + 1))
    if [[ "$JSON" != 1 ]]; then printf '[PASS] %s%s\n' "$name" "${detail:+（$detail）}"; fi
  else
    FAIL_N=$((FAIL_N + 1))
    if [[ "$JSON" != 1 ]]; then printf '[FAIL] %s%s\n' "$name" "${detail:+（$detail）}"; fi
  fi
}

add_warn() {
  local msg="$1"
  WARN_N=$((WARN_N + 1))
  WARNINGS+=("$msg")
  if [[ "$JSON" != 1 ]]; then printf '[WARN] %s\n' "$msg"; fi
}

reset_check_state() {
  PASS_N=0; FAIL_N=0; WARN_N=0
  CHECK_STATUS=(); CHECK_NAME=(); CHECK_DETAIL=(); WARNINGS=()
}

emit_check_result() {
  local label="$1"
  local total=$((PASS_N + FAIL_N))
  local okflag=0
  if [[ "$FAIL_N" == 0 ]]; then okflag=1; fi
  if [[ "$JSON" == 1 ]]; then
    {
      local i
      for ((i = 0; i < ${#CHECK_STATUS[@]}; i++)); do
        printf 'C|%s|%s|%s\n' "${CHECK_STATUS[$i]}" "${CHECK_NAME[$i]}" "${CHECK_DETAIL[$i]}"
      done
      for ((i = 0; i < ${#WARNINGS[@]}; i++)); do
        printf 'W|WARN|%s\n' "${WARNINGS[$i]}"
      done
    } | python3 - "$PASS_N" "$FAIL_N" "$WARN_N" "$okflag" <<'PY'
import json, sys
p, f, w, ok = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4] == "1"
items, warns = [], []
for line in sys.stdin:
    parts = line.rstrip("\n").split("|", 3)
    if len(parts) >= 2 and parts[0] == "C":
        items.append({"status": parts[1], "name": parts[2] if len(parts) > 2 else "", "detail": parts[3] if len(parts) > 3 else ""})
    elif len(parts) >= 3 and parts[0] == "W":
        warns.append(parts[2])
print(json.dumps({"ok": ok, "pass": p, "fail": f, "warn": w, "checks": items, "warnings": warns}, ensure_ascii=False, indent=2))
PY
  else
    if [[ "$okflag" == 1 ]]; then
      printf '%s_PASS %d/%d\n' "$label" "$PASS_N" "$total"
    else
      printf '%s_FAIL pass=%d fail=%d warn=%d\n' "$label" "$PASS_N" "$FAIL_N" "$WARN_N"
    fi
  fi
  if [[ "$okflag" == 1 ]]; then return 0; fi
  return 1
}

verify_bundle_into_checks() {
  local dir="$1"
  if ! command -v python3 >/dev/null 2>&1; then
    add_check FAIL "python3 可用（离线包校验依赖）" "未找到 python3"
    return 0
  fi
  local out
  if ! out="$(bundle_verify_py "$dir" 2>&1)"; then
    add_check FAIL "离线包校验脚本执行" "python3 异常：$(printf '%s' "$out" | head -n 1)"
    return 0
  fi
  local st name detail
  while IFS='|' read -r st name detail; do
    [[ -z "$st" ]] && continue
    add_check "$st" "$name" "$detail"
  done <<< "$out"
  return 0
}

# ---------- nvapi 探测 ----------
detect_nvapi() {
  if [[ -n "$NVAPI_LIB" ]]; then
    printf '%s\n' "$NVAPI_LIB"
    return 0
  fi
  if [[ "${SM75_NVAPI_AUTO_DETECT:-1}" == "0" ]]; then
    return 1
  fi
  local p
  for p in /usr/lib/x86_64-linux-gnu/libnvidia-api.so.1 /usr/lib64/libnvidia-api.so.1 /usr/local/nvidia/lib64/libnvidia-api.so.1; do
    if [[ -f "$p" ]]; then printf '%s\n' "$p"; return 0; fi
  done
  if command -v ldconfig >/dev/null 2>&1; then
    p="$(ldconfig -p 2>/dev/null | awk '/libnvidia-api\.so\.1 /{print $NF; exit}' || true)"
    if [[ -n "$p" && -f "$p" ]]; then printf '%s\n' "$p"; return 0; fi
  fi
  return 1
}

warn_nvapi_missing() {
  warn "未找到 libnvidia-api.so.1：P8 的 nvidia-pstated 可能无法启动（可 --nvapi-lib 指定或设 NVIDIA_DRIVER_CAPABILITIES=compute,utility）"
}

warn_cross_host() {
  local eng_low="${ENGINE_URL,,}"
  if [[ -z "$ADVERTISE_URL" && ( "$eng_low" == *127.0.0.1* || "$eng_low" == *localhost* ) ]]; then
    warn "未设置 --advertise-url 且 SM75_ENGINE_URL 含 127.0.0.1：跨机时 model_access.baseUrl 面板不可达（跨机请设 http://<GPU机>:<port>）"
  elif [[ -n "$ADVERTISE_URL" ]]; then
    local adv_low="${ADVERTISE_URL,,}"
    if [[ "$adv_low" == *127.0.0.1* || "$adv_low" == *localhost* ]]; then
      warn "--advertise-url 含 127.0.0.1/localhost：跨机时面板不可达（请改 http://<GPU机>:<port> 或 GPUStack 网关）"
    fi
  fi
}

# ---------- 通用文件写入 ----------
write_if_changed() {
  local path="$1" label="${2:-$1}"
  local tmp="${path}.tmp.$$"
  mkdir -p "$(dirname "$path")"
  cat > "$tmp"
  if [[ -f "$path" ]] && cmp -s "$tmp" "$path"; then
    rm -f "$tmp"
    skip "unchanged $label"
  else
    mv -f "$tmp" "$path"
    ok "写入 $label"
  fi
  return 0
}

write_marker() {
  local content="$1"
  printf '%s\n' "$content" | write_if_changed "$WORKDIR/.sm75-probe-deploy" ".sm75-probe-deploy"
}

copy_probe_bundle() {
  local dest="$1"
  mkdir -p "$dest"
  cp -R "$PROBE_DIR"/. "$dest/"
  find "$dest" -type d -name '__pycache__' -prune -exec rm -rf {} + 2>/dev/null || true
  find "$dest" -type f -name '*.pyc' -delete 2>/dev/null || true
  ok "探针包复制到 $dest（已剔除 __pycache__/*.pyc）"
}

require_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    die 3 "未找到 docker 命令（前置不满足）；请确认 Docker 已安装并在 PATH 中"
  fi
}

# ============================================================
# sidecar 模式
# ============================================================
sidecar_env_content() {
  printf 'SM75_PANEL_URL=%s\n' "$PANEL_URL"
  if [[ -n "$PANEL_TOKEN" ]]; then printf 'SM75_PANEL_TOKEN=%s\n' "$PANEL_TOKEN"; fi
  if [[ -n "$ENGINE_ID" ]]; then printf 'SM75_ENGINE_ID=%s\n' "$ENGINE_ID"; fi
  printf 'SM75_ENGINE_URL=%s\n' "$ENGINE_URL"
  if [[ -n "$ADVERTISE_URL" ]]; then printf 'SM75_ENGINE_ADVERTISE_URL=%s\n' "$ADVERTISE_URL"; fi
  if [[ -n "$ENGINE_MODEL" ]]; then printf 'SM75_ENGINE_MODEL=%s\n' "$ENGINE_MODEL"; fi
  if [[ -n "$ENGINE_KEY" ]]; then printf 'SM75_ENGINE_KEY=%s\n' "$ENGINE_KEY"; fi
  if [[ -n "$ENGINE_RUNTIME" ]]; then printf 'SM75_ENGINE_RUNTIME=%s\n' "$ENGINE_RUNTIME"; fi
  printf 'SM75_PROBE_P8_STUB=0\n'
  printf 'SM75_PROBE_P8_CMD_FILE=/tmp/pstate-command.json\n'
  printf 'SM75_PROBE_PSTATE_STATE_FILE=/tmp/pstate-state.json\n'
  printf 'SM75_PROBE_IDLE_TIMEOUT_S=%s\n' "$PSTATE_IDLE_TIMEOUT"
  if [[ "$WITH_P8" == "experimental" ]]; then
    printf 'POWER_MODE=pstate\n'
    printf 'PSTATE_GPUS=%s\n' "$PSTATE_GPUS"
    printf 'PSTATE_HIGH=%s\n' "$PSTATE_HIGH"
    printf 'PSTATE_LOW=%s\n' "$PSTATE_LOW"
    printf 'PSTATE_IDLE_TIMEOUT=%s\n' "$PSTATE_IDLE_TIMEOUT"
    printf 'PSTATE_UTIL=%s\n' "$PSTATE_UTIL"
    printf 'PSTATE_CONFIRM=%s\n' "$PSTATE_CONFIRM"
    printf 'PSTATE_POLL=%s\n' "$PSTATE_POLL"
    printf 'PSTATE_METRICS_URL=%s\n' "${PSTATE_METRICS_URL:-${ENGINE_URL%/}/metrics}"
    printf 'PSTATE_CMD_FILE=/tmp/pstate-command.json\n'
    printf 'PSTATE_STATE_FILE=/tmp/pstate-state.json\n'
    printf 'PSTATE_PID_FILE=/tmp/pstate-supervisor.pid\n'
  else
    printf 'SM75_PSTATE_DISABLE=1\n'
  fi
}

mask_env_content() {
  local line k v
  while IFS= read -r line; do
    if [[ -z "$line" ]]; then printf '\n'; continue; fi
    k="${line%%=*}"
    v="${line#*=}"
    case "$k" in
      *TOKEN*|*KEY*) printf '%s=<redacted len=%d>\n' "$k" "${#v}" ;;
      *) printf '%s\n' "$line" ;;
    esac
  done
}

sidecar_dockerfile_content() {
  local with_lib="$1"
  cat <<EOF
# 由 deploy-probe.sh 生成（sidecar 模式）—— 不手改；重跑脚本幂等
FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends curl procps ca-certificates && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir pynvml
COPY probe/ /opt/sm75-workbench/probe/
EOF
  if [[ "$with_lib" == "1" ]]; then
    printf 'COPY libnvidia-api.so.1 /usr/local/nvidia/lib64/libnvidia-api.so.1\n'
  fi
  cat <<EOF
RUN set -eux; \\
    chmod 0755 /opt/sm75-workbench/probe/pstate-supervisor.sh /opt/sm75-workbench/probe/p8/nvidia-pstated /opt/sm75-workbench/probe/deploy/probe-entrypoint.sh; \\
    ln -sf /opt/sm75-workbench/probe/p8/nvidia-pstated /usr/local/bin/nvidia-pstated; \\
    echo "${CORE_SHA}  /opt/sm75-workbench/probe/probe_core.py" | sha256sum -c -; \\
    echo "${SUP_SHA}  /opt/sm75-workbench/probe/pstate-supervisor.sh" | sha256sum -c -; \\
    echo "${PSTATED_SHA}  /opt/sm75-workbench/probe/p8/nvidia-pstated" | sha256sum -c -; \\
    bash -n /opt/sm75-workbench/probe/pstate-supervisor.sh; \\
    bash -n /opt/sm75-workbench/probe/deploy/probe-entrypoint.sh; \\
    test -z "\$(find /opt/sm75-workbench/probe -name __pycache__ -o -name '*.pyc')"
EOF
  if [[ "$with_lib" == "1" ]]; then
    printf 'RUN echo "/usr/local/nvidia/lib64" > /etc/ld.so.conf.d/sm75-nvidia-lib64.conf && ldconfig\n'
  fi
  cat <<'EOF'
ENV SM75_PROBE_P8_STUB=0
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD pgrep -f "from probe_core import main" >/dev/null || exit 1
ENTRYPOINT ["bash","/opt/sm75-workbench/probe/deploy/probe-entrypoint.sh","--sidecar"]
EOF
}

compose_content() {
  local env_path="$1"
  cat <<EOF
# sm75-probe sidecar compose 片段（由 deploy-probe.sh 生成；env 值在 ${env_path}，请 chmod 600）
services:
  sm75-probe:
    image: ${IMAGE_TAG}
    container_name: ${NAME}
    restart: unless-stopped
    network_mode: ${NETWORK}
    env_file:
      - ${env_path}
    environment:
      NVIDIA_DRIVER_CAPABILITIES: compute,utility
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
EOF
}

print_sidecar_next_steps() {
  local env_path="$1"
  step "下一步"
  cat <<EOF
1) 查看容器与日志：
   docker inspect --format '{{.State.Status}}' $NAME
   docker logs --tail 30 $NAME
   探针日志应见：[probe] 启动 v${PROBE_VERSION} ...
2) GPUStack 模型行 env（或面板设置页）：
   SM75_PANEL_URL=${PANEL_URL:-<未设置：探针将 dry-run 不上报>}
   SM75_PANEL_TOKEN=$(token_summary)
   SM75_ENGINE_ID=${ENGINE_ID:-<行名/引擎标识>}
   SM75_ENGINE_URL=$ENGINE_URL
   SM75_ENGINE_ADVERTISE_URL=${ADVERTISE_URL:-<跨机必填：http://<GPU机>:<port>>}
   SM75_ENGINE_MODEL=${ENGINE_MODEL:-<模型名>}
   SM75_ENGINE_KEY=$(key_summary)
3) 面板设置页引擎接入：http://<GPU机>:<对外port>/v1（或 GPUStack 网关）
4) P8：sidecar 默认关闭（帧 power.state=null，面板应降级提示）；要 P8 推荐 overlay 模式；实验可用 --with-p8 experimental
5) 生成物目录：$WORKDIR（probe.env 权限 600；不要提交到仓库）
EOF
  if [[ -n "$WRITE_COMPOSE" || "$PRINT_COMPOSE" == 1 ]]; then
    info "compose 文件：${WRITE_COMPOSE:-<stdout>}"
  fi
}

sidecar_mode() {
  load_manifest_meta
  verify_local_anchors
  IMAGE_TAG="sm75-probe:${PKG_VERSION}"
  if [[ -n "$PROBE_IMAGE" ]]; then IMAGE_TAG="$PROBE_IMAGE"; fi
  local env_path="$WORKDIR/probe.env"
  local df_path="$WORKDIR/Dockerfile.probe-sidecar"

  local nvapi_path=""
  local lib_flag="0"
  if [[ "$WITH_P8" == "experimental" ]]; then
    if nvapi_path="$(detect_nvapi 2>/dev/null)"; then lib_flag="1"; else warn_nvapi_missing; fi
  fi

  if [[ "$DRY_RUN" == 1 ]]; then
    step "sidecar 模式（--dry-run：不执行 docker、不写文件）"
    info "将生成目录：$WORKDIR"
    info "镜像：$IMAGE_TAG（--probe-image 复用 / --no-build / 默认构建；docker build -f $df_path -t $IMAGE_TAG $WORKDIR）"
    info "容器：$NAME（--gpus $GPUS --network $NETWORK --env-file $env_path）"
    printf '\n--- %s（预览）---\n' "$df_path"
    sidecar_dockerfile_content "$lib_flag"
    printf '\n--- %s（打码预览）---\n' "$env_path"
    sidecar_env_content | mask_env_content
    printf '\n--- 将执行 ---\n'
    printf 'docker build -f %s -t %s %s\n' "$df_path" "$IMAGE_TAG" "$WORKDIR"
    printf 'docker run -d --name %s --restart unless-stopped --label io.sm75.probe.managed=1 --label io.sm75.probe.fp=<sha> --gpus %s -e NVIDIA_DRIVER_CAPABILITIES=compute,utility --network %s --env-file %s %s\n' \
      "$NAME" "$GPUS" "$NETWORK" "$env_path" "$IMAGE_TAG"
    if [[ "$WITH_P8" == "experimental" ]]; then
      warn "sidecar P8 = experimental（实验性）：与引擎容器/宿主 nvidia-pstated 存在时钟争用风险；libnvidia-api 需与宿主驱动版本对齐；推荐改用 overlay 模式"
    else
      info "P8：默认关闭（降级：探针帧 power.state=null；要 P8 请用 overlay 模式或 --with-p8 experimental）"
    fi
    warn_cross_host
    if [[ "$PRINT_COMPOSE" == 1 || -n "$WRITE_COMPOSE" ]]; then
      printf '\n--- compose 片段（预览）---\n'
      compose_content "$env_path"
    fi
    print_sidecar_next_steps "$env_path"
    return 0
  fi

  require_docker
  step "sidecar 准备（workdir=$WORKDIR）"
  mkdir -p "$WORKDIR"
  write_marker "mode=sidecar" || true
  copy_probe_bundle "$WORKDIR/probe"
  if [[ "$lib_flag" == "1" && -n "$nvapi_path" ]]; then
    cp -f "$nvapi_path" "$WORKDIR/libnvidia-api.so.1" || die 4 "复制 libnvidia-api.so.1 失败：$nvapi_path"
    ok "已复制 libnvidia-api.so.1（来自 $nvapi_path）"
  fi
  sidecar_dockerfile_content "$lib_flag" | write_if_changed "$df_path" "Dockerfile.probe-sidecar"
  sidecar_env_content | write_if_changed "$env_path" "probe.env"
  chmod 600 "$env_path" 2>/dev/null || true

  if [[ -n "$PROBE_IMAGE" ]]; then
    if ! docker image inspect -f '{{.Id}}' "$PROBE_IMAGE" >/dev/null 2>&1; then
      die 3 "--probe-image 指定的镜像不存在：$PROBE_IMAGE"
    fi
    skip "复用已有探针镜像 $PROBE_IMAGE"
  elif [[ "$NO_BUILD" == 1 ]]; then
    if ! docker image inspect -f '{{.Id}}' "$IMAGE_TAG" >/dev/null 2>&1; then
      die 3 "--no-build 且本地无镜像 $IMAGE_TAG"
    fi
    skip "使用本地镜像 $IMAGE_TAG（--no-build）"
  elif docker image inspect -f '{{.Id}}' "$IMAGE_TAG" >/dev/null 2>&1; then
    skip "镜像已存在 $IMAGE_TAG（不重建）"
  else
    docker build -f "$df_path" -t "$IMAGE_TAG" "$WORKDIR" || die 4 "docker build 失败（$IMAGE_TAG）"
    ok "构建探针镜像 $IMAGE_TAG"
  fi

  local fp
  fp="$( { sidecar_env_content; printf '|%s|%s|%s|%s\n' "$IMAGE_TAG" "$GPUS" "$NETWORK" "$lib_flag"; } | sha256sum | awk '{print $1}' )"
  local existing managed running fp_existing
  existing="$(docker container inspect -f '{{.Id}}' "$NAME" 2>/dev/null || true)"
  if [[ -n "$existing" ]]; then
    managed="$(docker container inspect -f '{{index .Config.Labels "io.sm75.probe.managed"}}' "$NAME" 2>/dev/null || true)"
    if [[ "$managed" != "1" && "$FORCE" != 1 ]]; then
      die 3 "已存在同名容器 $NAME 且不是本脚本创建（缺 label io.sm75.probe.managed=1）；拒绝覆盖（换 --name，或确认后 --force）"
    fi
    running="$(docker container inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || true)"
    fp_existing="$(docker container inspect -f '{{index .Config.Labels "io.sm75.probe.fp"}}' "$NAME" 2>/dev/null || true)"
    if [[ "$running" == "true" && "$fp_existing" == "$fp" ]]; then
      skip "running（容器 $NAME 已是同参数运行态）"
      if [[ "$PRINT_COMPOSE" == 1 ]]; then compose_content "$env_path"; fi
      if [[ -n "$WRITE_COMPOSE" ]]; then compose_content "$env_path" | write_if_changed "$WRITE_COMPOSE" "$WRITE_COMPOSE"; fi
      print_sidecar_next_steps "$env_path"
      return 0
    fi
    if [[ "$RECREATE" != 1 ]]; then
      fail "同名容器 $NAME 存在但参数/状态不一致（running=${running:-unknown} fp_existing=${fp_existing:-none} fp_expected=$fp）"
      info "确认按当前参数重建请加 --recreate（仅删除 $NAME 自身）"
      return 3
    fi
    docker rm -f "$NAME" >/dev/null || die 4 "删除旧容器 $NAME 失败"
    ok "已删除旧容器 $NAME（--recreate）"
  fi

  step "启动 sm75-probe 容器"
  docker run -d --name "$NAME" --restart unless-stopped \
    --label io.sm75.probe.managed=1 --label "io.sm75.probe.fp=$fp" \
    --gpus "$GPUS" -e NVIDIA_DRIVER_CAPABILITIES=compute,utility \
    --network "$NETWORK" --env-file "$env_path" "$IMAGE_TAG" || die 4 "docker run 失败（$NAME）"
  ok "容器已启动：$NAME（image=$IMAGE_TAG gpus=$GPUS network=$NETWORK）"
  if [[ "$WITH_P8" == "experimental" ]]; then
    warn "sidecar P8 = experimental（实验性）：与引擎容器/宿主 nvidia-pstated 存在时钟争用风险；推荐改用 overlay 模式"
  else
    info "P8：默认关闭（降级：探针帧 power.state=null）"
  fi
  warn_cross_host
  if [[ "$PRINT_COMPOSE" == 1 ]]; then compose_content "$env_path"; fi
  if [[ -n "$WRITE_COMPOSE" ]]; then compose_content "$env_path" | write_if_changed "$WRITE_COMPOSE" "$WRITE_COMPOSE"; fi
  print_sidecar_next_steps "$env_path"
  return 0
}

# ============================================================
# overlay 模式
# ============================================================
overlay_dockerfile_content() {
  local with_lib="$1"
  local nvapi_label="absent"
  if [[ "$with_lib" == "1" ]]; then nvapi_label="present"; fi
  cat <<EOF
# 由 deploy-probe.sh 生成（overlay 模式）—— 不手改
ARG BASE_ENGINE=${IMAGE}
FROM \${BASE_ENGINE}
USER root
COPY probe/ /opt/sm75-workbench/probe/
COPY probe/p8/nvidia-pstated /usr/local/bin/nvidia-pstated
COPY probe/p8/nvidia-pstated.NOTICE /opt/sm75-workbench/probe/p8/nvidia-pstated.NOTICE
COPY probe/p8/LICENSE-GPL-3.0.txt /opt/sm75-workbench/probe/p8/LICENSE-GPL-3.0.txt
EOF
  if [[ "$with_lib" == "1" ]]; then
    printf 'COPY libnvidia-api.so.1 /usr/local/nvidia/lib64/libnvidia-api.so.1\n'
  fi
  cat <<EOF
RUN set -eux; \\
    chmod 0755 /usr/local/bin/nvidia-pstated /opt/sm75-workbench/probe/pstate-supervisor.sh /opt/sm75-workbench/probe/deploy/probe-entrypoint.sh; \\
EOF
  if [[ "$with_lib" == "1" ]]; then
    printf '    echo "/usr/local/nvidia/lib64" > /etc/ld.so.conf.d/sm75-nvidia-lib64.conf; ldconfig; \\\n'
  fi
  cat <<EOF
    echo "${CORE_SHA}  /opt/sm75-workbench/probe/probe_core.py" | sha256sum -c -; \\
    echo "${PSTATED_SHA}  /usr/local/bin/nvidia-pstated" | sha256sum -c -; \\
    echo "${SUP_SHA}  /opt/sm75-workbench/probe/pstate-supervisor.sh" | sha256sum -c -; \\
    bash -n /opt/sm75-workbench/probe/pstate-supervisor.sh; \\
    bash -n /opt/sm75-workbench/probe/deploy/probe-entrypoint.sh; \\
    test -f /opt/sm75-workbench/probe/manifest.json; \\
    test -z "\$(find /opt/sm75-workbench/probe -name __pycache__ -o -name '*.pyc')"
COPY probe/deploy/probe-entrypoint.sh /opt/sm75-workbench/probe/probe-entrypoint.sh
COPY orig-exec.json /opt/sm75-workbench/probe/orig-exec.json
ENV SM75_PROBE_SCRIPT=/opt/sm75-workbench/probe/sm75_engine_probe.py \\
    SM75_PROBE_MANIFEST=/opt/sm75-workbench/probe/manifest.json
LABEL io.sm75.panel.release="${PANEL_RELEASE}" \\
      io.sm75.probe.version="${PROBE_VERSION}" \\
      io.sm75.probe.package="${PKG_VERSION}" \\
      io.sm75.probe.core.sha256="${CORE_SHA}" \\
      io.sm75.probe.p8.pstated.sha256="${PSTATED_SHA}" \\
      io.sm75.probe.base="${IMAGE}" \\
      io.sm75.p8.nvapi="${nvapi_label}"
ENTRYPOINT ["/opt/sm75-workbench/probe/deploy/probe-entrypoint.sh"]
EOF
}

overlay_env_example_content() {
  cat <<EOF
# GPUStack 模型行 env 示例（overlay 模式；<...> 占位需替换；token/key 不写入示例文件）
SM75_PANEL_URL=${PANEL_URL:-http://<控制机>:1615/api/engine/v1/report}
SM75_PANEL_TOKEN=<与面板 SM75_PROBE_TOKEN 同值>
SM75_ENGINE_ID=${ENGINE_ID:-<行名/引擎标识>}
SM75_ENGINE_RUNTIME=${ENGINE_RUNTIME:-sm75}
SM75_ENGINE_URL=${ENGINE_URL}
SM75_ENGINE_ADVERTISE_URL=${ADVERTISE_URL:-http://<GPU机>:<对外port>}
SM75_ENGINE_MODEL=${ENGINE_MODEL:-<模型名>}
SM75_PROBE_INTERVAL_S=2
SM75_PROBE_P2P=1
SM75_PROBE_MODEL_ACCESS=1
POWER_MODE=pstate
PSTATE_GPUS=${PSTATE_GPUS}
PSTATE_HIGH=${PSTATE_HIGH}
PSTATE_LOW=${PSTATE_LOW}
PSTATE_IDLE_TIMEOUT=${PSTATE_IDLE_TIMEOUT}
PSTATE_UTIL=${PSTATE_UTIL}
PSTATE_CONFIRM=${PSTATE_CONFIRM}
PSTATE_POLL=${PSTATE_POLL}
PSTATE_METRICS_URL=${PSTATE_METRICS_URL:-${ENGINE_URL%/}/metrics}
PSTATE_CMD_FILE=/tmp/pstate-command.json
PSTATE_STATE_FILE=/tmp/pstate-state.json
PSTATE_PID_FILE=/tmp/pstate-supervisor.pid
SM75_PROBE_P8_CMD_FILE=/tmp/pstate-command.json
SM75_PROBE_PSTATE_STATE_FILE=/tmp/pstate-state.json
SM75_PROBE_IDLE_TIMEOUT_S=${PSTATE_IDLE_TIMEOUT}
SM75_PROBE_P8_STUB=0
EOF
}

print_overlay_next_steps() {
  step "下一步"
  cat <<EOF
1) 新镜像：$TAG（base=$IMAGE；回退看 label io.sm75.probe.base）
2) GPUStack：把 $TAG 注册为新后端版本/模型行（不要覆盖在役旧 tag）；行 env 示例：$WORKDIR/env.gpustack-row.example（占位需替换）
3) env 摘要：SM75_PANEL_URL=${PANEL_URL:-<未设置>} SM75_PANEL_TOKEN=$(token_summary) SM75_ENGINE_URL=$ENGINE_URL SM75_ENGINE_ADVERTISE_URL=${ADVERTISE_URL:-<跨机必填>} $(key_summary)
4) 复核：bash $SCRIPT_DIR/deploy-probe.sh check --image $TAG
5) 回退：docker image inspect --format '{{index .Config.Labels "io.sm75.probe.base"}}' $TAG；GPUStack 行/后端改回该 base 镜像
EOF
}

overlay_mode() {
  if [[ -z "$IMAGE" ]]; then
    die 2 "overlay 需要 --image <引擎镜像>"
  fi
  load_manifest_meta
  verify_local_anchors
  local new_tag="$TAG"
  if [[ -z "$new_tag" ]]; then
    new_tag="${IMAGE}-probe-${PROBE_VERSION}"
  fi
  TAG="$new_tag"
  local df_path="$WORKDIR/Dockerfile.overlay"

  local nvapi_path=""
  local lib_flag="0"
  if nvapi_path="$(detect_nvapi 2>/dev/null)"; then lib_flag="1"; else warn_nvapi_missing; fi

  if [[ "$DRY_RUN" == 1 ]]; then
    step "overlay 模式（--dry-run：不执行 docker、不写文件）"
    info "基础镜像：$IMAGE（实跑时 docker image inspect 读 Entrypoint/Cmd 写 orig-exec.json）"
    info "输出 tag：$new_tag（目标 tag 已存在即早退 rc=3，不覆盖）"
    if [[ "$lib_flag" == "1" ]]; then info "libnvidia-api：将 COPY $nvapi_path → /usr/local/nvidia/lib64/libnvidia-api.so.1（注意与宿主驱动版本匹配）"; else warn_nvapi_missing; fi
    printf '\n--- %s（预览）---\n' "$df_path"
    overlay_dockerfile_content "$lib_flag"
    printf '\n--- %s（预览）---\n' "$WORKDIR/env.gpustack-row.example"
    overlay_env_example_content
    printf '\n--- 将执行 ---\n'
    printf 'docker image inspect --format %s %s > %s/orig-exec.json（合成 Entrypoint/Cmd）\n' "'{{json .Config.Entrypoint}}'" "$IMAGE" "$WORKDIR"
    printf 'docker build -f %s -t %s %s\n' "$df_path" "$new_tag" "$WORKDIR"
    printf 'docker run --rm --entrypoint sh %s -c "sha256sum /opt/sm75-workbench/probe/probe_core.py /opt/sm75-workbench/probe/pstate-supervisor.sh /usr/local/bin/nvidia-pstated"\n' "$new_tag"
    warn_cross_host
    print_overlay_next_steps
    return 0
  fi

  require_docker
  step "overlay 准备（image=$IMAGE tag=$new_tag workdir=$WORKDIR）"
  if docker image inspect -f '{{.Id}}' "$new_tag" >/dev/null 2>&1; then
    fail "目标 tag 已存在：$new_tag（不覆盖旧 tag；请用 --tag 换名或 check 现有镜像）"
    return 3
  fi
  if ! docker image inspect -f '{{.Id}}' "$IMAGE" >/dev/null 2>&1; then
    die 3 "引擎基础镜像不存在或无法 inspect：$IMAGE"
  fi
  local ep_json cmd_json
  ep_json="$(docker image inspect -f '{{json .Config.Entrypoint}}' "$IMAGE" 2>/dev/null || true)"
  cmd_json="$(docker image inspect -f '{{json .Config.Cmd}}' "$IMAGE" 2>/dev/null || true)"
  if [[ -z "$ep_json" ]]; then ep_json="null"; fi
  if [[ -z "$cmd_json" ]]; then cmd_json="null"; fi

  mkdir -p "$WORKDIR"
  write_marker "mode=overlay tag=$new_tag" || true
  copy_probe_bundle "$WORKDIR/probe"
  printf '{"image":"%s","Entrypoint":%s,"Cmd":%s}\n' "$IMAGE" "$ep_json" "$cmd_json" | write_if_changed "$WORKDIR/orig-exec.json" "orig-exec.json"
  if [[ "$lib_flag" == "1" && -n "$nvapi_path" ]]; then
    cp -f "$nvapi_path" "$WORKDIR/libnvidia-api.so.1" || die 4 "复制 libnvidia-api.so.1 失败：$nvapi_path"
    ok "已复制 libnvidia-api.so.1（来自 $nvapi_path；请确认与宿主驱动版本一致）"
  fi
  overlay_dockerfile_content "$lib_flag" | write_if_changed "$df_path" "Dockerfile.overlay"
  overlay_env_example_content | write_if_changed "$WORKDIR/env.gpustack-row.example" "env.gpustack-row.example"

  step "构建薄层镜像"
  docker build -f "$df_path" -t "$new_tag" "$WORKDIR" || die 4 "docker build 失败（$new_tag）"
  ok "薄层镜像已构建：$new_tag"

  step "构建后 sha 复核"
  local verify_out
  verify_out="$(docker run --rm --entrypoint sh "$new_tag" -c 'sha256sum /opt/sm75-workbench/probe/probe_core.py /opt/sm75-workbench/probe/pstate-supervisor.sh /usr/local/bin/nvidia-pstated' 2>/dev/null || true)"
  if ! grep -qF "$CORE_SHA" <<< "$verify_out"; then
    die 4 "构建后复核失败：probe_core.py sha 未匹配 manifest（$CORE_SHA）"
  fi
  if ! grep -qF "$SUP_SHA" <<< "$verify_out"; then
    die 4 "构建后复核失败：pstate-supervisor.sh sha 未匹配 manifest（$SUP_SHA）"
  fi
  if ! grep -qF "$PSTATED_SHA" <<< "$verify_out"; then
    die 4 "构建后复核失败：/usr/local/bin/nvidia-pstated sha 未匹配 manifest（$PSTATED_SHA）"
  fi
  ok "构建后 sha 复核 PASS（probe_core/supervisor/nvidia-pstated）"
  warn_cross_host
  print_overlay_next_steps
  return 0
}

# ============================================================
# check 模式
# ============================================================
build_remote_image_check() {
  cat <<'REMOTE'
set -u
P="/opt/sm75-workbench/probe"
sha_of() { if [ -f "$1" ]; then sha256sum "$1" 2>/dev/null | awk '{print $1}'; else echo ""; fi; }
echo "PROBE_CORE_SHA=$(sha_of "$P/probe_core.py")"
echo "SUPERVISOR_SHA=$(sha_of "$P/pstate-supervisor.sh")"
echo "PSTATED_SHA=$(sha_of /usr/local/bin/nvidia-pstated)"
echo "PROBE_FILE_COUNT=$(find "$P" -type f 2>/dev/null | wc -l | tr -d ' ')"
echo "PYCACHE_COUNT=$(find "$P" \( -name __pycache__ -o -name '*.pyc' \) 2>/dev/null | wc -l | tr -d ' ')"
if [ -f "$P/manifest.json" ]; then echo "MANIFEST_PRESENT=1"; else echo "MANIFEST_PRESENT=0"; fi
if [ -x /usr/local/bin/nvidia-pstated ]; then echo "PSTATED_EXEC=1"; else echo "PSTATED_EXEC=0"; fi
if [ -x "$P/pstate-supervisor.sh" ]; then echo "SUPERVISOR_EXEC=1"; else echo "SUPERVISOR_EXEC=0"; fi
if [ -x "$P/deploy/probe-entrypoint.sh" ]; then echo "ENTRYPOINT_EXEC=1"; else echo "ENTRYPOINT_EXEC=0"; fi
if [ -f "$P/p8/nvidia-pstated.NOTICE" ] || [ -f "$P/p8/NOTICE" ]; then echo "NOTICE_PRESENT=1"; else echo "NOTICE_PRESENT=0"; fi
if [ -f "$P/p8/LICENSE-GPL-3.0.txt" ]; then echo "LICENSE_PRESENT=1"; else echo "LICENSE_PRESENT=0"; fi
if bash -n "$P/pstate-supervisor.sh" 2>/dev/null; then echo "SUPERVISOR_SYNTAX=1"; else echo "SUPERVISOR_SYNTAX=0"; fi
if bash -n "$P/deploy/probe-entrypoint.sh" 2>/dev/null; then echo "ENTRYPOINT_SYNTAX=1"; else echo "ENTRYPOINT_SYNTAX=0"; fi
REMOTE
}

build_remote_container_check() {
  cat <<'REMOTE'
set -u
echo "PANEL_URL=${SM75_PANEL_URL:-}"
echo "PANEL_TOKEN_LEN=${#SM75_PANEL_TOKEN}"
echo "ENGINE_URL=${SM75_ENGINE_URL:-}"
echo "ENGINE_ADVERTISE_URL=${SM75_ENGINE_ADVERTISE_URL:-}"
echo "ENGINE_MODEL=${SM75_ENGINE_MODEL:-}"
echo "ENGINE_ID=${SM75_ENGINE_ID:-}"
echo "POWER_MODE=${POWER_MODE:-}"
echo "PSTATE_GPUS=${PSTATE_GPUS:-}"
echo "P8_STUB=${SM75_PROBE_P8_STUB:-0}"
echo "PSTATE_DISABLE=${SM75_PSTATE_DISABLE:-0}"
echo "PROBE_PROCS=$(pgrep -f 'from probe_core import main' 2>/dev/null | wc -l | tr -d ' ')"
echo "SUPERVISOR_PROCS=$(pgrep -f 'pstate-supervisor.sh' 2>/dev/null | wc -l | tr -d ' ')"
if [ -f /tmp/pstate-state.json ]; then
  m=$(sed -n 's/.*"mode":"\([a-z]*\)".*/\1/p' /tmp/pstate-state.json | head -n 1)
  echo "STATE_MODE=${m:-invalid}"
else
  echo "STATE_MODE=absent"
fi
if (command -v ldconfig >/dev/null 2>&1 && ldconfig -p 2>/dev/null | grep -q 'libnvidia-api.so.1') || [ -e /usr/lib/x86_64-linux-gnu/libnvidia-api.so.1 ] || [ -e /usr/local/nvidia/lib64/libnvidia-api.so.1 ]; then
  echo "LIB_NVIDIA_API=1"
else
  echo "LIB_NVIDIA_API=0"
fi
REMOTE
}

parse_kv_into() {
  local raw="$1"
  while IFS= read -r line; do
    if [[ "$line" == *=* ]]; then
      KV["${line%%=*}"]="${line#*=}"
    fi
  done <<< "$raw"
}

declare -A KV=()

check_image_mode() {
  local image="$1"
  require_docker
  if ! docker image inspect -f '{{.Id}}' "$image" >/dev/null 2>&1; then
    die 3 "镜像不存在：$image"
  fi
  local remote out
  remote="$(build_remote_image_check)"
  if ! out="$(docker run --rm --entrypoint sh "$image" -c "$remote" 2>&1)"; then
    die 4 "docker run 校验失败（$image）：$(printf '%s' "$out" | head -n 3)"
  fi
  KV=()
  parse_kv_into "$out"
  [ -n "${KV[*]:-}" ] || true

  reset_check_state
  local files_count
  files_count="$(manifest_files_count)"
  local expect_count=$((files_count + 1))

  if [[ "${KV[PROBE_CORE_SHA]:-}" == "$CORE_SHA" ]]; then add_check PASS "probe_core.py sha = manifest" "${CORE_SHA:0:12}"; else add_check FAIL "probe_core.py sha = manifest" "实=${KV[PROBE_CORE_SHA]:-缺失} 期望=$CORE_SHA"; fi
  if [[ "${KV[SUPERVISOR_SHA]:-}" == "$SUP_SHA" ]]; then add_check PASS "pstate-supervisor.sh sha = manifest" "${SUP_SHA:0:12}"; else add_check FAIL "pstate-supervisor.sh sha = manifest" "实=${KV[SUPERVISOR_SHA]:-缺失} 期望=$SUP_SHA"; fi
  if [[ "${KV[PSTATED_SHA]:-}" == "$PSTATED_SHA" ]]; then add_check PASS "/usr/local/bin/nvidia-pstated sha = manifest" "${PSTATED_SHA:0:12}"; else add_check FAIL "/usr/local/bin/nvidia-pstated sha = manifest" "实=${KV[PSTATED_SHA]:-缺失} 期望=$PSTATED_SHA"; fi
  if [[ "${KV[PROBE_FILE_COUNT]:-0}" == "$expect_count" ]]; then add_check PASS "probe/ 文件数 = manifest files+1" "${KV[PROBE_FILE_COUNT]:-0}/${expect_count}"; else add_check FAIL "probe/ 文件数 = manifest files+1" "实=${KV[PROBE_FILE_COUNT]:-0} 期望=$expect_count"; fi
  if [[ "${KV[PYCACHE_COUNT]:-x}" == "0" ]]; then add_check PASS "__pycache__/*.pyc = 0"; else add_check FAIL "__pycache__/*.pyc = 0" "实=${KV[PYCACHE_COUNT]:-缺失}"; fi
  if [[ "${KV[MANIFEST_PRESENT]:-0}" == "1" ]]; then add_check PASS "manifest.json 存在"; else add_check FAIL "manifest.json 存在"; fi
  if [[ "${KV[PSTATED_EXEC]:-0}" == "1" ]]; then add_check PASS "/usr/local/bin/nvidia-pstated 可执行"; else add_check FAIL "/usr/local/bin/nvidia-pstated 可执行"; fi
  if [[ "${KV[SUPERVISOR_EXEC]:-0}" == "1" ]]; then add_check PASS "pstate-supervisor.sh 可执行"; else add_check FAIL "pstate-supervisor.sh 可执行"; fi
  if [[ "${KV[ENTRYPOINT_EXEC]:-0}" == "1" ]]; then add_check PASS "probe-entrypoint.sh 可执行"; else add_check FAIL "probe-entrypoint.sh 可执行"; fi
  if [[ "${KV[NOTICE_PRESENT]:-0}" == "1" ]]; then add_check PASS "p8 NOTICE 存在"; else add_check FAIL "p8 NOTICE 存在"; fi
  if [[ "${KV[LICENSE_PRESENT]:-0}" == "1" ]]; then add_check PASS "p8 LICENSE-GPL-3.0.txt 存在"; else add_check FAIL "p8 LICENSE-GPL-3.0.txt 存在"; fi
  if [[ "${KV[SUPERVISOR_SYNTAX]:-0}" == "1" ]]; then add_check PASS "pstate-supervisor.sh bash -n"; else add_check FAIL "pstate-supervisor.sh bash -n"; fi
  if [[ "${KV[ENTRYPOINT_SYNTAX]:-0}" == "1" ]]; then add_check PASS "probe-entrypoint.sh bash -n"; else add_check FAIL "probe-entrypoint.sh bash -n"; fi
  emit_check_result "CHECK"
}

check_container_mode() {
  local cname="$1"
  require_docker
  if ! docker container inspect -f '{{.Id}}' "$cname" >/dev/null 2>&1; then
    die 3 "容器不存在：$cname"
  fi
  local remote out
  remote="$(build_remote_container_check)"
  if ! out="$(docker exec "$cname" sh -c "$remote" 2>&1)"; then
    die 4 "docker exec 校验失败（$cname）：$(printf '%s' "$out" | head -n 3)"
  fi
  KV=()
  parse_kv_into "$out"

  reset_check_state
  local probe_procs="${KV[PROBE_PROCS]:-0}"
  local sup_procs="${KV[SUPERVISOR_PROCS]:-0}"
  local token_len="${KV[PANEL_TOKEN_LEN]:-0}"
  local panel_url="${KV[PANEL_URL]:-}"
  local engine_url="${KV[ENGINE_URL]:-}"
  local adv_url="${KV[ENGINE_ADVERTISE_URL]:-}"
  local power_mode="${KV[POWER_MODE]:-}"
  local pstate_gpus="${KV[PSTATE_GPUS]:-}"
  local p8_stub="${KV[P8_STUB]:-0}"
  local pstate_disable="${KV[PSTATE_DISABLE]:-0}"
  local state_mode="${KV[STATE_MODE]:-absent}"
  local lib_nvapi="${KV[LIB_NVIDIA_API]:-0}"

  if [[ "$JSON" != 1 ]]; then info "env 摘要（$cname）：SM75_PANEL_URL=${panel_url:-<空>} SM75_PANEL_TOKEN=$(if [[ "$token_len" -gt 0 ]]; then printf 'set(len=%s)' "$token_len"; else printf 'unset'; fi) SM75_ENGINE_URL=${engine_url:-<空>} SM75_ENGINE_ADVERTISE_URL=${adv_url:-<空>} SM75_ENGINE_MODEL=${KV[ENGINE_MODEL]:-<空>} POWER_MODE=${power_mode:-<空>} PSTATE_GPUS=${pstate_gpus:-<空>} SM75_PROBE_P8_STUB=${p8_stub} STATE_MODE=${state_mode}"; fi

  if [[ "$probe_procs" -ge 1 ]]; then add_check PASS "探针进程运行（from probe_core import main）" "procs=$probe_procs"; else add_check FAIL "探针进程运行（from probe_core import main）" "procs=$probe_procs"; fi
  if [[ -n "$panel_url" ]]; then add_check PASS "SM75_PANEL_URL 已设置"; else add_check FAIL "SM75_PANEL_URL 已设置" "为空 → 探针 dry-run 不上报"; fi
  if [[ "$token_len" -gt 0 ]]; then add_check PASS "SM75_PANEL_TOKEN 已设置" "set(len=$token_len)"; else add_check FAIL "SM75_PANEL_TOKEN 已设置" "为空 → 面板 401"; fi
  if [[ "$power_mode" == "pstate" && -n "$pstate_gpus" && "$pstate_disable" != "1" && "$p8_stub" != "1" ]]; then
    if [[ "$sup_procs" -ge 1 ]]; then add_check PASS "P8 supervisor 运行" "procs=$sup_procs"; else add_check FAIL "P8 supervisor 运行" "要求 P8（POWER_MODE=pstate）但 procs=0"; fi
  fi

  local adv_low="${adv_url,,}" eng_low="${engine_url,,}"
  if [[ -z "$adv_url" && ( "$eng_low" == *127.0.0.1* || "$eng_low" == *localhost* ) ]]; then
    add_warn "SM75_ENGINE_ADVERTISE_URL 缺失且 SM75_ENGINE_URL 含 127.0.0.1：跨机时 model_access.baseUrl 不可达"
  elif [[ -n "$adv_url" && ( "$adv_low" == *127.0.0.1* || "$adv_low" == *localhost* ) ]]; then
    add_warn "SM75_ENGINE_ADVERTISE_URL 含 127.0.0.1/localhost：跨机时 model_access.baseUrl 不可达"
  fi
  if [[ "$lib_nvapi" != "1" ]]; then
    add_warn "libnvidia-api.so.1 缺失：P8 的 nvidia-pstated 可能无法启动（--nvapi-lib 或 NVIDIA_DRIVER_CAPABILITIES=compute,utility）"
  fi
  if [[ "$power_mode" == "pstate" && -z "$pstate_gpus" ]]; then
    add_warn "POWER_MODE=pstate 但 PSTATE_GPUS 为空：supervisor 不会启动"
  fi
  case "$state_mode" in
    idle|active|pending) add_check PASS "/tmp/pstate-state.json mode=$state_mode" ;;
    absent)
      if [[ "$power_mode" == "pstate" ]]; then
        add_warn "/tmp/pstate-state.json 未见：supervisor 未就绪或未运行（POWER_MODE=pstate）"
      else
        if [[ "$JSON" != 1 ]]; then info "state 文件不存在：P8 未启用（sidecar 默认降级属正常，power.state=null）"; fi
      fi ;;
    *) add_warn "/tmp/pstate-state.json mode 非法：$state_mode" ;;
  esac
  emit_check_result "CHECK"
}

check_bundle_mode() {
  local dir="$1"
  if [[ ! -d "$dir" ]]; then
    die 3 "离线包目录不存在：$dir"
  fi
  reset_check_state
  verify_bundle_into_checks "$dir"
  emit_check_result "CHECK"
}

check_mode() {
  load_manifest_meta
  local targets=0
  if [[ -n "$IMAGE" ]]; then targets=$((targets + 1)); fi
  if [[ -n "$CONTAINER" ]]; then targets=$((targets + 1)); fi
  if [[ -n "$BUNDLE" ]]; then targets=$((targets + 1)); fi
  if [[ "$targets" -eq 0 ]]; then
    die 2 "check 需要指定一个目标：--image <tag> | --container <name> | --bundle <dir>"
  fi
  if [[ "$targets" -gt 1 ]]; then
    die 2 "check 只能指定一个目标（--image/--container/--bundle 三选一）"
  fi
  if [[ "$JSON" == 1 ]] && ! command -v python3 >/dev/null 2>&1; then
    die 3 "--json 需要 python3"
  fi
  if [[ "$JSON" != 1 ]]; then step "check"; fi
  if [[ -n "$IMAGE" ]]; then
    check_image_mode "$IMAGE"
  elif [[ -n "$CONTAINER" ]]; then
    check_container_mode "$CONTAINER"
  else
    check_bundle_mode "$BUNDLE"
  fi
}

# ============================================================
# uninstall 模式
# ============================================================
uninstall_mode() {
  local target="${CONTAINER:-$NAME}"
  step "uninstall（dry-run=$DRY_RUN）"
  if [[ "$DRY_RUN" == 1 ]]; then
    if [[ -n "$REMOVE_IMAGE" ]]; then
      info "[dry-run] 检查镜像 $REMOVE_IMAGE 是否存在；读取 label io.sm75.probe.base；检查容器引用（docker ps -a --filter ancestor=$REMOVE_IMAGE）；无引用则 docker rmi $REMOVE_IMAGE"
    fi
    if [[ -z "$REMOVE_IMAGE" || "$NAME_EXPLICIT" == 1 || "$CONTAINER_EXPLICIT" == 1 ]]; then
      info "[dry-run] 若容器 $target 存在且受管（label io.sm75.probe.managed=1）：docker rm -f $target；不存在则 [SKIP] not present"
    fi
    if [[ "$CLEAN_WORKDIR" == 1 ]]; then
      info "[dry-run] 若 $WORKDIR 含 .sm75-probe-deploy 标记（或 --force）：rm -rf $WORKDIR"
    fi
    return 0
  fi

  require_docker
  if [[ -n "$REMOVE_IMAGE" ]]; then
    if docker image inspect -f '{{.Id}}' "$REMOVE_IMAGE" >/dev/null 2>&1; then
      local base
      base="$(docker image inspect -f '{{index .Config.Labels "io.sm75.probe.base"}}' "$REMOVE_IMAGE" 2>/dev/null || true)"
      if [[ "$base" == "<no value>" ]]; then base=""; fi
      if [[ -n "$base" ]]; then
        ok "回退 base 镜像：$base（GPUStack 行/后端改回该镜像）"
      else
        warn "镜像缺 io.sm75.probe.base label（可能不是 overlay 生成）"
      fi
      if [[ "$FORCE" != 1 ]]; then
        local users
        users="$(docker ps -a --filter "ancestor=$REMOVE_IMAGE" --format '{{.Names}}' 2>/dev/null || true)"
        if [[ -n "$users" ]]; then
          fail "镜像 $REMOVE_IMAGE 仍被容器引用：$(printf '%s' "$users" | tr '\n' ' ')；先停删容器再加 --force（或不用 --force）"
          return 3
        fi
      fi
      docker rmi "$REMOVE_IMAGE" >/dev/null || die 4 "docker rmi 失败：$REMOVE_IMAGE"
      ok "已删除镜像 $REMOVE_IMAGE"
    else
      skip "not present（镜像 $REMOVE_IMAGE 不存在）"
    fi
  fi

  if [[ -z "$REMOVE_IMAGE" || "$NAME_EXPLICIT" == 1 || "$CONTAINER_EXPLICIT" == 1 ]]; then
    local existing managed
    existing="$(docker container inspect -f '{{.Id}}' "$target" 2>/dev/null || true)"
    if [[ -z "$existing" ]]; then
      skip "not present（容器 $target 不存在）"
    else
      managed="$(docker container inspect -f '{{index .Config.Labels "io.sm75.probe.managed"}}' "$target" 2>/dev/null || true)"
      if [[ "$managed" != "1" && "$FORCE" != 1 ]]; then
        die 3 "容器 $target 不是本脚本创建（缺 label io.sm75.probe.managed=1）；拒绝删除（确认后 --force）"
      fi
      docker rm -f "$target" >/dev/null || die 4 "docker rm 失败：$target"
      ok "已删除容器 $target"
    fi
  fi

  if [[ "$CLEAN_WORKDIR" == 1 ]]; then
    if [[ -d "$WORKDIR" ]]; then
      if [[ -f "$WORKDIR/.sm75-probe-deploy" || "$FORCE" == 1 ]]; then
        if [[ "$WORKDIR" == "/" || -z "$WORKDIR" ]]; then
          die 2 "拒绝删除根目录"
        fi
        rm -rf "$WORKDIR" || die 4 "删除 workdir 失败：$WORKDIR"
        ok "已删除生成物目录 $WORKDIR"
      else
        warn "未删除 $WORKDIR：缺少 .sm75-probe-deploy 标记（确认后用 --force）"
      fi
    else
      skip "not present（workdir $WORKDIR 不存在）"
    fi
  fi
  info "提示：overlay 回退不改 GPUStack 行/路由（本脚本只输出 base label 指引）；在役旧 tag 一律保留。"
  return 0
}

# ============================================================
# verify-bundle 模式
# ============================================================
verify_bundle_mode() {
  local dir="${BUNDLE:-$PROBE_DIR}"
  if [[ "$JSON" != 1 ]]; then step "verify-bundle（$dir）"; fi
  if [[ ! -d "$dir" ]]; then
    die 3 "离线包目录不存在：$dir"
  fi
  reset_check_state
  verify_bundle_into_checks "$dir"
  if emit_check_result "BUNDLE_VERIFY"; then
    return 0
  fi
  return 3
}

# ---------- 主入口 ----------
main() {
  parse_cli "$@"
  finalize_common
  case "$MODE" in
    sidecar) sidecar_mode ;;
    overlay) overlay_mode ;;
    check) check_mode ;;
    uninstall) uninstall_mode ;;
    verify-bundle) verify_bundle_mode ;;
    *) die 2 "未知模式：$MODE" ;;
  esac
}

main "$@"
