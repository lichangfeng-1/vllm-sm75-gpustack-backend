# Standalone Panel Release panel-v58 — From-Zero Deployment Guide (sm75-panel:v58)

> This page is the complete from-zero guide to deploying the standalone panel `sm75-panel:v58`: **no GPU required, no engine required first** — run the TL;DR below to bring the panel up and open it in a browser; then use the chapters to connect engines, probes and optional extras.
> Companion docs: deployment manual [panel/docs/panel-deploy.md](panel-deploy.md) · standalone panel stack [panel/README-stack.md](../README-stack.md) · script usage [panel/scripts/README.md](../scripts/README.md) · 中文: [panel-deploy-from-zero.md](panel-deploy-from-zero.md)

## TL;DR · Quick Start (fewest commands to a running panel)

> Prerequisites: Linux host (tested on Ubuntu 24.04) + Docker 29.x + the `docker compose` plugin; repo cloned (the commands below run from the repo root). Free disk ≥ 9 GB (panel image ~4.65 GB + search-stack bundle ~1.25 GB + part cache 2.7 GB; `--clean-parts` frees the parts afterwards). The panel itself needs no GPU/driver. For weak networks see §3 "Get the materials" (full clone / deploy bundle). **Weak network**: do not use `git clone --sparse` (`panel/` is ~15,029 files / ~284 MB; a weak-link test did not finish in 600 s); prefer the Release deploy bundle `panel-v58-deploy-bundle.tar.gz` (1.4 MB, 58 files) — see §3.

```bash
# 1) Download assets + sha256 manifest into panel/.panel-assets/ (panel image 1 part 1.46 GB + search stack 1 part 1.25 GB; -C - resumes)
mkdir -p panel/.panel-assets && cd panel/.panel-assets
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58
curl -fLO $BASE/ASSETS-SHA256SUMS-v1.txt
curl -fLO -C - $BASE/sm75-panel-v58.tar.gz.part-aa
curl -fLO -C - $BASE/sm75-search-stack-v58.tar.gz.part-aa
cd ../..
# 1b) Verify what you downloaded (--ignore-missing; here 2 items (panel/search part) = 2/2 OK = 2 of 8 manifest lines; sums itself is not checked; min/full table in §3)
(cd panel/.panel-assets && sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing)

# 2) Verify + docker load + assertions (success: PANEL_VERIFY_OK / PANEL_LOAD_OK id=…; SEARCH_LOAD_OK images=6)
bash panel/scripts/load-panel-image-v1.sh
bash panel/scripts/load-search-stack-v1.sh

# 3) One-shot deploy (default panel+search, 7 containers): generates .env + 4 random secrets (never echoed), prompts for SEARXNG_CONTACT_URL, creates the bench network, ups and waits for health
bash panel/scripts/deploy-panel-stack-v1.sh

# 4) Verify (expect sm75-panel healthy; curl returns page HTML)
docker compose -f panel/docker-compose.stack.yml ps
curl -fsS http://127.0.0.1:1615/ | head -c 200; echo
```

Open `http://<host>:1615/` in a browser and follow the prompt to set the access key and sign in. Connect an engine/probe → §8; BenchLocal, self-build, panel-only etc. → §6/§9.

> **Panel only (1 container)**: `bash panel/scripts/deploy-panel-stack-v1.sh --panel-only` (needs only the panel image; does not start search/verifier services); manual equivalent in §6.
>
> **Deploy-script components**: `--components panel|search|bench` (comma-separated; `panel` is always included), `--panel-only`, `--with-search`, `--with-bench`, `--list-components`; on an interactive TTY with no component flags a menu is shown (recommends `panel+search`, or `panel` when search images are missing); non-interactive with no flags defaults to `panel+search`. Also `--dry-run`/`--no-up`/`--non-interactive`/`--skip-contact-url`/`--env-file` (see [scripts/README.md](../scripts/README.md)).
>
> **AI agent deployment**: copy the prompt in [agent-deploy-prompt.en.md](agent-deploy-prompt.en.md) (Chinese: [agent-deploy-prompt.md](agent-deploy-prompt.md)) to your agent (env check → confirm contact email/components → download & verify → load → deploy → health check → report).

> **⚠ Shared-host note (`-p` project name)**: the compose file pins the top-level `name: sm75-stack`; if the host already runs a compose project with the same name (e.g. another panel stack), `up` conflicts on the project name / networks / ports. Add `-p <your-project-name>` (e.g. `docker compose -p sm75-panel2 -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel`) or use a clean host; also make sure port 1615 and the external network `sm75-bench-verifiers` (`172.30.4.0/24`) are free — if the port is taken, change `SM75_PANEL_PORT` in `.env`. If an older stack is still running on the same host, its shared external network `sm75-bench-verifiers` and static IP `${SM75_PANEL_BENCH_IP:-172.30.4.5}` will conflict with the new project — change `SM75_PANEL_BENCH_IP` in `.env` (e.g. `172.30.4.6`) or set `SM75_BENCH_NETWORK` to a new network / stop the old stack.

## 1. What this release is · topology

`panel-v58` is the **standalone panel release**: the core artifact is the `sm75-panel:v58` image (a standalone container, **not merged into the engine image**), shipped alongside the repo's compose file (`panel/docker-compose.stack.yml`), env template (`.env.stack.example`), scripts (`panel/scripts/`) and the probe thin layer (`panel/probe/`).

Topology (two combinations; panel alone is enough to start):

