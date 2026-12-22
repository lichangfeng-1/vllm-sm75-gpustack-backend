# vLLM-SM75 × GPUStack 自定义后端

把 SM75 版 vLLM（面向 NVIDIA Turing 老卡优化）接入 GPUStack 自定义后端，让 Tesla T4 / T10 这类 Turing 卡在 GPUStack 里跑大模型。本仓是**纯源码交付仓**：推理能力来自上游 vLLM 与 VLLM-SM75 项目，本仓只做适配、打包与构建配方，不重新分发模型权重。

## 为什么是 GPUStack？为什么是 vLLM？

**为什么单机 8 卡还要上 GPUStack？** 直接起个引擎确实更快上手——跑通只是一天的事，但把它变成可管理、可复现、可回退的服务，才是长期在用的部分。GPUStack 的自定义后端可以直接接管任意 vLLM 定制镜像；建模、启停、路由全链路有 API，AI Agent 得以全程协作——每一步都留痕、可回读、可断言，把误操作引发严重后果的概率压得很低；多配置并存与配置历史回溯让 A/B 调试格外省事；统一路由网关对外始终只暴露一个模型名，底层引擎怎么切、怎么调优，调用方完全无感。本项目调优期间的几十次实验、十几条实验行的起停切换，没有一次是手点出来的。

**为什么用 vLLM？** 35B 的 MoE 要装进 8 张 16GB 的卡，必须靠张量并行/专家并行切分加定制内核才跑得动——vLLM 生态（含面向 Turing 的 SM75 适配链）是当前能同时承载这套并行策略与自定义 kernel 的推理栈，本仓的全部优化也都落在这条链上。

## 你得到什么

- **一条可复现的构建路线**：`docker/gpustack/`——官方 vllm-openai v0.35.0 基座＋SM75 适配＋多层优化＋面板层一体，产出与「实测性能」同款的终态镜像（官方基座＋至多 2 层 COPY；各优化 env 门控、可逐项回退）。
- **GPUStack 自定义后端**：在 GPUStack 模型行里跑 `vllm serve`，支持 8×T10、NVFP4 KV、DFlash2 投机解码（DF2）、prefix caching、expert parallel 等；现役验证模型为 Qwen4-35B-A3B-FP8。
- **一体面板形态**：同一镜像自带控制台、DSH 工作台与 BenchLocal 校验器（`panel-sidecar.py` 按 env 拉起）。
- **门控优化包 `vllm_sm75`**（镜像内 `payload/`）：只新增、不覆盖上游文件；`VLLM_SM75_OPT=auto` 只开已验证项，`0` 全关等于原基线。

## 实测性能（8×Tesla T10）

硬件窗口：8×Tesla T10 16 GB（SM75）· PCIe Gen3 x16 · 无 NVLink · 显存 7000 MHz（超频）· 150 W 功耗墙。**以下读数各绑所在小节的配置窗口，换硬件或参数不可直接套用。**

### 当前生产终态（2026-12-22 起）：FP8 权重 × NVFP4 KV × DFlash2 n7 投机

窗口：模型行 `Qwen4-35B-A3B-FP8-opt-r33df3-df2` · 镜像 `vllm-sm75-gpustack:v0.1.7-cn-r33df3` · TP8＋EP8＋DCP4 · KV `nvfp4` · 投机解码 DFlash2（`dflash`，n7，草稿模型 `Qwen4-35B-A3B-Dflash2`）· max-model-len 1,048,576 · max-num-seqs 4 · 显存 7000 MHz。

- **起服门禁（2026-12-22）**：KV 池 **3,613,279 tokens（3.45×）**；DFlash2 草稿模型与 Eagle3 辅助层（20/24/28/32/36）加载正常；direct DCP merge 命中（max=32 行）；NVFP4 KV 覆盖 10 层；起服 warmup ok=6 fail=0；`Mean acceptance length 2.67`。
- **投机收益冒烟（1 并发 8192 档，单次冒烟仅参考）**：解码段 **~115.6 tok/s**（开 DF2）对 **~87.6 tok/s**（同尺无投机版），**+32%**；token 接受率 **24.3%**（drafts 126 / draft_tokens 882 / accepted 214）。
- **数值一致性**：短答贪心（temperature=0 / top_p=1 / seed）开/关投机输出逐字一致；长输出在 temperature=0 下开/关均存在引擎固有的数值非确定（关投机同样分叉），非投机特有。
- **面板九档（1c/4c 全档，2026-12-22 面板窗口，行 170）**：1c 预填 2759.33（512）→ 7629.59（8192）→ 5994.62（131072）tok/s、输出 98.57–128.36 tok/s；4c 预填 4956.39（512）→ 7686.61（8192）→ 6121.84（131072）tok/s、输出 127.55–250.42 tok/s；九档 9/9 并发成功（全表见下节）。⚠ 面板 ITL 按流式 chunk 计（每 chunk 含投机多 token，与无投机行不可直接比较），每 token 等效 ITL 1c 7.80–10.15 ms／4c 15.99–31.39 ms；排行榜 share_id：1c `aea434aa-0e2b-42b9-bc44-36f9e70b08ac`、4c `eceddd97-4602-4d78-9c87-3c89f00852a5`（链接 `https://gengchaogit.github.io/llm_speedtest/LLM_Speed_Test_v3_Leaderboard.html?id=<share_id>`）。

### DF2 投机版面板九档全表（2026-12-22 窗口，行 170）

窗口：`Qwen4-35B-A3B-FP8-opt-r33df3-df2` · TP8＋EP8＋DCP4 · KV `nvfp4`（池 3,613,279 tokens，3.45×）· **DF2 投机开（dflash n7）** · max-num-seqs 4 · 显存 7000 MHz。面板测速（llm_speedtest v3.5，1d_sweep 九档 512→131072、步进 128×2，output 1024，temp 1，top_p 0.95，timeout 600000 ms；1c concurrency=1、4c concurrency=4）。

**1 并发九档（DF2 投机开）**

