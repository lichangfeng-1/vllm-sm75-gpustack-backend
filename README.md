# vLLM-SM75 × GPUStack 自定义后端 · 两线引擎总览（SM75 vLLM 主线 · Pure-RT）

[English](README.en.md) · [摘要](#摘要) · [选哪个版本](#选哪个版本) · [面板与探针](#面板与探针独立栈) · [实测](#实测) · [快速开始](#快速开始) · [核心特性](#核心特性) · [文档](#文档) · [致谢](#致谢) · [许可](#许可)

## 摘要

把 SM75（NVIDIA Turing：Tesla T4 / T10）上的两条推理引擎线接入 GPUStack 自定义后端，并提供统一的独立面板栈与探针薄层。纯源码交付：推理能力来自上游，本仓提供适配、构建配方与面板/探针件。

- **两线在役**：**SM75 vLLM 主线**（vLLM 0.35＋SM75 定制链，8×T10 TP8）与 **Pure-RT**（[fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1 clean 树，8×T10）。
- **独立面板**：`sm75-panel:v49`（`sha256:56c834d28f21f4269923cec9b0c17a549824f493d3abe784b8489d6decf72f05`，4,925,394,359 B，14 层）：顶栏布局重排、主机指标上顶部 KPI 条、SQL 评测页视觉重绘、监控时序持久化（24 h 可配）、输入框仿 DSH 布局＋自定拖高把手（置顶、向上拖增高、最高高度上限 min(40vh, 360px×界面缩放)）、发送按钮三态（空输入/无附件禁用灰态）；定义在 `docker/gpustack/panel/`（Dockerfile＋compose＋[部署手册](docs/panel-deploy.md)）。
- **统一探针**：`vllm-sm75-rt:v0.2.1-clean-probe-r6c`（`sha256:886a37e466e6…`，约 2.16 GB）：帧顶层 `host` 17 键、启动参数白名单、GPU/引擎/前缀缓存指标；上报间隔钳制 [0.5,4] s（r6c 起下限 0.5）；P8 监督器 metrics 读取兼容无 curl 容器；测试 467 项（224 Python＋243 shell，全过）。
- **fastllm（FL）线已归档**：不再更新、不再发布（历史记录见 [docs/engines/fl.md](docs/engines/fl.md)）。
- **构建与部署两路**：面板 `sm75-panel:v49` 可从 Release 资产 `docker load` 零构建起栈（路线 B1），或用本仓配方自建（路线 B2，需联网拉基座/apt/pip）；`dsh-seed` 与 `vendor/{python,pnpm,node}` 已随仓，`vendor/{lo26,ipsenav}` 与 `harness` 经 Release 资产＋`docker/gpustack/scripts/prefetch-panel-assets-v1.sh` 备齐（见「快速开始」）。

## 选哪个版本

| 引擎 | 状态 | 适用卡数 | 引擎版本 | 文档 |
|---|---|---|---|---|
| **SM75 vLLM 主线** | 在役 | 8×T10（TP8＋EP8＋DCP4）；4×T10 兼容路径 | vLLM 0.35＋SM75 定制链（门控优化包、NVFP4 KV、DFlash2 投机） | [docs/engines/sm75.md](docs/engines/sm75.md) |
| **Pure-RT** | 在役 | 8×T10（TP8＋EP4＋DCP4） | 上游 v0.2.1（commit `de34a498`）＋探针薄层 r6c | [docs/engines/rt.md](docs/engines/rt.md) |
| fastllm（FL） | 归档 | — | — | [docs/engines/fl.md](docs/engines/fl.md) |

## 面板与探针（独立栈）

- **面板镜像** `sm75-panel:v49`：独立容器，不随引擎镜像合并；编排见 [docker/gpustack/panel/docker-compose.stack.yml](docker/gpustack/panel/docker-compose.stack.yml)，完整部署步骤见 [docs/panel-deploy.md](docs/panel-deploy.md)，栈细节与生产差异见 [docker/gpustack/panel/README-stack.md](docker/gpustack/panel/README-stack.md)，环境变量样例见 `.env.stack.example`。镜像获取三法：Release `panel-v49` 分卷 `docker load`（`docker/gpustack/scripts/load-panel-image-v1.sh`，B1）／自建（B2）／本地已有；从零部署见 [docs/panel-deploy-from-zero.md](docs/panel-deploy-from-zero.md)。
- **探针薄层**：`docker/gpustack/panel/probe/`（`probe_core.py`、`sm75_engine_probe.py`、`deploy/deploy-probe.sh`；P8 降档件在 `probe/p8/`），帧协议与字段见 [docker/gpustack/panel/probe/README.md](docker/gpustack/panel/probe/README.md)。
- **RT 上游**：`fishensw/VLLM-SM75` v0.2.1（commit `de34a498`）clean 树＋探针 r6c 镜像。
- **接入方式**：引擎经 GPUStack 自定义后端注册（字段见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)），探针向面板上报帧；面板按引擎与探针帧展示状态与指标。

## 实测

- 全表见 [docs/perf-sm75.md](docs/perf-sm75.md)：8×Tesla T10 16 GiB（SM75，显存 7000 MHz）；各表绑定所列测试日期与配置，换硬件或参数不可直接套用。
- **SM75 主线**（2026-12-22～12-24 测试记录，DF2 投机档）：131072 档面板预填 **1c 6,499.65 / 4c 6,564.16 tok/s**；预填均值 1c 6,322.55 / 4c 6,935.18 tok/s。
- **Pure-RT v0.2.1＋探针 r6c**：本版未新测；历史 2026-12-25 记录（v0.2.0.0 链）见 [docs/engines/rt.md](docs/engines/rt.md)。
- 本版对比与升级说明见 [docs/releases/pkg-v1.25-sm75-v0.1.7.md](docs/releases/pkg-v1.25-sm75-v0.1.7.md)、[docs/releases/pkg-v1.25-rt-v0.2.1.md](docs/releases/pkg-v1.25-rt-v0.2.1.md)（未同测项标「本版未测」；上一版 [v1.24 SM75](docs/releases/pkg-v1.24-sm75.md) / [v1.24 RT](docs/releases/pkg-v1.24-rt.md) 保留）。

## 快速开始

> 环境：8×Tesla T10 16 GiB；主机内存 ≥ 251 GiB（SM75 主线 engram `cpu_offload` 硬门）；Ubuntu 24.04、NVIDIA 驱动 580.178.04、Docker 29.x、GPUStack v2.3.1。

**路线 A · SM75 vLLM 主线**（构建配方见 `docker/gpustack/`）：

`python/duckdb-…whl`、`pnpm`、`node` 已随仓；仅 `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` 需从 Release 下载并改名（见 [docker/gpustack/vendor/README.md](docker/gpustack/vendor/README.md)）：

```bash
git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
curl -fL -o docker/gpustack/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz \
  https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v49/vendor-harness-0.3.0-rc.4.tar.gz
cd docker/gpustack/vendor && sha256sum -c --ignore-missing SHA256SUMS && cd ../../..
python3 docker/gpustack/build-gpustack.py --iidfile /tmp/sm75-build.iid   # 内部组装白名单上下文并构建（打印 COPY_SOURCES_OK）
# 仅组装上下文不构建（与 --iidfile/--tag 互斥，不可同用）：python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx
docker tag "$(cat /tmp/sm75-build.iid)" vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5   # 候选构建用 --iidfile 后手动打 tag
```

> 基座钉定：`build-gpustack.py` 默认 `--base-id sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56`（基座镜像 `vllm/vllm-openai:v0.35.0` 的 image Id／config digest，非 registry manifest 摘要）；若本地 tag digest 漂移导致校验失败，先 `docker pull vllm/vllm-openai:v0.35.0` 再 `docker image inspect vllm/vllm-openai:v0.35.0 --format '{{.Id}}'` 取实际 Id，用 `--base-id sha256:<实际Id>` 显式钉（默认期望 `626d4b15…`；`--base <img>` 可换基座）。duckdb 重下命令见 `vendor/README.md`。

成功标志：日志尾 `GATE_SUMMARY fails=0` 与 `BUILT sha256:…`；构建后门自动校验上游链、层数、体积与父镜像 Id。随后按 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md) 注册后端，整块粘贴 [gpustack/args-paste-v1.txt](gpustack/args-paste-v1.txt) 与 [gpustack/env-paste-v1.txt](gpustack/env-paste-v1.txt) 并跑 `bash gpustack/lint-paste-v1.sh`；4×T10 路径见 [docs/tp4-4card.md](docs/tp4-4card.md)。

