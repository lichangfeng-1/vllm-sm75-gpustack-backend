# 0.34 后端参数与环境变量 · 逐项说明

本文逐条解释 `gpustack/args-034-example-v1.txt`（后端参数）与 `gpustack/env-paste-v1.txt`／`env-paste-panel-v1.txt`／`env-paste-cache-v1.txt`（环境变量）里每一项的**作用、取值依据、改动代价**。粘贴块本身只给「填什么」，本文给「为什么填这个、动了会怎样」。

> 通用写法规矩（所有块共用）：一行一条；行内任何位置不得含空格或制表；值一律等号形，JSON 值必须 `--flag={…}` 紧贴等号（空格形会被平台 shlex 拆成两个 token、JSON 值当场坏且不报错）。改完跑 `bash gpustack/lint-paste-v1.sh` 做结构护栏。

## 〇、参数全集去哪查（本文只覆盖示例块用到的项）

本文逐条解释的是**示例块里出现**的参数。引擎实际认的参数远多于这些——你要手动加一个块里没有的参数时，按下面查：

- **权威源（上游通用参数）**：0.34 引擎的参数定义在 `vllm/engine/arg_utils.py`（上游 vLLM 0.34.0 原版，约 276 个 `add_argument`）。本仓不逐个抄录（抄不完、且随上游版本变易过期）。两个快捷查法：
  - 容器内跑 `vllm serve --help`（或 `python3 -m vllm.entrypoints.cli.main serve --help`）列全当前引擎认的参数与默认值；
  - 读 tarball 内的 `vllm-0.34.0/vllm/engine/arg_utils.py`（`tar xzf vllm-0.34.0.tar.gz vllm-0.34.0/vllm/engine/arg_utils.py`）。
- **本仓定制面（上游没有、本仓加的）**：分**命令行参数**与**环境变量开关**两类，见下面两张表。这些上游文档查不到，只能看本仓。
- **本仓改过的上游参数**：`docker/patch-series-v8/base/engine__arg_utils.py`（上游原版快照）与 `docker/patch-series-v8/ours/engine__arg_utils.py`（改后版）的 diff 即本仓对参数层的全部改动；本仓对 arg_utils 的命令行定制集中在 auto-sleep 5 个参数（表一）。

> 注意：`--gdn-prefill-backend`、`--scheduler-cls`、`--engram-config`、`--linear-backend`、`--moe-backend`、`--long-prefill-token-threshold` 等**是 0.34 上游自带参数**（在原版 tarball 里就有），不是本仓定制；它们的作用与取值见上游 vLLM 0.34 文档或 `arg_utils.py` 的 help 串。本文§一也给了本仓推荐取值。

### 表一 · 本仓定制的命令行参数（上游 0.34 原版没有）

权威源＝`docker/patch-series-v8/ours/engine__arg_utils.py`（改后版）。本仓对参数层的定制只有 auto-sleep 一族：

| 参数 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `--auto-sleep-idle-timeout` | 空闲多少分钟后引擎自动休眠；`0` 关闭 | 按你的空闲策略；**需同时开 `--enable-sleep-mode`** | 设了却不 enable sleep mode 会报错；值过小频繁休眠唤醒 overhead |
| `--auto-sleep-offload-target` | 休眠时权重去向：`cpu`（pinned 内存，唤醒快）／`reload`（丢弃重读）／`exit`（退进程）／`disk`（存盘原位恢复） | `cpu` 要主机内存够；`disk` 要持久盘 | `cpu` 内存不足被 OOM；`reload` 唤醒慢；`disk` 需配 disk-path |
| `--auto-sleep-reload-path` | `reload` 档唤醒时重读权重的检查点路径 | 默认模型路径 | 指错路径唤醒失败 |
| `--auto-sleep-page-cache-keep-interval` | `reload` 档休眠期间每隔多少秒重暖 page cache（让唤醒读快） | 默认 600 s；`0` 关后台保持器 | 间隔过小占 IO；过大唤醒读慢 |
| `--auto-sleep-disk-path` | `disk` 档每 worker 运行时快照的**绝对**磁盘目录 | 用持久 bind mount，**不要 tmpfs／`/dev/shm`** | 不设或非绝对路径报错；放 tmpfs 重启丢 |

### 表二 · 本仓定制的环境变量开关（上游 0.34 原版没有）

这是手动调参真正要查的一张表。两个权威源：

