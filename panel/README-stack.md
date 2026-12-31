# SM75 统一搜索栈（面板 + Firecrawl + SearXNG + BenchLocal 验证器×3）

`docker-compose.stack.yml` 用一个 compose 编排面板、Firecrawl（含其依赖）、SearXNG 和 BenchLocal 雷达图 3 个验证器容器：**10 个独立容器、无 Nginx、面板主端口对外（Firecrawl API 默认仅回环 127.0.0.1:3002 发布，供 DSH 插件直连）**。服务间全部走 compose 内网服务名，默认配置已内置在 compose 与 `searxng/` 中；不含真实凭据，生产拓扑默认取值以 `${VAR:-default}` 给出（见「生产部署差异」）。

> 独立面板栈与探针的端到端部署步骤（前提与不随仓件、`.env` 必填项、探针薄层部署、首启验证、升级回退、参数对拍表）见 [docs/panel-deploy.md](docs/panel-deploy.md)。

## 文件清单

| 文件 | 用途 |
|---|---|
| `docker-compose.stack.yml` | 统一栈定义（项目名 `sm75-stack`） |
| `.env.stack.example` | 环境变量样例（全部占位/空值，复制为 `.env` 后填写） |
| `searxng/settings.yml` | SearXNG 默认配置（境内五引擎白名单 + JSON API） |
| `searxng/limiter.toml` | SearXNG botdetection 最小配置（消除告警；limiter 已关闭） |
| `README-stack.md` | 本文档 |

面板相关件已随仓：`dsh-seed/` 与 `vendor/{python,pnpm,node}`；`vendor/{lo26,ipsenav}` 与 `harness` 由 Release 资产经 `scripts/prefetch-panel-assets-v1.sh` 备齐（路线 B2，产物本地标签 `sm75-panel:v54-src`）；`sm75-panel:v58` 从 Release `panel-v58` 分卷 `docker load`（`scripts/load-panel-image-v1.sh`，路线 B1）。历史离线构建（v20 配方）产物（`panel/scripts/`、`offline/`、各 `Dockerfile.*.offline`）见下文「离线构建」。

搜索栈 6 镜像可由 Release `panel-v58` 的搜索包 `sm75-search-stack-v58.tar.gz.part-*` 经 `scripts/load-search-stack-v1.sh` 载入（默认 `panel+search` 部署即需；亦可备 `vendor/{firecrawl,searxng}` 源树自建）。

## 一键启动

### 方式一：部署脚本（推荐）

> 组件化默认：**panel+search（7 容器）**——需面板镜像＋搜索栈 6 镜像（Release 搜索包）；**仅起面板**用 `--panel-only`（1 容器，`--no-deps`）；**加 BenchLocal** 用 `--with-bench`（另需 bench 验证器镜像 `sm75-bench:20261228-v1`，约 4.1 GB）。**未选 `search` 时**（`--panel-only` 或 `--components panel,bench`）脚本对选中服务统一加 `--no-deps`（不连带拉起搜索栈）；含 `search` 时按显式服务列表 up。缺镜像时脚本先列出缺件与获取方式并退出 3（不写 `.env`、不起容器）。

```bash
# 从仓库根目录执行；脚本会自动生成 .env、填 4 必填密钥、提示 SEARXNG_CONTACT_URL、建网络、up 并等健康
bash panel/scripts/deploy-panel-stack-v1.sh

# 非交互：面板+搜索栈（7 容器）
bash panel/scripts/deploy-panel-stack-v1.sh --components panel,search --non-interactive

# 追加 BenchLocal 3 验证器（需 bench 镜像；或 --components panel,search,bench）
bash panel/scripts/deploy-panel-stack-v1.sh --with-bench

# 查看组件/服务/镜像清单
bash panel/scripts/deploy-panel-stack-v1.sh --list-components

# 仅启动面板（--no-deps；需面板镜像；不拉起 firecrawl/searxng/bench）
bash panel/scripts/deploy-panel-stack-v1.sh --panel-only

# 仅准备 .env（不建网络、不启动容器；先检查配置）：
bash panel/scripts/deploy-panel-stack-v1.sh --no-up

# 非交互模式（CI/自动化；缺 contact_url 报错或用 --skip-contact-url）：
bash panel/scripts/deploy-panel-stack-v1.sh --non-interactive --skip-contact-url
```

