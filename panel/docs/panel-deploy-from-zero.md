# 面板独立版本 panel-v58 — 从零开始部署教程（sm75-panel:v58）

> 本页是从零开始部署独立面板 `sm75-panel:v58` 的完整教程：**不需要 GPU、不需要先接引擎**——按「TL;DR」跑完即可把面板起起来并在浏览器打开；随后按章节接入引擎、探针与可选增强。
> 配套：部署手册 [panel/docs/panel-deploy.md](panel-deploy.md) · 独立面板栈 [panel/README-stack.md](../README-stack.md) · 脚本用法 [panel/scripts/README.md](../scripts/README.md) · English: [panel-deploy-from-zero.en.md](panel-deploy-from-zero.en.md)

## TL;DR · 快速开始（最少命令直达起面板）

> 前提：Linux 主机（实测环境 Ubuntu 24.04）＋ Docker 29.x ＋ `docker compose` 插件；已 `git clone` 本仓（下面命令在仓根执行）。可用磁盘 ≥ 9 GB（面板镜像约 4.65 GB ＋ 搜索栈包约 1.25 GB ＋ 分卷缓存 2.7 GB；装完可 `--clean-parts` 清分卷）。面板本体不要求 GPU/驱动。弱网环境见 §三「获取物料」的整仓/部署包方式。 **弱网环境**：不要用 `git clone --sparse`（`panel/` 约 15,029 个文件 / 约 284 MB，弱网实测 600 s 未完成）；首选 Release 的部署包 `panel-v58-deploy-bundle.tar.gz`（1.4 MB，58 文件）直接解包，见 §三。

```bash
# 1) 下载资产与 sha256 清单到 panel/.panel-assets/（面板镜像 1 卷 1.46 GB ＋ 搜索栈 1 卷 1.25 GB；-C - 断点续传）
mkdir -p panel/.panel-assets && cd panel/.panel-assets
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58
curl -fLO $BASE/ASSETS-SHA256SUMS-v1.txt
curl -fLO -C - $BASE/sm75-panel-v58.tar.gz.part-aa
curl -fLO -C - $BASE/sm75-search-stack-v58.tar.gz.part-aa
cd ../..
# 1b) 校验已下载件（--ignore-missing；此处校验 2 项（panel/search part）＝2/2 OK＝清单 2/8 行；sums 自身不参与校验；最少件/全件对照表见 §三）
(cd panel/.panel-assets && sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing)

# 2) 校验 + docker load + 指纹断言（成功指纹：PANEL_VERIFY_OK / PANEL_LOAD_OK id=…；SEARCH_LOAD_OK images=6）
bash panel/scripts/load-panel-image-v1.sh
bash panel/scripts/load-search-stack-v1.sh

# 3) 一键部署（默认 panel+search，7 容器）：自动生成 .env＋4 项随机密钥（不回显）、交互提示 SEARXNG_CONTACT_URL、建 bench 网络、up 并等健康
bash panel/scripts/deploy-panel-stack-v1.sh

# 4) 验收（期望 sm75-panel 为 healthy；curl 返回页面 HTML）
docker compose -f panel/docker-compose.stack.yml ps
curl -fsS http://127.0.0.1:1615/ | head -c 200; echo
```

浏览器打开 `http://<宿主机>:1615/`，按页面提示完成访问密钥设置并登录。想接入引擎/探针 → §八；想用 BenchLocal、自建镜像、只起面板等 → §六/§九。

> **只起面板（1 容器）**：`bash panel/scripts/deploy-panel-stack-v1.sh --panel-only`（只需面板镜像，不拉起搜索栈/验证器）；手工等价见 §六。
>
> **统一部署脚本组件说明**：`--components panel|search|bench`（逗号可多选；`panel` 始终包含）、`--panel-only`、`--with-search`、`--with-bench`、`--list-components`；交互终端未给组件参数时菜单选择（推荐 `panel+search`，搜索镜像未就绪时推荐 `panel`）；非交互未给参数默认 `panel+search`。支持 `--dry-run`/`--no-up`/`--non-interactive`/`--skip-contact-url`/`--env-file`（详见 [scripts/README.md](../scripts/README.md)）。
>
> **AI agent 部署**：可直接复制 [agent-deploy-prompt.md](agent-deploy-prompt.md) 里的提示词交给你的 agent（检查环境→确认联系邮箱/组件→下载校验→load→部署→验健康→回报）。

> **⚠ 非洁净机注意（`-p` 项目名）**：编排文件顶层固定 `name: sm75-stack`；若主机上已有同名 compose 项目（例如另一套面板栈在跑），`up` 会撞项目名/网络/端口。请改用 `-p <自定义项目名>`（如 `docker compose -p sm75-panel2 -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel`）或换独立主机；同时确认 1615 端口与 external 网络 `sm75-bench-verifiers`（`172.30.4.0/24`）未被占用，端口被占时改 `.env` 的 `SM75_PANEL_PORT`。若同机旧栈仍在运行：其占用的共享 external 网络 `sm75-bench-verifiers` 与静态 IP `${SM75_PANEL_BENCH_IP:-172.30.4.5}` 会与新项目冲突 → 改 `.env` 的 `SM75_PANEL_BENCH_IP`（如 `172.30.4.6`）或改 `SM75_BENCH_NETWORK` 另建网络/停旧栈。

## 一、本版本是什么 · 部署拓扑

`panel-v58` 是**独立面板版本**的发布包：核心件是 `sm75-panel:v58` 镜像（独立容器，**不随引擎镜像合并**），搭配同仓的编排（`panel/docker-compose.stack.yml`）、配置样例（`.env.stack.example`）、脚本（`panel/scripts/`）与探针薄层（`panel/probe/`）。

部署拓扑（两种组合，先起面板即可）：

