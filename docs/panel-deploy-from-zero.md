# 面板独立版本 panel-v53 — 从零开始部署教程（sm75-panel:v53）

> 本页是从零开始部署独立面板 `sm75-panel:v53` 的完整教程：**不需要 GPU、不需要先接引擎**——按「TL;DR」跑完即可把面板起起来并在浏览器打开；随后按章节接入引擎、探针与可选增强。
> 配套：部署手册 [docs/panel-deploy.md](panel-deploy.md) · 独立面板栈 [docker/gpustack/panel/README-stack.md](../docker/gpustack/panel/README-stack.md) · 脚本用法 [docker/gpustack/scripts/README.md](../docker/gpustack/scripts/README.md) · English: [panel-deploy-from-zero.en.md](panel-deploy-from-zero.en.md)

## TL;DR · 快速开始（最少命令直达起面板）

> 前提：Linux 主机（实测环境 Ubuntu 24.04）＋ Docker 29.x ＋ `docker compose` 插件；已 `git clone` 本仓（下面命令在仓根执行）。可用磁盘 ≥ 8 GB（镜像约 4.6 GB ＋ 分卷 1.43 GB）。面板本体不要求 GPU/驱动。

```bash
# 1) 下载资产与 sha256 清单到仓根 .panel-assets/（单卷 1.43 GB，共 1 个分卷文件）
mkdir -p .panel-assets && cd .panel-assets
curl -fLO https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v53/ASSETS-SHA256SUMS-v1.txt
curl -fLO https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v53/sm75-panel-v53.tar.gz.part-aa
cd ..

# 2) 校验 + docker load + 指纹断言（成功指纹：PANEL_VERIFY_OK / PANEL_LOAD_OK id=… size=…）
bash docker/gpustack/scripts/load-panel-image-v1.sh

# 3) 建 external 网络 + 生成 .env（写入 4 个必填随机值；也可手工编辑 .env 填值）
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
cd docker/gpustack/panel && cp .env.stack.example .env
sed -i "s/^FIRECRAWL_POSTGRES_PASSWORD=.*/FIRECRAWL_POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env
sed -i "s/^SEARXNG_SECRET=.*/SEARXNG_SECRET=$(openssl rand -hex 24)/" .env
sed -i "s/^SM75_PROBE_TOKEN=.*/SM75_PROBE_TOKEN=$(openssl rand -hex 24)/" .env
sed -i "s/^SM75_BENCH_VERIFIER_KEY=.*/SM75_BENCH_VERIFIER_KEY=$(openssl rand -hex 24)/" .env

# 4) 只起面板（--no-deps：不拉起 firecrawl-api 等搜索栈依赖；未载入搜索栈镜像时 Firecrawl/SearXNG 相关功能不可用）
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel

# 5) 验收（期望 sm75-panel 为 healthy；curl 返回页面 HTML）
docker compose -f docker-compose.stack.yml ps
curl -fsS http://127.0.0.1:1615/ | head -c 200; echo
```

浏览器打开 `http://<宿主机>:1615/`，按页面提示完成访问密钥设置并登录。想接入引擎/探针 → §八；想用搜索栈、BenchLocal、自建镜像 → §九。

> **统一部署脚本（推荐）**：镜像就绪后可在仓库根运行 `bash docker/gpustack/scripts/deploy-panel-stack-v1.sh` —— 自动生成 `.env` 与 4 项随机密钥（不回显）、**交互提示填写 `SEARXNG_CONTACT_URL`**、创建 bench 网络、`docker compose up -d --no-build --pull never` 并等面板健康；支持 `--dry-run`/`--no-up`/`--non-interactive`/`--skip-contact-url`（详见 [scripts/README.md](../docker/gpustack/scripts/README.md)）。默认启动**全栈 10 容器**，需先备好搜索栈 4 镜像＋BenchLocal 40.9GB 镜像；**仅起面板**请用 `bash docker/gpustack/scripts/deploy-panel-stack-v1.sh --panel-only`（只需已 load 的面板镜像，`--no-deps` 不拉起搜索栈）。

> **⚠ 非洁净机注意（`-p` 项目名）**：编排文件顶层固定 `name: sm75-stack`；若主机上已有同名 compose 项目（例如另一套面板栈在跑），`up` 会撞项目名/网络/端口。请改用 `-p <自定义项目名>`（如 `docker compose -p sm75-panel2 -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel`）或换独立主机；同时确认 1615 端口与 external 网络 `sm75-bench-verifiers`（`172.30.4.0/24`）未被占用，端口被占时改 `.env` 的 `SM75_PANEL_PORT`。若同机旧栈仍在运行：其占用的共享 external 网络 `sm75-bench-verifiers` 与静态 IP `${SM75_PANEL_BENCH_IP:-172.30.4.5}` 会与新项目冲突 → 改 `.env` 的 `SM75_PANEL_BENCH_IP`（如 `172.30.4.6`）或改 `SM75_BENCH_NETWORK` 另建网络/停旧栈。

