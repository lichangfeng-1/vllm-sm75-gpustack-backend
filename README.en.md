# vLLM-SM75 × GPUStack Custom Backend

Bring the SM75 build of vLLM (optimized for NVIDIA Turing cards) into GPUStack as a custom backend, so Turing-class cards such as the Tesla T4 / T10 can run large models inside GPUStack. This repository is a **source-only delivery repo**: inference capability comes from upstream vLLM and the VLLM-SM75 project; this repo only provides adaptation, packaging and build recipes, and does not redistribute model weights.

## Why GPUStack? Why vLLM?

**Why put a single 8-GPU node behind GPUStack?** Starting an engine directly is faster to get going — a day's work at most. But turning it into a service that is manageable, reproducible and rollback-able is what actually gets used long term. GPUStack's custom backend can take over any custom vLLM image; the full chain of create / start / stop / route is API-driven, so AI agents can collaborate end to end — every step is recorded, re-readable and assertable, keeping the probability of costly mis-operations very low; side-by-side configs and config history make A/B debugging painless; the unified routing gateway always exposes a single model name, so callers never notice which engine is behind it or how it was tuned. During this project's tuning period, dozens of experiments and over a dozen experimental rows were started, stopped and switched — none of it was done by hand-clicking.

**Why vLLM?** Squeezing a 35B MoE into 8×16 GB cards takes tensor/expert parallelism plus custom kernels — the vLLM ecosystem (including the Turing-facing SM75 adaptation chain) is the inference stack that can carry this matrix of parallelism and custom kernels today, and every optimization in this repo lives on that chain.

## What you get

- **GPUStack custom backend**: run `vllm serve` inside a GPUStack model row, with 8×T10, fp8 KV cache, prefix caching, expert parallel, etc.; validated against Qwen4-35B-A3B-FP8.
- **0.35 official-base chain builder**: `docker/gpustack/` — official vllm-openai v0.35.0 base + SM75 adaptation + the four-in-one optimizations + panel layer in one image, producing the same terminal image the measured performance was taken on (every optimization is env-gated and individually revertible).
- **Standalone panel / workbench form**: the same image can start the control panel, Ultra workbench and BenchLocal verifiers via `panel-sidecar.py`.
- **SM75 adaptation layers**: pcieipc (8-card PCIe-direct allreduce) and incple (AutoRound / INC quantization whitelist); upstream QSA / FlashQLA / scheduler are enabled via environment variables.
- **Gated optimization package `vllm_sm75`**: adds files only, never overwrites upstream; `VLLM_SM75_OPT=auto` enables validated items only, `0` disables all and equals the upstream baseline.

## Measured performance (8× Tesla T10)

Panel speedtest readings (llm_speedtest, OpenAI-compatible API, general-mixed question set, 1024 output tokens per request) on 8×Tesla T10 16 GB: Qwen4-35B-A3B-FP8 · vLLM 0.35 SM75 chain · TP8 + DCP2 · KV fp8_e4m3 · max-model-len 1,048,576 · 7000 MHz memory OC · 150 W power cap. **Readings are bound to this configuration window and do not transfer to other hardware or parameters.**

> At a glance: long-context tier (131072) aggregate **17.0 → 124 tok/s (7.3×)**, ITL **-83%**; single 1M request prefill **848 s**; single-stream interaction with zero regression.

**Starting point: first deployment (2026-12-05)**

