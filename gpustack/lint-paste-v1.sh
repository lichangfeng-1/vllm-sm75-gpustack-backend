#!/usr/bin/env bash
# lint-paste-v1.sh —— 两枚 GPUStack 粘贴块的结构护栏（0.35 官方基座链）
#
# 做什么：校验粘贴块能否整块贴进 GPUStack 的模型表单——
#   env 块：逐行 KEY=VALUE（键与值两侧、值内都不得含空白或制表）、键不重复、恰 64 行，
#     并与脚本内置的 64 行常量表逐行逐字比顺序；
#   args 块：逐行 --flag=value、行内不得含空白、恰 29 行、与内置常量表逐行逐字比顺序；
#     不含 GPUStack 会自己尾补的 --host/--port/--served-model-name（含则同参数重复，引擎按后值取）、
#     不含字面 ${（GPUStack 对后端参数不做模板渲染，${MODEL} 会字面直达引擎）、不含 --speculative-config
#     （投机解码开关归此列，部署对话框不启用）、--max-model-len 必须在列且值==1048576
#     （用户参数里没有它时，平台静默注入 8192，大上下文被砍且不报错）。
# 为什么：生成器的门只保护"生成那一次"，表单里的那一份在运行期没有第二道锁；
#   粘贴块又是人手复制粘贴、最容易被手改坏的物件，所以交付时点必须再有一道独立复检。
#
# 用法：
#   bash gpustack/lint-paste-v1.sh                       # 校验仓内两块
#   bash gpustack/lint-paste-v1.sh --env FILE            # 只换 env 夹具（args 用仓内件）
#   bash gpustack/lint-paste-v1.sh --args FILE           # 只换 args 夹具（env 用仓内件）
#
# 退出码：
#   0  两块全部通过
#   2  用法/前置红——缺必要工具、文件不存在或不可读、空块、含 CR 字节、末行缺换行、参数含 .. 段
#   14 参数排除红——args 出现 GPUStack 尾补三条之一
#   15 env 键重复
#   16 内容断言红——行形态非法 / 占位符 / 行数不符 / 关键 flag 缺失或取值不符 / 与常量表逐字或顺序不符
#
# 断言顺序：L0 前置 → L1 env 行形态 → L2 env 键唯一(15) → L3 env 值占位符(16) → L4 env 行数(16)
#   → L5 args 行形态 → L6 args 尾补三条(14) → L7 args 占位符(16) → L8 args 投机(16)
#   → L9 args flag 唯一(16) → L10 关键 flag 在列＋max-model-len 取值(16)
#   → L11 args 行数(16) → L12 env 逐字有序(16) → L13 args 逐字有序(16)
#   兜底常量门必须排在全部语义门之后，否则语义负控会整批塌缩成同一个码。

