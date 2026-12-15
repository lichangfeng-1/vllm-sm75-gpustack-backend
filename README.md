# vLLM-SM75 × GPUStack 自定义后端

把 SM75 版 vLLM（面向 NVIDIA Turing 老卡优化）接入 GPUStack 自定义后端，让 Tesla T4 / T10 这类 Turing 卡在 GPUStack 里跑大模型。本仓是**纯源码交付仓**：推理能力来自上游 vLLM 与 VLLM-SM75 项目，本仓只做适配、打包与构建配方，不重新分发模型权重。

## 为什么是 GPUStack？为什么是 vLLM？

**为什么单机 8 卡还要上 GPUStack？** 直接起个引擎确实更快上手——跑通只是一天的事，但把它变成可管理、可复现、可回退的服务，才是长期在用的部分。GPUStack 的自定义后端可以直接接管任意 vLLM 定制镜像；建模、启停、路由全链路有 API，AI Agent 得以全程协作——每一步都留痕、可回读、可断言，把误操作引发严重后果的概率压得很低；多配置并存与配置历史回溯让 A/B 调试格外省事；统一路由网关对外始终只暴露一个模型名，底层引擎怎么切、怎么调优，调用方完全无感。本项目调优期间的几十次实验、十几条实验行的起停切换，没有一次是手点出来的。

**为什么用 vLLM？** 35B 的 MoE 要装进 8 张 16GB 的卡，必须靠张量并行/专家并行切分加定制内核才跑得动——vLLM 生态（含面向 Turing 的 SM75 适配链）是当前能同时承载这套并行策略与自定义 kernel 的推理栈，本仓的全部优化也都落在这条链上。

## 你得到什么

- **GPUStack 自定义后端**：在 GPUStack 模型行里跑 `vllm serve`，支持 8×T10、fp8 KV、prefix caching、expert parallel 等；现役验证模型为 Qwen4-35B-A3B-FP8。
- **0.35 官方基座链构建器**：`docker/gpustack/`——官方 vllm-openai v0.35.0 基座＋SM75 适配＋四合一优化＋面板层一体，产出与「实测性能」同款的终态镜像（各优化 env 门控、可逐项回退）。
- **独立面板 / 工作台形态**：同一镜像可用 `panel-sidecar.py` 起控制面板、Ultra 工作台与 BenchLocal 校验器。
- **SM75 适配层**：pcieipc（八卡 PCIe 直连 allreduce）与 incple（AutoRound / INC 量化白名单）；上游 QSA / FlashQLA / 调度器由环境变量启用。
- **门控优化包 `vllm_sm75`**：只新增、不覆盖上游文件；`VLLM_SM75_OPT=auto` 只开已验证项，`0` 全关等于原基线。

## 实测性能（8×Tesla T10）

8×Tesla T10 16 GB 上的面板测速读数（llm_speedtest，OpenAI 兼容接口、通用混合题库、每路输出 1024 tokens）：Qwen4-35B-A3B-FP8 · vLLM 0.35 SM75 链 · TP8＋DCP2 · KV fp8_e4m3 · max-model-len 1,048,576 · 显存 7000 MHz（超频）· 150 W 功耗墙。**读数绑定此配置窗口，换硬件或参数不可直接套用。**

> 速览：长档（131072）4 路聚合 **17.0 → 124 tok/s（7.3×）**，ITL **-83%**；1M 单请求预填 **848 s**；单路交互零回退。

**演进起点：初次部署（2026-12-05）**

![初次部署：Qwen4 首个可跑态，HC 未生效（1 并发九档）](assets/perf-baseline-1c-20261205.png)

- 12-05 00:34（初次部署当晚，1 并发）：Qwen4 首个可跑态——**直接沿用了 Qwen3.8 线的既有优化（vLLM 0.34 定制链）**，均值输出 **85.5 tok/s**——「看起来在跑，HC 融合实际未生效」

