# vLLM-SM75 × GPUStack 自定义后端

把 SM75 版 vLLM（面向 NVIDIA Turing 老卡优化）接入 GPUStack 自定义后端，让 Tesla T4 / T10 这类 Turing 卡在 GPUStack 里跑大模型。本仓是**纯源码交付仓**：推理能力来自上游 vLLM 与 VLLM-SM75 项目，本仓只做适配、打包与构建配方，不重新分发模型权重。

## 为什么是 GPUStack？为什么是 vLLM？

**为什么单机 8 卡还要上 GPUStack？** 直接起个引擎确实更快上手——跑通只是一天的事，但把它变成可管理、可复现、可回退的服务，才是长期在用的部分。GPUStack 的自定义后端可以直接接管任意 vLLM 定制镜像；建模、启停、路由全链路有 API，AI Agent 得以全程协作——每一步都留痕、可回读、可断言，把误操作引发严重后果的概率压得很低；多配置并存与配置历史回溯让 A/B 调试格外省事；统一路由网关对外始终只暴露一个模型名，底层引擎怎么切、怎么调优，调用方完全无感。本项目调优期间的几十次实验、十几条实验行的起停切换，没有一次是手点出来的。

**为什么用 vLLM？** 35B 的 MoE 要装进 8 张 16GB 的卡，必须靠张量并行/专家并行切分加定制内核才跑得动——vLLM 生态（含面向 Turing 的 SM75 适配链）是当前能同时承载这套并行策略与自定义 kernel 的推理栈，本仓的全部优化也都落在这条链上。

## 你得到什么

- **一条可复现的构建路线**：`docker/gpustack/`——官方 vllm-openai v0.35.0 基座＋SM75 适配＋四合一优化＋面板层一体，产出与「实测性能」同款的终态镜像（官方基座＋至多 2 层 COPY；各优化 env 门控、可逐项回退）。
- **GPUStack 自定义后端**：在 GPUStack 模型行里跑 `vllm serve`，支持 8×T10、fp8 KV、prefix caching、expert parallel 等；现役验证模型为 Qwen4-35B-A3B-FP8。
- **一体面板形态**：同一镜像自带控制台、DSH 工作台与 BenchLocal 校验器（`panel-sidecar.py` 按 env 拉起）。
- **门控优化包 `vllm_sm75`**（镜像内 `payload/`）：只新增、不覆盖上游文件；`VLLM_SM75_OPT=auto` 只开已验证项，`0` 全关等于原基线。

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
- Ubuntu 24.04、NVIDIA 驱动 580.178.04（CUDA 13.0；实录 620.70.10 亦验证可用——启用宿主级 P-State 功耗管理时 NVAPI 件须与驱动版本对齐）、Docker 29.x、NVIDIA Container Toolkit 1.2x、GPUStack v2.3.1。
- 构建宿主建议零 GPU 占用（构建不碰显卡）；`--memory`/`--cpu-quota` 封顶护生产宿主。

## 构建（0.35 官方基座链·实测性能同款终态镜像）

以官方 `vllm/vllm-openai:v0.35.0` 为基座（构建脚本钉父镜像 Id，不符即失败），叠加上游 VLLM-SM75 v0.1.7 构建输入（`docker/vllm-main-sm75/`、`docker/vllm-sm75-beta7/`，随仓原文）、TP8 几何门、HC 融合、engine-lite 与门控包；第 10b 步吸收五项已采纳运行时优化（HC-SP 形状门／QSA mixed prefill／1M GEMM 打分／HC BLOCK_M／GEMM fp16——全部 env 门控、默认关，未设 env 时与未打补丁逐字节等价）；面板层同镜像一体（控制台／DSH 工作台／BenchLocal 校验器／LMCache 管理）。**终态镜像＝官方基座＋至多 2 层 COPY**。

```bash
git clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
# 离线构建件两件必需，按 docker/gpustack/vendor/README.md 放置并校验 sha256
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx  # 仅组装白名单上下文（含 COPY 源解析断言）
python3 docker/gpustack/build-gpustack.py --iidfile build.iid      # 组装→构建→构建后门
# 或产出成品 tag：--tag vllm-sm75-gpustack:v0.1.7-cn
```

成功标志：日志尾出现 `GATE_SUMMARY fails=0` 与 `BUILT sha256:…`。