```
browser ──HTTP──▶  sm75-panel:v58 (port 1615, container sm75-panel)
                        ▲
                        │ probe frames (POST /api/engine/v1/report, Bearer=SM75_PROBE_TOKEN)
                        │
       engine container (GPUStack model row / generic vLLM) ── probe thin layer (optional; built-in or deploy-probe.sh)
```

- **Panel only**: the image part in this release is all you need; the panel ships monitoring, quick chat, workbench (built-in DSH runtime), speedtest/SQL/BenchLocal pages, plugin page, etc. Without an engine the monitoring/speedtest pages have no data; the rest of the UI works.
- **With engines (optional)**: all GPU/engine/host metrics shown in the panel arrive via the **probe**; the panel never scrapes the engine directly. The probe is either built into our engine images or injected into generic OpenAI-compatible engines via `deploy-probe.sh sidecar|overlay` (§8).
- **Full stack (optional)**: `docker-compose.stack.yml` defines 10 containers (panel + 6 search-stack services `firecrawl-*`/`searxng` + 3 BenchLocal verifiers `sm75-bench-*`); the search-stack 6-image bundle ships with this Release (§4); the BenchLocal verifier image (`sm75-bench:20261228-v1`, ~4.1 GB, not on a public registry) is not included (§9).

Release `panel-v58` assets: the `sm75-panel:v58` image part, `vendor/{lo26,ipsenav}` build assets (for the self-build route), `harness` (self-build route), the sha256 manifest, and a standalone MD copy of this guide. Bytes and sha256 per asset: §12.

## 2. Prerequisites

| Item | Requirement | Notes |
|---|---|---|
| OS | Linux (tested: Ubuntu 24.04) | must run Docker and `docker compose` |
| Docker | Docker 29.x + `docker compose` plugin | commands use compose v2 syntax (`docker compose`, not `docker-compose`) |
| Disk | ≥ 9 GB free (image ~4.65 GB + part 1.46 GB; clean parts after load with `--clean-parts`) | data volumes grow with use |
| Ports | host port 1615 reachable (`SM75_PANEL_PORT` changes it) | by default only panel 1615 and Firecrawl loopback 3002 (full stack) are published |
| GPU / driver | **not needed for the panel itself** | only needed when connecting engines, per engine docs: test environment is Ubuntu 24.04 + NVIDIA driver 580.178.04 + 8×Tesla T10 (engine params: optional, see the READMEs under sm75/ and rt/ in a full clone); the P8 chain relies on host `libnvidia-api.so.1` matching the driver version |
| Tools | `curl`, `tar`, `sha256sum`, `gzip` | route B2 (self-build) also needs `zstd` to unpack `.tar.zst` (script exits 2 with `missing=zstd`) |
| Browser | modern Chrome / Edge | for the panel UI |

## 3. Get the materials (release assets / source)

**Get the repository** (pick one of three; option C — deploy bundle — is the weak-network choice):

```bash
# Option A: clone and check out this release tag (recommended on good networks; full repo ~568 MB)
git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
git checkout panel-v58

# Option B: sparse-checkout for panel/ only (good networks only)
#   Note: panel/ is ~15,029 files / ~284 MB; on a weak link (~35 KB/s) a test did not finish in 600 s — use option C there.
git clone --filter=blob:none --sparse https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend && git sparse-checkout set panel && git checkout panel-v58

# Option C (weak network preferred): deploy bundle panel-v58-deploy-bundle.tar.gz (1.4 MB, 58 files; unpacks to panel/; no git needed)
#   Contains panel/ deploy essentials: docker-compose.stack.yml, .env.stack.example, scripts/, searxng/ config,
#   docs/, probe/, README*.md, assets/panel-*.png, vendor/README.md, offline/README.md
mkdir -p panel/.panel-assets && cd panel/.panel-assets
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58
curl -fLO $BASE/ASSETS-SHA256SUMS-v1.txt
curl -fLO -C - $BASE/panel-v58-deploy-bundle.tar.gz
curl -fLO $BASE/panel-deploy-from-zero-v58.md
curl -fLO $BASE/agent-deploy-prompt-v58.md
sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing   # 3 files downloaded -> 3/3 OK (3 of 8 manifest lines)
cd ../.. && tar -xzf panel/.panel-assets/panel-v58-deploy-bundle.tar.gz   # unpacks panel/ into the current directory
```

> Option C ships only the `panel/` deploy essentials (no `sm75/` / `rt/` source folders, no image parts); image assets are still downloaded from the Release as below (or automatically by the §4 load scripts).

**Download the image assets** (Release `panel-v58`; matches the §12 table; `-C -` resumes interrupted downloads):

```bash
mkdir -p panel/.panel-assets && cd panel/.panel-assets
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58
curl -fLO $BASE/ASSETS-SHA256SUMS-v1.txt
curl -fLO -C - $BASE/sm75-panel-v58.tar.gz.part-aa         # 1,462,373,920 B (~1.46 GB)
curl -fLO -C - $BASE/sm75-search-stack-v58.tar.gz.part-aa  # 1,250,177,809 B (~1.25 GB; skip for panel only)
# Route B2 (self-build) needs the following three (~771 MB total); skip for zero-build load:
curl -fLO -C - $BASE/vendor-lo26-v58.tar.zst               # 284,553,686 B
curl -fLO -C - $BASE/vendor-ipsenav-v58.tar.zst            # 252,253,887 B
curl -fLO -C - $BASE/vendor-harness-0.3.0-rc.4.tar.gz      # 234,022,569 B
cd ../..
```