- **Firefly 族／兼容件／auto-sleep env／EP 加载**：`docker/patch-series-v8/ours/envs_sm75.py`（本仓对上游 `vllm/envs.py` 的纯增量注入模块；上游原版 envs.py 里 `VLLM_SM75_`/`SM75_` 命中＝0，下列开关全属本仓）。
- **门控优化包**：`vllm_sm75/`（`VLLM_SM75_OPT` 总开关＋`manifest.json` 12 项登记＋逐项 `VLLM_SM75_<ITEM>` 开关；机制见 `vllm_sm75/README.md` 与 `registry.py`）。

**总开关与门控包**

| 变量 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `VLLM_SM75_OPT` | 门控优化包总开关 | `auto` 只开已验证项（`gemv_m1`、`gdn_tc`）；`0` 全关等价上游基线；`1` 全开 | `auto` 最稳；`1` 会加载未充分验证项 |
| `VLLM_SM75_GDN_TC`／`VLLM_SM75_GDN_TC_WU` | gdn_tc 项开关／其子选项 | 默认随总开关；**需 `--gdn-prefill-backend=triton` 才被调用** | 见 `vllm_sm75/README.md` |
| `VLLM_SM75_<ITEM>`（逐项） | 门控包单项开关（`GEMV_M1`、`HC_FUSION`、`HC_TP`、`QSA_*` 等，名见 manifest） | 默认 off；逐项覆盖总开关 | 单项关＝回退该项行为 |

**Firefly 族（SM75 prefill/通信加速）**

| 变量 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `VLLM_FIREFLY` | Firefly prefill 加速总开关 | 默认关（`0`）；`1`/`auto`＝开（int4 走 int8 加速） | 开＝改权重反量化路径；fp8 不走此开关 |
| `VLLM_FIREFLY_MIN_M` | 大于多少 M 才走 int8 反量化 | 默认 1024（T10 crossover M≈854） | 调低小 batch 也走 int8、可能更慢 |
| `VLLM_FIREFLY_DEQUANT_MODEL` | int8 反量化量化步 | `def`（默认，逐 bit 一致）／`fast`（乘倒数，省 ~30%、off-by-one ≤0.06%） | `fast` 有微小精度差 |
| `VLLM_FIREFLY_AR` | fp8 allreduce（FireflyAllReduce） | **默认关（fail-closed）**；仅 `1`/`on`/`true`/`yes`/`fp8` 开 | 用户红线：fp8 集合通信永不默认启用 |
| `VLLM_FIREFLY_AR_MIN_SIZE` | 大于多少字节才走 firefly AR | 默认 1 MiB；decode 小消息回退 NCCL | 调低小消息也走 firefly、固定开销可能更慢 |
| `VLLM_FIREFLY_AR_BACKEND` | AR 传输 backend | `auto`（默认，有 P2P 选 P2P、无则 SHM）／`p2p`／`shm` | T10 无 P2P 实际走 SHM |
| `VLLM_FIREFLY_AR_PIPE` | SHM 分块全双工流水线 | 默认关；仅 2-GPU SHM 全双工链有意义 | 多卡组无意义 |
| `VLLM_FIREFLY_DIRECT` | 0.32 生态名总门 | 默认跟随 `VLLM_FIREFLY`；显式覆盖优先 | 与 0.32 包同名列兼容 |
| `VLLM_FIREFLY_NVFP4`／`VLLM_FIREFLY_IDEC_NVFP4` | NVFP4 权重 firefly prefill／decode | 默认关；IDEc 需先开 NVFP4 | 改权重布局，默认与基线逐字节等价 |
| `VLLM_FIREFLY_IDEC`／`VLLM_FIREFLY_IDEC_MAX_M` | int4 decode 自研 GEMV／batch 上限 | 默认关；MAX_M 仅 1..8 有效（默认 8） | 改 load 期权重布局 |
| `VLLM_FIREFLY_SKILLET`／`VLLM_FIREFLY_SKILLET_SPK` | NVFP4 decode Skillet GEMM／split-K 因子 | 默认关；SPK 仅 2/4/8/16（默认 8） | 独享快照 |
| `VLLM_FIREFLY_TQ` | TurboQuant KV prefill 快路径 | 默认关（本镜像按兼容件默认关翻转） | 开＝换 attention 后端 |

**兼容件与杂项**