部署脚本会：
1. 从 `.env.stack.example` 复制生成 `.env`（权限 600）；已存在则备份后更新。
2. 自动生成 4 项必填密钥（`FIRECRAWL_POSTGRES_PASSWORD`/`SEARXNG_SECRET`/`SM75_PROBE_TOKEN`/`SM75_BENCH_VERIFIER_KEY`），不回显值。
3. **交互提示填写 `SEARXNG_CONTACT_URL`**（`mailto:you@example.com` 或 `https://example.com/contact`；Wikipedia/Wikidata/OSM API 强烈建议，留空三引擎注册失败）。
4. 创建 bench 网络 `sm75-bench-verifiers`（若不存在；`--no-up`/`--dry-run` 跳过）。
5. 默认 `docker compose up -d --no-build --pull never` 启动全栈并轮询等待面板 healthy（≤120s）；`--panel-only` 只起 `sm75-panel`（`--no-deps`）。

### 方式二：手工步骤

```bash
# 先建 external 共享网络（sm75-panel 固定 IP / bench 回连别名需要；子网须容纳 SM75_PANEL_BENCH_IP，默认 172.30.4.5）
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
cp .env.stack.example .env
# 编辑 .env，至少填写：
#   FIRECRAWL_POSTGRES_PASSWORD=$(openssl rand -hex 16)
#   SEARXNG_SECRET=$(openssl rand -hex 24)
#   SM75_PROBE_TOKEN=$(openssl rand -hex 24)
#   SM75_BENCH_VERIFIER_KEY=$(openssl rand -hex 24)   # 面板与 3 个 sm75-bench-* 容器共享
#   SEARXNG_CONTACT_URL=mailto:you@example.com        # 强烈建议（留空可启动但 Wikipedia/Wikidata/OSM 三引擎不可用）
# 需先 docker load 6 个搜索栈镜像（或提供 vendor/{firecrawl,searxng} 源树）再 up（下列不构建）：
docker compose -f docker-compose.stack.yml up -d --no-build --pull never
# 或仅起面板（--no-deps：不拉起 firecrawl-api 等搜索栈依赖；未载入搜索栈镜像时 Firecrawl/SearXNG 相关功能不可用）：
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
docker compose -f docker-compose.stack.yml ps
```

启动后面板地址：`http://<宿主机>:${SM75_PANEL_PORT:-1615}/`（默认 1615）。
生产部署在 `.env` 中追加的差异项（6 个引擎/运维透传键、`/DSH/panel-v2` bind 卷、`FIRECRAWL_HOSTIP` 等）见「生产部署差异」节。

## 服务、端口与卷

| 服务 | 默认镜像 | 宿主端口 | 内网端口 | 角色 |
|---|---|---|---|---|
| `sm75-panel` | `sm75-panel:v58` | `${SM75_PANEL_PORT:-1615}` | 1615 | 面板/工作台（主对外服务；`security_opt: seccomp=unconfined`） |
| `firecrawl-api` | `sm75-firecrawl:v2.11.987-f9f78be` | `${FIRECRAWL_HOSTIP:-127.0.0.1}:${FIRECRAWL_HOSTPORT:-3002}`（默认仅回环） | 3002（`expose`） | Firecrawl API（搜索/抓取/爬取/映射） |
| `firecrawl-playwright` | `sm75-firecrawl-playwright:2.0-20261225` | — | 3000（仅 `expose`） | 浏览器抓取微服务 |
| `firecrawl-redis` | `redis:alpine` | — | 6379（仅 `expose`） | 缓存/限速/队列状态 |
| `firecrawl-rabbitmq` | `rabbitmq:3-management` | — | 5672（仅 `expose`） | 任务队列 |
| `firecrawl-postgres` | `sm75-firecrawl-nuq-postgres:17` | — | 5432（仅 `expose`） | 队列/任务状态库（PG17 + pg_cron + nuq） |
| `searxng` | `sm75-searxng:2026.12.26-34c1913-cnfix1` | — | 8080（仅 `expose`） | 搜索后端（仅服务 firecrawl-api；含三引擎补丁） |
| `sm75-bench-bugfind` | `${SM75_BENCH_IMAGE:-sm75-bench:20261228-v1}` | — | 4200（仅 `expose`） | BenchLocal 验证器：代码修复 BugFind-15（15 题） |
| `sm75-bench-cli` | 同上（共享 4.1GB 镜像） | — | 4200（仅 `expose`） | BenchLocal 验证器：命令行任务 CLI-40（40 题） |
| `sm75-bench-hermes` | 同上（共享 4.1GB 镜像） | — | 4200（仅 `expose`） | BenchLocal 验证器：Agent 任务 HermesAgent-20（20 题） |

