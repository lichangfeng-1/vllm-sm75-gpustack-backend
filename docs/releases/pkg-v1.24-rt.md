# vLLM-SM75 × GPUStack 后端 `pkg-v1.24-rt` — Pure-RT v0.2.1 · 探针薄层 r6b · 独立面板接入

正式发布 `pkg-v1.24-rt`：Pure-RT 引擎线的发布包。本版本聚焦 **上游引擎升级到 v0.2.1（commit `de34a498`）**、**探针薄层 `vllm-sm75-rt:v0.2.1-clean-probe-r6b`**、**独立面板栈 `sm75-panel:v43` 接入**，并**保留**该线历史镜像与回退面。

> 上游引擎：[fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1（commit `de34a498`，clean 树，Apache-2.0）。测试平台：**8×Tesla T10 16 GiB**（SM75，TP8＋EP4＋DCP4 部署形态，显存 7000 MHz）。引擎吞吐读数沿用 2026-12-25 测试记录（v0.2.0.0 链，见 [engines/rt.md](../engines/rt.md)）；面板/探针规格为本版产物实测信息。

## 一、核心特性（pkg-v1.24-rt 相对上一版）

- **上游升级至 Pure-RT v0.2.1（新增）**：上游 `fishensw/VLLM-SM75` 从 v0.2.0.0（`a46fdb7`）升级到 **v0.2.1（`de34a498`）**，按上游 clean 树构建；v0.2.1 的上游变更见其发布页与 Release notes。
- **探针薄层 r6b（新增）**：镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6b`（`sha256:fdbcd13d…`，2,157,080,251 B）：帧顶层 `host` 对象 17 键（CPU 型号/频率/使用率、load、内存、swap、uptime、温度；hostname/net/disk），`engine.startup` 启动参数白名单，GPU/引擎/前缀缓存指标；上报间隔钳制 [1,4] s；测试 466 项（224 Python＋242 shell，全过）。
- **独立面板接入（新增）**：面板为独立容器 `sm75-panel:v43`（`sha256:4b0cd625f15e…`，4,925,221,603 B，14 层），经探针帧接入 RT 引擎；P8 降档件随探针薄层提供（`docker/gpustack/panel/probe/p8/`，`SM75_PSTATE_DISABLE=1` 可回退）。
- **部署配方同步**：`docker/gpustack/panel/docker-compose.stack.yml`＋`README-stack.md`＋`.env.stack.example` 覆盖面板栈与生产差异；探针字段与部署见 `docker/gpustack/panel/probe/README.md`。

## 二、8×T10 对比实测（上一版 vs pkg-v1.24-rt）

测试平台：**8×Tesla T10 16 GiB**（SM75）；引擎吞吐口径为面板九档（llm_speedtest v3.5，1d_sweep 512→131072，output 1024）。

| 实测指标 | 上一版（v0.2.0.0 链） | `pkg-v1.24-rt`（v0.2.1＋r6b） | 相对变化 |
|---|---:|---:|---:|
| 上游引擎版本 | v0.2.0.0（`a46fdb7`） | **v0.2.1（`de34a498`，clean 树）** | 版本升级 |
| 探针 | 引擎内嵌（无统一 host 帧） | **统一探针 r6b（host 17 键 / startup.args）** | 新增 |
| 面板 | 引擎镜像面板合并层 | **独立 `sm75-panel:v43`（14 层）** | 独立容器 |
| 面板九档 1c 均预填 / 输出 tok/s | 6,916.28 / 97.97（2026-12-25 记录） | 本版未测 | — |
| 面板九档 4c 均预填 / 输出 tok/s | 历史 Release，未在本仓留档（2026-12-25 记录） | 本版未测 | — |

<sub>本版未对 v0.2.1 做同协议对比实测；上表历史读数绑定 2026-12-25 测试日期与 v0.2.0.0 链配置，换硬件或参数不可直接套用。</sub>

## 三、快速构建与升级说明

```bash
# 独立面板栈（需先备齐离线大件，见 README「构建前置」）
cd docker/gpustack/panel
cp .env.stack.example .env
docker compose -f docker-compose.stack.yml up -d
```

```bash
# 探针部署脚本与说明
ls docker/gpustack/panel/probe/deploy/   # deploy-probe.sh / probe-entrypoint.sh / build-manifest.sh
```

- **默认配置**：面板端口 1615（`SM75_PANEL_PORT`）；探针间隔默认 2 s（`SM75_PROBE_INTERVAL_S`，[1,4]）；模型行镜像用 `vllm-sm75-rt:v0.2.1-clean-probe-r6b`，后端注册字段见 [backend-version-card-v1.md](../../gpustack/backend-version-card-v1.md)。
- **升级注意**：从 v0.2.0.0 升到 v0.2.1 需重绑模型行镜像 tag 与端口/别名；旧 tag 保留可回退；面板改为独立容器后按 `.env.stack.example` 配置；不同测试日期/配置的读数不可直接比较。
- **前置件**：离线构建大件（`vendor/{lo26,ipsenav,node,python,pnpm,harness}`、`dsh-seed` 预置插件包约 126 MB、harness node_modules）不随仓提供，见 [vendor/README.md](../../docker/gpustack/vendor/README.md)。

[快速开始](../../README.md) · [引擎文档](../engines/rt.md) · [性能全表](../perf-sm75.md) · [面板栈部署](../../docker/gpustack/panel/README-stack.md) · [探针字段](../../docker/gpustack/panel/probe/README.md) · [上游发布页](https://github.com/fishensw/VLLM-SM75/releases) · [English](pkg-v1.24-rt.en.md)