**Verify** (sha256sum compatible; `--ignore-missing` verifies only what you downloaded — without it, missing entries FAIL):

```bash
cd panel/.panel-assets && sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing && cd ../..
```

**Minimum set / full set check table** (the manifest has 8 entries; use `--ignore-missing` for partial downloads):

| Scenario | Assets you need at minimum | `--ignore-missing` result |
|---|---|---|
| Panel only (`--panel-only`) | `ASSETS-SHA256SUMS-v1.txt` + `sm75-panel-v58.tar.gz.part-aa` | 1/1 OK (1 of 8 manifest lines) |
| Panel + search stack (default) | + `sm75-search-stack-v58.tar.gz.part-aa` | 2/2 OK (2 of 8) |
| + docs (guide / agent / deploy bundle) | + `panel-deploy-from-zero-v58.md`, `agent-deploy-prompt-v58.md`, `panel-v58-deploy-bundle.tar.gz` | 5/5 OK (5 of 8) |
| Everything (all 8, incl. 3 vendor assets for Route B2) | all 8 files | 8/8 OK (8 of 8) |

> The TL;DR downloads only 3 files (sums + panel part + search part) → **2/2 OK (2 of 8 manifest lines)**; `8/8` holds only when all 8 files are downloaded (including the 3 vendor assets). The 3 vendor assets are only needed for Route B2 self-build, not for zero-build load.

**Weak-network downloading** (large parts on a slow link):

- Observed single-connection throughput (external weak link) ~40–300 KB/s, 8 parallel ~640 KB/s; the two big parts (2.71 GB) may take 1–2 hours — use `-C -` resume: rerun the **same command** after an interruption and it continues; you can spread it over sessions.
- You may download the two large parts in parallel (each with `-C -`):

```bash
mkdir -p panel/.panel-assets && cd panel/.panel-assets
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58
curl -fL --retry 3 --retry-delay 5 -C - -O $BASE/sm75-panel-v58.tar.gz.part-aa &
curl -fL --retry 3 --retry-delay 5 -C - -O $BASE/sm75-search-stack-v58.tar.gz.part-aa &
wait
cd ../.. && (cd panel/.panel-assets && sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing)
```

> You can skip the manual download: `load-panel-image-v1.sh` / `load-search-stack-v1.sh` in §4 download `ASSETS-SHA256SUMS-v1.txt` and the matching parts into `panel/.panel-assets/` automatically.

## 4. Load the image and assert the fingerprint

**Recommended: one script per image set (download → sha256 verify → `docker load` → assertions)**

```bash
bash panel/scripts/load-panel-image-v1.sh      # panel image: asserts the Image Id (Size is printed for reference only)
bash panel/scripts/load-search-stack-v1.sh     # search-stack 6-image bundle: asserts the 6 tags after load (skip for panel only)
# Common options: --dry-run (show URLs/targets/expectations); --verify-only (download+verify only); --clean-parts
```

Success markers: `PANEL_VERIFY_OK parts=1`, `PANEL_LOAD_OK id=sha256:00c5d753… size=…`, `SEARCH_LOAD_OK images=6`; on failure the scripts print `PANEL_LOAD_FAIL …` / `SEARCH_LOAD_FAIL …` and exit 2 (missing dependency/entry/download) or 3 (sha256 or image assertion mismatch).

> **Search-stack generic tag note (`redis:alpine` / `rabbitmq:3-management`)**: the search bundle ships these two generic tags. If the host already has same-name tags with different IDs, `load-search-stack-v1.sh` prints `SEARCH_PRE_TAG` before load and `WARN_SEARCH_TAG_CONFLICT` plus a restore command (`docker tag <old-id> redis:alpine`) after load; running containers are bound by Image Id and unaffected, and old images are not deleted.

**Manual equivalent**:

```bash
cd panel/.panel-assets
cat sm75-panel-v58.tar.gz.part-aa | gzip -dc | docker load
docker image inspect sm75-panel:v58 --format '{{.Id}}'
# expected: sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b
cat sm75-search-stack-v58.tar.gz.part-aa | gzip -dc | docker load
for t in sm75-firecrawl:v2.11.987-f9f78be sm75-firecrawl-playwright:2.0-20261225 sm75-firecrawl-nuq-postgres:17 sm75-searxng:2026.12.26-34c1913-cnfix1 redis:alpine rabbitmq:3-management; do docker image inspect "$t" --format '{{.RepoTags}} {{.Id}}'; done
cd ../..
```

> Image fingerprint (pinned): `sm75-panel:v58` Id `sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b`, reference Size `4,992,705,471` B (14 layers; Docker 29's containerd store may report a compressed Size — informational, Image Id is authoritative); **the scripts assert the Image Id only** (Docker 29 with the containerd image store may report a compressed Size, so Size is informational). Part naming: `sm75-panel-v58.tar.gz.part-*`, `sm75-search-stack-v58.tar.gz.part-*` (`split -b 1900M`; one part `part-aa` each in this release); scripts match parts from the manifest and always verify sha256 even for a single part. The search-stack bundle carries the 6 service images (plus extra build-base layers); only the 6 tags above are asserted after load.

## 5. Create the network and `.env` (4 required items)

**1) External shared network** (`bench-net`; the panel takes static IP `172.30.4.5`, which must lie in this subnet):

```bash
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true
```

> The name and subnet are configurable: `SM75_BENCH_NETWORK` (default `sm75-bench-verifiers`) and `SM75_PANEL_BENCH_IP` (default `172.30.4.5`, must be in the subnet).

