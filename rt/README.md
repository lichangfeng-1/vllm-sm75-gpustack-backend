# 引擎文档 · Pure-RT 线（vllm-sm75-rt）

Pure-RT 引擎线（现役上游 **v0.2.1**）与独立面板栈接入形态。上游源码为 [fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1 clean 树（commit `de34a498`）；本仓提供探针薄层镜像、面板栈与构建/部署配方，不重新分发引擎源码。

## 一、基本盘

| 项 | 值 |
|---|---|
| 引擎 | Pure-RT v0.2.1（源码＝fishensw/VLLM-SM75 v0.2.1 clean 树，commit `de34a498`；RT 主线，非 SM75 vLLM 定制链） |
| 探针薄层镜像 | `vllm-sm75-rt:v0.2.1-clean-probe-r6c`（`sha256:886a37e466e6…`，约 2.16 GB）：在上游 clean 树上叠加探针与 P8 降档件；帧顶层 `host` 17 键（CPU 型号/频率/使用率、load、内存、swap、uptime、温度 共 13 键＋hostname/net_rx_kib_s/net_tx_kib_s/disk 4 键＝17 键）、启动参数白名单、GPU/引擎/前缀缓存指标；上报间隔钳制 [0.5,4] s；P8 监督器 metrics 读取兼容无 curl 容器；测试 467 项（224 Python＋243 shell，全过） |
| 探针源码 | `probe/`（`probe_core.py`、`sm75_engine_probe.py`、`deploy/deploy-probe.sh`；P8 件在 `probe/p8/`）；字段与部署见 probe/README.md |
| 推荐硬件 | 8×Tesla T10 16 GiB（TP8＋EP4＋DCP4 部署形态；历史实测记录见 §四） |
| 后端注册 | 字段形态见 gpustack/backend-version-card-v1.md（版本名带 `-custom`，镜像名写完整 tag，入口由后端版本键显式给出） |
| 面板 | 独立面板容器 `sm75-panel:v54`（`sha256:e574058b36db…`，14 层；参考 Size 4,925,378,413 B，Docker 29 containerd 实测可能 4,925,357,933，以 Id 为准），与引擎分离部署；默认端口 1615（取 env）；面板栈为独立组件（可选；整仓 `panel/` 目录，见其 README） |

## 二、关键环境变量（面板栈与探针）

完整键值与样例见本目录 [env.example](env.example)（RT 线行 env/探针 env 摘要；面板栈自身的键见整仓 `panel/` 目录的 `.env.stack.example`，仅拉 rt/ 时无需）。核心分组：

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

1. **面板与引擎分离部署**：面板为独立容器（可选；整仓 `panel/` 目录），引擎行仅负责推理；探针以 `SM75_PROBE_TOKEN` 上报帧至面板，面板按选中引擎展示监控与指标。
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
- `nvidia-pstated` v1.0.9（GPL-3.0-only，https://github.com/sasha0552/nvidia-pstated ）：未修改发行二进制，声明见 `probe/p8/NOTICE`。
- 面板负载与 SM75 线同源（上游归属见 [NOTICE.md](../NOTICE.md)：DSH、Node.js、llm_speedtest、SQL_LLM_benchmark 等）。

> 本页中文为主；总览见 [README.md](../README.md) / [README.en.md](../README.en.md)。

## 七、目录与副本说明（rt/ 自包含）

- `rt/` 目录只依赖本目录与仓库根 `NOTICE.md`/`LICENSE`，不依赖其它目录的代码/脚本；文中提及面板/SM75 线处为可选纯文本提示（整仓克隆时可见）。
- `probe/`：探针源码副本（`probe_core.py`、`sm75_engine_probe.py`、`adapters*/`、`deploy/`、`p8/` 等），与仓库 `panel/` 目录内 `probe/` 同源同版本；字段与用法见 [probe/README.md](probe/README.md)、部署见 [probe/deploy/README.md](probe/deploy/README.md)。RT 探针薄层镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6c` 即由该源码构建。
- `gpustack/backend-version-card-v1.md`：后端注册卡（版本名与镜像 tag 对应，入口由后端版本键显式给出）；文中 `sm75/gpustack/...` 为整仓路径（可选；仅拉 `rt/` 时不存在，RT 自足键值见本目录 `env.example` 与 `README.md` §二）。
- `releases/`：Pure-RT 线历史发布说明（`pkg-v1.25-rt-v0.2.1{,.en}.md`、`pkg-v1.24-rt{,.en}.md`）。
- `env.example`：RT 线行 env / 探针 env 摘要（可直接抄用的键值骨架；不含密钥）。

## 八、公开拉取镜像清单

| 镜像 / 物料 | tag / 版本 | 大小 | 何时需要 | 公开来源 / 替代 |
|---|---|---|---|---|
| 探针薄层镜像（已构好，推荐直接用） | `vllm-sm75-rt:v0.2.1-clean-probe-r6c` | 约 2.16 GB | 部署 RT 模型行（主路径） | 本仓 Release 引擎包资产（不公开 registry）；用已构好的镜像时 **0 公开拉取** |
| 上游引擎基础镜像（仅自建探针薄层时） | `vllm-sm75:v0.1.8`（上游 `rt/docker/Dockerfile.rt-standard` 的 `AOT_BASE_IMAGE`） | 上游发布体积 | 按上游配方自建 RT 标准镜像时 | 上游 `fishensw/VLLM-SM75` 发布/构建产物（按上游 README） |
| 自建基座（按上游配方） | `rust:1.87-slim-bookworm`、`ubuntu:24.04` | 数百 MB | 自建 RT 标准镜像时 | 公开 Docker Hub；另需 GitHub release 资产 `nvidia-pstated v1.0.9` 二进制 |
| 面板栈（可选） | `sm75-panel:v54` ＋搜索栈 6 镜像 | 见整仓 `panel/README.md` | 接面板监控/工作台时 | 仓库 `panel/` 的 Release `panel-v54` 资产（自带，0 公开拉取）；仅拉 rt/ 时无需 |
| 探针 overlay 目标镜像 | 任意可叠加的引擎镜像 | — | 仅探针 overlay 模式 | 目标引擎镜像本身（公共或自有） |

> 上表"上游自建基座"按上游 `fishensw/VLLM-SM75` v0.2.1 README 的 `Dockerfile.rt-standard` 默认值解读；实际以你所 pin 的上游 commit 的 Dockerfile 为准。用已构好的薄层镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6c` 时不需要拉取上述任何公开基座。
