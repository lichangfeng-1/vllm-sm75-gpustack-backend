# vLLM-SM75 × GPUStack 自定义后端 · 两线引擎总览（SM75 vLLM 主线 · Pure-RT）

[English](README.en.md) · [摘要](#摘要) · [选哪个版本](#选哪个版本) · [面板与探针](#面板与探针独立栈) · [实测](#实测) · [快速开始](#快速开始) · [核心特性](#核心特性) · [文档](#文档) · [致谢](#致谢) · [许可](#许可)

## 摘要

把 SM75（NVIDIA Turing：Tesla T4 / T10）上的两条推理引擎线接入 GPUStack 自定义后端，并提供统一的独立面板栈与探针薄层。纯源码交付：推理能力来自上游，本仓提供适配、构建配方与面板/探针件。

- **两线在役**：**SM75 vLLM 主线**（vLLM 0.35＋SM75 定制链，8×T10 TP8）与 **Pure-RT**（[fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1 clean 树，8×T10）。
- **独立面板**：`sm75-panel:v49`（`sha256:56c834d28f21f4269923cec9b0c17a549824f493d3abe784b8489d6decf72f05`，4,925,394,359 B，14 层）：顶栏布局重排、主机指标上顶部 KPI 条、SQL 评测页视觉重绘、监控时序持久化（24 h 可配）、输入框仿 DSH 布局＋自定拖高把手（置顶、向上拖增高、最高高度上限 min(40vh, 360px×界面缩放)）、发送按钮三态（空输入/无附件禁用灰态）；定义在 `docker/gpustack/panel/`（Dockerfile＋compose＋[部署手册](docs/panel-deploy.md)）。
- **统一探针**：`vllm-sm75-rt:v0.2.1-clean-probe-r6c`（`sha256:886a37e466e6…`，约 2.16 GB）：帧顶层 `host` 17 键、启动参数白名单、GPU/引擎/前缀缓存指标；上报间隔钳制 [0.5,4] s（r6c 起下限 0.5）；P8 监督器 metrics 读取兼容无 curl 容器；测试 467 项（224 Python＋243 shell，全过）。
- **fastllm（FL）线已归档**：不再更新、不再发布（历史记录见 [docs/engines/fl.md](docs/engines/fl.md)）。
- **构建前置如实**：本仓不随附离线构建大件（见「快速开始」前置说明），面板镜像由本仓构建配方产出，克隆后不能直接构建。

## 选哪个版本

| 引擎 | 状态 | 适用卡数 | 引擎版本 | 文档 |
|---|---|---|---|---|
| **SM75 vLLM 主线** | 在役 | 8×T10（TP8＋EP8＋DCP4）；4×T10 兼容路径 | vLLM 0.35＋SM75 定制链（门控优化包、NVFP4 KV、DFlash2 投机） | [docs/engines/sm75.md](docs/engines/sm75.md) |
| **Pure-RT** | 在役 | 8×T10（TP8＋EP4＋DCP4） | 上游 v0.2.1（commit `de34a498`）＋探针薄层 r6c | [docs/engines/rt.md](docs/engines/rt.md) |
| fastllm（FL） | 归档 | — | — | [docs/engines/fl.md](docs/engines/fl.md) |

## 面板与探针（独立栈）

- **面板镜像** `sm75-panel:v49`：独立容器，不随引擎镜像合并；编排见 [docker/gpustack/panel/docker-compose.stack.yml](docker/gpustack/panel/docker-compose.stack.yml)，完整部署步骤见 [docs/panel-deploy.md](docs/panel-deploy.md)，栈细节与生产差异见 [docker/gpustack/panel/README-stack.md](docker/gpustack/panel/README-stack.md)，环境变量样例见 `.env.stack.example`。
- **探针薄层**：`docker/gpustack/panel/probe/`（`probe_core.py`、`sm75_engine_probe.py`、`deploy/deploy-probe.sh`；P8 降档件在 `probe/p8/`），帧协议与字段见 [docker/gpustack/panel/probe/README.md](docker/gpustack/panel/probe/README.md)。
- **RT 上游**：`fishensw/VLLM-SM75` v0.2.1（commit `de34a498`）clean 树＋探针 r6c 镜像。
- **接入方式**：引擎经 GPUStack 自定义后端注册（字段见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)），探针向面板上报帧；面板按引擎与探针帧展示状态与指标。

## 实测

- 全表见 [docs/perf-sm75.md](docs/perf-sm75.md)：8×Tesla T10 16 GiB（SM75，显存 7000 MHz）；各表绑定所列测试日期与配置，换硬件或参数不可直接套用。
- **SM75 主线**（2026-12-22～12-24 测试记录，DF2 投机档）：131072 档面板预填 **1c 6,499.65 / 4c 6,564.16 tok/s**；预填均值 1c 6,322.55 / 4c 6,935.18 tok/s。
- **Pure-RT v0.2.1＋探针 r6c**：本版未新测；历史 2026-12-25 记录（v0.2.0.0 链）见 [docs/engines/rt.md](docs/engines/rt.md)。
- 本版对比与升级说明见 [docs/releases/pkg-v1.25-sm75.md](docs/releases/pkg-v1.25-sm75.md)、[docs/releases/pkg-v1.25-rt.md](docs/releases/pkg-v1.25-rt.md)（未同测项标「本版未测」；上一版 [v1.24 SM75](docs/releases/pkg-v1.24-sm75.md) / [v1.24 RT](docs/releases/pkg-v1.24-rt.md) 保留）。

## 快速开始

> 环境：8×Tesla T10 16 GiB；主机内存 ≥ 251 GiB（SM75 主线 engram `cpu_offload` 硬门）；Ubuntu 24.04、NVIDIA 驱动 580.178.04、Docker 29.x、GPUStack v2.3.1。

**路线 A · SM75 vLLM 主线**（构建配方见 `docker/gpustack/`）：

先按 [docker/gpustack/vendor/README.md](docker/gpustack/vendor/README.md) 备齐 2 件离线件（不随仓）：`harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz`（`pkg-v1.20` Release 资产 `vendor-harness-0.3.0-rc.4.tar.gz`）与 `python/duckdb-1.5.6-cp314-…whl`（PyPI `duckdb==1.5.6`）。

```bash
git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
# 备件：将上述 2 件放到 docker/gpustack/vendor/ 对应路径并校验 sha256
cd docker/gpustack/vendor && sha256sum -c --ignore-missing SHA256SUMS && cd ../../..
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx   # 仅组装白名单上下文（含 COPY 源解析断言）
python3 docker/gpustack/build-gpustack.py --tag vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5
docker tag <iid> vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5   # 按日志尾 BUILT sha256:<iid> 手动打 tag
```

成功标志：日志尾 `GATE_SUMMARY fails=0` 与 `BUILT sha256:…`；构建后门自动校验上游链、层数、体积与父镜像 Id。随后按 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md) 注册后端，整块粘贴 [gpustack/args-paste-v1.txt](gpustack/args-paste-v1.txt) 与 [gpustack/env-paste-v1.txt](gpustack/env-paste-v1.txt) 并跑 `bash gpustack/lint-paste-v1.sh`；4×T10 路径见 [docs/tp4-4card.md](docs/tp4-4card.md)。