![First deployment: Qwen4's first runnable state, HC fusion not yet effective (1-way nine tiers)](assets/perf-baseline-1c-20261205.png)

- 12-05 00:34 (first deployment night, concurrency 1): Qwen4's first runnable state — **reusing the existing Qwen3.8-line optimizations (vLLM 0.34 custom chain)** as-is — average output **85.5 tok/s** ("looks like it runs, HC fusion not actually active")

**Problems exposed by the first deployment (2026-12-07 field record)**

![Problem found: 4-way long-context field record](assets/perf-baseline-4c-20261207.jpg)

- 12-07 02:19 (concurrency 4, production form before the fast-path fix): tier 131072 ITL **123.9 ms**, aggregate output only **17.0 tok/s**
- Versus the current four-in-one form (section below): long-context aggregate **124 tok/s (7.3×)**, ITL **21.0 ms (-83%)**; single stream 85.5 → 91.7 tok/s (+7.2%)

**Concurrency 4 (4-way aggregate, nine context tiers 512→131072)**

![4-way nine-tier results](assets/perf-table-4c.png)
![4-way TTFT comparison](assets/perf-4c-ttft.png)
![4-way output throughput comparison](assets/perf-4c-decode.png)

- Tier 131072: TTFT **114.0 s** (same-config base chain 176.5 s, **-35%**); aggregate output **124 tok/s** (base chain 92 tok/s, **+35%**)
- Tier 512: TTFT 0.34 s; aggregate output 269 tok/s

**Concurrency 1 (single stream)**

![1-way nine-tier results](assets/perf-table-1c.png)
![1-way prefill comparison](assets/perf-1c-prefill.png)
![1-way output comparison](assets/perf-1c-decode.png)

- Output 86–92 tok/s; prefill peak ≈7.9k tok/s (12-14 first build ≈5.0k tok/s)
- Zero regression for single-stream interaction: the four-in-one and base-chain curves overlap

**Single 1M-context request** (prompt 1,024,029 tokens, streaming): prefill completes in **848 s** (~14 min); 131072-tier regression clean; without the long-context GEMM scoring path the same request needs >20 min (extrapolated).

**Final configuration (production four-in-one set)**

| Dimension | Configuration |
|---|---|
| Hardware | 8×Tesla T10 16 GB (SM75) · PCIe Gen3 · 7000 MHz memory OC · 150 W power cap |
| Model | Qwen4-35B-A3B-FP8 (MoE, ~3B activated per token) |
| Engine | vLLM 0.35 (SM75 custom chain: upstream VLLM-SM75 base + four-in-one optimizations) |
| Parallelism | TP8 + DCP2 (a2a, interleave 64) + EP8 |
| Precision | FP8 weights · FP16 activations · KV cache fp8_e4m3 |
| Context & batching | max-model-len 1,048,576 · block 64 · batched 8192 · seqs 8 · long-prefill threshold 2048 |
| Memory | gpu-memory-utilization 0.96 · KV pool 1,326,291 tokens |
| Optimization switches (all validated, env-gated) | FI PCIe-IPC tactical cache (M=1) / HC-SP shape gate / QSA mixed prefill / 1M GEMM scoring / HC BLOCK_M / GEMM fp16 intermediate |

**Final metrics (same configuration window)**

| Scenario | TTFT | Mean ITL | Prefill | Output |
|---|---|---|---|---|
| 4-way 512 | 0.34 s | 14.66 ms | 5301 tok/s | aggregate 264 tok/s |
| 4-way 131072 | 114.5 s | 21.02 ms | 4422 tok/s | aggregate 124 tok/s |
| Single 512 | 0.17 s | 10.91 ms | 2991 tok/s | 91.7 tok/s |
| Single 131072 | 31.1 s | 11.68 ms | 4218 tok/s | 85.7 tok/s |
| Single 1M request (1,024,029 tokens) | 848 s | — | ≈1207 tok/s (end-to-end effective) | — |

> Note: comparison charts are **in-chain milestone** comparisons (vLLM 0.35 SM75 first build 12-14 / base chain before the four-in-one set 12-15 / four-in-one 12-15); the first build used 512 output tokens, the others 1024 (rates remain comparable).

## Compatibility boundary: stock vLLM × Turing

The stock `vllm/vllm-openai:v0.35.0` image **cannot run Qwen4 models on Tesla T10** (SM75, compute capability 7.5) — two source-level hard gates, with no parameter or environment escape:

1. Qwen4Exp's QSA attention implements only the bfloat16 activation path (`vllm/models/qwen4_exp/nvidia/qsa.py` raises `NotImplementedError` for non-bf16);
2. vLLM's platform layer rejects bfloat16 on GPUs below CC 8.0 (`vllm/platforms/cuda.py` raises `ValueError`).

fp16 is rejected by gate 1 and bf16 by gate 2. Model-architecture registration alone can be passed with the officially supported `--hf-overrides '{"model_type":"qwen4_exp"}'`; the twin gates below still apply. The SM75 customization chain (the upstream VLLM-SM75 adaptation layer built by this repo) exists exactly for this purpose: adapting QSA and other key paths to FP16/Turing.

## A glimpse of the platform forms

One image, several roles inside GPUStack (live screenshots: 8×T10 + GPUStack v2.3.1 + this repo's panel workbench):

**Performance monitor** — real-time 8-GPU status: P8 at idle (645/405 MHz, ~10 W per card), back to P0 on request

![Performance monitor](assets/panel-monitor.png)

**Quick chat** — single-stream interaction measured at **90.9 tok/s** average generation (0.53 s to first response)

![Quick chat](assets/panel-chat.png)

**DSH workbench** — a model-driven agent workbench (plugins / skills / sandbox, running on Qwen4-35B-A3B-FP8)

![DSH workbench](assets/panel-dsh.png)

**BenchLocal capability evaluation** — a 165-question, 9-category capability radar and per-question scores (comparable side-by-side with historical models)

![BenchLocal capability evaluation](assets/panel-benchlocal.png)

**Hardware topology** — 8-GPU P2P fully connected, PIX within groups and PHB across groups in the NUMA view

![Hardware topology](assets/panel-topology.png)

## Requirements

- 8× Tesla T10 16 GiB; host RAM ≥ 251 GiB; data disk ≥ 250 GB.
- Ubuntu 24.04, NVIDIA driver 580.178.04 (CUDA 13.0; 620.70.10 also verified — when P-State power management is enabled, the NVAPI piece must match the driver version, see `gpustack/args-034-explained-v1.md` §6), Docker 29.x, NVIDIA Container Toolkit 1.2x, GPUStack v2.3.1.
- A GPU-free build host is recommended (the build never touches the GPUs); `--memory` / `--cpu-quota` caps protect a production host.

## Build (two routes)

### Route 1: 0.34 source chain (`docker/Dockerfile.source-v2`)

Uses the upstream `vllm` v0.34.0 source tarball as pristine input (**shipped in this repo**, auto-extracted by `ADD`), layers the SM75 patch series (`docker/patch-series-v8`), overlays and the gated package on top, and uses the precompiled fast path `VLLM_USE_PRECOMPILED=1` (~3.5 minutes). It does **not** depend on the official vllm-openai image.

> Chain scope: the measured-performance readings come from **Route 2** (vLLM 0.35 SM75 custom chain + four-in-one optimizations). Both routes ship in this repo and share the same gated package and GPUStack integration layer; either build can be registered as a custom backend exactly as described in this document.

```bash
git clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
bash docker/build-034-v1.sh stage    # assemble the build context (with integrity assertions)
bash docker/build-034-v1.sh build    # docker build, produces sm75-vllm034-source-v1:latest
bash docker/build-034-v1.sh verify   # in-image self-check (vllm version + key files present)
```

Success marker: `Successfully tagged sm75-vllm034-source-v1:latest` at the tail of the build log.

**External sources are fetched by you** (not shipped): base image `docker.1ms.run/pytorch/pytorch:2.11.0-cuda13.0-cudnn9-devel`, pip mirrors (tuna/aliyun), and the precompiled fast-path wheel (`pip download vllm==0.34.0`). The repo ships the build raw materials: the 0.34 source tarball, overlays, patch series, helpers and recipes.

> Route constraint: do **not** stack any overlay other than `vllm/third_party/` onto a 0.30 base route — this repo no longer contains a 0.30 route; the 0.34 code lives in the tarball, and `vllm/third_party/` exists only so the build can assemble overlays.

### Route 2: 0.35 official-base chain (`docker/gpustack/` — the terminal image behind the measured performance)

Starts from the official `vllm/vllm-openai:v0.35.0` base (the build script pins the parent image Id and fails closed), layers the upstream VLLM-SM75 v0.1.7 build inputs (`docker/vllm-main-sm75/`, `docker/vllm-sm75-beta7/`, verbatim), TP8 geometry gates, HC fusion, engine-lite and the gated package; step 10b bakes in the five adopted runtime optimizations (HC-SP shape gate / QSA mixed prefill / 1M GEMM scoring / HC BLOCK_M / GEMM fp16 — all env-gated, default off; byte-identical behaviour when unset); the panel layer is part of the same image (console / DSH workbench / BenchLocal verifiers / LMCache admin). **Terminal image = official base + at most 2 COPY layers.**

```bash
# Place the two required offline build items per docker/gpustack/vendor/README.md and verify their sha256
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx  # stage the whitelisted context only (with COPY-source assertions)
python3 docker/gpustack/build-gpustack.py --iidfile build.iid      # stage → build → post-build gates
```

Post-build gates (automatic): in-image self-checks (upstream chain seal, SM75 extension cubins, panel and sidecar present), `SM75_VERSION` echo, appended layers ≤2, image size ≤40 GB, pinned parent Id.

## Register the backend version in GPUStack

Run server / worker with the official `quay.io/gpustack/gpustack:v2.3.1` image (server control plane on :8180, workers with GPUs). When registering the custom backend version, fill in:

- **Version name**: `sm75-qwen4-dshcfg-v1-custom` (numeric form plus the `-custom` suffix tells the platform the image has no Ray)
- **Image**: `sm75-vllm034-source-v1:latest` (or your built tag)
- **Entrypoint override**: `python3 /opt/vllm-sm75/panel-sidecar.py python3 -m vllm.entrypoints.cli.main serve` (behaves like leaving it empty when the panel switch is off)
- **Framework**: CUDA

Per-field rationale: see [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md).

## Deploy a model

Paste whole blocks into the model row's "Backend parameters" and "Environment variables":

- Parameters: `gpustack/args-paste-v1.txt` (route A: keep images, disable video). One item per line; no spaces or tabs inside a line; values use the `=` form, JSON values must be `--flag={…}` with the brace glued to the equals sign.
- Environment variables: `gpustack/env-paste-v1.txt`. The last line `GPUSTACK_MODEL_VRAM_CLAIM` is mandatory — without it the platform estimates an oversized VRAM demand and the model stays queued with no error shown.
- For panel / workbench / verifiers: also paste `gpustack/env-paste-panel-v1.txt`.
- **Per-item explanation (what each parameter / env var does, how to pick its value, what changes if you tweak it)**: see [gpustack/args-034-explained-v1.md](gpustack/args-034-explained-v1.md).

After editing a paste block, run `bash gpustack/lint-paste-v1.sh` for the structural guard (line form / key uniqueness / line counts / trailing-arg exclusion gates).

## License and attribution

All inference capability comes from upstream projects (vLLM, VLLM-SM75, FlashInfer, etc.); this repo only adapts and packages. Upstream files stay verbatim and their license headers are preserved. See [NOTICE](NOTICE) and [LICENSE](LICENSE).