**初次部署暴露的问题（2026-12-07 现场）**

![初次部署发现的问题：4 并发长档现场](assets/perf-baseline-4c-20261207.jpg)

- 12-07 02:19（4 并发，快路径修复前的生产形态）：131072 档 ITL **123.9 ms**、聚合输出仅 **17.0 tok/s**
- 对照现行四合一（下方 4 并发节）：长档聚合 **124 tok/s（7.3×）**、ITL **21.0 ms（-83%）**；单路 85.5 → 91.7 tok/s（+7.2%）

**4 并发（4 路聚合，512→131072 输入九档）**

![4 并发九档结果（面板测速）](assets/perf-table-4c.png)
![4 并发首字时间对比](assets/perf-4c-ttft.png)
![4 并发输出吞吐对比](assets/perf-4c-decode.png)

- 131072 档：TTFT **114.0 s**（同口径基础链 176.5 s，**-35%**）；4 路输出聚合 **124 tok/s**（基础链 92 tok/s，**+35%**）
- 512 档：TTFT 0.34 s；4 路聚合输出 269 tok/s

**1 并发（单流）**

![1 并发九档结果（面板测速）](assets/perf-table-1c.png)
![1 并发预填充吞吐对比](assets/perf-1c-prefill.png)
![1 并发输出吞吐对比](assets/perf-1c-decode.png)

- 输出 86–92 tok/s；预填充峰值约 7.9k tok/s（12-14 初版约 5.0k tok/s）
- 优化对单路交互零回退：四合一与基础链曲线重合

**1M 上下文单请求**（prompt 1,024,029 tokens，流式直发）：预填完成 **848 s**（约 14 分钟），131072 档回归无损；未启用长上下文 GEMM 打分路径时同一请求需 >20 分钟（外推）。

**终态配置（在役四合一）**

| 维度 | 配置 |
|---|---|
| 硬件 | 8×Tesla T10 16GB（SM75）· PCIe Gen3 · 显存 7000MHz 超频 · 150W 功耗墙 |
| 模型 | Qwen4-35B-A3B-FP8（MoE，每 token 激活约 3B） |
| 引擎 | vLLM 0.35（SM75 定制链：上游 VLLM-SM75 基座＋四合一优化） |
| 并行 | TP8＋DCP2（a2a、interleave 64）＋EP8 |
| 精度 | FP8 权重 · FP16 激活 · KV fp8_e4m3 |
| 上下文与批 | max-model-len 1,048,576 · block 64 · batched 8192 · seqs 8 · 长预填阈值 2048 |
| 显存管理 | gpu-memory-utilization 0.96 · KV 池 1,326,291 tokens |
| 优化开关（均已验证，env 可逐项回退） | FI PCIe-IPC 战术缓存（M=1）／HC-SP 形状门／QSA mixed prefill／1M GEMM 打分／HC BLOCK_M／GEMM fp16 中间体 |

**终态指标（同上配置窗口）**

| 场景 | TTFT | ITL 均 | 预填充 | 输出 |
|---|---|---|---|---|
| 4 并发 512 | 0.34 s | 14.66 ms | 5301 tok/s | 聚合 264 tok/s |
| 4 并发 131072 | 114.5 s | 21.02 ms | 4422 tok/s | 聚合 124 tok/s |
| 单路 512 | 0.17 s | 10.91 ms | 2991 tok/s | 91.7 tok/s |
| 单路 131072 | 31.1 s | 11.68 ms | 4218 tok/s | 85.7 tok/s |
| 1M 单请求（1,024,029 tokens） | 848 s | — | ≈1207 tok/s（全程有效吞吐） | — |

> 口径：对比图为**链内里程碑**对比——vLLM 0.35 SM75 初版（12-14）／基础链·四合一前（12-15）／四合一（12-15）；初版单请求输出 512 tokens、其余 1024（速度口径可比）。

