# docker/gpustack/scripts — 面板构建/加载辅助脚本

三个脚本：统一部署（`deploy-panel-stack-v1.sh`）、镜像加载（`load-panel-image-v1.sh`）、备件预取（`prefetch-panel-assets-v1.sh`）。后两个从公开 GitHub Releases 下载（无需凭据），按 `ASSETS-SHA256SUMS-v1.txt` 逐件 sha256 校验（`prefetch` 的 `harness` 件改按脚本内钉定的 sha 校验，见 `prefetch-panel-assets-v1.sh` 的 `HARNESS_SHA`），失败即停（fail-closed）。

## `deploy-panel-stack-v1.sh` — 统一部署（推荐起步）

一键完成：从 `.env.stack.example` 生成 `.env`（600 权限）、自动生成 4 项必填密钥（不回显）、**交互提示填写 `SEARXNG_CONTACT_URL`**（Wikipedia/Wikidata/OSM API 要求；留空三引擎不可用）、创建 bench 网络、`docker compose up -d` 并等面板健康。

```bash
bash docker/gpustack/scripts/deploy-panel-stack-v1.sh                # 完整部署（默认全栈 10 容器；交互提示 contact_url）
bash docker/gpustack/scripts/deploy-panel-stack-v1.sh --panel-only   # 只启动面板（--no-deps；仅需面板镜像）
bash docker/gpustack/scripts/deploy-panel-stack-v1.sh --dry-run      # 只打印计划，不写文件/不建网络/不 up
bash docker/gpustack/scripts/deploy-panel-stack-v1.sh --no-up        # 只准备 .env（不建网络、不启动容器）
bash docker/gpustack/scripts/deploy-panel-stack-v1.sh --non-interactive  # 非交互；缺失 .env 值报错或 --skip-contact-url
bash docker/gpustack/scripts/deploy-panel-stack-v1.sh --skip-contact-url # 显式允许 contact_url 留空并警告（已有非法值则清空）
bash docker/gpustack/scripts/deploy-panel-stack-v1.sh --env-file FILE    # 指定 .env 路径（相对路径按调用 cwd 归一）
bash docker/gpustack/scripts/deploy-panel-stack-v1.sh --help         # 显示帮助
```

退出码：`0` 成功／`2` 参数/依赖错误／`3` 校验或必填失败（含 120s 健康检查超时）。
依赖：`bash`、`openssl`（生成随机密钥）；up 时还需要 `docker`、`docker compose` 插件与 `curl`（`--dry-run`/`--no-up` 不需要）。
前提：默认启动**全栈 10 容器**，需先备好面板镜像（路线 B1/B2）＋搜索栈 4 镜像（firecrawl-api/playwright/nuq-postgres/searxng）＋BenchLocal 40.9GB 镜像（`SM75_BENCH_IMAGE`）；仅起面板请加 `--panel-only`（只需面板镜像；脚本仍会确保 bench external 网络存在）。

## `load-panel-image-v1.sh` — 路线 B1：零构建起面板（推荐）

从 Release `panel-v53` 下载 `sm75-panel:v53` 镜像分卷（`sm75-panel-v53.tar.gz.part-*`），校验后 `docker load` 并断言：

- 镜像 Id = `sha256:187407b889c83d7afa6bb956adde3e098ed04435c4d75d3b117da9761a9cecff`
- 镜像 Size = `4926331761`

```bash
bash docker/gpustack/scripts/load-panel-image-v1.sh --dry-run     # 先看 URL/目标/期望
bash docker/gpustack/scripts/load-panel-image-v1.sh               # 下载 → 校验 → docker load → 断言
bash docker/gpustack/scripts/load-panel-image-v1.sh --verify-only # 只下载+校验
bash docker/gpustack/scripts/load-panel-image-v1.sh --clean-parts # 成功后清掉分卷缓存
```

成功指纹：`PANEL_VERIFY_OK`、`PANEL_LOAD_OK id=… size=…`。
可选：`--format raw`（未压缩 `.tar.part-*`）、`--sums-file FILE`、`--assets-dir DIR`、`--part-glob GLOB`；环境变量 `GH_REPO`、`ASSETS_TAG`。

## `prefetch-panel-assets-v1.sh` — 路线 B2：自建前备件

下载并校验 `vendor-lo26-v53.tar[.zst]`、`vendor-ipsenav-v53.tar[.zst]`（解包到 `docker/gpustack/vendor/{lo26,ipsenav}` 并校验内层 `SHA256SUMS`）与 `harness`（Release `panel-v53` 的 `vendor-harness-0.3.0-rc.4.tar.gz`，改名放到 `docker/gpustack/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` 并解包到 `ctx/harness/`），然后组装 `$BUILD_CTX/{panel,vendor,harness}`。

```bash
bash docker/gpustack/scripts/prefetch-panel-assets-v1.sh --dry-run
bash docker/gpustack/scripts/prefetch-panel-assets-v1.sh                    # all
bash docker/gpustack/scripts/prefetch-panel-assets-v1.sh --only harness     # lo26|ipsenav|harness
bash docker/gpustack/scripts/prefetch-panel-assets-v1.sh --keep-cache
```

成功指纹：`PREFETCH_LO26_OK`、`PREFETCH_IPSENAV_OK`、`PREFETCH_HARNESS_OK`、`PREFETCH_CTX_OK`、`PREFETCH_OK`。
依赖：`curl`、`tar`、`sha256sum`、`docker`；`vendor-*.tar.zst` 资产还需 `zstd`（缺失时以 `missing=zstd` 退出 2）。`--only lo26|ipsenav|harness` 仅处理所选件、不触发构建上下文组装（`assemble_ctx` 只在 `--only all` 时执行）——构建前请以默认 `--only all` 跑一次完成 `.panel-build-ctx/` 组装。
随后：

```bash
docker build -f .panel-build-ctx/panel/Dockerfile.sm75-panel -t sm75-panel:v53 .panel-build-ctx
```

构建仍需外网：基础镜像 `docker.m.daocloud.io/library/node:24-bookworm-slim`、apt `python3`/`pip`、两处 pip 安装与 `npm install`（详见 `docs/panel-deploy.md`）；只起面板可改用路线 B1 `load-panel-image-v1.sh`。

## 校验与退出码

- 退出码：`0` 成功；`2` 缺少依赖/参数/sums 条目或下载失败；`3` sha256 或镜像 Id/Size 断言失配。
- 失败信息前缀：`PANEL_LOAD_FAIL …` / `PREFETCH_FAIL …`。
- 缓存目录默认 `<repo>/.panel-assets` 与 `<repo>/.panel-build-ctx`（均不入库）。
- `ASSETS-SHA256SUMS-v1.txt` 解析：`--sums-file` > `docker/gpustack/scripts/ASSETS-SHA256SUMS-v1.txt`（若存在）> `$ASSETS_DIR/ASSETS-SHA256SUMS-v1.txt` > 从 Release 下载。
