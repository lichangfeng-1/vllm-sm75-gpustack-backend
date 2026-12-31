# 搜索栈离线构建件

本目录（`panel/offline/README.md`）说明面板栈离线构建件的布局、用法与「大件不入库」约定。
离线构建的目标：**联网预取一次 → `docker build --network=none` 构建全部 5 个镜像**（4 个自建搜索栈镜像＋面板 v20 离线镜像 `sm75-panel:v20-offline`；搜索栈另含基础镜像 `redis:alpine`、`rabbitmq:3-management`，合称搜索栈 6 镜像）。
默认面板镜像口径：`docker-compose.stack.yml`/`.env.stack.example` 默认值已对齐生产 `sm75-panel:v58`；离线等价 `sm75-panel:v58-offline` **尚未构建**，现有离线等价为历史 `sm75-panel:v20-offline`（下文 v20-offline 的构建步骤与断言保持现状）。
`docker-compose.stack.yml` 中 3 个 BenchLocal 验证器服务（`sm75-bench-bugfind`/`sm75-bench-cli`/`sm75-bench-hermes`）引用的 4.1GB 镜像 `sm75-bench:20261228-v1` **不在**默认 3.5GB 离线包内（见下文第四节末）。

## 一、文件清单（源码树内，均 UTF-8/LF）

| 文件 | 用途 |
|---|---|
| `panel/firecrawl/Dockerfile.api.offline` | Firecrawl API 离线构建（上游 `apps/api/Dockerfile` HEAD `f9f78be` 派生） |
| `panel/firecrawl/Dockerfile.playwright.offline` | Firecrawl Playwright 服务离线构建（上游 `apps/playwright-service-ts/Dockerfile` 派生） |
| `panel/firecrawl/Dockerfile.nuq-postgres.offline` | Firecrawl nuq-postgres 离线构建（上游 `apps/nuq-postgres/Dockerfile` 派生） |
| `panel/searxng/Dockerfile.offline` | SearXNG 离线构建（上游 `container/Dockerfile` HEAD `34c1913` 派生，注入 `version_frozen.py`；构建源＝打补丁后的副本） |
| `panel/searxng/patches/` | SearXNG 三引擎补丁（`0001-baidu-general-cookies-html.patch`、`0002-sogou-location-header.patch`、`0003-quark-html-text-url-filter.patch`，本地移植补丁 deploy-v4）＋`README.md`＋`SHA256SUMS` |
| `panel/Dockerfile.sm75-panel.offline` | 面板 v20 离线镜像（对应早先 v20 配方：离线 apt/pip（wheelhouse 含 `websockets==15.0.1`）＋`COPY harness /opt/harness`＋`vendor/lo26` 离线安装块＋`COPY panel/`＋`PANEL_VERSION=panel-20261227-v3`＋`@local/dsh-lo26 1.0.1`＋插件市场 seed＋DSH 默认设置 seed＋构建期 `repairOpenInAppRoutes` 幂等补丁/PI_AI 断言＋v20 同组基线 sha/插件/单测门 ≥193） |
| `panel/scripts/prefetch-offline-v1.sh` | 联网一次性预取（拉基础镜像/预烘焙基镜像/pnpm store/go mod cache/uv cache/Playwright chromium/debs/wheels）→ 落 `offline/SHA256SUMS.txt` |
| `panel/scripts/build-offline-v1.sh` | `docker load` → `docker build --network=none` 逐镜像构建 → 只读版本断言 → 落 log/sha；参数 `all`（默认，5 镜像；searxng 自动复制 `searxng-patched/` 并应用三补丁、断言三引擎 sha）或 `panel`（仅面板 `sm75-panel:v20-offline`；旧 `sm75-panel:v18-offline` 保留） |
| `panel/offline/README.md` | 本文件 |

**大件不入库**：基础镜像 tar、离线包（caches/debs/wheels/源码 tar）、`vendor/lo26`、暂存 `harness/` 体积约 7–10 GB，只落构建机目录（默认 `/opt/sm75/offline-20261227/` 等），不进 git 仓；源码树只保留上表文本件（`vendor/lo26/` 随面板构建上下文单独提供；`panel/searxng/patches/` 补丁共 5 个文本文件随 `panel/` 入库）。

