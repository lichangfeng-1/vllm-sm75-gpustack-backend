# Standalone Panel Release panel-v53 — From-Zero Deployment Guide (sm75-panel:v53)

> This page is the complete from-zero guide to deploying the standalone panel `sm75-panel:v53`: **no GPU required, no engine required first** — run the TL;DR below to bring the panel up and open it in a browser; then use the chapters to connect engines, probes and optional extras.
> Companion docs: deployment manual [docs/panel-deploy.md](panel-deploy.md) · standalone panel stack [docker/gpustack/panel/README-stack.md](../docker/gpustack/panel/README-stack.md) · script usage [docker/gpustack/scripts/README.md](../docker/gpustack/scripts/README.md) · 中文: [panel-deploy-from-zero.md](panel-deploy-from-zero.md)

## TL;DR · Quick Start (fewest commands to a running panel)

> Requirements: Linux host (tested on Ubuntu 24.04) + Docker 29.x + `docker compose` plugin; this repository cloned (commands run from the repo root). Free disk ≥ 8 GB (image ~4.6 GB + part 1.43 GB). The panel itself needs no GPU/driver.

```bash
# 1) Download assets and the sha256 manifest into <repo>/.panel-assets/ (single part, 1.43 GB)
mkdir -p .panel-assets && cd .panel-assets
curl -fLO https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v53/ASSETS-SHA256SUMS-v1.txt
curl -fLO https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v53/sm75-panel-v53.tar.gz.part-aa
cd ..

# 2) Verify + docker load + fingerprint assertions (success: PANEL_VERIFY_OK / PANEL_LOAD_OK id=… size=…)
bash docker/gpustack/scripts/load-panel-image-v1.sh

# 3) Create the external network + generate .env (writes the 4 required random values; or edit .env by hand)
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
cd docker/gpustack/panel && cp .env.stack.example .env
sed -i "s/^FIRECRAWL_POSTGRES_PASSWORD=.*/FIRECRAWL_POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env
sed -i "s/^SEARXNG_SECRET=.*/SEARXNG_SECRET=$(openssl rand -hex 24)/" .env
sed -i "s/^SM75_PROBE_TOKEN=.*/SM75_PROBE_TOKEN=$(openssl rand -hex 24)/" .env
sed -i "s/^SM75_BENCH_VERIFIER_KEY=.*/SM75_BENCH_VERIFIER_KEY=$(openssl rand -hex 24)/" .env

# 4) Start the panel only (--no-deps: do not pull in firecrawl-api etc.; without search-stack images Firecrawl/SearXNG features are unavailable)
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel

# 5) Verify (expect sm75-panel healthy; curl returns page HTML)
docker compose -f docker-compose.stack.yml ps
curl -fsS http://127.0.0.1:1615/ | head -c 200; echo
```

Open `http://<host>:1615/` in a browser and follow the page prompt to set the access key and sign in. Engine/probe connection → §8; search stack, BenchLocal, self-build → §9.

> **Unified deploy script (recommended)**: after the images are ready, run `bash docker/gpustack/scripts/deploy-panel-stack-v1.sh` from the repo root — it generates `.env` and the 4 random required secrets (never echoed), **prompts for `SEARXNG_CONTACT_URL`**, creates the bench network, runs `docker compose up -d --no-build --pull never` and waits for the panel to become healthy. Options: `--dry-run` / `--no-up` / `--non-interactive` / `--skip-contact-url` (see [scripts/README.md](../docker/gpustack/scripts/README.md)). It starts the **full 10-container stack** by default (requires the 4 search-stack images + the 40.9GB BenchLocal image); for **panel only**, run `bash docker/gpustack/scripts/deploy-panel-stack-v1.sh --panel-only` (`--no-deps`, only the loaded panel image needed).

> **⚠ Shared-host note (`-p` project name)**: the compose file pins the top-level `name: sm75-stack`; if the host already runs a compose project with the same name (e.g. another panel stack), `up` conflicts on the project name / networks / ports. Add `-p <your-project-name>` (e.g. `docker compose -p sm75-panel2 -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel`) or use a clean host; also make sure port 1615 and the external network `sm75-bench-verifiers` (`172.30.4.0/24`) are free — if the port is taken, change `SM75_PANEL_PORT` in `.env`. If an older stack is still running on the same host, its shared external network `sm75-bench-verifiers` and static IP `${SM75_PANEL_BENCH_IP:-172.30.4.5}` will conflict with the new project — change `SM75_PANEL_BENCH_IP` in `.env` (e.g. `172.30.4.6`) or set `SM75_BENCH_NETWORK` to a new network / stop the old stack.