**外部源由构建者自取**（不随仓提供）：基座镜像 `vllm/vllm-openai:v0.35.0`（36.4 GB）与 node 镜像（构建期拉取）；两件离线构建件的获取与校验见 `docker/gpustack/vendor/README.md`（harness 包在 Releases 资产里，duckdb 轮子走 PyPI）。

> 网络注意：node 镜像默认指向国内镜像源（`docker.m.daocloud.io`）；**境外环境**请覆盖为官方源——`--build-arg NODE_IMAGE=docker.io/library/node@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54`（digest 已在配方里钉死，内容相同）。

构建后门自动执行：镜像内自校（上游链 seal、SM75 扩展 cubin、面板与 sidecar 在位）、`SM75_VERSION` 回显、追加层数 ≤2、镜像体积 ≤40 GB、父镜像 Id 钉定。

## 起 GPUStack，注册后端版本

server / worker 用官方 `quay.io/gpustack/gpustack:v2.3.1` 镜像起（server 控制面 :8180，worker 挂 GPU）。注册自定义后端版本时填：

- **版本名**：`sm75-qwen4-v035-custom`（数字形态＋`-custom` 后缀，告诉平台镜像内无 Ray）
- **镜像**：`vllm-sm75-gpustack:v0.1.7-cn`（或你 build 出的 tag）
- **入口覆盖**：`python3 /opt/vllm-sm75/panel-sidecar.py python3 -m vllm.entrypoints.cli.main serve`（不设面板开关时行为与留空一致）
- **框架**：CUDA

逐项字段与为什么这样填，见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)。

## 部署模型

在 GPUStack 模型行的「后端参数」与「环境变量」里整块粘贴：

- 参数：`gpustack/args-paste-v1.txt`（Qwen4-35B-A3B-FP8 · 8×T10 · TP8+EP8 · DCP2 · 1M 上下文实跑配置，去掉部署特定地址/端口/对外名）。一行一条，行内不得含空格或制表；值一律等号形，JSON 值必须 `--flag={…}` 紧贴等号。
- 环境变量：`gpustack/env-paste-v1.txt`（含面板键）。**`GPUSTACK_MODEL_VRAM_CLAIM`／`GPUSTACK_MODEL_RAM_CLAIM` 两项申报值是硬性项**，没有它们平台按启发式算出超额需求、模型一直排队且界面不报错；换机器按实测重算。
- 调整点：`--max-model-len`／`--gpu-memory-utilization` 按显存与上下文需求改；`--engram-config` 的 `cpu_offload` 需要约 251 GiB 主机内存硬门；4 路长档聚合用 DCP2（`--decode-context-parallel-size=2`），1 路可设 1；不要面板时 `SM75_PANEL_AUTOSTART=0` 并删 `SM75_*CONSOLE*`／`SM75_EXTENSIONS` 组；`FIRECRAWL_URL`／`MINERU_URL` 指向你自己的搜索/解析服务（不用置空即可）。
- 与上游语义一致的引擎参数（`--max-num-batched-tokens`、`--compilation-config` 等）以上游 vLLM 0.35 文档为准；本仓定制开关的权威源是 `docker/gpustack/engine/apply_*.py` 与 `docker/gpustack/payload/vllm_sm75/README.md`。

粘贴块改过之后跑 `bash gpustack/lint-paste-v1.sh` 做结构护栏（行形态／键唯一／行数／尾补参数排除／常量表逐字有序等门）。

## 四卡（4×T10，TP4）启动路径（保留兼容路径）

适用：4 张 Tesla T10 16GB（SM75）。本仓实测与主推为 8×T10（TP8＋DCP2，见上文）；TP4＋DCP2 是上游 VLLM-SM75 的原生四卡口径，本仓作为保留兼容路径提供。下表取值来自仓内随仓的上游四卡配置卡（`docker/vllm-sm75-beta7/profiles/qwen4-35b-a3b-fp8-tp4-dflash2-256k.json`）与上游 VLLM-SM75 v0.1.8 的启动脚本（`docker/v0.1.8/run.sh`，**不在本仓**，随上游发行提供）；**本仓镜像已在 4×T10 上实测通过**（2026-12-19，docker run 形态；起服约 2 分钟，`/v1/models`、短请求冒烟与 1c/4c 九档均正常；读数见文末「注意事项」）。8 卡粘贴块（`gpustack/args-paste-v1.txt` / `gpustack/env-paste-v1.txt`）本身保持不变。

