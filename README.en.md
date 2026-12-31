# SM75 × GPUStack Backend Repo · Three Self-Contained Folders (panel / rt / sm75)

An 8×Tesla T10 (SM75) inference stack plus a standalone panel. The repository root holds only three **self-contained** product folders plus root files (README / NOTICE / LICENSE / ignore configs). Each folder works on its own — **deploying/building never depends on code or scripts from another folder** — and cross-product notes in docs are optional text hints (visible in a full clone; historical release notes keep the layout of their time).

## Three folders, pick what you need

| Folder | What it is | When to fetch it | Entry docs |
|---|---|---|---|
| [`panel/`](panel/README.md) | Standalone panel (`sm75-panel:v58`): console/workbench/monitoring/plugins, search-stack orchestration (Firecrawl + SearXNG), BenchLocal verifiers, probe source, build/deploy scripts | Deploy the panel; connect engine monitoring; need probe/deploy scripts | [panel/README.md](panel/README.md) · [From-zero guide](panel/docs/panel-deploy-from-zero.en.md) · [中文](panel/docs/panel-deploy-from-zero.md) · [agent prompt](panel/docs/agent-deploy-prompt.en.md) |
| [`rt/`](rt/README.md) | Pure-RT engine line (upstream fishensw/VLLM-SM75 v0.2.1): probe thin-layer image `vllm-sm75-rt:v0.2.1-clean-probe-r6c`, probe source copy, backend card copy, row env summary, historical release notes | Use the Pure-RT engine (TP8 + EP4 + DCP4) + probe | [rt/README.md](rt/README.md) |
| [`sm75/`](sm75/README.md) | SM75 vLLM mainline (0.35 base chain): whitelist builder `build-gpustack.py` + build inputs + `bake/` panel-input snapshot, row args/env paste blocks and guard | Build or use the SM75 vLLM merged image (`vllm-sm75-gpustack:*`); rebuild the panel layer | [sm75/README.md](sm75/README.md) |

## What to fetch for what

| Goal | Folders | Notes |
|---|---|---|
| Panel only (1 container) | `panel/` | Release `panel-v58` panel image part; `--panel-only` |
| Panel + search stack (7 containers, recommended default) | `panel/` | Release `panel-v58` panel part + search-stack 6-image bundle (**0 public pulls**) |
| Panel + search + BenchLocal (10 containers) | `panel/` | Also needs the BenchLocal verifier image `sm75-bench:20261228-v1` (~4.1 GB, not on a public registry) |
| RT engine + panel | `panel/` + `rt/` | Probe thin-layer image drives the engine row; panel shows monitoring |
| SM75 mainline engine + panel | `panel/` + `sm75/` | The SM75 merged image carries a panel layer entry; standalone panel runs separately |
| SM75 engine build only | `sm75/` | `python3 sm75/build-gpustack.py --context <empty dir>` dry-runs the recipe (`COPY_SOURCES_OK`) |

## Get the code

```bash
# Full repo (all three folders); release tag is panel-v58
git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend && git checkout panel-v58

# Only some folders (sparse-checkout; good networks only)
#   Note: panel/ is ~15,029 files / ~284 MB; on a weak link (~35 KB/s) a test did not finish in 600 s — use the deploy bundle below there.
git clone --filter=blob:none --sparse https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
git sparse-checkout set panel rt     # or "panel", "panel sm75"
git checkout panel-v58

# Weak network / no git: grab the deploy bundle (panel-v58-deploy-bundle.tar.gz, 1.4 MB, 58 files, unpacks to panel/)
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58
curl -fLO $BASE/panel-v58-deploy-bundle.tar.gz && tar -xzf panel-v58-deploy-bundle.tar.gz
# Large parts download/resume and the minimum/full verification table: see panel/docs/panel-deploy-from-zero.en.md §3
```

- Panel deployment also ships a **deploy bundle asset** `panel-v58-deploy-bundle.tar.gz` (panel/ deploy essentials plus `panel/vendor/README.md` and `panel/offline/README.md`; **weak-network choice**, 1.4 MB) and other Release `panel-v58` assets — see [panel/README.md](panel/README.md) and [from-zero guide §3/§12](panel/docs/panel-deploy-from-zero.en.md) (weak-network downloads, resume and minimum/full check table).
- Engine release notes: SM75 line [sm75/releases/](sm75/releases/) · RT line [rt/releases/](rt/releases/).
- **Public pull lists**: see each folder README — [panel](panel/README.md) · [rt](rt/README.md) · [sm75](sm75/README.md). Default panel deployment (panel+search) needs **0 public pulls**; RT with the prebuilt probe thin-layer image needs **0 public pulls**; SM75 self-build needs the public base `vllm/vllm-openai:v0.35.0` (~36.4 GB) and a node image.

