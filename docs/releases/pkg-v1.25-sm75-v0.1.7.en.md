# vLLM-SM75 × GPUStack Backend `pkg-v1.25-sm75-v0.1.7` — Panel v49 · Probe r6c · Deployment Guide and Docs Update

Official release of `pkg-v1.25-sm75-v0.1.7`: the SM75 vLLM mainline package. This release focuses on the **standalone panel container `sm75-panel:v49` (14 layers)**, the **unified probe `vllm-sm75-rt:v0.2.1-clean-probe-r6c`**, the **standalone panel deployment guide `docs/panel-deploy.md`**, and the **Markdown `NOTICE.md`**, while **keeping** the existing SM75 mainline engine image `vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5` (rebuilt 2026-12-26, 8-card smoke passed).

> Upstream base: [vLLM](https://github.com/vllm-project/vllm) 0.35 (`vllm/vllm-openai:v0.35.0`) + [fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.1.7 build input. Test platform: **8×Tesla T10 16 GiB** (SM75, memory 7000 MHz, PCIe Gen3 x16, 150 W cap). Engine throughput readings reuse the 2026-12-22 to 12-24 test records (see [perf-sm75.md](../perf-sm75.md)); panel/probe image specs are measured artifact facts of this release.

## 1. Highlights (`pkg-v1.25-sm75-v0.1.7` over `pkg-v1.24`)

- **Standalone panel stack `sm75-panel:v49`**: image `sha256:56c834d28f21f4269923cec9b0c17a549824f493d3abe784b8489d6decf72f05`, 4,925,394,359 B, **14 layers**; defined under `docker/gpustack/panel/` (`Dockerfile.sm75-panel` + `docker-compose.stack.yml` + `README-stack.md`). Changes over v43:
  - **Top bar and visuals**: reworked top-bar layout with horizontal padding (text no longer hugs the rounded edge, single-line engine hint with ellipsis, overflow button pinned right, ≤1500 px hint on its own second line); fixed the top-bar overflow panel being covered by the KPI strip; unified visual tokens between top bar and KPI strip; SQL benchmark page visual redesign (keeps the original page style plus dark theme) with restored page header; speedtest page upper half restored (header / banner / leaderboard link kept).
  - **Quick chat**: full 7 thinking levels (off / minimal / low / medium / high / xhigh / max, per model capability); assistant replies rendered as bubble cards; GPU realtime status refresh at 0.5 s; composer reworked DSH-style (textarea on top, bottom row with attachments/parameters on the left and model/thinking/send on the right) with a resize handle pinned to the card top (drag up to grow, drag down to shrink, double-click to reset, hard max height min(40vh, 360px × UI scale)); tri-state send button (primary filled circle with white arrow / hover / clearly visible disabled state; disabled grey state when input is empty and no attachment).
  - **Monitoring**: host metrics added to the top KPI strip (CPU usage, memory usage, CPU temperature; secondary items hide progressively at ≤1450 px / ≤1050 px; tooltip carries hostname/network/disk details); per-engine time-series persistence (default 24 h retention, configurable via `SM75_HISTORY_RETENTION_H`; last 15 min full fidelity, older data downsampled into 2 min buckets; 48 MB file cap `SM75_HISTORY_MAX_BYTES`; `/history` returns points per engine and restores after restart; sampling interval `SM75_HISTORY_SAMPLE_MS` default 2000 ms, 0 disables).
  - **Built-in tests**: 397 panel tests (host 397/396/0/1; in-image 397/397/0/0, build gate `NT_SKIP=0`).
- **Unified probe `r6c`**: image `vllm-sm75-rt:v0.2.1-clean-probe-r6c` (`sha256:886a37e466e6…`, about 2.16 GB); top-level `host` object with 17 keys (CPU model/freq/usage, load, memory, swap, uptime, temperature; hostname/net/disk), `engine.startup` argument whitelist, GPU/engine/prefix-cache metrics; **report interval clamped to [0.5,4] s** (lower bound 0.5 since r6c, default 2); **P8 supervisor works in containers without curl** (`metrics_total()` prefers `python3 urllib`, falling back to curl only when python3 is absent); 467 tests (224 Python + 243 shell), all pass.
- **Deployment guide and docs**: new standalone panel deployment guide [docs/panel-deploy.md](../panel-deploy.md) (prerequisites and non-bundled artifacts, images and compose, required `.env` entries, probe thin-layer deployment, first-start verification, engine integration, FAQ, upgrade/rollback, parameter cross-check table); `NOTICE` reworked into a Markdown table [NOTICE.md](../../NOTICE.md); README and engine guides synced to this release (`sm75-panel:v49`, probe r6c).
- **SQL benchmark page sync**: page `V1.2.6-sm75.2` (visual redesign: light-theme polish plus dark theme; questions, scoring logic and existing patches unchanged; no new external links).
- **Engine image carried over**: `vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5` (`sha256:b3544cbb437a…`, about 38 GB, rebuilt 2026-12-26, 8-card smoke passed); three final profiles (DF2 speculative / non-speculative / FP8×FP8 fallback) in [engines/sm75.md](../engines/sm75.md).

## 2. 8×T10 Comparison (`pkg-v1.24` vs `pkg-v1.25-sm75-v0.1.7`)

Platform: **8×Tesla T10 16 GiB**, memory 7000 MHz, TP8 + EP8 + DCP4; engine throughput from the 2026-12-22 to 12-24 test records (llm_speedtest v3.5, 1d_sweep 512→131072, output 1024, temp 1, top_p 0.95).

| Metric | `pkg-v1.24` | `pkg-v1.25-sm75-v0.1.7` | Change |
|---|---:|---:|---:|
| Panel image | `sm75-panel:v43` (14 layers, 4,925,221,603 B) | **`sm75-panel:v49` (14 layers, 4,925,394,359 B)** | 6 UI/interaction batches |
| Built-in panel tests | — | **397 (host 397/396/0/1; in-image 397/397/0/0)** | v44–v49 tests added |
| Probe image | `vllm-sm75-rt:v0.2.1-clean-probe-r6b` (2,157,080,251 B) | **`vllm-sm75-rt:v0.2.1-clean-probe-r6c` (about 2.16 GB)** | interval lower bound 0.5 s + P8 no-curl fix |
| Probe interval clamp | [1,4] s | **[0.5,4] s** | 0.5 s polling supported |
| SM75 engine 131072-tier prefill (1c / 4c) | 6,499.65 / 6,564.16 tok/s | not measured in this release (image unchanged) | — |
| SM75 engine output tok/s (1c / 4c, 9-tier mean) | 109.84 / 193.11 (DF2 profile) | not measured in this release (image unchanged) | — |

<sub>Full tier tables in [perf-sm75.md](../perf-sm75.md); panel/probe image specs are measured artifact facts of this release; UI/interaction updates do not change the inference engine, hence engine throughput is marked "not measured in this release (image unchanged)".</sub>

## 3. Quick Build and Upgrade Notes

```bash
# Standalone panel stack (prepare the offline artifacts first, see README "Prerequisites (stated plainly)")
cd docker/gpustack/panel
cp .env.stack.example .env
docker compose -f docker-compose.stack.yml up -d --no-build --pull never
```

```bash
# SM75 engine image (in-repo build recipe)
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx
python3 docker/gpustack/build-gpustack.py --tag vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5
```

- **Defaults**: `SM75_PANEL_IMAGE` defaults to `sm75-panel:v49`; panel port 1615 (`SM75_PANEL_PORT`); probe interval default 2 s (`SM75_PROBE_INTERVAL_S`, [0.5,4]); model-row args/env blocks in `gpustack/args-paste-v1.txt` and `gpustack/env-paste-v1.txt` (70 lines, guard `bash gpustack/lint-paste-v1.sh`). Full steps in [docs/panel-deploy.md](../panel-deploy.md).
- **Upgrade notes**: from v43/v46/v47 to v49, set `SM75_PANEL_IMAGE=sm75-panel:v49` in `.env` and recreate the panel container (`docker compose up -d --no-build --pull never sm75-panel`); previous image tags remain for rollback; for probe r6b to r6c, switch the model-row image to `vllm-sm75-rt:v0.2.1-clean-probe-r6c`; readings from different dates/configurations are not directly comparable.
- **Prerequisites**: `dsh-seed` and `vendor/{python,pnpm,node}` are bundled; `vendor/{lo26,ipsenav}` and `harness` (`vendor-harness-0.3.0-rc.4.tar.gz` from Release `panel-v49`, renamed on placement) are not bundled — Route B2 fetches them with `docker/gpustack/scripts/prefetch-panel-assets-v1.sh` (placement/verification: [vendor/README.md](../../docker/gpustack/vendor/README.md) and [panel/README-stack.md](../../docker/gpustack/panel/README-stack.md)).

[Quick Start](../../README.en.md) · [Engine Guide](../engines/sm75.md) · [Performance](../perf-sm75.md) · [Panel Deployment Guide](../panel-deploy.md) · [Panel Stack](../../docker/gpustack/panel/README-stack.md) · [Probe Fields](../../docker/gpustack/panel/probe/README.md) · [Backend Card](../../gpustack/backend-version-card-v1.md) · [中文](pkg-v1.25-sm75-v0.1.7.md)