| 档 | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 预填 tok/s | 2759.33 | 5064.24 | 6767.55 | 7415.97 | **7629.59** | 7315.09 | 6739.97 | 5842.89 | 5994.62 |
| 输出 tok/s | 113.69 | 116.77 | 128.36 | 117.70 | 114.53 | 112.15 | 98.57 | 103.07 | 99.41 |
| TTFT ms | 188.07 | 205.14 | 305.72 | 555.48 | 1076.74 | 2242.82 | 4864.86 | 11219.50 | 21868.12 |
| ITL mean（chunk）ms | 18.92 | 19.06 | 19.41 | 19.55 | 20.00 | 20.99 | 22.68 | 23.49 | 25.18 |
| 每 token 等效 ITL ms | 8.8 | 8.57 | 7.8 | 8.5 | 8.74 | 8.93 | 10.15 | 9.71 | 10.07 |

**4 并发九档（DF2 投机开）**

| 档 | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 预填 tok/s | 4956.39 | 6545.48 | 7583.64 | 7664.69 | **7686.61** | 7438.46 | 6973.04 | 6040.83 | 6121.84 |
| 输出 tok/s | 250.42 | 240.12 | 225.51 | 205.72 | 204.51 | 168.26 | 155.01 | 141.01 | 127.55 |
| TTFT ms | 359.38 | 524.30 | 892.92 | 1750.52 | 3480.66 | 7343.33 | 16943.65 | 40907.73 | 83375.31 |
| ITL mean（chunk）ms | 36.29 | 36.40 | 37.40 | 38.40 | 39.76 | 42.24 | 46.10 | 49.92 | 55.37 |
| 每 token 等效 ITL ms | 15.99 | 16.68 | 17.76 | 19.46 | 19.58 | 23.8 | 25.84 | 28.39 | 31.39 |

- 1c 全档 outTok 1024；4c 1024/4096/32768 档 EOS 提前（outTok 1015/954/1021），其余 1024。九档 9/9 并发成功。预填均值 1c 6169.92／4c 6779.00；输出均值 1c 111.58／4c 190.90。
- ⚠ **DF2 面板 ITL 口径**：面板「ITL平均」按流式 chunk 计（每 chunk 含投机多 token），与无投机行（逐 token）**不可直接比较**；每 token 等效 ITL＝输出耗时/(outTok−1)，与输出速度自洽。
- 排行榜 share_id：1c `aea434aa-0e2b-42b9-bc44-36f9e70b08ac`（https://gengchaogit.github.io/llm_speedtest/LLM_Speed_Test_v3_Leaderboard.html?id=aea434aa-0e2b-42b9-bc44-36f9e70b08ac）；4c `eceddd97-4602-4d78-9c87-3c89f00852a5`（https://gengchaogit.github.io/llm_speedtest/LLM_Speed_Test_v3_Leaderboard.html?id=eceddd97-4602-4d78-9c87-3c89f00852a5）。

### 无投机版面板九档全表（2026-12-19 窗口，配置 C）

窗口：`Qwen4-35B-A3B-FP8` · TP8＋EP8＋**DCP4** · KV `fp8_e4m3` · **无投机** · max-num-seqs 4 · `SM75_FP8_WINDOWS=0` · 5 形状 GEMV M=1 overrides · max-model-len 1,048,576 · 显存 7000 MHz。面板测速（llm_speedtest，OpenAI 兼容接口、通用混合题库、每路输出 1024 tokens）。

**1 并发九档 预填 tok/s**（ITL 10.85–11.56 ms，输出 86.61–92.23 tok/s）

| 档 | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 预填 tok/s | 2975.6 | 5144.6 | 6749.9 | 7429.5 | 7603.9 | 7210.2 | 6510.2 | 6032.9 | **5454.7** |

**4 并发九档 预填 tok/s**

| 档 | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 预填 tok/s | 4884.6 | 6282.2 | 6704.5 | 6275.8 | 6448.4 | 6313.6 | 6111.0 | 5902.4 | **5424.1** |

- 131072 档：1 并发预填 **5454.7**（TTFT 24.03 s，较 12-15 四合一 31.08 s **−22.7%**、预填 **+29.3%**）；4 并发预填 **5424.1**（TTFT 93.98 s 对 114.23 s，**−17.7%**；预填 **+22.4%**；4 路 Σ 输出 149.07 对 124.50，**+19.7%**）。
- 对比基线为 12-15 四合一窗口同尺读数；65536 档 1c 6032.9（+7.3%），32768 档 6510.2（−4.0%，已知折中：W=0 换 131072 +29%）。

### 演进里程碑（链内对比，非同一时刻）

- **2026-12-05 初次部署**：Qwen4 首个可跑态，1 并发均值输出 **85.5 tok/s**（沿用既有优化链，HC 融合未生效）。
- **2026-12-07 4 并发长档现场**：131072 档 ITL **123.9 ms**、聚合输出仅 **17.0 tok/s**。
- **2026-12-15 四合一**（TP8＋DCP2，KV fp8_e4m3，seqs 8，KV 池 1,326,291）：4 并发 131072 档 TTFT **114.0 s**（基础链 176.5 s，**−35%**）、聚合输出 **124 tok/s**（基础链 92 tok/s，**+35%**）、ITL **21.0 ms（−83%）**；1 并发 86–92 tok/s、预填充峰值约 7.9k tok/s；1M 单请求预填 **848 s**。
- **2026-12-19 配置 C**（DCP4＋EP8，W=0，seqs 4）：见上节九档全表。
- **2026-12-22 终态**：FP8 权重 × NVFP4 KV × DFlash2 n7 投机，KV 池 3.61M tokens（3.45×），1c 8192 冒烟 +32%。

![初次部署：Qwen4 首个可跑态，HC 未生效（1 并发九档）](assets/perf-baseline-1c-20261205.png)
![初次部署发现的问题：4 并发长档现场](assets/perf-baseline-4c-20261207.jpg)
![4 并发九档结果（面板测速，12-15 四合一窗口）](assets/perf-table-4c.png)
![4 并发首字时间对比](assets/perf-4c-ttft.png)
![4 并发输出吞吐对比](assets/perf-4c-decode.png)
![1 并发九档结果（面板测速，12-15 四合一窗口）](assets/perf-table-1c.png)
![1 并发预填充吞吐对比](assets/perf-1c-prefill.png)
![1 并发输出吞吐对比](assets/perf-1c-decode.png)

> 口径：以上图片为 12-15 四合一窗口（TP8＋DCP2）的历史里程碑读数；12-19 与 12-22 的读数以表格文字为准，不混入旧图。四合一对比图为链内里程碑对比（12-14 初版 / 12-15 四合一前 / 12-15 四合一）；初版单请求输出 512 tokens、其余 1024（速度口径可比）。

