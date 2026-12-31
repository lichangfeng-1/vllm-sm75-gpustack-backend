# 引擎文档 · SM75 vLLM 线（vllm-sm75-gpustack）

SM75（Turing）定制 vLLM 链：官方 `vllm/vllm-openai:v0.35.0` 基座 ＋ 上游 [VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.1.7 构建输入 ＋ 本仓门控优化包与面板层。这是本仓主引擎线，现役验证模型 **Qwen4-35B-A3B-FP8**（35B MoE / A3B 激活）。

## 一、基本盘

| 项 | 值 |
|---|---|
| 镜像 | `vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5`（2026-12-26 真基线重建，上卡 smoke 过：空闲 8 卡 P8/645MHz、请求回 P0/1590MHz；构建入口 `sm75/build-gpustack.py`，链＝官方基座 `vllm/vllm-openai:v0.35.0` → 本仓构建链＋优化层 → post-W12 面板合并层，终态＝官方基座＋至多 2 层 COPY） |
| 后端版本名 | 注册六字段形态见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)；版本名与镜像 tag 对应、带 `-custom` 后缀（历史生产示例 `sm75-qwen4-v017cn-r33df6-custom`） |
| 引擎 | vLLM 0.35（SM75 定制链），入口覆盖含 `panel-sidecar.py`（面板可开关） |
| 推荐硬件 | 8×Tesla T10 16 GiB（TP8＋EP8＋DCP4 终态）；4×T10 兼容路径见 [docs/tp4-4card.md](docs/tp4-4card.md) |
| 主机内存 | `--engram-config` 的 `cpu_offload` 需要约 251 GiB 主机内存硬门 |
| 粘贴块 | args `sm75/gpustack/args-paste-v1.txt`（30 行）· env `sm75/gpustack/env-paste-v1.txt`（70 行）· 护栏 `bash sm75/gpustack/lint-paste-v1.sh` |
| 面板栈 | 独立面板镜像 `sm75-panel:v54`（`sha256:e574058b36db…`，14 层；参考 Size 4,925,378,413 B，Docker 29 containerd 实测可能 4,925,357,933，以 Id 为准），为独立组件（可选；整仓 `panel/` 目录）；本目录 `bake/` 保存其构建期输入快照（v54，见 §八） |
| 探针 | 统一探针薄层 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`（`sha256:886a37e466e6…`，约 2.16 GB；帧顶层 `host` 17 键、`engine.startup` 白名单；间隔钳制 [0.5,4] s；P8 监督器 metrics 读取兼容无 curl 容器；探针源码副本在整仓 `rt/` 目录的 `probe/`（可选），字段见其 `probe/README.md`） |

## 二、启动参数逐项（`args-paste-v1.txt`）

写法硬性：**一行一条、行内不得含空格或制表；JSON 值必须 `--flag={…}` 紧贴等号**（GPUStack 会对每行再 shlex 切一遍，空格形会拆 token 静默降能，见版本卡 §四）。

| 参数 | 含义 | 调整须知 |
|---|---|---|
| `--trust-remote-code` | 加载模型自带建模代码 | 常开 |
| `--hf-overrides={"dtype":"float16","architectures":["Qwen4ExpForConditionalGeneration"]}` | 覆盖 config：fp16 激活＋SM75 链的 Qwen4Exp 架构名 | 与定制链绑定，勿改架构名 |
| `--chat-template=/opt/vllm-sm75/templates/qwen38-next-high-compat.jinja` | 镜像内高兼容模板（思考/工具调用兼容） | 路径在镜像内 |
| `--dtype=float16` | 激活精度 fp16（权重为 FP8 checkpoint） | 不降精度项 |
| `--tensor-parallel-size=8` | TP8 八卡张量并行 | 4 卡改 4（另按 TP4 块全套改） |
| `--enable-expert-parallel` | EP8 专家并行（MoE 路由分摊） | TP4 路径默认不带（未验证） |
| `--gpu-memory-utilization=0.96` | 显存利用水位 | 换卡数/显存实测重调 |
| `--kv-cache-dtype=nvfp4` | NVFP4 KV 缓存（池 3.45×） | 回退档改 `fp8_e4m3`（池 2.43×，`SM75_NVFP4_MAX_LOCAL` 随之无作用） |
| `--engram-config={"cpu_offload":true,"use_thp":true}` | 权重 CPU 卸载＋透明巨页 | 需约 251 GiB 主机内存；内存不足即关 |
| `--block-size=64` | KV 块大小 | 须满足 `block % interleave == 0` |
| `--scheduler-cls=vllm.v1.core.sched.scheduler_sm75.SM75Scheduler` | SM75 定制调度器 | 定制链必需 |
| `--reasoning-parser=qwen3` | 思考内容解析 | — |
| `--async-scheduling` | 调度与执行流水化 | — |
| `--enable-auto-tool-choice` / `--tool-call-parser=qwen3_xml` | 工具调用自动选择／XML 解析 | — |
| `--compilation-config={"mode":0,"cudagraph_mode":"FULL_AND_PIECEWISE","cudagraph_capture_sizes":[1,2,4,8,16,32]}` | 编译模式＋CUDA Graph 捕获尺寸 | FULL_AND_PIECEWISE 较 FULL_DECODE_ONLY 实测 +7%（12-19 窗口） |
| `--max-num-seqs=4` | 并发上限 4 | 四路预填门与长档折中值 |
| `--profiler-config={…}` | torch profiler 输出到 `/tmp/sm75prof` | 仅排障用，可留 |
| `--max-num-batched-tokens=8192` | 预填批 token 上限 | TP4 改 4096（四路门必需） |
| `--long-prefill-token-threshold=2048` ＋ `--long-prefill-token-threshold-adaptive` | 长预填分界＋自适应下限（max(阈值, batch÷并发)） | TP4 口径 1920 |
| `--max-model-len=1048576` | 1M 上下文 | **必须显式给出**，否则平台静默注入 8192；4 卡显存装不下改 262144 |
| `--linear-backend=marlin` / `--moe-backend=marlin` | FP8 权重 Marlin 内核 | — |
| `--enable-mamba-shared-prefix-checkpoint` | GDN/mamba 共享前缀检查点（前缀缓存） | — |
| `--decode-context-parallel-size=4` | DCP4 解码上下文并行（8 卡长档聚合） | 须 `tp % dcp == 0`；TP4 改 2 |
| `--enable-hc-sp` | HC 序列并行 | — |
| `--dcp-comm-backend=a2a` | DCP all-to-all 通信后端 | — |
| `--cp-kv-cache-interleave-size=64` | KV 交错粒度 | 须整除 block-size（现用 64） |
| `--speculative-config={"method":"dflash","model":"/var/lib/gpustack/cache/model_scope/RadixArk/Qwen4-35B-A3B-Dflash2","num_speculative_tokens":7,…}` | DFlash2 n7 投机解码契约值 | **草稿模型绝对路径按你的盘上位置改**；关投机＝删本行＋env `VLLM_SPEC_DECODE=0`＋`VLLM_SM75_QWEN4_DFLASH=0` |

生产档另带 `--reasoning-effort-map={"max":"xhigh","medium":"high"}`（兼容旧客户端 `max`／`medium` 思考等级；新版 SQL 页与工作台已直接发 `xhigh`／`high`／`low` 或走 OFF 路径，不加也可用）。若手工加入，须同步改 `sm75/gpustack/lint-paste-v1.sh` 的 30 行契约与常量表，只改一处必红。

## 三、关键环境变量（`env-paste-v1.txt` 70 行）

> 完整键值以文件为准；本表按功能分组，给出含义／默认／影响／回退。门控包逐项登记的真源是 `sm75/payload/vllm_sm75/manifest.json`。

### 1. 申报与运行形态（硬性项在前）

| 键 | 含义 | 影响／回退 |
|---|---|---|
| `GPUSTACK_MODEL_VRAM_CLAIM=112000000000` | 向平台申报八卡显存驻留 | **不许省**：缺了平台按启发式算超额需求，模型一直排队且界面不报错；换机器按实测重算 |
| `GPUSTACK_MODEL_RAM_CLAIM=60000000000` | 申报主机内存占用 | 同上 |
| `POWER_MODE=pstate` ＋ `PSTATE_GPUS=0,…,7` ＋ `PSTATE_IDLE_TIMEOUT=120` | 面板 P8 降档链：空闲 P8、来活 P0 | 不用面板 P8 置 `SM75_PSTATE_DISABLE=1`；与宿主常驻 pstated 冲突二选一（见注意事项） |
| `TZ=Asia/Shanghai` | 容器时区 | 门禁要求 +0800 |

### 2. 面板与工作台

| 键 | 含义 | 影响／回退 |
|---|---|---|
| `SM75_PANEL_AUTOSTART=1` | sidecar 随引擎拉起面板（1615） | 不要面板＝置 0 并删 `SM75_CONSOLE_*`／`SM75_EXTENSIONS` 组 |
| `SM75_CONSOLE_HOST=0.0.0.0`／`SM75_CONSOLE_PORT=1615`／`SM75_CONSOLE_ROOT=/var/lib/gpustack/panel` | 面板监听与根目录 | 端口取 env（不写死，EADDRINUSE 可改端口） |
| `SM75_EXTENSIONS=panel,harness,benchlocal,speedtest,sql` | 面板扩展组 | 按需删减 |
| `SM75_BENCH_VERIFIERS_MODE=external`＋`SM75_BENCH_VERIFIER_CONFIG_FILE`／`_STATE_DIR` | BenchLocal 校验器外置（CPU-only `-bench` 镜像） | 不用评测可置空 |
| `FIRECRAWL_URL`／`MINERU_URL` | 工作台搜索/文档解析服务地址 | 占位 127.0.0.1 指向你自己的服务；不用置空即可 |

### 3. 缓存目录与离线（构建产物可持久化）

`CUDA_CACHE_PATH`／`FLASHINFER_WORKSPACE_BASE`／`HUMMING_CACHE_DIR`／`TORCHINDUCTOR_CACHE_DIR`／`TORCH_EXTENSIONS_DIR`／`TRITON_CACHE_DIR`／`VLLM_CACHE_ROOT`／`VLLM_FLASHINFER_AUTOTUNE_CACHE_DIR`——统一指到 `/var/lib/gpustack/cache/v017cn/…`，重启免重编译（Triton 内容哈希键；FlashInfer 的 JIT 缓存同样落在 `FLASHINFER_WORKSPACE_BASE/.cache/flashinfer/…` 持久化）。注意：新进程首次进 FlashInfer FA2 DCP 预填路径有 ~590ms 首用成本（**不是编译**，与缓存无关），本镜像链以启动预热覆盖（512 档 TTFT 592→195ms 实测）。`HF_HUB_OFFLINE=1`／`TRANSFORMERS_OFFLINE=1`／`VLLM_USE_MODELSCOPE=false`＝纯离线加载。按你的盘路径整体替换前缀即可。

### 4. 通信与并行

| 键 | 含义 | 默认／回退 |
|---|---|---|
| `NCCL_P2P_LEVEL=SYS`／`NCCL_IB_DISABLE=1`／`NCCL_P2P_DISABLE=0`／`NCCL_DEBUG=WARN` | PCIe P2P 走跨组、禁 IB | 本硬件形态实测口径 |
| `VLLM_DISABLE_PYNCCL=1` | 用 torch NCCL PG 而非 pynccl | PYNCCL 已停用，回退＝置 0（不推荐） |
| `VLLM_ALLREDUCE_USE_FLASHINFER_PCIE_IPC=1` | FlashInfer PCIe-IPC allreduce | 关＝置 0（HC 通信项） |
| `VLLM_SM75_DCP_FI_AGRS=1` | DCP allgather/reducescatter 选择性路由 | 关＝0，逐项回退 |
| `VLLM_SM75_DIRECT_DCP=1` | Direct DCP merge | 关＝0 |
| `VLLM_WORKER_MULTIPROC_METHOD=spawn` | worker 进程方式 | 固定 |

### 5. 优化门控（`VLLM_SM75_*`，逐项独立开关）

`VLLM_SM75_OPT=auto` 是总闸（只开已验证项；`0` 全关＝原基线行为）。单项：`SM75_FP8_WINDOWS=0`（W=0 换 131072 档 +29%，65536 有已知折中）、`SM75_NVFP4_MAX_LOCAL=8192`（NVFP4 KV 预填窗口门：局部长度 >8192 走 WMMA paged，65536 预填 +17%）、`VLLM_SM75_QSA_ATTN_CUDA=1`（WMMA paged 预填）、`VLLM_SM75_QSA_MIXED_PREFILL=1`、`VLLM_SM75_QSA_PREFILL_LOGITS_GEMM=1`＋`VLLM_SM75_QSA_PREFILL_GEMM_FP16=1`（1M GEMM 打分＋fp16 中间体）、`VLLM_SM75_HC_FUSION=1`＋`VLLM_SM75_HC_FUSION_BM=4`（HC 融合 BLOCK_M=4）、`VLLM_SM75_HCSP_SHAPED=1`（HC-SP 形状门）、`VLLM_SM75_LAYERNORM_FUSED=1`（RMSNorm Triton 单核）、`VLLM_SM75_QWEN38_HC_GEMV=1`、`VLLM_SM75_CONFIG={…gemv_m1_plans…}`（5 形状 GEMV M=1 overrides 配置包）、`VLLM_SM75_QSA_CUBLAS_INDEXER=1`、`VLLM_SM75_QSA_FP8_MAIN_KV=1`、`VLLM_SM75_QSA_SHARED_TARGET_SCRATCH=1`、`VLLM_SM75_QSA_SELECTED_PAGES_PREFILL=1`、`VLLM_SM75_QWEN4_DFLASH=1`＋`VLLM_SPEC_DECODE=1`（DF2 投机）、`SM75_FIT_FP8_PER_SEQ=1`、`VLLM_USE_BREAKABLE_CUDAGRAPH=1`、`FLASH_QLA_SM75_*`、`VLLM_SPARSE_INDEXER_MAX_LOGITS_MB=16`、`VLLM_FIREFLY=auto`／`VLLM_FIREFLY_AR=auto`。启用项与开关用法见 `sm75/payload/vllm_sm75/README.md` 与 `sm75/engine/apply_*.py`；任何回归先单关该项。

### 6. 平台侧其它

`VLLM_ENFORCE_STRICT_TOOL_CALLING=1`、`VLLM_FLASHINFER_WORKSPACE_BUFFER_SIZE=134217728`、`OMP_NUM_THREADS=1`、`SAFETENSORS_FAST_GPU=1`、`CUDA_DEVICE_ORDER=PCI_BUS_ID`——固定值，无理由不动。

### 7. 其余 6 键（完整 70 行以 `sm75/gpustack/env-paste-v1.txt` 为准）

`FLASH_QLA_SM75_ALLOW_JIT=0`、`FLASH_QLA_SM75_COLUMN_GROUPS_PER_BLOCK=2`、`SM75_BENCH_VERIFIER_STATE_DIR=/var/lib/gpustack/benchlocal`、`VLLM_SM75_HC_TP=0`、`VLLM_SM75_NEXT_MIXED_TOKEN_BUDGET=0`、`VLLM_SM75_QSA_FLASHINFER_PREFILL=1`——其中 QSA／HC／NEXT 门控属第 5 组，`SM75_BENCH_VERIFIER_STATE_DIR` 属第 2 组 BenchLocal 外置校验器状态目录；键名与取值逐项取自 `sm75/gpustack/env-paste-v1.txt`。

## 四、注意事项

1. **`--max-model-len` 必须显式给**，否则平台注入 8192 静默砍上下文。
2. **申报值两项不许省、换机器必须重算**（§三第 1 组）。
3. **JSON 一律等号紧贴**；从别处抄来的空格形会被拆 token 静默吃掉。
4. **Windows 检出建议 `git -c core.autocrlf=false clone`（二保险）**：仓内 `.gitattributes` 已将 `*.txt` 钉成 `*.txt text eol=lf`；但绕过 git 的取件（zip 下载／手工复制）仍可能带入 CRLF，`core.autocrlf=false` 再加一层保险；贴进表单每行多一个 CR 时护栏响亮失败（直接退 2）。
5. **粘贴块手改后跑 `bash sm75/gpustack/lint-paste-v1.sh`**；改值/增删行要连护栏常量表一起改，只改一处必红——设计如此。
6. **投机收益只在 1c 短档明显（+32% 冒烟，2026-12-22 窗口）**，接受率 ~24%；面板 ITL 按 chunk 计，与无投机行不可直接比较。
7. **P8 链版本敏感**：`libnvidia-api.so.1` 须与宿主驱动版本对齐（面板合并层烘入，构建断言校验；驱动 580.178.04 实测通过，启用宿主级 P-State 时 NVAPI 件须与驱动同版）；容器内 supervisor 与宿主 `pstate-host` 常驻服务同写 P-state，切换前二选一（停宿主 unit 或行 env `SM75_PSTATE_DISABLE=1`）。
8. **外部源构建者自取**：基座 `vllm/vllm-openai:v0.35.0`（36.4 GB）与 node 镜像不随仓提供；离线构建件（harness 0.3.0-rc.4 在 `panel-v54` Release 资产；duckdb 轮子已随仓 `bake/vendor/python/`，pnpm 与 node tar.xz 亦随仓）按 `bake/vendor/README.md` 放置并校验 sha256。境外构建覆盖 node 镜像为官方源（README 构建节有 digest）。
9. **GPUStack 版本**：注册与路由行为在 v2.2.3／v2.3.0／v2.3.1 实测口径（后端注册卡引 v2.2.3 源码行号）。

## 五、性能摘要

8×T10 面板九档（llm_speedtest v3.5，output 1024，1c/4c）：DF2 生产档预填均值 1c 6322.55／4c 6935.18 tok/s、131072 档 6499.65／6564.16；无投机档与 FP8×FP8 回退档各表见 [docs/perf.md](docs/perf.md)。**各读数绑定所在小节配置窗口，换硬件或参数不可直接套用。**

## 六、三档终态与回退面

三档是**配置维度**（args/env 差异），现行统一镜像 `v0.1.7-cn-rebuild-v1-panel-v5`（2026-12-26 真基线重建，`sha256:b3544cbb437a…`，约 38 GB）。下表「模型行名／镜像」列为历史生产窗口（重建前）命名与取值，档间配置差异不变。

| 维度 | 生产（DF2 投机） | 无投机版 | 回退版 |
|---|---|---|---|
| 模型行名（历史示例） | `Qwen4-35B-A3B-FP8-opt-r33df6-df2-ml8192` | `Qwen4-35B-A3B-FP8-opt-r33dcdc3-ml8192` | `Qwen4-35B-A3B-FP8-opt-r33dcdc2` |
| 镜像（历史窗口） | `v0.1.7-cn-r33df6` | `v0.1.7-cn-r33dcdc3` | `v0.1.7-cn-r33dcdc2` |
| 并行 | TP8＋EP8＋DCP4（a2a，interleave 64） | 同左 | 同左 |
| 精度 | FP8 权重 · FP16 激活 · **KV nvfp4** | 同左 | FP8 权重 · **KV fp8_e4m3** |
| 投机 | **DFlash2 n7** | 无（`VLLM_SPEC_DECODE=0`） | 无 |
| KV 池 | 3,613,279 tokens（3.45×，2026-12-24 起服门禁窗口） | 4,562,540（4.35×） | 2,546,055（2.43×） |
| 已知代价 | 面板 ITL 按 chunk 计；投机收益集中短档 | `en_fact` 段 ΔPPL +5.57%；greedy 2/3 与 FP8×FP8 不同（已复核接受）；65536 档已由 ml8192 修复 | KV 池小于 NVFP4 线 |

档间派生（对任意同配置镜像成立，含 rebuild-v1-panel-v5）：生产→无投机＝删 `--speculative-config` 行＋`VLLM_SPEC_DECODE=1→0`（`VLLM_SM75_QWEN4_DFLASH` 一并置 0）；→回退＝再把 `--kv-cache-dtype=nvfp4→fp8_e4m3`。回退面：rebuild 镜像若回归，退历史链 r33df6→r33df5→r33df4→r33df3（推理引擎线不变，九档数据同尺沿用）。

## 七、上游引用

- [fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.1.7（SM75 适配链与补丁输入，Apache-2.0）
- [vllm-project/vLLM](https://github.com/vllm-project/vllm) / 官方镜像 `vllm/vllm-openai:v0.35.0`（基座，Apache-2.0）
- [flashinfer-ai/flashinfer](https://github.com/flashinfer-ai/flashinfer)（PCIe-IPC allreduce，Apache-2.0）；[cookjohn/vllm-turing](https://github.com/cookjohn/vllm-turing)（gdn_tc 内核）；[1CatAI/1Cat-vLLM](https://github.com/1CatAI/1Cat-vLLM)（FlashQLA SM75 vendored，MIT）
- 完整清单与许可见 [NOTICE.md](../NOTICE.md)、[LICENSE](../LICENSE)

## 八、构建配方与 `bake/` 快照（sm75/ 自包含）

- `sm75/` 目录只依赖本目录与仓库根 `NOTICE.md`/`LICENSE`，不依赖其它目录的代码/脚本；文中提及面板/RT 线处为可选纯文本提示（整仓克隆时可见）。
- 构建入口：`python3 sm75/build-gpustack.py --context <空目录>`（仅组装白名单上下文并做 COPY 源核验，输出 `COPY_SOURCES_OK`）；或 `--iidfile <file>` 实际构建（需要本机有 `vllm/vllm-openai:v0.35.0` 基座并核对 `BASE_ID`）。`--context` 为干跑，可用于在任意机器验证配方自包含。
- 路径：`MAIN=sm75/vllm-main-sm75`、`KV=sm75/vllm-sm75-beta7`、`V017=sm75/v0.1.7`；面板构建输入与离线物料取自 `sm75/bake/`（`console/ profiles/ vllm/ extensions/ dsh-seed/ benchlocal-native/ benchlocal-verifiers/ lmcache/ panel-sidecar.py vendor/`），`Dockerfile.gpustack` 的 COPY 相对名不变。
- **`bake/` 是快照（版本 v54）**：与仓库 `panel/` 对应目录同源同版本（sha 一致）。重建 SM75 合并镜像时如需更新面板层，先替换 `bake/` 快照再构建；`bake/` 不参与面板独立部署。
- `sm75/payload/`（门控包 `gdn_tc` 等）、`sm75/engine/`（引擎补丁链）、`sm75/vllm-main-sm75/`、`sm75/vllm-sm75-beta7/`、`sm75/v0.1.7/`（上游 v0.1.7 构建输入三件）均为构建输入。
- `sm75/gpustack/`：GPUStack 后端注册卡、行 args/env 粘贴块与护栏（`lint-paste-v1.sh`）。

## 九、公开拉取镜像清单

| 镜像 / 物料 | tag / 版本 | 大小 | 何时需要 | 公开来源 / 替代 |
|---|---|---|---|---|
| 引擎基座镜像 | `vllm/vllm-openai:v0.35.0`（构建脚本钉定 `BASE_ID`） | 约 36.4 GB | 自建 SM75 合并镜像时 | 公开 Docker Hub；Docker Hub 受限可用镜像源（如 daocloud）按同 digest 拉取 |
| 自建面板层基础镜像 | `docker.m.daocloud.io/library/node:24-bookworm-slim`（或 `node:24-bookworm-slim`） | ~200 MB | 自建 SM75 合并镜像时（`Dockerfile.gpustack` 内的面板层构建） | Docker Hub / daocloud 镜像源 |
| 离线构建物料 | `bake/vendor/{node,pnpm,python}` 已随仓；`harness` 取自 Release `panel-v54` 资产 `vendor-harness-0.3.0-rc.4.tar.gz` | 32 MB / 4.6 MB / 21.7 MB；harness 234 MB | 自建时 | 随仓 + Release 资产（不公开拉） |
| 已构好的合并镜像（推荐直接用） | `vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5`（2026-12-26 真基线重建） | 约 38 GB | 直接部署 SM75 模型行 | 本仓 Release 引擎包资产（不公开 registry）；用已构好镜像时 **0 公开拉取** |
| 探针 overlay 目标镜像 | 任意可叠加的引擎镜像 | — | 仅探针 overlay 模式 | 目标引擎镜像本身 |

> `build-gpustack.py` 还会在构建期做镜像内闸门（`gate-post-build.py`：engine.sha256 封存链、层数 ≤ 2、体积预算等）与 `BUILT` 指纹输出。