**2) Copy the template and fill the 4 required items** (`.env` is in `.gitignore`; never commit it):

> Recommended: run the unified deploy script from the **repo root** — `bash panel/scripts/deploy-panel-stack-v1.sh` (default `panel+search`, 7 containers — needs the panel image + search-stack 6-image bundle; add `--panel-only` for panel only, or `--with-bench` to add BenchLocal with the bench image) — it generates 4 random secrets (never echoed), prompts for `SEARXNG_CONTACT_URL` when `search` is selected, creates the network, ups and waits for health. Manual equivalent below:

```bash
cd panel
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

compose enforces these with `${VAR:?...}` at parse time (missing → error; the deploy script always fills them even for panel-only). `SEARXNG_CONTACT_URL` is not enforced by compose; it is prompted/validated only when the `search` component is selected (if blank, the wikipedia/wikidata/openstreetmap engines fail to register). Common optional variables (annotated in the template): `SM75_PANEL_IMAGE` (default `sm75-panel:v58`), `SM75_PANEL_PORT` (default `1615`), `SM75_PANEL_VERSION` (version badge, default `v58`), `SM75_SINGLE_CONTAINER` (default 0/blank = independent panel; `1` = legacy single-container mode), `SM75_EXTENSIONS` (first-boot extensions; default `sql,speedtest`; add `benchlocal` for BenchLocal), `SM75_DISABLE_BROWSER=1` (optional: skip installing the ipsenav-browser plugin), `SM75_ENGINE_ID/RUNTIME/URL/MODEL/KEY` (default engine binding; may stay empty and be set via row env), `MINERU_URL`/`MINERU_API_KEY`, `SM75_BENCH_IMAGE` (default `sm75-bench:20261228-v1`)/`SM75_BENCH_VERIFIERS`, `FIRECRAWL_HOSTIP`/`FIRECRAWL_HOSTPORT`, `SM75_PANEL_DATA`, etc.

## 6. Start containers (components: panel / search / bench)

**Recommended: the unified deploy script** (run from the repo root; it creates the network, writes .env and waits for health):

```bash
bash panel/scripts/deploy-panel-stack-v1.sh                    # interactive menu (recommends panel+search)
bash panel/scripts/deploy-panel-stack-v1.sh --components panel,search --non-interactive  # panel + search stack (7 containers)
bash panel/scripts/deploy-panel-stack-v1.sh --panel-only       # panel only (1 container; --no-deps)
bash panel/scripts/deploy-panel-stack-v1.sh --with-bench       # add the 3 BenchLocal verifiers (needs the bench image)
bash panel/scripts/deploy-panel-stack-v1.sh --list-components  # print components/services/images
```

Image pre-check: the script runs `docker image inspect` for each image of the selected components; any missing image → it lists what is missing and how to obtain it, then exits 3 (it does not write `.env` or start containers). `SEARXNG_CONTACT_URL` is required/prompted only when `search` is selected; skipped for panel-only. When `search` is not selected (`--panel-only`, `--components panel,bench`) the script adds `--no-deps` for the selected services, so the search stack is not pulled in via `depends_on`; with `search`, an explicit service list is used.

**Manual equivalent**:

```bash
cd panel
# panel only (--no-deps: no search/verifier services; Firecrawl/SearXNG features are unavailable without search images)
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
# panel + search stack (7 containers; needs the 6 search images loaded)
docker compose -f docker-compose.stack.yml up -d --no-build --pull never sm75-panel searxng firecrawl-api firecrawl-playwright firecrawl-redis firecrawl-rabbitmq firecrawl-postgres
# full stack (10 containers; also needs the BenchLocal verifier image sm75-bench:20261228-v1)
docker compose -f docker-compose.stack.yml up -d --no-build --pull never
docker compose -f docker-compose.stack.yml ps
```

> **Use images only (`--no-build --pull never`)**: the deploy bundle / this Release does not ship `vendor/` source build trees (`firecrawl`, `searxng` sources live only in the full repo); do not drop `--no-build --pull never` from a manual `docker compose up` (otherwise it may fail with a missing build context). The deploy script always passes both flags.

> **⚠ Non-clean host (`-p` project name)**: the compose file pins `name: sm75-stack`. If a compose project with that name exists, or port 1615 / the `sm75-bench-verifiers` network (`172.30.4.0/24`, panel static IP `172.30.4.5`) is taken, use `-p <name>` or a dedicated host: `docker compose -p sm75-panel2 -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel` (also change `SM75_PANEL_PORT` in `.env` on port conflicts). If an old stack is still running on the same host, the shared external network `sm75-bench-verifiers` and its static IP `${SM75_PANEL_BENCH_IP:-172.30.4.5}` conflict → change `SM75_PANEL_BENCH_IP` (e.g. `172.30.4.6`) or `SM75_BENCH_NETWORK`, or stop the old stack; create the external network first if missing (§5, `--subnet 172.30.4.0/24`).

**Zero-side-effect config check** (starts nothing):

```bash
cd panel && cp .env.stack.example .env.test   # any obviously fake values are fine
docker compose -f docker-compose.stack.yml --env-file .env.test config --services | sort
# expect exactly 10 lines: firecrawl-api / firecrawl-playwright / firecrawl-postgres /
#              firecrawl-rabbitmq / firecrawl-redis / searxng / sm75-bench-bugfind /
#              sm75-bench-cli / sm75-bench-hermes / sm75-panel
cd ..
```

Panel URL: `http://<host>:${SM75_PANEL_PORT:-1615}/` (default 1615). `sm75-panel` runs with `seccomp=unconfined` (the bundled browser component needs non-default seccomp); its health check is `curl -fsS http://127.0.0.1:1615/`.