## 1. What this release is · topology

`panel-v53` is the **standalone panel release**: the core artifact is the `sm75-panel:v53` image (a standalone container, **not merged into the engine image**), shipped alongside the repo's compose file (`docker/gpustack/panel/docker-compose.stack.yml`), env template (`.env.stack.example`), scripts (`docker/gpustack/scripts/`) and the probe thin layer (`docker/gpustack/panel/probe/`).

Topology (two combinations; panel alone is enough to start):

```
browser ──HTTP──▶  sm75-panel:v53 (port 1615, container sm75-panel)
                        ▲
                        │ probe frames (POST /api/engine/v1/report, Bearer=SM75_PROBE_TOKEN)
                        │
       engine container (GPUStack model row / generic vLLM) ── probe thin layer (optional; built-in or deploy-probe.sh)
```

- **Panel only**: the image part in this release is all you need; the panel ships monitoring, quick chat, workbench (built-in DSH runtime), speedtest/SQL/BenchLocal pages, plugin page, etc. Without an engine the monitoring/speedtest pages have no data; the rest of the UI works.
- **With engines (optional)**: all GPU/engine/host metrics shown in the panel arrive via the **probe**; the panel never scrapes the engine directly. The probe is either built into our engine images or injected into generic OpenAI-compatible engines via `deploy-probe.sh sidecar|overlay` (§8).
- **Full stack (optional)**: `docker-compose.stack.yml` defines 10 containers (panel + 5 search-stack services `firecrawl-*`/`searxng` + 3 BenchLocal verifiers `sm75-bench-*`); the 4 search-stack images and the 3 BenchLocal verifier images (~40.9 GB) are **not in this release** (§6, §9).

Release `panel-v53` assets: the `sm75-panel:v53` image part, `vendor/{lo26,ipsenav}` build assets (for the self-build route), `harness` (self-build route), the sha256 manifest, and a standalone MD copy of this guide. Bytes and sha256 per asset: §12.

## 2. Prerequisites

| Item | Requirement | Notes |
|---|---|---|
| OS | Linux (tested: Ubuntu 24.04) | must run Docker and `docker compose` |
| Docker | Docker 29.x + `docker compose` plugin | commands use compose v2 syntax (`docker compose`, not `docker-compose`) |
| Disk | ≥ 8 GB free (image ~4.6 GB + part 1.43 GB; clean parts after load with `--clean-parts`) | data volumes grow with use |
| Ports | host port 1615 reachable (`SM75_PANEL_PORT` changes it) | by default only panel 1615 and Firecrawl loopback 3002 (full stack) are published |
| GPU / driver | **not needed for the panel itself** | only needed when connecting engines, per engine docs: test environment is Ubuntu 24.04 + NVIDIA driver 580.178.04 + 8×Tesla T10 (see [docs/engines/sm75.md](engines/sm75.md), [docs/engines/rt.md](engines/rt.md)); the P8 chain relies on host `libnvidia-api.so.1` matching the driver version |
| Tools | `curl`, `tar`, `sha256sum`, `gzip` | route B2 (self-build) also needs `zstd` to unpack `.tar.zst` (script exits 2 with `missing=zstd`) |
| Browser | modern Chrome / Edge | for the panel UI |

## 3. Get the materials (release assets / source)

**Get the repository** (pick one):

```bash
# Option A: clone and check out this release tag (recommended; docs and scripts match the release)
git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
git checkout panel-v53
# Option B: for "zero-build load" only, you just need docker/gpustack/ from this repo
```

**Download assets** (Release `panel-v53`; matches the table in §12):

```bash
mkdir -p .panel-assets && cd .panel-assets
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v53
curl -fLO $BASE/ASSETS-SHA256SUMS-v1.txt
curl -fLO $BASE/sm75-panel-v53.tar.gz.part-aa     # panel image part (single part, 1.43 GB)
# Only for the self-build route (B2); skip if you just want to start the panel:
curl -fLO $BASE/vendor-lo26-v53.tar.zst
curl -fLO $BASE/vendor-ipsenav-v53.tar.zst
curl -fLO $BASE/vendor-harness-0.3.0-rc.4.tar.gz
cd ..
```

