# 四卡（4×T10，TP4）启动路径（SM75 线保留兼容路径）

> 本页从 README「四卡启动路径」节迁出，内容未删。适用：4 张 Tesla T10 16GB（SM75）。本仓实测与主推为 8×T10（TP8＋EP8＋DCP4，见 [engines/sm75.md](../README.md)）；TP4＋DCP2 是上游 VLLM-SM75 的原生四卡口径，本仓作为保留兼容路径提供。下表取值来自仓内随仓的上游四卡配置卡（`sm75/vllm-sm75-beta7/profiles/qwen4-35b-a3b-fp8-tp4-dflash2-256k.json`）与上游 VLLM-SM75 v0.1.8 的启动脚本（`docker/v0.1.8/run.sh`，**不在本仓**，随上游发行提供）；**本仓镜像已在 4×T10 上实测通过**（2026-12-19，docker run 形态；起服约 2 分钟，`/v1/models`、短请求冒烟与 1c/4c 九档均正常；读数见文末「注意事项」）。8 卡粘贴块（`sm75/gpustack/args-paste-v1.txt` / `sm75/gpustack/env-paste-v1.txt`）为 8 卡终态口径（args 30 行 / env 70 行；生产档另带 1 条 `--reasoning-effort-map` 兼容映射）；TP4 两块为 2026-12-19 四卡实测口径（args 28 行 / env 53 行），两者独立。

## 模型行参数（在 8 卡块上只改这些）

仓内已备好 TP4 成品块，可直接整块粘贴：`sm75/gpustack/args-paste-tp4-v1.txt`（28 行）与 `sm75/gpustack/env-paste-tp4-v1.txt`（53 行）；下表即两块相对 8 卡块的全部差异。`bash sm75/gpustack/lint-paste-v1.sh` 现在同时校验 8 卡与 TP4 四块（`--env`／`--args` 仍只换 8 卡夹具），改动任何一块后跑它做结构护栏。

| 项 | 8 卡块（终态配置，现行镜像 `v0.1.7-cn-rebuild-v1-panel-v5`） | TP4 改为 | 依据 |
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

## 模型行环境变量（在 8 卡块上改这几项）

- 新增 `SM75_FOUR_WAY_PREFILL=1`（8 卡块没有；上游四卡配置卡带）。
- 改为 `PSTATE_GPUS=0,1,2,3`（8 卡块是 `0,1,2,3,4,5,6,7`）。
- `GPUSTACK_MODEL_VRAM_CLAIM`／`GPUSTACK_MODEL_RAM_CLAIM`：8 卡块的 `112000000000`／`60000000000` 不适用，须按 4 卡重算。这两项是硬性项，缺了或不按 4 卡重算，平台会让模型一直排队且界面不报错（见 [sm75/gpustack/backend-version-card-v1.md](../gpustack/backend-version-card-v1.md)）。TP4 成品块已换成 4 卡实测重算值：`56155439104`（实测逐卡驻留 13387–13393 MiB/卡，均值 13388.5 × 4 × 1048576；与初版暂估 56000000000 差 +0.28%）与 `50000000000`（容器实测内存 43.67 GiB，按 8 卡块同一余量比例折算；原暂估 30000000000 偏低）。换机器或换卡数请按实测重算。
- 已存在、无需重复添加：`SM75_FP8_WINDOWS=1`（TP4 块；8 卡块为 `0`）、`VLLM_SM75_QSA_FLASHINFER_PREFILL=1`、`SM75_FIT_FP8_PER_SEQ=1`（只在 `--max-model-len -1` 自动拟合时生效，固定 `262144` 时无作用）、`VLLM_SM75_OPT=auto`、`VLLM_SPEC_DECODE=0`（TP4 块；8 卡块为 `1`）、`VLLM_SM75_QSA_CUBLAS_INDEXER=1`。
- 去掉 8 卡专用优化开关（TP4 不默认开；本仓 4 卡实测按此块未开）：`VLLM_SM75_HCSP_SHAPED`、`VLLM_SM75_HC_FUSION`、`VLLM_SM75_HC_FUSION_BM`、`VLLM_SM75_HC_TP`、`VLLM_SM75_LAYERNORM_FUSED`、`VLLM_SM75_QSA_MIXED_PREFILL`、`VLLM_SM75_QSA_PREFILL_LOGITS_GEMM`、`VLLM_SM75_QSA_PREFILL_GEMM_FP16`、`VLLM_SM75_QSA_SELECTED_PAGES_PREFILL`、`VLLM_SM75_QWEN38_HC_GEMV`、`VLLM_SM75_QSA_FP8_MAIN_KV`、`VLLM_SM75_QSA_SHARED_TARGET_SCRATCH`、`VLLM_SM75_DCP_FI_AGRS`、`VLLM_SM75_DIRECT_DCP`、`VLLM_SM75_QSA_ATTN_CUDA`、`VLLM_SM75_QWEN4_DFLASH`、`VLLM_SM75_CONFIG`。其中 `VLLM_SM75_QSA_MIXED_PREFILL` 的目标层门本身要求 TP=8，`VLLM_SM75_QSA_SELECTED_PAGES_PREFILL` 的分支要求 DCP=1，在 TP4＋DCP2 下本就不触发。
- 护栏：`sm75/gpustack/lint-paste-v1.sh` 默认同时校验 8 卡两块（env 70 行、args 30 行）与 TP4 两块（env 53 行、args 28 行），各钉逐字常量表；TP4 块另有取值门（TP=4、DCP=2、seqs=4、batch=4096、threshold=1920、util=0.91、max-model-len=262144、不带 EP）。改块或改护栏须两处一起改，只改一处必红。