命名卷（全部项目私有，前缀 `sm75-stack_`）：`sm75-panel-data`（面板数据）、`sm75-panel-dsh-data`（DSH 数据 `/dsh`，生产改 bind）、`sm75-panel-legacy-workspace`（拆前旧 DSH 工作区兼容位，生产改 bind）、`firecrawl-redis-data`、`firecrawl-rabbitmq-data`、`firecrawl-postgres-data`、`searxng-cache`（3 个 bench 服务无卷/无挂载）。网络：`sm75-net`（bridge，项目私有）＋`bench-net`（external，名 `sm75-bench-verifiers`，可用 `SM75_BENCH_NETWORK` 改；`sm75-panel` 静态 IP `${SM75_PANEL_BENCH_IP:-172.30.4.5}`＋别名 `sm75-panel-v1`，3 个 bench 服务各带同名别名）。

## 生产部署差异（现行生产实例，2026-12-29，面板 v58；全部经 `.env` 覆盖）

本仓 `docker-compose.stack.yml` 已合入生产 compose（`/opt/sm75-stack/docker-compose.stack.prod.yml`，只读对照）相对旧版的全部增补；通用默认保持可配置，生产取值在 `.env` 设置：

| 项 | 通用默认 | 生产取值 / 说明 |
|---|---|---|
| 面板引擎/运维透传 6 键 | `SM75_PANEL_VERSION=v58`、`SM75_SINGLE_CONTAINER=0`，其余空（不启用） | `SM75_ENGINE_ARGS`（JSON，建议引号包裹）、`SM75_ENGINE_MODEL_PATH`、`SM75_DEFAULT_PROFILE`、`SM75_SINGLE_CONTAINER`、`SM75_TRUSTED_PROXIES`、`SM75_PANEL_VERSION`；生产 23 键 env 补齐项 |
| 面板数据卷 `/var/lib/gpustack/panel` | 命名卷 `sm75-panel-data` | `SM75_PANEL_DATA=/DSH/panel-v2`（bind） |
| DSH 数据卷 `/dsh` | 命名卷 `sm75-panel-dsh-data` | `SM75_PANEL_DSH_DATA=/DSH/panel-v2/dsh`（bind） |
| 旧 DSH 工作区 `/var/lib/gpustack/dsh/workspace` | 命名卷 `sm75-panel-legacy-workspace`（空卷） | `SM75_PANEL_LEGACY_WORKSPACE=/DSH/panel-v2/dsh/workspace/legacy-gpustack`（拆前会话 cwd 兼容，嵌套在 `/dsh` bind 内） |
| Firecrawl 宿主发布 | `127.0.0.1:3002`（仅回环） | `FIRECRAWL_HOSTIP=192.0.2.10`（示例地址，已脱敏）、`FIRECRAWL_HOSTPORT=3002`（沿用旧 ai-search-api 同址，DSH 插件 apiUrl 零改动） |
| SearXNG 配置目录 | `./searxng` | `SEARXNG_CONFIG_DIR=/opt/sm75-stack/searxng` |
| bench 共享网络 | external `sm75-bench-verifiers`（子网 `172.30.4.0/24`）；panel `ipv4_address=${SM75_PANEL_BENCH_IP:-172.30.4.5}`＋别名 `sm75-panel-v1`；bench×3 各带别名 | 同左（旧容器若引用 `sm75-panel-v1` DNS 或 `172.30.4.5`，由 alias＋静态 IP 兼容）；换网络名/子网时同时覆盖 `SM75_BENCH_NETWORK`、`SM75_PANEL_BENCH_IP` |
| 面板 seccomp | `security_opt: seccomp=unconfined` | 同（v29+ ipsenav-browser 内置 Chromium 需要，2026-12-28 起） |