### 终态配置（在役三档）

| 维度 | 终态生产（DF2 投机） | 无投机版 | 回退版 |
|---|---|---|---|
| 模型行名 | `Qwen4-35B-A3B-FP8-opt-r33df3-df2` | `Qwen4-35B-A3B-FP8-opt-r33dcdc3` | `Qwen4-35B-A3B-FP8-opt-r33dcdc2` |
| 后端版本 | `sm75-qwen4-v017cn-r33df3-custom` | `sm75-qwen4-v017cn-r33dcdc3-custom` | `sm75-qwen4-v017cn-r33dcdc2-custom` |
| 镜像 | `vllm-sm75-gpustack:v0.1.7-cn-r33df3` | `vllm-sm75-gpustack:v0.1.7-cn-r33dcdc3` | `vllm-sm75-gpustack:v0.1.7-cn-r33dcdc2` |
| 引擎 | vLLM 0.35（SM75 定制链） | 同左 | 同左 |
| 并行 | TP8＋EP8＋DCP4（a2a，interleave 64） | 同左 | 同左 |
| 精度 | FP8 权重 · FP16 激活 · **KV nvfp4** | 同左 | FP8 权重 · **KV fp8_e4m3** |
| 投机解码 | **DFlash2 dflash n7**（`--speculative-config`） | 无（`VLLM_SPEC_DECODE=0`） | 无 |
| 上下文与批 | max-model-len 1,048,576 · block 64 · batched 8192 · seqs 4 · 长预填阈值 2048（adaptive） | 同左 | 同左 |
| 显存管理 | gpu-memory-utilization 0.96 · **KV 池 3,613,279 tokens（3.45×）** | KV 池 4,562,540 tokens（4.35×） | KV 池 2,546,055 tokens（2.43×） |
| 已知代价 | 无（DF2 面板九档 1c/4c 已测，见上节；2026-12-22 面板窗口） | 12-22 四档直测窗口：131072 预填 −7%；`en_fact` 段 ΔPPL +5.57%；greedy 2/3 与 FP8×FP8 不同（已签字接受） | 无（FP8×FP8 基准） |

> 表内 KV 池读数取 2026-12-22 起服门禁窗口；无投机版代价读数取 2026-12-22 四档直测窗口（v3 尺，1c/4c × 8192/131072，out 1024）。

**终态配置开关清单（均已验证，env 可逐项回退）**：DCP4＋EP8（`--decode-context-parallel-size=4 --enable-expert-parallel`）／NVFP4 KV（`--kv-cache-dtype=nvfp4`）／DFlash2 n7（`--speculative-config`＋`VLLM_SM75_QWEN4_DFLASH=1`＋`VLLM_SPEC_DECODE=1`）／Direct DCP（`VLLM_SM75_DIRECT_DCP=1`）／FI AG/RS 选择性路由（`VLLM_SM75_DCP_FI_AGRS=1`）／WMMA paged 预填（`VLLM_SM75_QSA_ATTN_CUDA=1`）／起服 warmup（`VLLM_SM75_WARMUP_EXT` 默认开）／HC 融合 BM=4（`VLLM_SM75_HC_FUSION=1`、`VLLM_SM75_HC_FUSION_BM=4`）／HC-SP 形状门／QSA mixed prefill／1M GEMM 打分与 fp16 中间体／5 形状 GEMV M=1 overrides（`VLLM_SM75_CONFIG`）／`SM75_FP8_WINDOWS=0`／seq 4／batch-sharded sampling。

## 优化工作台账

本台账逐项列出全部优化工作：**在役（已采纳）**、**判负（已评估、实测未采纳）**、**候选（未验证/挂账）**。候选编号（如 C09、C11、C4）是本仓的实验索引编号，仅用于对照；同一编号在不同批次出现时以后缀/名称区分（如 C4 Direct DCP 与 C4-512）。实验/镜像代号（如 r27win、r29wlim、r30warm、r31panel-v2、r33…、E3、E4）随镜像 tag 与配置包名出现，仅作版本/配置索引。每条读数标配置窗口；**整组收益不归到单一机制名下**——单项收益以单变量同窗 A/B 为准，无单变量对照的只写整组或组合口径。

### 在役（已采纳）

