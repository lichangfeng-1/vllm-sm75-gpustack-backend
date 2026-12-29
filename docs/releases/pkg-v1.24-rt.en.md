# vLLM-SM75 × GPUStack Backend `pkg-v1.24-rt` — Pure-RT v0.2.1 · Probe Thin Layer r6b · Standalone Panel

Official release of `pkg-v1.24-rt`: the Pure-RT engine line package. This release focuses on **upgrading the upstream engine to v0.2.1 (commit `de34a498`)**, the **probe thin layer `vllm-sm75-rt:v0.2.1-clean-probe-r6b`**, and **integration with the standalone panel stack `sm75-panel:v43`**, while **keeping** historical images and rollback paths.

> Upstream engine: [fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.1 (commit `de34a498`, clean tree, Apache-2.0). Test platform: **8×Tesla T10 16 GiB** (SM75, TP8 + EP4 + DCP4 deployment form, memory 7000 MHz). Engine throughput readings reuse the 2026-12-25 test record (v0.2.0.0 chain, see [engines/rt.md](../engines/rt.md)); panel/probe image specs are measured artifact facts of this release.

## 1. Highlights (`pkg-v1.24-rt` over previous)

- **Upstream upgraded to Pure-RT v0.2.1 (new)**: upstream `fishensw/VLLM-SM75` moves from v0.2.0.0 (`a46fdb7`) to **v0.2.1 (`de34a498`)**, built from the upstream clean tree; see the upstream release page for v0.2.1 changes.
- **Probe thin layer r6b (new)**: image `vllm-sm75-rt:v0.2.1-clean-probe-r6b` (`sha256:fdbcd13d…`, 2,157,080,251 B): top-level `host` object with 17 keys (CPU model/freq/usage, load, memory, swap, uptime, temperature; hostname/net/disk), `engine.startup` argument whitelist, GPU/engine/prefix-cache metrics; interval clamped to [1,4] s; 466 tests (224 Python + 242 shell), all pass.
- **Standalone panel integration (new)**: the panel runs as its own container `sm75-panel:v43` (`sha256:4b0cd625f15e…`, 4,925,221,603 B, 14 layers) and attaches to the RT engine via probe frames; P8 artifacts ship in the probe thin layer (`docker/gpustack/panel/probe/p8/`; rollback via `SM75_PSTATE_DISABLE=1`).
- **Deployment recipes synced**: `docker/gpustack/panel/docker-compose.stack.yml` + `README-stack.md` + `.env.stack.example`; probe fields and deployment in `docker/gpustack/panel/probe/README.md`.

## 2. 8×T10 Comparison (previous vs `pkg-v1.24-rt`)

Platform: **8×Tesla T10 16 GiB** (SM75); engine throughput basis is the 9-tier panel run (llm_speedtest v3.5, 1d_sweep 512→131072, output 1024).

| Metric | Previous (v0.2.0.0 chain) | `pkg-v1.24-rt` (v0.2.1 + r6b) | Change |
|---|---:|---:|---:|
| Upstream engine version | v0.2.0.0 (`a46fdb7`) | **v0.2.1 (`de34a498`, clean tree)** | version upgrade |
| Probe | embedded in engine (no unified host frame) | **unified probe r6b (host 17 keys / startup.args)** | new |
| Panel | merged layer inside engine image | **standalone `sm75-panel:v43` (14 layers)** | standalone container |
| Panel 9-tier 1c mean prefill / output tok/s | 6,916.28 / 97.97 (2026-12-25 record) | not measured in this release | — |
| Panel 9-tier 4c mean prefill / output tok/s | historical Release, not archived in this repo (2026-12-25 record) | not measured in this release | — |

<sub>No same-protocol comparison run was performed on v0.2.1 in this release; historical numbers are bound to the 2026-12-25 test date and the v0.2.0.0 chain configuration.</sub>

## 3. Build & Upgrade Notes

```bash
# Standalone panel stack (provide offline artifacts first, see README build prerequisites)
cd docker/gpustack/panel
cp .env.stack.example .env
docker compose -f docker-compose.stack.yml up -d
```

```bash
# Probe deployment scripts and docs
ls docker/gpustack/panel/probe/deploy/   # deploy-probe.sh / probe-entrypoint.sh / build-manifest.sh
```

- **Defaults**: panel port 1615 (`SM75_PANEL_PORT`); probe interval 2 s (`SM75_PROBE_INTERVAL_S`, range [1,4]); model-row image `vllm-sm75-rt:v0.2.1-clean-probe-r6b`; backend registration fields in [backend-version-card-v1.md](../../gpustack/backend-version-card-v1.md).
- **Upgrade notes**: moving from v0.2.0.0 to v0.2.1 requires re-binding the model-row image tag and port/alias; previous tags remain for rollback; configure the standalone panel per `.env.stack.example`; readings from different dates/configurations are not directly comparable.
- **Prerequisites**: large offline artifacts (`vendor/{lo26,ipsenav,node,python,pnpm,harness}`, `dsh-seed` preset bundle about 126 MB, harness node_modules) are not bundled; see [vendor/README.md](../../docker/gpustack/vendor/README.md).

[Quick Start](../../README.en.md) · [Engine Guide](../engines/rt.md) · [Performance](../perf-sm75.md) · [Panel Stack](../../docker/gpustack/panel/README-stack.md) · [Probe Fields](../../docker/gpustack/panel/probe/README.md) · [Upstream Releases](https://github.com/fishensw/VLLM-SM75/releases) · [中文](pkg-v1.24-rt.md)
