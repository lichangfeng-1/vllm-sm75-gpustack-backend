# vLLM-SM75 × GPUStack 后端 `pkg-v1.24-sm75` — 独立面板栈 · 统一探针 · 重建基线

正式发布 `pkg-v1.24-sm75`：SM75 vLLM 主线的发布包（源码树同步至独立面板栈与统一探针版本）。本版本聚焦 **独立面板容器 `sm75-panel:v43`（14 层）**、**统一探针 `vllm-sm75-rt:v0.2.1-clean-probe-r6b`**、**文档与发布说明对齐两线形态**，并**保留** SM75 主线既有推理镜像 `vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5`（2026-12-26 重建，8 卡 smoke 过）。

> 上游基座：[vLLM](https://github.com/vllm-project/vllm) 0.35（`vllm/vllm-openai:v0.35.0`）＋ [fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.1.7 构建输入。测试平台：**8×Tesla T10 16 GiB**（SM75，显存 7000 MHz，PCIe Gen3 x16，150 W 功耗墙）。引擎吞吐读数沿用 2026-12-22～12-24 测试记录（见 [perf-sm75.md](../perf-sm75.md)）；面板/探针规格为本版实测产物信息。

## 一、核心特性（pkg-v1.24-sm75 相对 pkg-v1.23）

- **独立面板栈 `sm75-panel:v43`（新增部署形态）**：面板从引擎镜像合并层独立为单独容器；镜像 `sha256:4b0cd625f15e1455c4fe1bf037c06dacebdde93a994a36c8ed5e8596f7cce10d`，4,925,221,603 B，**14 层**；定义在 `docker/gpustack/panel/`（`Dockerfile.sm75-panel`＋`docker-compose.stack.yml`＋`README-stack.md`）。面板提供性能监控（主机资源 3 卡＋GPU 卡）、快速会话（完整思考强度档位、逐消息 Token）、工作台、测速/SQL/BenchLocal、插件页。
- **统一探针 `v0.2.1-clean-probe-r6b`（新增）**：镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6b`（`sha256:fdbcd13d…`，2,157,080,251 B）；帧顶层 `host` 对象 17 键（CPU 型号/频率/使用率、load、内存、swap、uptime、温度；hostname/net/disk），`engine.startup` 启动参数白名单，GPU/引擎/前缀缓存指标；上报间隔钳制 [1,4] s（支持 1 s 轮询）；测试 466 项（224 Python＋242 shell，全过）。
- **构建层合并（14 层）**：面板镜像构建层由 17+ 合并至 **14 层**，各层校验断言与 SHA256 闸原样保留。
- **引擎镜像沿用并校准**：`vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5`（`sha256:b3544cbb437a…`，约 38 GB，2026-12-26 真基线重建，8 卡 smoke 过）；三档终态配置（DF2 投机 / 无投机 / FP8×FP8 回退）与参数表见 [engines/sm75.md](../engines/sm75.md)。
- **文档整理**：README 与引擎文档更新为两线形态（SM75 主线＋Pure-RT；fastllm 归档）；新增本发布说明（中/英）。

## 二、8×T10 对比实测（pkg-v1.23 vs pkg-v1.24-sm75）

测试平台：**8×Tesla T10 16 GiB**，显存 7000 MHz，TP8＋EP8＋DCP4；引擎吞吐沿用 2026-12-22～12-24 测试记录（llm_speedtest v3.5，1d_sweep 512→131072，output 1024，temp 1，top_p 0.95）。

| 实测指标 | `pkg-v1.23` | `pkg-v1.24-sm75` | 相对变化 |
|---|---:|---:|---:|
| 面板镜像 | 随引擎镜像合并层 | **`sm75-panel:v43`（14 层，4,925,221,603 B）** | 独立容器 |
| 探针镜像 | 引擎内嵌 | **`vllm-sm75-rt:v0.2.1-clean-probe-r6b`（2,157,080,251 B）** | 统一薄层 |
| SM75 引擎镜像 131072 档预填（1c / 4c） | 6,499.65 / 6,564.16 tok/s | 本版未测（镜像沿用） | — |
| SM75 引擎输出 tok/s（1c / 4c，九档均值口径） | 109.84 / 193.11（DF2 档） | 本版未测（镜像沿用） | — |

<sub>全档位表与各配置说明见 [perf-sm75.md](../perf-sm75.md)；面板/探针镜像规格为本版产物实测信息。</sub>

## 三、快速构建与升级说明

```bash
# 独立面板栈（需先备齐离线大件，见 README「构建前置」）
cd docker/gpustack/panel
cp .env.stack.example .env
docker compose -f docker-compose.stack.yml up -d
```

```bash
# SM75 引擎镜像（仓内构建配方）
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx
python3 docker/gpustack/build-gpustack.py --tag vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5
```

- **默认配置**：面板端口 1615（`SM75_PANEL_PORT`）；探针间隔默认 2 s（`SM75_PROBE_INTERVAL_S`，[1,4]）；模型行参数块与 env 块见 `gpustack/args-paste-v1.txt`、`gpustack/env-paste-v1.txt`（70 行，护栏 `bash gpustack/lint-paste-v1.sh`）。
- **升级注意**：面板改为独立容器后，原引擎行内面板 env 不再复用，按 `.env.stack.example` 与 `README-stack.md` 配置；旧镜像 tag 保留可回退；不同测试日期/配置的读数不可直接比较。
- **前置件**：离线构建大件（`vendor/{lo26,ipsenav,node,python,pnpm,harness}`、`dsh-seed` 预置插件包约 126 MB、harness node_modules）不随仓提供，放置与校验见 [vendor/README.md](../../docker/gpustack/vendor/README.md) 与 [panel/README-stack.md](../../docker/gpustack/panel/README-stack.md)。

[快速开始](../../README.md) · [引擎文档](../engines/sm75.md) · [性能全表](../perf-sm75.md) · [面板栈部署](../../docker/gpustack/panel/README-stack.md) · [探针字段](../../docker/gpustack/panel/probe/README.md) · [后端注册卡](../../gpustack/backend-version-card-v1.md) · [English](pkg-v1.24-sm75.en.md)