| 项 | 类型 | 机制 | 前→后读数（配置窗口） | 判据 | 状态 |
|---|---|---|---|---|---|
| QSA FlashInfer 快路径 | 上游适配 | QSA prefill 走 FlashInfer（非 FA2 稠密窗口） | 131072 TTFT 51.6→31.5 s、预填 2541→4156（+63.5%） | 不回归+精度 | 在役 |
| QSA mixed prefill | 上游适配 | 混合批预填改造 | 4c 131072：TTFT 176.46→114.53 s（−35.1%）、预填 2862→4421（+54.5%）、Σ 92.10→120.91（+31.3%） | 同窗 A/B | 在役 |
| GDN_TC 张量核 | 上游适配 | GDN 走 Tensor Core | 2048–131072 档 +2~5% | 不回归 | 在役 |
| RMSNorm Triton 单核 | 上游适配 | 修复 rmsnorm 回退 | decode 全档 +3.1%（`_rms_norm_fwd` 43.2→9.91 ms） | 不回归 | 在役 |
| HC 融合 / BLOCK_M=4 | 本仓定制 | Hyper-Connection 融合 kernel（M≤32） | 4c 输出 +2.7~5.3%、ITL −3.9~−5.2% | 同窗 A/B | 在役 |
| HC-SP 形状门 | 本仓定制 | 预填张量并行形状门（保留） | 关 HC-SP 对照 −10.2% → 保留 | 同窗 A/B | 在役 |
| 1M GEMM 打分 | 本仓定制 | 长上下文打分走 GEMM＋logits fp16 | 12-15 四合一窗口：1M 单请求预填 848 s（未启用该路径时 >20 min，外推）；打分-only +25% / 整函数 +13%（12-15 窗口） | 精度对拍+不回归 | 在役 |
| GEMM fp16 中间体 | 本仓定制 | 预填 GEMM 中间结果 fp16 | 随 1M GEMM 打分同窗；行级 top-k 重合率 mean 99.94% | 精度 | 在役 |
| FI PCIe-IPC 战术缓存（M=1） | 本仓定制 | FlashInfer 调优缓存 M=1 档预置 | 1c 输出全档 +0.71~0.85%、ITL −0.64~−0.82%（≈0.08–0.09 ms/步） | 同窗 A/B | 在役 |
| DCP4（E3） | 配置+适配 | 解码上下文并行 2→4（保 EP） | 4c 131072 TTFT −16~−18%、1c 预填 +28.8%、KV 池 +97.8%；税：4c 稳态 ITL +0.55~0.65% | 同窗 A/B | 在役 |
| W=0（`SM75_FP8_WINDOWS=0`） | 配置 | DCP4 下关闭窗口预填 | DCP4 下 W=1 会让 131072 预填 −16.3%（4522.6 vs 5400.3）→ 关；整组配置 C 131072 1c 5454.7（vs 12-15 四合一 +29.3%） | 同窗 A/B | 在役 |
| 配置包 r27win＋5 形状 overrides | 本仓定制 | 配置包＋GEMV M=1 5 形状 bit-exact overrides | 配置 C 在役：131072 1c 5454.7 / 4c 5424.1 | 门禁+bit-exact | 在役 |
| E4 batch-sharded sampling | 本仓定制 | 批分片采样（profile 自动开） | 4c 稳态 ITL −1.2%（分布分离）、端到端 Σ +0.65%（未达 1% 线，边缘采纳）；门禁 8/8 `Batch-sharded sampling enabled.` | 同窗 A/B | 在役 |
| seq 4 | 配置 | `--max-num-seqs=4`（真实流量并发 ≤4） | Harness 流量分析（12-20）：≤4 并发时与 seq8 等价；>4 突发时单请求 ITL 15.1 vs 18.2 ms、聚合 −20%、KV 池不爆 | 流量分析 | 在役 |
| C09 DCP FI AG/RS 选择性路由 | 本仓定制 | DCP 组 q-gather/LSE/out 的 AG/RS 走 FlashInfer PcieIpc（小包），大包回 NCCL | FI 16–18 µs vs NCCL 77 µs；8c 九档在役复测 p50 −1.36~−4.54%、输出 +0.68~+4.10%、131072 p50 −2.34% | 同窗 A/B+精度 | 在役 |
| r31panel-v2 面板端口健壮性 | 本仓定制 | sidecar 延迟重试＋端口取 env＋旧端点清理 | 修复 `EADDRINUSE` 事故；面板/引擎端口一律取 env | 门禁 | 在役 |
| r30warm 起服 warmup | 本仓定制 | 起服预热 8 个首请求 JIT kernel（含 FA2 DCP 预填与 thinking 路径） | 1c512 冷启首测 ~586–603 ms → **192.41 ms**（v4，判据 ≤230 ms）；1c512 后与 4c131072 后残留 JIT 均 0；4c131072 预填 5453.57 / TTFT 94.20 s（同带） | 同窗 A/B | 在役 |
| C11 WMMA paged 预填 | 本仓定制（适配上游 P1.1 内核） | QSA WMMA paged 预填（只放预填） | 面板 1c/4c 131072 预填 +19~21%；greedy 2/3（p_c 分叉，已知情接受） | 同窗 A/B+精度签字 | 在役 |
| C4 Direct DCP | 本仓定制（适配上游 P1.2 思路） | decode 阶段 DCP partial 合并改单步 fp32 直送 | 面板 1c/4c 九档（out512）ITL −0.19~−2.63%、输出 +0.26~+3.07% | 同窗 A/B | 在役 |
| NVFP4 KV（r33dcdc3） | 配置+适配 | FP8 权重 × NVFP4 KV（每 token 288 B vs 512 B） | KV 池 4,562,540（4.35×，1.79×）；代价：131072 预填 −7%、`en_fact` ΔPPL +5.57%、greedy 2/3（已签字接受） | 精度门+用户签字 | 在役（无投机版） |
| DF2 dflash n7（r33df3） | 本仓定制+配置 | DFlash2 草稿模型 7 token 投机（`--speculative-config`） | 1c 8192 冒烟 ~115.6 vs ~87.6 tok/s（+32%）、接受率 24.3%、Mean acceptance length 2.67、KV 池 3,613,279（3.45×）；面板九档 1c/4c 已测（2026-12-22 面板窗口）：1c 8192 预填 7629.59/输出 114.53、131072 5994.62/99.41；4c 8192 7686.61/204.51、131072 6121.84/127.55（面板 ITL 按 chunk 计） | 门禁+矩阵 | 在役（终态生产） |
| DF2 面板九档（行 170） | 终态生产行实测 | 终态生产行 1c/4c 面板九档（DF2 投机开） | 1c 预填 2759.33→7629.59（8192）→5994.62（131072）、输出 98.57–128.36；4c 预填 4956.39→7686.61→6121.84、输出 127.55–250.42；面板 ITL 按 chunk 计（每 token 等效 1c 7.80–10.15 ms／4c 15.99–31.39 ms） | 面板测速 | 已测（2026-12-22 面板窗口） |

### 判负 / 未采纳（实测无收益或负收益）