| 变量 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `VLLM_SM75_EXL3` | EXL3 在线解码量化法注册 | 默认关；仅加载 EXL3 模型需要 | 无关模型不需要 |
| `VLLM_SM75_ULTRAQUANT` | UltraQuant 4bit KV | 默认关；关时 `--kv-cache-dtype ultraquant_4bit` 显式报错（fail-closed） | 开＝换 KV 量化格式 |
| `VLLM_SM75_DFLASH2_OPT` | DFlash2 0.32 改进 | 默认关 | 开＝换投机解码核 |
| `VLLM_MONITOR` | 单文件 HTML 监控页 | 默认开；`0`/`off` 关 HTML（控制 API 保留） | 关＝`/monitor` 不挂页 |
| `VLLM_CUSTOM_ALLREDUCE_GRAPH_INPUT_MODE` | custom allreduce 在 cuda graph capture 时的图输入策略 | `auto`（默认）／`registered`／`staging` | sm75 图私有大 buffer 无法经 CUDA IPC 导出，piecewise/prefill 回退 staging |
| `VLLM_AUTO_SLEEP_*`（四个 env） | auto-sleep 的 env 侧（由表一 CLI flag 填入 engine-core 进程消费） | 见表一 | 见表一 |
| `VLLM_SM75_EP_SHARDED_LOAD` | 按 rank 只读自己那组权重文件（启动加速） | 默认 `0`＝走上游加载；`1`＝开 | 任何不匹配自动回退原路径并打 warning |
| `VLLM_SM75_EP_SHARD_ROOT` | 离线重排产物根目录 | 默认 `~/flashnext-ep8-shards` | 仅 `EP_SHARDED_LOAD=1` 时用 |

## 一、后端参数（`args-034-example-v1.txt`）

示例对应 Qwen4-35B-A3B-FP8 · 8×T10 · TP8+EP8。换模型／换卡数／换显存时按各项「取值依据」调整。

### 模型与精度

| 参数 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `--trust-remote-code` | 允许加载模型仓库里的自定义建模代码 | Qwen4 系需要 | 关掉会拒绝加载该模型 |
| `--hf-overrides={"dtype":"float16","architectures":[…]}` | 覆盖 HF config 的精度与架构名 | 与模型权重的量化/架构匹配 | 写错架构名引擎起不来 |
| `--dtype=float16` | 激活计算精度 | T10 无 bf16 加速，fp16 是稳妥档 | 改 fp8/bf16 在 T10 上无收益或降精度 |

### 并行与显存

| 参数 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `--tensor-parallel-size=8` | 张量并行切到 8 卡 | 等于你的卡数（8×T10） | 与卡数不符起不来或浪费卡 |
| `--enable-expert-parallel` | MoE 专家并行（EP） | Qwen4-35B-A3B 是 MoE，EP 摊薄专家权重 | 非 MoE 模型不需要 |
| `--gpu-memory-utilization=0.92` | 引擎可用显存占比 | 留 8% 给 KV 之外的缓冲；T10 16 GiB/卡余量薄 | 调高易 OOM，调低 KV 容量变小 |
| `--kv-cache-dtype=fp8_e4m3` | KV cache 用 fp8 | 省一半 KV 显存，换更大上下文 | 精度略降；对精度敏感任务需 A/B |
| `--kv-cache-memory-bytes=…` | 显式钉 KV cache 字节数 | 按「上下文长度 × 每 token KV 字节」算；示例值对应大上下文档 | 给大了 OOM，给小了上下文被截 |
| `--max-model-len=…` | 最大上下文长度 | 受 KV 预算与显存墙约束；示例为 1M 愿景档，实用档按显存压 | 超过显存墙预填 OOM；写太小平台会静默注入 8192 |
| `--enable-prefix-caching` | 前缀缓存（复用公共前缀 KV） | 多请求共享前缀时省预填 | 几乎无代价，建议常开 |

### 调度与批

| 参数 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `--block-size=16` | KV 块大小 | 与调度器/内核匹配 | 改值需与 block 相关内核一致 |
| `--scheduler-cls=…SM75Scheduler` | 用 SM75 定制调度器 | 本仓适配层提供 | 换回默认调度器丢定制行为 |
| `--max-num-seqs=8` | 最大并发序列数 | 单流为主，8 是上限档 | 调大 KV 压力升、易 OOM |
| `--max-num-batched-tokens=…` | 单批最大 token 数 | 预填吞吐与显存的折中 | 调大预填快但显存升 |
| `--long-prefill-token-threshold=…` ＋ `-adaptive` | 长预填分流阈值（自适应） | 长输入走分块预填，护显存 | 阈值过低短输入也被分块、 overhead 升 |
| `--async-scheduling` | 异步调度 | 隐藏调度开销 | 一般无代价 |