**路线 B · 独立面板栈**（`docker/gpustack/panel/`）：

**B1 · load 一条龙（零构建起面板，推荐）**

1. 从 Release `panel-v49` 下载 `ASSETS-SHA256SUMS-v1.txt` 与 `sm75-panel-v49.tar.gz.part-*`（单卷 ≤1.9 GiB），放到仓根 `.panel-assets/`（也可跳过本步，由第 2 步脚本自动下载）。
2. `bash docker/gpustack/scripts/load-panel-image-v1.sh`（等价手工：`cat sm75-panel-v49.tar.gz.part-* | gzip -dc | docker load`）。
3. 指纹断言：`docker image inspect sm75-panel:v49 --format '{{.Id}} {{.Size}}'` → `sha256:56c834d2… 4925394359`。
4. 起面板：
```bash
cd docker/gpustack/panel
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
cp .env.stack.example .env   # 按样例填写注明的必填占位；填法见 docs/panel-deploy-from-zero.md §五（4 项必填）
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
# --no-deps：只起面板，不拉起 firecrawl-api 等搜索栈依赖；未载入搜索栈镜像时 Firecrawl/SearXNG 相关功能不可用
```
5. 验收：`docker compose ps` healthy；`curl -fsS http://127.0.0.1:1615/` 返回页面；全栈与探针见 [docs/panel-deploy.md](docs/panel-deploy.md)。面板地址 `http://<宿主机>:${SM75_PANEL_PORT:-1615}/`。

