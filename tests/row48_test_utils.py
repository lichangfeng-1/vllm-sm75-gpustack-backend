"""行48 恢复点夹具（仅测试用・不进生产路径・先例＝tests/w0_test_utils.py）。

封存件布局逐字照 capture-restore-point-行48-20261117-v2.sh（只读判据源）产出文件名。
值取补采 raw（<内部档案>/20261117-AB1plan退修/raw-补采-行48-20261117-v1/
读数-行48补采七组-20261117-v1.txt）具名行；**env 值一律合成**（凭据零转录）。

★perturb=True 时故意把六组值改成与真值不同的数（端口/KV/并发/显存/参数项数/env项数），
  用于证「期望值确从恢复点派生」而非硬编码——工具若写死真值，perturb 臂必红。
"""
import csv
import io
import json
import pathlib

# raw:45-69 逐字（25 项・引擎旗标非凭据）
PARAMS_25 = [
    "--dtype=float16",
    '--hf-overrides={"dtype":"float16"}',
    "--tensor-parallel-size=8",
    "--max-num-seqs=4",
    "--gpu-memory-utilization=0.92",
    "--kv-cache-dtype=fp8_e4m3",
    "--kv-cache-memory-bytes=2415919104",
    "--enable-prefix-caching",
    '--engram-config={"cpu_offload":true}',
    "--gdn-prefill-backend=triton",
    "--generation-config=vllm",
    "--enable-prompt-tokens-details",
    "--block-size=16",
    "--scheduler-cls=vllm.v1.core.sched.scheduler_sm75.SM75Scheduler",
    "--enable-auto-tool-choice",
    "--tool-call-parser=qwen3_xml",
    "--reasoning-parser=qwen3",
    "--chat-template=/opt/vllm-sm75/templates/qwen38-next-high-compat.jinja",
    '--limit-mm-per-prompt={"image":16,"video":0}',
    '--compilation-config={"mode":0,"cudagraph_mode":"FULL_AND_PIECEWISE",'
    '"cudagraph_capture_sizes":[1,2,4,8,16]}',
    "--enable-expert-parallel",
    "--enable-ep-weight-filter",
    "--max-num-batched-tokens=8192",
    '--override-generation-config={"temperature":1.0,"top_p":0.95,"top_k":20,'
    '"min_p":0.0,"presence_penalty":0.0,"repetition_penalty":1.0}',
    "--max-model-len=262144",
]
# raw:73-118 键名清单（46 键・只取 key・值合成）
ENV_KEYS_46 = [
    "CUDA_CACHE_PATH", "FLASHINFER_WORKSPACE_BASE",
    "GPUSTACK_MODEL_RUNTIME_SHM_SIZE_GIB", "GPUSTACK_MODEL_VRAM_CLAIM",
    "HF_HUB_OFFLINE", "HUMMING_CACHE_DIR", "NCCL_DEBUG", "NCCL_IB_DISABLE",
    "NCCL_P2P_DISABLE", "NCCL_P2P_LEVEL", "OMP_NUM_THREADS",
    "RUNAI_STREAMER_LOG_LEVEL", "RUNAI_STREAMER_LOG_TO_STDERR",
    "RUNAI_STREAMER_MEMORY_LIMIT", "SAFETENSORS_FAST_GPU",
    "SM75_BENCH_VERIFIER_CONFIG_FILE", "SM75_BENCH_VERIFIERS_MODE",
    "SM75_BENCH_VERIFIER_STATE_DIR", "SM75_CONSOLE_HOST", "SM75_CONSOLE_PORT",
    "SM75_CONSOLE_ROOT", "SM75_EXTENSIONS", "SM75_PANEL_AUTOSTART",
    "TORCH_EXTENSIONS_DIR", "TORCHINDUCTOR_CACHE_DIR", "TRANSFORMERS_OFFLINE",
    "TRITON_CACHE_DIR", "TZ", "VLLM_ALLREDUCE_USE_FLASHINFER_PCIE_IPC",
    "VLLM_CACHE_ROOT", "VLLM_ENFORCE_STRICT_TOOL_CALLING", "VLLM_FIREFLY",
    "VLLM_FIREFLY_AR", "VLLM_FLASHINFER_WORKSPACE_BUFFER_SIZE", "VLLM_SM75_OPT",
    "VLLM_SM75_QSA_CUBLAS_INDEXER", "VLLM_SM75_QSA_FLASHINFER_PREFILL",
    "VLLM_SM75_QSA_FP8_MAIN_KV", "VLLM_SM75_QSA_MIXED_PREFILL",
    "VLLM_SM75_QSA_SELECTED_PAGES_PREFILL", "VLLM_SM75_QSA_SHARED_TARGET_SCRATCH",
    "VLLM_SM75_QWEN38_HC_GEMV", "VLLM_SPARSE_INDEXER_MAX_LOGITS_MB",
    "VLLM_USE_BREAKABLE_CUDAGRAPH", "VLLM_USE_MODELSCOPE",
    "VLLM_WORKER_MULTIPROC_METHOD",
]
RUN_DIGEST = ("sha256:7267ff1c3db0c66c9f13daa330a79e142b81418948d25c39e31c6ccf"
              "64a07dfb")