## 平台形态一瞥

同一枚镜像在 GPUStack 里承担的形态（实机截图，8×T10 ＋ GPUStack v2.3.1 ＋本仓面板工作台）：

**性能监控**——八卡实时状态：空闲 P8（645/405 MHz、~10 W/卡），请求到达自动升 P0

![性能监控](assets/panel-monitor.png)

**快速会话**——单路交互实测平均生成 **90.9 tok/s**（首响应 0.53 s）

![快速会话](assets/panel-chat.png)

**DSH 工作台**——模型驱动的 agent 工作台（插件/技能/沙箱，运行在 Qwen4-35B-A3B-FP8 之上）

![DSH 工作台](assets/panel-dsh.png)

**BenchLocal 能力评测**——9 类共 165 题的能力雷达与逐题得分（可与历史模型并排对比）

![BenchLocal 能力评测](assets/panel-benchlocal.png)

**硬件拓扑**——八卡 P2P 全通、组内 PIX ＋ 跨组 PHB 的 NUMA 视图

![硬件拓扑](assets/panel-topology.png)

## 运行环境

- 8×Tesla T10 16 GiB／卡；主机内存 ≥ 251 GiB；数据盘 ≥ 250 GB。
- Ubuntu 24.04、NVIDIA 驱动 580.178.04（CUDA 13.0；实录 620.70.10 亦验证可用——启用 P-State 功耗管理时 NVAPI 件须与驱动版本对齐，见 `gpustack/args-034-explained-v1.md` §六）、Docker 29.x、NVIDIA Container Toolkit 1.2x、GPUStack v2.3.1。
- 构建宿主建议零 GPU 占用（构建不碰显卡）；`--memory`/`--cpu-quota` 封顶护生产宿主。

## 构建（两条路线）

### 路线一：0.34 源码链（`docker/Dockerfile.source-v2`）

以上游 `vllm` v0.34.0 源码 tarball 为 pristine 输入（**随仓提供**，`ADD` 自动解压），叠加 SM75 改造链（`docker/patch-series-v8`）、overlay 与门控包，预编译快路 `VLLM_USE_PRECOMPILED=1`，构建约 3.5 分钟，**不依赖 vllm-openai 官方镜像**。

> 链口径：实测性能节的读数取自**路线二**（vLLM 0.35 SM75 定制链＋四合一优化）；两条路线均随仓交付，共用同一门控包与 GPUStack 对接层，构建产物均可按本文档注册为自定义后端。

```bash
git clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
bash docker/build-034-v1.sh stage    # 组装构建上下文（含完整性断言）
bash docker/build-034-v1.sh build    # docker build，产出 sm75-vllm034-source-v1:latest
bash docker/build-034-v1.sh verify   # 镜像内自校（vllm 版本＋关键件在位）
```

成功标志：`build` 日志尾出现 `Successfully tagged sm75-vllm034-source-v1:latest`。

**外部源由构建者自取**（不随仓提供）：基座镜像 `docker.1ms.run/pytorch/pytorch:2.11.0-cuda13.0-cudnn9-devel`、pip 依赖源（tuna/aliyun）、快路预编译 wheel（`pip download vllm==0.34.0`）。仓内提供的是构建原材料：0.34 源码 tarball、overlay、patch-series、helpers、配方。

> 路线硬约束：**不要**把仓内 `vllm/third_party/` 之外的任何 overlay 叠到 0.30 基座路线上——本仓已不含 0.30 路线；0.34 代码在 tarball 里，`vllm/third_party/` 仅供构建期组装 overlay 用。

### 路线二：0.35 官方基座链（`docker/gpustack/`·实测性能同款终态镜像）