```
浏览器 ──HTTP──▶  sm75-panel:v58（端口 1615，容器 sm75-panel）
                        ▲
                        │ 探针帧上报（POST /api/engine/v1/report，Bearer=SM75_PROBE_TOKEN）
                        │
       引擎容器（GPUStack 模型行 / 通用 vLLM）── 探针薄层（可选；镜像内建或 deploy-probe.sh 注入）
```

- **仅面板**：本 Release 的镜像分卷即可拉起；面板自带性能监控、快速会话、工作台（内置 DSH 运行时）、测速/SQL/BenchLocal 页、插件页等；未接引擎时监控与测速无数据，其余界面可用。
- **接引擎（可选）**：面板展示的 GPU/引擎/主机指标全部经**探针**上报，面板不直连引擎取指标。探针可随引擎镜像内置（我方镜像），或用 `deploy-probe.sh sidecar|overlay` 注入通用 OpenAI 兼容引擎（§八）。
- **完整栈（可选）**：`docker-compose.stack.yml` 共编排 10 个容器（面板＋搜索栈 6 个服务 `firecrawl-*`/`searxng`＋BenchLocal 3 个 `sm75-bench-*`）；搜索栈 6 镜像包随本 Release 提供（§四）；BenchLocal 3 验证器镜像（`sm75-bench:20261228-v1`，约 4.1 GB，非公开 registry）不在本 Release（§九）。

本版本发布资产（Release `panel-v58`）：`sm75-panel:v58` 镜像分卷、`vendor/{lo26,ipsenav}` 构建大件（自建路线用）、`harness`（自建路线用）、sha256 清单、本教程的独立 MD 副本。逐件字节与 sha256 见 §十二。

## 二、前置条件

| 项 | 要求 | 说明 |
|---|---|---|
| 操作系统 | Linux（实测 Ubuntu 24.04） | 需能运行 Docker 与 `docker compose` |
| Docker | Docker 29.x ＋ `docker compose` 插件 | 教程所有命令基于 compose v2 语法（`docker compose`，非 `docker-compose`） |
| 磁盘 | ≥ 9 GB 可用（镜像约 4.65 GB ＋ 分卷 1.46 GB；加载后可 `--clean-parts` 清分卷） | 数据卷随使用增长 |
| 端口 | 宿主机 1615 可达（`SM75_PANEL_PORT` 可改） | 默认只发布面板 1615 与 Firecrawl 回环 3002（全栈时） |
| GPU / 驱动 | **面板本体不需要 GPU 与 NVIDIA 驱动** | 仅在接入引擎时按引擎自身文档准备：实测环境为 Ubuntu 24.04＋NVIDIA 驱动 580.178.04＋8×Tesla T10（引擎参数见整仓 sm75/、rt/ 目录的 README；可选）；P8 降档链依赖宿主 `libnvidia-api.so.1` 与驱动版本对齐 |
| 实用工具 | `curl`、`tar`、`sha256sum`、`gzip` | 路线 B2 自建解包 `.tar.zst` 另需 `zstd`（缺失时脚本以 `missing=zstd` 退出 2） |
| 浏览器 | Chrome / Edge 等现代浏览器 | 用于面板界面操作 |

## 三、获取物料（Release 资产 / 源码）

**取得仓库**（三种方式任选；弱网推荐方式 C 部署包）：

```bash
# 方式 A：git clone 后切到本发布 tag（网络良好时推荐；文档与脚本同版本，整仓约 568 MB）
git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
git checkout panel-v58

# 方式 B：sparse-checkout 只拉 panel/（仅网络良好时使用）
#   旁注：panel/ 约 15,029 个文件 / 约 284 MB；弱网（约 35 KB/s）实测 600 s 仍未完成 —— 弱网请用方式 C
git clone --filter=blob:none --sparse https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend && git sparse-checkout set panel && git checkout panel-v58

# 方式 C（弱网首选）：部署包 panel-v58-deploy-bundle.tar.gz（1.4 MB，58 文件，解包得 panel/，无需 git）
#   含 panel/ 部署必需件：docker-compose.stack.yml、.env.stack.example、scripts/、searxng/ 配置、
#   docs/、probe/、README*.md、assets/panel-*.png、vendor/README.md、offline/README.md
mkdir -p panel/.panel-assets && cd panel/.panel-assets
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58
curl -fLO $BASE/ASSETS-SHA256SUMS-v1.txt
curl -fLO -C - $BASE/panel-v58-deploy-bundle.tar.gz
curl -fLO $BASE/panel-deploy-from-zero-v58.md
curl -fLO $BASE/agent-deploy-prompt-v58.md
sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing   # 已下 3 件 → 3/3 OK（清单 3/8 行）
cd ../.. && tar -xzf panel/.panel-assets/panel-v58-deploy-bundle.tar.gz   # 在当前目录得到 panel/
```

> 方式 C 的部署包只含 `panel/` 部署必需件（不含 `sm75/`、`rt/` 源码目录与镜像分卷）；镜像资产仍需按下节从 Release 下载（或由 §四 的 load 脚本自动下载）。

**下载镜像资产**（Release `panel-v58`；与 §十二 清单一致；`-C -` 支持断点续传）：

```bash
mkdir -p panel/.panel-assets && cd panel/.panel-assets
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58
curl -fLO $BASE/ASSETS-SHA256SUMS-v1.txt
curl -fLO -C - $BASE/sm75-panel-v58.tar.gz.part-aa         # 1,462,373,920 B（约 1.46 GB）
curl -fLO -C - $BASE/sm75-search-stack-v58.tar.gz.part-aa  # 1,250,177,809 B（约 1.25 GB；只起面板可跳过）
# 仅自建路线（B2）需要以下三件（合计约 771 MB）；零构建 load 不需要：
curl -fLO -C - $BASE/vendor-lo26-v58.tar.zst               # 284,553,686 B
curl -fLO -C - $BASE/vendor-ipsenav-v58.tar.zst            # 252,253,887 B
curl -fLO -C - $BASE/vendor-harness-0.3.0-rc.4.tar.gz      # 234,022,569 B
cd ../..
```

