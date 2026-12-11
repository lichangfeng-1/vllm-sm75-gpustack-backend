# 0.34 后端参数与环境变量 · 逐项说明

本文逐条解释 `gpustack/args-034-example-v1.txt`（后端参数）与 `gpustack/env-paste-v1.txt`／`env-paste-panel-v1.txt`／`env-paste-cache-v1.txt`（环境变量）里每一项的**作用、取值依据、改动代价**。粘贴块本身只给「填什么」，本文给「为什么填这个、动了会怎样」。

> 通用写法规矩（所有块共用）：一行一条；行内任何位置不得含空格或制表；值一律等号形，JSON 值必须 `--flag={…}` 紧贴等号（空格形会被平台 shlex 拆成两个 token、JSON 值当场坏且不报错）。改完跑 `bash gpustack/lint-paste-v1.sh` 做结构护栏。

## 〇、参数全集去哪查（本文只覆盖示例块用到的项）

本文逐条解释的是**示例块里出现**的参数。引擎实际认的参数远多于这些——你要手动加一个块里没有的参数时，按下面查：

- **权威源（上游通用参数）**：0.34 引擎的参数定义在 `vllm/engine/arg_utils.py`（上游 vLLM 0.34.0 原版，约 276 个 `add_argument`）。本仓不逐个抄录（抄不完、且随上游版本变易过期）。两个快捷查法：
  - 容器内跑 `vllm serve --help`（或 `python3 -m vllm.entrypoints.cli.main serve --help`）列全当前引擎认的参数与默认值；
  - 读 tarball 内的 `vllm-0.34.0/vllm/engine/arg_utils.py`（`tar xzf vllm-0.34.0.tar.gz vllm-0.34.0/vllm/engine/arg_utils.py`）。
- **本仓定制面（上游没有、本仓 patch-series 加的）**：见下表。这些参数上游文档查不到，只能看本仓。
- **本仓改过的上游参数**：`docker/patch-series-v8/base/engine__arg_utils.py`（上游原版快照）与 `docker/patch-series-v8/ours/engine__arg_utils.py`（改后版）的 diff 即本仓对参数层的全部改动；两者差异很小（本仓对 arg_utils 的定制集中在下表 5 个 auto-sleep 参数）。

> 注意：`--gdn-prefill-backend`、`--scheduler-cls`、`--engram-config`、`--linear-backend`、`--moe-backend`、`--long-prefill-token-threshold` 等**是 0.34 上游自带参数**（在原版 tarball 里就有），不是本仓定制；它们的作用与取值见上游 vLLM 0.34 文档或 `arg_utils.py` 的 help 串。本文§一也给了本仓推荐取值。

### 本仓定制参数（上游 0.34 原版没有、本仓 patch-series-v8 加的）

| 参数 | 作用 | 取值依据 | 改动代价 |
|---|---|---|---|
| `--auto-sleep-idle-timeout` | 空闲多少分钟后引擎自动休眠；`0` 关闭 | 按你的空闲策略；**需同时开 `--enable-sleep-mode`** | 设了却不 enable sleep mode 会报错；值过小频繁休眠唤醒 overhead |
| `--auto-sleep-offload-target` | 休眠时权重去向：`cpu`（pinned 内存，唤醒快）／`reload`（丢弃重读）／`exit`（退进程）／`disk`（存盘原位恢复） | `cpu` 要主机内存够；`disk` 要持久盘 | `cpu` 内存不足被 OOM；`reload` 唤醒慢；`disk` 需配 disk-path |
| `--auto-sleep-reload-path` | `reload` 档唤醒时重读权重的检查点路径 | 默认模型路径 | 指错路径唤醒失败 |
| `--auto-sleep-page-cache-keep-interval` | `reload` 档休眠期间每隔多少秒重暖 page cache（让唤醒读快） | 默认 600 s；`0` 关后台保持器 | 间隔过小占 IO；过大唤醒读慢 |
| `--auto-sleep-disk-path` | `disk` 档每 worker 运行时快照的**绝对**磁盘目录 | 用持久 bind mount，**不要 tmpfs／`/dev/shm`** | 不设或非绝对路径报错；放 tmpfs 重启丢 |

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
- **功耗/P-State**：`POWER_MODE`、`PSTATE_GPUS`、`PSTATE_IDLE_TIMEOUT`——现网功耗管理件，按你的机器策略定。
- **调试件**：`--profiler-config`（torch profiler 到临时目录）、`SM75_BENCH_VERIFIER_KEY`（校验器密钥）——仅排障/验收时用，**不进通用块、不进对外分享**。