**路线 B · 独立面板栈**（`docker/gpustack/panel/`）：

```bash
cd docker/gpustack/panel
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
cp .env.stack.example .env   # 按样例填写注明的必填占位
# 搜索栈 4 镜像不在仓：先 docker load 对应镜像（或备齐 ./vendor/{firecrawl,searxng} 源树后去掉 --no-build）
docker compose -f docker-compose.stack.yml up -d --no-build --pull never
# 或仅起面板：docker compose -f docker-compose.stack.yml up -d sm75-panel
```

面板地址 `http://<宿主机>:${SM75_PANEL_PORT:-1615}/`。完整部署步骤（镜像/`.env`/探针薄层/首启验证/常见问题/升级回退/参数对拍表）见 [docs/panel-deploy.md](docs/panel-deploy.md)。

> **构建前置（如实）**：路线 A 先备 `docker/gpustack/vendor/README.md` 所列 2 件（0.3.0-rc.4 harness 包在 `pkg-v1.20` Release 资产、duckdb 轮子走 PyPI）并 `sha256sum -c --ignore-missing SHA256SUMS`；面板 `sm75-panel:v49` 构建另需自备 `vendor/{lo26,ipsenav,node,python,pnpm,harness}` 备用件与 `dsh-seed` 预置插件包（约 126 MB），均不随仓（见 `vendor/README.md` 与 `README-stack.md`）。路线 B 的 compose 4 个 `build:` context（`./vendor/firecrawl`、`./vendor/firecrawl/apps/playwright-service-ts`、`./vendor/firecrawl/apps/nuq-postgres`、`./vendor/searxng`）不在仓：需先 `docker load` 对应 4 个搜索栈镜像（或提供源树）再 `docker compose up -d --no-build --pull never`（或仅起面板 `docker compose up -d sm75-panel`）。因此**不能仅 clone 即完成构建/起栈**。RT 线按上游说明起服，模型接入与环境变量见 [docs/engines/rt.md](docs/engines/rt.md)。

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
| [docs/engines/sm75.md](docs/engines/sm75.md) | SM75 主线：镜像、args/env 逐项、注意事项、三档终态 |
| [docs/engines/rt.md](docs/engines/rt.md) | Pure-RT：v0.2.1、探针 r6c、面板接入 |
| [docs/engines/fl.md](docs/engines/fl.md) | fastllm 线（归档说明） |
| [docs/perf-sm75.md](docs/perf-sm75.md) | SM75 线实测全表（九档/三档） |
| [docs/platform.md](docs/platform.md) | 平台界面实拍 |
| [docs/tp4-4card.md](docs/tp4-4card.md) | 4×T10 TP4 兼容路径 |
| [docs/releases/pkg-v1.25-sm75.md](docs/releases/pkg-v1.25-sm75.md) | v1.25 SM75 发布说明（[English](docs/releases/pkg-v1.25-sm75.en.md)） |
| [docs/releases/pkg-v1.25-rt.md](docs/releases/pkg-v1.25-rt.md) | v1.25 RT 发布说明（[English](docs/releases/pkg-v1.25-rt.en.md)） |
| [docs/releases/pkg-v1.24-sm75.md](docs/releases/pkg-v1.24-sm75.md) | v1.24 SM75 发布说明（[English](docs/releases/pkg-v1.24-sm75.en.md)） |
| [docs/releases/pkg-v1.24-rt.md](docs/releases/pkg-v1.24-rt.md) | v1.24 RT 发布说明（[English](docs/releases/pkg-v1.24-rt.en.md)） |
| [docker/gpustack/panel/README-stack.md](docker/gpustack/panel/README-stack.md) | 独立面板栈部署与差异 |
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