**校验**（sha256sum 兼容；`--ignore-missing` 只校验已下载的件——不加会因缺件 FAIL）：

```bash
cd panel/.panel-assets && sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing && cd ../..
```

**最少件 / 全件 校验对照**（清单共 8 项；只下部分件时用 `--ignore-missing`）：

| 场景 | 至少需下载的资产 | `--ignore-missing` 结果 |
|---|---|---|
| 仅面板（`--panel-only`） | `ASSETS-SHA256SUMS-v1.txt` ＋ `sm75-panel-v58.tar.gz.part-aa` | 1/1 OK（清单 1/8 行） |
| 面板+搜索栈（默认） | ＋ `sm75-search-stack-v58.tar.gz.part-aa` | 2/2 OK（清单 2/8 行） |
| ＋ 文档（教程 / agent / 部署包） | ＋ `panel-deploy-from-zero-v58.md`、`agent-deploy-prompt-v58.md`、`panel-v58-deploy-bundle.tar.gz` | 5/5 OK（清单 5/8 行） |
| 全部 8 件（含路线 B2 自建 3 件 vendor） | 8 件全下 | 8/8 OK（清单 8/8 行） |

> TL;DR 只下 3 件（sums＋panel part＋search part）→ 校验 **2/2 OK（清单 2/8 行）**；`8/8` 仅当 8 件全下（含 3 件 vendor）时成立。vendor 三件仅路线 B2 自建需要，零构建 load 不需要。

**弱网下载建议**（大卷单连接慢时）：

- 单连接实测（外部弱网）约 40–300 KB/s，8 并发约 640 KB/s；2.71 GB 两个大卷整下可能需 1–2 小时——用 `-C -` 断点续传：中断后**原命令重跑**即自动续传，可分时段完成。
- 可适度并行下载两个大卷（按需只下其中一个；每个连接都带 `-C -`）：

```bash
mkdir -p panel/.panel-assets && cd panel/.panel-assets
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58
curl -fL --retry 3 --retry-delay 5 -C - -O $BASE/sm75-panel-v58.tar.gz.part-aa &
curl -fL --retry 3 --retry-delay 5 -C - -O $BASE/sm75-search-stack-v58.tar.gz.part-aa &
wait
cd ../.. && (cd panel/.panel-assets && sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing)
```

> 也可跳过手工下载：§四 的 `load-panel-image-v1.sh` / `load-search-stack-v1.sh` 会自动下载 `ASSETS-SHA256SUMS-v1.txt` 与对应分卷到 `panel/.panel-assets/`。

## 四、载入镜像与指纹断言

**推荐：脚本一条命令（自动下载 → sha256 校验 → `docker load` → 断言）**

```bash
bash panel/scripts/load-panel-image-v1.sh      # 面板镜像：断言 Image Id（Size 仅打印参考）
bash panel/scripts/load-search-stack-v1.sh     # 搜索栈 6 镜像包：加载后断言 6 个 tag 存在（只起面板可跳过）
# 常用选项：--dry-run 先看 URL/目标/期望；--verify-only 只下载+校验；--clean-parts 成功后清分卷缓存
```

成功指纹：`PANEL_VERIFY_OK parts=1`、`PANEL_LOAD_OK id=sha256:00c5d753… size=…`、`SEARCH_LOAD_OK images=6`；失败时打印 `PANEL_LOAD_FAIL …` / `SEARCH_LOAD_FAIL …` 并按原因以退出码 2（缺依赖/条目/下载失败）或 3（sha256 或镜像断言失配）退出。

> **搜索栈通用 tag 提示（`redis:alpine` / `rabbitmq:3-management`）**：搜索包内含这两个通用 tag。若主机已存在同名 tag 且 Id 与包内不同，`load-search-stack-v1.sh` 会在加载前打印 `SEARCH_PRE_TAG`、加载后打印 `WARN_SEARCH_TAG_CONFLICT` 与恢复命令（`docker tag <原Id> redis:alpine`）；运行中的既有容器按 Image Id 绑定不受影响，旧镜像不会被删除。

**手工等价**：

```bash
cd panel/.panel-assets
cat sm75-panel-v58.tar.gz.part-aa | gzip -dc | docker load
docker image inspect sm75-panel:v58 --format '{{.Id}}'
# 期望输出：sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b
cat sm75-search-stack-v58.tar.gz.part-aa | gzip -dc | docker load
for t in sm75-firecrawl:v2.11.987-f9f78be sm75-firecrawl-playwright:2.0-20261225 sm75-firecrawl-nuq-postgres:17 sm75-searxng:2026.12.26-34c1913-cnfix1 redis:alpine rabbitmq:3-management; do docker image inspect "$t" --format '{{.RepoTags}} {{.Id}}'; done
cd ../..
```

> 镜像指纹（钉定）：`sm75-panel:v58` Id `sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b`，参考 Size `4,992,705,471` B（14 层；Docker 29 的 containerd 镜像存储可能报压缩后的 Size，仅参考，以 Image Id 为准）；**脚本只断言 Image Id**（Docker 29 的 containerd 镜像存储可能报压缩后的 Size，故 Size 仅打印参考、不作失败判据）。分卷命名 `sm75-panel-v58.tar.gz.part-*`、`sm75-search-stack-v58.tar.gz.part-*`（`split -b 1900M`；本发布各只有 1 卷 `part-aa`），脚本按清单通配匹配，单卷也要完整校验 sha256。搜索栈包内含 6 个服务镜像（另含构建基座等额外镜像层，加载后只断言上述 6 个 tag）。

## 五、创建网络与 `.env`（4 个必填项）

**1) external 共享网络**（`bench-net`；面板取静态 IP `172.30.4.5`，须落在该子网）：

```bash
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
```

> 网络名与子网可改：`.env` 中 `SM75_BENCH_NETWORK`（默认 `sm75-bench-verifiers`）与 `SM75_PANEL_BENCH_IP`（默认 `172.30.4.5`，须在子网内）。