| 项 | 机制 | 实测读数（配置窗口） | 判据 | 状态 |
|---|---|---|---|---|
| W=1（DCP4 下） | `SM75_FP8_WINDOWS=1` | 131072 预填 −16.3%（4522.6 vs 5400.3） | 同窗 A/B | 判负 |
| r29wlim 长度门（FP8 窗口长度门变体） | `SM75_FP8_WINDOWS_MAX_LOCAL` | 1c 过（5468.8）；4c 131072 5181.7/5176.7（判据 5325，−4.6%）；greedy p_a 翻转 | 同窗 A/B | 判负 |
| C13 W=1 per-span 解耦 | 预填 per-span 循环解耦 | 1c131072 4550 / 4c131072 4665.59（判据 ≥5325） | 同窗 A/B | 判负 |
| C23 HC 融合 M>32 | `VLLM_SM75_HC_FUSION_MAX_M=1024` | 生效 PASS；4c 131072 4813.26 vs 5453.57（−11.74%）、TTFT 106.8 vs 94.2 s | 同窗 A/B | 判负 |
| C24 FI_AGRS fallback 占多数 | 选择性路由阈值 | fallback 63% | 设计使然 | 结案不改 |
| C14 EP 组 MoE 通信探针 | — | 走 MoE 无集合通信（`MoEPrepareAndFinalizeNoDPEPModular`）；MoE 归约在 tp 组已 FI PCIe-IPC（0.86 ms/步） | 探针 | 不立项 |
| C15 logits all-gather 8c | FI AG vs NCCL | M=1 FI −52%（仅 ~0.4% ITL）；M=4/8 反转 +34%/+27% | 同窗 A/B | 不立项 |
| C19 NCCL 大包旋钮四臂 | BUFFSIZE/MEMCPY/CTAs/P2P_LEVEL | B1 +0.1%；B2 64KB −51.6%；A1 P2P_LEVEL 不设 4.13MB −69.3% → 必须 SYS | 微基准 | 全不立项 |
| C21 PLX 拓扑/hier2 AG/RS | 两级 AG/RS | 对拍 12/12 PASS；4.13MB AG pipe −23.4% / RS −29.1% | 微基准 | 判负 |
| D2 interleave 64→32 | `--cp-kv-cache-interleave-size` | 8 档中性；16384 档 out −15.1%（复测 −24%）、p99 ×1.3 | 同窗 A/B | 判负 |
| C4-512 mixed budget | `VLLM_SM75_NEXT_MIXED_TOKEN_BUDGET=512` | p90 15→163–180 ms、预填 −16.7~−50.1%、Σ −10~−58.6% | 同窗 A/B | 判负 |
| PARAM MAX_SEQ 40960 | 放宽 FI 序列门 | 32768 档预填 −1.29%、TTFT +1.74% | 同窗 A/B | 判负 |
| C05 NCCL_ALGO=Tree | — | NCCL 2.31.2 int8 AllGather 无 Tree 算法 → 起服失败 | 起服门 | 判负 |
| C2a batch 8192→9216 | `--max-num-batched-tokens` | 长档尾部改善但 `/metrics` ITL>0.5s 反升、131072 p90 23.22→693.02 ms | 同窗 A/B | 判撤 |
| C2b threshold 2560 | `--long-prefill-token-threshold` | 32768/65536/131072 p99 +56.3%/+29.5%/+38.3%；聚合输出 −9.6%/−11.1% | 同窗 A/B | 判负 |
| 关 HC-SP | — | −10.2% | 同窗 A/B | 判负（保留 HC-SP） |
| 去 EP（TP8 关 EP） | — | 8c 131072 预填 −2.11%、65536 −2.45%、32768 −2.66%、8192 输出 −16.3% | 同窗 A/B | 判负（保留 EP） |
| LL128 | `NCCL_PROTO=LL128` | 512 +0.34 ms、131072 +0.29 ms 更慢 | 同窗 A/B | 判负 |
| C20 预填通信-计算重叠 | SBO 类 overlap | GEMM 减速 1.358/1.549× | 探针 | 结案不可行 |
| C17/C18 16384 档 8c 异常 | 调度机制态 | 稳定调度形态（非 bug）；4+4 同拍准入为竞态 | 只读复测 | 不做 |
| C06 Direct DCP 原版 | 上游 fp32 merge 原版 | 早期 world2/T=1 判死；后来自研适配（C4）在役 | — | 原版不做 |
| SELPG selected-pages | 预填快路径 | 硬门 `dcp_world_size==1`，DCP4 走不到 | 源码 | 不做 |
| C01 prefix-cache-eviction | — | 收益未证 | — | 不采纳 |
| C03 mixed budget 2048 | — | −2.76% | 同窗 A/B | 判负 |
| C04 fused_fragments（早期评估） | — | 判不做 | — | 不做 |
| NVFP4 权重线（r34nvfp4） | NVFP4 权重 × NVFP4 KV | 8c 131072 预填 +17.3%、输出 +16.3%（vs 同配置 FP8 基线）；math 段 NaN（MarlinExperts fp16 溢出，权重侧）→ humming 后端修 NaN 后 math 段 ΔPPL +15.15%（签字接受）；1c 单请求 decode 固定 +0.56 ms/步；最终终态改走 FP8 权重 × NVFP4 KV | 精度门 | 未采纳为终态 |
| C26 Humming FP8 dense | 上游 FP8 W8A16 dense | 本镜像无 FP8 dense 层 → 零命中（唯一命中面 MoE） | 零卡清点 | 不适用 |

### 候选 / 未验证

| 项 | 机制 | 现状 |
|---|---|---|
| C09b decode WMMA | WMMA 进 decode CUDA Graph | 与 C11 同 `.so`；C3/C5 组合 GPU 验性能持平（UNKNOWN），待二阶段 |
| C3/C5 decode WMMA + fused_fragments | 上游 P1.1 扩展 / P0.5b | 门禁 PASS、性能持平（ITL p50 Δ ≤0.53%）、greedy 2/3 → UNKNOWN，未切 |
| NVFP4 权重线剩余项 | 上游 P0.3（routed output scale）、w13 Stream-K、关 EP 等 | 未进镜像；关 EP 对照 FAIL（131072 预填 −2.11%）；后续按需评估 |
| C22 greedy 首轮翻转 | 4c 131072 后首轮 p_a 翻转 | 基线与实验行同样复现（既存现象），机制未明，挂账 |

### 归属分层（上游通用件 vs 本仓定制）

- **模型与算法**：Qwen4-35B-A3B 权重、QSA（稀疏注意力）算法与 indexer 参数来自模型 checkpoint；DFlash2 草稿模型来自上游发布。QSA 按三层归属：①算法与权重＝模型自带；②运行时实现＝vLLM 0.35 上游原生；③本仓适配层＝QSA FlashInfer 快路径／mixed prefill／WMMA paged 预填等薄层。
- **上游通用件**：vLLM 0.35 引擎（QSA 运行时实现、调度器、`--engram-config`/`--linear-backend`/`--moe-backend` 等参数）、VLLM-SM75 的 SM75 适配补丁（QSA FlashInfer 快路径、GDN_TC、WMMA paged 预填 P1.1、Direct DCP P1.2 思路等）、FlashInfer 的 PcieIpc 通信原语。
- **本仓定制**：`docker/gpustack/` 构建链与门控包 `vllm_sm75`、`VLLM_SM75_*`/`SM75_*` 环境开关（上游 vLLM 无这些键）、配置包与 5 形状 overrides、C09/C4/C11/r30warm/E4 等薄层适配、面板层（控制台/DSH/BenchLocal/LMCache 管理）。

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

