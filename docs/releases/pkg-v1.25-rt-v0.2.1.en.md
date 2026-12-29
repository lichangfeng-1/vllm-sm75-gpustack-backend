# vLLM-SM75 × GPUStack Backend `pkg-v1.25-rt-v0.2.1` — Pure-RT v0.2.1 · Probe r6c · Panel v49 Integration

Official release of `pkg-v1.25-rt-v0.2.1`: the Pure-RT engine line package. This release focuses on the **probe thin layer `vllm-sm75-rt:v0.2.1-clean-probe-r6c`**, **integration with the standalone panel stack `sm75-panel:v49`**, and the **standalone panel deployment guide `docs/panel-deploy.md`**, while **keeping** upstream engine v0.2.1 (commit `de34a498`) and the historical image rollback path for this line.

> Upstream engine: [fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1 (commit `de34a498`, clean tree, Apache-2.0). Test platform: **8×Tesla T10 16 GiB** (SM75, TP8 + EP4 + DCP4 deployment form, memory 7000 MHz). Engine throughput readings reuse the 2026-12-25 test record (v0.2.0.0 chain, see [engines/rt.md](../engines/rt.md)); panel/probe image specs are measured artifact facts of this release.

## 1. Highlights (`pkg-v1.25-rt-v0.2.1` over `pkg-v1.24`)

- **Probe thin layer r6c (update)**: image `vllm-sm75-rt:v0.2.1-clean-probe-r6c` (`sha256:886a37e466e6…`, about 2.16 GB): top-level `host` object with 17 keys (CPU model/freq/usage, load, memory, swap, uptime, temperature; hostname/net/disk), `engine.startup` argument whitelist, GPU/engine/prefix-cache metrics; **report interval clamped to [0.5,4] s** (default 2, lower bound 0.5 since r6c); **P8 supervisor works in containers without curl** (`metrics_total()` prefers `python3 urllib`, falling back to curl only when python3 is absent; manual P8 and auto-idle work in curl-less images); 467 tests (224 Python + 243 shell), all pass.
- **Standalone panel integration `sm75-panel:v49` (update)**: panel runs as its own container `sm75-panel:v49` (`sha256:56c834d2…`, 4,925,394,359 B, 14 layers) and attaches to the RT engine via probe frames; P8 artifacts ship in the probe thin layer (`docker/gpustack/panel/probe/p8/`; rollback via `SM75_PSTATE_DISABLE=1`). Updates over v43: top-bar layout rework and overflow layering fix, host metrics on the top KPI strip, SQL benchmark page visual redesign, 7 quick-chat thinking levels, assistant reply bubble cards, 0.5 s GPU refresh, DSH-style composer layout with custom drag-resize handle, tri-state send button (disabled grey state on empty input without attachment), top-pinned resize handle with drag-up-to-grow (hard max height min(40vh, 360px × UI scale)), per-engine monitoring time-series persistence (default 24 h, configurable, 48 MB cap, restored after restart).
- **Deployment guide and docs**: new standalone panel deployment guide [docs/panel-deploy.md](../panel-deploy.md) (probe thin-layer deployment, `deploy-probe.sh` modes and options, engine-row env, first-start verification, FAQ, upgrade/rollback, parameter cross-check table); `NOTICE` reworked into a Markdown table [NOTICE.md](../../NOTICE.md); probe fields and deployment in `docker/gpustack/panel/probe/README.md`.
- **Deployment recipes synced**: `docker/gpustack/panel/docker-compose.stack.yml` + `README-stack.md` + `.env.stack.example` now default to `sm75-panel:v49`; offline equivalent `v49-offline` not built yet (historical `v20-offline` kept).

## 2. 8×T10 Comparison (previous vs `pkg-v1.25-rt-v0.2.1`)

Platform: **8×Tesla T10 16 GiB** (SM75); engine throughput basis is the 9-tier panel run (llm_speedtest v3.5, 1d_sweep 512→131072, output 1024).

| Metric | `pkg-v1.24` (v0.2.1 + r6b) | `pkg-v1.25-rt-v0.2.1` (v0.2.1 + r6c + panel v49) | Change |
|---|---:|---:|---:|
| Upstream engine version | v0.2.1 (`de34a498`) | v0.2.1 (`de34a498`, clean tree) | carried over |
| Probe | unified probe r6b (interval [1,4] s) | **unified probe r6c (interval [0.5,4] s; P8 no-curl fix; 467 tests)** | minor update |
| Panel | standalone `sm75-panel:v43` (14 layers) | **standalone `sm75-panel:v49` (14 layers, 4,925,394,359 B)** | 6 UI/interaction batches |
| Panel 9-tier 1c mean prefill / output tok/s | not measured in this release (2026-12-25 record in rt.md) | not measured in this release | — |
| Panel 9-tier 4c mean prefill / output tok/s | historical Release, not archived in this repo (2026-12-25 record) | not measured in this release | — |

<sub>No same-protocol engine comparison was run for this release; panel/probe specs above are measured artifact facts; historical readings are bound to the 2026-12-25 test date and v0.2.0.0 chain configuration and are not directly comparable across hardware or parameters.</sub>

## 3. Quick Build and Upgrade Notes

```bash
# Standalone panel stack (prepare the offline artifacts first, see README "Prerequisites (stated plainly)")
cd docker/gpustack/panel
cp .env.stack.example .env
docker compose -f docker-compose.stack.yml up -d --no-build --pull never
```

```bash
# Probe deployment scripts and docs
ls docker/gpustack/panel/probe/deploy/   # deploy-probe.sh / probe-entrypoint.sh / build-manifest.sh
```

- **Defaults**: `SM75_PANEL_IMAGE` defaults to `sm75-panel:v49`; panel port 1615 (`SM75_PANEL_PORT`); probe interval default 2 s (`SM75_PROBE_INTERVAL_S`, [0.5,4]); model-row image `vllm-sm75-rt:v0.2.1-clean-probe-r6c`, backend fields in [backend-version-card-v1.md](../../gpustack/backend-version-card-v1.md); full steps in [docs/panel-deploy.md](../panel-deploy.md).
- **Upgrade notes**: from r6b to r6c, change the model-row image tag and re-bind ports/aliases; for the panel, set `SM75_PANEL_IMAGE=sm75-panel:v49` in `.env` and recreate the `sm75-panel` container; previous tags remain for rollback; readings from different dates/configurations are not directly comparable.
- **Prerequisites**: `dsh-seed` and `vendor/{python,pnpm,node}` are bundled; `vendor/{lo26,ipsenav}` and `harness` (`vendor-harness-0.3.0-rc.4.tar.gz` from Release `panel-v49`, renamed on placement) are not bundled — Route B2 fetches them with `docker/gpustack/scripts/prefetch-panel-assets-v1.sh` (placement/verification: [vendor/README.md](../../docker/gpustack/vendor/README.md) and [panel/README-stack.md](../../docker/gpustack/panel/README-stack.md)).

[Quick Start](../../README.en.md) · [Engine Guide](../engines/rt.md) · [Performance](../perf-sm75.md) · [Panel Deployment Guide](../panel-deploy.md) · [Panel Stack](../../docker/gpustack/panel/README-stack.md) · [Probe Fields](../../docker/gpustack/panel/probe/README.md) · [Upstream Releases](https://github.com/fishensw/VLLM-SM75/releases) · [中文](pkg-v1.25-rt-v0.2.1.md)