## 一、本版本是什么 · 部署拓扑

`panel-v53` 是**独立面板版本**的发布包：核心件是 `sm75-panel:v53` 镜像（独立容器，**不随引擎镜像合并**），搭配同仓的编排（`docker/gpustack/panel/docker-compose.stack.yml`）、配置样例（`.env.stack.example`）、脚本（`docker/gpustack/scripts/`）与探针薄层（`docker/gpustack/panel/probe/`）。

部署拓扑（两种组合，先起面板即可）：

```
浏览器 ──HTTP──▶  sm75-panel:v53（端口 1615，容器 sm75-panel）
                        ▲
                        │ 探针帧上报（POST /api/engine/v1/report，Bearer=SM75_PROBE_TOKEN）
                        │
       引擎容器（GPUStack 模型行 / 通用 vLLM）── 探针薄层（可选；镜像内建或 deploy-probe.sh 注入）
```

- **仅面板**：本 Release 的镜像分卷即可拉起；面板自带性能监控、快速会话、工作台（内置 DSH 运行时）、测速/SQL/BenchLocal 页、插件页等；未接引擎时监控与测速无数据，其余界面可用。
- **接引擎（可选）**：面板展示的 GPU/引擎/主机指标全部经**探针**上报，面板不直连引擎取指标。探针可随引擎镜像内置（我方镜像），或用 `deploy-probe.sh sidecar|overlay` 注入通用 OpenAI 兼容引擎（§八）。
- **完整栈（可选）**：`docker-compose.stack.yml` 共编排 10 个容器（面板＋搜索栈 5 个 `firecrawl-*`/`searxng`＋BenchLocal 3 个 `sm75-bench-*`）；搜索栈 4 镜像与 BenchLocal 3 验证器镜像（约 40.9 GB）**不在本 Release**（§六、§九）。

本版本发布资产（Release `panel-v53`）：`sm75-panel:v53` 镜像分卷、`vendor/{lo26,ipsenav}` 构建大件（自建路线用）、`harness`（自建路线用）、sha256 清单、本教程的独立 MD 副本。逐件字节与 sha256 见 §十二。

## 二、前置条件

| 项 | 要求 | 说明 |
|---|---|---|
| 操作系统 | Linux（实测 Ubuntu 24.04） | 需能运行 Docker 与 `docker compose` |
| Docker | Docker 29.x ＋ `docker compose` 插件 | 教程所有命令基于 compose v2 语法（`docker compose`，非 `docker-compose`） |
| 磁盘 | ≥ 8 GB 可用（镜像约 4.6 GB ＋ 分卷 1.43 GB；加载后可 `--clean-parts` 清分卷） | 数据卷随使用增长 |
| 端口 | 宿主机 1615 可达（`SM75_PANEL_PORT` 可改） | 默认只发布面板 1615 与 Firecrawl 回环 3002（全栈时） |
| GPU / 驱动 | **面板本体不需要 GPU 与 NVIDIA 驱动** | 仅在接入引擎时按引擎自身文档准备：实测环境为 Ubuntu 24.04＋NVIDIA 驱动 580.178.04＋8×Tesla T10（见 [docs/engines/sm75.md](engines/sm75.md)、[docs/engines/rt.md](engines/rt.md)）；P8 降档链依赖宿主 `libnvidia-api.so.1` 与驱动版本对齐 |
| 实用工具 | `curl`、`tar`、`sha256sum`、`gzip` | 路线 B2 自建解包 `.tar.zst` 另需 `zstd`（缺失时脚本以 `missing=zstd` 退出 2） |
| 浏览器 | Chrome / Edge 等现代浏览器 | 用于面板界面操作 |

## 三、获取物料（Release 资产 / 源码）

**取得仓库**（两种方式任选）：

```bash
# 方式 A：git clone 后切到本发布 tag（推荐；文档与脚本同版本）
git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
git checkout panel-v53
# 方式 B：若只做「零构建 load 起面板」，只需本仓 docker/gpustack/ 目录内容
```

**下载资产**（Release `panel-v53`；与 §十二 清单一致）：

```bash
mkdir -p .panel-assets && cd .panel-assets
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v53
curl -fLO $BASE/ASSETS-SHA256SUMS-v1.txt
curl -fLO $BASE/sm75-panel-v53.tar.gz.part-aa     # 面板镜像分卷（单卷 1.43 GB）
# 仅自建路线（B2）需要以下三件；只起面板可跳过：
curl -fLO $BASE/vendor-lo26-v53.tar.zst
curl -fLO $BASE/vendor-ipsenav-v53.tar.zst
curl -fLO $BASE/vendor-harness-0.3.0-rc.4.tar.gz
cd ..
```