**B2 · 自建（备件→build，需联网拉基座/apt/pip/npm）**

```bash
bash docker/gpustack/scripts/prefetch-panel-assets-v1.sh          # 下载并校验 lo26/ipsenav/harness，组装 .panel-build-ctx/；--dry-run 可预览
cd docker/gpustack/vendor && sha256sum -c --ignore-missing SHA256SUMS && cd ../../..
docker build -f .panel-build-ctx/panel/Dockerfile.sm75-panel -t sm75-panel:v49 .panel-build-ctx
```
成功指纹（日志尾）：`PANEL_VERSION_OK`、`SHAS_OK`、`NODE_CHECK_OK`、`PLUGIN_VERSION_OK`、`THREE_PLUGIN_SEED_OK`、`PRESET_DRIFT_CHECK_OK`、`VENV_IMPORTS_OK`。脚本用法见 [docker/gpustack/scripts/README.md](docker/gpustack/scripts/README.md)。

> **前置（如实）**：`dsh-seed` 与 `vendor/{python,pnpm,node}` 已随仓；`vendor/{lo26,ipsenav}` 与 `harness` 由 Release `panel-v49` 资产经 B2 脚本备齐（改名放置见 `vendor/README.md`）。B2 构建仍需外网（基础镜像 `docker.m.daocloud.io/library/node:24-bookworm-slim`、apt `python3`/`pip`、两处 pip 与 `npm install`）。路线 B 搜索栈 4 镜像的 `build:` context（`./vendor/firecrawl`、`./vendor/firecrawl/apps/playwright-service-ts`、`./vendor/firecrawl/apps/nuq-postgres`、`./vendor/searxng`）不在仓：需先 `docker load` 对应 4 个镜像或提供源树，再 `docker compose up -d --no-build --pull never` 起全栈；只起面板用 B1 第 4 步（含 `--no-deps`，未载入搜索栈镜像时 Firecrawl/SearXNG 相关功能不可用）。RT 线按上游说明起服，模型接入与环境变量见 [docs/engines/rt.md](docs/engines/rt.md)。

## 核心特性

| 模块 | 说明 |
|---|---|
| SM75 vLLM 主线 | vLLM 0.35＋SM75 定制链：TP8＋EP8＋DCP4、NVFP4 KV、DFlash2 投机、逐项可关优化门控；参数/环境变量逐项表见 [docs/engines/sm75.md](docs/engines/sm75.md) |
| Pure-RT | 上游 VLLM-SM75 v0.2.1（`de34a498`）clean 树；探针薄层 r6c |
| 独立面板栈 | `sm75-panel:v49`（14 层）：性能监控（主机 3 卡＋GPU）、快速会话（思考强度完整档位、逐消息 Token）、工作台、测速/SQL/BenchLocal、插件；顶栏布局重排、主机指标上顶部 KPI 条、SQL 评测页视觉重绘、GPU 实时状态 0.5 s 轮询、助手回复气泡卡片、监控时序持久化（24 h 可配）、输入框仿 DSH 布局＋自定拖高把手（置顶、向上拖增高、最高高度上限 min(40vh, 360px×界面缩放)）、发送按钮三态（空输入/无附件禁用灰态） |
| 统一探针 | r6c：`host` 17 键、启动参数白名单（`engine.startup.args`）、GPU/引擎/缓存指标；间隔钳制 [0.5,4] s；P8 监督器兼容无 curl 容器 |
| 注册与护栏 | 后端注册卡、args/env 粘贴块与 lint 护栏（`gpustack/`） |
| 四卡兼容 | SM75 4×T10 TP4 路径（[docs/tp4-4card.md](docs/tp4-4card.md)） |

