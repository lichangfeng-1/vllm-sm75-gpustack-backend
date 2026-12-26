# vLLM-SM75 × GPUStack Custom Backend · Three-Engine Overview

Bring SM75-optimized (NVIDIA Turing) inference engines into GPUStack as a custom backend so Tesla T4 / T10 cards serve large models inside GPUStack. This is a **pure source-code delivery repo**: inference capability comes from upstream — vLLM 0.35 and [VLLM-SM75](https://github.com/fishensw/VLLM-SM75) (v0.1.7 as main-line build inputs; the RT-line Pure-RT engine ships in the same source at v0.2.0.0), [fastllm](https://github.com/ztxz16/fastllm) (v1.9.3; community four-card reproduction branch [shenyan-008/fastllm](https://github.com/shenyan-008/fastllm), branch `pr/qwen4-sm75-fp8-nvfp4-ssd-v5`), and the official base image `vllm/vllm-openai:v0.35.0`. This repo only adapts, packages and ships build recipes; model weights are not redistributed.

## Why GPUStack? Why multiple engines?

**Why GPUStack on a single 8-card box?** Starting an engine directly is quicker to try — getting it running is a one-day job, but turning it into a manageable, reproducible, rollback-able service is the part you live with long-term. GPUStack custom backends take over any customized image; model rows, start/stop and routing are fully API-driven, so an AI agent can collaborate end to end — every step leaves a trace, is readable back and assertable. Coexisting configurations with history make A/B debugging cheap; a unified routing gateway always exposes one model name while the engine underneath keeps changing. Dozens of experiments and more than ten model-row switches during tuning were never hand-clicked.

**Why three engine lines?** A 35B MoE only fits into 8×16 GB cards through tensor/expert parallelism plus custom kernels — the vLLM ecosystem (with the SM75 adaptation chain) is the only stack today carrying both, so all SM75-line optimizations live there. Pure-RT and fastllm are comparison lines: on the same hardware and the same panel form factor they expose each engine's latency/throughput profile (RT is steadier without speculation on long 4-concurrency tiers; FL answers faster on four cards with short context) and keep the panel and deployment toolchain generic across three engine forms.

## Three engines at a glance

| Engine | What it is | Cards | Docs | Representative numbers (window-bound) |
|---|---|---|---|---|
| **SM75 vLLM** (main line) | vLLM 0.35 SM75 chain: gated optimization pack (HC fusion / DCP4 / NVFP4 KV / DFlash2 speculation) + integrated panel | 8×T10 (TP8+EP8+DCP4); 4×T10 compat path | [docs/engines/sm75.md](docs/engines/sm75.md) | Panel 9-tier 1c avg prefill 6322.55, output avg 109.84 tok/s; 131072 tier prefill 6499.65 (DF2 speculation, 2026-12-22 window) |
| **Pure-RT** | Pure-RT v0.2.0.0 (same-source v0.2.0.0 sources of fishensw/VLLM-SM75) + vision 999/413 patch + this repo's panel-merge layers (P8 chain / D2 fix baked in) | 8×T10 (TP8+EP4+DCP4) | [docs/engines/rt.md](docs/engines/rt.md) | Panel 9-tier 1c avg prefill 6916.28, output 97.97 tok/s (no speculation, 2026-12-25 window) |
| **fastllm** | ftllm 1.9.3 + community reproduction branch v5 (FP8×NVFP4×SSD prefix cache, built in one pass) + panel-merge layers (`python -m ftllm.cli server`) | 4×T10 (TP4) | [docs/engines/fl.md](docs/engines/fl.md) | Panel 9-tier 1c avg prefill 8932.82, output 186.47 tok/s (2026-12-25 window) |

> Every number is bound to its hardware + image + parameter window — do not transfer it across setups. All three current images are the 2026-12-26 true-baseline rebuilds (on-card smoke passed; tags and fingerprints in each engine doc), while the 9-tier numbers come from pre-rebuild same-config windows. Full 9-tier tables, milestones and historical charts: [docs/perf-sm75.md](docs/perf-sm75.md).

## Minimum reproduction path (SM75 main line, five steps)

1. **Fetch build inputs**: the base image `vllm/vllm-openai:v0.35.0` and the node image are fetched by the builder; the two vendored offline items go per [docker/gpustack/vendor/README.md](docker/gpustack/vendor/README.md) with sha256 checks (the harness bundle ships in the `pkg-v1.20` Release assets).
2. **Build**:
   ```bash
   git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
   cd vllm-sm75-gpustack-backend
   python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx   # assembles the allow-list context (COPY-source assertions included)
   python3 docker/gpustack/build-gpustack.py --tag vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5
   # --context / --tag / --iidfile are mutually exclusive; --tag only sets the SM75_VERSION string and does not create a docker tag (to avoid overwriting), so tag the BUILT sha256:<iid> yourself:
   docker tag <iid> vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5
   ```
   Success markers: `GATE_SUMMARY fails=0` and `BUILT sha256:…` at the log tail. Post-build gates self-check the upstream seal, ≤2 appended layers, ≤40 GB size and the pinned parent image id. Outside China, override the node mirror with the official source: `--build-arg NODE_IMAGE=docker.io/library/node@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54` (digest pinned in the recipe, identical content).
3. **Start GPUStack and register the backend version**: run server/worker from the official `quay.io/gpustack/gpustack:v2.3.1`; the six registration fields with reasons are in [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md) (version name carries `-custom`, image is the full tag, entrypoint override `python3 /opt/vllm-sm75/panel-sidecar.py python3 -m vllm.entrypoints.cli.main serve`, framework CUDA, run command empty).
4. **Deploy the model**: paste [gpustack/args-paste-v1.txt](gpustack/args-paste-v1.txt) (30 lines) into backend parameters and [gpustack/env-paste-v1.txt](gpustack/env-paste-v1.txt) (70 lines; the VRAM/RAM claim pair is mandatory — recompute per machine) into environment variables. Fix the draft-model absolute path inside `--speculative-config` to your own disk. After any manual edit run `bash gpustack/lint-paste-v1.sh`. Per-flag meanings: [docs/engines/sm75.md](docs/engines/sm75.md).
5. **Verify**: `GET /v1/models` shows `max_model_len` not clamped to 8192 and the served name echoed; the panel port (default 1615, read from env) returns 200 on `/`; the full gate/probe table is in the version card §六.

RT / FL lines register the same way (their entrypoint comes from the backend-version key); parameter blocks and Release notes are linked from each engine doc.

## Requirements

- 8×Tesla T10 16 GiB/card (main line); host RAM ≥ 251 GiB (engram CPU-offload hard gate); ≥ 250 GB data disk.
- Ubuntu 24.04, NVIDIA driver 580.178.04 (CUDA 13.0; 620.70.10 also verified — with host-level P-State enabled the NVAPI file must match the driver version), Docker 29.x, NVIDIA Container Toolkit 1.2x, GPUStack v2.3.1.
- Build host ideally GPU-free; cap with `--memory`/`--cpu-quota` to protect the production host.

## Performance and ledger

- **Three production tiers (SM75 line, config dimension)**: DF2 speculation (FP8 weights × NVFP4 KV × `SM75_NVFP4_MAX_LOCAL=8192`), no-speculation tier, FP8×FP8 rollback — the line now runs a single image `v0.1.7-cn-rebuild-v1-panel-v5` (2026-12-26 true-baseline rebuild); tiers differ only in args/env. Comparison table and tier derivation in [docs/engines/sm75.md](docs/engines/sm75.md) §六.
- **Full 9-tier tables / milestones / charts**: [docs/perf-sm75.md](docs/perf-sm75.md)
- **Optimization ledger (adopted / rejected / pending, all items)**: [docs/ledger.md](docs/ledger.md) — 56 items evaluated on 8×T10: 25 adopted, 27 rejected, 4 pending.
- **Panel screenshots (monitor / chat / workbench / benchmark / topology)**: [docs/platform.md](docs/platform.md)
- **Four-card TP4 compatibility path**: [docs/tp4-4card.md](docs/tp4-4card.md)

## Repository layout

```
├── README.md / README.en.md      this file (three-engine overview + repro entry)
├── LICENSE / NOTICE               Apache-2.0 and upstream attribution list
├── assets/                        performance charts and panel shots (referenced from docs/)
├── docs/                          engine guides, full tables, ledger, restructure plan, repro audit
│   └── engines/{sm75,rt,fl}.md    per engine: args table + env table + caveats + perf summary
├── gpustack/                      backend registration card + four paste blocks + lint guard
└── docker/
    ├── gpustack/                  delivery build chain: engine thin layers / payload gate pack /
    │                              panel payload / rt-panel-v3 / fastllm / vendor / build scripts
    ├── vllm-main-sm75/            upstream SM75 source-chain inputs (FlashQLA + patches, verbatim)
    ├── vllm-sm75-beta7/           upstream overlay (patches + four-card profile cards)
    └── v0.1.7/                    upstream build-script fragments
```

## Build-chain notes (detail)

The SM75 main line bases on the official `vllm/vllm-openai:v0.35.0` (the build script pins the parent image id and fails on mismatch), then stacks the upstream VLLM-SM75 v0.1.7 build inputs, the TP8 geometry gate, HC fusion, engine-lite and the gated pack `vllm_sm75` (inside the image at `payload/`; additive only, never overwriting upstream files; `VLLM_SM75_OPT=auto` enables verified items only, `0` restores baseline behavior). Steps 10b–10p add build-time optimization thin layers (config-pack binding / E4 sharded sampling / FP8 window gate / DCP FI AG-RS / panel port from env / startup warmup / WMMA prefill / fused_fragments / Direct DCP / NVFP4 unlock and MAX_LOCAL gate / DFlash2 deep adaptation) — all env-gated and individually revertible. **Final image = official base + at most 2 COPY layers.** The current baseline is the 2026-12-26 true-baseline rebuild chain: `vllm/vllm-openai:v0.35.0` → this repo's build chain + optimization layers → post-W12 panel-merge layer, shipped as tag `v0.1.7-cn-rebuild-v1-panel-v5`. The BenchLocal verifier runtime layer is `docker/gpustack/Dockerfile.bench`; RT/FL panel layers live in `docker/gpustack/rt-panel-v3/` and `docker/gpustack/fastllm/`.

## License and attribution

All inference capability comes from upstream projects (vLLM, [VLLM-SM75](https://github.com/fishensw/VLLM-SM75), [fastllm](https://github.com/ztxz16/fastllm), FlashInfer, etc.); this repo only adapts and packages. Upstream files stay verbatim with license headers intact — see [NOTICE](NOTICE) and [LICENSE](LICENSE).