**Verify** (sha256sum-compatible; `--ignore-missing` verifies only what you downloaded):

```bash
cd .panel-assets && sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing && cd ..
```

> You may skip the manual download: `load-panel-image-v1.sh` (§4) downloads `ASSETS-SHA256SUMS-v1.txt` and the image part into `.panel-assets/` automatically.

## 4. Load the image and assert the fingerprint

**Recommended: one command (download → sha256 verify → `docker load` → Id/Size assertions)**

```bash
bash docker/gpustack/scripts/load-panel-image-v1.sh
# Options: --dry-run (show URL/targets/expectations), --verify-only (download+verify only), --clean-parts (remove cached parts after load)
```

Success markers: `PANEL_VERIFY_OK parts=1`, `PANEL_LOAD_OK id=sha256:187407b8… size=4926331761`; on failure it prints `PANEL_LOAD_FAIL …` and exits 2 (missing dependency/entry/download) or 3 (sha256 or image assertion mismatch).

**Manual equivalent**:

```bash
cd .panel-assets
cat sm75-panel-v53.tar.gz.part-aa | gzip -dc | docker load
docker image inspect sm75-panel:v53 --format '{{.Id}} {{.Size}}'
# expected: sha256:187407b889c83d7afa6bb956adde3e098ed04435c4d75d3b117da9761a9cecff 4926331761
```

> Pinned image fingerprint: `sm75-panel:v53` Id `sha256:187407b889c83d7afa6bb956adde3e098ed04435c4d75d3b117da9761a9cecff`, Size `4,926,331,761` B (14 layers). Part naming: `sm75-panel-v53.tar.gz.part-*` (`split -b 1900M`; this release has a single part `part-aa`); the script matches via the manifest glob and sha256-verifies the part.

## 5. Create the network and `.env` (4 required items)

**1) External shared network** (`bench-net`; the panel takes static IP `172.30.4.5`, which must lie in this subnet):

```bash
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
```

> The name and subnet are configurable: `SM75_BENCH_NETWORK` (default `sm75-bench-verifiers`) and `SM75_PANEL_BENCH_IP` (default `172.30.4.5`, must be in the subnet).

**2) Copy the template and fill the 4 required items** (`.env` is in `.gitignore`; never commit it):

> Recommended: run the unified deploy script from the **repo root** — `bash docker/gpustack/scripts/deploy-panel-stack-v1.sh` (full 10-container stack by default, requiring the 4 search-stack images + the 40.9GB BenchLocal image; add `--panel-only` for panel only) — which generates the 4 random required secrets (never echoed), **prompts for `SEARXNG_CONTACT_URL`**, creates the bench network, starts the stack and waits for health. The manual steps below are equivalent:

```bash
cd docker/gpustack/panel
cp .env.stack.example .env
# generate random values (or edit .env by hand)
sed -i "s/^FIRECRAWL_POSTGRES_PASSWORD=.*/FIRECRAWL_POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env
sed -i "s/^SEARXNG_SECRET=.*/SEARXNG_SECRET=$(openssl rand -hex 24)/" .env
sed -i "s/^SM75_PROBE_TOKEN=.*/SM75_PROBE_TOKEN=$(openssl rand -hex 24)/" .env
sed -i "s/^SM75_BENCH_VERIFIER_KEY=.*/SM75_BENCH_VERIFIER_KEY=$(openssl rand -hex 24)/" .env
# Contact email/URL (strongly recommended by Wikipedia/Wikidata/OSM APIs; shown publicly; blank starts the panel but disables those engines)
# In .env: SEARXNG_CONTACT_URL=mailto:you@example.com or https://example.com/contact
```

| Variable (first 4 required; `SEARXNG_CONTACT_URL` strongly recommended) | Generate / value | Purpose |
|---|---|---|
| `FIRECRAWL_POSTGRES_PASSWORD` | `openssl rand -hex 16` | Firecrawl Postgres password |
| `SEARXNG_SECRET` | `openssl rand -hex 24` | SearXNG runtime secret |
| `SM75_PROBE_TOKEN` | `openssl rand -hex 24` | probe report Bearer token on the panel side; **must equal the engine-row env `SM75_PANEL_TOKEN`** |
| `SM75_BENCH_VERIFIER_KEY` | `openssl rand -hex 24` (≥32 chars) | shared verifier key between the panel and the 3 `sm75-bench-*` containers (not a model API key) |
| `SEARXNG_CONTACT_URL` | `mailto:you@example.com` or `https://...` (real contact email/URL, shown publicly) | strongly recommended by Wikipedia/Wikidata/OpenStreetMap engines; blank starts the panel but those three engines fail to register (the deploy script prompts for it) |