## 二、离线包布局（构建机 `$OFFLINE_WORK`，默认 `/opt/sm75/offline-20261227/`）

```
$OFFLINE_WORK/
├── src/                        # 面板构建上下文 = 旧版（v53 前）构建上下文布局（S5 起）
│   ├── panel/                  # 当前 v20 源码树（含 5 个 offline Dockerfile、searxng/patches/ + 本离线件）
│   ├── vendor/lo26/            # LO26 26.8.4.1 离线物料（64 文件；sha256sum -c SHA256SUMS）
│   ├── harness/                # 从 sm75-panel:v16 镜像暂存的 /opt/harness（~861MB；DSH 0.3.0-rc.4 + kit 0.2.5/0.2.4）
│   ├── firecrawl/              # firecrawl-latest 全树（HEAD f9f78beab42ab2d645514b072b978137822a5146，tag v2.11.987；仅 all 模式用）
│   ├── searxng/                # searxng-latest 全树（HEAD 34c191342322802232b0769e07c3bf5c48e22a93，未打补丁；仅 all 模式用）
│   └── searxng-patched/        # 由 build-offline-v1.sh all 模式创建：searxng 副本＋三引擎补丁（勿手工改）
├── offline/
│   ├── images/        # docker save 产物（每镜像一个 tar）+ IMAGE-DIGESTS.txt
│   │   ├── node-22.23.5-slim.tar            golang-1.27.tar             postgres-17.tar
│   │   ├── searxng-base-builder.tar         searxng-base.tar            node-24-bookworm-slim.tar
│   │   ├── redis-alpine.tar                 rabbitmq-3-management.tar
│   │   ├── sm75-firecrawl-build-base.tar    sm75-firecrawl-runtime-base.tar   sm75-playwright-base.tar
│   ├── firecrawl/
│   │   ├── pnpm-store-api/            # apps/api `pnpm fetch --frozen-lockfile`
│   │   ├── pnpm-store-playwright/     # apps/playwright-service-ts `pnpm fetch --frozen-lockfile`
│   │   ├── go-mod-cache/              # sharedLibs/go-html-to-md `go mod download`
│   │   └── debs-nuq-postgres/         # postgres:17 + `apt-get --download-only postgresql-17-cron`
│   ├── searxng/
│   │   ├── uv-cache/                  # searxng-builder 内 `uv pip install` 预热 cache
│   │   └── version_frozen.py          # 按 commit 生成（VERSION_STRING=2026.12.26+34c1913）
│   ├── panel/
│   │   ├── debs/                      # node:24-bookworm-slim 上 python3/python3-pip/ca-certificates/curl 闭包（42 包）
│   │   └── wheels/                    # pip download --only-binary=:all:（fastapi/uvicorn/httpx/pydantic/slowapi/limits/deprecated/websockets==15.0.1；23 件）
│   ├── licenses/                      # LICENSE-firecrawl、LICENSE-searxng（AGPL-3.0）
│   ├── base-dockerfiles/              # prefetch 生成的预烘焙基镜像 Dockerfile（审计用）
│   ├── src-tars/                      # 三棵源码 tar.gz（进 SHA256SUMS）
│   ├── BUILDINFO.json                 # commit/tag/构建机/Docker 版本/镜像 tag 映射
│   └── SHA256SUMS.txt                 # 离线包全量 sha256（含源码 tar 与 images tar；旧清单备份为 SHA256SUMS.txt.pre-q97-20261227）
├── prefetch/                          # 预取临时目录（基镜像构建上下文）
├── logs/                              # 预取/构建日志（prefetch-*.log、build-offline-*.log、assert-*.txt、*-results.txt）
└── raw/                               # 可选：构建取证
```

v20 离线面板构建所需的 `src/` 准备（构建机，0 卡；不改 `sm75-panel:v16` 镜像）：