## 直接 `docker run`（调试用）

镜像 `ENTRYPOINT` 已含 `panel-sidecar.py … serve`，镜像名后直接给模型路径与参数（不要再写 `python3 -m vllm.entrypoints.cli.main serve`）：

```bash
docker run --rm -d --name vllm-qwen4-tp4 \
  --gpus '"device=0,1,2,3"' --shm-size 32g -p 127.0.0.1:8000:8000 \
  -e VLLM_SM75_OPT=auto \
  -e SM75_FOUR_WAY_PREFILL=1 -e SM75_FP8_WINDOWS=1 \
  -e VLLM_SM75_QSA_FLASHINFER_PREFILL=1 \
  -e NCCL_P2P_LEVEL=SYS -e NCCL_IB_DISABLE=1 -e NCCL_P2P_DISABLE=0 \
  vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5 \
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

## 与 8 卡路径差异（速查）

1. 卡数与并行：TP8→TP4；DCP 4→2；EP：8 卡开 EP8，TP4 保守先不带。
2. 批/阈值/上下文/显存：8192→4096、2048→1920、seqs 4 不变、1M→262144、util 0.96→0.91、KV nvfp4→fp8_e4m3、去掉 DF2 投机、shm 64g→32g、申报值重算。
3. 优化面：8 卡专有开关在 TP4 不默认开；TP4 打开的是上游三件（`SM75_FOUR_WAY_PREFILL=1`、`SM75_FP8_WINDOWS=1`、`VLLM_SM75_QSA_FLASHINFER_PREFILL=1`，后两者 8 卡块已带/FP8_WINDOWS 在 8 卡为 0）。
4. 完整上游四卡配方（NVFP4 主 KV、DFlash2-7 投机、EP4、`--max-model-len -1` 等）见仓内 `sm75/vllm-sm75-beta7/profiles/qwen4-35b-a3b-fp8-tp4-dflash2-256k.json` 与上游 VLLM-SM75 的 `docker/v0.1.8/run.sh`（`SM75_TP=4`）——那是上游镜像口径，不保证在本仓库镜像原样可跑。

## 注意事项

- **四路预填门还有额外条件**：`sm75/vllm-sm75-beta7/0010-four-way.patch` 除 TP4、DCP2、`--max-num-batched-tokens=4096`、`max_num_active_reqs == 4` 外，还要求 `enable_chunked_prefill`（0.35 默认开）、调度块大小 `cache_config.block_size == 640` 与 `num_eligible_reqs >= 3`。块大小由模型的 mamba/attention 页对齐推导：本仓 8×T10 在 12-19 窗口实测 `Setting attention block size to 576 tokens`，**4×T10 实测为 1088**（`kv cache group sizes (1088, 1088, 1088, 1088, 4, 2176, 2176)`）——都不是 640，因此 `SM75_FOUR_WAY_PREFILL=1` 不报错、四路共享（`fair_caps`）**不生效**。以启动日志的 `Setting attention block size`／`kv cache group sizes` 为准。
- `block_size % cp_kv_cache_interleave_size == 0`（64 % 64 = 0）与 `tp % dcp == 0`（4 % 2 = 0）；前者在 `sm75/vllm-main-sm75/apply_main_sm75.py` 中有 QSA DCP 断言。
- `--max-model-len` 必须在参数块里给出，否则平台会静默注入 8192（见 [sm75/gpustack/backend-version-card-v1.md](../gpustack/backend-version-card-v1.md)）。
- 4 卡 KV 池小（4×16GB）：`262144` 与 1M 上下文不能兼得。4 卡实测（util 0.91、`--max-model-len=262144`）KV 池 410,178 tokens（`kv_cache_max_concurrency=1.56`）——4 并发 × 131,072 超出池容量，会触发抢占/重算（实测 4/4 仍成功，但 TTFT 105–322 s）。`--gpu-memory-utilization`／`--max-model-len` 按显存需求实测重算。
- `--enable-hc-sp` 在上游 v0.1.8 启动脚本里同样带（仓内上游四卡配置卡不带）；本镜像 4 卡实测带该参数正常起服、1c/4c 各档输出正常（未做去掉它的对照）。
- **4 卡实测（2026-12-19，4×T10，7000 MHz 显存）**：本仓镜像＋上述 TP4 成品块，起服约 2 分钟、`/v1/models` 返回 `Qwen4-35B-A3B-FP8`／`max_model_len=262144`、短请求正常、日志无 ERROR/Traceback。直测同尺（temp=1.0/top_p=0.95/seed=7/ignore_eos/stream，output=1024）1c/4c 九档全部完成：1c 预填 512／4096／32768／131072 档 3250／6895／5606／3100 tok/s，ITL 15.22–15.98 ms，输出 62.6–65.7 tok/s；4c 聚合预填 512／4096／32768／65536／131072 档 3332／9455／8192／5580／1641 tok/s（131072 档见上条抢占说明）。单机单次、直测口径，与 8 卡面板读数不可直接比较。
