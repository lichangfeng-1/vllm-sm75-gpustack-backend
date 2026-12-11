# vLLM-SM75 × GPUStack Custom Backend

Bring the SM75 build of vLLM (optimized for NVIDIA Turing cards) into GPUStack as a custom backend, so Turing-class cards such as the Tesla T4 / T10 can run large models inside GPUStack. This repository is a **source-only delivery repo**: inference capability comes from upstream vLLM and the VLLM-SM75 project; this repo only provides adaptation, packaging and build recipes, and does not redistribute model weights.

## What you get

- **GPUStack custom backend**: run `vllm serve` inside a GPUStack model row, with 8×T10, fp8 KV cache, prefix caching, expert parallel, etc.; validated against Qwen4-35B-A3B-FP8.
- **Standalone panel / workbench form**: the same image can start the control panel, Ultra workbench and BenchLocal verifiers via `panel-sidecar.py`.
- **SM75 adaptation layers**: pcieipc (8-card PCIe-direct allreduce) and incple (AutoRound / INC quantization whitelist); upstream QSA / FlashQLA / scheduler are enabled via environment variables.
- **Gated optimization package `vllm_sm75`**: adds files only, never overwrites upstream; `VLLM_SM75_OPT=auto` enables validated items only, `0` disables all and equals the upstream baseline.

## Requirements

- 8× Tesla T10 16 GiB; host RAM ≥ 251 GiB; data disk ≥ 250 GB.
- Ubuntu 24.04, NVIDIA driver 580.178.04 (CUDA 13.0), Docker 29.x, NVIDIA Container Toolkit 1.2x, GPUStack v2.3.1.
- A GPU-free build host is recommended (the build never touches the GPUs); `--memory` / `--cpu-quota` caps protect a production host.

## Build (single route: the 0.34 source chain)

This repo maintains exactly one build route: the **0.34 source chain** (`docker/Dockerfile.source-v2`). It uses the upstream `vllm` v0.34.0 source tarball as pristine input (**shipped in this repo**, auto-extracted by `ADD`), layers the SM75 patch series (`docker/patch-series-v8`), overlays and the gated package on top, and uses the precompiled fast path `VLLM_USE_PRECOMPILED=1` (~3.5 minutes). It does **not** depend on the official vllm-openai image.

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