compose enforces these with `${VAR:?...}` at parse time (missing → error). `SEARXNG_CONTACT_URL` is not enforced by compose, but is strongly recommended (the deploy script prompts for it; if blank, the wikipedia/wikidata/openstreetmap engines fail to register). Common optional variables (annotated in the template): `SM75_PANEL_IMAGE` (default `sm75-panel:v53`), `SM75_PANEL_PORT` (default `1615`), `SM75_EXTENSIONS` (first-boot extensions; compose default `benchlocal`; e.g. `benchlocal,sql,speedtest`), `SM75_ENGINE_ID/RUNTIME/URL/MODEL/KEY` (default engine binding; may stay empty and be set via row env), `MINERU_URL`/`MINERU_API_KEY`, `SM75_BENCH_IMAGE`/`SM75_BENCH_VERIFIERS`, `FIRECRAWL_HOSTIP`/`FIRECRAWL_HOSTPORT`, `SM75_PANEL_DATA`, etc.

## 6. Start the panel

**Panel only (recommended starting point; `--no-deps` skips search-stack dependencies)**:

> **⚠ Shared host (`-p` project name)**: `docker-compose.stack.yml` pins the top-level `name: sm75-stack`. If a compose project with the same name already exists on the host, or port 1615 / the `sm75-bench-verifiers` network (`172.30.4.0/24`, panel static IP `172.30.4.5`) is taken, add `-p <your-project-name>` or use a clean host before starting:
> `docker compose -p sm75-panel2 -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel` (on a port clash also change `SM75_PANEL_PORT` in `.env`); if an older stack is still running on the same host, the shared external network `sm75-bench-verifiers` static IP `${SM75_PANEL_BENCH_IP:-172.30.4.5}` conflicts too → change `SM75_PANEL_BENCH_IP` in `.env` (e.g. `172.30.4.6`) or switch `SM75_BENCH_NETWORK` / stop the old stack; if the external network does not exist yet, create it first as in §5 (`--subnet 172.30.4.0/24`).

```bash
cd docker/gpustack/panel
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
docker compose -f docker-compose.stack.yml ps
```

**Full stack (optional)**: requires `docker load` of the 4 search-stack images first (`sm75-firecrawl:v2.11.987-f9f78be`, `sm75-firecrawl-playwright:2.0-20261225`, `sm75-firecrawl-nuq-postgres:17`, `sm75-searxng:2026.12.26-34c1913-cnfix1`, plus base images `redis:alpine`, `rabbitmq:3-management`), or provide `./vendor/{firecrawl,searxng}` source trees and drop `--no-build`; the BenchLocal verifier image (~40.9 GB, `SM75_BENCH_IMAGE`) is not in this release — start only 7 services first (`sm75-panel firecrawl-api firecrawl-playwright firecrawl-redis firecrawl-rabbitmq firecrawl-postgres searxng`), then `up -d` the three `sm75-bench-*` after loading the image.

```bash
docker compose -f docker-compose.stack.yml up -d --no-build --pull never   # full stack (when images are present)
```

**Side-effect-free config check** (starts nothing):

```bash
cp .env.stack.example .env.test   # fill any obviously fake values
docker compose -f docker-compose.stack.yml --env-file .env.test config --services | sort
# expected exactly 10 lines: firecrawl-api / firecrawl-playwright / firecrawl-postgres /
#              firecrawl-rabbitmq / firecrawl-redis / searxng / sm75-bench-bugfind /
#              sm75-bench-cli / sm75-bench-hermes / sm75-panel
```

Panel URL: `http://<host>:${SM75_PANEL_PORT:-1615}/` (default 1615). `sm75-panel` runs with `seccomp=unconfined` (the bundled browser component needs non-default seccomp); its health check is `curl -fsS http://127.0.0.1:1615/`.

## 7. First-boot verification