以官方 `vllm/vllm-openai:v0.35.0` 为基座（构建脚本钉父镜像 Id，不符即失败），叠加上游 VLLM-SM75 v0.1.7 构建输入（`docker/vllm-main-sm75/`、`docker/vllm-sm75-beta7/`，随仓原文）、TP8 几何门、HC 融合、engine-lite 与门控包；第 10b–10p 步依次叠加构建期优化薄层（运行时优化门控包／配置包绑定／E4 分片采样／FP8 窗口 DCP 门／C09 DCP FI AG/RS／面板端口取 env／r30warm 起服预热／C11 WMMA 预填／decode WMMA＋fused_fragments／C4 Direct DCP／NVFP4 KV 解锁与 MAX_LOCAL 门／DFlash2 深度适配与 interleave 属性）——全部 env 门控、默认关或按配置开启、可逐项回退；面板层同镜像一体（控制台／DSH 工作台／BenchLocal 校验器／LMCache 管理）。**终态镜像＝官方基座＋至多 2 层 COPY**。

```bash
git clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
# 离线构建件两件必需，按 docker/gpustack/vendor/README.md 放置并校验 sha256
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx  # 仅组装白名单上下文（含 COPY 源解析断言）
python3 docker/gpustack/build-gpustack.py --iidfile build.iid      # 组装→构建→构建后门
# 或产出成品 tag：--tag vllm-sm75-gpustack:v0.1.7-cn-r33df3
```

成功标志：日志尾出现 `GATE_SUMMARY fails=0` 与 `BUILT sha256:…`。

**外部源由构建者自取**（不随仓提供）：基座镜像 `vllm/vllm-openai:v0.35.0`（36.4 GB）与 node 镜像（构建期拉取）；两件离线构建件的获取与校验见 `docker/gpustack/vendor/README.md`（harness 包在 Releases 资产里，duckdb 轮子走 PyPI）。

> 网络注意：node 镜像默认指向国内镜像源（`docker.m.daocloud.io`）；**境外环境**请覆盖为官方源——`--build-arg NODE_IMAGE=docker.io/library/node@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54`（digest 已在配方里钉死，内容相同）。

构建后门自动执行：镜像内自校（上游链 seal、SM75 扩展 cubin、面板与 sidecar 在位）、`SM75_VERSION` 回显、追加层数 ≤2、镜像体积 ≤40 GB、父镜像 Id 钉定。

## 起 GPUStack，注册后端版本

server / worker 用官方 `quay.io/gpustack/gpustack:v2.3.1` 镜像起（server 控制面 :8180，worker 挂 GPU）。注册自定义后端版本时填：

- **版本名**：`sm75-qwen4-v017cn-r33df3-custom`（数字形态＋`-custom` 后缀，告诉平台镜像内无 Ray）
- **镜像**：`vllm-sm75-gpustack:v0.1.7-cn-r33df3`（或你 build 出的 tag）
- **入口覆盖**：`python3 /opt/vllm-sm75/panel-sidecar.py python3 -m vllm.entrypoints.cli.main serve`（不设面板开关时行为与留空一致）
- **框架**：CUDA

逐项字段与为什么这样填，见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)。

## 部署模型

在 GPUStack 模型行的「后端参数」与「环境变量」里整块粘贴：

- 参数：`gpustack/args-paste-v1.txt`（30 行；Qwen4-35B-A3B-FP8 · 8×T10 · TP8+EP8+DCP4 · NVFP4 KV · DFlash2 n7 投机 · 1M 上下文实跑配置，去掉部署特定地址/端口/对外名）。一行一条，行内不得含空格或制表；值一律等号形，JSON 值必须 `--flag={…}` 紧贴等号。末行 `--speculative-config` 为 DF2 投机契约值（草稿模型绝对路径按你的盘上位置改）。
- 环境变量：`gpustack/env-paste-v1.txt`（69 行，含面板键）。**`GPUSTACK_MODEL_VRAM_CLAIM`／`GPUSTACK_MODEL_RAM_CLAIM` 两项申报值是硬性项**，没有它们平台按启发式算出超额需求、模型一直排队且界面不报错；换机器按实测重算。
- 调整点：`--max-model-len`／`--gpu-memory-utilization` 按显存与上下文需求改；`--engram-config` 的 `cpu_offload` 需要约 251 GiB 主机内存硬门；DCP4（`--decode-context-parallel-size=4`）为 8 卡长档聚合配置（`tp % dcp == 0`）；要关 DF2 投机时删掉 `--speculative-config` 行并把 `VLLM_SPEC_DECODE`／`VLLM_SM75_QWEN4_DFLASH` 置 0；不要面板时 `SM75_PANEL_AUTOSTART=0` 并删 `SM75_*CONSOLE*`／`SM75_EXTENSIONS` 组；`FIRECRAWL_URL`／`MINERU_URL` 指向你自己的搜索/解析服务（不用置空即可）。
- 与上游语义一致的引擎参数（`--max-num-batched-tokens`、`--compilation-config` 等）以上游 vLLM 0.35 文档为准；本仓定制开关的权威源是 `docker/gpustack/engine/apply_*.py` 与 `docker/gpustack/payload/vllm_sm75/README.md`。

粘贴块改过之后跑 `bash gpustack/lint-paste-v1.sh` 做结构护栏（行形态／键唯一／行数／尾补参数排除／常量表逐字有序等门）。

## 四卡（4×T10，TP4）启动路径（保留兼容路径）

适用：4 张 Tesla T10 16GB（SM75）。本仓实测与主推为 8×T10（TP8＋EP8＋DCP4，见上文）；TP4＋DCP2 是上游 VLLM-SM75 的原生四卡口径，本仓作为保留兼容路径提供。下表取值来自仓内随仓的上游四卡配置卡（`docker/vllm-sm75-beta7/profiles/qwen4-35b-a3b-fp8-tp4-dflash2-256k.json`）与上游 VLLM-SM75 v0.1.8 的启动脚本（`docker/v0.1.8/run.sh`，**不在本仓**，随上游发行提供）；**本仓镜像已在 4×T10 上实测通过**（2026-12-19，docker run 形态；起服约 2 分钟，`/v1/models`、短请求冒烟与 1c/4c 九档均正常；读数见文末「注意事项」）。8 卡粘贴块（`gpustack/args-paste-v1.txt` / `gpustack/env-paste-v1.txt`）为 8 卡终态口径（args 30 行 / env 69 行）；TP4 两块为 2026-12-19 四卡实测口径（args 28 行 / env 53 行），两者独立。