离线等价镜像：生产面板默认镜像为 `sm75-panel:v58`（独立面板栈现行版本，14 层；compose 与 `.env.stack.example` 默认值同步）；离线等价 `sm75-panel:v58-offline` **尚未构建**（现有离线等价为历史 `sm75-panel:v20-offline`，该离线配方对应早先 v20 源码，见「离线构建」；历史 `sm75-panel:v18-offline` 保留）。其余 4 个搜索栈镜像的离线 tag 与上表相同（SearXNG 离线镜像同样内置三引擎补丁，tag `sm75-searxng:2026.12.26-34c1913-cnfix1`）。BenchLocal 3 个验证器共用 4.1GB 镜像 `sm75-bench:20261228-v1`（image ID `41b9efe59545`），**不在 3.5GB 搜索栈离线包内**，需另行载入（见「BenchLocal 雷达图 3 套验证器」与 `offline/README.md`）。

健康检查：面板 `GET /`；firecrawl-api `GET /`；firecrawl-playwright `GET /health`；firecrawl-redis `redis-cli ping`；firecrawl-rabbitmq `rabbitmq-diagnostics -q check_running`；firecrawl-postgres `pg_isready`；searxng `GET /healthz`（镜像内 venv python）；sm75-bench-* `GET http://127.0.0.1:4200/health`（镜像内 `curl`）。

## 默认接线

```
浏览器 ──:1615──► sm75-panel ──FIRECRAWL_URL=http://firecrawl-api:3002──► firecrawl-api:3002
                                                                            │
                    ┌───────────────────────────────────────────────────────┤
                    ▼                     ▼                ▼                ▼
        firecrawl-playwright:3000   firecrawl-redis:6379   firecrawl-rabbitmq:5672   firecrawl-postgres:5432
                    │
                    └── SEARXNG_ENDPOINT=http://searxng:8080 ──► searxng:8080（/search?format=json&categories=general）
```

- 面板默认 `FIRECRAWL_URL=http://firecrawl-api:3002`（compose 注入）；DSH Firecrawl 插件配置页的 row config（apiUrl/apiKey/timeout 等）仍可覆盖 env，优先级 row config > env。
- Firecrawl 的依赖地址（Redis / Playwright / RabbitMQ / Postgres / SearXNG）全部由 `x-firecrawl-defaults` 内置为 compose 服务名，均可用 `.env` 覆盖。
- SearXNG 仅作为 Firecrawl 的搜索后端（内部 `http://searxng:8080`），不直接暴露给面板；`SEARXNG_URL` 默认不设，`web_search` 由 Firecrawl 插件接管。
- BenchLocal 接线（同上全部走 compose 服务名）：面板 `SM75_BENCH_VERIFIERS` 默认指向 `http://sm75-bench-bugfind:4200`／`http://sm75-bench-cli:4200`／`http://sm75-bench-hermes:4200`（与 `console/benchlocal-native.mjs` 内置默认一致，可用 `.env` JSON 覆盖）；3 个验证器以 `SM75_BENCH_PROXY_ORIGIN=http://sm75-panel:1615` 回连面板 `/benchlocal-inference/v1` 代理；`SM75_BENCH_VERIFIER_KEY` 由 `.env` 注入，面板与 3 容器同值。面板**不**把 3 个 bench 服务设为硬 `depends_on`（4.1GB 镜像未就绪时不拖死面板），由面板轮询各验证器 `/health`（15s 缓存）判定就绪。

## BenchLocal 雷达图 3 套验证器（BugFind-15 / CLI-40 / HermesAgent-20）

| 套件 | 题数 | 服务（`sm75-net` DNS） | 角色 env `SM75_BENCHLOCAL_ROLE` |
|---|---|---|---|
| 代码修复 BugFind-15 | 15 | `sm75-bench-bugfind` | `bugfind-15` |
| 命令行任务 CLI-40 | 40 | `sm75-bench-cli` | `cli-40` |
| Agent 任务 HermesAgent-20 | 20 | `sm75-bench-hermes` | `hermesagent-20` |