**校验**（sha256sum 兼容；`--ignore-missing` 允许只校验已下载的件）：

```bash
cd .panel-assets && sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing && cd ..
```

> 也可跳过手工下载：§四 的 `load-panel-image-v1.sh` 会自动下载 `ASSETS-SHA256SUMS-v1.txt` 与镜像分卷到 `.panel-assets/`。

## 四、载入镜像与指纹断言

**推荐：一条命令（自动下载 → sha256 校验 → `docker load` → Id/Size 断言）**

```bash
bash docker/gpustack/scripts/load-panel-image-v1.sh
# 常用选项：--dry-run 先看 URL/目标/期望；--verify-only 只下载+校验；--clean-parts 成功后清分卷缓存
```

成功指纹：`PANEL_VERIFY_OK parts=1`、`PANEL_LOAD_OK id=sha256:187407b8… size=4926331761`；失败时打印 `PANEL_LOAD_FAIL …` 并按原因以退出码 2（缺依赖/条目/下载失败）或 3（sha256 或镜像断言失配）退出。

**手工等价**：

```bash
cd .panel-assets
cat sm75-panel-v53.tar.gz.part-aa | gzip -dc | docker load
docker image inspect sm75-panel:v53 --format '{{.Id}} {{.Size}}'
# 期望输出：sha256:187407b889c83d7afa6bb956adde3e098ed04435c4d75d3b117da9761a9cecff 4926331761
```

> 镜像指纹（钉定）：`sm75-panel:v53` Id `sha256:187407b889c83d7afa6bb956adde3e098ed04435c4d75d3b117da9761a9cecff`，Size `4,926,331,761` B（14 层）。分卷命名 `sm75-panel-v53.tar.gz.part-*`（`split -b 1900M`；本发布仅 1 卷 `part-aa`），脚本按清单通配匹配，单卷也要完整校验 sha256。

## 五、创建网络与 `.env`（4 个必填项）

**1) external 共享网络**（`bench-net`；面板取静态 IP `172.30.4.5`，须落在该子网）：

```bash
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
```

> 网络名与子网可改：`.env` 中 `SM75_BENCH_NETWORK`（默认 `sm75-bench-verifiers`）与 `SM75_PANEL_BENCH_IP`（默认 `172.30.4.5`，须在子网内）。

**2) 复制样例并填 4 个必填项**（`.env` 已在 `.gitignore` 中，不要提交入库）：

> 推荐直接用统一部署脚本（在**仓库根目录**执行）：`bash docker/gpustack/scripts/deploy-panel-stack-v1.sh`（默认全栈 10 容器，需搜索栈 4 镜像＋BenchLocal 40.9GB 镜像；**仅起面板**加 `--panel-only`）—— 自动生成 4 项随机密钥（不回显）并**交互提示填写 `SEARXNG_CONTACT_URL`**、建网络、up 并健康检查。以下为等价手工步骤：

```bash
cd docker/gpustack/panel
cp .env.stack.example .env
# 逐项生成随机值（也可手工编辑 .env 填入）
sed -i "s/^FIRECRAWL_POSTGRES_PASSWORD=.*/FIRECRAWL_POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env
sed -i "s/^SEARXNG_SECRET=.*/SEARXNG_SECRET=$(openssl rand -hex 24)/" .env
sed -i "s/^SM75_PROBE_TOKEN=.*/SM75_PROBE_TOKEN=$(openssl rand -hex 24)/" .env
sed -i "s/^SM75_BENCH_VERIFIER_KEY=.*/SM75_BENCH_VERIFIER_KEY=$(openssl rand -hex 24)/" .env
# 联系邮箱/URL（Wikipedia/Wikidata/OSM API 强烈建议，公开展示；留空可启动但三引擎注册失败）
# 填 .env: SEARXNG_CONTACT_URL=mailto:you@example.com 或 https://example.com/contact
```

