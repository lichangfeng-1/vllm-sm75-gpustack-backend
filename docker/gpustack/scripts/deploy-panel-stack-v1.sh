#!/usr/bin/env bash
# deploy-panel-stack-v1.sh — SM75 面板统一搜索栈一键部署脚本
# 用法：bash docker/gpustack/scripts/deploy-panel-stack-v1.sh [选项]
# 选项：
#   --dry-run           只打印计划/校验，不写 .env、不建网络、不 up
#   --no-up             只准备 .env（不建网络、不启动容器）
#   --panel-only        只启动面板服务（--no-deps）；默认启动全栈 10 容器
#   --non-interactive   非交互模式；缺失必填直接报错或由 .env 提供
#   --skip-contact-url  显式允许 SEARXNG_CONTACT_URL 留空并警告三引擎不可用
#   --env-file FILE     指定 .env 路径（默认 docker/gpustack/panel/.env；相对路径按调用 cwd 归一绝对）
#   --help              显示帮助
# 退出码：0 成功／2 参数/依赖错误／3 校验或必填失败（含 120s 健康检查超时）

set -euo pipefail
umask 077

# —— 解析参数 ——
DRY_RUN=false
NO_UP=false
PANEL_ONLY=false
NON_INTERACTIVE=false
SKIP_CONTACT_URL=false
ENV_FILE=""
SHOW_HELP=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --no-up) NO_UP=true; shift ;;
    --panel-only) PANEL_ONLY=true; shift ;;
    --non-interactive) NON_INTERACTIVE=true; shift ;;
    --skip-contact-url) SKIP_CONTACT_URL=true; shift ;;
    --env-file)
      [ $# -ge 2 ] || { echo "ERROR: --env-file 需要路径参数" >&2; exit 2; }
      ENV_FILE="$2"; shift 2 ;;
    --help) SHOW_HELP=true; shift ;;
    *) echo "ERROR: 未知选项 $1"; exit 2 ;;
  esac
done

if [[ "$SHOW_HELP" == true ]]; then
  cat <<'EOF'
deploy-panel-stack-v1.sh — SM75 面板统一搜索栈一键部署

用法：bash docker/gpustack/scripts/deploy-panel-stack-v1.sh [选项]

选项：
  --dry-run           只打印计划/校验，不写 .env、不建网络、不 up
  --no-up             只准备 .env（不建网络、不启动容器）
  --panel-only        只启动面板服务（--no-deps）；默认启动全栈 10 容器
  --non-interactive   非交互模式；缺失必填直接报错或由 .env 提供
  --skip-contact-url  显式允许 SEARXNG_CONTACT_URL 留空并警告三引擎不可用
  --env-file FILE     指定 .env 路径（默认 docker/gpustack/panel/.env；相对路径按调用 cwd 归一）
  --help              显示帮助

退出码：
  0  成功
  2  参数/依赖错误
  3  校验或必填失败（含 120s 健康检查超时）
EOF
  exit 0
fi

# —— 定位根目录与 panel 目录（兼容 public scripts/ 与 panel/scripts/ 两处位置）——
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -f "$SCRIPT_DIR/../panel/docker-compose.stack.yml" ]]; then
  REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
  PANEL_DIR="$REPO_ROOT/docker/gpustack/panel"
elif [[ -f "$SCRIPT_DIR/../docker-compose.stack.yml" ]]; then
  PANEL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
  REPO_ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
else
  echo "ERROR: 无法定位 panel 目录（脚本位于 $SCRIPT_DIR）" >&2
  exit 2
fi

if [[ ! -d "$PANEL_DIR" ]]; then
  echo "ERROR: panel 目录不存在：$PANEL_DIR" >&2
  exit 2
fi

# 默认 .env 路径；相对 --env-file 按调用时 cwd 归一绝对路径（避免 cd 后 compose 解析错位）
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

if [[ ! -f "$COMPOSE_FILE" ]]; then
  echo "ERROR: docker-compose.stack.yml 不存在：$COMPOSE_FILE" >&2
  exit 2
fi

