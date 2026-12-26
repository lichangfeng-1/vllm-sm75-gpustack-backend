# fastllm (FL) line — GPUStack panel-merged image layer

Engine upstream: **ztxz16/fastllm** — https://github.com/ztxz16/fastllm
(the `ftllm` PyPI package / `python -m ftllm.cli server` entrypoint is the official
upstream module name; the community run also carries private knobs
`FASTLLM_QWEN4_*` / `PSTATE_*` / `PREFIX_V5_*` not present upstream).

## Image layers (built on host 100.10)

| tag | base | content |
|---|---|---|
| `sm75-fastllm:v1-gpustack` | CUDA/vLLM ultra base chain | fastllm built from source (ftllm 1.9.3), `fl-entrypoint.sh` (FLP_MODULE=ftllm.cli) |
| `sm75-fastllm:v1-gpustack-panel-v1` | `…:v1-gpustack` | SM75 panel merged from `vllm-sm75-gpustack:v0.1.7-cn-r33df6` (node, /opt/sm75-workbench, harness, panel-sidecar.py) + `fl-runtime-entrypoint.py` adapter |
| `sm75-fastllm:v1-gpustack-panel-v2` | `…panel-v1` | **this layer**: D2 patched `original-tests.mjs` (external speedtest injects absolute `engineUrl+'/v1/chat/completions'`, SQL page keeps same-origin relative) + P8 chain assets (see below) |

## P8 chain (window FL-P4, 2026-12-25)

Root cause (panel-merged/GPUStack lines): in external-engine mode `server.mjs`
start path throws "GPUStack 托管模型由平台启停", so nothing spawns
`/opt/vllm-sm75/pstate-supervisor.sh`; and `nvidia-pstated` dlopens
`libnvidia-api.so.1` (NvAPI shim, host `/usr/lib/x86_64-linux-gnu/`, driver
620.70.10 era) which the image never carried.

Fixes baked in panel-v2 (never by disabling the button):

1. `/usr/local/nvidia/lib64/libnvidia-api.so.1` — COPY from host driver shim dir.
2. `Dockerfile.fastllm-panel-v3` + `fl-runtime-entrypoint-v3.py` — adapter starts
   `bash /opt/vllm-sm75/pstate-supervisor.sh` (Dec-14 4782B version, already in
   panel-v1) when `POWER_MODE=pstate` and `SM75_PSTATE_DISABLE` unset; derives
   `PSTATE_METRICS_URL` from the engine port. Supervisor consumes
   `/tmp/pstate-command.json` (P8 button) and writes `/tmp/pstate-state.json`
   (top-bar badge). bv-key entrypoint path unchanged.
3. D2: `original-tests.mjs` = public-repo `cb0bd3c` single-file overlay
   (sha `d38e79b1…`, same file RT-P2 verified).

Known gap (console semantics, not image): in a fresh panel store the external
profile is not switched to `power.mode=pstate` by the runtime-env import, so
POST `/console-api/power/p8` returns "当前运行配置不是 P-State 模式" — identical
to the production 178 "P8待生效" observation (RT-P3, 12-25); production P8 is
currently driven by the host `pstate-host` daemon. Real-GPU acceptance of the
in-container chain is deferred to the master switch window.

## Zero-card verification

`脚本-零卡终验-fl面板镜像-v3.py` (python probe, run inside the image with the
mock engine bind-mounted read-only): 20/21 PASS — baseline 11 (console `/`,
speedtest page, WS 101, same-origin proxy GET/POST, SQL, profiles,
PANEL_STARTED, `import pynvml`/`import ftllm.cli`), D2 absolute/relative
18001 pair (200 vs 502), P9 libnvidia-api ELF, P10 supervisor autostart,
P11 state file, P12a nvapi flag, P13 no missing-lib throw; negative control
`SM75_PSTATE_DISABLE=1` ⇒ no supervisor.

## Roadmap (user ruling Q17, 12-25)

4-card reproduction first (community `record-ea62074e`: 34 `FASTLLM_*`/`FT_*`
envs, args incl. `--gpu_mem_ratio 0.96`; `--tp 0,1,2,3` maps to row
`--tensor-parallel-size=4` + adapter `--tp auto`; trailing `--ngram_*` args are
truncated in the record and still pending from the community), then TP8
adaptation, then one of the three release packages (`pkg-v1.21-fl`) **must
explicitly credit ztxz16/fastllm**.
