# vLLM-SM75 × GPUStack 后端 `pkg-v1.25-rt-v0.2.1` — Pure-RT v0.2.1 · 探针 r6c · 面板 v49 接入

正式发布 `pkg-v1.25-rt-v0.2.1`：Pure-RT 引擎线的发布包。本版本聚焦 **探针薄层 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`**、**独立面板栈 `sm75-panel:v49` 接入** 与 **独立面板部署手册 `docs/panel-deploy.md`**，并**保留**上游引擎 v0.2.1（commit `de34a498`）与该线历史镜像回退面。

> 上游引擎：[fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1（commit `de34a498`，clean 树，Apache-2.0）。测试平台：**8×Tesla T10 16 GiB**（SM75，TP8＋EP4＋DCP4 部署形态，显存 7000 MHz）。引擎吞吐读数沿用 2026-12-25 测试记录（v0.2.0.0 链，见 [engines/rt.md](../engines/rt.md)）；面板/探针规格为本版产物实测信息。

## 一、核心特性（pkg-v1.25-rt-v0.2.1 相对 pkg-v1.24）

- **探针薄层 r6c（更新）**：镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`（`sha256:886a37e466e6…`，约 2.16 GB）：帧顶层 `host` 对象 17 键（CPU 型号/频率/使用率、load、内存、swap、uptime、温度；hostname/net/disk），`engine.startup` 启动参数白名单，GPU/引擎/前缀缓存指标；**上报间隔钳制 [0.5,4] s**（默认 2，r6c 起下限 0.5）；**P8 监督器兼容无 curl 容器**（`metrics_total()` 优先 `python3 urllib`，无 python3 才回退 curl；手动 P8 与自动 idle 在无 curl 镜像内可用）；测试 467 项（224 Python＋243 shell，全过）。
- **独立面板接入 `sm75-panel:v49`（更新）**：面板为独立容器 `sm75-panel:v49`（`sha256:56c834d2…`，4,925,394,359 B，14 层），经探针帧接入 RT 引擎；P8 降档件随探针薄层提供（`docker/gpustack/panel/probe/p8/`，`SM75_PSTATE_DISABLE=1` 可回退）。相对 v43 更新：顶栏布局重排与溢出层叠修复、主机指标上顶部 KPI 条、SQL 评测页视觉重绘、快速会话思考强度 7 档、回复气泡卡片、GPU 0.5 s 刷新、输入框仿 DSH 重排＋自定拖高把手（置顶、向上拖增高、最高上限 min(40vh, 360px×界面缩放)）、发送按钮三态（空输入/无附件禁用灰态）、监控时序按引擎持久化（默认 24 h 可配、48 MB 上限、重启恢复）。
- **部署手册与文档**：新增独立面板部署手册 [docs/panel-deploy.md](../panel-deploy.md)（含探针薄层部署、`deploy-probe.sh` 模式与参数、引擎行 env、首启验证、常见问题、升级回退、参数对拍表）；`NOTICE` 整理为 Markdown 表格 [NOTICE.md](../../NOTICE.md)；探针字段与部署见 `docker/gpustack/panel/probe/README.md`。
- **部署配方同步**：`docker/gpustack/panel/docker-compose.stack.yml`＋`README-stack.md`＋`.env.stack.example` 默认面板镜像统一为 `sm75-panel:v49`，离线等价 `v49-offline` 尚未构建（历史 `v20-offline` 保留）。

## 二、8×T10 对比实测（上一版 vs pkg-v1.25-rt-v0.2.1）

测试平台：**8×Tesla T10 16 GiB**（SM75）；引擎吞吐口径为面板九档（llm_speedtest v3.5，1d_sweep 512→131072，output 1024）。

| 实测指标 | `pkg-v1.24`（v0.2.1＋r6b） | `pkg-v1.25-rt-v0.2.1`（v0.2.1＋r6c＋面板 v49） | 相对变化 |
|---|---:|---:|---:|
| 上游引擎版本 | v0.2.1（`de34a498`） | v0.2.1（`de34a498`，clean 树） | 沿用 |
| 探针 | 统一探针 r6b（间隔 [1,4] s） | **统一探针 r6c（间隔 [0.5,4] s；P8 无 curl 修复；467 项测试）** | 小版本更新 |
| 面板 | 独立 `sm75-panel:v43`（14 层） | **独立 `sm75-panel:v49`（14 层，4,925,394,359 B）** | 6 批界面/交互更新 |
| 面板九档 1c 均预填 / 输出 tok/s | 本版未测（历史 2026-12-25 记录见 rt.md） | 本版未测 | — |
| 面板九档 4c 均预填 / 输出 tok/s | 历史 Release，未在本仓留档（2026-12-25 记录） | 本版未测 | — |

<sub>本版未做同协议引擎对比实测；上表面板/探针规格为本版产物实测信息；历史读数绑定 2026-12-25 测试日期与 v0.2.0.0 链配置，换硬件或参数不可直接套用。</sub>

## 三、快速构建与升级说明

```bash
# 独立面板栈（需先备齐离线大件，见 README「前置（如实）」）
cd docker/gpustack/panel
cp .env.stack.example .env
docker compose -f docker-compose.stack.yml up -d --no-build --pull never
```

```bash
# 探针部署脚本与说明
ls docker/gpustack/panel/probe/deploy/   # deploy-probe.sh / probe-entrypoint.sh / build-manifest.sh
```

- **默认配置**：`SM75_PANEL_IMAGE` 默认 `sm75-panel:v49`；面板端口 1615（`SM75_PANEL_PORT`）；探针间隔默认 2 s（`SM75_PROBE_INTERVAL_S`，[0.5,4]）；模型行镜像用 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`，后端注册字段见 [backend-version-card-v1.md](../../gpustack/backend-version-card-v1.md)；完整步骤见 [docs/panel-deploy.md](../panel-deploy.md)。
- **升级注意**：从 r6b 升到 r6c 时改模型行镜像 tag 并重绑端口/别名；面板改 `.env` 的 `SM75_PANEL_IMAGE=sm75-panel:v49` 后重建 `sm75-panel` 容器；旧 tag 保留可回退；不同测试日期/配置的读数不可直接比较。
- **前置件**：`dsh-seed` 与 `vendor/{python,pnpm,node}` 已随仓；`vendor/{lo26,ipsenav}` 与 `harness`（Release `panel-v49` 的 `vendor-harness-0.3.0-rc.4.tar.gz`，改名放置）不随仓，路线 B2 由 `docker/gpustack/scripts/prefetch-panel-assets-v1.sh` 备齐（放置与校验见 [vendor/README.md](../../docker/gpustack/vendor/README.md) 与 [panel/README-stack.md](../../docker/gpustack/panel/README-stack.md)）。

[快速开始](../../README.md) · [引擎文档](../engines/rt.md) · [性能全表](../perf-sm75.md) · [面板部署手册](../panel-deploy.md) · [面板栈部署](../../docker/gpustack/panel/README-stack.md) · [探针字段](../../docker/gpustack/panel/probe/README.md) · [上游发布页](https://github.com/fishensw/VLLM-SM75/releases) · [English](pkg-v1.25-rt-v0.2.1.en.md)