**2) 复制样例并填 4 个必填项**（`.env` 已在 `.gitignore` 中，不要提交入库）：

> 推荐直接用统一部署脚本（在**仓库根目录**执行）：`bash panel/scripts/deploy-panel-stack-v1.sh`（默认 `panel+search` 7 容器——需面板镜像＋搜索栈 6 镜像包；**仅起面板**加 `--panel-only`；**加 BenchLocal** 加 `--with-bench`，另需 bench 验证器镜像）—— 自动生成 4 项随机密钥（不回显）并在选中 `search` 时**交互提示填写 `SEARXNG_CONTACT_URL`**、建网络、up 并健康检查。以下为等价手工步骤：

```bash
cd panel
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

这四项由 compose 以 `${VAR:?...}` 在解析期强制，缺项即报错（即使只起面板也会补齐，脚本自动生成随机值）。`SEARXNG_CONTACT_URL` 不在 compose 强制项内，仅选择 search 组件时由部署脚本提示/校验（留空则 wikipedia/wikidata/openstreetmap 三引擎注册失败）。常用可选变量（样例中均有注释）：`SM75_PANEL_IMAGE`（默认 `sm75-panel:v58`）、`SM75_PANEL_PORT`（默认 `1615`）、`SM75_PANEL_VERSION`（版本徽标文案，默认 `v58`）、`SM75_SINGLE_CONTAINER`（默认 0/空 = 独立面板；`1` = 旧单容器形态）、`SM75_EXTENSIONS`（首启扩展，默认 `sql,speedtest`；要用 BenchLocal 再加 `benchlocal`）、`SM75_DISABLE_BROWSER=1`（可选：不安装 ipsenav-browser 插件）、`SM75_ENGINE_ID/RUNTIME/URL/MODEL/KEY`（面板回源引擎默认接入，可留空由行 env 填）、`MINERU_URL`/`MINERU_API_KEY`、`SM75_BENCH_IMAGE`（默认 `sm75-bench:20261228-v1`）/`SM75_BENCH_VERIFIERS`、`FIRECRAWL_HOSTIP`/`FIRECRAWL_HOSTPORT`、`SM75_PANEL_DATA` 等。

## 六、起容器（组件化：panel / search / bench）

**推荐：统一部署脚本**（在仓根执行；脚本自动建网络/写 .env/等健康）：

```bash
bash panel/scripts/deploy-panel-stack-v1.sh                    # 交互：选择组件（默认推荐 panel+search）
bash panel/scripts/deploy-panel-stack-v1.sh --components panel,search --non-interactive  # 非交互：面板+搜索栈（7 容器）
bash panel/scripts/deploy-panel-stack-v1.sh --panel-only       # 只起面板（1 容器；--no-deps）
bash panel/scripts/deploy-panel-stack-v1.sh --with-bench       # 在默认基础上追加 BenchLocal 3 验证器（需 bench 镜像）
bash panel/scripts/deploy-panel-stack-v1.sh --list-components  # 查看组件/服务/镜像清单
```

镜像前置检查：脚本按所选组件逐个 `docker image inspect`；缺任一 → 列出缺件与获取方式并退出 3（不写 `.env`、不起任何容器）。`SEARXNG_CONTACT_URL` 仅在选中 `search` 时要求/提示；仅 `panel` 时跳过。未选 `search` 时（`--panel-only`、`--components panel,bench`）脚本对选中服务加 `--no-deps`，不连带拉起搜索栈；含 `search` 时按显式服务列表 up。

**手工等价**：

```bash
cd panel
# 仅面板（--no-deps：不拉起搜索栈/验证器；未载入搜索栈镜像时 Firecrawl/SearXNG 相关功能不可用）
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
# 面板+搜索栈（7 容器；需已 load 搜索栈 6 镜像）
docker compose -f docker-compose.stack.yml up -d --no-build --pull never sm75-panel searxng firecrawl-api firecrawl-playwright firecrawl-redis firecrawl-rabbitmq firecrawl-postgres
# 全部（10 容器；另需 BenchLocal 验证器镜像 sm75-bench:20261228-v1）
docker compose -f docker-compose.stack.yml up -d --no-build --pull never
docker compose -f docker-compose.stack.yml ps
```

> **必须用镜像（`--no-build --pull never`）**：部署包/本 Release 不含 `vendor/` 源码构建树（`firecrawl`、`searxng` 源树仅整仓有）；手动 `docker compose up` 请勿省略 `--no-build --pull never` 触发 build（否则可能报缺 build context）。部署脚本已内置这两个参数。

> **⚠ 非洁净机（`-p` 项目名）**：`docker-compose.stack.yml` 顶层 `name: sm75-stack` 固定。主机上若已存在同名 compose 项目、或 1615 端口 / `sm75-bench-verifiers` 网络（`172.30.4.0/24`，面板静态 IP `172.30.4.5`）被占用，请加 `-p <自定义项目名>` 或换独立主机后再起：`docker compose -p sm75-panel2 -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel`（端口冲突时同时在 `.env` 改 `SM75_PANEL_PORT`）；同机旧栈仍在跑时共享 external 网络 `sm75-bench-verifiers` 的静态 IP `${SM75_PANEL_BENCH_IP:-172.30.4.5}` 会冲突 → 改 `.env` 的 `SM75_PANEL_BENCH_IP`（如 `172.30.4.6`）或改 `SM75_BENCH_NETWORK`/停旧栈；external 网络不存在时先按 §五 创建（`--subnet 172.30.4.0/24`）。

**零副作用配置校验**（不启动任何容器）：

```bash
cd panel && cp .env.stack.example .env.test   # 填任意明显假值即可
docker compose -f docker-compose.stack.yml --env-file .env.test config --services | sort
# 期望恰 10 行：firecrawl-api / firecrawl-playwright / firecrawl-postgres /
#              firecrawl-rabbitmq / firecrawl-redis / searxng / sm75-bench-bugfind /
#              sm75-bench-cli / sm75-bench-hermes / sm75-panel
cd ..
```

面板地址：`http://<宿主机>:${SM75_PANEL_PORT:-1615}/`（默认 1615）。`sm75-panel` 以 `seccomp=unconfined` 运行（内置浏览器组件需要非默认 seccomp）；健康检查为 `curl -fsS http://127.0.0.1:1615/`。