以官方 `vllm/vllm-openai:v0.35.0` 为基座（构建脚本钉父镜像 Id，不符即失败），叠加上游 VLLM-SM75 v0.1.7 构建输入（`docker/vllm-main-sm75/`、`docker/vllm-sm75-beta7/`，随仓原文）、TP8 几何门、HC 融合、engine-lite 与门控包；第 10b 步吸收五项已采纳运行时优化（HC-SP 形状门／QSA mixed prefill／1M GEMM 打分／HC BLOCK_M／GEMM fp16——全部 env 门控、默认关，未设 env 时与未打补丁逐字节等价）；面板层同镜像一体（控制台／DSH 工作台／BenchLocal 校验器／LMCache 管理）。**终态镜像＝官方基座＋至多 2 层 COPY**。

```bash
# 离线构建件两件必需，按 docker/gpustack/vendor/README.md 放置并校验 sha
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx  # 仅组装白名单上下文（含 COPY 源解析断言）
python3 docker/gpustack/build-gpustack.py --iidfile build.iid      # 组装→构建→构建后门
```

构建后门自动执行：镜像内自校（上游链 seal、SM75 扩展 cubin、面板与 sidecar 在位）、`SM75_VERSION` 回显、追加层数 ≤2、镜像体积 ≤40 GB、父镜像 Id 钉定。

## 起 GPUStack，注册后端版本

server / worker 用官方 `quay.io/gpustack/gpustack:v2.3.1` 镜像起（server 控制面 :8180，worker 挂 GPU）。注册自定义后端版本时填：

- **版本名**：`sm75-qwen4-dshcfg-v1-custom`（数字形态＋`-custom` 后缀，告诉平台镜像内无 Ray）
- **镜像**：`sm75-vllm034-source-v1:latest`（或你 build 出的 tag）
- **入口覆盖**：`python3 /opt/vllm-sm75/panel-sidecar.py python3 -m vllm.entrypoints.cli.main serve`（不设面板开关时行为与留空一致）
- **框架**：CUDA

逐项字段与为什么这样填，见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)。

## 部署模型

在 GPUStack 模型行的「后端参数」与「环境变量」里整块粘贴：

- 参数：`gpustack/args-paste-v1.txt`（A 路线：保留图像、关闭视频）。一行一条，行内不得含空格或制表；值一律等号形，JSON 值必须 `--flag={…}` 紧贴等号。
- 环境变量：`gpustack/env-paste-v1.txt`。**末行 `GPUSTACK_MODEL_VRAM_CLAIM` 是硬性项**，没有它平台按启发式算出超额显存需求、模型一直排队且界面不报错。
- 要面板 / 工作台 / 校验器：再加 `gpustack/env-paste-panel-v1.txt`。
- **逐项说明（每个参数／环境变量是干什么的、取值怎么定、改了会怎样）**：见 [gpustack/args-034-explained-v1.md](gpustack/args-034-explained-v1.md)。

粘贴块改过之后跑 `bash gpustack/lint-paste-v1.sh` 做结构护栏（行形态／键唯一／行数／尾补参数排除等门）。

> **0.34 源码链的后端参数**：上面的 `args-paste-*.txt` 是 0→1 基线块的写法示例；0.34 链的引擎参数起点见 `gpustack/args-034-example-v1.txt`（Qwen4-35B-A3B-FP8 · 8×T10 · TP8+EP8 实跑配置，去掉部署特定地址/端口/对外名）。按你的模型与显存调整 `--max-model-len`、`--kv-cache-memory-bytes`、`--tensor-parallel-size`；`--engram-config` 的 `cpu_offload` 需要约 251 GiB 主机内存硬门。环境变量仍用 `env-paste-v1.txt`（末行 `GPUSTACK_MODEL_VRAM_CLAIM` 硬性项，换机器按实测重算）。

## 许可与归属

推理侧能力全部来自上游项目（vLLM、VLLM-SM75、FlashInfer 等），本仓只做适配与打包；上游文件保持原样、许可声明保留在文件头。详见 [NOTICE](NOTICE) 与 [LICENSE](LICENSE)。