1. **Container & health**: `docker compose -f docker-compose.stack.yml ps` → `sm75-panel` is `healthy` (health check `GET /`, `interval 15s`, `start_period 10s`).
2. **HTTP reachable**: `curl -fsS http://127.0.0.1:1615/` returns the page HTML.
3. **Browser login**: open `http://<host>:1615/`, follow the prompt to set the access key and sign in; refreshing keeps the session.
4. **Probe frames (after connecting an engine)**: the monitoring page's top KPI strip shows host metrics (CPU model/freq/usage, load, memory, swap, uptime, temperature, hostname, network rate, disk list — 17 keys) and GPU/engine metrics; GPU live status polls every 0.5 s.
5. **Probe self-check (optional, after connecting)**: `bash deploy/deploy-probe.sh check --container <probe-container>` and `bash deploy/deploy-probe.sh check --bundle .` (run under `docker/gpustack/panel/probe/`).
6. **Workbench**: the panel's "workbench" page loads the built-in DSH runtime; search and document parsing depend on the Firecrawl plugin and `MINERU_URL` respectively.

## 8. Connect an engine (two paths)

> Common rules: the panel renders whatever the **probe** reports; `SM75_PANEL_TOKEN` (engine-row/probe side) must equal the panel `.env`'s `SM75_PROBE_TOKEN` (mismatch → 401). `SM75_ENGINE_URL` is only for the probe's internal `/metrics` scrape (inside the container: `127.0.0.1:<port>`); the cross-host external address goes in `SM75_ENGINE_ADVERTISE_URL` (or `SM75_ENGINE_ADVERTISE_HOST`) → frame `model_access.baseUrl` (required cross-host, never `127.0.0.1`; an explicitly invalid advertise yields `model_access=null` and does NOT fall back to 127). Report interval `SM75_PROBE_INTERVAL_S` defaults to 2 s and is **clamped to [0.5, 4] s** (out-of-range values are clamped and logged). Unset `SM75_PANEL_URL` = dry-run (frames printed to stdout, no POST). `SM75_ENGINE_KEY` is reported only as a `hasKey` boolean.

### Path A · GPUStack model row (probe built into the engine image)

For engine images that already contain the probe (e.g. the Pure-RT probe thin-layer image `vllm-sm75-rt:v0.2.1-clean-probe-r6c`, or the images in [docs/engines/sm75.md](engines/sm75.md)). Just add these to the GPUStack model row's env:

```sh
SM75_PANEL_URL=http://<panel-host>:1615/api/engine/v1/report
SM75_PANEL_TOKEN=<same value as SM75_PROBE_TOKEN in the panel .env>
SM75_ENGINE_ID=<row name / engine id>
SM75_ENGINE_URL=http://127.0.0.1:<engine-port>
SM75_ENGINE_ADVERTISE_URL=http://<gpu-host>:<port>
SM75_ENGINE_MODEL=<model name>
# Optional: P8 throttle chain (when no host pstate service exists; pick one of the two)
POWER_MODE=pstate
PSTATE_GPUS=0,1,2,3,4,5,6,7
PSTATE_IDLE_TIMEOUT=120
```

- `SM75_ENGINE_ID` is best set to the model row name; `SM75_ENGINE_ADVERTISE_URL` must be the panel-reachable GPU-host address and port (e.g. `http://192.0.2.10:8000`).
- P8: with `POWER_MODE=pstate` the wrapper starts the in-container supervisor; `PSTATE_GPUS` (managed GPU list, also the frame `gpu_ids` row tag source), `PSTATE_HIGH`/`PSTATE_LOW` (defaults 16/8), `PSTATE_IDLE_TIMEOUT` (default 1800, adjustable at runtime 30–86400). If the host already runs a `pstate-host` service, set `SM75_PSTATE_DISABLE=1` to avoid two writers on P-state. `libnvidia-api.so.1` must match the host driver version (`nvidia-pstated` dlopens it).
- Full parameters: [docs/engines/sm75.md](engines/sm75.md) (SM75 mainline), [docs/engines/rt.md](engines/rt.md) (Pure-RT); backend registration fields: [gpustack/backend-version-card-v1.md](../gpustack/backend-version-card-v1.md).
- Other probe env: `SM75_PROBE_DISABLE=1` (do not start the probe in the wrapper), `SM75_PROBE_P8_STUB=1` (legacy stub), `SM75_PROBE_MODEL_ACCESS=0` (frame `model_access` becomes `null`), `SM75_PROBE_P2P=0` (disable P2P capability matrix).