### 推理能力

| 参数 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `--reasoning-parser=qwen3` | 解析思考/推理段 | Qwen4 系思考输出格式 | 换模型要换 parser |
| `--enable-auto-tool-choice` ＋ `--tool-call-parser=qwen3_xml` | 工具调用与解析器 | 模型的工具调用格式 | 与模型不匹配工具调用失效 |
| `--compilation-config={…}` | 编译/cudagraph 模式 | mode 0 ＋ FULL_AND_PIECEWISE 是验证档 | 改 capture sizes/模式影响首编时间与图覆盖 |
| `--engram-config={"cpu_offload":true,"use_thp":true}` | Engram/PLE 表卸载到 CPU | 表权重过大放不进显存；**需主机内存 ≥ 约 251 GiB 硬门** | 内存不足加载阶段被 OOM killer 杀；use_thp 需主机支持大页 |

### 后端内核选择

| 参数 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `--linear-backend=marlin` ＋ `--moe-backend=marlin` | 线性层/MoE 用 Marlin 内核 | T10 上的高效内核档 | 换后端需内核支持且 A/B 验证 |

### 门控包联动（gdn_tc）

示例默认 `--gdn-prefill-backend` 未显式写出时走 flashqla_sm75 路线。门控包 `vllm_sm75` 的 `gdn_tc`（张量核 GDN chunk 预填）**需 `--gdn-prefill-backend=triton` 才生效**；两条预填后端二选一，不要同时开。详见 `vllm_sm75/README.md`。

## 二、环境变量 · 推理与通信（`env-paste-v1.txt`）

| 变量 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `NCCL_P2P_LEVEL=SYS` | NCCL P2P 层级 | 八卡 PCIe 直连 allreduce 需要 | 调低丢 PCIe-IPC 加速 |
| `NCCL_P2P_DISABLE=0` | 不禁用 P2P | 配合上一项 | 置 1 关 P2P、allreduce 变慢 |
| `NCCL_IB_DISABLE=1` | 禁 InfiniBand | 本机无 IB | 有 IB 的机器可改 0 |
| `NCCL_DEBUG=WARN` | NCCL 日志级别 | 排障用 WARN，日常够 | DEBUG 日志量大 |
| `VLLM_USE_MODELSCOPE=false` | 不走 ModelScope 下载 | 离线/自建源场景 | 置 true 会走 ModelScope |
| `HF_HUB_OFFLINE=1` ＋ `TRANSFORMERS_OFFLINE=1` | HF/Transformers 离线 | 权重本地已有，禁在线拉 | 置 0 会尝试联网、内网卡住 |
| `VLLM_FIREFLY=auto` | Firefly FP8 all-reduce 开关 | auto 由引擎判定 | 关它（=0）是基线配置变更、非门控开关 |
| `OMP_NUM_THREADS=1` | OpenMP 线程数 | 多 worker 下防线程超订 | 调大 CPU 争用 |
| `VLLM_WORKER_MULTIPROC_METHOD=spawn` | 多进程启动方式 | spawn 比 fork 安全（CUDA） | fork 可能 CUDA 初始化冲突 |
| `VLLM_USE_BREAKABLE_CUDAGRAPH=1` | 可中断 cudagraph | 配合调度 | 一般无代价 |
| `VLLM_FLASHINFER_WORKSPACE_BUFFER_SIZE=…` | FlashInfer 工作缓冲 | 按预填块大小 | 给小预填受限，给大占显存 |
| `VLLM_SPARSE_INDEXER_MAX_LOGITS_MB=…` | 稀疏索引器 logits 上限 | QSA 索引器显存护栏 | 调大占显存 |
| `VLLM_SM75_QWEN38_HC_GEMV=1` | 门控包 GEMV 项 | 已验证项 | 见 `vllm_sm75/README.md` |
| `VLLM_SM75_QSA_*`（五个） | 门控包 QSA 系列项（FlashInfer 预填/共享 scratch/fp8 主 KV/cuBLAS 索引器/选页预填/混合预填） | 上游 QSA 在 SM75 上的启用开关 | 逐项关＝回退对应 QSA 行为 |
| `VLLM_ALLREDUCE_USE_FLASHINFER_PCIE_IPC=1` | all-reduce 走 FlashInfer PCIe-IPC | 八卡 PCIe 直连 | 关＝回退 NCCL 默认路径 |
| `VLLM_ENFORCE_STRICT_TOOL_CALLING=1` | 严格工具调用 | 防工具调用格式漂移 | 一般无代价 |
| `TZ=Asia/Shanghai` | 时区 | 与部署地一致 | 日志/时间戳随 TZ 变 |
| `GPUSTACK_MODEL_RUNTIME_SHM_SIZE_GIB=64` | 容器 shm 大小 | 多进程/NCCL 需大 shm | 给小 shm 不足报错 |
| `GPUSTACK_MODEL_VRAM_CLAIM=…` | **硬性项**：向平台申报显存需求 | 按八卡可分配显存实测算；**没有它平台按启发式算出超额需求、模型一直排队且界面不报错** | 换机器/换卡必须按实测重算 |