| 变量（前 4 项必填；`SEARXNG_CONTACT_URL` 强烈建议） | 生成/取值 | 作用 |
|---|---|---|
| `FIRECRAWL_POSTGRES_PASSWORD` | `openssl rand -hex 16` | Firecrawl Postgres 密码 |
| `SEARXNG_SECRET` | `openssl rand -hex 24` | SearXNG 运行期 secret |
| `SM75_PROBE_TOKEN` | `openssl rand -hex 24` | 面板侧探针上报 Bearer token；**须与引擎行 env `SM75_PANEL_TOKEN` 同值** |
| `SM75_BENCH_VERIFIER_KEY` | `openssl rand -hex 24`（≥32 字符） | 面板与 3 个 `sm75-bench-*` 容器共享的验证器密钥（不是模型 API Key） |
| `SEARXNG_CONTACT_URL` | `mailto:you@example.com` 或 `https://...`（真实联系邮箱/URL，公开展示） | Wikipedia/Wikidata/OpenStreetMap 强烈建议；留空可启动但三引擎注册失败（部署脚本会提示） |

这四项由 compose 以 `${VAR:?...}` 在解析期强制，缺项即报错。`SEARXNG_CONTACT_URL` 不在 compose 强制项内，但强烈建议填写（部署脚本会提示；留空则 wikipedia/wikidata/openstreetmap 三引擎注册失败）。常用可选变量（样例中均有注释）：`SM75_PANEL_IMAGE`（默认 `sm75-panel:v53`）、`SM75_PANEL_PORT`（默认 `1615`）、`SM75_EXTENSIONS`（首启扩展，compose 默认 `benchlocal`；可设 `benchlocal,sql,speedtest`）、`SM75_ENGINE_ID/RUNTIME/URL/MODEL/KEY`（面板回源引擎默认接入，可留空由行 env 填）、`MINERU_URL`/`MINERU_API_KEY`、`SM75_BENCH_IMAGE`/`SM75_BENCH_VERIFIERS`、`FIRECRAWL_HOSTIP`/`FIRECRAWL_HOSTPORT`、`SM75_PANEL_DATA` 等。

## 六、起面板

**仅起面板（推荐起点；`--no-deps` 不拉起搜索栈依赖）**：

> **⚠ 非洁净机（`-p` 项目名）**：`docker-compose.stack.yml` 顶层 `name: sm75-stack` 固定。主机上若已存在同名 compose 项目、或 1615 端口 / `sm75-bench-verifiers` 网络（`172.30.4.0/24`，面板静态 IP `172.30.4.5`）被占用，请加 `-p <自定义项目名>` 或换独立主机后再起：
> `docker compose -p sm75-panel2 -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel`（端口冲突时同时在 `.env` 改 `SM75_PANEL_PORT`）；同机旧栈仍在跑时共享 external 网络 `sm75-bench-verifiers` 的静态 IP `${SM75_PANEL_BENCH_IP:-172.30.4.5}` 会冲突 → 改 `.env` 的 `SM75_PANEL_BENCH_IP`（如 `172.30.4.6`）或改 `SM75_BENCH_NETWORK`/停旧栈；external 网络不存在时先按 §五 创建（`--subnet 172.30.4.0/24`）。

```bash
cd docker/gpustack/panel
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
docker compose -f docker-compose.stack.yml ps
```

**起全栈（可选）**：需先 `docker load` 搜索栈 4 镜像（`sm75-firecrawl:v2.11.987-f9f78be`、`sm75-firecrawl-playwright:2.0-20261225`、`sm75-firecrawl-nuq-postgres:17`、`sm75-searxng:2026.12.26-34c1913-cnfix1`，另需基础镜像 `redis:alpine`、`rabbitmq:3-management`），或备齐 `./vendor/{firecrawl,searxng}` 源树并去掉 `--no-build`；BenchLocal 3 验证器镜像（约 40.9 GB，`SM75_BENCH_IMAGE`）不在本 Release，未载入时先只起 7 个服务（`sm75-panel firecrawl-api firecrawl-playwright firecrawl-redis firecrawl-rabbitmq firecrawl-postgres searxng`），载入后再 `up -d` 三个 `sm75-bench-*`。

```bash
docker compose -f docker-compose.stack.yml up -d --no-build --pull never   # 全栈（镜像齐备时）
```

**零副作用配置校验**（不启动任何容器）：

```bash
cp .env.stack.example .env.test   # 填任意明显假值即可
docker compose -f docker-compose.stack.yml --env-file .env.test config --services | sort
# 期望恰 10 行：firecrawl-api / firecrawl-playwright / firecrawl-postgres /
#              firecrawl-rabbitmq / firecrawl-redis / searxng / sm75-bench-bugfind /
#              sm75-bench-cli / sm75-bench-hermes / sm75-panel
```

面板地址：`http://<宿主机>:${SM75_PANEL_PORT:-1615}/`（默认 1615）。`sm75-panel` 以 `seccomp=unconfined` 运行（内置浏览器组件需要非默认 seccomp）；健康检查为 `curl -fsS http://127.0.0.1:1615/`。

## 七、首启验证