### Path B · Generic vLLM / OpenAI-compatible engines (`deploy-probe.sh`)

The probe bundle lives under `docker/gpustack/panel/probe/` (does not modify engine logic). First prepare a token file (mode 600, content = same value as the panel `SM75_PROBE_TOKEN`; the script only prints `token=set(len=N)`):

```bash
cd docker/gpustack/panel/probe
umask 077; printf '%s' '<same value as the panel SM75_PROBE_TOKEN>' > ./panel-token.txt

# sidecar dry-run (no docker calls, writes nothing): one probe container
bash deploy/deploy-probe.sh sidecar --gpus all --network host \
  --engine-url http://127.0.0.1:8000 --engine-model <model-name> \
  --advertise-url http://<gpu-host>:8000 \
  --panel-url http://<panel-host>:1615/api/engine/v1/report \
  --panel-token-file ./panel-token.txt --engine-id vllm035-gpu --dry-run

# drop --dry-run to execute; --print-compose / --write-compose <file> prints a compose snippet

# overlay (for buildable images such as vllm/vllm-openai:v0.35.0; P8 requires overlay; existing tag → rc=3, not overwritten)
bash deploy/deploy-probe.sh overlay --image vllm/vllm-openai:v0.35.0 \
  --tag vllm-v035-probe-1.1.0 --pstate-gpus 0,1,2,3 --pstate-idle-timeout 1800 \
  --advertise-url http://<gpu-host>:8000 --panel-token-file ./panel-token.txt --dry-run

# check / rollback
bash deploy/deploy-probe.sh check --container <probe-container>
bash deploy/deploy-probe.sh check --bundle .
bash deploy/deploy-probe.sh uninstall --name sm75-probe --clean-workdir --dry-run
```

- Two modes: `sidecar` = one sidecar container (default `--with-p8 off`, frame `power.state=null`; `--with-p8 experimental` is experimental); `overlay` = one MB-scale thin build on the target image (wrapper starts supervisor + probe, full P8). **Use overlay if you need P8.**
- Common options: `--dry-run`, `--panel-url`, `--panel-token-file`, `--engine-id`, `--engine-url`, `--advertise-url`, `--engine-model`, `--engine-key-file`, `--engine-runtime`, `--pstate-gpus/--pstate-high/--pstate-low/--pstate-idle-timeout`, `--nvapi-lib`, `--workdir`, `--probe-dir`, `--print-compose`/`--write-compose`, `--recreate`, `--force`. Exit codes: `0` ok; `2` bad args; `3` precondition/conflict; `4` execution failed; `5` partial; `check` failure `1`.
- Cross-host probe env as in Path A (`SM75_PANEL_URL`/`SM75_PANEL_TOKEN`/`SM75_ENGINE_ID`/`SM75_ENGINE_URL`/`SM75_ENGINE_ADVERTISE_URL`/`SM75_ENGINE_MODEL`); details and the full env table: [docker/gpustack/panel/probe/deploy/README.md](../docker/gpustack/panel/probe/deploy/README.md) and [docker/gpustack/panel/probe/README.md](../docker/gpustack/panel/probe/README.md).

## 9. Optional extras

- **Search stack** (Firecrawl + SearXNG): load the 4 search-stack images then start the full stack (§6), or point `FIRECRAWL_URL`/`SEARXNG_ENDPOINT` at external instances; Firecrawl API publishes only on `127.0.0.1:3002` by default (`FIRECRAWL_HOSTIP`/`FIRECRAWL_HOSTPORT` change it).
- **DSH plugins / workbench**: the panel image bundles the DSH runtime and preset plugins (`dsh-seed`, `vendor/{python,pnpm,node}` are bundled in the repo/image); the "plugins" page lists and toggles local plugins.
- **MinerU document parsing**: set `MINERU_URL` / `MINERU_API_KEY` in `.env`.
- **BenchLocal 3 verifiers** (~40.9 GB image `vllm-sm75-gpustack:v0.1.7-cn-r33df5-bench`, overridable via `SM75_BENCH_IMAGE`): not in this release; after `docker pull`/`docker save`+`docker load` match the image name in `.env` and `up -d` the three `sm75-bench-*`; `/console-api/benchlocal` returns `ready:true` for `bugfind-15`/`cli-40`/`hermesagent-20`.
- **Self-build the panel image (route B2)**: use this release's `vendor-lo26-v53.tar.zst`, `vendor-ipsenav-v53.tar.zst`, `vendor-harness-0.3.0-rc.4.tar.gz` (needs `zstd`; the build itself still needs network for the base image/apt/pip/npm):

