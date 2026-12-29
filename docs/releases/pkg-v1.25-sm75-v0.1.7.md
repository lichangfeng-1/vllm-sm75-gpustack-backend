# vLLM-SM75 × GPUStack 后端 `pkg-v1.25-sm75-v0.1.7` — 面板 v49 · 探针 r6c · 部署手册与文档更新

正式发布 `pkg-v1.25-sm75-v0.1.7`：SM75 vLLM 主线的发布包。本版本聚焦 **独立面板容器 `sm75-panel:v49`（14 层）**、**统一探针 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`**、**独立面板部署手册 `docs/panel-deploy.md`** 与 **`NOTICE.md` 更新**，并**保留** SM75 主线既有推理镜像 `vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5`（2026-12-26 重建，8 卡 smoke 过）。

> 上游基座：[vLLM](https://github.com/vllm-project/vllm) 0.35（`vllm/vllm-openai:v0.35.0`）＋ [fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.1.7 构建输入。测试平台：**8×Tesla T10 16 GiB**（SM75，显存 7000 MHz，PCIe Gen3 x16，150 W 功耗墙）。引擎吞吐读数沿用 2026-12-22～12-24 测试记录（见 [perf-sm75.md](../perf-sm75.md)）；面板/探针规格为本版产物实测信息。

## 一、核心特性（pkg-v1.25-sm75-v0.1.7 相对 pkg-v1.24）

- **独立面板栈 `sm75-panel:v49`**：镜像 `sha256:56c834d28f21f4269923cec9b0c17a549824f493d3abe784b8489d6decf72f05`，4,925,394,359 B，**14 层**；定义在 `docker/gpustack/panel/`（`Dockerfile.sm75-panel`＋`docker-compose.stack.yml`＋`README-stack.md`）。相对 v43 的界面与交互更新：
  - **顶栏与视觉**：顶栏布局重排与内边距留白（文字不贴边沿、引擎提示单行省略、溢出按钮贴右、≤1500 px 提示独占第二行）；顶栏“•••”溢出面板层叠遮挡修复；顶栏与顶部 KPI 条统一视觉令牌；SQL 评测页视觉重绘（保留原页样式＋暗色主题）并恢复页头；吞吐测试页恢复原页上半截（保留标头/横幅/排行榜链接）。
  - **快速会话**：思考强度完整 7 档（关闭/极低/低/中/高/极高/最大，按模型能力提供）；助手回复卡片气泡化；GPU 实时状态 0.5 s 刷新；输入框仿 DSH 重排（输入在上、底部行左附件/生成参数、右模型/思考/发送）＋拖高把手置顶（卡片顶边，向上拖动增高、向下缩小、双击复位，最高高度硬上限 min(40vh, 360px×界面缩放)）；发送按钮三态（主色实心圆＋白箭头 / hover / 禁用可辨；空输入/无附件时禁用呈灰态）。
  - **监控**：主机指标上顶部 KPI 条（CPU 使用率、内存占用率、CPU 温度；≤1450 px/≤1050 px 逐级隐藏次要项，tooltip 含主机名/网络/磁盘等详细数据）；时序按引擎持久化（默认保留 24 h，`SM75_HISTORY_RETENTION_H` 可配；最近 15 min 全量、更早按 2 min 桶降采样；48 MB 文件上限 `SM75_HISTORY_MAX_BYTES`；`/history` 按引擎返回点集且重启后恢复；采样间隔 `SM75_HISTORY_SAMPLE_MS` 默认 2000 ms、0 关闭）。
  - **构建内置测试**：面板单测 397 项（宿主 397/396/0/1；镜像内 397/397/0/0，构建门 `NT_SKIP=0`）。
- **统一探针 `r6c`**：镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`（`sha256:886a37e466e6…`，约 2.16 GB）；帧顶层 `host` 对象 17 键（CPU 型号/频率/使用率、load、内存、swap、uptime、温度；hostname/net/disk），`engine.startup` 启动参数白名单，GPU/引擎/前缀缓存指标；**上报间隔钳制 [0.5,4] s**（r6c 起下限 0.5，默认 2）；**P8 监督器兼容无 curl 容器**（`metrics_total()` 优先 `python3 urllib`，无 python3 才回退 curl）；测试 467 项（224 Python＋243 shell，全过）。
- **部署手册与文档**：新增独立面板部署手册 [docs/panel-deploy.md](../panel-deploy.md)（前提与不随仓件、镜像与编排、`.env` 必填项、探针薄层部署、首启验证、接入引擎、常见问题、升级回退、参数对拍表）；`NOTICE` 整理为 Markdown 表格 [NOTICE.md](../../NOTICE.md)；README 与引擎文档同步本版口径（`sm75-panel:v49`、探针 r6c）。
- **SQL 评测页同步**：页面 `V1.2.6-sm75.2`（视觉重绘：亮色细节打磨＋暗色主题；题面、判分逻辑与既有补丁不变；无新增外链）。
- **引擎镜像沿用并校准**：`vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5`（`sha256:b3544cbb437a…`，约 38 GB，2026-12-26 真基线重建，8 卡 smoke 过）；三档终态配置（DF2 投机 / 无投机 / FP8×FP8 回退）与参数表见 [engines/sm75.md](../engines/sm75.md)。