- 3 个服务均为同一镜像 `sm75-bench:20261228-v1`（可用 `SM75_BENCH_IMAGE` 覆盖），compose 覆盖默认入口为 `entrypoint: ["python3"]` + `command: ["/opt/vllm-sm75/benchlocal-entrypoint.py"]`；`expose: 4200` 仅内网、不发布宿主端口、无卷挂载、`restart: unless-stopped`。3 个服务同时接 `sm75-net` 与 external `bench-net`（`sm75-bench-verifiers`），各带 `sm75-bench-<x>` 别名；面板同接 `bench-net` 并有静态 IP/别名（见「服务、端口与卷」）。
- **零 GPU**：入口脚本会检查 `/dev/nvidia0` 并在发现 GPU 设备时退出；compose 未申请任何 GPU 设备并显式设置 `CUDA_VISIBLE_DEVICES=""`。`security_opt: no-new-privileges:true`；不加 `cap_drop`——验证器 gateway 需以默认能力把子进程降权到 uid/gid 10001。
- 3 个容器为外部黑盒（题包/评分/容器内部不归本栈修改）；本栈只做编排与参数传递。
- 面板 env（compose 默认）：`SM75_EXTENSIONS=${SM75_EXTENSIONS:-sql,speedtest}`（要 BenchLocal 再加 `benchlocal`）、`SM75_BENCH_VERIFIER_KEY`（必填，与 3 容器共享）、`SM75_BENCH_VERIFIERS`（默认 JSON 3 URL，见上）、`SM75_BENCH_PROXY_BASE=${SM75_BENCH_PROXY_BASE:-http://sm75-panel:1615/benchlocal-inference/v1}`。
- **`SM75_BENCH_VERIFIER_KEY` 生成与共享**：`openssl rand -hex 24`（48 字符；gateway 要求 ≥32 字符）；这是验证器共享凭据，不是模型 API Key；只写入 `.env`，不要提交入库或外传。缺少该变量时 `docker compose` 会在解析期报错提示。
- **4.1GB 验证器镜像获取/离线**：默认 tag `sm75-bench:20261228-v1`（约 4.1 GB）。**非公开 registry**：向提供方获取离线 tar 后载入（预留 ≥4.1 GB 磁盘，另需 tar 体积空间）：
  ```bash
  docker load -i sm75-bench-20261228-v1.tar.gz
  ```
  该镜像不随 Release 打包（`panel-v58` 资产里不含 bench 镜像）；也可用 `SM75_BENCH_IMAGE` 指向本地已有等效镜像。不需要 BenchLocal 时部署脚本默认不选 bench 组件（`--components panel,search` 或 `--panel-only`）。
- 启动与就绪：首次 `up -d` 后等待 3 个验证器健康检查通过（`start_period: 20s`、`interval: 15s`，`docker compose ps` 看 `healthy`）；面板健康后调用 `/console-api/benchlocal`，`readiness` 对 `bugfind-15`/`cli-40`/`hermesagent-20` 返回 `ready:true`（`/health` 结果面板侧最多缓存 15s）。若目标机未载入 4.1GB 镜像，先只起搜索栈 7 个服务（如 `docker compose up -d sm75-panel firecrawl-api firecrawl-playwright firecrawl-redis firecrawl-rabbitmq firecrawl-postgres searxng`），待 bench 镜像 load 后再 `docker compose up -d sm75-bench-bugfind sm75-bench-cli sm75-bench-hermes`。

## 无 Nginx 说明与频控取舍

- 旧部署中额外有一个 Nginx 容器，仅用于给 SearXNG 做每 IP 20 次/分与百度 5 次/分的限流；本栈**不再保留该容器**。
- 去掉后：SearXNG 不发布宿主端口，调用方只有 `firecrawl-api` 一个；靠 Firecrawl 的并发上限（`MAX_CONCURRENT_JOBS=5`、`CRAWL_CONCURRENT_REQUESTS=4`）天然限速，并依赖 SearXNG 自身的引擎错误自动挂起机制（引擎遇 429/封禁会暂停一段时间）。
- 默认保留百度等境内五引擎（bing 走 `cn.bing.com`、baidu、sogou、360search、quark）；若实测百度 429/挂起频繁，可在 `searxng/settings.yml` 将 `baidu` 改为 `disabled: true`（会失去百度结果）。
- `server.limiter` 必须保持 `false`：SearXNG 的限流器会影响 `format=json` 的程序化调用。

## SearXNG 配置说明

- `use_default_settings: true`，`search.formats: [html, json]`（没有 `json` 时 `/search?format=json` 返回 403），`ui.default_locale: zh-Hans-CN`，`outgoing.request_timeout: 6.0`。
- `server.secret_key` 仅占位 `${SEARXNG_SECRET}`；运行期由 compose 注入的 `SEARXNG_SECRET` 环境变量覆盖（SearXNG 环境变量优先于配置文件）。
- 显式启用境内五引擎并禁用其余默认启用的不可达/重复引擎（避免超时引擎拖满整体搜索时限）；onion 类引擎置 `inactive: true`。