echo "=== SM75 面板统一搜索栈部署 ==="
echo "仓库根目录：$REPO_ROOT"
echo "Panel 目录：$PANEL_DIR"
echo "Env 文件：$ENV_FILE"
echo "模式：dry-run=$DRY_RUN no-up=$NO_UP panel-only=$PANEL_ONLY non-interactive=$NON_INTERACTIVE skip-contact-url=$SKIP_CONTACT_URL"
echo ""

# —— 检查依赖 ——
if ! command -v openssl &>/dev/null; then
  echo "ERROR: openssl 未安装（用于生成随机密钥）" >&2
  exit 2
fi

# docker/curl 检查：dry-run/no-up 不需要 docker；只有真正 up 时才检查
if [[ "$DRY_RUN" == false ]] && [[ "$NO_UP" == false ]]; then
  if ! command -v docker &>/dev/null; then
    echo "ERROR: docker 未安装" >&2
    exit 2
  fi
  if ! docker compose version &>/dev/null; then
    echo "ERROR: docker compose 插件不可用" >&2
    exit 2
  fi
  if ! command -v curl &>/dev/null; then
    echo "ERROR: curl 未安装（健康检查需要）" >&2
    exit 2
  fi
fi

# —— 处理 .env 文件 ——
BACKUP_FILE=""
if [[ -f "$ENV_FILE" ]]; then
  echo "[INFO] .env 已存在，将备份后更新"
  BACKUP_FILE="${ENV_FILE}.bak-$(date +%Y%m%d-%H%M%S)"
  if [[ "$DRY_RUN" == false ]]; then
    cp "$ENV_FILE" "$BACKUP_FILE"
    chmod 600 "$BACKUP_FILE"
    echo "[INFO] 备份到：$BACKUP_FILE"
  else
    echo "[DRY-RUN] 将备份到：$BACKUP_FILE"
  fi
else
  echo "[INFO] .env 不存在，从 .env.stack.example 复制"
  if [[ "$DRY_RUN" == false ]]; then
    cp "$EXAMPLE_FILE" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    echo "[INFO] 已创建：$ENV_FILE (权限 600)"
  else
    echo "[DRY-RUN] 将从 $EXAMPLE_FILE 复制到 $ENV_FILE (权限 600)"
  fi
fi

# —— 安全读取 .env 键值（不 source/eval）——
get_env_value() {
  local key="$1"
  local file="$2"
  # 用 awk 安全解析 KEY=VALUE 行，忽略注释和空行
  awk -F= -v k="$key" '
    /^[[:space:]]*#/ { next }
    /^[[:space:]]*$/ { next }
    {
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", $1)
      if ($1 == k) {
        # 去掉值两侧的引号
        val = substr($0, index($0, "=")+1)
        gsub(/^["'\''"]|["'\''"]$/, "", val)
        print val
        exit
      }
    }
  ' "$file" 2>/dev/null || echo ""
}

# —— 安全写入 .env 键值（临时文件＋mv 原子替换）——
set_env_value() {
  local key="$1"
  local value="$2"
  local file="$3"
  local tmp_file="${file}.tmp.$$"

  # 复制原文件到临时文件
  cp "$file" "$tmp_file"

  # 用 awk 安全写入（不依赖 GNU sed -i；避免值中 &、|、\\ 等被 sed 解释）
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

  # 原子替换
  mv "$tmp_file" "$file"
  chmod 600 "$file"
}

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
  key="${entry%%:*}"
  hex_len="${entry##*:}"
  
  current_val="$(get_env_value "$key" "$ENV_FILE")"
  
  if [[ -z "$current_val" ]]; then
    echo "  [FILL] $key 为空，自动生成随机值..."
    if [[ "$DRY_RUN" == false ]]; then
      generated="$(openssl rand -hex "$hex_len")"
      set_env_value "$key" "$generated" "$ENV_FILE"
      echo "         已写入 $ENV_FILE（不回显值）"
    else
      echo "         [DRY-RUN] 将生成随机值并写入"
    fi
  else
    echo "  [OK] $key 已有值"
  fi
done