## 三、环境变量 · 面板/工作台（`env-paste-panel-v1.txt`）

要面板／工作台／校验器时**追加**这一块（与推理块叠加，不互斥）。

| 变量 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `SM75_PANEL_AUTOSTART=1` | 起模型时顺带拉面板到后台 | 入口覆盖的包装读它 | 不设＝面板不自动起（行为同留空入口） |
| `SM75_CONSOLE_HOST=0.0.0.0` | 面板监听地址 | 局域网访问需 0.0.0.0 | 仅本机用可改 127.0.0.1 |
| `SM75_CONSOLE_ROOT=…` | 面板持久卷根 | 指向挂载卷，重启不丢配置 | 改路径需同步挂载 |
| `SM75_CONSOLE_PORT=1615` | 面板端口 | 默认 1615 | 改端口需放行防火墙 |
| `SM75_EXTENSIONS=panel,harness,benchlocal,speedtest,sql` | 启用扩展集 | 按需要的能力勾选 | 减项＝对应页面/校验器不可用 |
| `SM75_BENCH_VERIFIERS_MODE=external` ＋ `…_CONFIG_FILE` ＋ `…_STATE_DIR` | BenchLocal 校验器外部模式与配置/状态路径 | external 模式读外部 env 与状态目录 | 改模式需同步配置 |

## 四、环境变量 · 缓存分离（`env-paste-cache-v1.txt`）

把各类编译/下载缓存指到持久卷，**模型与编译缓存分离**、重启不重编。

| 变量 | 作用 |
|---|---|
| `FLASHINFER_WORKSPACE_BASE` | FlashInfer 工作区 |
| `HUMMING_CACHE_DIR` | Humming 内核缓存 |
| `CUDA_CACHE_PATH` | CUDA JIT 缓存 |
| `TRITON_CACHE_DIR` | Triton 缓存 |
| `TORCHINDUCTOR_CACHE_DIR` | TorchInductor 缓存 |
| `TORCH_EXTENSIONS_DIR` | PyTorch 扩展缓存 |

> 取值依据：全部指向持久卷下的子目录，避免容器重建即丢、重复编译。换挂载盘时同步改路径。

## 五、现网在役行（82）实跑增补项

上面的粘贴块是「去部署特定值」的干净示例。现网在役行在此之上还有一批实跑项，分两类列出，供你按需取用（**不整块照抄**——含部署特定地址与调试件）。

### 对一般部署有通用价值的项（可考虑加进你的块）

| 变量 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `VLLM_DISABLE_PYNCCL=1` | 禁 vLLM 内置 pynccl 通信后端 | 与 FlashInfer PCIe-IPC allreduce 路线配套，避免双后端争用 | 关＝回退 pynccl，需重验 allreduce 路径 |
| `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` | PyTorch CUDA 分配器用可扩展段 | 减少显存碎片，长上下文/大 KV 下更稳 | 一般无代价；极旧驱动可能不支持 |
| `SAFETENSORS_FAST_GPU=1` | safetensors 加载走快速 GPU 路径 | 加快权重加载 | 一般无代价 |
| `CUDA_DEVICE_ORDER=PCI_BUS_ID` | 按 PCI 总线序枚举 GPU | 多卡时卡序稳定，避免 TP 映射漂移 | 一般无代价 |
| `VLLM_FIREFLY_AR=auto` | Firefly all-reduce 自动档 | 与 `VLLM_FIREFLY=auto` 配套 | 见 `vllm_sm75/README.md` 与基线配置变更说明 |
| `VLLM_SM75_OPT=auto` | 门控优化包总开关 | `auto` 只开已验证项；`0` 全关等价基线 | 见 `vllm_sm75/README.md` |
| `GPUSTACK_MODEL_RAM_CLAIM=…` | 向平台申报主机内存需求 | 与 `cpu_offload` 的表权重体量匹配 | 申报不足平台可能不调度 |