```bash
mkdir -p $OFFLINE_WORK/src/vendor
# 上传当前 panel/ 与 vendor/lo26/ 到 $OFFLINE_WORK/src/（保持相对布局：src/panel/、src/vendor/lo26/）
docker create --name q90s5b-stage-v16 sm75-panel:v16
docker cp q90s5b-stage-v16:/opt/harness $OFFLINE_WORK/src/harness
docker rm -f q90s5b-stage-v16
test -f $OFFLINE_WORK/src/harness/node_modules/@deepseek-ai/dsh/lib/bin.js && echo HARNESS_OK
test -f $OFFLINE_WORK/src/vendor/lo26/SHA256SUMS && echo VENDOR_LO26_OK
test -f $OFFLINE_WORK/src/panel/Dockerfile.sm75-panel.offline && echo PANEL_OFFLINE_DOCKERFILE_OK
```

## 三、使用步骤（构建主机，0 卡；不部署）

前置：把面板源码树放到 `$OFFLINE_WORK/src/`（`firecrawl`＝上游 Firecrawl 源码树（commit `f9f78be…`）；`searxng`＝上游 SearXNG 源码树（commit `34c1913…`，未打补丁；脚本会复制并应用 `panel/searxng/patches/`）；`panel`＝本目录所在 `panel/`；另加 `vendor/lo26/` 与暂存 `harness/`；`firecrawl`、`searxng` 仅 `all` 模式需要）。`$OFFLINE_WORK/offline` 复用预取离线包（可符号链接到预取目录；`SHA256SUMS.txt` 校验需对 root-only 的 images tar 有读权限，必要时 `sudo -n` 运行）。

```bash
# 1) 联网预取一次（输出 offline/SHA256SUMS.txt 与 BUILDINFO.json；复用 S2 预取结果时无需重跑）
OFFLINE_WORK=/opt/sm75/offline-20261227 bash $OFFLINE_WORK/src/panel/scripts/prefetch-offline-v1.sh

# 2a) 仅构建面板 v20 离线镜像 sm75-panel:v20-offline（其余 4 镜像已在盘时；--network=none）
OFFLINE_WORK=/opt/sm75/offline-20261227 bash $OFFLINE_WORK/src/panel/scripts/build-offline-v1.sh panel

# 2b) 全量离线构建 5 镜像 + 版本断言（每镜像 --network=none；searxng 自动应用三补丁；任一步失败退出码 1）
OFFLINE_WORK=/opt/sm75/offline-20261227 bash $OFFLINE_WORK/src/panel/scripts/build-offline-v1.sh all
```

产物镜像 tag：