```bash
bash docker/gpustack/scripts/prefetch-panel-assets-v1.sh     # download+verify lo26/ipsenav/harness, unpack into vendor/ and assemble .panel-build-ctx/; --dry-run previews
cd docker/gpustack/vendor && sha256sum -c --ignore-missing SHA256SUMS && cd ../../..
docker build -f .panel-build-ctx/panel/Dockerfile.sm75-panel -t sm75-panel:v53 .panel-build-ctx
```

  Success markers (log tail): `PANEL_VERSION_OK`, `SHAS_OK`, `NODE_CHECK_OK`, `PLUGIN_VERSION_OK`, `THREE_PLUGIN_SEED_OK`, `PRESET_DRIFT_CHECK_OK`, `VENV_IMPORTS_OK`. `prefetch` takes the harness from Release `panel-v53`'s `vendor-harness-0.3.0-rc.4.tar.gz` (sha256 pinned in the script: `0cd7fb6d…`), renames it to `docker/gpustack/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` and unpacks it into `.panel-build-ctx/harness/`.

## 10. Upgrade, rollback and backup

```bash
cd docker/gpustack/panel
# back up .env before upgrading (never commit it)
cp .env .env.bak-$(date +%Y%m%d-%H%M%S)

# upgrade: load the new image, set SM75_PANEL_IMAGE=sm75-panel:<new tag> in .env, recreate the panel only (--no-deps)
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
docker compose -f docker-compose.stack.yml ps

# rollback: set SM75_PANEL_IMAGE back to the old tag (old tags are kept) and run up -d again
# full-stack stop/cleanup (do NOT add -v: it deletes data volumes; bench-net is external and survives down)
docker compose -f docker-compose.stack.yml down
```

- Data lives in named volumes (`sm75-stack_sm75-panel-data` ↔ `/var/lib/gpustack/panel`, `sm75-stack_sm75-panel-dsh-data` ↔ `/dsh`, etc.); upgrade/recreate keeps volumes.
- Probe rollback: switch the model-row image back to the old probe image and restart the row per platform flow; or `SM75_PROBE_P8_STUB=1` (legacy stub), `SM75_PSTATE_DISABLE=1` (disable P8).
- Keep the release part in `.panel-assets/` for reinstall (or `--clean-parts` and re-download).

## 11. FAQ

| Symptom | Cause / fix |
|---|---|
| Panel container exits right after start / browser-plugin failures | compose already sets `security_opt: seccomp=unconfined` (bundled Chromium needs it); make sure it is not overridden |
| `docker compose up` complains about 4 missing search-stack images | the 4 search-stack images are not in this release: start the panel only with `up -d --no-deps … sm75-panel`; or `docker load` the 4 images / provide `./vendor/{firecrawl,searxng}` source trees and drop `--no-build` |
| `sm75-bench-*` not ready | BenchLocal 40.9 GB image not loaded: start the 7 services first; after loading run `up -d` on the three `sm75-bench-*`; or point `SM75_BENCH_IMAGE` at a local equivalent |
| Probe reports 401 / rejected | row/probe env `SM75_PANEL_TOKEN` differs from the panel `.env` `SM75_PROBE_TOKEN`; fix and restart the container |
| `model_access` is `null` | neither `SM75_ENGINE_URL` nor `SM75_ENGINE_ADVERTISE_URL/HOST` is set, or the explicit advertise is invalid (non-http/https, missing host, bad port); explicit invalid does not fall back to 127 |
| Interval 0.5 s does not take effect | `SM75_PROBE_INTERVAL_S` is clamped to **[0.5, 4] s** (default 2); out-of-range is clamped and logged |
| P8 not working / host conflict / sidecar has no P8 | `sidecar` defaults to `--with-p8 off` (use overlay for P8); the in-container supervisor and a host `pstate-host` service are mutually exclusive (stop the host unit or set `SM75_PSTATE_DISABLE=1`); `libnvidia-api.so.1` must match the host driver version |
| Engine container lacks `curl`, P8 not ready | since probe `v1.1.0-r6c` the supervisor prefers `python3 urllib`, falling back to curl only without python3; check the probe version |
| Port confusion (e.g. 40000 ↔ 40001) | `SM75_ENGINE_URL` is the probe's internal scrape address (127.0.0.1 engine port inside the container); the external address goes in `SM75_ENGINE_ADVERTISE_URL/HOST`; panel port is `SM75_PANEL_PORT` (default 1615) |
| Cannot build the panel image (route B2) | missing `vendor/{lo26,ipsenav}` or `harness`: run `docker/gpustack/scripts/prefetch-panel-assets-v1.sh` first (`dsh-seed` and `vendor/{python,pnpm,node}` are bundled); or use route B1 `load-panel-image-v1.sh` (zero build) |
| `sha256sum -c` fails | re-download that asset (compare bytes/sha256 in §12); add `--ignore-missing` when only some files are present; check for interrupted downloads |
| SearXNG mount `Permission denied` | the SearXNG entrypoint chowns `./searxng` to `977:977`; use `sudo chown`/`sudo rm` or switch to a named volume |
| Only one part file `part-aa`? | the gzipped image is 1,432,391,204 B (< 1900M), so `split` produces a single part — normal; the script globs `part-*` |
| `docker compose up` reports a project name / network / port conflict (host already has a `sm75-stack` project or 1615 is taken) | start under another project with `-p <your-project-name>`, or use a clean host; on a port clash change `SM75_PANEL_PORT` in `.env`; the `sm75-bench-verifiers` network must use subnet `172.30.4.0/24` (delete and recreate it on that subnet if needed) |