### 部署特定／调试项（**不要**照抄进通用块）

- **插件后端地址**：`FIRECRAWL_URL`／`MINERU_URL`／`SEARXNG_URL`／`FIRECRAWL_API_KEY`——指向你自己的 Firecrawl/MinerU/SearXNG 实例，仓里走配置化注入（见 `dsh-seed/README-插件配置.md`），不烘进镜像。
- **面板/校验器**：`SM75_*` 一整块已在 `env-paste-panel-v1.txt`，按需叠加。
- **缓存路径**：现网把各类 `*_CACHE_DIR` 指到持久卷的模型专属子目录；通用占位见 `env-paste-cache-v1.txt`，换盘时同步改。
- **内核补丁/预编扩展**：`Q4PATCH`、`FLASH_QLA_SM75_*`、`PYTHONPATH` 指向预编扩展目录——属现网特定内核装载方式，随镜像构建配置走，不宜写进通用环境变量块。
- **功耗/P-State**：`POWER_MODE`、`PSTATE_GPUS`、`PSTATE_IDLE_TIMEOUT`——现网功耗管理件，详见 §六。
- **调试件**：`--profiler-config`（torch profiler 到临时目录）、`SM75_BENCH_VERIFIER_KEY`（校验器密钥）——仅排障/验收时用，**不进通用块、不进对外分享**。

## 六、功耗管理：P-State 与 auto-sleep 是两条机制（别混）

空闲时让 GPU 省电有**两条独立路径**，原理、恢复速度、显存占用都不同。先分清你要哪条：

### 路径 A · GPU P-State（硬件降频，权重留显存）

- **开关**：模型行 env `POWER_MODE=pstate`（＋`PSTATE_GPUS` 指定哪几张卡、`PSTATE_IDLE_TIMEOUT` 空闲秒数；面板「运行配置」的 power 段会填这三项）。
- **机制**：`POWER_MODE=pstate` 时容器入口改走 `pstate-entrypoint.sh`，它后台拉起 `pstate-supervisor.sh`——**约 30 分钟无请求且低负载 → GPU 降到 P8 档；有请求到达 → 自动升回 P0/16**。前台 `vllm serve` 全程不动。
- **关键特性（也是你问的那条）**：**权重与 CUDA 上下文全程留在显存**，P8→P0 只是**升频**，恢复是**百毫秒级**（实测某档 prefill 只偏低约 100 ms 量级）。不卸载、不重读、不冷启。
- **价值对比（为什么优先走这条而不是 exit 深睡）**：实机瓦数与 exit 深睡同量级，但恢复快几个数量级、且不依赖控制面——
  - **省电幅度**：P8 档空闲 **10.44–17.75 W/卡**（引擎权重驻留 14,280 MiB 仍降档），整夜 3h15m／40 轮全 P8 零掉档、mean **98.29 W**（八卡，省 ≈210 W ≈ 5 度/24h）；exit 深睡 9.97–15.31 W/卡，量级相当。
  - **恢复**：P8 一条 chat 立刻拉回 P0（**百毫秒**）；exit 要 **~1-3 min 冷启**（算进该请求 TTFT）。
  - **要不要控制面活着**：P8 **不要**——引擎/面板都在跑、监督器自己切，**服务驻留也能降档**；exit **要**——面板挂就 exit 4 起不来。
  - **结论**：除非要**腾显存**给别的行（P8 不省显存），否则空闲省电优先走 P8；exit 只在「彻底释放显存/进程」时才必要。