| 镜像 | tag | 版本断言 |
|---|---|---|
| Firecrawl API | `sm75-firecrawl:v2.11.987-f9f78be` | `/app/BUILD_SHA` = `f9f78beab42ab2d645514b072b978137822a5146`；env `FIRECRAWL_BUILD_SHA` 同值；`require("@mendable/firecrawl-rs").transformHtml` 为函数；Go `.so` 存在 |
| Playwright 服务 | `sm75-firecrawl-playwright:2.0-20261225` | `/usr/src/app/dist/api.js` 存在；`/usr/local/share/playwright/chromium*` 存在；`playwright` 1.66.x；`USER node` |
| nuq-postgres | `sm75-firecrawl-nuq-postgres:17` | `postgresql-17-cron` installed；`shared_preload_libraries='pg_cron'`、`cron.database_name='postgres'`；`/docker-entrypoint-initdb.d/010-nuq.sql` 非空；PostgreSQL 17 |
| SearXNG | `sm75-searxng:2026.12.26-34c1913-cnfix1` | `searx/version_frozen.py`：`VERSION_STRING/VERSION_TAG=2026.12.26+34c1913`、`DOCKER_TAG=2026.12.26-34c1913`、`GIT_BRANCH=master`；OCI labels `version=2026.12.26-34c1913` / `revision=34c191342322802232b0769e07c3bf5c48e22a93`；镜像内三引擎 sha＝deploy-v4：baidu `eef98d56…7b7`、sogou `9ba6918a…3ac`、quark `cbb7ab56…2e8`（构建源副本应用三补丁后 sha 亦逐项断言；旧 tag `sm75-searxng:2026.12.26-34c1913` 保留） |
| 面板 v20 离线 | `sm75-panel:v20-offline` | `PANEL_VERSION=panel-20261227-v3`；`soffice --version`=`LibreOffice 26.8.4.1 5c56e20b…`；`which soffice` 空、`/usr/bin/soffice` 不存在；ldd not found=0；kit dsoffice sha `9b4fcfbb…2859`；`/opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js` 在；`/opt/sm75-workbench/dsh-seed/plugins-pkg/dsh-lo26-1.0.1.tgz` 在（sha `1829e3a1…8176`）；`dsh-lo26/package.json` `version=1.0.1` 且 exports 含 `./locale/*.json`＋`./icon`；`locale/zh.json` 与 `icon.svg` 在；`console/dsh-seed.mjs` sha `63d266a8…7003`；`/etc/fonts/local.conf` 含 `<dir>/dsh/workspace/.local/share/fonts</dir>`；`python3` 可 `import websockets`＝`15.0.1` 且 `AutoWebSocketsProtocol` 非空；harness `client.js` 无 `/harness-ui/open-in-app/` 且含 `/open-in-app/`；`pi-ai` anthropic-messages `stream` 为函数；镜像内 `node --test console/test/*.test.mjs` 193/193/0/0（旧 `sm75-panel:v18-offline` 保留） |

## 四、离线策略说明

- 基础镜像：`node:22.23.5-slim`（上游 digest 固定 `sha256:e9f565d3…`）与 `golang:1.27`（`sha256:6c84d962…`）在预取时按上游 pin 的 digest 拉取并 `docker tag` 成离线 tag；`postgres:17`、`searxng/base:searxng-builder`、`searxng/base:searxng`、`node:24-bookworm-slim` 按 tag 拉取并记录 RepoDigests。离线 Dockerfile 只 `FROM` 本地 `docker load` 出的镜像，不再出现 registry digest 引用（`docker save/load` 不保留 RepoDigests）。
- **预烘焙基镜像**（联网一次在 prefetch 内构建，源码见 `offline/base-dockerfiles/`）：
  - `sm75-firecrawl-build-base:q90`：`node:22.23.5-slim` + corepack pnpm@11.4.0 + apt(curl build-essential pkg-config python3 ca-certificates) + FDB clients 7.3.63 deb（上游 sha256 校验）+ rustup 1.29.3 + toolchain 1.99.0（minimal/clippy/rustfmt，对应 `apps/api/native/rust-toolchain.toml`）+ `cargo fetch --locked` 预热 registry。
  - `sm75-firecrawl-runtime-base:q90`：`node:22.23.5-slim` + corepack pnpm@11.4.0 + apt(git procps curl ca-certificates) + FDB clients 7.3.63 deb。
  - `sm75-playwright-base:q90`：`node:22.23.5-slim` + corepack pnpm@11.4.0 + `playwright install chromium --with-deps` 的 apt 系统库与 chromium 浏览器（`/usr/local/share/playwright`）。
