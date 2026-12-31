#!/usr/bin/env bash
# deploy-panel-stack-v1.sh — SM75 面板栈组件化一键部署（panel / search / bench）
#
# 用法：bash panel/scripts/deploy-panel-stack-v1.sh [选项]
#
# 组件（--components，逗号分隔；panel 可省略仍自动包含）：
#   panel   sm75-panel（1 容器）
#   search  firecrawl-api firecrawl-playwright firecrawl-redis firecrawl-rabbitmq
#           firecrawl-postgres searxng（6 容器；搜索栈 6 镜像）
#   bench   sm75-bench-bugfind sm75-bench-cli sm75-bench-hermes（3 容器；BenchLocal 验证器）
#
# 选项：
#   --components LIST     选择组件（panel|search|bench，逗号分隔；all = 全部）
#   --panel-only          仅面板（等价 --components panel；兼容旧参数）
#   --with-search         追加 search；--with-bench 追加 bench
#   --list-components     打印组件/服务/镜像清单后退出
#   --dry-run             只打印计划/校验，不写 .env、不建网络、不 up
#   --no-up               只准备 .env（不建网络、不启动容器）
#   --non-interactive     非交互；未给组件参数时默认 panel+search（缺镜像则失败并指引）
#   --skip-contact-url    允许 SEARXNG_CONTACT_URL 留空（仅 search 组件需要）
#   --env-file FILE       指定 .env 路径（默认 panel/.env）
#   --help                显示帮助
#   （未选 search 时统一加 --no-deps，不连带拉起搜索栈；如 --panel-only / --components panel,bench）
# 退出码：0 成功／2 参数或依赖错误／3 校验·必填·镜像缺失·健康检查超时

set -euo pipefail
umask 077

DRY_RUN=false
NO_UP=false
NON_INTERACTIVE=false
SKIP_CONTACT_URL=false
ENV_FILE=""
SHOW_HELP=false
LIST_COMPONENTS=false
COMPONENTS_SPEC=""
PANEL_ONLY_FLAG=false
WITH_SEARCH=false
WITH_BENCH=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --no-up) NO_UP=true; shift ;;
    --panel-only) PANEL_ONLY_FLAG=true; shift ;;
    --with-search) WITH_SEARCH=true; shift ;;
    --with-bench) WITH_BENCH=true; shift ;;
    --list-components) LIST_COMPONENTS=true; shift ;;
    --non-interactive) NON_INTERACTIVE=true; shift ;;
    --skip-contact-url) SKIP_CONTACT_URL=true; shift ;;
    --components)
      [ $# -ge 2 ] || { echo "ERROR: --components 需要参数（panel|search|bench，逗号分隔）" >&2; exit 2; }
      COMPONENTS_SPEC="$2"; shift 2 ;;
    --components=*) COMPONENTS_SPEC="${1#*=}"; shift ;;
    --env-file)
      [ $# -ge 2 ] || { echo "ERROR: --env-file 需要路径参数" >&2; exit 2; }
      ENV_FILE="$2"; shift 2 ;;
    --env-file=*) ENV_FILE="${1#*=}"; shift ;;
    --help) SHOW_HELP=true; shift ;;
    *) echo "ERROR: 未知选项 $1" >&2; exit 2 ;;
  esac
done

if [[ "$SHOW_HELP" == true ]]; then
  sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
fi

SERVICES_PANEL="sm75-panel"
SERVICES_SEARCH="firecrawl-api firecrawl-playwright firecrawl-redis firecrawl-rabbitmq firecrawl-postgres searxng"
SERVICES_BENCH="sm75-bench-bugfind sm75-bench-cli sm75-bench-hermes"

if [[ "$LIST_COMPONENTS" == true ]]; then
  cat <<'EOF'