set -uo pipefail
export LC_ALL=C

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
SELF=${0##*/}
ENV_FILE="$SCRIPT_DIR/env-paste-v1.txt"
ARGS_FILE="$SCRIPT_DIR/args-paste-v1.txt"

usage() {
  echo "用法：bash gpustack/$SELF [--env KEY=VALUE块] [--args 参数块]"
  echo "说明：不带参数＝校验仓内 gpustack/env-paste-v1.txt 与 gpustack/args-paste-v1.txt。"
}

die() { # die 码 文案
  echo "红｜退出码 $1｜$2"
  exit "$1"
}

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --env|--args)
      [ $# -ge 2 ] && [ -n "${2:-}" ] || die 2 "错误：$1 缺少参数值。"
      case "$2" in
        .|..|../*|*/..|*/../*) die 2 "错误：$1 的夹具路径含 .. 路径段，无法可靠判定落点（拒绝猜测）。" ;;
      esac
      [ -f "$2" ] || die 2 "错误：$1 指向的文件不存在或不是文件：$2"
      [ -r "$2" ] || die 2 "错误：$1 指向的文件不可读：$2"
      if [ "$1" = "--env" ]; then ENV_FILE=$2; else ARGS_FILE=$2; fi
      shift 2
      ;;
    *) echo "错误：未识别的参数「$1」"; usage; die 2 "退出码 2＝用法红，参数只认 --env/--args/-h。" ;;
  esac
done

for needed_tool in grep sed cut sort uniq wc head tr tail; do
  command -v "$needed_tool" >/dev/null 2>&1 || die 2 "错误：缺少必要工具「$needed_tool」，拒绝校验。"
done

num() { # num 值 文案 —— 计数类判据的哨兵守卫：非纯数字即红，不放行空串
  case "$1" in
    ''|*[!0-9]*) die 2 "错误：$2 取到非数字值「$1」，判据不可信（拒绝按 0 放行）。" ;;
  esac
}

precheck() { # precheck 路径 名称
  local bytes cr last
  bytes=$(wc -c < "$1")
  num "$bytes" "$2 字节数"
  [ "$bytes" -gt 0 ] || die 2 "错误：$2 为空文件（0 字节），拒绝校验：$1"
  cr=$(tr -dc '\r' < "$1" | wc -c)
  num "$cr" "$2 CR 计数"
  [ "$cr" -eq 0 ] || die 2 "错误：$2 含 $cr 个 CR 字节（Windows 行尾），请用 LF 检出：git -c core.autocrlf=false clone"
  last=$(tail -c 1 "$1" | tr -d '\n')
  [ -z "$last" ] || die 2 "错误：$2 末行缺换行符（末字节非 LF）：$1"
  return 0
}

precheck "$ENV_FILE" "env 粘贴块"
precheck "$ARGS_FILE" "args 粘贴块"

# ---------------- env 块 ----------------
env_lines=$(wc -l < "$ENV_FILE")
num "$env_lines" "env 行数"

ENV_SHAPE='^[A-Z0-9_]+=[^[:space:]]+$'
bad_shape_count=$(grep -cEv "$ENV_SHAPE" "$ENV_FILE" || true)
num "$bad_shape_count" "L1 违规行计数"
if [ "$bad_shape_count" -ne 0 ]; then
  die 16 "断言 L1 env 行形态——$bad_shape_count 行不匹配 $ENV_SHAPE（每行必须是 KEY=VALUE，键与值两侧、值内均不得含空白或制表）。违规行号与内容：
$(grep -nEv "$ENV_SHAPE" "$ENV_FILE")"
fi

dup_keys=$(cut -d= -f1 "$ENV_FILE" | sort | uniq -d)
if [ -n "$dup_keys" ]; then
  die 15 "断言 L2 env 键唯一——出现重复键（GPUStack 表单里后行覆盖前行，重复即静默漂移）：$(echo "$dup_keys" | tr '\n' ' ')"
fi

if grep -qF -- '${{' "$ENV_FILE"; then
  die 16 "断言 L3 env 值占位符——env 值里出现字面 \${{（GPUStack 不做模板渲染，会字面直达进程）：
$(grep -nF -- '${{' "$ENV_FILE" | tr '\n' ' ')"
fi

if [ "$env_lines" -ne 64 ]; then
  die 16 "断言 L4 env 行数——实测 $env_lines 行，契约 64 行（与 L12 常量表等长）。"
fi

# ---------------- args 块 ----------------
args_lines=$(wc -l < "$ARGS_FILE")
num "$args_lines" "args 行数"

ARGS_SHAPE='^--[^[:space:]]+$'
bad_arg_shape_count=$(grep -cEv "$ARGS_SHAPE" "$ARGS_FILE" || true)
num "$bad_arg_shape_count" "L5 违规行计数"
if [ "$bad_arg_shape_count" -ne 0 ]; then
  die 16 "断言 L5 args 行形态——$bad_arg_shape_count 行不匹配 $ARGS_SHAPE（一行一条 flag=value，行内不得含空白；
  空格形 --flag value 会被 GPUStack 的 shlex 拆行，JSON 值到引擎手里即坏）。违规行号与内容：
$(grep -nEv "$ARGS_SHAPE" "$ARGS_FILE")"
fi

tail_three=$(grep -E '^--(host|port|served-model-name)(=|$)' "$ARGS_FILE" || true)
if [ -n "$tail_three" ]; then
  die 14 "断言 L6 参数排除——args 含 GPUStack 自动尾补的三参数之一（含则同参数重复，引擎按后值取）：
$tail_three"
fi

if grep -qF -- '${{' "$ARGS_FILE"; then
  die 16 "断言 L7 占位符——args 含字面 \${{（GPUStack 对后端参数不做模板渲染，占位符会字面直达引擎）：
$(grep -nF -- '${{' "$ARGS_FILE" | tr '\n' ' ')"
fi

if grep -qF -- '--speculative-config' "$ARGS_FILE"; then
  die 16 "断言 L8 投机参数——args 含 --speculative-config（部署对话框不启用投机解码；
  开启走草稿模型绝对路径参数行，见 gpustack/backend-version-card-v1.md）。"
fi

dup_flags=$(sed 's/=.*$//' "$ARGS_FILE" | sort | uniq -d)
if [ -n "$dup_flags" ]; then
  die 16 "断言 L9 flag 唯一——同一参数出现多次（引擎按后值取，档位即静默漂移）：$(echo "$dup_flags" | tr '\n' ' ')"
fi

missing=""
for key_flag in --max-model-len --tensor-parallel-size --engram-config --chat-template; do
  grep -Eq -- "^${key_flag}(=|\$)" "$ARGS_FILE" || missing="$missing $key_flag"
done
if [ -n "$missing" ]; then
  die 16 "断言 L10 关键项缺失——args 不在列：$missing
  （--max-model-len 缺失时 GPUStack 会静默注入 8192，大上下文档被砍且无任何提示）。"
fi

mml=$(grep -E '^--max-model-len=' "$ARGS_FILE" | head -n 1)
[ -n "$mml" ] || die 16 "断言 L10 关键项取值——找不到 --max-model-len= 行（等号形才受本护栏检查）。"
if [ "$mml" != "--max-model-len=1048576" ]; then
  die 16 "断言 L10 关键项取值——实为「$mml」，期望 --max-model-len=1048576（防 GPUStack 静默钳 8192）。"
fi

if [ "$args_lines" -ne 29 ]; then
  die 16 "断言 L11 args 行数——实测 $args_lines 行，契约 29 行（与 L13 常量表等长）。"
fi

ordered_gate() { # ordered_gate 实际件 常量表 门号 名称 契约行数
  local file=$1 expect=$2 gate=$3 label=$4 want_lines=$5
  local want i actual expected
  want=$(printf '%s\n' "$expect" | wc -l)
  num "$want" "$gate 常量表行数"
  [ "$want" -eq "$want_lines" ] || die 2 "错误：$gate 常量表自身不符——表内 $want 行，与 $want_lines 行契约不一致，拒绝校验（护栏脚本被改坏，样张判定作废）。"
  i=1
  while [ "$i" -le "$want_lines" ]; do
    actual=$(sed -n "${i}p" "$file")
    expected=$(printf '%s\n' "$expect" | sed -n "${i}p")
    if [ "$actual" != "$expected" ]; then
      die 16 "断言 $gate $label——首个差异在第 $i 行：实测「$actual」≠ 常量「$expected」。本门钉逐字内容与顺序（乱序、改值、增删行都在此点名到行）；确要改档时，粘贴块与本脚本常量表两处一起改。"
    fi
    i=$((i + 1))
  done
}

ENV_EXPECT='CUDA_CACHE_PATH=/var/lib/gpustack/cache/v017cn/cuda
CUDA_DEVICE_ORDER=PCI_BUS_ID
FIRECRAWL_URL=http://127.0.0.1:3002
FLASHINFER_WORKSPACE_BASE=/var/lib/gpustack/cache/v017cn
FLASH_QLA_SM75_ALLOW_JIT=0
FLASH_QLA_SM75_COLUMN_GROUPS_PER_BLOCK=2
HF_HUB_OFFLINE=1
HUMMING_CACHE_DIR=/var/lib/gpustack/cache/v017cn/humming
MINERU_URL=http://127.0.0.1:8000
NCCL_DEBUG=WARN
NCCL_IB_DISABLE=1
NCCL_P2P_DISABLE=0
NCCL_P2P_LEVEL=SYS
OMP_NUM_THREADS=1
POWER_MODE=pstate
PSTATE_GPUS=0,1,2,3,4,5,6,7
PSTATE_IDLE_TIMEOUT=120
SAFETENSORS_FAST_GPU=1
SM75_BENCH_VERIFIERS_MODE=external
SM75_BENCH_VERIFIER_CONFIG_FILE=/var/lib/gpustack/benchlocal/benchlocal.env
SM75_BENCH_VERIFIER_STATE_DIR=/var/lib/gpustack/benchlocal
SM75_CONSOLE_HOST=0.0.0.0
SM75_CONSOLE_PORT=1615
SM75_CONSOLE_ROOT=/var/lib/gpustack/panel
SM75_EXTENSIONS=panel,harness,benchlocal,speedtest,sql
SM75_FIT_FP8_PER_SEQ=1
SM75_FP8_WINDOWS=1
SM75_PANEL_AUTOSTART=1
TORCHINDUCTOR_CACHE_DIR=/var/lib/gpustack/cache/v017cn/inductorDf
TORCH_EXTENSIONS_DIR=/var/lib/gpustack/cache/v017cn/torch_extensions
TRANSFORMERS_OFFLINE=1
TRITON_CACHE_DIR=/var/lib/gpustack/cache/v017cn/triton
TZ=Asia/Shanghai
VLLM_ALLREDUCE_USE_FLASHINFER_PCIE_IPC=1
VLLM_CACHE_ROOT=/var/lib/gpustack/cache/v017cn/vllm
VLLM_DISABLE_PYNCCL=1
VLLM_ENFORCE_STRICT_TOOL_CALLING=1
VLLM_FIREFLY=auto
VLLM_FIREFLY_AR=auto
VLLM_FLASHINFER_AUTOTUNE_CACHE_DIR=/var/lib/gpustack/cache/v017cn/flashinfer-autotune
VLLM_FLASHINFER_WORKSPACE_BUFFER_SIZE=134217728
VLLM_SM75_HCSP_SHAPED=1
VLLM_SM75_HC_FUSION=1
VLLM_SM75_HC_FUSION_BM=4
VLLM_SM75_HC_TP=0
VLLM_SM75_LAYERNORM_FUSED=1
VLLM_SM75_NEXT_MIXED_TOKEN_BUDGET=0
VLLM_SM75_OPT=auto
VLLM_SM75_QSA_CUBLAS_INDEXER=1
VLLM_SM75_QSA_FLASHINFER_PREFILL=1
VLLM_SM75_QSA_FP8_MAIN_KV=1
VLLM_SM75_QSA_MIXED_PREFILL=1
VLLM_SM75_QSA_PREFILL_GEMM_FP16=1
VLLM_SM75_QSA_PREFILL_LOGITS_GEMM=1
VLLM_SM75_QSA_SELECTED_PAGES_PREFILL=1
VLLM_SM75_QSA_SHARED_TARGET_SCRATCH=1
VLLM_SM75_QWEN38_HC_GEMV=1
VLLM_SPARSE_INDEXER_MAX_LOGITS_MB=16
VLLM_SPEC_DECODE=0
VLLM_USE_BREAKABLE_CUDAGRAPH=1
VLLM_USE_MODELSCOPE=false
VLLM_WORKER_MULTIPROC_METHOD=spawn
GPUSTACK_MODEL_RAM_CLAIM=60000000000
GPUSTACK_MODEL_VRAM_CLAIM=112000000000'

ARGS_EXPECT='--trust-remote-code
--hf-overrides={"dtype":"float16","architectures":["Qwen4ExpForConditionalGeneration"]}
--chat-template=/opt/vllm-sm75/templates/qwen38-next-high-compat.jinja
--dtype=float16
--tensor-parallel-size=8
--enable-expert-parallel
--gpu-memory-utilization=0.96
--kv-cache-dtype=fp8_e4m3
--engram-config={"cpu_offload":true,"use_thp":true}
--block-size=64
--scheduler-cls=vllm.v1.core.sched.scheduler_sm75.SM75Scheduler
--reasoning-parser=qwen3
--async-scheduling
--enable-auto-tool-choice
--tool-call-parser=qwen3_xml
--compilation-config={"mode":0,"cudagraph_mode":"FULL_AND_PIECEWISE","cudagraph_capture_sizes":[1,2,4,8,16,32]}
--max-num-seqs=8
--profiler-config={"profiler":"torch","torch_profiler_dir":"/tmp/sm75prof","torch_profiler_activities":["CPU","CUDA"],"torch_profiler_with_stack":false}
--max-num-batched-tokens=8192
--long-prefill-token-threshold=2048
--long-prefill-token-threshold-adaptive
--max-model-len=1048576
--linear-backend=marlin
--moe-backend=marlin
--enable-mamba-shared-prefix-checkpoint
--decode-context-parallel-size=2
--enable-hc-sp
--dcp-comm-backend=a2a
--cp-kv-cache-interleave-size=64'

ordered_gate "$ENV_FILE" "$ENV_EXPECT" L12 "env 逐字有序" 64
ordered_gate "$ARGS_FILE" "$ARGS_EXPECT" L13 "args 逐字有序" 29

echo "绿｜env $ENV_FILE：$env_lines 行，形态合法、键唯一、无占位符、与常量表逐字同序"
echo "绿｜args $ARGS_FILE：$args_lines 行，形态合法、无尾补三条、无占位符、无投机、flag 唯一、关键项在列、与常量表逐字同序"
echo "LINT_PASTE_OK env=$env_lines args=$args_lines"
exit 0