### 模型行参数（在 8 卡块上只改这些）

仓内已备好 TP4 成品块，可直接整块粘贴：`gpustack/args-paste-tp4-v1.txt`（28 行）与 `gpustack/env-paste-tp4-v1.txt`（53 行）；下表即两块相对 8 卡块的全部差异。`bash gpustack/lint-paste-v1.sh` 现在同时校验 8 卡与 TP4 四块（`--env`／`--args` 仍只换 8 卡夹具），改动任何一块后跑它做结构护栏。

| 项 | 8 卡块 | TP4 改为 | 依据 |
|---|---|---|---|
| `--tensor-parallel-size` | `8` | `4` | 仓内上游四卡配置卡；上游启动脚本 `SM75_TP=4` |
| `--decode-context-parallel-size` | `2` | 不变 | 上游四卡配置卡（`tp % dcp == 0`） |
| `--enable-expert-parallel` | 有 | 删掉（保守默认；本仓 4 卡实测按此块起服通过；上游四卡配置卡不带 EP，上游卡规则默认开 EP4） | 上游四卡配置卡；上游四卡口径 EP4 未在本镜像验证 |
| `--max-num-batched-tokens` | `8192` | `4096` | 上游四卡配置卡；也是四路预填门的必需值（备选 5120 时四路门不生效） |
| `--long-prefill-token-threshold` | `2048` ＋ `--long-prefill-token-threshold-adaptive` | `1920`（4 并发；2 并发 2560，见下条） | 仓内上游四卡配置卡；上游启动脚本四卡一律 1920 |
| `--long-prefill-token-threshold-adaptive` | 有 | 上游四卡配置卡不带该行，建议**删掉**以对齐；若保留，自适应下限 = max(阈值, 4096÷并发)：4 并发 1920、2 并发 2560 时均与原值相等（等价；成品块保留该行，本仓 4 卡实测即按此块跑通） | 上游四卡配置卡不带该行；0.35 语义 max(阈值, batch÷并发) |
| `--max-num-seqs` | `8` | `4` | 上游四卡配置卡（四路预填门要求 `max_num_active_reqs == 4`） |
| `--max-model-len` | `1048576` | `262144` | 上游四卡配置卡（4 卡显存小） |
| `--gpu-memory-utilization` | `0.96` | `0.91` | 仓内上游四卡配置卡；上游启动脚本同值 |
| 其余行 | 8 卡原值 | 先按 8 卡原样保留 | `--kv-cache-dtype=fp8_e4m3`、`--block-size=64`、`--cp-kv-cache-interleave-size=64`、`--enable-hc-sp`、`--dcp-comm-backend=a2a`、`--scheduler-cls=…SM75Scheduler`、`--enable-mamba-shared-prefix-checkpoint`、`--linear-backend=marlin`、`--moe-backend=marlin`、`--engram-config=…`、模板与解析器行；本仓 4 卡实测按此原样保留并起服通过 |

### 模型行环境变量（在 8 卡块上改这几项）