### 模型行参数（在 8 卡块上只改这些）

仓内已备好 TP4 成品块，可直接整块粘贴：`gpustack/args-paste-tp4-v1.txt`（28 行）与 `gpustack/env-paste-tp4-v1.txt`（53 行）；下表即两块相对 8 卡块的全部差异。`bash gpustack/lint-paste-v1.sh` 现在同时校验 8 卡与 TP4 四块（`--env`／`--args` 仍只换 8 卡夹具），改动任何一块后跑它做结构护栏。

| 项 | 8 卡块（r33df3 终态） | TP4 改为 | 依据 |
|---|---|---|---|
| `--tensor-parallel-size` | `8` | `4` | 仓内上游四卡配置卡；上游启动脚本 `SM75_TP=4` |
| `--decode-context-parallel-size` | `4` | `2` | 上游四卡配置卡（`tp % dcp == 0`） |
| `--enable-expert-parallel` | 有 | 删掉（保守默认；本仓 4 卡实测按此块起服通过；上游四卡配置卡不带 EP，上游卡规则默认开 EP4） | 上游四卡配置卡；上游四卡口径 EP4 未在本镜像验证 |
| `--max-num-batched-tokens` | `8192` | `4096` | 上游四卡配置卡；也是四路预填门的必需值（备选 5120 时四路门不生效） |
| `--long-prefill-token-threshold` | `2048` ＋ `--long-prefill-token-threshold-adaptive` | `1920`（4 并发；2 并发 2560，见下条） | 仓内上游四卡配置卡；上游启动脚本四卡一律 1920 |
| `--long-prefill-token-threshold-adaptive` | 有 | 上游四卡配置卡不带该行，建议**删掉**以对齐；若保留，自适应下限 = max(阈值, 4096÷并发)：4 并发 1920、2 并发 2560 时均与原值相等（等价；成品块保留该行，本仓 4 卡实测即按此块跑通） | 上游四卡配置卡不带该行；0.35 语义 max(阈值, batch÷并发) |
| `--max-num-seqs` | `4` | 不变 | 上游四卡配置卡（四路预填门要求 `max_num_active_reqs == 4`） |
| `--max-model-len` | `1048576` | `262144` | 上游四卡配置卡（4 卡显存小） |
| `--gpu-memory-utilization` | `0.96` | `0.91` | 仓内上游四卡配置卡；上游启动脚本同值 |
| `--kv-cache-dtype` | `nvfp4` | `fp8_e4m3` | TP4 块保留 2026-12-19 四卡实测口径（FP8 KV） |
| `--speculative-config` | 有（DF2 dflash n7） | 删掉 | TP4 块不带投机（`VLLM_SPEC_DECODE=0`） |
| 其余行 | 8 卡原值 | 先按 8 卡原样保留 | `--block-size=64`、`--cp-kv-cache-interleave-size=64`、`--enable-hc-sp`、`--dcp-comm-backend=a2a`、`--scheduler-cls=…SM75Scheduler`、`--enable-mamba-shared-prefix-checkpoint`、`--linear-backend=marlin`、`--moe-backend=marlin`、`--engram-config=…`、模板与解析器行；本仓 4 卡实测按此原样保留并起服通过 |

### 模型行环境变量（在 8 卡块上改这几项）

- 新增 `SM75_FOUR_WAY_PREFILL=1`（8 卡块没有；上游四卡配置卡带）。
- 改为 `PSTATE_GPUS=0,1,2,3`（8 卡块是 `0,1,2,3,4,5,6,7`）。
- `GPUSTACK_MODEL_VRAM_CLAIM`／`GPUSTACK_MODEL_RAM_CLAIM`：8 卡块的 `112000000000`／`60000000000` 不适用，须按 4 卡重算。这两项是硬性项，缺了或不按 4 卡重算，平台会让模型一直排队且界面不报错（见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)）。TP4 成品块已换成 4 卡实测重算值：`56155439104`（实测逐卡驻留 13387–13393 MiB/卡，均值 13388.5 × 4 × 1048576；与初版暂估 56000000000 差 +0.28%）与 `50000000000`（容器实测内存 43.67 GiB，按 8 卡块同一余量比例折算；原暂估 30000000000 偏低）。换机器或换卡数请按实测重算。
- 已存在、无需重复添加：`SM75_FP8_WINDOWS=1`（TP4 块；8 卡块为 `0`）、`VLLM_SM75_QSA_FLASHINFER_PREFILL=1`、`SM75_FIT_FP8_PER_SEQ=1`（只在 `--max-model-len -1` 自动拟合时生效，固定 `262144` 时无作用）、`VLLM_SM75_OPT=auto`、`VLLM_SPEC_DECODE=0`（TP4 块；8 卡块为 `1`）、`VLLM_SM75_QSA_CUBLAS_INDEXER=1`。
- 去掉 8 卡专用优化开关（TP4 不默认开；本仓 4 卡实测按此块未开）：`VLLM_SM75_HCSP_SHAPED`、`VLLM_SM75_HC_FUSION`、`VLLM_SM75_HC_FUSION_BM`、`VLLM_SM75_HC_TP`、`VLLM_SM75_LAYERNORM_FUSED`、`VLLM_SM75_QSA_MIXED_PREFILL`、`VLLM_SM75_QSA_PREFILL_LOGITS_GEMM`、`VLLM_SM75_QSA_PREFILL_GEMM_FP16`、`VLLM_SM75_QSA_SELECTED_PAGES_PREFILL`、`VLLM_SM75_QWEN38_HC_GEMV`、`VLLM_SM75_QSA_FP8_MAIN_KV`、`VLLM_SM75_QSA_SHARED_TARGET_SCRATCH`、`VLLM_SM75_DCP_FI_AGRS`、`VLLM_SM75_DIRECT_DCP`、`VLLM_SM75_QSA_ATTN_CUDA`、`VLLM_SM75_QWEN4_DFLASH`、`VLLM_SM75_CONFIG`。其中 `VLLM_SM75_QSA_MIXED_PREFILL` 的目标层门本身要求 TP=8，`VLLM_SM75_QSA_SELECTED_PAGES_PREFILL` 的分支要求 DCP=1，在 TP4＋DCP2 下本就不触发。
- 护栏：`gpustack/lint-paste-v1.sh` 默认同时校验 8 卡两块（env 69 行、args 30 行）与 TP4 两块（env 53 行、args 28 行），各钉逐字常量表；TP4 块另有取值门（TP=4、DCP=2、seqs=4、batch=4096、threshold=1920、util=0.91、max-model-len=262144、不带 EP）。改块或改护栏须两处一起改，只改一处必红。