## 12. Asset manifest / verification table / version & boundaries

**Release `panel-v53` assets** (download URL prefix `https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v53/`):

| Asset | Bytes | sha256 | Purpose |
|---|---:|---|---|
| `sm75-panel-v53.tar.gz.part-aa` | 1,432,391,204 | `9c6ffda06eab36530fcb8c0287e3e054ce2448b32d34b57c1336337db770fdab` | `sm75-panel:v53` image part (`docker save \| gzip -1`, `split -b 1900M`, 1 part) |
| `vendor-lo26-v53.tar.zst` | 284,553,686 | `7e1af34b86b98c47ff1e7a971e564f647bc219153e0cb4579d1814b58fee2314` | route B2 build asset: `vendor/lo26/` (inner `SHA256SUMS` self-check after unpack) |
| `vendor-ipsenav-v53.tar.zst` | 252,253,887 | `5ef3314fcddce899e62300e9b6eef1bba949c86054f329c90fc98eec914ae5ba` | route B2 build asset: `vendor/ipsenav/` |
| `vendor-harness-0.3.0-rc.4.tar.gz` | 234,022,569 | `0cd7fb6dfb4bd822220b4bfba54234991dab2c08a8fda1b53a8d6583cfb552ce` | route B2 build asset: harness (placed as `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz`, identical bytes) |
| `ASSETS-SHA256SUMS-v1.txt` | 908 | (the manifest itself) | sha256 manifest of the 4 assets above (`sha256sum -c --ignore-missing`) |
| `panel-deploy-from-zero-v53.md` | — | — | standalone MD copy of this guide |

- Image fingerprint: `sm75-panel:v53` Id `sha256:187407b889c83d7afa6bb956adde3e098ed04435c4d75d3b117da9761a9cecff`, Size `4,926,331,761` B (14 layers).
- Verification: `sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing` (sha256sum format, comment lines allowed); `load-panel-image-v1.sh` / `prefetch-panel-assets-v1.sh` verify per file and fail closed on mismatch (exit 3).
- **Version & boundaries (stated plainly)**:
  - This release contains: the `sm75-panel:v53` image part, route B2 build assets (lo26/ipsenav/harness), the sha256 manifest, and the MD copy of this guide.
  - It does NOT contain: the 4 search-stack images, the 3 BenchLocal verifier images (~40.9 GB), or engine images (`vllm-sm75-gpustack:*`, `vllm-sm75-rt:*`) — obtain those per §6/§9 and the engine docs.
  - The commands in this guide match the in-repo files (`docker/gpustack/panel/docker-compose.stack.yml`, `.env.stack.example`, `docker/gpustack/scripts/*`, `docker/gpustack/panel/probe/`); the image Id/Size and asset sha256 values are pinned from actual measurements.
  - Version binding: the `panel-v53` release assets and docs are pinned to this version; do not mix `sm75-panel:v53` with assets from other versions.