> **Container names**: the compose project is fixed to `sm75-stack`, so actual containers are `sm75-stack-sm75-panel-1` etc.; scripts and docs operate on service names (`docker compose ps -q sm75-panel`), never on hardcoded container names.
>
> **Three version numbers**: the top-bar badge shows the panel version (`SM75_PANEL_VERSION`, default `v58`); the image tag `sm75-panel:v58` is the image version; the engine version comes from the connected engine/probe row (shown as "no engine reported" when none is connected). They upgrade independently.
>
> **Independent panel without an engine**: without an engine the panel still works (workbench/settings/monitoring available; the empty-state copy no longer claims "local direct read"); to connect an engine see §8.

## 7. First-boot verification

1. **Container & health**: `docker compose -f docker-compose.stack.yml ps` → `sm75-panel` is `healthy` (health check `GET /`, `interval 15s`, `start_period 10s`).
2. **HTTP reachable**: `curl -fsS http://127.0.0.1:1615/` returns the page HTML.
3. **Browser login**: open `http://<host>:1615/`, follow the prompt to set the access key and sign in; refreshing keeps the session.

3b. **Headless verification (HTTP level)** (no desktop/remote box; never print the key value): anonymous `GET /console-api/session` returns the shape fields (200); `/console-api/harness/start` requires a login cookie. Read the in-container access key file (default `/var/lib/gpustack/panel/key`, 43 chars), POST `/console-api/login` to get a cookie and verify (key goes to a temp file only and is removed afterwards):

```bash
C=$(docker compose -f panel/docker-compose.stack.yml ps -q sm75-panel)
PORT=${SM75_PANEL_PORT:-1615}
umask 077   # temp files are created 0600 (key/cookie)
docker exec "$C" cat /var/lib/gpustack/panel/key > /tmp/.sm75_key && chmod 600 /tmp/.sm75_key
python3 -c 'import json,sys; print(json.dumps({"token": open(sys.argv[1]).read().strip()}))' /tmp/.sm75_key > /tmp/.sm75_login.json && chmod 600 /tmp/.sm75_login.json
curl -sS -c /tmp/.sm75_cookie -H 'Content-Type: application/json' --data-binary @/tmp/.sm75_login.json \
  -o /dev/null -w 'login_http=%{http_code}\n' "http://127.0.0.1:${PORT}/console-api/login"
curl -sS -b /tmp/.sm75_cookie -o /dev/null -w 'session_http=%{http_code}\n' "http://127.0.0.1:${PORT}/console-api/session"
curl -sS -b /tmp/.sm75_cookie -X POST -H 'Content-Type: application/json' --data '{}' \
  -o /dev/null -w 'harness_start_http=%{http_code}\n' "http://127.0.0.1:${PORT}/console-api/harness/start"
rm -f /tmp/.sm75_key /tmp/.sm75_login.json /tmp/.sm75_cookie
# expect: login_http=200, session_http=200, harness_start_http=200
```
4. **Probe frames (after connecting an engine)**: the monitoring page's top KPI strip shows host metrics (CPU model/freq/usage, load, memory, swap, uptime, temperature, hostname, network rate, disk list — 17 keys) and GPU/engine metrics; GPU live status polls every 0.5 s.
5. **Probe self-check (optional, after connecting)**: `bash deploy/deploy-probe.sh check --container <probe-container>` and `bash deploy/deploy-probe.sh check --bundle .` (run under `panel/probe/`).
6. **Workbench**: the panel's "workbench" page loads the built-in DSH runtime; search and document parsing depend on the Firecrawl plugin and `MINERU_URL` respectively.

## 8. Connect an engine (two paths)

> Common rules: the panel renders whatever the **probe** reports; `SM75_PANEL_TOKEN` (engine-row/probe side) must equal the panel `.env`'s `SM75_PROBE_TOKEN` (mismatch → 401). `SM75_ENGINE_URL` is only for the probe's internal `/metrics` scrape (inside the container: `127.0.0.1:<port>`); the cross-host external address goes in `SM75_ENGINE_ADVERTISE_URL` (or `SM75_ENGINE_ADVERTISE_HOST`) → frame `model_access.baseUrl` (required cross-host, never `127.0.0.1`; an explicitly invalid advertise yields `model_access=null` and does NOT fall back to 127). Report interval `SM75_PROBE_INTERVAL_S` defaults to 2 s and is **clamped to [0.5, 4] s** (out-of-range values are clamped and logged). Unset `SM75_PANEL_URL` = dry-run (frames printed to stdout, no POST). `SM75_ENGINE_KEY` is reported only as a `hasKey` boolean.

### Path A · GPUStack model row (probe built into the engine image)

For engine images that already contain the probe (e.g. the Pure-RT probe thin-layer image `vllm-sm75-rt:v0.2.1-clean-probe-r6c`, or the SM75 mainline images — optional; see the README under sm75/ in a full clone). Just add these to the GPUStack model row's env:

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
- Full parameters: engine-line docs (optional; READMEs under sm75/ and rt/ in a full clone); backend registration fields: sm75/gpustack/backend-version-card-v1.md in a full clone (optional).
- Other probe env: `SM75_PROBE_DISABLE=1` (do not start the probe in the wrapper), `SM75_PROBE_P8_STUB=1` (legacy stub), `SM75_PROBE_MODEL_ACCESS=0` (frame `model_access` becomes `null`), `SM75_PROBE_P2P=0` (disable P2P capability matrix).