### 直接 `docker run`（调试用）

镜像 `ENTRYPOINT` 已含 `panel-sidecar.py … serve`，镜像名后直接给模型路径与参数（不要再写 `python3 -m vllm.entrypoints.cli.main serve`）：

```bash
docker run --rm -d --name vllm-qwen4-tp4 \
  --gpus '"device=0,1,2,3"' --shm-size 32g -p 127.0.0.1:8000:8000 \
  -e VLLM_SM75_OPT=auto \
  -e SM75_FOUR_WAY_PREFILL=1 -e SM75_FP8_WINDOWS=1 \
  -e VLLM_SM75_QSA_FLASHINFER_PREFILL=1 \
  -e NCCL_P2P_LEVEL=SYS -e NCCL_IB_DISABLE=1 -e NCCL_P2P_DISABLE=0 \
  vllm-sm75-gpustack:v0.1.7-cn-r33df3 \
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

（`--shm-size 32g` 与上游启动脚本一致；`--compilation-config` 沿用本仓 8 卡块的 `FULL_AND_PIECEWISE`，上游四卡配置卡用 `FULL_DECODE_ONLY`，二者未在 4 卡对照＝未实测；TP4 块不传 `--speculative-config`，投机解码（DFlash2 n7）为 8 卡终态口径，上游四卡配置卡的 DFlash2-7 投机属上游口径。其余缓存目录/通信 env 照 `env-paste-v1.txt`。）

### 与 8 卡路径差异（速查）

1. 卡数与并行：TP8→TP4；DCP 4→2；EP：8 卡开 EP8，TP4 保守先不带。
2. 批/阈值/上下文/显存：8192→4096、2048→1920、seqs 4 不变、1M→262144、util 0.96→0.91、KV nvfp4→fp8_e4m3、去掉 DF2 投机、shm 64g→32g、申报值重算。
3. 优化面：8 卡专有开关在 TP4 不默认开；TP4 打开的是上游三件（`SM75_FOUR_WAY_PREFILL=1`、`SM75_FP8_WINDOWS=1`、`VLLM_SM75_QSA_FLASHINFER_PREFILL=1`，后两者 8 卡块已带/FP8_WINDOWS 在 8 卡为 0）。
4. 完整上游四卡配方（NVFP4 主 KV、DFlash2-7 投机、EP4、`--max-model-len -1` 等）见仓内 `docker/vllm-sm75-beta7/profiles/qwen4-35b-a3b-fp8-tp4-dflash2-256k.json` 与上游 VLLM-SM75 的 `docker/v0.1.8/run.sh`（`SM75_TP=4`）——那是上游镜像口径，不保证在本仓库镜像原样可跑。

### 注意事项

- **四路预填门还有额外条件**：`docker/vllm-sm75-beta7/0010-four-way.patch` 除 TP4、DCP2、`--max-num-batched-tokens=4096`、`max_num_active_reqs == 4` 外，还要求 `enable_chunked_prefill`（0.35 默认开）、调度块大小 `cache_config.block_size == 640` 与 `num_eligible_reqs >= 3`。块大小由模型的 mamba/attention 页对齐推导：本仓 8×T10 在 12-19 窗口实测 `Setting attention block size to 576 tokens`，**4×T10 实测为 1088**（`kv cache group sizes (1088, 1088, 1088, 1088, 4, 2176, 2176)`）——都不是 640，因此 `SM75_FOUR_WAY_PREFILL=1` 不报错、四路共享（`fair_caps`）**不生效**。以启动日志的 `Setting attention block size`／`kv cache group sizes` 为准。
- `block_size % cp_kv_cache_interleave_size == 0`（64 % 64 = 0）与 `tp % dcp == 0`（4 % 2 = 0）；前者在 `docker/vllm-main-sm75/apply_main_sm75.py` 中有 QSA DCP 断言。
- `--max-model-len` 必须在参数块里给出，否则平台会静默注入 8192（见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)）。
- 4 卡 KV 池小（4×16GB）：`262144` 与 1M 上下文不能兼得。4 卡实测（util 0.91、`--max-model-len=262144`）KV 池 410,178 tokens（`kv_cache_max_concurrency=1.56`）——4 并发 × 131,072 超出池容量，会触发抢占/重算（实测 4/4 仍成功，但 TTFT 105–322 s）。`--gpu-memory-utilization`／`--max-model-len` 按显存需求实测重算。
- `--enable-hc-sp` 在上游 v0.1.8 启动脚本里同样带（仓内上游四卡配置卡不带）；本镜像 4 卡实测带该参数正常起服、1c/4c 各档输出正常（未做去掉它的对照）。
- **4 卡实测（2026-12-19，4×T10，7000 MHz 显存）**：本仓镜像＋上述 TP4 成品块，起服约 2 分钟、`/v1/models` 返回 `Qwen4-35B-A3B-FP8`／`max_model_len=262144`、短请求正常、日志无 ERROR/Traceback。直测同尺（temp=1.0/top_p=0.95/seed=7/ignore_eos/stream，output=1024）1c/4c 九档全部完成：1c 预填 512／4096／32768／131072 档 3250／6895／5606／3100 tok/s，ITL 15.22–15.98 ms，输出 62.6–65.7 tok/s；4c 聚合预填 512／4096／32768／65536／131072 档 3332／9455／8192／5580／1641 tok/s（131072 档见上条抢占说明）。单机单次、直测口径，与 8 卡面板读数不可直接比较。

## 许可与归属

推理侧能力全部来自上游项目（vLLM、VLLM-SM75、FlashInfer 等），本仓只做适配与打包；上游文件保持原样、许可声明保留在文件头。详见 [NOTICE](NOTICE) 与 [LICENSE](LICENSE)。