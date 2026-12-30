# vLLM-SM75 × GPUStack Custom Backend · Two-Line Engine Overview (SM75 vLLM mainline · Pure-RT)

[中文](README.md) · [Summary](#summary) · [Which version](#which-line) · [Panel & Probe](#panel--probe-standalone-stack) · [Benchmarks](#benchmarks) · [Quick Start](#quick-start) · [Features](#key-features) · [Docs](#docs) · [Credits](#credits) · [License](#license)

## Summary

Bring two SM75 (NVIDIA Turing: Tesla T4 / T10) inference engine lines into GPUStack as a custom backend, with a standalone panel stack and a thin probe layer. Source-only delivery: inference capability comes from upstream projects; this repository provides adapters, build recipes and panel/probe artifacts.

- **Two active lines**: **SM75 vLLM mainline** (vLLM 0.35 + SM75 custom chain, 8×T10 TP8) and **Pure-RT** ([fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1 clean tree, 8×T10).
- **Standalone panel**: `sm75-panel:v53` (`sha256:187407b889c83d7afa6bb956adde3e098ed04435c4d75d3b117da9761a9cecff`, 4,926,331,761 B, 14 layers): top-bar layout rework, host metrics on the top KPI strip, SQL benchmark page visual redesign, monitoring time-series persistence (24 h, configurable), DSH-style composer with custom drag-resize handle (top-pinned, drag up to grow, hard max height min(40vh, 360px × UI scale)), tri-state send button (disabled grey state when input is empty and no attachment); defined under `docker/gpustack/panel/` (Dockerfile + compose + [deployment guide](docs/panel-deploy.md)).
- **Unified probe**: `vllm-sm75-rt:v0.2.1-clean-probe-r6c` (`sha256:886a37e466e6…`, about 2.16 GB): top-level `host` object with 17 keys, startup-arg whitelist, GPU/engine/prefix-cache metrics; report interval clamped to [0.5,4] s (lower bound 0.5 since r6c); P8 supervisor metrics reader works in containers without curl; 467 tests (224 Python + 243 shell), all pass.
- **fastllm (FL) line archived**: no longer updated or released (history in [docs/engines/fl.md](docs/engines/fl.md)).
- **Build and deploy routes**: `sm75-panel:v53` can be loaded zero-build from Release assets (Route B1) or built with the recipe in this repo (Route B2, needs network for base image/apt/pip); `dsh-seed` and `vendor/{python,pnpm,node}` are bundled, while `vendor/{lo26,ipsenav}` and `harness` come from Release assets via `docker/gpustack/scripts/prefetch-panel-assets-v1.sh` (see Quick Start).

## Which line

| Engine | Status | Hardware | Engine version | Docs |
|---|---|---|---|---|
| **SM75 vLLM mainline** | Active | 8×T10 (TP8 + EP8 + DCP4); 4×T10 compatible path | vLLM 0.35 + SM75 custom chain (gated optimizations, NVFP4 KV, DFlash2 speculative) | [docs/engines/sm75.md](docs/engines/sm75.md) |
| **Pure-RT** | Active | 8×T10 (TP8 + EP4 + DCP4) | Upstream v0.2.1 (commit `de34a498`) + probe thin layer r6c | [docs/engines/rt.md](docs/engines/rt.md) |
| fastllm (FL) | Archived | — | — | [docs/engines/fl.md](docs/engines/fl.md) |

## Panel & Probe (standalone stack)

- **Panel image** `sm75-panel:v53`: standalone container, no longer merged into the engine image; compose at [docker/gpustack/panel/docker-compose.stack.yml](docker/gpustack/panel/docker-compose.stack.yml), full deployment guide at [docs/panel-deploy.md](docs/panel-deploy.md), stack notes and production differences at [docker/gpustack/panel/README-stack.md](docker/gpustack/panel/README-stack.md), env template `.env.stack.example`. Three ways to get the image: Release `panel-v53` parts + `docker load` (`docker/gpustack/scripts/load-panel-image-v1.sh`, B1) / self-build (B2) / local copy; from-zero guide: [docs/panel-deploy-from-zero.en.md](docs/panel-deploy-from-zero.en.md).
- **Probe thin layer**: `docker/gpustack/panel/probe/` (`probe_core.py`, `sm75_engine_probe.py`, `deploy/deploy-probe.sh`; P8 artifacts under `probe/p8/`); frame protocol and fields in [docker/gpustack/panel/probe/README.md](docker/gpustack/panel/probe/README.md).
- **RT upstream**: `fishensw/VLLM-SM75` v0.2.1 (commit `de34a498`) clean tree + probe r6c image.
- **Integration**: engines register as GPUStack custom backends (fields in [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)); the probe reports frames to the panel.

## Benchmarks

- Full tables: [docs/perf-sm75.md](docs/perf-sm75.md) — 8×Tesla T10 16 GiB (SM75, memory 7000 MHz); each table is bound to its listed test date and configuration.
- **SM75 mainline** (2026-12-22 to 12-24 test records, DF2 speculative profile): 131072-tier panel prefill **1c 6,499.65 / 4c 6,564.16 tok/s**; prefill mean 1c 6,322.55 / 4c 6,935.18 tok/s.
- **Pure-RT v0.2.1 + probe r6c**: not re-measured in this release; the 2026-12-25 record (v0.2.0.0 chain) is in [docs/engines/rt.md](docs/engines/rt.md).
- Release comparison and upgrade notes: [docs/releases/pkg-v1.25-sm75-v0.1.7.en.md](docs/releases/pkg-v1.25-sm75-v0.1.7.en.md), [docs/releases/pkg-v1.25-rt-v0.2.1.en.md](docs/releases/pkg-v1.25-rt-v0.2.1.en.md) (items without a same-protocol run are marked "not measured in this release"; the previous [v1.24 SM75](docs/releases/pkg-v1.24-sm75.en.md) / [v1.24 RT](docs/releases/pkg-v1.24-rt.en.md) notes are kept).

## Quick Start

> Requirements: 8×Tesla T10 16 GiB; host RAM ≥ 251 GiB (hard gate for SM75 mainline engram `cpu_offload`); Ubuntu 24.04, NVIDIA driver 580.178.04, Docker 29.x, GPUStack v2.3.1.

**Route A · SM75 vLLM mainline** (build recipe under `docker/gpustack/`):

`python/duckdb-…whl`, `pnpm` and `node` are bundled; only `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` must be downloaded from the Release and renamed (see [docker/gpustack/vendor/README.md](docker/gpustack/vendor/README.md)):

```bash
git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
curl -fL -o docker/gpustack/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz \
  https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v53/vendor-harness-0.3.0-rc.4.tar.gz
cd docker/gpustack/vendor && sha256sum -c --ignore-missing SHA256SUMS && cd ../../..
python3 docker/gpustack/build-gpustack.py --iidfile /tmp/sm75-build.iid   # stages the whitelisted context and builds (prints COPY_SOURCES_OK)
# stage context only, no build (mutually exclusive with --iidfile/--tag): python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx
docker tag "$(cat /tmp/sm75-build.iid)" vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5   # candidate builds use --iidfile then tag
```

> Base pin: `build-gpustack.py` defaults to `--base-id sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56` (the image Id / config digest of base image `vllm/vllm-openai:v0.35.0`, not a registry manifest digest); if the local tag digest drifts, run `docker pull vllm/vllm-openai:v0.35.0` and take the actual Id via `docker image inspect vllm/vllm-openai:v0.35.0 --format '{{.Id}}'`, then pin with `--base-id sha256:<actual-id>` (default expectation `626d4b15…`; `--base <img>` changes the base image). duckdb re-download command: see `vendor/README.md`.

Success markers: trailing `GATE_SUMMARY fails=0` and `BUILT sha256:…`; post-build gates verify upstream chain, layer count, size and parent image id. Then register the backend per [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md), paste [gpustack/args-paste-v1.txt](gpustack/args-paste-v1.txt) and [gpustack/env-paste-v1.txt](gpustack/env-paste-v1.txt), and run `bash gpustack/lint-paste-v1.sh`. 4×T10 path: [docs/tp4-4card.md](docs/tp4-4card.md).

**Route B · Standalone panel stack** (`docker/gpustack/panel/`):

**B1 · one-command load (zero build, recommended)**

1. From Release `panel-v53`, download `ASSETS-SHA256SUMS-v1.txt` and `sm75-panel-v53.tar.gz.part-*` (each part ≤1.9 GiB) into `<repo>/.panel-assets/` (or skip this step and let the step-2 script download them).
2. `bash docker/gpustack/scripts/load-panel-image-v1.sh` (manual equivalent: `cat sm75-panel-v53.tar.gz.part-* | gzip -dc | docker load`).
3. Fingerprint: `docker image inspect sm75-panel:v53 --format '{{.Id}} {{.Size}}'` → `sha256:187407b8… 4926331761`.
4. Start the panel:
```bash
cd docker/gpustack/panel
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
cp .env.stack.example .env   # fill the required placeholders noted in the template (see docs/panel-deploy-from-zero.en.md §5, 4 required items)
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
# --no-deps: start the panel only, skipping search-stack dependencies such as firecrawl-api; without the search-stack images Firecrawl/SearXNG features are unavailable
```
5. Verify: `docker compose ps` healthy; `curl -fsS http://127.0.0.1:1615/` returns HTML; full stack and probe in [docs/panel-deploy.md](docs/panel-deploy.md). Panel URL: `http://<host>:${SM75_PANEL_PORT:-1615}/`.

**B2 · self-build (prefetch → build; needs network for base/apt/pip/npm)**

```bash
bash docker/gpustack/scripts/prefetch-panel-assets-v1.sh          # download+verify lo26/ipsenav/harness, assemble .panel-build-ctx/; --dry-run previews
cd docker/gpustack/vendor && sha256sum -c --ignore-missing SHA256SUMS && cd ../../..
docker build -f .panel-build-ctx/panel/Dockerfile.sm75-panel -t sm75-panel:v53 .panel-build-ctx
```
Success markers (log tail): `PANEL_VERSION_OK`, `SHAS_OK`, `NODE_CHECK_OK`, `PLUGIN_VERSION_OK`, `THREE_PLUGIN_SEED_OK`, `PRESET_DRIFT_CHECK_OK`, `VENV_IMPORTS_OK`. Script usage: [docker/gpustack/scripts/README.md](docker/gpustack/scripts/README.md).

> **Prerequisites (stated plainly)**: `dsh-seed` and `vendor/{python,pnpm,node}` are bundled; `vendor/{lo26,ipsenav}` and `harness` come from Release `panel-v53` assets via the B2 script (renamed as in `vendor/README.md`). B2 still needs network (`docker.m.daocloud.io/library/node:24-bookworm-slim` base image, apt `python3`/`pip`, two pip installs and `npm install`). Route B's 4 search-stack `build:` contexts (`./vendor/firecrawl`, `./vendor/firecrawl/apps/playwright-service-ts`, `./vendor/firecrawl/apps/nuq-postgres`, `./vendor/searxng`) are not in the repo: `docker load` the 4 images or provide the source trees first, then run `docker compose up -d --no-build --pull never` for the full stack (panel only: B1 step 4 with `--no-deps`; without the search-stack images Firecrawl/SearXNG features are unavailable). For the RT line, start from the upstream clean tree; model setup and env are in [docs/engines/rt.md](docs/engines/rt.md).

## Key Features

| Module | Notes |
|---|---|
| SM75 vLLM mainline | vLLM 0.35 + SM75 custom chain: TP8 + EP8 + DCP4, NVFP4 KV, DFlash2 speculative decoding, individually switchable optimization gates; full args/env tables in [docs/engines/sm75.md](docs/engines/sm75.md) |
| Pure-RT | Upstream VLLM-SM75 v0.2.1 (`de34a498`) clean tree; probe thin layer r6c |
| Standalone panel | `sm75-panel:v53` (14 layers): monitoring (3 host cards + GPUs), quick chat (full thinking-level set, per-message token info), workbench, speedtest/SQL/BenchLocal, plugins; top-bar layout rework, host metrics on the top KPI strip, SQL benchmark page visual redesign, 0.5 s GPU realtime polling, assistant reply bubble cards, monitoring time-series persistence (24 h, configurable), DSH-style composer with custom drag-resize handle (top-pinned, drag up to grow, hard max height min(40vh, 360px × UI scale)), tri-state send button (disabled grey state when input is empty and no attachment) |
| Unified probe | r6c: `host` 17 keys, startup-arg whitelist (`engine.startup.args`), GPU/engine/cache metrics; interval clamped to [0.5,4] s; P8 supervisor works in containers without curl |
| Registration & guards | Backend version card, args/env paste blocks and lint guard (`gpustack/`) |
| 4-card path | SM75 4×T10 TP4 ([docs/tp4-4card.md](docs/tp4-4card.md)) |

## Docs

| Document | Content |
|---|---|
| [docs/README.md](docs/README.md) | Docs index |
| [docs/panel-deploy.md](docs/panel-deploy.md) | Standalone panel stack and probe deployment guide |
| [docs/panel-deploy-from-zero.en.md](docs/panel-deploy-from-zero.en.md) | From-zero deployment guide: TL;DR + download/verify/load/.env/start/connect engines/FAQ ([中文](docs/panel-deploy-from-zero.md)) |
| [docs/engines/sm75.md](docs/engines/sm75.md) | SM75 mainline: image, args/env, notes, final profiles |
| [docs/engines/rt.md](docs/engines/rt.md) | Pure-RT: v0.2.1, probe r6c, panel integration |
| [docs/engines/fl.md](docs/engines/fl.md) | fastllm line (archive notice) |
| [docs/perf-sm75.md](docs/perf-sm75.md) | Full benchmark tables |
| [docs/platform.md](docs/platform.md) | Platform screenshots |
| [docs/tp4-4card.md](docs/tp4-4card.md) | 4×T10 TP4 compatible path |
| [docs/releases/pkg-v1.25-sm75-v0.1.7.en.md](docs/releases/pkg-v1.25-sm75-v0.1.7.en.md) | v1.25 SM75 release notes (v0.1.7; [中文](docs/releases/pkg-v1.25-sm75-v0.1.7.md)) |
| [docs/releases/pkg-v1.25-rt-v0.2.1.en.md](docs/releases/pkg-v1.25-rt-v0.2.1.en.md) | v1.25 RT release notes (v0.2.1; [中文](docs/releases/pkg-v1.25-rt-v0.2.1.md)) |
| [docs/releases/pkg-v1.24-sm75.en.md](docs/releases/pkg-v1.24-sm75.en.md) | v1.24 SM75 release notes ([中文](docs/releases/pkg-v1.24-sm75.md)) |
| [docs/releases/pkg-v1.24-rt.en.md](docs/releases/pkg-v1.24-rt.en.md) | v1.24 RT release notes ([中文](docs/releases/pkg-v1.24-rt.md)) |
| [docker/gpustack/panel/README-stack.md](docker/gpustack/panel/README-stack.md) | Panel stack deployment |
| [docker/gpustack/scripts/README.md](docker/gpustack/scripts/README.md) | Panel image load / build-asset prefetch scripts |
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