1. **容器与健康**：`docker compose -f docker-compose.stack.yml ps` → `sm75-panel` 为 `healthy`（健康检查 `GET /`，`interval 15s`、`start_period 10s`）。
2. **HTTP 可达**：`curl -fsS http://127.0.0.1:1615/` 返回页面 HTML。
3. **浏览器登录**：打开 `http://<宿主机>:1615/`，按页面提示完成访问密钥设置并登录；刷新页面后会话保持。
4. **探针帧（接引擎后）**：引擎行启动探针后，面板监控页顶部 KPI 条出现主机指标（CPU 型号/频率/使用率、负载、内存、swap、uptime、温度、主机名、网络速率、磁盘列表，共 17 键）与 GPU/引擎指标；GPU 实时状态按 0.5 s 轮询刷新。
5. **探针自检（可选，接入后）**：`bash deploy/deploy-probe.sh check --container <探针容器名>`、`bash deploy/deploy-probe.sh check --bundle .`（在 `docker/gpustack/panel/probe/` 下执行）。
6. **工作台**：进入面板「工作台」可见内置 DSH 运行时；搜索与文档解析分别取决于 Firecrawl 插件与 `MINERU_URL` 配置。

## 八、接入引擎（两条路径）

> 通用约定：面板按**探针上报的帧**展示；`SM75_PANEL_TOKEN`（引擎行/探针侧）必须等于面板 `.env` 的 `SM75_PROBE_TOKEN`（不同值 → 上报 401）；`SM75_ENGINE_URL` 只作探针内部抓取 `/metrics`（容器内 `127.0.0.1:<端口>`），跨机对外地址用 `SM75_ENGINE_ADVERTISE_URL`（或 `SM75_ENGINE_ADVERTISE_HOST`）写入帧 `model_access.baseUrl`（跨机必填，不能写 `127.0.0.1`；显式非法 → `model_access=null`，不回退 127）。上报间隔 `SM75_PROBE_INTERVAL_S` 默认 2 s、**钳制到 [0.5, 4] s**（越界会被钳到边界并写日志）。`SM75_PANEL_URL` 未设置 = dry-run（帧打印 stdout、不 POST）。`SM75_ENGINE_KEY` 帧内只上报 `hasKey` 布尔（不含值）。

### 路径 A · GPUStack 模型行（引擎镜像内置探针）

适用：引擎镜像已内置探针（如 Pure-RT 探针薄层镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`），或按 [docs/engines/sm75.md](engines/sm75.md) 的镜像。只需在 GPUStack 模型行的 env 里加：

```sh
SM75_PANEL_URL=http://<控制机>:1615/api/engine/v1/report
SM75_PANEL_TOKEN=<与面板 .env 中 SM75_PROBE_TOKEN 相同>
SM75_ENGINE_ID=<行名/引擎标识>
SM75_ENGINE_URL=http://127.0.0.1:<引擎端口>
SM75_ENGINE_ADVERTISE_URL=http://<GPU机>:<端口>
SM75_ENGINE_MODEL=<模型名>
# 可选：P8 降档链（宿主无 pstate 服务时；与宿主服务二选一）
POWER_MODE=pstate
PSTATE_GPUS=0,1,2,3,4,5,6,7
PSTATE_IDLE_TIMEOUT=120
```

- `SM75_ENGINE_ID` 建议用模型行名；`SM75_ENGINE_ADVERTISE_URL` 用面板可达的 GPU 机地址与端口（如 `http://192.0.2.10:8000`）。
- P8 相关：`POWER_MODE=pstate` 时 wrapper 拉起容器内 supervisor；`PSTATE_GPUS`（受管 GPU 列表，也作帧 `gpu_ids` 行标记源）、`PSTATE_HIGH`/`PSTATE_LOW`（默认 16/8）、`PSTATE_IDLE_TIMEOUT`（默认 1800，运行期可改 30–86400）；宿主已有 `pstate-host` 类常驻服务时置 `SM75_PSTATE_DISABLE=1` 避免同写 P-state。`libnvidia-api.so.1` 须与宿主驱动版本对齐（`nvidia-pstated` 依赖其 dlopen）。
- 完整参数见 [docs/engines/sm75.md](engines/sm75.md)（SM75 主线）、[docs/engines/rt.md](engines/rt.md)（Pure-RT）；后端注册字段见 [gpustack/backend-version-card-v1.md](../gpustack/backend-version-card-v1.md)。
- 其他探针 env：`SM75_PROBE_DISABLE=1`（不后台拉探针）、`SM75_PROBE_P8_STUB=1`（回退旧桩）、`SM75_PROBE_MODEL_ACCESS=0`（帧 `model_access` 发 `null`）、`SM75_PROBE_P2P=0`（关 P2P 能力矩阵采集）。

