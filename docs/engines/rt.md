# 引擎文档 · Pure-RT 线（vllm-sm75-rt）

Pure-RT 引擎线（现役上游 **v0.2.1**）与独立面板栈接入形态。上游源码为 [fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1 clean 树（commit `de34a498`）；本仓提供探针薄层镜像、面板栈与构建/部署配方，不重新分发引擎源码。

## 一、基本盘

| 项 | 值 |
|---|---|
| 引擎 | Pure-RT v0.2.1（源码＝fishensw/VLLM-SM75 v0.2.1 clean 树，commit `de34a498`；RT 主线，非 SM75 vLLM 定制链） |
| 探针薄层镜像 | `vllm-sm75-rt:v0.2.1-clean-probe-r6c`（`sha256:886a37e466e6…`，约 2.16 GB）：在上游 clean 树上叠加探针与 P8 降档件；帧顶层 `host` 17 键（CPU 型号/频率/使用率、load、内存、swap、uptime、温度 共 13 键＋hostname/net_rx_kib_s/net_tx_kib_s/disk 4 键＝17 键）、启动参数白名单、GPU/引擎/前缀缓存指标；上报间隔钳制 [0.5,4] s；P8 监督器 metrics 读取兼容无 curl 容器；测试 467 项（224 Python＋243 shell，全过） |
| 探针源码 | `docker/gpustack/panel/probe/`（`probe_core.py`、`sm75_engine_probe.py`、`deploy/deploy-probe.sh`；P8 件在 `probe/p8/`）；字段与部署见 [probe/README.md](../../docker/gpustack/panel/probe/README.md) |
| 推荐硬件 | 8×Tesla T10 16 GiB（TP8＋EP4＋DCP4 部署形态；历史实测记录见 §四） |
| 后端注册 | 字段形态见 [gpustack/backend-version-card-v1.md](../../gpustack/backend-version-card-v1.md)（版本名带 `-custom`，镜像名写完整 tag，入口由后端版本键显式给出） |
| 面板 | 独立面板容器 `sm75-panel:v49`（`sha256:56c834d28f21…`，4,925,394,359 B，14 层），与引擎分离部署；默认端口 1615（取 env）；部署手册见 [docs/panel-deploy.md](../panel-deploy.md) |

## 二、关键环境变量（面板栈与探针）

完整键值与样例见 [docker/gpustack/panel/.env.stack.example](../../docker/gpustack/panel/.env.stack.example)、[README-stack.md](../../docker/gpustack/panel/README-stack.md)（含生产部署差异节）与 [panel-deploy.md](../panel-deploy.md)（独立部署手册）。核心分组：

| 键 | 含义 | 默认／回退 |
|---|---|---|
| `SM75_PANEL_PORT`／`SM75_PANEL_DATA`／`SM75_PANEL_DSH_DATA` | 面板端口／数据卷／DSH 数据卷 | 1615；数据卷默认命名卷，可改 bind |
| `SM75_PROBE_TOKEN`／`SM75_PROBE_INTERVAL_S` | 探针上报鉴权与间隔（秒） | 间隔默认 2，钳制 [0.5,4]（r6c 起支持 0.5 s） |
| `SM75_ENGINE_URL`／`SM75_ENGINE_MODEL` | 面板回源引擎地址与默认模型 | 按行 env 填写 |
| `FIRECRAWL_URL`／`FIRECRAWL_HOSTIP`／`MINERU_URL` | 面板搜索/文档解析服务 | 默认回环；按 `.env` 填写 |
| `SM75_EXTENSIONS`／`SM75_BENCH_VERIFIERS`／`SM75_BENCH_VERIFIER_KEY` | 面板扩展与 BenchLocal 验证器 | 见 `.env.stack.example` |
| `SM75_PSTATE_DISABLE` | 置 1＝不拉起容器内 P8 降档守护（回退开关） | 默认未置（启用） |
| P8 链（`probe/p8/`＋`pstate-supervisor.sh`） | `POWER_MODE=pstate`；`PSTATE_GPUS`／`PSTATE_LOW`／`PSTATE_HIGH`／`PSTATE_IDLE_TIMEOUT`；状态与命令通过 `/tmp/pstate-state.json`／`/tmp/pstate-command.json` 与面板交互 | 默认值见 `probe/p8/` 与 supervisor 脚本 |

## 三、注意事项

1. **面板与引擎分离部署**：面板为独立容器（compose 编排见 `docker/gpustack/panel/docker-compose.stack.yml`），引擎行仅负责推理；探针以 `SM75_PROBE_TOKEN` 上报帧至面板，面板按选中引擎展示监控与指标。
2. **P8 降档件**：容器内 P8 链随探针薄层镜像提供（`probe/p8/nvidia-pstated`、声明见 `probe/p8/NOTICE`）；与宿主常驻 `pstate-host` 类守护同写 P-state，二选一（停宿主 unit 或行 env `SM75_PSTATE_DISABLE=1`）。`libnvidia-api.so.1` 须与宿主驱动版本对齐。
3. **多模态**：RT 线为图片输入（无 `video_url`）；图片张数上限按上游 v0.2.1 实现。
4. **测试页**：面板内嵌测速/SQL 页统一外壳（同源代理/相对路径），以面板壳为准。
5. **升级**：升级到 v0.2.1＋探针 r6c 后，模型行镜像改为上表探针薄层镜像 tag 并重绑端口/别名；旧 tag 保留可回退（切换＝改模型行镜像字段，走平台 API）。

## 四、性能摘要

- **本版（v0.2.1＋探针 r6c）未新测**。
- 历史记录（2026-12-25，v0.2.0.0 链，8×T10 面板九档，llm_speedtest v3.5，1d_sweep 512→131072，output 1024）：**1c 均预填 6,916.28 tok/s、输出 97.97 tok/s**；4c 读数属历史 Release，未在本仓留档；本版未复测。各读数绑定其测试日期与配置，换硬件或参数不可直接套用。

## 五、回退与开关

- 引擎/探针：旧 tag（历史 `v0.2.0.0` 系各 tag、探针 r6b 镜像）保留，切换＝改模型行镜像字段并按平台流程重启行。
- P8 功能回退：行 env `SM75_PSTATE_DISABLE=1`（supervisor 不拉起）。
- 面板回退：旧面板 tag 保留（v21–v48 等）。

## 六、上游引用

- Pure-RT 引擎本体：[fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1（commit `de34a498`，`rt/` 路径即 Pure-RT，Apache-2.0）；本仓不重新分发引擎源码。
- `nvidia-pstated` v1.0.9（GPL-3.0-only，https://github.com/sasha0552/nvidia-pstated ）：未修改发行二进制，声明见 `docker/gpustack/panel/probe/p8/NOTICE`。
- 面板负载与 SM75 线同源（上游归属见 [NOTICE.md](../../NOTICE.md)：DSH、Node.js、llm_speedtest、SQL_LLM_benchmark 等）。

> 本页中文为主；总览见 [README.md](../../README.md) / [README.en.md](../../README.en.md)。