## 文档

| 文档 | 内容 |
|---|---|
| [docs/README.md](docs/README.md) | 文档总索引 |
| [docs/panel-deploy.md](docs/panel-deploy.md) | 独立面板栈与探针部署手册 |
| [docs/panel-deploy-from-zero.md](docs/panel-deploy-from-zero.md) | 从零部署教程：TL;DR＋资产下载/校验/load/.env/起面板/接入引擎/FAQ（[English](docs/panel-deploy-from-zero.en.md)） |
| [docs/engines/sm75.md](docs/engines/sm75.md) | SM75 主线：镜像、args/env 逐项、注意事项、三档终态 |
| [docs/engines/rt.md](docs/engines/rt.md) | Pure-RT：v0.2.1、探针 r6c、面板接入 |
| [docs/engines/fl.md](docs/engines/fl.md) | fastllm 线（归档说明） |
| [docs/perf-sm75.md](docs/perf-sm75.md) | SM75 线实测全表（九档/三档） |
| [docs/platform.md](docs/platform.md) | 平台界面实拍 |
| [docs/tp4-4card.md](docs/tp4-4card.md) | 4×T10 TP4 兼容路径 |
| [docs/releases/pkg-v1.25-sm75-v0.1.7.md](docs/releases/pkg-v1.25-sm75-v0.1.7.md) | v1.25 SM75 发布说明（v0.1.7；[English](docs/releases/pkg-v1.25-sm75-v0.1.7.en.md)） |
| [docs/releases/pkg-v1.25-rt-v0.2.1.md](docs/releases/pkg-v1.25-rt-v0.2.1.md) | v1.25 RT 发布说明（v0.2.1；[English](docs/releases/pkg-v1.25-rt-v0.2.1.en.md)） |
| [docs/releases/pkg-v1.24-sm75.md](docs/releases/pkg-v1.24-sm75.md) | v1.24 SM75 发布说明（[English](docs/releases/pkg-v1.24-sm75.en.md)） |
| [docs/releases/pkg-v1.24-rt.md](docs/releases/pkg-v1.24-rt.md) | v1.24 RT 发布说明（[English](docs/releases/pkg-v1.24-rt.en.md)） |
| [docker/gpustack/panel/README-stack.md](docker/gpustack/panel/README-stack.md) | 独立面板栈部署与差异 |
| [docker/gpustack/scripts/README.md](docker/gpustack/scripts/README.md) | 面板镜像 load / 构建备件 prefetch 脚本用法 |
| [docker/gpustack/panel/probe/README.md](docker/gpustack/panel/probe/README.md) | 探针帧字段与部署 |
| [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md) | 后端注册卡 |
| [docker/gpustack/vendor/README.md](docker/gpustack/vendor/README.md) | 离线构建件放置与校验 |
| [NOTICE.md](NOTICE.md) · [LICENSE](LICENSE) | 上游归属与许可 |

## 致谢

- **fishensw / VLLM-SM75**（SM75 适配链与 Pure-RT 上游）、**vLLM**（0.35 基座）、**FlashInfer**（PCIe-IPC allreduce）、**FlashQLA-SM75（1CatAI）** 与 **vllm-turing（cookjohn）**（GDN/张量核内核）、**LMCache**。
- **gengchaogit/llm_speedtest**、**wangxian001/SQL_LLM_benchmark**、**DeepSeek DSH**、**DuckDB**、**ztxz16/fastllm**（FL 历史线）。
- 完整清单与原始许可声明见 [NOTICE.md](NOTICE.md)。

## 许可

Apache License 2.0（见 [LICENSE](LICENSE)）；上游文件保留原头部与随包许可声明。问题与建议请走 GitHub Issues 与 Releases。