- **SM75 特性（哪层是上游、哪层是本仓）**：
  - 底层 P-State 切换是 NVIDIA GPU 通用机制，由上游件 **`nvidia-pstated`**（GPL-3.0，构建期下载重分发，见 `docker/helpers/nvidia-pstated.NOTICE`）执行；**这不是本仓原创**。
  - **本仓的定制**＝容器内监督器 `docker/helpers/pstate-supervisor.sh` ＋ 入口包装 `pstate-entrypoint.sh`：把 pstated 包成「读同容器 vLLM `/metrics` 的 token 计数 ＋ `nvidia-smi` 利用率」双判空闲——默认 **1800 s 无请求且 util<5% → 切 P8，一有活动立刻升回 P0/16**（交还驱动自动控制）。前台 `vllm serve` 全程不动，所以权重始终在显存、恢复才这么快。
  - **T10 护卡 guard（本仓加的）**：监督器**硬拒 `-psl 0 -psh 0`**——这组合会把 T10 钉死在 ~645 MHz，脚本直接报错退出（`refusing -psl 0 -psh 0 (pins T10 at ~645MHz)`）。
  - **T10 驱动配套（重要）**：P8 低功耗档依赖驱动 **580.178.04** 配套；若把驱动升到 595 系，**须同步换 NVAPI 件**，否则 `nvidia-pstated` 版本门失败、空闲功耗回到约 300 W（P8 省不下电）。换驱动前先看这条。
- **注意事项**：
  - **测速/验收先热身**：P8 刚被请求唤醒的头一两百毫秒频率还没拉满，**首请求会偏低**；要稳态先**发一条热身请求**唤醒并记录 P-state，再取数，别拿首请求当稳态。
  - **P8 不省显存**：它省的是功耗，不是显存——KV/权重仍占着卡。要腾显存给别的行，得停实例，不是降 P-State。
  - **LMCache 依赖它**：`LMCACHE_ENABLED` 开启时要求 `POWER_MODE=pstate`（`lmcache-launch.py` 硬校验），别关。
  - 路径 A 与路径 B 是两套独立开关，可同开。**省电优先路径 A（P8）**：它空闲就降到 10–17 W/卡、恢复百毫秒、不依赖控制面；路径 B 里只有 `exit` 档能真省电（cpu/reload/disk 保留 CUDA 上下文、不保证进 P8，`disk` 已实测判死），且 exit 要控制面活着、恢复要分钟级——只在需要腾显存时才用。详见路径 B 与下方踩坑。

### 路径 B · 引擎 auto-sleep（软件休眠，权重卸载/丢弃）

即表一那 5 个 `--auto-sleep-*` 参数。**归属**：上游 vLLM 0.34 自带 `--enable-sleep-mode` 基础设施（`sleep_mode.md`、`rust/server/sleep.rs`），但**只能靠外部 `POST /sleep`＋`POST /wake_up` 手动驱动**；「空闲自动休眠＋来请求透明唤醒」这个**控制器是 vllm-sm75 overlay（SM75 适配层）加的**（`docker/patch-series-v8/ours/v1__engine__auto_sleep.py`，文件头自述 adds the missing control plane），**区别于上游 vLLM**、也不是上游 vLLM 原生行为。

它**动的是权重**，恢复比 P-State 慢得多。**关键：四个 offload 档里只有 `exit` 能真省电进 P8**（省电的物理前提是释放 CUDA 上下文，不是「让引擎睡着」）：

| offload 档 | 休眠做什么 | 唤醒耗时 | 能否进 P8（真省电） |
|---|---|---|---|
| `exit` | 整个 EngineCore 进程退出，释放权重＋**CUDA 上下文**＋TP worker；client 保留、下个请求透明冷启 | **~1-3 min**（算进该请求 TTFT） | **能**（T10×4 实测 P8／3 MiB／9.97–15.31 W/卡） |
| `cpu` | 权重拷到 pinned 主机内存（sleep level 1） | **~1-2 s** | **不保证**（CUDA 上下文留着）；2026-09-08 已明确排除用于省电 |
| `reload` | 权重丢弃，唤醒时重跑加载管线（含量化重打包） | **~20-60 s** | **不保证**（上下文留着）⇒ 对省电无效 |
| `disk` | 运行时权重落盘、原位恢复 | — | **已实测判死**：保存/恢复通过但仍 P0、38–43 W/卡 |