- 新增 `SM75_FOUR_WAY_PREFILL=1`（8 卡块没有；上游四卡配置卡带）。
- 改为 `PSTATE_GPUS=0,1,2,3`（8 卡块是 `0,1,2,3,4,5,6,7`）。
- `GPUSTACK_MODEL_VRAM_CLAIM`／`GPUSTACK_MODEL_RAM_CLAIM`：8 卡块的 `112000000000`／`60000000000` 不适用，须按 4 卡重算。这两项是硬性项，缺了或不按 4 卡重算，平台会让模型一直排队且界面不报错（见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)）。TP4 成品块已换成 4 卡实测重算值：`56155439104`（实测逐卡驻留 13387–13393 MiB/卡，均值 13388.5 × 4 × 1048576；与初版暂估 56000000000 差 +0.28%）与 `50000000000`（容器实测内存 43.67 GiB，按 8 卡块同一余量比例折算；原暂估 30000000000 偏低）。换机器或换卡数请按实测重算。
- 已存在、无需重复添加：`SM75_FP8_WINDOWS=1`、`VLLM_SM75_QSA_FLASHINFER_PREFILL=1`、`SM75_FIT_FP8_PER_SEQ=1`（只在 `--max-model-len -1` 自动拟合时生效，固定 `262144` 时无作用）、`VLLM_SM75_OPT=auto`、`VLLM_SPEC_DECODE=0`、`VLLM_SM75_QSA_CUBLAS_INDEXER=1`。
- 去掉 8 卡专用优化开关（TP4 不默认开；本仓 4 卡实测按此块未开）：`VLLM_SM75_HCSP_SHAPED`、`VLLM_SM75_HC_FUSION`、`VLLM_SM75_HC_FUSION_BM`、`VLLM_SM75_HC_TP`、`VLLM_SM75_LAYERNORM_FUSED`、`VLLM_SM75_QSA_MIXED_PREFILL`、`VLLM_SM75_QSA_PREFILL_LOGITS_GEMM`、`VLLM_SM75_QSA_PREFILL_GEMM_FP16`、`VLLM_SM75_QSA_SELECTED_PAGES_PREFILL`、`VLLM_SM75_QWEN38_HC_GEMV`、`VLLM_SM75_QSA_FP8_MAIN_KV`、`VLLM_SM75_QSA_SHARED_TARGET_SCRATCH`。其中 `VLLM_SM75_QSA_MIXED_PREFILL` 的目标层门本身要求 TP=8，`VLLM_SM75_QSA_SELECTED_PAGES_PREFILL` 的分支要求 DCP=1，在 TP4＋DCP2 下本就不触发。
- 护栏：`gpustack/lint-paste-v1.sh` 默认同时校验 8 卡两块（env 64 行、args 29 行）与 TP4 两块（env 53 行、args 28 行），各钉逐字常量表；TP4 块另有取值门（TP=4、DCP=2、seqs=4、batch=4096、threshold=1920、util=0.91、max-model-len=262144、不带 EP）。改块或改护栏须两处一起改，只改一处必红。

### 直接 `docker run`（调试用）

镜像 `ENTRYPOINT` 已含 `panel-sidecar.py … serve`，镜像名后直接给模型路径与参数（不要再写 `python3 -m vllm.entrypoints.cli.main serve`）：

```bash
docker run --rm -d --name vllm-qwen4-tp4 \
  --gpus '"device=0,1,2,3"' --shm-size 32g -p 127.0.0.1:8000:8000 \
  -e VLLM_SM75_OPT=auto \
  -e SM75_FOUR_WAY_PREFILL=1 -e SM75_FP8_WINDOWS=1 \
  -e VLLM_SM75_QSA_FLASHINFER_PREFILL=1 \
  -e NCCL_P2P_LEVEL=SYS -e NCCL_IB_DISABLE=1 -e NCCL_P2P_DISABLE=0 \
  vllm-sm75-gpustack:v0.1.7-cn \
  /path/to/Qwen4-35B-A3B-FP8 \
    --trust-remote-code --dtype=float16 \
    --hf-overrides='{"dtype":"float16","architectures":["Qwen4ExpForConditionalGeneration"]}' \
    --tensor-parallel-size=4 --decode-context-parallel-size=2 \
    --kv-cache-dtype=fp8_e4m3 --block-size=64 --cp-kv-cache-interleave-size=64 \
    --gpu-memory-utilization=0.91 --max-num-seqs=4 \
    --max-num-batched-tokens=4096 --long-prefill-token-threshold=1920 \
    --max-model-len=262144 \
    --engram-config='{"cpu_offload":true,"use_thp":true}' \
    --linear-backend=marlin --moe-backend=marlin \
    --enable-mamba-shared-prefix-checkpoint --enable-hc-sp \
    --scheduler-cls=vllm.v1.core.sched.scheduler_sm75.SM75Scheduler \
    --dcp-comm-backend=a2a \
    --chat-template=/opt/vllm-sm75/templates/qwen38-next-high-compat.jinja \
    --reasoning-parser=qwen3 --async-scheduling \
    --enable-auto-tool-choice --tool-call-parser=qwen3_xml \
    --compilation-config='{"mode":0,"cudagraph_mode":"FULL_AND_PIECEWISE","cudagraph_capture_sizes":[1,2,4,8,16,32]}' \
    --host 0.0.0.0 --port 8000 --served-model-name Qwen4-35B-A3B-FP8
```

（`--shm-size 32g` 与上游启动脚本一致；`--compilation-config` 沿用本仓 8 卡块的 `FULL_AND_PIECEWISE`，上游四卡配置卡用 `FULL_DECODE_ONLY`，二者未在 4 卡对照＝未实测；不传 `--speculative-config`，本仓投产配置不开投机，上游四卡配置卡的 DFlash2-7 投机属上游口径。其余缓存目录/通信 env 照 `env-paste-v1.txt`。）