## 二、8×T10 对比实测（pkg-v1.24 vs pkg-v1.25-sm75-v0.1.7）

测试平台：**8×Tesla T10 16 GiB**，显存 7000 MHz，TP8＋EP8＋DCP4；引擎吞吐沿用 2026-12-22～12-24 测试记录（llm_speedtest v3.5，1d_sweep 512→131072，output 1024，temp 1，top_p 0.95）。

| 实测指标 | `pkg-v1.24` | `pkg-v1.25-sm75-v0.1.7` | 相对变化 |
|---|---:|---:|---:|
| 面板镜像 | `sm75-panel:v43`（14 层，4,925,221,603 B） | **`sm75-panel:v49`（14 层，4,925,394,359 B）** | 6 批界面/交互更新 |
| 面板内置测试 | — | **397 项（宿主 397/396/0/1；镜像内 397/397/0/0）** | 新增 v44–v49 测试 |
| 探针镜像 | `vllm-sm75-rt:v0.2.1-clean-probe-r6b`（2,157,080,251 B） | **`vllm-sm75-rt:v0.2.1-clean-probe-r6c`（约 2.16 GB）** | 间隔下限 0.5 s＋P8 无 curl 修复 |
| 探针间隔钳制 | [1,4] s | **[0.5,4] s** | 支持 0.5 s 轮询 |
| SM75 引擎镜像 131072 档预填（1c / 4c） | 6,499.65 / 6,564.16 tok/s | 本版未测（镜像沿用） | — |
| SM75 引擎输出 tok/s（1c / 4c，九档均值口径） | 109.84 / 193.11（DF2 档） | 本版未测（镜像沿用） | — |

<sub>全档位表与各配置说明见 [perf-sm75.md](../perf-sm75.md)；面板/探针镜像规格为本版产物实测信息，界面/交互更新未改推理引擎，故引擎吞吐标「本版未测（镜像沿用）」。</sub>

## 三、快速构建与升级说明

```bash
# 独立面板栈（需先备齐离线大件，见 README「前置（如实）」）
cd docker/gpustack/panel
cp .env.stack.example .env
docker compose -f docker-compose.stack.yml up -d --no-build --pull never
```

```bash
# SM75 引擎镜像（仓内构建配方）
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx
python3 docker/gpustack/build-gpustack.py --tag vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5
```

- **默认配置**：`SM75_PANEL_IMAGE` 默认 `sm75-panel:v49`；面板端口 1615（`SM75_PANEL_PORT`）；探针间隔默认 2 s（`SM75_PROBE_INTERVAL_S`，[0.5,4]）；模型行参数块与 env 块见 `gpustack/args-paste-v1.txt`、`gpustack/env-paste-v1.txt`（70 行，护栏 `bash gpustack/lint-paste-v1.sh`）。完整步骤见 [docs/panel-deploy.md](../panel-deploy.md)。
- **升级注意**：从 v43/v46/v47 升到 v49 时改 `.env` 的 `SM75_PANEL_IMAGE=sm75-panel:v49` 后重建面板容器（`docker compose up -d --no-build --pull never sm75-panel`）；旧镜像 tag 保留可回退；探针从 r6b 升到 r6c 时模型行镜像改用 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`；不同测试日期/配置的读数不可直接比较。
- **前置件**：`dsh-seed` 与 `vendor/{python,pnpm,node}` 已随仓；`vendor/{lo26,ipsenav}` 与 `harness`（Release `panel-v49` 的 `vendor-harness-0.3.0-rc.4.tar.gz`，改名放置）不随仓，路线 B2 由 `docker/gpustack/scripts/prefetch-panel-assets-v1.sh` 备齐（放置与校验见 [vendor/README.md](../../docker/gpustack/vendor/README.md) 与 [panel/README-stack.md](../../docker/gpustack/panel/README-stack.md)）。

[快速开始](../../README.md) · [引擎文档](../engines/sm75.md) · [性能全表](../perf-sm75.md) · [面板部署手册](../panel-deploy.md) · [面板栈部署](../../docker/gpustack/panel/README-stack.md) · [探针字段](../../docker/gpustack/panel/probe/README.md) · [后端注册卡](../../gpustack/backend-version-card-v1.md) · [English](pkg-v1.25-sm75-v0.1.7.en.md)