> **容器名注记**：compose 项目名固定 `sm75-stack`，实际容器名为 `sm75-stack-sm75-panel-1` 等；脚本/文档统一用服务名操作（`docker compose ps -q sm75-panel` 取容器 ID），不要依赖容器名硬编码。
>
> **版本徽标三套号**：顶栏徽标显示面板版本（`SM75_PANEL_VERSION`，默认 `v58`）；镜像 tag `sm75-panel:v58` 是镜像版本；引擎版本由接入的引擎/探针行给出（未接引擎时显示无引擎上报）。三者独立升级、互不混用。
>
> **独立面板无引擎**：不设引擎时面板照常可用（工作台/设置/监控可用，无引擎上报文案不再宣称「本机直读」）；接引擎见 §八。

## 七、首启验证

1. **容器与健康**：`docker compose -f docker-compose.stack.yml ps` → `sm75-panel` 为 `healthy`（健康检查 `GET /`，`interval 15s`、`start_period 10s`）。
2. **HTTP 可达**：`curl -fsS http://127.0.0.1:1615/` 返回页面 HTML。
3. **浏览器登录**：打开 `http://<宿主机>:1615/`，按页面提示完成访问密钥设置并登录；刷新页面后会话保持。

3b. **无浏览器验收（HTTP 级）**（无桌面/远程机；不打印密钥值）：匿名 `GET /console-api/session` 可读形态字段（200）；`/console-api/harness/start` 需登录 cookie。用容器内访问密钥文件（默认 `/var/lib/gpustack/panel/key`，43 字符）POST `/console-api/login` 换 cookie 后验收（密钥只落临时文件、用完即删）：

```bash
C=$(docker compose -f panel/docker-compose.stack.yml ps -q sm75-panel)
PORT=${SM75_PANEL_PORT:-1615}
umask 077   # 临时文件创建即 0600（key / cookie 不外泄）
docker exec "$C" cat /var/lib/gpustack/panel/key > /tmp/.sm75_key && chmod 600 /tmp/.sm75_key
python3 -c 'import json,sys; print(json.dumps({"token": open(sys.argv[1]).read().strip()}))' /tmp/.sm75_key > /tmp/.sm75_login.json && chmod 600 /tmp/.sm75_login.json
curl -sS -c /tmp/.sm75_cookie -H 'Content-Type: application/json' --data-binary @/tmp/.sm75_login.json \
  -o /dev/null -w 'login_http=%{http_code}\n' "http://127.0.0.1:${PORT}/console-api/login"
curl -sS -b /tmp/.sm75_cookie -o /dev/null -w 'session_http=%{http_code}\n' "http://127.0.0.1:${PORT}/console-api/session"
curl -sS -b /tmp/.sm75_cookie -X POST -H 'Content-Type: application/json' --data '{}' \
  -o /dev/null -w 'harness_start_http=%{http_code}\n' "http://127.0.0.1:${PORT}/console-api/harness/start"
rm -f /tmp/.sm75_key /tmp/.sm75_login.json /tmp/.sm75_cookie
# 期望：login_http=200、session_http=200、harness_start_http=200
```
4. **探针帧（接引擎后）**：引擎行启动探针后，面板监控页顶部 KPI 条出现主机指标（CPU 型号/频率/使用率、负载、内存、swap、uptime、温度、主机名、网络速率、磁盘列表，共 17 键）与 GPU/引擎指标；GPU 实时状态按 0.5 s 轮询刷新。
5. **探针自检（可选，接入后）**：`bash deploy/deploy-probe.sh check --container <探针容器名>`、`bash deploy/deploy-probe.sh check --bundle .`（在 `panel/probe/` 下执行）。
6. **工作台**：进入面板「工作台」可见内置 DSH 运行时；搜索与文档解析分别取决于 Firecrawl 插件与 `MINERU_URL` 配置。

## 八、接入引擎（两条路径）

> 通用约定：面板按**探针上报的帧**展示；`SM75_PANEL_TOKEN`（引擎行/探针侧）必须等于面板 `.env` 的 `SM75_PROBE_TOKEN`（不同值 → 上报 401）；`SM75_ENGINE_URL` 只作探针内部抓取 `/metrics`（容器内 `127.0.0.1:<端口>`），跨机对外地址用 `SM75_ENGINE_ADVERTISE_URL`（或 `SM75_ENGINE_ADVERTISE_HOST`）写入帧 `model_access.baseUrl`（跨机必填，不能写 `127.0.0.1`；显式非法 → `model_access=null`，不回退 127）。上报间隔 `SM75_PROBE_INTERVAL_S` 默认 2 s、**钳制到 [0.5, 4] s**（越界会被钳到边界并写日志）。`SM75_PANEL_URL` 未设置 = dry-run（帧打印 stdout、不 POST）。`SM75_ENGINE_KEY` 帧内只上报 `hasKey` 布尔（不含值）。

### 路径 A · GPUStack 模型行（引擎镜像内置探针）