- **注意事项**：
  - **路径 B 里省电只认 `exit`**：凡保留 CUDA 上下文的方案（含 `cpu`/`reload`/`disk`、含锁频）都拿不到 P8 那 23–28 W/卡 的差额。但**空闲省电首选其实是路径 A（P8）**——同量级瓦数、恢复百毫秒、不依赖控制面；`exit` 只在要腾显存时才用，别在 cpu/reload 上算瓦数。
  - **`exit` 不需要 `--enable-sleep-mode`**（三处独立来源印证：arg_utils 校验分支把 exit 排除在外／面板只为 cpu/reload/disk 补该 flag／上游文档）；但 **`cpu`/`reload`/`disk` 的 `--auto-sleep-idle-timeout` 需同开 `--enable-sleep-mode`**，否则报错。
  - **exit 深睡要控制面活着**：透明重建靠面板/启动器；控制面挂了（或挂载源缺失）exit 档会起不来（实测 exit 4）。**省电与「面板能否重启」绑死**——上 exit 档前先确认面板/启动器健康、bind 源都在。
  - `cpu` 档要**主机内存够**（pinned 副本），不足会被 OOM killer 杀；`reload`/`exit` 唤醒要重读 20+ GB 权重，靠 page-cache 预暖（`--auto-sleep-page-cache-keep-interval`）加速，**disk-path 必须持久 bind mount、不要 tmpfs／`/dev/shm`**（重启即丢）。
  - 想要「空闲省电但来请求秒回」→ 用**路径 A（P-State）**；想要「空闲彻底腾出显存/进程＋真省电」→ 用**路径 B 的 `exit` 档**，接受 ~1-3 min 冷启。

### 使用踩坑（实机踩过，价值在这）

- **别指望「不装任何东西、等驱动自己 idle 降 P8」**：在驱动 580.178.04 这台机上四次否证——零进程持有 GPU（`lsof /dev/nvidia*` 空）＋`clocks_event_reasons.active` 全 0（无节流原因）＋静置 712 s，仍 P0、36–39 W/卡。P8 不会自己来，**必须有 exit 深睡或 pstate 监督器主动切**。
- **1Panel／监控冷启超时**：开机后零 GPU 进程时，`nvidia-smi -q -x` 首次执行 >5 s（1Panel 硬编码 5 s 超时、无配置项）⇒ GPU 卡片一直空白、每 5 分钟重试每 5 分钟超时。**普通 `nvidia-smi --query-gpu` 查询暖不了机**；真正起作用的是 **pstate 常驻的 NVAPI/NVML 初始化**把驱动暖起来（暖态同款命令 1.27–1.30 s）。⇒ 全停＋重启后若监控空白，先把 pstate/任一 GPU 进程跑起来暖机。
- **测速/验收必热身**：P8 刚被请求唤醒的头一两百毫秒频率没拉满，首请求偏低（实测某档 prefill 多花约 104 ms）。先发一条热身请求唤醒、记录 P-state，再取数；别拿首请求当稳态。
- **★NVAPI 私有副本静默失效（我们实撞的坑，最阴）**：P8 的执行体 `nvidia-pstated` 依赖一枚 **NVAPI 库**，launcher 把它当私有副本 bind 进容器、**不归 dpkg 管**。当宿主驱动被 `unattended-upgrade` 从 580.173.02 自动升到 580.178.04（**小版本、自动升级即触发，不用升大版本**），runtime 注入的驱动库都跟上 178.04 了，**唯独这枚私有副本还停在 173.02** ⇒ `nvidia-pstated` 每次启动 **0.1 秒内以 `NvAPI_Initialize(): NVAPI_ERROR` 退出**，没人去执行降档。**症状极阴**：`PSTATE_IDLE_TIMEOUT` 与判定逻辑全对、`/tmp/pstate-state.json` 已进 `mode=idle`、日志无错，但八卡恒 **P0／1065 MHz／37–40 W**、从未降档。**重建容器不会修好**（bind 源路径不变，新旧容器拿到的都是旧件）。修法＝从同 version-string 的 `libnvidia-gl-580` 解出 NVAPI 件覆写宿主那枚（就地 `cat >` 保 inode，运行中容器立刻看到）。**排查口诀：P8 不降档先查 `nvidia-pstated` 是不是一直在秒退、NVAPI 件版本跟不跟得上当前驱动。** 持久解法（装成套 `libnvidia-gl-580`／烘层）属宿主驱动面动作。
- **驱动升大版本连带坑**：升 595 系须同步换 NVAPI 件，否则 `nvidia-pstated` 版本门失败、空闲功耗回约 300 W。换驱动前先备 NVAPI 件与回退包（580 回退包约 210.8 MiB）。
- **P8 不省显存**：路径 A 省功耗不省显存（KV/权重仍占卡）；要腾显存给别的行得停实例或走 exit 档，不是降 P-State。