PAUSE_IMAGE = ("sha256:e9622b01071c38e4fe1ca9822a3841feab630ae13ff5ad7f540f737"
               "71e56ae86")
PAUSE_ID = ("8915c75c811060064ecd2a6e476fcaddcf7e97e91e5a5a5f9f21fb0335a3711b")
RUN_ID = ("62eb35ab3df985af0ad60d596ad169dbc67c7ec94fc36ec24ba6665997b1709f")
MODEL_ID_ROW = "ukisai/Swift-1.5-Qwen3.8-Flash-Next-W4A16-AutoRound"
TAG_ORIGINAL = "vllm-sm75-gpustack:v0.1.7-beta2-v13-opt15-final-v1"
RUN_NAME = "EXP-swift15-qwen3.8-flash-next-w4a16-autoround-jdchq-run-0"
PAUSE_NAME = "EXP-swift15-qwen3.8-flash-next-w4a16-autoround-jdchq-pause"
SHM = 68719476736
TOP_MOUNTS = [{"Destination": "/var/lib/gpustack", "Mode": "",
               "Propagation": "rprivate", "RW": True,
               "Source": "/data/gpustack-data-stage2", "Type": "bind"}]


def build_restore_point(dirpath, perturb=False, omit=(), extra_env=None):
    """写出一整套封存件。omit=文件名 iterable ⇒ 故意缺件（fail-closed 负控）。"""
    d = pathlib.Path(dirpath)
    d.mkdir(parents=True, exist_ok=True)
    port = 40009 if perturb else 40001
    kv = 123456 if perturb else 339110
    conc = 2.75 if perturb else 1.29
    mem = 14000 if perturb else 15102
    params = list(PARAMS_25)
    env_keys = list(ENV_KEYS_46)
    if perturb:
        params = params[:-1] + ["--max-model-len=131072"]   # 仍 25 项但末项不同
        env_keys = env_keys[:-1]                            # 45 键
    env = {k: "synthetic-%d" % i for i, k in enumerate(env_keys)}
    if extra_env:
        env.update(extra_env)
    row_ids = [4, 11, 26, 34, 37, 47, 48]
    if perturb:
        row_ids = [4, 11, 26, 34, 37, 48, 51]
    base = {
        "id": 48, "name": "EXP-swift15-qwen3.8-flash-next-w4a16-autoround",
        "backend_version": "0.1.7-sm75.1-final-v1-custom",
        "image_name": None, "replicas": 1, "ready_replicas": 1,
        "state": "running", "backend_parameters": params, "env": env,
        "source": "MODEL_SCOPE", "local_path": None,
        "model_scope_model_id": MODEL_ID_ROW, "huggingface_repo_id": None,
    }
    files = {}
    files["row48-整档.json"] = json.dumps(base, ensure_ascii=False, indent=1)
    files["00-时刻.txt"] = "2026-11-17T13:52:10Z\n"
    files["01-行关键字段.txt"] = (
        "48|%s|0.1.7-sm75.1-final-v1-custom|<NULL>|1|1\n" % base["name"])
    files["02-实例.txt"] = "244|48|RUNNING|[%d]|1\n" % port
    files["03-端口.txt"] = "PORT=%d\n" % port
    files["04-容器名.txt"] = "RUN=%s\nPAUSE=%s\n" % (RUN_NAME, PAUSE_NAME)
    files["05-容器身份.txt"] = (
        "Image=%s\nStartedAt=2026-11-17T07:00:00Z\nRestartPolicy=no\n"
        "NetworkMode=container:%s\nIpcMode=container:%s\nRuntime=nvidia\n"
        "Pid=181\nStatus=running\n" % (RUN_DIGEST, PAUSE_ID, PAUSE_ID))
    files["06-镜像tag.txt"] = TAG_ORIGINAL + "\n"
    files["07b-Env键名清单.txt"] = "\n".join(
        ["CUDA_DEVICE_ORDER"] + env_keys) + "\n"
    files["07c-Env键数.txt"] = "%d\n" % (80 if not perturb else 79)
    files["07d-取回排除声明.txt"] = "★取回本地时须排除 07-容器Env.json（凭据面）\n"
    files["08-Cmd.json"] = json.dumps(["vllm", "serve", "model"]) + "\n"
    files["09-Entrypoint.json"] = json.dumps(["/usr/bin/python3"]) + "\n"
    files["10-GPU请求.json"] = json.dumps(
        [{"Driver": "nvidia", "Count": -1, "Capabilities": [["gpu"]]}]) + "\n"
    files["11a-挂载-Binds.json"] = "null\n"
    files["11b-挂载-HostConfigMounts.json"] = "null\n"
    files["11c-挂载-顶层Mounts.json"] = json.dumps(TOP_MOUNTS) + "\n"
    files["11-挂载断言.txt"] = (
        "顶层 Mounts 条数=1\n/data/gpustack-data-stage2 -> /var/lib/gpustack RW=true\n")
    files["12-ShmSize.json"] = "%d\n" % SHM
    files["13-引擎cmdline.txt"] = "PID ARGS\n181 /usr/bin/python3 /usr/local/bin/vllm serve model\n"
    files["engine-argv.json"] = json.dumps(
        ["/usr/bin/python3", "/usr/local/bin/vllm", "serve", "model"] + params,
        ensure_ascii=False, indent=1)
    files["14-models.json"] = json.dumps({"data": [{"id": base["name"]}]}) + "\n"
    files["15-健康.txt"] = "models_http=200\nhealth_http=200\n"
    files["16-八卡.csv"] = "index, memory.used [MiB]\n" + "".join(
        "%d, %d\n" % (i, mem) for i in range(8))
    buf = io.StringIO()
    w = csv.writer(buf)
    for _ in range(30):
        for i in range(8):
            w.writerow(["2026-11-17 13:52:10", i, mem, 0, "0x0000000000000000"])
    files["22-八卡连续极值.csv"] = buf.getvalue()
    files["23-连续采样断言.txt"] = "连续采样行数=240（8×30）\n"
    files["17-metrics-t0.txt"] = "vllm:prompt_tokens_total 0\n"
    files["18-计数-t0.txt"] = "vllm:prompt_tokens_total 0\n"
    files["19-t0秒.txt"] = "1763387530\n"
    files["20-行列表.txt"] = "".join("%d\n" % i for i in row_ids)
    files["21-pause容器形态.txt"] = (
        "Id=%s\nImage=%s\nNetworkMode=host\nIpcMode=shareable\nShmSize=%d\n"
        "RestartPolicy=no\nRuntime=runc\nPortBindings={}\nBinds=null\nMounts=[]\n"
        % (PAUSE_ID, PAUSE_IMAGE, SHM))
    files["22b-pause引用断言.txt"] = "pause Id=%s；run netns/ipc 引用一致\n" % PAUSE_ID
    files["24-引擎KV与并发.txt"] = (
        "(EngineCore pid=181) INFO 11-17 15:48:13 [kv_cache_utils.py:2395] "
        "GPU KV cache size: %s tokens, Maximum concurrency for 262,144 tokens "
        "per request: %.2fx\n" % (format(kv, ","), conc))
    files["25-性能基线待产声明.txt"] = "★基线须另跑同尺测速落 25-性能基线-t0.json\n"
    for name, text in files.items():
        if name in omit:
            continue
        (d / name).write_text(text, encoding="utf-8", newline="\n")
    return d