- 离线 Dockerfile 里保留上游的真实构建/编译步骤（`go build`、`pnpm install --frozen-lockfile --offline`、Rust native 编译、`pnpm run build`、`pnpm prune --prod`、SearXNG `uv venv`/`uv pip install --offline`/compileall/gzip/brotli、面板 `node --check` 断言），只把联网行替换为本地件/预烘焙基镜像。
- `--network=none` 下任何仍想联网的 RUN 会直接失败，构建成功即为「离线构建」的直接证据；`build-offline-v1.sh` 另行 grep 离线 Dockerfile 有效联网行（期望 0）。
- 面板离线镜像对齐 v20 配方：`Dockerfile.sm75-panel.offline` 在离线 apt/pip 基础上加入 `COPY harness /opt/harness`、`COPY vendor/lo26 /tmp/lo26` 离线安装块（`RUN --network=none`）、`COPY panel/` 整树（含 `searxng/patches/`）、`PANEL_VERSION=panel-20261227-v3`、DSH 默认设置 seed 与 v20 同一组基线 sha/插件（`@local/dsh-lo26 1.0.1`）/harness yaml/`node --test`（≥193）/`websockets==15.0.1`＋`repairOpenInAppRoutes` 幂等补丁＋`PI_AI_ANTHROPIC_STREAM_OK` 断言块（与 `Dockerfile.sm75-panel` 逐行一致）。wheelhouse 增 `websockets-15.0.1-py3-none-any.whl`（22→23 件），`offline/SHA256SUMS.txt` 同步更新且旧清单备份为 `SHA256SUMS.txt.pre-q97-20261227`；其余预取件不变（apt debs / 其余 pip wheels 集合同前；LO26 物料与 harness 随构建上下文提供）；console-only 测试镜像 `sm75-panel:v16-q90-offline` 保留在盘但不再由脚本产出。
- SearXNG 三引擎补丁（收口）：`all` 模式在构建前校验 `panel/searxng/patches/SHA256SUMS`（4/4），清空并复制 `$SRC/searxng` → `$SRC/searxng-patched/`；若源三引擎 sha 已是 deploy-v4 则跳过补丁；若为上游 `34c1913` 基线（`0c4ed693…`/`480bfe2e…`/`7bd99924…`）则按 `0001→0002→0003` 逐条 `patch -p1 --batch --forward` 应用；其它基线直接 FAIL。补丁后断言三引擎 sha＝deploy-v4，构建后再次断言镜像内三引擎 sha 与 `version_frozen`。旧 tag `sm75-searxng:2026.12.26-34c1913` 不覆盖、保留作回退面。
- `build-offline-v1.sh` 默认 `all` 与原 5 镜像流程一致（`firecrawl`/`searxng` 源码目录仅 `all` 模式要求）；`panel` 模式校验 `$OFF/SHA256SUMS.txt` → 确保 `node:24-bookworm-slim` 在盘（缺失才 load `offline/images/node-24-bookworm-slim.tar`）→ 构建 `sm75-panel:v20-offline` 并断言（websockets 15.0.1/`AutoWebSocketsProtocol` 非空/`OPEN_IN_APP` 补丁/`PI_AI`/193 测试），其他 4 镜像构建路径保持可用；旧 `sm75-panel:v18-offline` 不覆盖。

### BenchLocal 验证器镜像（4.1GB，不入默认离线包）

- `docker-compose.stack.yml` 的 `sm75-bench-bugfind`/`sm75-bench-cli`/`sm75-bench-hermes` 默认引用 `sm75-bench:20261228-v1`（约 4.1GB），与搜索栈包不是一套：`prefetch-offline-v1.sh` 不预取、`build-offline-v1.sh all` 不构建、`offline/images/` 不打包该镜像（`all` 仍为 5 镜像）。
- 离线目标机需另行准备该镜像：从已有镜像的机器导出再载入（预留 ≥4.1GB 磁盘及 tar/gz 体积空间），或用 `SM75_BENCH_IMAGE` 覆盖 `sm75-bench:20261228-v1` 指向本地已有等效 tag：
  ```bash
  docker save sm75-bench:20261228-v1 | gzip > sm75-bench-20261228-v1.tar.gz
  docker load -i sm75-bench-20261228-v1.tar.gz
  ```
- 未载入该镜像时含 bench 的全量 `docker compose up -d` 会在 3 个 bench 服务处失败；可先起默认 `panel+search` 7 个服务（`--components panel,search` 或手工 `docker compose up -d sm75-panel firecrawl-api firecrawl-playwright firecrawl-redis firecrawl-rabbitmq firecrawl-postgres searxng`），待镜像就绪后再 `docker compose up -d sm75-bench-bugfind sm75-bench-cli sm75-bench-hermes`。面板与 3 容器共享的 `SM75_BENCH_VERIFIER_KEY` 仍在 `.env` 必填（`openssl rand -hex 24`）。