组件       服务数  服务                                                                              默认镜像
panel      1       sm75-panel                                                                         sm75-panel:v58
search     6       firecrawl-api firecrawl-playwright firecrawl-redis firecrawl-rabbitmq firecrawl-postgres searxng
                    sm75-firecrawl:v2.11.987-f9f78be / sm75-firecrawl-playwright:2.0-20261225 /
                    sm75-firecrawl-nuq-postgres:17 / sm75-searxng:2026.12.26-34c1913-cnfix1 /
                    redis:alpine / rabbitmq:3-management
bench      3       sm75-bench-bugfind sm75-bench-cli sm75-bench-hermes                            sm75-bench:20261228-v1
说明：panel 始终包含；--components panel,search 为推荐默认（7 容器）；bench 为可选（需 BenchLocal 验证器镜像）。
EOF
  exit 0
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PANEL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
if [[ ! -f "$PANEL_DIR/docker-compose.stack.yml" ]]; then
  echo "ERROR: panel 目录缺少 docker-compose.stack.yml（$PANEL_DIR）" >&2
  exit 2
fi

if [[ -z "$ENV_FILE" ]]; then
  ENV_FILE="$PANEL_DIR/.env"
else
  case "$ENV_FILE" in
    /*|[A-Za-z]:*) ;;
    *) ENV_FILE="$(pwd)/$ENV_FILE" ;;
  esac
fi

EXAMPLE_FILE="$PANEL_DIR/.env.stack.example"
COMPOSE_FILE="$PANEL_DIR/docker-compose.stack.yml"
if [[ ! -f "$EXAMPLE_FILE" ]]; then
  echo "ERROR: .env.stack.example 不存在：$EXAMPLE_FILE" >&2
  exit 2
fi

# —— 安全读取 / 写入 .env 键值（不 source/eval）——
get_env_value() {
  local key="$1" file="$2"
  [[ -f "$file" ]] || { printf ''; return 0; }
  awk -F= -v k="$key" '
    /^[[:space:]]*#/ { next }
    /^[[:space:]]*$/ { next }
    {
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", $1)
      if ($1 == k) {
        val = substr($0, index($0, "=")+1)
        gsub(/^["'\''"]|["'\''"]$/, "", val)
        print val
        exit
      }
    }
  ' "$file" 2>/dev/null || true
}

set_env_value() {
  local key="$1" value="$2" file="$3" tmp_file="${3}.tmp.$$"
  cp "$file" "$tmp_file"
  awk -v k="$key" -v v="$value" '
    /^[[:space:]]*#/ { print; next }
    {
      p = index($0, "=")
      if (p > 0) {
        n = substr($0, 1, p - 1)
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", n)
        if (n == k) {
          if (!done) { print k "=" v; done = 1 }
          next
        }
      }
      print
    }
    END { if (!done) print k "=" v }
  ' "$file" > "$tmp_file"
  mv "$tmp_file" "$file"
  chmod 600 "$file"
}

env_or_default() {
  local v=""
  if [[ -f "$ENV_FILE" ]]; then v="$(get_env_value "$1" "$ENV_FILE")"; fi
  if [[ -z "$v" ]]; then printf '%s' "$2"; else printf '%s' "$v"; fi
}

image_of_panel() { env_or_default "SM75_PANEL_IMAGE" "sm75-panel:v58"; }
image_of_bench() { env_or_default "SM75_BENCH_IMAGE" "sm75-bench:20261228-v1"; }
search_images() {
  env_or_default "SM75_FIRECRAWL_IMAGE" "sm75-firecrawl:v2.11.987-f9f78be"
  echo
  env_or_default "SM75_PLAYWRIGHT_IMAGE" "sm75-firecrawl-playwright:2.0-20261225"
  echo
  env_or_default "SM75_NUQ_POSTGRES_IMAGE" "sm75-firecrawl-nuq-postgres:17"
  echo
  env_or_default "SM75_SEARXNG_IMAGE" "sm75-searxng:2026.12.26-34c1913-cnfix1"
  echo
  env_or_default "REDIS_IMAGE" "redis:alpine"
  echo
  env_or_default "RABBITMQ_IMAGE" "rabbitmq:3-management"
}

# —— 组件解析 ——
WANT_PANEL=true
WANT_SEARCH=false
WANT_BENCH=false

if [[ "$PANEL_ONLY_FLAG" == true ]]; then
  if [[ -n "$COMPONENTS_SPEC" ]]; then
    echo "ERROR: --panel-only 与 --components 不能同时使用" >&2; exit 2
  fi
  COMPONENTS_SPEC="panel"
fi

apply_spec() { # $1 = comma list
  local IFS=',' tok
  for tok in $1; do
    tok="${tok// /}"
    case "$tok" in
      "") ;;
      all) WANT_SEARCH=true; WANT_BENCH=true ;;
      panel) ;;
      search) WANT_SEARCH=true ;;
      bench) WANT_BENCH=true ;;
      *) echo "ERROR: 未知组件 '$tok'（可选：panel|search|bench|all）" >&2; exit 2 ;;
    esac
  done
}

if [[ -n "$COMPONENTS_SPEC" ]]; then
  apply_spec "$COMPONENTS_SPEC"
fi
if [[ "$WITH_SEARCH" == true ]]; then WANT_SEARCH=true; fi
if [[ "$WITH_BENCH" == true ]]; then WANT_BENCH=true; fi

EXPLICIT_COMPONENTS=false
if [[ -n "$COMPONENTS_SPEC" ]] || [[ "$WITH_SEARCH" == true ]] || [[ "$WITH_BENCH" == true ]]; then
  EXPLICIT_COMPONENTS=true
fi

if [[ "$EXPLICIT_COMPONENTS" == false ]]; then
  if [[ "$NON_INTERACTIVE" == true ]] || [[ ! -t 0 ]]; then
    # 非交互默认：panel+search（缺搜索镜像时后续前置检查会失败并给指引）
    WANT_SEARCH=true
  else
    # TTY 菜单：搜索镜像就绪则推荐 panel+search，否则推荐 panel
    DEFAULT_CHOICE=2
    if ! command -v docker &>/dev/null; then
      DEFAULT_CHOICE=1
    else
      while IFS= read -r img; do
        if [[ -n "$img" ]] && ! docker image inspect "$img" &>/dev/null; then DEFAULT_CHOICE=1; break; fi
      done < <(search_images)
    fi
    echo "选择部署组件："
    echo "  1) panel                    仅面板（1 容器；只需面板镜像）"
    echo "  2) panel+search             面板+搜索栈（7 容器；需面板镜像＋搜索栈 6 镜像）[推荐]"
    echo "  3) panel+search+bench       全部（10 容器；另需 BenchLocal 验证器镜像）"
    read -rp "请输入编号 [$DEFAULT_CHOICE]: " _choice || { echo "ERROR: 读取输入失败；可用 --components/--non-interactive 指定" >&2; exit 2; }
    _choice="${_choice:-$DEFAULT_CHOICE}"
    case "$_choice" in
      1) WANT_SEARCH=false; WANT_BENCH=false ;;
      2) WANT_SEARCH=true; WANT_BENCH=false ;;
      3) WANT_SEARCH=true; WANT_BENCH=true ;;
      *) echo "ERROR: 无效编号 $_choice" >&2; exit 2 ;;
    esac
  fi
fi

SELECTED_SERVICES="$SERVICES_PANEL"
SELECTED_COMPONENTS="panel"
if [[ "$WANT_SEARCH" == true ]]; then
  SELECTED_SERVICES="$SELECTED_SERVICES $SERVICES_SEARCH"
  SELECTED_COMPONENTS="$SELECTED_COMPONENTS,search"
fi
if [[ "$WANT_BENCH" == true ]]; then
  SELECTED_SERVICES="$SELECTED_SERVICES $SERVICES_BENCH"
  SELECTED_COMPONENTS="$SELECTED_COMPONENTS,bench"
fi

echo "=== SM75 面板栈部署（组件化） ==="
echo "Panel 目录：$PANEL_DIR"
echo "Env 文件：$ENV_FILE"
echo "模式：dry-run=$DRY_RUN no-up=$NO_UP non-interactive=$NON_INTERACTIVE skip-contact-url=$SKIP_CONTACT_URL"
echo "组件：$SELECTED_COMPONENTS"
echo "服务：$SELECTED_SERVICES"
if [[ "$WANT_SEARCH" == false ]]; then
  echo "up 方式：--no-deps（未选 search：不连带拉起搜索栈）"
else
  echo "up 方式：显式服务列表（含 search）"
fi
echo ""

# —— 镜像前置检查（真正 up 时执行；缺任一 → 退出 3，不写 .env、不起容器）——
if [[ "$DRY_RUN" == true ]]; then
  echo "[DRY-RUN] 将按选中组件检查镜像："
  echo "  panel: $(image_of_panel)"
  if [[ "$WANT_SEARCH" == true ]]; then
    while IFS= read -r img; do [[ -n "$img" ]] && echo "  search: $img"; done < <(search_images)
  fi
  if [[ "$WANT_BENCH" == true ]]; then echo "  bench: $(image_of_bench)"; fi
elif [[ "$NO_UP" == true ]]; then
  echo "[SKIP] --no-up：跳过镜像前置检查"
else
  if ! command -v docker &>/dev/null; then
    echo "ERROR: docker 未安装" >&2; exit 2
  fi
  missing=()
  pimg="$(image_of_panel)"
  docker image inspect "$pimg" &>/dev/null || missing+=("panel|$pimg|bash panel/scripts/load-panel-image-v1.sh（Release panel-v58 资产 sm75-panel-v58.tar.gz.part-*）；或路线 B2 自建镜像（本地标签 sm75-panel:v54-src，勿占用 sm75-panel:v58）并在 .env 设 SM75_PANEL_IMAGE=sm75-panel:v54-src")
  if [[ "$WANT_SEARCH" == true ]]; then
    while IFS= read -r img; do
      [[ -n "$img" ]] || continue
      docker image inspect "$img" &>/dev/null || missing+=("search|$img|bash panel/scripts/load-search-stack-v1.sh（Release panel-v58 资产 sm75-search-stack-v58.tar.gz.part-*）；或备齐 panel/vendor/{firecrawl,searxng} 源树自建")
    done < <(search_images)
  fi
  if [[ "$WANT_BENCH" == true ]]; then
    bimg="$(image_of_bench)"
    docker image inspect "$bimg" &>/dev/null || missing+=("bench|$bimg|BenchLocal 验证器镜像（约 4.1 GB，非公开 registry）：向提供方获取离线 tar 后 docker load，或用 SM75_BENCH_IMAGE 指向本地等效镜像；不需要 BenchLocal 可改用 --components panel,search 或 --panel-only")
  fi
  if [[ "${#missing[@]}" -gt 0 ]]; then
    echo "ERROR: 缺少所选组件的镜像（不启动任何容器）：" >&2
    for m in "${missing[@]}"; do
      IFS='|' read -r comp img how <<< "$m"
      echo "  - [$comp] $img" >&2
      echo "      获取：$how" >&2
    done
    echo "提示：仅面板用 --panel-only；面板+搜索用 --components panel,search" >&2
    exit 3
  fi
  echo "[OK] 镜像前置检查通过"
fi
echo ""

# —— 依赖检查 ——
if ! command -v openssl &>/dev/null; then
  echo "ERROR: openssl 未安装（用于生成随机密钥）" >&2; exit 2
fi
if [[ "$DRY_RUN" == false ]] && [[ "$NO_UP" == false ]]; then
  if ! docker compose version &>/dev/null; then
    echo "ERROR: docker compose 插件不可用" >&2; exit 2
  fi
  if ! command -v curl &>/dev/null; then
    echo "ERROR: curl 未安装（健康检查需要）" >&2; exit 2
  fi
fi

# —— 宿主端口占用预检（F4；提前提示冲突，不阻塞：同项目既有容器占用属正常，重新 up 会复用）——
echo ""
echo "[STEP 0/4] 端口占用预检..."
port_in_use() { # $1=port
  local port="$1"
  case "$port" in ''|*[!0-9]*) return 1 ;; esac   # 非数字端口不进入正则
  if command -v ss >/dev/null 2>&1; then
    ss -H -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]${port}$" && return 0 || return 1
  elif command -v netstat >/dev/null 2>&1; then
    netstat -an 2>/dev/null | grep -Eq "[:.]${port}[[:space:]].*LISTENING" && return 0 || return 1
  fi
  return 1
}
port_holder() { # $1=port -> 容器名（best effort）
  command -v docker >/dev/null 2>&1 || return 0
  docker ps --format '{{.Names}}|{{.Ports}}' 2>/dev/null | awk -F'|' -v p=":${1}->" 'index($2,p){print $1; exit}'
}
check_host_port() { # $1=label $2=port $3=env_key
  local label="$1" port="$2" key="$3" holder=""
  if ! [[ "$port" =~ ^[0-9]+$ ]] || (( port < 1 || port > 65535 )); then
    echo "  [WARN] 端口配置值非法（${label}）：'${port}' 不是 1-65535 的整数（请检查 .env 中 ${key}）"
    echo "         WARN_PORT_INVALID key=${key}"
    return 0
  fi
  if port_in_use "$port"; then
    holder="$(port_holder "$port" || true)"
    if [[ -n "$holder" ]]; then
      echo "  [WARN] 宿主机端口 ${port}（${label}）已被占用（容器 ${holder}）：若为本项目既有容器则无碍（重建会自动释放）；若为其它服务，请改 .env 中 ${key}=<空闲端口> 或停用占用服务。"
    else
      echo "  [WARN] 宿主机端口 ${port}（${label}）已被占用：请改 .env 中 ${key}=<空闲端口>，或停用占用该端口的服务。"
    fi
    echo "         WARN_PORT_BUSY port=${port} key=${key}"
  else
    echo "  [OK] 端口 ${port}（${label}）空闲"
  fi
}
check_host_port "面板 SM75_PANEL_PORT" "$(env_or_default "SM75_PANEL_PORT" "1615")" "SM75_PANEL_PORT"
if [[ "$WANT_SEARCH" == true ]]; then
  check_host_port "Firecrawl FIRECRAWL_HOSTPORT" "$(env_or_default "FIRECRAWL_HOSTPORT" "3002")" "FIRECRAWL_HOSTPORT"
fi

# —— 处理 .env 文件 ——
BACKUP_FILE=""
if [[ -f "$ENV_FILE" ]]; then
  BACKUP_FILE="${ENV_FILE}.bak-$(date +%Y%m%d-%H%M%S)"
  if [[ "$DRY_RUN" == false ]]; then
    cp "$ENV_FILE" "$BACKUP_FILE"; chmod 600 "$BACKUP_FILE"
    echo "[INFO] .env 已备份到：$BACKUP_FILE"
  else
    echo "[DRY-RUN] 将备份 .env 到：$BACKUP_FILE"
  fi
else
  if [[ "$DRY_RUN" == false ]]; then
    cp "$EXAMPLE_FILE" "$ENV_FILE"; chmod 600 "$ENV_FILE"
    echo "[INFO] 已从 .env.stack.example 创建：$ENV_FILE (权限 600)"
  else
    echo "[DRY-RUN] 将从 $EXAMPLE_FILE 复制到 $ENV_FILE (权限 600)"
  fi
fi

# —— 4 个必填密钥：空值则自动生成 ——
REQUIRED_KEYS=(
  "FIRECRAWL_POSTGRES_PASSWORD:16"
  "SEARXNG_SECRET:24"
  "SM75_PROBE_TOKEN:24"
  "SM75_BENCH_VERIFIER_KEY:24"
)
echo ""
echo "[STEP 1/4] 检查必填密钥..."
for entry in "${REQUIRED_KEYS[@]}"; do
  key="${entry%%:*}"; hex_len="${entry##*:}"
  current_val="$(get_env_value "$key" "$ENV_FILE")"
  if [[ -z "$current_val" ]]; then
    echo "  [FILL] $key 为空，自动生成随机值..."
    if [[ "$DRY_RUN" == false ]]; then
      generated="$(openssl rand -hex "$hex_len")"
      set_env_value "$key" "$generated" "$ENV_FILE"
      echo "         已写入（不回显值）"
    else
      echo "         [DRY-RUN] 将生成随机值并写入"
    fi
  else
    echo "  [OK] $key 已有值"
  fi
done

# —— SEARXNG_CONTACT_URL（仅 search 组件需要）——
echo ""
echo "[STEP 2/4] 处理 SEARXNG_CONTACT_URL..."
validate_contact_url() {
  local url="$1"
  if [[ "$url" =~ ^mailto:[^@:[:space:]]+@[^@:[:space:]]+\.[^@:[:space:]]+$ ]]; then return 0
  elif [[ "$url" =~ ^https?://[^[:space:]]+$ ]]; then return 0
  else return 1; fi
}
if [[ "$WANT_SEARCH" == false ]]; then
  echo "  [SKIP] 未选 search 组件，跳过 SEARXNG_CONTACT_URL 校验/提示"
else
  current_contact="$(get_env_value "SEARXNG_CONTACT_URL" "$ENV_FILE")"
  if [[ -n "$current_contact" ]]; then
    if validate_contact_url "$current_contact"; then
      echo "  [OK] SEARXNG_CONTACT_URL 已有值且格式合法，保留"
    elif [[ "$SKIP_CONTACT_URL" == true ]]; then
      echo "  [WARN] --skip-contact-url 已指定，忽略并清空既有非法 SEARXNG_CONTACT_URL"
      echo "         警告：wikipedia/wikidata/openstreetmap 三引擎将注册失败"
      if [[ "$DRY_RUN" == false ]]; then set_env_value "SEARXNG_CONTACT_URL" "" "$ENV_FILE"; else echo "  [DRY-RUN] 将清空 .env 中的非法 SEARXNG_CONTACT_URL"; fi
    else
      echo "  [ERROR] SEARXNG_CONTACT_URL 已有值但格式不合法（应为 mailto:email@example.com 或 https://example.com/contact）" >&2
      echo "          请修正 .env 或清空；--skip-contact-url 可忽略并清空该值" >&2
      exit 3
    fi
  else
    if [[ "$SKIP_CONTACT_URL" == true ]]; then
      echo "  [WARN] --skip-contact-url 已指定，SEARXNG_CONTACT_URL 留空"
      echo "         警告：wikipedia/wikidata/openstreetmap 三引擎将注册失败"
    elif [[ "$DRY_RUN" == true ]]; then
      echo "  [DRY-RUN] SEARXNG_CONTACT_URL 为空：交互模式将提示填写（非交互将 exit 3，除非 --skip-contact-url）"
    elif [[ "$NON_INTERACTIVE" == true ]]; then
      echo "  [ERROR] 非交互模式下 SEARXNG_CONTACT_URL 为空且未指定 --skip-contact-url" >&2
      echo "          请在 .env 设置 SEARXNG_CONTACT_URL=mailto:you@example.com 或使用 --skip-contact-url" >&2
      exit 3
    else
      echo "  SearXNG 联系邮箱/URL（公开展示给 Wikipedia/Wikidata/OSM API）"
      echo "  格式：mailto:you@example.com 或 https://example.com/contact"
      echo "  留空将导致 wikipedia/wikidata/openstreetmap 引擎注册失败"
      retries=0
      while [[ $retries -lt 3 ]]; do
        if ! read -rp "  请输入（输入 'skip' 显式跳过）: " user_input; then
          echo "  [ERROR] 读取输入失败（EOF）；请用 --non-interactive、--skip-contact-url 或先在 .env 设置 SEARXNG_CONTACT_URL" >&2
          exit 3
        fi
        if [[ "$user_input" == "skip" ]]; then
          echo "  [WARN] 用户选择跳过，SEARXNG_CONTACT_URL 留空"
          echo "         警告：wikipedia/wikidata/openstreetmap 三引擎将注册失败"
          break
        fi
        if [[ "$user_input" =~ ^[^@:[:space:]]+@[^@:[:space:]]+\.[^@:[:space:]]+$ ]]; then
          user_input="mailto:$user_input"
        fi
        if validate_contact_url "$user_input"; then
          if [[ "$DRY_RUN" == false ]]; then
            set_env_value "SEARXNG_CONTACT_URL" "$user_input" "$ENV_FILE"
            echo "  [OK] 已写入 $ENV_FILE"
          else
            echo "  [DRY-RUN] 将写入 SEARXNG_CONTACT_URL=$user_input"
          fi
          break
        else
          echo "  [ERROR] 格式不合法，请重试（$((3-retries))/3）"
          retries=$((retries + 1))
        fi
      done
      if [[ $retries -ge 3 ]]; then
        echo "  [ERROR] 三次尝试均失败，退出" >&2
        exit 3
      fi
    fi
  fi
fi

# —— bench 网络 ——
echo ""
echo "[STEP 3/4] 检查 bench 网络..."
BENCH_NETWORK="$(get_env_value "SM75_BENCH_NETWORK" "$ENV_FILE")"
BENCH_NETWORK="${BENCH_NETWORK:-sm75-bench-verifiers}"
if [[ ! "$BENCH_NETWORK" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]; then
  echo "ERROR: SM75_BENCH_NETWORK 值不合法（仅允许字母/数字/_.-，且不以 - 开头）：$BENCH_NETWORK" >&2
  exit 3
fi
BENCH_IP="$(get_env_value "SM75_PANEL_BENCH_IP" "$ENV_FILE")"
if [[ -z "$BENCH_IP" ]]; then
  BENCH_IP="$(awk -F'SM75_PANEL_BENCH_IP:-' '/SM75_PANEL_BENCH_IP:-/ { split($2,a,/[} ]/); print a[1]; exit }' "$COMPOSE_FILE" 2>/dev/null || true)"
fi
BENCH_IP="${BENCH_IP:-172.30.4.5}"
if [[ "$BENCH_IP" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]]; then
  BENCH_SUBNET="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.${BASH_REMATCH[3]}.0/24"
else
  BENCH_SUBNET="172.30.4.0/24"
fi
if [[ "$DRY_RUN" == true ]]; then
  echo "  [DRY-RUN] 将检查网络 $BENCH_NETWORK，不存在则创建（子网 $BENCH_SUBNET）"
elif [[ "$NO_UP" == true ]]; then
  echo "  [SKIP] --no-up 模式，跳过网络检查/创建"
else
  if docker network inspect "$BENCH_NETWORK" &>/dev/null; then
    echo "  [OK] 网络 $BENCH_NETWORK 已存在"
  else
    echo "  [CREATE] 创建网络 $BENCH_NETWORK（子网 $BENCH_SUBNET）..."
    docker network create --subnet "$BENCH_SUBNET" "$BENCH_NETWORK"
    echo "  [OK] 网络已创建"
  fi
fi

# —— 启动容器与健康等待 ——
wait_service_healthy() { # $1=service $2=timeout_secs
  local svc="$1" timeout="${2:-180}" elapsed=0 cid status
  while [[ "$elapsed" -lt "$timeout" ]]; do
    cid="$(docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" ps -q "$svc" 2>/dev/null || true)"
    if [[ -n "$cid" ]]; then
      status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || true)"
      if [[ "$status" == "healthy" ]]; then
        echo "  [OK] $svc healthy (${elapsed}s)"
        return 0
      fi
    fi
    sleep 5; elapsed=$((elapsed + 5))
  done
  echo "  [ERROR] $svc 未在 ${timeout}s 内 healthy" >&2
  return 1
}

echo ""
if [[ "$NO_UP" == true ]] || [[ "$DRY_RUN" == true ]]; then
  echo "[STEP 4/4] 跳过容器启动（--no-up 或 --dry-run）"
else
  if [[ "$WANT_SEARCH" == false ]]; then
    # 未选 search：统一 --no-deps，避免 compose 的 depends_on（sm75-panel -> firecrawl-api）连带拉起搜索栈
    echo "[STEP 4/4] 启动选中服务（$SELECTED_COMPONENTS；未选 search → --no-deps：不连带拉起搜索栈）..."
    # shellcheck disable=SC2086
    ( cd "$PANEL_DIR" && docker compose -f docker-compose.stack.yml --env-file "$ENV_FILE" up -d --no-deps --no-build --pull never $SELECTED_SERVICES )
  else
    echo "[STEP 4/4] 启动选中服务（$SELECTED_COMPONENTS：$SELECTED_SERVICES）..."
    # shellcheck disable=SC2086
    ( cd "$PANEL_DIR" && docker compose -f docker-compose.stack.yml --env-file "$ENV_FILE" up -d --no-build --pull never $SELECTED_SERVICES )
  fi

  echo ""
  echo "[INFO] 等待面板健康检查（最多 120s）..."
  PANEL_PORT="$(get_env_value "SM75_PANEL_PORT" "$ENV_FILE")"
  PANEL_PORT="${PANEL_PORT:-1615}"
  PANEL_OK=false
  for i in {1..24}; do
    if curl -fsS "http://127.0.0.1:${PANEL_PORT}/" &>/dev/null; then
      PANEL_OK=true; break
    fi
    sleep 5
  done
  if [[ "$PANEL_OK" != true ]]; then
    echo "ERROR: 面板未在 120s 内 healthy" >&2
    ( cd "$PANEL_DIR" && docker compose -f docker-compose.stack.yml --env-file "$ENV_FILE" ps ) >&2 || true
    exit 3
  fi

  if [[ "$WANT_SEARCH" == true ]]; then
    echo "[INFO] 等待搜索栈服务健康（searxng / firecrawl-api，最多 180s）..."
    if ! wait_service_healthy searxng 180 || ! wait_service_healthy firecrawl-api 180; then
      ( cd "$PANEL_DIR" && docker compose -f docker-compose.stack.yml --env-file "$ENV_FILE" ps ) >&2 || true
      exit 3
    fi
  fi
  if [[ "$WANT_BENCH" == true ]]; then
    echo "[INFO] 等待 BenchLocal 验证器健康（start_period 20s，最多 180s）..."
    for bsvc in sm75-bench-bugfind sm75-bench-cli sm75-bench-hermes; do
      if ! wait_service_healthy "$bsvc" 180; then
        ( cd "$PANEL_DIR" && docker compose -f docker-compose.stack.yml --env-file "$ENV_FILE" ps ) >&2 || true
        exit 3
      fi
    done
  fi

  echo ""
  echo "=== DEPLOY_OK components=$SELECTED_COMPONENTS url=http://127.0.0.1:${PANEL_PORT}/ ==="
  if [[ "$WANT_SEARCH" == true ]]; then
    final_contact="$(get_env_value "SEARXNG_CONTACT_URL" "$ENV_FILE")"
    if [[ -z "$final_contact" ]]; then
      echo "WARN_CONTACT_URL_MISSING: wikipedia/wikidata/openstreetmap 引擎不可用"
    fi
  fi
  ( cd "$PANEL_DIR" && docker compose -f docker-compose.stack.yml --env-file "$ENV_FILE" ps ) 2>/dev/null || true
  echo "提示：容器名为 sm75-stack-<服务>-1（如 sm75-stack-sm75-panel-1）；用 docker compose ps -q <服务> 取容器 ID。"
  exit 0
fi

echo ""
echo "=== 部署准备完成 ==="
exit 0
