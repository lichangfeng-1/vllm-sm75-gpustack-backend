# AI Agent Deployment Prompt · Standalone Panel panel-v58

> **How to use**: copy the whole "Copyable prompt" block below into your AI agent (it needs terminal access). The agent checks the environment read-only first, confirms key choices with you, then downloads/verifies assets, loads images, deploys and verifies health — and never prints any secret value.
> A single-file copy is also attached to the Release as `agent-deploy-prompt-v58.md`. Chinese original: [agent-deploy-prompt.md](agent-deploy-prompt.md).

## Copyable prompt

```text
You are a deployment engineer. Deploy the SM75 standalone panel release panel-v58 (image sm75-panel:v58) on this Linux host, using the scripts in this repo's panel/ folder and the GitHub Release "panel-v58" assets. Follow the steps below strictly; stop and report honestly on any failure. Never skip verification and never substitute unapproved images or workarounds.

[Step 0 · Read-only environment check (do this first, change nothing)]
- Confirm architecture/OS: uname -m (must be x86_64), uname -a
- Confirm Docker and Compose: docker version, docker compose version (Docker 29.x + docker compose plugin required)
- Confirm disk space: df -h (recommend >= 9 GB free: parts ~2.7 GB + images ~4.65 GB)
- Confirm port/project conflicts: ss -ltn for port 1615 (or your chosen port); docker compose ls for an existing project named sm75-stack; docker network ls | grep sm75-bench-verifiers for the external network
- Summarize the findings in a few lines; if there are conflicts, do not act yet — confirm with the user in Step 1

[Step 1 · Confirm with the user (one batch of questions)]
- Target directory (default: the repo's panel/ folder, or the directory where the deploy bundle was unpacked)
- Components: panel only / panel+search (recommended default) / panel+search+bench
- SEARXNG_CONTACT_URL: contact email or URL (e.g. mailto:you@example.com or https://example.com/contact; the user may skip, but three search engines will not register)
- Panel port (default 1615)
- On name/port conflicts: whether to use a custom compose project name -p <name> (never overwrite an existing project)

[Step 2 · Get the files]
- If the repo is not cloned yet: git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git && cd vllm-sm75-gpustack-backend && git checkout panel-v58
- Deploy bundle only: download panel-v58-deploy-bundle.tar.gz and ASSETS-SHA256SUMS-v1.txt from Release panel-v58, verify, and unpack into the target directory (it contains panel/)

[Step 3 · Download and verify assets (mandatory, fail closed)]
Into <repo>/panel/.panel-assets/ (URL prefix https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58/):
- ASSETS-SHA256SUMS-v1.txt
- sm75-panel-v58.tar.gz.part-aa (panel image part, 1.46 GB)
- If search is selected: sm75-search-stack-v58.tar.gz.part-aa (search-stack 6-image bundle, 1.25 GB)
Then run: cd panel/.panel-assets && sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing
All entries must be OK; on any FAIL or missing file, stop and report (do not skip, do not switch mirrors silently).

[Step 4 · Load images]
- bash panel/scripts/load-panel-image-v1.sh      -> expect PANEL_VERIFY_OK and PANEL_LOAD_OK id=sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b
- If search selected: bash panel/scripts/load-search-stack-v1.sh -> expect SEARCH_VERIFY_OK and SEARCH_LOAD_OK images=6
- If bench selected: make sure the image sm75-bench:20261228-v1 (~4.1 GB, not on a public registry) exists locally; if not, stop and tell the user to obtain the offline tar and docker load it, or drop bench

[Step 5 · Deploy]
- If the user provided contact_url: write it into panel/.env (if .env is missing, first cp panel/.env.stack.example panel/.env && chmod 600) as SEARXNG_CONTACT_URL=...
- Run: bash panel/scripts/deploy-panel-stack-v1.sh --components <e.g. panel,search> --non-interactive
  (add --skip-contact-url if the user skipped it; if the port changed, write SM75_PANEL_PORT=<port> into panel/.env first)
- Expect exit code 0 and a line DEPLOY_OK components=... url=http://127.0.0.1:<port>/
- On any non-zero exit: stop, record the exit code and key error lines, go to Step 8 and report

[Step 6 · Verify (read-only)]
- docker compose -f panel/docker-compose.stack.yml ps: sm75-panel must be healthy; if search selected, searxng and firecrawl-api must be healthy; if bench selected, all 3 sm75-bench-* must be healthy
- curl -fsS http://127.0.0.1:<port>/ must return page HTML (non-empty)
- Never print values from .env
- Headless verification (HTTP level; works without a desktop; never print/repeat the key value — the key goes to a temp file only and is removed afterwards; replace <port> with the real port, default 1615):
  C=$(docker compose -f panel/docker-compose.stack.yml ps -q sm75-panel)
  umask 077   # temp files are created 0600 (key/cookie)
  docker exec "$C" cat /var/lib/gpustack/panel/key > /tmp/.sm75_key && chmod 600 /tmp/.sm75_key
  python3 -c 'import json,sys; print(json.dumps({"token": open("/tmp/.sm75_key").read().strip()}))' > /tmp/.sm75_login.json && chmod 600 /tmp/.sm75_login.json
  curl -sS -c /tmp/.sm75_cookie -H 'Content-Type: application/json' --data-binary @/tmp/.sm75_login.json -o /dev/null -w 'login_http=%{http_code}\n' http://127.0.0.1:<port>/console-api/login
  curl -sS -b /tmp/.sm75_cookie -o /dev/null -w 'session_http=%{http_code}\n' http://127.0.0.1:<port>/console-api/session
  curl -sS -b /tmp/.sm75_cookie -X POST -H 'Content-Type: application/json' --data '{}' -o /dev/null -w 'harness_start_http=%{http_code}\n' http://127.0.0.1:<port>/console-api/harness/start
  rm -f /tmp/.sm75_key /tmp/.sm75_login.json /tmp/.sm75_cookie
  Expect login_http=200, session_http=200, harness_start_http=200 (anonymous GET /console-api/session also returns 200).

[Step 7 · Report to the user]
- Panel URL: http://<host>:<port>/
- Deployed components and container summary (docker compose ps)
- First login: open the page and follow the prompt to set the access key (never print/repeat any secret value, never write it into chat or logs)
- Whether search is enabled and whether SEARXNG_CONTACT_URL was set (say "set/skipped" only, never the value)

[Step 8 · Failure report (equally important)]
- State which step failed, the exit code, key errors (you may attach summaries of docker compose -f panel/docker-compose.stack.yml ps and ... logs --tail 80)
- Suggest the minimal fix (e.g. missing search images -> run load-search-stack-v1.sh first or use --panel-only; missing bench image -> obtain the offline tar; port conflict -> change SM75_PANEL_PORT or use -p)
- Do not make large unapproved changes, do not delete any data volume (never docker compose down -v), do not touch other containers/projects

[Safety constraints (always)]
- Never print, log or echo any secret/token or sensitive .env value
- Never delete data volumes or existing containers; never touch unrelated containers/networks/images
- Never use unapproved images, never skip sha256 verification, never fabricate a success result
```