适用：引擎镜像已内置探针（如 Pure-RT 探针薄层镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`），或 SM75 主线镜像（可选；整仓 sm75/ 目录的 README）。只需在 GPUStack 模型行的 env 里加：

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
- 完整参数见引擎线文档（可选；整仓 sm75/ 与 rt/ 目录的 README）；后端注册字段见整仓 sm75/gpustack/backend-version-card-v1.md（可选）。
- 其他探针 env：`SM75_PROBE_DISABLE=1`（不后台拉探针）、`SM75_PROBE_P8_STUB=1`（回退旧桩）、`SM75_PROBE_MODEL_ACCESS=0`（帧 `model_access` 发 `null`）、`SM75_PROBE_P2P=0`（关 P2P 能力矩阵采集）。

### 路径 B · 通用 vLLM / OpenAI 兼容引擎（`deploy-probe.sh`）

探针包在 `panel/probe/`（不修改引擎逻辑）。先准备 token 文件（权限 600，内容＝与面板 `SM75_PROBE_TOKEN` 同值；脚本只报 `token=set(len=N)`，不打印值）：

```bash
cd panel/probe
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
- 跨机时探针侧 env 同路径 A（`SM75_PANEL_URL`/`SM75_PANEL_TOKEN`/`SM75_ENGINE_ID`/`SM75_ENGINE_URL`/`SM75_ENGINE_ADVERTISE_URL`/`SM75_ENGINE_MODEL`）；细节与全部 env 见 [panel/probe/deploy/README.md](../probe/deploy/README.md) 与 [panel/probe/README.md](../probe/README.md)。

## 九、可选增强

- **搜索栈**（Firecrawl＋SearXNG）：本 Release 自带搜索栈 6 镜像包，`bash panel/scripts/load-search-stack-v1.sh` 载入后选 `search` 组件部署（默认 `panel+search` 即含）；也可把 `FIRECRAWL_URL`/`SEARXNG_ENDPOINT` 指向外部实例。Firecrawl API 默认只发布到 `127.0.0.1:3002`（`FIRECRAWL_HOSTIP`/`FIRECRAWL_HOSTPORT` 可改）。
- **DSH 插件 / 工作台**：面板镜像内置 DSH 运行时与预置插件（`dsh-seed`、`vendor/{python,pnpm,node}` 已随仓/镜像）；「插件」页可查看与开关本地插件。可选 `SM75_DISABLE_BROWSER=1` 不安装 ipsenav-browser（其余 7 枚照旧）。
- **MinerU 文档解析**：在 `.env` 设 `MINERU_URL` / `MINERU_API_KEY`。
- **BenchLocal 3 验证器**（镜像 `sm75-bench:20261228-v1`，约 4.1 GB，可用 `SM75_BENCH_IMAGE` 覆盖）：**非公开 registry**，需向提供方获取离线 tar 后 `docker load`（或用 `SM75_BENCH_IMAGE` 指向本地等效镜像）；就绪后加 `bench` 组件启动（`--with-bench` 或 `--components panel,search,bench`），并在 `.env` 把 `SM75_EXTENSIONS` 设为 `sql,speedtest,benchlocal` 启用扩展；`/console-api/benchlocal` 对 `bugfind-15`/`cli-40`/`hermesagent-20` 返回 `ready:true`。
- **自建面板镜像（路线 B2）**：用本 Release 的 `vendor-lo26-v58.tar.zst`、`vendor-ipsenav-v58.tar.zst`、`vendor-harness-0.3.0-rc.4.tar.gz` 备件后构建（需 `zstd`；构建本身仍需外网拉基础镜像/apt/pip/npm）：

```bash
bash panel/scripts/prefetch-panel-assets-v1.sh     # 下载+校验 lo26/ipsenav/harness，解包到 panel/vendor/ 并组装 panel/.panel-build-ctx/；--dry-run 可预览
cd panel/vendor && sha256sum -c --ignore-missing SHA256SUMS && cd ../..
# 产物用本地标签 sm75-panel:v54-src（公开源树基线镜像；勿占用 sm75-panel:v58——该 tag 仅属 Release 预构建镜像）
docker build -f panel/.panel-build-ctx/panel/Dockerfile.sm75-panel -t sm75-panel:v54-src panel/.panel-build-ctx
```

  成功指纹（日志尾）：`PANEL_VERSION_OK`、`SHAS_OK`、`NODE_CHECK_OK`、`PLUGIN_VERSION_OK`、`THREE_PLUGIN_SEED_OK`、`PRESET_DRIFT_CHECK_OK`、`VENV_IMPORTS_OK`。`prefetch` 的 harness 取自 Release `panel-v58` 的 `vendor-harness-0.3.0-rc.4.tar.gz`（脚本内钉定 sha256 `0cd7fb6d…`），自动改名放置为 `panel/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` 并解包到 `panel/.panel-build-ctx/harness/`。
  > 提示：`prefetch` 默认保留下载缓存（`panel/.panel-assets/`，弱网重跑无需重下）；成功后如需清理加 `--prune-cache`。构建上下文拷贝排除 `.panel-build-ctx` 与 `.panel-assets`（默认 ctx 在 `panel/` 内也不会自嵌套）。
  > 说明：路线 B2 基于本仓 `panel/` 源树（公开基线；`Dockerfile.sm75-panel` 头注 `sm75-panel:v54`）与上列 vendor/harness 资产构建，产物使用本地标签 **`sm75-panel:v54-src`**（**勿占用 `sm75-panel:v58`**——该 tag 仅属 Release 预构建镜像）；按此源树构建的镜像与 `sm75-panel:v58` 预构建镜像不是同一镜像（Image Id 不同）。要用自建镜像部署，在 `.env` 设 `SM75_PANEL_IMAGE=sm75-panel:v54-src`；需要 `sm75-panel:v58` 请走路线 B1（载入本 Release 镜像分卷）。

## 十、升级、回退与备份