### SearXNG 三引擎补丁（baidu / sogou / quark）

- 补丁落档 `searxng/patches/`：`0001-baidu-general-cookies-html.patch`、`0002-sogou-location-header.patch`、`0003-quark-html-text-url-filter.patch`，另附 `README.md` 与 `SHA256SUMS`（校验：`cd searxng/patches && sha256sum -c SHA256SUMS`）。来源为本地移植补丁 deploy-v4（基线 SearXNG `34c1913`，静态基线 sha 与上游逐字节相同）；应用后三文件 sha256 为 `eef98d56…`（baidu）、`9ba6918a…`（sogou）、`cbb7ab56…`（quark）。
- 补丁内容：baidu 改 HTML 解析＋首页 cookie 预热＋浏览器请求头；sogou 用 `Location` 响应头判验证码重定向（抛 `SearxEngineCaptchaException` 按引擎机制退避，不崩溃）；quark 新增 `_html_text()` 统一收敛并过滤无 `url` 项。
- 上游状态（2026-12-27）：sogou 对应上游 PR **#7097**（open，Closes #6797；思路相同，本地补丁另覆盖 `/captcha` 与 301/303/307/308 状态码，暂以本地补丁为准）；baidu/quark 暂无上游 fix。
- 离线构建时 `scripts/build-offline-v1.sh` 会把 `src/searxng` 源码复制为同层 `src/searxng-patched/` 并逐条 `patch -p1` 应用三补丁（若已应用则跳过；应用前后三引擎 sha 均有断言），构建后用 `sm75-searxng:2026.12.26-34c1913-cnfix1` 并断言镜像内三引擎 sha 与 `version_frozen`。旧 tag `sm75-searxng:2026.12.26-34c1913` 保留作回退面（未打补丁）。

## 在已有旧栈的机器上并存验证

不改动旧栈（旧 `ai-search-*` / `searxng` / `search-nginx` 容器、镜像与数据卷全部保留），新栈用独立项目名 `sm75-stack` 与独立端口并存：

```bash
# 在源码树 panel/ 目录下；只改新栈面板的宿主端口，避免与旧面板 1615 冲突
# 需先 docker load 6 个搜索栈镜像（或提供 vendor/{firecrawl,searxng} 源树）再 up（下列不构建）：
SM75_PANEL_PORT=1616 docker compose -f docker-compose.stack.yml up -d --no-build --pull never
# 或仅起面板（--no-deps：不拉起 firecrawl-api 等搜索栈依赖；未载入搜索栈镜像时 Firecrawl/SearXNG 相关功能不可用）：
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
docker compose -f docker-compose.stack.yml ps
```

- 新栈 firecrawl-api 默认只发布回环 `127.0.0.1:3002`，不与旧栈 `192.0.2.10:3002` 冲突；若需发布到别的主机地址设 `FIRECRAWL_HOSTIP`，端口冲突改 `FIRECRAWL_HOSTPORT`。external 网络 `sm75-bench-verifiers` 须已存在（见「一键启动」）。容器/卷带 `sm75-stack` 项目前缀；`sm75-net` 项目前缀，`bench-net` 为 external 共享网络。
- 验证完只清理新栈：`docker compose -f docker-compose.stack.yml down`（不加 `-v`，保留卷）。
- 观测 SearXNG 日志：`docker compose -f docker-compose.stack.yml logs -f searxng`。
- 连通性自检：
  ```bash
  docker compose -f docker-compose.stack.yml exec firecrawl-api curl -fsS http://searxng:8080/healthz
  docker compose -f docker-compose.stack.yml exec firecrawl-api curl -fsS 'http://searxng:8080/search?q=deepseek&format=json&categories=general'
  docker compose -f docker-compose.stack.yml exec firecrawl-api curl -fsS http://127.0.0.1:3002/
  ```

## 配置校验（零副作用）