### 与 8 卡路径差异（速查）

1. 卡数与并行：TP8→TP4；DCP 仍 2；EP：8 卡开 EP8，TP4 保守先不带。
2. 批/阈值/上下文/显存：8192→4096、2048→1920、seqs 8→4、1M→262144、util 0.96→0.91、shm 64g→32g、申报值重算。
3. 优化面：8 卡专有开关在 TP4 不默认开；TP4 打开的是上游三件（`SM75_FOUR_WAY_PREFILL=1`、`SM75_FP8_WINDOWS=1`、`VLLM_SM75_QSA_FLASHINFER_PREFILL=1`，后两者 8 卡块已带）。
4. 完整上游四卡配方（NVFP4 主 KV、DFlash2-7 投机、EP4、`--max-model-len -1` 等）见仓内 `docker/vllm-sm75-beta7/profiles/qwen4-35b-a3b-fp8-tp4-dflash2-256k.json` 与上游 VLLM-SM75 的 `docker/v0.1.8/run.sh`（`SM75_TP=4`）——那是上游镜像口径，不保证在本仓库镜像原样可跑。

### 注意事项

- **四路预填门还有额外条件**：`docker/vllm-sm75-beta7/0010-four-way.patch` 除 TP4、DCP2、`--max-num-batched-tokens=4096`、`max_num_active_reqs == 4` 外，还要求 `enable_chunked_prefill`（0.35 默认开）、调度块大小 `cache_config.block_size == 640` 与 `num_eligible_reqs >= 3`。块大小由模型的 mamba/attention 页对齐推导：本仓 8×T10 实测 `Setting attention block size to 576 tokens`，**4×T10 实测为 1088**（`kv cache group sizes (1088, 1088, 1088, 1088, 4, 2176, 2176)`）——都不是 640，因此 `SM75_FOUR_WAY_PREFILL=1` 不报错、四路共享（`fair_caps`）**不生效**。以启动日志的 `Setting attention block size`／`kv cache group sizes` 为准。
- `block_size % cp_kv_cache_interleave_size == 0`（64 % 64 = 0）与 `tp % dcp == 0`（4 % 2 = 0）；前者在 `docker/vllm-main-sm75/apply_main_sm75.py` 中有 QSA DCP 断言。
- `--max-model-len` 必须在参数块里给出，否则平台会静默注入 8192（见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)）。
- 4 卡 KV 池小（4×16GB）：`262144` 与 1M 上下文不能兼得。4 卡实测（util 0.91、`--max-model-len=262144`）KV 池 410,178 tokens（`kv_cache_max_concurrency=1.56`）——4 并发 × 131,072 超出池容量，会触发抢占/重算（实测 4/4 仍成功，但 TTFT 105–322 s）。`--gpu-memory-utilization`／`--max-model-len` 按显存需求实测重算。
- `--enable-hc-sp` 在上游 v0.1.8 启动脚本里同样带（仓内上游四卡配置卡不带）；本镜像 4 卡实测带该参数正常起服、1c/4c 各档输出正常（未做去掉它的对照）。
- **4 卡实测（2026-12-19，4×T10，7000 MHz 显存）**：本仓镜像＋上述 TP4 成品块，起服约 2 分钟、`/v1/models` 返回 `Qwen4-35B-A3B-FP8`／`max_model_len=262144`、短请求正常、日志无 ERROR/Traceback。直测同尺（temp=1.0/top_p=0.95/seed=7/ignore_eos/stream，output=1024）1c/4c 九档全部完成：1c 预填 512／4096／32768／131072 档 3250／6895／5606／3100 tok/s，ITL 15.22–15.98 ms，输出 62.6–65.7 tok/s；4c 聚合预填 512／4096／32768／65536／131072 档 3332／9455／8192／5580／1641 tok/s（131072 档见上条抢占说明）。单机单次、直测口径，与 8 卡面板读数不可直接比较。

## 许可与归属

推理侧能力全部来自上游项目（vLLM、VLLM-SM75、FlashInfer 等），本仓只做适配与打包；上游文件保持原样、许可声明保留在文件头。详见 [NOTICE](NOTICE) 与 [LICENSE](LICENSE)。