# vLLM-SM75 × GPUStack Custom Backend · Two-Line Engine Overview (SM75 vLLM mainline · Pure-RT)

[中文](README.md) · [Summary](#summary) · [Which version](#which-line) · [Panel & Probe](#panel--probe-standalone-stack) · [Benchmarks](#benchmarks) · [Quick Start](#quick-start) · [Features](#key-features) · [Docs](#docs) · [Credits](#credits) · [License](#license)

## Summary

Bring two SM75 (NVIDIA Turing: Tesla T4 / T10) inference engine lines into GPUStack as a custom backend, with a standalone panel stack and a thin probe layer. Source-only delivery: inference capability comes from upstream projects; this repository provides adapters, build recipes and panel/probe artifacts.

- **Two active lines**: **SM75 vLLM mainline** (vLLM 0.35 + SM75 custom chain, 8×T10 TP8) and **Pure-RT** ([fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1 clean tree, 8×T10).
- **Standalone panel**: `sm75-panel:v49` (`sha256:56c834d28f21f4269923cec9b0c17a549824f493d3abe784b8489d6decf72f05`, 4,925,394,359 B, 14 layers): top-bar layout rework, host metrics on the top KPI strip, SQL benchmark page visual redesign, monitoring time-series persistence (24 h, configurable), DSH-style composer with custom drag-resize handle (top-pinned, drag up to grow, hard max height min(40vh, 360px × UI scale)), tri-state send button (disabled grey state when input is empty and no attachment); defined under `docker/gpustack/panel/` (Dockerfile + compose + [deployment guide](docs/panel-deploy.md)).
- **Unified probe**: `vllm-sm75-rt:v0.2.1-clean-probe-r6c` (`sha256:886a37e466e6…`, about 2.16 GB): top-level `host` object with 17 keys, startup-arg whitelist, GPU/engine/prefix-cache metrics; report interval clamped to [0.5,4] s (lower bound 0.5 since r6c); P8 supervisor metrics reader works in containers without curl; 467 tests (224 Python + 243 shell), all pass.
- **fastllm (FL) line archived**: no longer updated or released (history in [docs/engines/fl.md](docs/engines/fl.md)).
- **Build prerequisites (stated plainly)**: large offline build artifacts are **not** bundled (see Quick Start); the panel image is produced by the build recipe in this repo and cannot be built from a plain clone.

## Which line

| Engine | Status | Hardware | Engine version | Docs |
|---|---|---|---|---|
| **SM75 vLLM mainline** | Active | 8×T10 (TP8 + EP8 + DCP4); 4×T10 compatible path | vLLM 0.35 + SM75 custom chain (gated optimizations, NVFP4 KV, DFlash2 speculative) | [docs/engines/sm75.md](docs/engines/sm75.md) |
| **Pure-RT** | Active | 8×T10 (TP8 + EP4 + DCP4) | Upstream v0.2.1 (commit `de34a498`) + probe thin layer r6c | [docs/engines/rt.md](docs/engines/rt.md) |
| fastllm (FL) | Archived | — | — | [docs/engines/fl.md](docs/engines/fl.md) |

## Panel & Probe (standalone stack)

- **Panel image** `sm75-panel:v49`: standalone container, no longer merged into the engine image; compose at [docker/gpustack/panel/docker-compose.stack.yml](docker/gpustack/panel/docker-compose.stack.yml), full deployment guide at [docs/panel-deploy.md](docs/panel-deploy.md), stack notes and production differences at [docker/gpustack/panel/README-stack.md](docker/gpustack/panel/README-stack.md), env template `.env.stack.example`.
- **Probe thin layer**: `docker/gpustack/panel/probe/` (`probe_core.py`, `sm75_engine_probe.py`, `deploy/deploy-probe.sh`; P8 artifacts under `probe/p8/`); frame protocol and fields in [docker/gpustack/panel/probe/README.md](docker/gpustack/panel/probe/README.md).
- **RT upstream**: `fishensw/VLLM-SM75` v0.2.1 (commit `de34a498`) clean tree + probe r6c image.
- **Integration**: engines register as GPUStack custom backends (fields in [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)); the probe reports frames to the panel.

## Benchmarks

- Full tables: [docs/perf-sm75.md](docs/perf-sm75.md) — 8×Tesla T10 16 GiB (SM75, memory 7000 MHz); each table is bound to its listed test date and configuration.
- **SM75 mainline** (2026-12-22 to 12-24 test records, DF2 speculative profile): 131072-tier panel prefill **1c 6,499.65 / 4c 6,564.16 tok/s**; prefill mean 1c 6,322.55 / 4c 6,935.18 tok/s.
- **Pure-RT v0.2.1 + probe r6c**: not re-measured in this release; the 2026-12-25 record (v0.2.0.0 chain) is in [docs/engines/rt.md](docs/engines/rt.md).
- Release comparison and upgrade notes: [docs/releases/pkg-v1.25-sm75.en.md](docs/releases/pkg-v1.25-sm75.en.md), [docs/releases/pkg-v1.25-rt.en.md](docs/releases/pkg-v1.25-rt.en.md) (items without a same-protocol run are marked "not measured in this release"; the previous [v1.24 SM75](docs/releases/pkg-v1.24-sm75.en.md) / [v1.24 RT](docs/releases/pkg-v1.24-rt.en.md) notes are kept).

## Quick Start

> Requirements: 8×Tesla T10 16 GiB; host RAM ≥ 251 GiB (hard gate for SM75 mainline engram `cpu_offload`); Ubuntu 24.04, NVIDIA driver 580.178.04, Docker 29.x, GPUStack v2.3.1.

**Route A · SM75 vLLM mainline** (build recipe under `docker/gpustack/`):

First provide the 2 offline artifacts per [docker/gpustack/vendor/README.md](docker/gpustack/vendor/README.md) (not bundled): `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` (`pkg-v1.20` release asset `vendor-harness-0.3.0-rc.4.tar.gz`) and `python/duckdb-1.5.6-cp314-…whl` (PyPI `duckdb==1.5.6`).

```bash
git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
# place the 2 artifacts under docker/gpustack/vendor/ and verify sha256
cd docker/gpustack/vendor && sha256sum -c --ignore-missing SHA256SUMS && cd ../../..
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx   # assemble whitelisted context (with COPY-source assertions)
python3 docker/gpustack/build-gpustack.py --tag vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5
docker tag <iid> vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5   # tag manually from the trailing BUILT sha256:<iid>
```

Success markers: trailing `GATE_SUMMARY fails=0` and `BUILT sha256:…`; post-build gates verify upstream chain, layer count, size and parent image id. Then register the backend per [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md), paste [gpustack/args-paste-v1.txt](gpustack/args-paste-v1.txt) and [gpustack/env-paste-v1.txt](gpustack/env-paste-v1.txt), and run `bash gpustack/lint-paste-v1.sh`. 4×T10 path: [docs/tp4-4card.md](docs/tp4-4card.md).

**Route B · Standalone panel stack** (`docker/gpustack/panel/`):

```bash
cd docker/gpustack/panel
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
cp .env.stack.example .env   # fill the required placeholders noted in the template
# the 4 search-stack images are not in the repo: docker load them first (or provide ./vendor/{firecrawl,searxng} source trees and drop --no-build)
docker compose -f docker-compose.stack.yml up -d --no-build --pull never
# panel only: docker compose -f docker-compose.stack.yml up -d sm75-panel
```

Panel URL: `http://<host>:${SM75_PANEL_PORT:-1615}/`. Full deployment steps (images, `.env`, probe thin layer, first-start verification, FAQ, upgrade/rollback, parameter cross-check table) are in [docs/panel-deploy.md](docs/panel-deploy.md).

> **Build prerequisites (stated plainly)**: Route A needs the 2 files listed in `docker/gpustack/vendor/README.md` first (0.3.0-rc.4 harness tarball from the `pkg-v1.20` release asset; duckdb wheel from PyPI) plus `sha256sum -c --ignore-missing SHA256SUMS`; building panel `sm75-panel:v49` additionally needs the `vendor/{lo26,ipsenav,node,python,pnpm,harness}` spares and the `dsh-seed` preset plugin bundle (about 126 MB), none bundled (see `vendor/README.md` and `README-stack.md`). Route B's 4 compose `build:` contexts (`./vendor/firecrawl`, `./vendor/firecrawl/apps/playwright-service-ts`, `./vendor/firecrawl/apps/nuq-postgres`, `./vendor/searxng`) are not in the repo: `docker load` the 4 search-stack images first (or provide the source trees), then run `docker compose up -d --no-build --pull never` (or just the panel: `docker compose up -d sm75-panel`). A plain clone is therefore **not** enough to build or start the stack. For the RT line, start from the upstream clean tree; model setup and env are in [docs/engines/rt.md](docs/engines/rt.md).

## Key Features

| Module | Notes |
|---|---|
| SM75 vLLM mainline | vLLM 0.35 + SM75 custom chain: TP8 + EP8 + DCP4, NVFP4 KV, DFlash2 speculative decoding, individually switchable optimization gates; full args/env tables in [docs/engines/sm75.md](docs/engines/sm75.md) |
| Pure-RT | Upstream VLLM-SM75 v0.2.1 (`de34a498`) clean tree; probe thin layer r6c |
| Standalone panel | `sm75-panel:v49` (14 layers): monitoring (3 host cards + GPUs), quick chat (full thinking-level set, per-message token info), workbench, speedtest/SQL/BenchLocal, plugins; top-bar layout rework, host metrics on the top KPI strip, SQL benchmark page visual redesign, 0.5 s GPU realtime polling, assistant reply bubble cards, monitoring time-series persistence (24 h, configurable), DSH-style composer with custom drag-resize handle (top-pinned, drag up to grow, hard max height min(40vh, 360px × UI scale)), tri-state send button (disabled grey state when input is empty and no attachment) |
| Unified probe | r6c: `host` 17 keys, startup-arg whitelist (`engine.startup.args`), GPU/engine/cache metrics; interval clamped to [0.5,4] s; P8 supervisor works in containers without curl |
| Registration & guards | Backend version card, args/env paste blocks and lint guard (`gpustack/`) |
| 4-card path | SM75 4×T10 TP4 ([docs/tp4-4card.md](docs/tp4-4card.md)) |

## Docs

| Document | Content |
|---|---|
| [docs/README.md](docs/README.md) | Docs index |
| [docs/panel-deploy.md](docs/panel-deploy.md) | Standalone panel stack and probe deployment guide |
| [docs/engines/sm75.md](docs/engines/sm75.md) | SM75 mainline: image, args/env, notes, final profiles |
| [docs/engines/rt.md](docs/engines/rt.md) | Pure-RT: v0.2.1, probe r6c, panel integration |
| [docs/engines/fl.md](docs/engines/fl.md) | fastllm line (archive notice) |
| [docs/perf-sm75.md](docs/perf-sm75.md) | Full benchmark tables |
| [docs/platform.md](docs/platform.md) | Platform screenshots |
| [docs/tp4-4card.md](docs/tp4-4card.md) | 4×T10 TP4 compatible path |
| [docs/releases/pkg-v1.25-sm75.en.md](docs/releases/pkg-v1.25-sm75.en.md) | v1.25 SM75 release notes ([中文](docs/releases/pkg-v1.25-sm75.md)) |
| [docs/releases/pkg-v1.25-rt.en.md](docs/releases/pkg-v1.25-rt.en.md) | v1.25 RT release notes ([中文](docs/releases/pkg-v1.25-rt.md)) |
| [docs/releases/pkg-v1.24-sm75.en.md](docs/releases/pkg-v1.24-sm75.en.md) | v1.24 SM75 release notes ([中文](docs/releases/pkg-v1.24-sm75.md)) |
| [docs/releases/pkg-v1.24-rt.en.md](docs/releases/pkg-v1.24-rt.en.md) | v1.24 RT release notes ([中文](docs/releases/pkg-v1.24-rt.md)) |
| [docker/gpustack/panel/README-stack.md](docker/gpustack/panel/README-stack.md) | Panel stack deployment |
| [docker/gpustack/panel/probe/README.md](docker/gpustack/panel/probe/README.md) | Probe frame fields and deployment |
| [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md) | Backend version card |
| [docker/gpustack/vendor/README.md](docker/gpustack/vendor/README.md) | Offline build artifacts placement |
| [NOTICE.md](NOTICE.md) · [LICENSE](LICENSE) | Attribution and license |

## Credits

- **fishensw / VLLM-SM75** (SM75 adaptation chain and Pure-RT upstream), **vLLM** (0.35 base), **FlashInfer** (PCIe-IPC allreduce), **FlashQLA-SM75 (1CatAI)** and **vllm-turing (cookjohn)** (GDN/tensor-core kernels), **LMCache**.
- **gengchaogit/llm_speedtest**, **wangxian001/SQL_LLM_benchmark**, **DeepSeek DSH**, **DuckDB**, **ztxz16/fastllm** (FL historical line).
- Full list and original license notices: [NOTICE.md](NOTICE.md).

## License

Apache License 2.0 (see [LICENSE](LICENSE)); upstream headers and bundled license notices are preserved. Use GitHub Issues and Releases for questions and feedback.