### 路径 B · 通用 vLLM / OpenAI 兼容引擎（`deploy-probe.sh`）

探针包在 `docker/gpustack/panel/probe/`（不修改引擎逻辑）。先准备 token 文件（权限 600，内容＝与面板 `SM75_PROBE_TOKEN` 同值；脚本只报 `token=set(len=N)`，不打印值）：

```bash
cd docker/gpustack/panel/probe
umask 077; printf '%s' '<与面板 SM75_PROBE_TOKEN 相同>' > ./panel-token.txt

# sidecar 预演（不执行 docker、不写文件）：1 个探针容器
bash deploy/deploy-probe.sh sidecar --gpus all --network host \
  --engine-url http://127.0.0.1:8000 --engine-model <模型名> \
  --advertise-url http://<GPU机>:8000 \
  --panel-url http://<控制机>:1615/api/engine/v1/report \
  --panel-token-file ./panel-token.txt --engine-id vllm035-gpu --dry-run

# 去掉 --dry-run 实跑；--print-compose / --write-compose <file> 可输出 compose 片段

# overlay（可构建镜像的引擎，如 vllm/vllm-openai:v0.35.0；P8 需用 overlay；目标 tag 已存在 rc=3 不覆盖）
bash deploy/deploy-probe.sh overlay --image vllm/vllm-openai:v0.35.0 \
  --tag vllm-v035-probe-1.1.0 --pstate-gpus 0,1,2,3 --pstate-idle-timeout 1800 \
  --advertise-url http://<GPU机>:8000 --panel-token-file ./panel-token.txt --dry-run

# 校验 / 回退
bash deploy/deploy-probe.sh check --container <探针容器名>
bash deploy/deploy-probe.sh check --bundle .
bash deploy/deploy-probe.sh uninstall --name sm75-probe --clean-workdir --dry-run
```

- 两种接法：`sidecar`＝1 个旁路容器（默认 `--with-p8 off`，帧 `power.state=null`；`--with-p8 experimental` 为实验性）；`overlay`＝在目标镜像上做一次 MB 级薄构建（wrapper 拉起 supervisor＋探针，P8 完整）。**要 P8 请用 overlay。**
- 常用选项：`--dry-run`、`--panel-url`、`--panel-token-file`、`--engine-id`、`--engine-url`、`--advertise-url`、`--engine-model`、`--engine-key-file`、`--engine-runtime`、`--pstate-gpus/--pstate-high/--pstate-low/--pstate-idle-timeout`、`--nvapi-lib`、`--workdir`、`--probe-dir`、`--print-compose`/`--write-compose`、`--recreate`、`--force`。退出码：`0` 成功；`2` 参数错误；`3` 前置/冲突；`4` 执行失败；`5` 部分完成；`check` 失败 `1`。
- 跨机时探针侧 env 同路径 A（`SM75_PANEL_URL`/`SM75_PANEL_TOKEN`/`SM75_ENGINE_ID`/`SM75_ENGINE_URL`/`SM75_ENGINE_ADVERTISE_URL`/`SM75_ENGINE_MODEL`）；细节与全部 env 见 [docker/gpustack/panel/probe/deploy/README.md](../docker/gpustack/panel/probe/deploy/README.md) 与 [docker/gpustack/panel/probe/README.md](../docker/gpustack/panel/probe/README.md)。

## 九、可选增强

- **搜索栈**（Firecrawl＋SearXNG）：载入 4 个搜索栈镜像后起全栈（§六），或把 `FIRECRAWL_URL`/`SEARXNG_ENDPOINT` 指向外部实例；Firecrawl API 默认只发布到 `127.0.0.1:3002`（`FIRECRAWL_HOSTIP`/`FIRECRAWL_HOSTPORT` 可改）。
- **DSH 插件 / 工作台**：面板镜像内置 DSH 运行时与预置插件（`dsh-seed`、`vendor/{python,pnpm,node}` 已随仓/镜像）；「插件」页可查看与开关本地插件。
- **MinerU 文档解析**：在 `.env` 设 `MINERU_URL` / `MINERU_API_KEY`。
- **BenchLocal 3 验证器**（约 40.9 GB 镜像 `vllm-sm75-gpustack:v0.1.7-cn-r33df5-bench`，可用 `SM75_BENCH_IMAGE` 覆盖）：不在本 Release；`docker pull` 或 `docker save`/`docker load` 后在 `.env` 中匹配镜像名并 `up -d` 三个 `sm75-bench-*`；`/console-api/benchlocal` 对 `bugfind-15`/`cli-40`/`hermesagent-20` 返回 `ready:true`。
- **自建面板镜像（路线 B2）**：用本 Release 的 `vendor-lo26-v53.tar.zst`、`vendor-ipsenav-v53.tar.zst`、`vendor-harness-0.3.0-rc.4.tar.gz` 备件后构建（需 `zstd`；构建本身仍需外网拉基础镜像/apt/pip/npm）：