### Path B · Generic vLLM / OpenAI-compatible engines (`deploy-probe.sh`)

The probe bundle lives under `panel/probe/` (does not modify engine logic). First prepare a token file (mode 600, content = same value as the panel `SM75_PROBE_TOKEN`; the script only prints `token=set(len=N)`):

```bash
cd panel/probe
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
- Cross-host probe env as in Path A (`SM75_PANEL_URL`/`SM75_PANEL_TOKEN`/`SM75_ENGINE_ID`/`SM75_ENGINE_URL`/`SM75_ENGINE_ADVERTISE_URL`/`SM75_ENGINE_MODEL`); details and the full env table: [panel/probe/deploy/README.md](../probe/deploy/README.md) and [panel/probe/README.md](../probe/README.md).

## 9. Optional extras

- **Search stack** (Firecrawl + SearXNG): this release ships the search-stack 6-image bundle; load it with `bash panel/scripts/load-search-stack-v1.sh` and deploy with the `search` component (the default `panel+search` includes it). You can also point `FIRECRAWL_URL`/`SEARXNG_ENDPOINT` at external instances. Firecrawl API publishes only on `127.0.0.1:3002` by default (`FIRECRAWL_HOSTIP`/`FIRECRAWL_HOSTPORT` to change).
- **DSH plugins / workbench**: the panel image bundles the DSH runtime and preset plugins (`dsh-seed` and `vendor/{python,pnpm,node}` are in the repo/image); the "Plugins" page lists and toggles local plugins. Optional `SM75_DISABLE_BROWSER=1` skips installing ipsenav-browser (the other 7 plugins are unaffected).
- **MinerU document parsing**: set `MINERU_URL` / `MINERU_API_KEY` in `.env`.
- **BenchLocal 3 verifiers** (image `sm75-bench:20261228-v1`, ~4.1 GB, overridable via `SM75_BENCH_IMAGE`): **not on a public registry** — obtain the offline tar from the provider and `docker load` it (or point `SM75_BENCH_IMAGE` to an equivalent local image). Once ready, start with the `bench` component (`--with-bench` or `--components panel,search,bench`) and set `SM75_EXTENSIONS=sql,speedtest,benchlocal` in `.env`; `/console-api/benchlocal` reports `ready:true` for `bugfind-15`/`cli-40`/`hermesagent-20`.
- **Self-build the panel image (Route B2)**: prefetch the build assetss from this Release (`vendor-lo26-v58.tar.zst`, `vendor-ipsenav-v58.tar.zst`, `vendor-harness-0.3.0-rc.4.tar.gz`) and build (needs `zstd`; the build still needs network for the base image/apt/pip/npm):

```bash
bash panel/scripts/prefetch-panel-assets-v1.sh     # download+verify lo26/ipsenav/harness, unpack into panel/vendor/, assemble panel/.panel-build-ctx/; --dry-run previews
cd panel/vendor && sha256sum -c --ignore-missing SHA256SUMS && cd ../..
# tag locally as sm75-panel:v54-src (public source-baseline image; do NOT occupy sm75-panel:v58 — that tag belongs to the prebuilt Release image)
docker build -f panel/.panel-build-ctx/panel/Dockerfile.sm75-panel -t sm75-panel:v54-src panel/.panel-build-ctx
```

  Success markers (log tail): `PANEL_VERSION_OK`, `SHAS_OK`, `NODE_CHECK_OK`, `PLUGIN_VERSION_OK`, `THREE_PLUGIN_SEED_OK`, `PRESET_DRIFT_CHECK_OK`, `VENV_IMPORTS_OK`. The harness comes from Release `panel-v58`'s `vendor-harness-0.3.0-rc.4.tar.gz` (pinned sha256 `0cd7fb6d…` in the script), renamed to `panel/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` and unpacked into `panel/.panel-build-ctx/harness/`.
  > Tip: `prefetch` keeps downloaded archives in `panel/.panel-assets/` by default (reruns on weak networks do not re-download); pass `--prune-cache` to delete them after a successful run. The build-context copy excludes `.panel-build-ctx` and `.panel-assets` (the default in-panel ctx no longer nests itself).
  > Note: Route B2 builds from this repo's `panel/` source tree (public baseline; the `Dockerfile.sm75-panel` header is `sm75-panel:v54`) plus the vendor/harness assets above; tag the result locally as **`sm75-panel:v54-src`** (**do NOT tag it `sm75-panel:v58`** — that tag belongs to the prebuilt Release image). The resulting image is not the same image as the prebuilt `sm75-panel:v58` (different Image Id). To deploy the self-built image, set `SM75_PANEL_IMAGE=sm75-panel:v54-src` in `.env`; use Route B1 (load the image part from this Release) to run `sm75-panel:v58`.

## 10. Upgrade, rollback and backup

```bash
cd panel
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
| Panel container exits immediately / browser plugin misbehaves | compose sets `security_opt: seccomp=unconfined` (bundled Chromium needs it); make sure it is not overridden |
| Deploy script reports missing search images | Run `bash panel/scripts/load-search-stack-v1.sh` first, or use `--panel-only` (no-deps, no search stack) |
| Host port 3002 is already in use (e.g. an existing ai-search/firecrawl) | The deploy script runs a port pre-check before starting and prints `WARN_PORT_BUSY port=3002 key=FIRECRAWL_HOSTPORT`; set `FIRECRAWL_HOSTPORT=23002` (or any free port) in `.env` and rerun; for the panel port set `SM75_PANEL_PORT`; an invalid port value (not 1–65535) prints `WARN_PORT_INVALID key=…` and skips that pre-check. Firecrawl publishes only on loopback `127.0.0.1:3002` by default |
| `load-search-stack-v1.sh` prints `WARN_SEARCH_TAG_CONFLICT tag=redis:alpine …` | The search bundle ships the generic tags `redis:alpine`/`rabbitmq:3-management`; when an existing tag gets re-pointed, a restore command `docker tag <old-id> redis:alpine` is printed (running containers are bound by Image Id and unaffected; old images stay on disk) — see §4 |
| Non-interactive deploy fails with empty `SEARXNG_CONTACT_URL` | Set `SEARXNG_CONTACT_URL=mailto:you@example.com` in `.env` or pass `--skip-contact-url` (wikipedia/wikidata/openstreetmap engines will not register); not required for panel-only |
| `sm75-bench-*` not ready | The BenchLocal verifier image `sm75-bench:20261228-v1` (~4.1 GB, not on a public registry) is not loaded: obtain the offline tar and `docker load` it, or point `SM75_BENCH_IMAGE` to a local equivalent; skip the `bench` component if not needed |
| BenchLocal page missing | Default `SM75_EXTENSIONS=sql,speedtest`; set `sql,speedtest,benchlocal` in `.env` and recreate the panel; ensure the 3 bench containers are running |
| Container names / getting a container id | Compose project `sm75-stack` → containers `sm75-stack-<service>-1` (e.g. `sm75-stack-sm75-panel-1`); always use `docker compose -f panel/docker-compose.stack.yml ps -q <service>` |
| What does the top-bar version show | `SM75_PANEL_VERSION` (default `v58`); independent from the image tag and the engine version (see §6 "Three version numbers") |
| Panel says "no engine reported" without an engine | Expected: an independent panel has no engine by default; workbench/settings/monitoring work. Connecting an engine is §8 (the independent panel never fabricates a `gpustack-external` fake engine) |
| Probe reports 401 / rejected | Row/probe env `SM75_PANEL_TOKEN` differs from the panel `.env` `SM75_PROBE_TOKEN`; restart the corresponding container after fixing |
| `model_access` is `null` | `SM75_ENGINE_URL` and `SM75_ENGINE_ADVERTISE_URL/HOST` are both unset, or the explicit advertise is invalid (not http/https, missing host, bad port); an invalid explicit value does not fall back to 127 |
| Interval 0.5 s does not take effect | `SM75_PROBE_INTERVAL_S` is clamped to **[0.5, 4] s** (default 2); out-of-range values are clamped and logged |
| P8 not working / conflicts with host / sidecar has no P8 | `sidecar` defaults to `--with-p8 off` (use overlay for P8); inside the container the supervisor and the host `pstate-host` are mutually exclusive (stop the host unit or `SM75_PSTATE_DISABLE=1`); `libnvidia-api.so.1` must match the host driver |
| Engine container has no `curl`, P8 not ready | Since probe `v1.1.0-r6c` the supervisor prefers `python3 urllib` and only falls back to curl without python3; check the probe version |
| Panel/engine port confusion (e.g. 40000 ↔ 40001) | `SM75_ENGINE_URL` is the probe's internal scrape address (engine port on 127.0.0.1 inside the container); the external address is `SM75_ENGINE_ADVERTISE_URL/HOST`; panel port is `SM75_PANEL_PORT` (default 1615) |
| Panel image build fails (Route B2) | Missing `vendor/{lo26,ipsenav}` or `harness`: run `panel/scripts/prefetch-panel-assets-v1.sh` first (`dsh-seed` and `vendor/{python,pnpm,node}` are bundled); or use Route B1 `load-panel-image-v1.sh` (zero build) |
| `sha256sum -c` fails | Re-download that asset (compare bytes/sha256 in §12); add `--ignore-missing` when you downloaded only some assets; check for interrupted downloads |
| SearXNG mount dir `Permission denied` | The SearXNG entrypoint chowns `./searxng` to `977:977`; use `sudo chown`/`sudo rm` or a named volume |
| Only one part `part-aa` | The panel image gz is 1,462,373,920 B and the search-stack bundle 1,250,177,809 B here, both < 1900M, so `split` produces a single `part-aa`; scripts match `part-*` from the manifest |
| `docker compose up` complains about project name/network/port (an existing `sm75-stack` project or 1615 taken) | Use `-p <name>` for a separate project, or a dedicated host; change `SM75_PANEL_PORT` in `.env` on port conflicts; the `sm75-bench-verifiers` network must be `172.30.4.0/24` (recreate it on that subnet if needed) |