```bash
cd panel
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
| 部署脚本报缺搜索栈镜像 | 先 `bash panel/scripts/load-search-stack-v1.sh` 载入搜索栈 6 镜像包；或改 `--panel-only` 只起面板（`--no-deps` 不拉起搜索栈） |
| 宿主机 3002 端口已被占用（如已有 ai-search/firecrawl） | 部署脚本起服前会做端口占用预检并打印 `WARN_PORT_BUSY port=3002 key=FIRECRAWL_HOSTPORT`；改 `.env` 的 `FIRECRAWL_HOSTPORT=23002`（或其它空闲端口）后重跑；面板端口冲突改 `SM75_PANEL_PORT`；端口值非法（非 1–65535）时脚本打印 `WARN_PORT_INVALID key=…` 并跳过该端口预检。Firecrawl 默认仅回环发布 `127.0.0.1:3002` |
| `load-search-stack-v1.sh` 打印 `WARN_SEARCH_TAG_CONFLICT tag=redis:alpine …` | 搜索包含通用 tag `redis:alpine`/`rabbitmq:3-management`；加载后若既有 tag 被改指会打印恢复命令 `docker tag <原Id> redis:alpine`（运行中容器按 Image Id 绑定不受影响；旧镜像仍在盘上），详见 §四 |
| 非交互部署报 `SEARXNG_CONTACT_URL 为空` | 在 `.env` 设 `SEARXNG_CONTACT_URL=mailto:you@example.com`，或加 `--skip-contact-url`（wikipedia/wikidata/openstreetmap 三引擎将不可用）；仅 `--panel-only` 时不要求 |
| `sm75-bench-*` 未就绪 | 未载入 BenchLocal 验证器镜像 `sm75-bench:20261228-v1`（约 4.1 GB，非公开 registry）：获取离线 tar 后 `docker load`，或 `SM75_BENCH_IMAGE` 指向本地等效镜像；不需要则不要加 `bench` 组件 |
| BenchLocal 页面没出现 | 默认 `SM75_EXTENSIONS=sql,speedtest`；在 `.env` 改为 `sql,speedtest,benchlocal` 后重建面板，并确保 bench 3 容器已起 |
| 想看容器名/取容器 ID | compose 项目名 `sm75-stack` → 容器名 `sm75-stack-<服务>-1`（如 `sm75-stack-sm75-panel-1`）；统一用 `docker compose -f panel/docker-compose.stack.yml ps -q <服务>` |
| 顶栏版本号显示什么 | `SM75_PANEL_VERSION`（默认 `v58`）；与镜像 tag、引擎版本是独立的三套号（见 §六「版本徽标三套号」） |
| 未接引擎时面板说「无引擎上报」 | 正常：独立面板默认无引擎；工作台/设置/监控可用。接入引擎见 §八（独立面板不会伪造 `gpustack-external` 假引擎） |
| 探针上报 401 / 被拒 | 行/探针 env `SM75_PANEL_TOKEN` 与面板 `.env` 的 `SM75_PROBE_TOKEN` 不一致；改后重启对应容器 |
| `model_access` 为 `null` | 未显式设置 `SM75_ENGINE_URL` 且未设 `SM75_ENGINE_ADVERTISE_URL/HOST`，或显式 advertise 非法（非 http/https、缺 host、端口非法）；显式非法不回退 127 |
| 间隔设 0.5 s 不生效 | `SM75_PROBE_INTERVAL_S` 钳制 **[0.5, 4] s**（默认 2）；越界被钳到边界并写日志 |
| P8 不生效 / 与宿主冲突 / sidecar 无 P8 | `sidecar` 默认 `--with-p8 off`（要 P8 用 overlay）；容器内 supervisor 与宿主 `pstate-host` 二选一（停宿主 unit 或 `SM75_PSTATE_DISABLE=1`）；`libnvidia-api.so.1` 须与宿主驱动版本对齐 |
| 引擎容器无 `curl`，P8 不 ready | 探针 `v1.1.0-r6c` 起 supervisor 优先 `python3 urllib`、无 python3 才回退 curl；确认探针版本 |
| 面板/引擎端口混乱（如 40000 ↔ 40001） | `SM75_ENGINE_URL` 是探针内部抓取地址（容器内 127.0.0.1 引擎端口），对外用 `SM75_ENGINE_ADVERTISE_URL/HOST`；面板端口 `SM75_PANEL_PORT`（默认 1615） |
| 面板镜像无法构建（路线 B2） | 缺 `vendor/{lo26,ipsenav}` 或 `harness`：先跑 `panel/scripts/prefetch-panel-assets-v1.sh`（`dsh-seed` 与 `vendor/{python,pnpm,node}` 已随仓）；或改用路线 B1 `load-panel-image-v1.sh` 零构建 |
| `sha256sum -c` 失败 | 重新下载该资产（对比 §十二 的字节/sha256）；只下部分件时加 `--ignore-missing`；检查是否下载中断 |
| SearXNG 挂载目录 `Permission denied` | SearXNG entrypoint 会把 `./searxng` chown 到 `977:977`；用 `sudo chown`/`sudo rm` 或改用命名卷 |
| 分卷只有 `part-aa` 一个文件 | 本发布面板镜像 gz 后 1,462,373,920 B、搜索栈包 1,250,177,809 B，均 < 1900M，`split` 各只产出 1 卷（`part-aa`），属正常；脚本按 `part-*` 通配校验 |
| `docker compose up` 报项目名/网络/端口冲突（主机已有 `sm75-stack` 项目或 1615 被占） | 用 `-p <自定义项目名>` 另起项目，或换独立主机；端口冲突改 `.env` 的 `SM75_PANEL_PORT`；`sm75-bench-verifiers` 网络须子网 `172.30.4.0/24`（可删后按子网重建） |

## 十二、资产清单 / 校验表 / 版本与边界

**Release `panel-v58` 资产**（下载 URL 前缀 `https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58/`）：

| 资产 | 字节 | sha256 | 用途 |
|---|---:|---|---|
| `sm75-panel-v58.tar.gz.part-aa` | 1,462,373,920 | `70870c83f20ced3f79b22c018f11457c308cc7c0695092abc45857b1e959592f` | `sm75-panel:v58` 镜像分卷（`docker save \| gzip -1`，`split -b 1900M`，共 1 卷） |
| `sm75-search-stack-v58.tar.gz.part-aa` | 1,250,177,809 | `337cdee8369f83bb3a0e40522442c8ecd1e7b1ad28a81cfae5442c2a23d1e165` | 搜索栈 6 镜像包（firecrawl-api / playwright / nuq-postgres / searxng / redis:alpine / rabbitmq:3-management；共 1 卷） |
| `vendor-lo26-v58.tar.zst` | 284,553,686 | `7e1af34b86b98c47ff1e7a971e564f647bc219153e0cb4579d1814b58fee2314` | 路线 B2 构建件：`vendor/lo26/`（解包后内层 `SHA256SUMS` 自校验） |
| `vendor-ipsenav-v58.tar.zst` | 252,253,887 | `5ef3314fcddce899e62300e9b6eef1bba949c86054f329c90fc98eec914ae5ba` | 路线 B2 构建件：`vendor/ipsenav/` |
| `vendor-harness-0.3.0-rc.4.tar.gz` | 234,022,569 | `0cd7fb6dfb4bd822220b4bfba54234991dab2c08a8fda1b53a8d6583cfb552ce` | 路线 B2 构建件：harness（放置名 `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz`，字节相同） |
| `panel-v58-deploy-bundle.tar.gz` | — | — | 部署必需件包（compose/.env 样例/scripts/searxng 配置/docs/probe/README、`vendor/README.md`、`offline/README.md`；不含源码与 dsh-seed）。本教程在包内，为避免自引用，包自身字节/sha 见 `ASSETS-SHA256SUMS-v1.txt` 与 Release 说明 |
| `panel-deploy-from-zero-v58.md` | — | — | 本教程的独立 MD 副本（由仓内 `panel/docs/panel-deploy-from-zero.md` 机械生成：仅把相对链接改写为绝对 GitHub 链接，字节/哈希因此不同） |
| `agent-deploy-prompt-v58.md` | 7,410 | `621887d27074c9946a6be71bce04f77e185ed2ea11bc42b9ac4353c3b6ba5c46` | 交给 AI agent 的部署提示词（单文件可复制；由仓内 `panel/docs/agent-deploy-prompt.md` 机械生成，仅相对链接改写为绝对 GitHub 链接） |
| `ASSETS-SHA256SUMS-v1.txt` | — | （清单本身） | 上表资产的 sha256 清单（`sha256sum -c --ignore-missing`） |

- 镜像指纹：`sm75-panel:v58` Id `sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b`，参考 Size `4,992,705,471` B（14 层；Docker 29 的 containerd 镜像存储可能报压缩后的 Size，仅参考，以 Image Id 为准）；脚本只断言 Id。
- 校验：`sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing`（本清单为 sha256sum 格式，支持注释行）；`load-panel-image-v1.sh` / `load-search-stack-v1.sh` / `prefetch-panel-assets-v1.sh` 会逐件校验并在失配时 fail-closed（退出码 3）。
- **公开拉取镜像清单**（按需；默认部署 0 公开拉取）：
  - **panel 默认部署（panel+search，本 Release 自带）→ 0 公开拉取**：panel 镜像分卷＋搜索栈 6 镜像包。
  - panel 自建（路线 B2）：基础镜像 `docker.m.daocloud.io/library/node:24-bookworm-slim`（或 `node:24-bookworm-slim`）＋ apt/pip/npm 外网；lo26/ipsenav/harness 取自本 Release vendor 资产（不公开拉）。
  - panel 探针 overlay：目标引擎基础镜像（例 `vllm/vllm-openai:v0.35.0`，约 36.4 GB，公开 Docker Hub）；只做 sidecar/接已有引擎则无需拉取。
  - panel BenchLocal（可选）：`sm75-bench:20261228-v1`（约 4.1 GB，**非公开 registry**；向提供方获取离线 tar 后 `docker load`，或用 `SM75_BENCH_IMAGE` 指向本地等效镜像）。
  - 其他文件夹（sm75 / rt）的公开拉取清单见各自目录 README。
- **版本与边界（如实）**：
  - 源树基线与镜像：本 Release 预构建镜像 `sm75-panel:v58` 由项目方构建并钉定 Image Id（见上）；本仓 `panel/` 源树为公开基线（`Dockerfile.sm75-panel` 头注 `sm75-panel:v54`），路线 B2 按该源树构建的镜像（本地标签 `sm75-panel:v54-src`，勿占用 `sm75-panel:v58`）与 `sm75-panel:v58` 不等价；部署 `sm75-panel:v58` 请走路线 B1（载入本 Release 镜像分卷）。
  - 本 Release 含：`sm75-panel:v58` 镜像分卷、搜索栈 6 镜像包、路线 B2 构建大件（lo26/ipsenav/harness）、部署包、本教程 MD、agent 提示词 MD、sha256 清单。
  - 不含：BenchLocal 验证器镜像（约 4.1 GB，非公开 registry）、引擎镜像（`vllm-sm75-gpustack:*`、`vllm-sm75-rt:*`）——分别按 §九/§八 与引擎文档获取。
  - 本教程命令与仓内文件（`panel/docker-compose.stack.yml`、`panel/.env.stack.example`、`panel/scripts/*`、`panel/probe/`）逐项对齐；镜像 Id 与资产 sha256 为实测钉定值。
  - 版本绑定：`panel-v58` Release 的资产与文档按本版本钉定；`sm75-panel:v58` 镜像不与其他版本资产混用。

## 附：agent 部署提示词（可复制给 AI agent）

见 [agent-deploy-prompt.md](agent-deploy-prompt.md)（英文镜像：[agent-deploy-prompt.en.md](agent-deploy-prompt.en.md)）。可直接把该文件里的提示词整段复制给你的 agent：它会让 agent 先检查环境与已有项目，向你确认目标目录/联系邮箱/组件/端口，再下载校验 Release 资产、`load` 镜像、运行 `panel/scripts/deploy-panel-stack-v1.sh`、验证健康并回报（全程不打印任何密钥值）。Release 也附有单文件版本 `agent-deploy-prompt-v58.md`。