```bash
bash docker/gpustack/scripts/prefetch-panel-assets-v1.sh     # 下载+校验 lo26/ipsenav/harness，解包到 vendor/ 并组装 .panel-build-ctx/；--dry-run 可预览
cd docker/gpustack/vendor && sha256sum -c --ignore-missing SHA256SUMS && cd ../../..
docker build -f .panel-build-ctx/panel/Dockerfile.sm75-panel -t sm75-panel:v53 .panel-build-ctx
```

  成功指纹（日志尾）：`PANEL_VERSION_OK`、`SHAS_OK`、`NODE_CHECK_OK`、`PLUGIN_VERSION_OK`、`THREE_PLUGIN_SEED_OK`、`PRESET_DRIFT_CHECK_OK`、`VENV_IMPORTS_OK`。`prefetch` 的 harness 取自 Release `panel-v53` 的 `vendor-harness-0.3.0-rc.4.tar.gz`（脚本内钉定 sha256 `0cd7fb6d…`），自动改名放置为 `docker/gpustack/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` 并解包到 `.panel-build-ctx/harness/`。

## 十、升级、回退与备份

```bash
cd docker/gpustack/panel
# 升级前备份 .env（不要提交）
cp .env .env.bak-$(date +%Y%m%d-%H%M%S)

# 升级面板镜像：载入新镜像后改 .env 的 SM75_PANEL_IMAGE=sm75-panel:<新 tag>，再只重建面板（--no-deps）
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
docker compose -f docker-compose.stack.yml ps

# 回退面板：把 SM75_PANEL_IMAGE 改回旧 tag（旧 tag 保留不删）后同样 up -d
# 全栈停机/清理（勿加 -v：会删数据卷；bench-net 为 external 不随 down 删除）
docker compose -f docker-compose.stack.yml down
```

- 数据在命名卷（`sm75-stack_sm75-panel-data` ↔ `/var/lib/gpustack/panel`、`sm75-stack_sm75-panel-dsh-data` ↔ `/dsh` 等），升级/重建不删卷。
- 探针回退：模型行镜像 tag 改回旧探针镜像后按平台流程重启行；或 `SM75_PROBE_P8_STUB=1` 回退旧桩、`SM75_PSTATE_DISABLE=1` 关 P8。
- 本 Release 资产分卷可保留在 `.panel-assets/` 供重装（或 `--clean-parts` 清理后重新下载）。

## 十一、FAQ（常见问题）

| 症状 | 原因 / 处理 |
|---|---|
| 面板容器启动即退 / 浏览器插件功能异常 | compose 已设 `security_opt: seccomp=unconfined`（内置 Chromium 需要）；确认未被覆盖 |
| `docker compose up` 报 4 个搜索栈镜像缺失 | 搜索栈 4 镜像不在本 Release：只起面板用 `up -d --no-deps … sm75-panel`；或先 `docker load` 4 镜像 / 备齐 `./vendor/{firecrawl,searxng}` 源树并去掉 `--no-build` |
| `sm75-bench-*` 未就绪 | BenchLocal 40.9 GB 镜像未载入：先只起 7 个服务；载入后 `up -d` 三个 `sm75-bench-*`；或 `SM75_BENCH_IMAGE` 指向本地等效镜像 |
| 探针上报 401 / 被拒 | 行/探针 env `SM75_PANEL_TOKEN` 与面板 `.env` 的 `SM75_PROBE_TOKEN` 不一致；改后重启对应容器 |
| `model_access` 为 `null` | 未显式设置 `SM75_ENGINE_URL` 且未设 `SM75_ENGINE_ADVERTISE_URL/HOST`，或显式 advertise 非法（非 http/https、缺 host、端口非法）；显式非法不回退 127 |
| 间隔设 0.5 s 不生效 | `SM75_PROBE_INTERVAL_S` 钳制 **[0.5, 4] s**（默认 2）；越界被钳到边界并写日志 |
| P8 不生效 / 与宿主冲突 / sidecar 无 P8 | `sidecar` 默认 `--with-p8 off`（要 P8 用 overlay）；容器内 supervisor 与宿主 `pstate-host` 二选一（停宿主 unit 或 `SM75_PSTATE_DISABLE=1`）；`libnvidia-api.so.1` 须与宿主驱动版本对齐 |
| 引擎容器无 `curl`，P8 不 ready | 探针 `v1.1.0-r6c` 起 supervisor 优先 `python3 urllib`、无 python3 才回退 curl；确认探针版本 |
| 面板/引擎端口混乱（如 40000 ↔ 40001） | `SM75_ENGINE_URL` 是探针内部抓取地址（容器内 127.0.0.1 引擎端口），对外用 `SM75_ENGINE_ADVERTISE_URL/HOST`；面板端口 `SM75_PANEL_PORT`（默认 1615） |
| 面板镜像无法构建（路线 B2） | 缺 `vendor/{lo26,ipsenav}` 或 `harness`：先跑 `docker/gpustack/scripts/prefetch-panel-assets-v1.sh`（`dsh-seed` 与 `vendor/{python,pnpm,node}` 已随仓）；或改用路线 B1 `load-panel-image-v1.sh` 零构建 |
| `sha256sum -c` 失败 | 重新下载该资产（对比 §十二 的字节/sha256）；只下部分件时加 `--ignore-missing`；检查是否下载中断 |
| SearXNG 挂载目录 `Permission denied` | SearXNG entrypoint 会把 `./searxng` chown 到 `977:977`；用 `sudo chown`/`sudo rm` 或改用命名卷 |
| 分卷只有 `part-aa` 一个文件 | 本发布镜像 gz 后 1,432,391,204 B < 1900M，`split` 只产出 1 卷，属正常；脚本按 `part-*` 通配校验 |
| `docker compose up` 报项目名/网络/端口冲突（主机已有 `sm75-stack` 项目或 1615 被占） | 用 `-p <自定义项目名>` 另起项目，或换独立主机；端口冲突改 `.env` 的 `SM75_PANEL_PORT`；`sm75-bench-verifiers` 网络须子网 `172.30.4.0/24`（可删后按子网重建） |