```bash
cp .env.stack.example .env.test   # 仅本地校验用；填任意明显假值即可
docker compose -f docker-compose.stack.yml --env-file .env.test config --services | sort
# 期望恰 10 行：firecrawl-api / firecrawl-playwright / firecrawl-postgres /
#              firecrawl-rabbitmq / firecrawl-redis / searxng / sm75-bench-bugfind /
#              sm75-bench-cli / sm75-bench-hermes / sm75-panel
docker compose -f docker-compose.stack.yml --env-file .env.test config | grep -E '172\.17\.|172\.30\.|172\.20\.' || echo "内网 IP 0 命中"
# 默认仅 1 行命中＝172.30.4.5（SM75_PANEL_BENCH_IP 的 ${VAR:-default} 默认值）；
# 以 SM75_PANEL_BENCH_IP=<你的 bench-net 子网内 IP> 覆盖后该 grep 应为 0 命中。
# 期望端口发布 2 条：1615（面板）与 127.0.0.1:3002（firecrawl-api 回环）。
```

## 离线构建

- v58 面板获取：Release `panel-v58` 分卷 `docker load`（`scripts/load-panel-image-v1.sh`，路线 B1，零构建）；路线 B2 自建产物为本地源码基线镜像（标签 `sm75-panel:v54-src`，勿占用 `sm75-panel:v58`；见仓根 README 路线 B2）。
- 离线面板镜像 `sm75-panel:v20-offline` 为历史 v20 配方离线等价镜像（同一 v20 源码：LO26 26.8.4.1 + `/opt/harness` + `dsh-lo26-1.0.1.tgz` + 插件市场/默认设置 seed + SearXNG 三引擎补丁源码 + `websockets==15.0.1`/构建期 `repairOpenInAppRoutes` 幂等补丁/`PI_AI_ANTHROPIC_STREAM_OK` 断言 + 镜像内 193 项单测），仅把联网层替换为离线件，构建全程 `docker build --network=none`。生产面板当前默认镜像为 `sm75-panel:v58`；离线等价 `sm75-panel:v58-offline` **尚未构建**（现有离线等价仍为历史 v20-offline）。
- 离线构建脚本：`scripts/prefetch-offline-v1.sh`（联网预取一次，生成 `offline/SHA256SUMS.txt`；wheelhouse 含 `websockets-15.0.1-py3-none-any.whl`，23 wheels）、`scripts/build-offline-v1.sh`（`docker load` 后 `--network=none` 构建并打 tag；不带参数默认 `all` 构建 5 镜像，`panel` 仅构建 `sm75-panel:v20-offline`；旧 `sm75-panel:v18-offline` 保留；**不含** BenchLocal 3 验证器的 4.1GB 镜像）以及各 `Dockerfile.*.offline`、`offline/` 预取包，详见 `offline/README.md`。
- 构建机 `$OFFLINE_WORK/src`（历史 v20 离线包路径，口径同 `offline/README.md`）为旧版（v53 前）构建上下文布局：`panel/`（当前 v20 源码，含 `searxng/patches/`）＋`vendor/lo26/`（LO26 离线物料）＋`harness/`（从 `sm75-panel:v16` 镜像暂存的 `/opt/harness`）；构建其余 4 个镜像时同层放置 `firecrawl/`、`searxng/` 源码树（上游 `34c1913`）。SearXNG 构建前脚本把 `src/searxng` 复制为 `src/searxng-patched` 并应用 `panel/searxng/patches/` 三补丁，产出 `sm75-searxng:2026.12.26-34c1913-cnfix1`。
- `docker-compose.stack.yml` 与 `.env.stack.example` 的默认面板镜像已同步为生产当前 `sm75-panel:v58`；离线等价 `sm75-panel:v58-offline` **尚未构建**（现有离线等价仍为历史 `sm75-panel:v20-offline`）；离线栈用 `SM75_PANEL_IMAGE=sm75-panel:v20-offline` 覆盖。

```bash
# 仅重建离线面板镜像（推荐；其余 4 镜像已在盘）
OFFLINE_WORK=/opt/sm75/offline-20261227 bash $OFFLINE_WORK/src/panel/scripts/build-offline-v1.sh panel

# 全量离线构建 5 镜像（含 searxng 补丁副本＋三引擎 sha 断言）
OFFLINE_WORK=/opt/sm75/offline-20261227 bash $OFFLINE_WORK/src/panel/scripts/build-offline-v1.sh all

# 等价的手动 docker build 命令（上下文=$OFFLINE_WORK/src，offline 上下文=debs/wheels 目录）
DOCKER_BUILDKIT=1 docker build --network=none \
  --build-context offline=$OFFLINE_WORK/offline/panel \
  -f $OFFLINE_WORK/src/panel/Dockerfile.sm75-panel.offline \
  -t sm75-panel:v20-offline \
  $OFFLINE_WORK/src
```