## 12. Asset manifest / verification table / version & boundaries

**Release `panel-v58` assets** (download URL prefix `https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58/`):

| Asset | Bytes | sha256 | Purpose |
|---|---:|---|---|
| `sm75-panel-v58.tar.gz.part-aa` | 1,462,373,920 | `70870c83f20ced3f79b22c018f11457c308cc7c0695092abc45857b1e959592f` | `sm75-panel:v58` image part (`docker save \| gzip -1`, `split -b 1900M`, 1 part) |
| `sm75-search-stack-v58.tar.gz.part-aa` | 1,250,177,809 | `337cdee8369f83bb3a0e40522442c8ecd1e7b1ad28a81cfae5442c2a23d1e165` | search-stack 6-image bundle (firecrawl-api / playwright / nuq-postgres / searxng / redis:alpine / rabbitmq:3-management; 1 part) |
| `vendor-lo26-v58.tar.zst` | 284,553,686 | `7e1af34b86b98c47ff1e7a971e564f647bc219153e0cb4579d1814b58fee2314` | route B2 build asset: `vendor/lo26/` (inner `SHA256SUMS` self-check after unpack) |
| `vendor-ipsenav-v58.tar.zst` | 252,253,887 | `5ef3314fcddce899e62300e9b6eef1bba949c86054f329c90fc98eec914ae5ba` | route B2 build asset: `vendor/ipsenav/` |
| `vendor-harness-0.3.0-rc.4.tar.gz` | 234,022,569 | `0cd7fb6dfb4bd822220b4bfba54234991dab2c08a8fda1b53a8d6583cfb552ce` | route B2 build asset: harness (placed as `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz`, identical bytes) |
| `panel-v58-deploy-bundle.tar.gz` | — | — | deploy essentials bundle (compose/.env template/scripts/searxng config/docs/probe/README, `vendor/README.md`, `offline/README.md`; no source or dsh-seed). This guide is inside the bundle, so to avoid a self-reference the bundle's own bytes/sha are in `ASSETS-SHA256SUMS-v1.txt` and the Release notes |
| `panel-deploy-from-zero-v58.md` | — | — | standalone MD copy of this guide (generated mechanically from `panel/docs/panel-deploy-from-zero.md` in the repo: only relative links are rewritten to absolute GitHub links, hence the byte/hash difference) |
| `agent-deploy-prompt-v58.md` | 7,410 | `621887d27074c9946a6be71bce04f77e185ed2ea11bc42b9ac4353c3b6ba5c46` | AI-agent deployment prompt (single copyable file; generated mechanically from `panel/docs/agent-deploy-prompt.md`, only relative links rewritten to absolute GitHub links) |
| `ASSETS-SHA256SUMS-v1.txt` | — | (the manifest itself) | sha256 manifest of the assets above (`sha256sum -c --ignore-missing`) |

