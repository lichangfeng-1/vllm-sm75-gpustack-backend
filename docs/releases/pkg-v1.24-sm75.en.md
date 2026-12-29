# vLLM-SM75 × GPUStack Backend `pkg-v1.24-sm75` — Standalone Panel Stack · Unified Probe · Rebuilt Baseline

Official release of `pkg-v1.24-sm75`: the SM75 vLLM mainline package (source tree synced to the standalone panel stack and unified probe). This release focuses on the **standalone panel container `sm75-panel:v43` (14 layers)**, the **unified probe `vllm-sm75-rt:v0.2.1-clean-probe-r6b`**, and **docs/release notes aligned to the two-line layout**, while **keeping** the existing SM75 mainline engine image `vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5` (rebuilt 2026-12-26, 8-card smoke passed).

> Upstream base: [vLLM](https://github.com/vllm-project/vllm) 0.35 (`vllm/vllm-openai:v0.35.0`) + [fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.1.7 build input. Test platform: **8×Tesla T10 16 GiB** (SM75, memory 7000 MHz, PCIe Gen3 x16, 150 W cap). Engine throughput readings reuse the 2026-12-22 to 12-24 test records (see [perf-sm75.md](../perf-sm75.md)); panel/probe image specs are measured artifact facts of this release.

## 1. Highlights (`pkg-v1.24-sm75` over `pkg-v1.23`)

- **Standalone panel stack `sm75-panel:v43` (new deployment form)**: the panel is split out of the engine image into its own container; image `sha256:4b0cd625f15e1455c4fe1bf037c06dacebdde93a994a36c8ed5e8596f7cce10d`, 4,925,221,603 B, **14 layers**; defined under `docker/gpustack/panel/` (`Dockerfile.sm75-panel` + `docker-compose.stack.yml` + `README-stack.md`). Includes monitoring (3 host cards + GPU cards), quick chat (full thinking levels, per-message tokens), workbench, speedtest/SQL/BenchLocal, plugins.
- **Unified probe `v0.2.1-clean-probe-r6b` (new)**: image `vllm-sm75-rt:v0.2.1-clean-probe-r6b` (`sha256:fdbcd13d…`, 2,157,080,251 B); top-level `host` object with 17 keys (CPU model/freq/usage, load, memory, swap, uptime, temperature; hostname/net/disk), `engine.startup` argument whitelist, GPU/engine/prefix-cache metrics; interval clamped to [1,4] s (1 s supported); 466 tests (224 Python + 242 shell), all pass.
- **Layer consolidation (14 layers)**: panel image build layers reduced to **14**, with all gate assertions and SHA256 checks preserved.
- **Engine image carried over**: `vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5` (`sha256:b3544cbb437a…`, about 38 GB, rebuilt 2026-12-26, 8-card smoke passed); three final profiles (DF2 speculative / non-speculative / FP8×FP8 fallback) in [engines/sm75.md](../engines/sm75.md).
- **Docs cleanup**: README and engine guides updated to the two-line layout (SM75 mainline + Pure-RT; fastllm archived); these release notes added (zh/en).

## 2. 8×T10 Comparison (`pkg-v1.23` vs `pkg-v1.24-sm75`)

Platform: **8×Tesla T10 16 GiB**, memory 7000 MHz, TP8 + EP8 + DCP4; engine throughput from the 2026-12-22 to 12-24 test records (llm_speedtest v3.5, 1d_sweep 512→131072, output 1024, temp 1, top_p 0.95).

| Metric | `pkg-v1.23` | `pkg-v1.24-sm75` | Change |
|---|---:|---:|---:|
| Panel image | merged into engine image | **`sm75-panel:v43` (14 layers, 4,925,221,603 B)** | standalone container |
| Probe image | embedded in engine | **`vllm-sm75-rt:v0.2.1-clean-probe-r6b` (2,157,080,251 B)** | unified thin layer |
| SM75 engine prefill at 131072 tier (1c / 4c) | 6,499.65 / 6,564.16 tok/s | not measured in this release (image unchanged) | — |
| SM75 engine output tok/s (1c / 4c, 9-tier mean basis) | 109.84 / 193.11 (DF2 profile) | not measured in this release (image unchanged) | — |

<sub>Full tier tables and profile notes: [perf-sm75.md](../perf-sm75.md); panel/probe image specs are measured artifact facts.</sub>

## 3. Build & Upgrade Notes

```bash
# Standalone panel stack (provide offline artifacts first, see README build prerequisites)
cd docker/gpustack/panel
cp .env.stack.example .env
docker compose -f docker-compose.stack.yml up -d
```

```bash
# SM75 engine image (in-repo build recipe)
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx
python3 docker/gpustack/build-gpustack.py --tag vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5
```

- **Defaults**: panel port 1615 (`SM75_PANEL_PORT`); probe interval 2 s (`SM75_PROBE_INTERVAL_S`, range [1,4]); model-row args/env blocks in `gpustack/args-paste-v1.txt` and `gpustack/env-paste-v1.txt` (70 lines; guard `bash gpustack/lint-paste-v1.sh`).
- **Upgrade notes**: with the standalone panel, old in-engine panel env is not reused; configure per `.env.stack.example` and `README-stack.md`; previous image tags remain for rollback; readings from different dates/configurations are not directly comparable.
- **Prerequisites**: large offline artifacts (`vendor/{lo26,ipsenav,node,python,pnpm,harness}`, `dsh-seed` preset bundle about 126 MB, harness node_modules) are not bundled; see [vendor/README.md](../../docker/gpustack/vendor/README.md) and [panel/README-stack.md](../../docker/gpustack/panel/README-stack.md).

[Quick Start](../../README.en.md) · [Engine Guide](../engines/sm75.md) · [Performance](../perf-sm75.md) · [Panel Stack](../../docker/gpustack/panel/README-stack.md) · [Probe Fields](../../docker/gpustack/panel/probe/README.md) · [Backend Card](../../gpustack/backend-version-card-v1.md) · [中文](pkg-v1.24-sm75.md)