## 五、面板 v20-offline 验证（只读，`--network none`）

```bash
docker run --rm --network none --entrypoint sh sm75-panel:v20-offline -c '
  cat /opt/sm75-workbench/PANEL_VERSION
  python3 -c "import websockets; print(websockets.__version__)"
  python3 -c "import uvicorn.protocols.websockets.auto as a; print(a.AutoWebSocketsProtocol)"
  grep -c "/harness-ui/open-in-app/" /opt/harness/node_modules/@deepseek-ai/dsh-client-ui-open-in-app/lib/client.js
  grep -c "/open-in-app/" /opt/harness/node_modules/@deepseek-ai/dsh-client-ui-open-in-app/lib/client.js
  node -e "import(\"/opt/harness/node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js\").then(m=>console.log(typeof m.stream))"
  /opt/libreoffice26.8/program/soffice -env:UserInstallation=file:///tmp/v --headless --version 2>/dev/null | head -1
  command -v soffice || true
  sha256sum /opt/harness/node_modules/@deepseek-ai/libreoffice-kit-linux-x64-glibc/bin/dsoffice
  test -f /opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js && echo HARNESS_BIN_OK
  ls -l /opt/sm75-workbench/dsh-seed/plugins-pkg/dsh-lo26-1.0.1.tgz
  sha256sum /opt/sm75-workbench/dsh-seed/plugins-pkg/dsh-lo26-1.0.1.tgz /opt/sm75-workbench/console/dsh-seed.mjs
  node -e "const m=require(\"/opt/sm75-workbench/dsh-seed/plugins/dsh-lo26/package.json\");console.log(m.version, JSON.stringify(m.exports))"
  cat /etc/fonts/local.conf
  cd /opt/sm75-workbench/console && node --test test/*.test.mjs 2>&1 | tail -8
'
```

预期：`panel-20261227-v3`；websockets `15.0.1`；`AutoWebSocketsProtocol` 为非 None 协议类；client.js legacy 计数 `0`、open 计数 `1`；`stream` 为 `function`；`LibreOffice 26.8.4.1 …`；`command -v soffice` 为空；kit sha `9b4fcfbb…2859`；`HARNESS_BIN_OK`；`dsh-lo26-1.0.1.tgz` 在（sha `1829e3a1…8176`）；`dsh-seed.mjs` sha `63d266a8…7003`；`1.0.1 {".":"./index.js","./package.json":"./package.json","./locale/*.json":"./locale/*.json","./icon":"./icon.svg"}`；`local.conf` 含 `<dir>/dsh/workspace/.local/share/fonts</dir>`；`tests 193 / pass 193 / fail 0 / skipped 0`。

新卷 seed 验证（建议；临时容器＋独立空数据目录＋`--network none`；不碰 `/DSH/panel-v2` 与生产）：起容器后 `POST /console-api/harness/start`（Bearer key 从容器内 `/var/lib/gpustack/panel/key` 读取，不落盘不打印），检查日志 `sm75-seed` 安装 `@local/dsh-firecrawl, @local/dsh-mineru, @local/dsh-lo26`、profile `package.json` 含 `@local/dsh-lo26` 与 `file:/opt/sm75-workbench/dsh-seed/plugins-pkg/dsh-lo26-1.0.1.tgz`、`node_modules/@local/dsh-lo26` 为 1.0.1＋exports 可解析、`locale/zh.json` 可解析、`cordis.patch.yml` 含 plugin-market 默认（indexes＋`fetchTimeoutMs: 60000`）；结束后删除临时容器与数据目录。

## 六、禁区与边界

- 不部署、不起长期容器/端口、不挂卷；只做 `docker run --rm --network=none --entrypoint …` 只读断言与一次性临时容器 seed 验证。
- 不动旧 `ai-search-*`/`searxng`/`search-nginx` 容器、旧镜像、数据卷、网络与 `/opt/ai-search`；不动 `sm75-panel-v1` 与 GPUStack 行/路由/实例。
- 脚本不含凭据、不打印凭据；源码下载/镜像拉取走既有直连与既有 registry 配置。