## Measured summary (model · configuration · date · source)

| Area | Readings (mean, tok/s) | Config / date | Details |
|---|---|---|---|
| Standalone panel | `sm75-panel:v58` (`sha256:00c5d753…`, 14 layers; reference Size 4,992,705,471 B, Docker 29's containerd store may report a compressed Size — Image Id is authoritative) | 2026-12-31 | [panel/README.md](panel/README.md) |
| SM75 vLLM mainline prefill | 1c 6322.55 / 4c 6935.18; 131072 tier 1c 6499.65 / 4c 6564.16 | DF2 production profile; llm_speedtest v3.5, output 1024, 8×T10 | [sm75/docs/perf.md](sm75/docs/perf.md) |
| RT line (historical) | 1c mean prefill 6,916.28 / output 97.97 | v0.2.0.0 chain, 8×T10, panel 9 tiers, 512→131072; v0.2.1 not re-measured | [rt/README.md](rt/README.md) §4 |

> Readings are bound to their test date and configuration; do not apply them directly to other hardware or parameters. Full tables and charts are in each folder's docs.

## Highlights

- **Standalone panel (panel/)**: decoupled from engines (`sm75-panel:v58` container); works without an engine (workbench/settings/monitoring; honest empty-state copy); component-based one-shot deploy (panel/search/bench); optional `SM75_DISABLE_BROWSER`; search-stack and BenchLocal verifier orchestration; probe source and deploy scripts in-folder; from-zero guide + AI-agent deployment prompt.
- **Probe thin layer (image described in rt/)**: 17 host keys in frames, `engine.startup` whitelist, interval clamp [0.5, 4] s, P8 throttle chain (`nvidia-pstated`), works without curl in the engine container.
- **SM75 vLLM mainline (sm75/)**: 0.35 base-chain whitelist build (`build-gpustack.py`), in-image gate (`gate-post-build.py`), engine patch chain and gated package in-folder; `bake/` is the panel-input snapshot (v54).
- **Reproducible**: image Ids and Release asset sha256 are all pinned; scripts fail closed.

## Path migration (v53 → current three folders)

| Old path (v53 and earlier) | New location |
|---|---|
| `docker/gpustack/panel/*` | `panel/*` |
| `docker/gpustack/scripts/*` | `panel/scripts/*` |
| `docker/gpustack/vendor/*` | `panel/vendor/*` |
| `docker/gpustack/Dockerfile.bench`, `benchlocal-entrypoint.py` | `panel/bench/` |
| `docs/panel-deploy*.md`, `docs/platform.md`, `assets/panel-*.png` | `panel/docs/`, `panel/assets/` |
| `docs/engines/rt.md`, `docs/releases/*-rt*` | `rt/README.md`, `rt/releases/` |
| `docs/engines/sm75.md`, `docs/perf-sm75.md`, `docs/tp4-4card.md`, `docs/engines/fl.md` | `sm75/README.md`, `sm75/docs/` |
| `docker/gpustack/{Dockerfile.gpustack,build-gpustack.py,gate-post-build.py,mk_out_diff.py,engine,payload}`, `docker/{v0.1.7,vllm-main-sm75,vllm-sm75-beta7}`, `gpustack/*` | `sm75/*`, `sm75/gpustack/*` |
| `docs/releases/*-sm75*`, `assets/perf-*` | `sm75/releases/`, `sm75/assets/` |

## Docs / Acknowledgements / License

- Folder READMEs and docs are linked above; upstream attribution and license inventory: [NOTICE.md](NOTICE.md); license: [LICENSE](LICENSE).
- Chinese overview: [README.md](README.md).

### Acknowledgements

- **vLLM** and **GPUStack**: inference engine and serving management.
- **VLLM-SM75 (fishensw)**: upstream SM75 adaptation chain; validated and contributed back from this 8×T10 work.
- **DeepSeek Harness (DSH)**: workbench and plugin runtime in the panel.
- **Firecrawl**, **SearXNG**, **BenchLocal**: search stack and evaluation suites.
- **nvidia-pstated**: P8 throttle daemon (unmodified release binary).
- **SQL_LLM_benchmark**, **llm_speedtest**: upstream pages/backends for panel evaluation extensions (integrated locally).
- All other upstream authors and dependencies listed in NOTICE.md.

### License

This repository's own parts are licensed under [LICENSE](LICENSE); upstream components and third-party dependencies are attributed in [NOTICE.md](NOTICE.md).