- Image fingerprint: `sm75-panel:v58` Id `sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b`, reference Size `4,992,705,471` B (14 layers; Docker 29's containerd store may report a compressed Size — informational, Image Id is authoritative); scripts assert the Id only.
- Verification: `sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing` (sha256sum format, comment lines allowed); `load-panel-image-v1.sh` / `load-search-stack-v1.sh` / `prefetch-panel-assets-v1.sh` verify per file and fail closed on mismatch (exit 3).
- **Public pull list** (optional; the default deployment needs zero public pulls):
  - **panel default deploy (panel+search, shipped in this Release) → 0 public pulls**: panel image part + search-stack 6-image bundle.
  - panel self-build (Route B2): base image `docker.m.daocloud.io/library/node:24-bookworm-slim` (or `node:24-bookworm-slim`) + apt/pip/npm network; lo26/ipsenav/harness come from this Release's vendor assets (no public pull).
  - panel probe overlay: target engine base image (e.g. `vllm/vllm-openai:v0.35.0`, ~36.4 GB, public Docker Hub); sidecar / existing engine needs nothing.
  - panel BenchLocal (optional): `sm75-bench:20261228-v1` (~4.1 GB, **not on a public registry**; obtain the offline tar and `docker load`, or point `SM75_BENCH_IMAGE` to a local equivalent).
  - The sm75 / rt folders list their own public pull requirements in their READMEs.
- **Version & boundaries (stated plainly)**:
  - Source baseline vs image: the prebuilt `sm75-panel:v58` in this Release is built by the maintainers with the pinned Image Id above; this repo's `panel/` source tree is the public baseline (`Dockerfile.sm75-panel` header `sm75-panel:v54`), so an image built from it via Route B2 (tag it `sm75-panel:v54-src`; do NOT occupy `sm75-panel:v58`) is not equivalent to `sm75-panel:v58` — use Route B1 (the Release image part) to deploy `sm75-panel:v58`.
  - This release contains: the `sm75-panel:v58` image part, the search-stack 6-image bundle, route B2 build assets (lo26/ipsenav/harness), the deploy bundle, the MD copy of this guide, the AI-agent prompt MD, and the sha256 manifest.
  - It does NOT contain: the BenchLocal verifier image (~4.1 GB, not on a public registry) or engine images (`vllm-sm75-gpustack:*`, `vllm-sm75-rt:*`) — obtain those per §9/§8 and the engine docs.
  - The commands in this guide match the in-repo files (`panel/docker-compose.stack.yml`, `panel/.env.stack.example`, `panel/scripts/*`, `panel/probe/`); the image Id and asset sha256 values are pinned from actual measurements.
  - Version binding: the `panel-v58` release assets and docs are pinned to this version; do not mix `sm75-panel:v58` with assets from other versions.

## Appendix: AI-agent deployment prompt (copy-paste)

See [agent-deploy-prompt.en.md](agent-deploy-prompt.en.md) (Chinese: [agent-deploy-prompt.md](agent-deploy-prompt.md)). Copy the whole prompt into your agent: it checks the environment and existing projects first, confirms the target directory/contact URL/components/port with you, then downloads and verifies Release assets, loads images, runs `panel/scripts/deploy-panel-stack-v1.sh`, verifies health and reports back (never printing secret values). A single-file copy is also attached to the Release as `agent-deploy-prompt-v58.md`.