- 离线运行：`docker load -i offline/<版本>/images/*.tar` 导入基础镜像与依赖镜像，再 `docker compose -f docker-compose.stack.yml up -d --no-build --pull never`；离线面板用 `SM75_PANEL_IMAGE=sm75-panel:v20-offline` 覆盖默认 `sm75-panel:v58`（`sm75-panel:v58-offline` 尚未构建，现有离线等价为历史 v20-offline）。
- 离线运行（BenchLocal 3 验证器）：搜索栈 6 镜像随 Release `panel-v58` 搜索包提供；验证器镜像 `sm75-bench:20261228-v1`（约 4.1 GB）不随包，需按「BenchLocal 雷达图 3 套验证器」单独 `docker load`（或设 `SM75_BENCH_IMAGE` 指向本地已有等效镜像），全栈 `up -d` 才能起 3 个 `sm75-bench-*` 服务。
- 运行期不联网下载镜像/依赖/浏览器；SearXNG 查询搜索引擎与 Firecrawl 抓取目标站点属于功能本身的外网流量。
- `redis:alpine`、`rabbitmq:3-management` 等基础镜像在本文件只写来源标签，实际 digest 在预取阶段锁定并记录在 `SHA256SUMS.txt`。

### 离线运维注记

- **SearXNG 挂载目录属主**：SearXNG 容器 entrypoint 启动时会把挂载的 `./searxng` 目录及其中文件 `chown 977:977`；`docker compose down -v` 不会恢复宿主属主，非 root 用户随后清理/覆盖（`rm -rf ./searxng`、`git checkout`）会 `Permission denied`。处理：用 `sudo chown`/`sudo rm`，或把 `settings.yml`/`limiter.toml` 改为命名卷挂载（`searxng-cache` 已是命名卷）。
- **`.env.stack.example` 入库例外**：仓库根 `.gitignore` 已加例外 `!panel/.env.stack.example`，模板已随仓，正常 `git add` 即可（不再需要 `-f`）。
- **搜索后端状态（实测，2026-12-27）**：`sm75-searxng:2026.12.26-34c1913-cnfix1` 内置三引擎补丁后五引擎可用——`q=deepseek` 31 条（baidu 12、quark 8、bing 9、360search 2）、`q=人工智能` 22 条（baidu 8、bing 10、360search 4；quark 正常空结果），零崩溃/解析错误；`sogou` 两查询均遇验证码并按引擎机制退避（`SearxEngineCaptchaException`，非崩溃）。旧 tag `sm75-searxng:2026.12.26-34c1913` 保留作回退面（未打补丁，仍为 S4 实测的异常状态）。

## 回退

```bash
docker compose -f docker-compose.stack.yml down     # 只停/删新栈容器（含 3 个 bench）与 sm75-net，保留数据卷与 external bench-net；勿加 -v（会删卷）
```

回退到旧 Firecrawl：在面板环境变量或插件配置页（row config）把 `FIRECRAWL_URL` 指回旧栈地址（例如 `http://<旧栈主机>:3002`）即可，无需重建镜像；旧栈容器与镜像原样保留作回退面。

只停/启 BenchLocal 3 验证器（不影响面板与搜索栈）：`docker compose -f docker-compose.stack.yml stop sm75-bench-bugfind sm75-bench-cli sm75-bench-hermes` / `docker compose -f docker-compose.stack.yml start sm75-bench-bugfind sm75-bench-cli sm75-bench-hermes`。

## 上游版本

- Firecrawl：`v2.11.987`（commit `f9f78beab42ab2d645514b072b978137822a5146`，AGPL-3.0）
- SearXNG：`2026.12.26-34c1913`（commit `34c191342322802232b0769e07c3bf5c48e22a93`，AGPL-3.0-or-later）
- SearXNG 三引擎补丁：本地移植补丁 deploy-v4（baidu/sogou/quark），落档 `searxng/patches/`；sogou 上游跟踪 PR #7097（open，2026-12-27）
- BenchLocal 验证器：`sm75-bench:20261228-v1`（4.1GB 外部黑盒镜像，不随本栈构建；容器内部不归本栈修改）