# —— SEARXNG_CONTACT_URL 处理 ——
echo ""
echo "[STEP 2/4] 处理 SEARXNG_CONTACT_URL..."

current_contact="$(get_env_value "SEARXNG_CONTACT_URL" "$ENV_FILE")"

validate_contact_url() {
  local url="$1"
  # 校验：mailto:<邮箱含@与点> 或 https?://<非空>
  if [[ "$url" =~ ^mailto:[^@:[:space:]]+@[^@:[:space:]]+\.[^@:[:space:]]+$ ]]; then
    return 0
  elif [[ "$url" =~ ^https?://[^[:space:]]+$ ]]; then
    return 0
  else
    return 1
  fi
}

if [[ -n "$current_contact" ]]; then
  # 已有非空值，校验格式
  if validate_contact_url "$current_contact"; then
    echo "  [OK] SEARXNG_CONTACT_URL 已有值且格式合法，保留"
  elif [[ "$SKIP_CONTACT_URL" == true ]]; then
    echo "  [WARN] --skip-contact-url 已指定，忽略并清空既有非法 SEARXNG_CONTACT_URL"
    echo "         警告：wikipedia/wikidata/openstreetmap 三引擎将注册失败"
    if [[ "$DRY_RUN" == false ]]; then
      set_env_value "SEARXNG_CONTACT_URL" "" "$ENV_FILE"
      echo "  [INFO] 已清空 .env 中的 SEARXNG_CONTACT_URL"
    else
      echo "  [DRY-RUN] 将清空 .env 中的非法 SEARXNG_CONTACT_URL"
    fi
    current_contact=""
  else
    echo "  [ERROR] SEARXNG_CONTACT_URL 已有值但格式不合法：$current_contact" >&2
    echo "          格式应为 mailto:email@example.com 或 https://example.com/contact" >&2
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
    # 交互模式：提示填写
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
      
      # 仅裸邮箱自动补 mailto:（已带 mailto: 的不重复加前缀）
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
  echo "  [DRY-RUN] 将检查网络 $BENCH_NETWORK 是否存在，不存在则创建（子网 $BENCH_SUBNET）"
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

# —— 启动容器 ——
echo ""
if [[ "$NO_UP" == true ]] || [[ "$DRY_RUN" == true ]]; then
  echo "[STEP 4/4] 跳过容器启动（--no-up 或 --dry-run）"
else
  if [[ "$PANEL_ONLY" == true ]]; then
    echo "[STEP 4/4] 启动面板（--panel-only：--no-deps）..."
    (cd "$PANEL_DIR" && docker compose -f docker-compose.stack.yml --env-file "$ENV_FILE" up -d --no-deps --no-build --pull never sm75-panel)
  else
    echo "[STEP 4/4] 启动全栈（10 容器；需已备 4 搜索栈镜像＋BenchLocal 镜像）..."
    (cd "$PANEL_DIR" && docker compose -f docker-compose.stack.yml --env-file "$ENV_FILE" up -d --no-build --pull never)
  fi
  
  echo ""
  echo "[INFO] 等待面板健康检查（最多 120s）..."
  PANEL_PORT="$(get_env_value "SM75_PANEL_PORT" "$ENV_FILE")"
  PANEL_PORT="${PANEL_PORT:-1615}"
  
  for i in {1..24}; do
    if curl -fsS "http://127.0.0.1:${PANEL_PORT}/" &>/dev/null; then
      echo ""
      echo "=== DEPLOY_OK url=http://127.0.0.1:${PANEL_PORT}/ ==="
      
      # 检查 SEARXNG_CONTACT_URL 是否为空
      final_contact="$(get_env_value "SEARXNG_CONTACT_URL" "$ENV_FILE")"
      if [[ -z "$final_contact" ]]; then
        echo "WARN_CONTACT_URL_MISSING: wikipedia/wikidata/openstreetmap 引擎不可用"
      fi
      
      exit 0
    fi
    sleep 5
  done
  
  echo ""
  echo "ERROR: 面板未在 120s 内 healthy" >&2
  exit 3
fi

echo ""
echo "=== 部署准备完成 ==="
exit 0