## 十二、资产清单 / 校验表 / 版本与边界

**Release `panel-v53` 资产**（下载 URL 前缀 `https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v53/`）：

| 资产 | 字节 | sha256 | 用途 |
|---|---:|---|---|
| `sm75-panel-v53.tar.gz.part-aa` | 1,432,391,204 | `9c6ffda06eab36530fcb8c0287e3e054ce2448b32d34b57c1336337db770fdab` | `sm75-panel:v53` 镜像分卷（`docker save \| gzip -1`，`split -b 1900M`，共 1 卷） |
| `vendor-lo26-v53.tar.zst` | 284,553,686 | `7e1af34b86b98c47ff1e7a971e564f647bc219153e0cb4579d1814b58fee2314` | 路线 B2 构建件：`vendor/lo26/`（解包后内层 `SHA256SUMS` 自校验） |
| `vendor-ipsenav-v53.tar.zst` | 252,253,887 | `5ef3314fcddce899e62300e9b6eef1bba949c86054f329c90fc98eec914ae5ba` | 路线 B2 构建件：`vendor/ipsenav/` |
| `vendor-harness-0.3.0-rc.4.tar.gz` | 234,022,569 | `0cd7fb6dfb4bd822220b4bfba54234991dab2c08a8fda1b53a8d6583cfb552ce` | 路线 B2 构建件：harness（放置名 `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz`，字节相同） |
| `ASSETS-SHA256SUMS-v1.txt` | 908 | （清单本身） | 上表 4 项资产的 sha256 清单（`sha256sum -c --ignore-missing`） |
| `panel-deploy-from-zero-v53.md` | — | — | 本教程的独立 MD 副本 |

- 镜像指纹：`sm75-panel:v53` Id `sha256:187407b889c83d7afa6bb956adde3e098ed04435c4d75d3b117da9761a9cecff`，Size `4,926,331,761` B（14 层）。
- 校验：`sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing`（本清单为 sha256sum 格式，支持注释行）；`load-panel-image-v1.sh` / `prefetch-panel-assets-v1.sh` 会逐件校验并在失配时 fail-closed（退出码 3）。
- **版本与边界（如实）**：
  - 本 Release 含：`sm75-panel:v53` 镜像分卷、路线 B2 构建大件（lo26/ipsenav/harness）、sha256 清单、本教程 MD。
  - 不含：搜索栈 4 镜像、BenchLocal 3 验证器镜像（约 40.9 GB）、引擎镜像（`vllm-sm75-gpustack:*`、`vllm-sm75-rt:*`）——分别按 §六/§九 与引擎文档获取。
  - 本教程命令与仓内文件（`docker/gpustack/panel/docker-compose.stack.yml`、`.env.stack.example`、`docker/gpustack/scripts/*`、`docker/gpustack/panel/probe/`）逐项对齐；镜像 Id/Size 与资产 sha256 为实测钉定值。
  - 版本绑定：`panel-v53` Release 的资产与文档按本版本钉定；`sm75-panel:v53` 镜像不与其他版本资产混用。
