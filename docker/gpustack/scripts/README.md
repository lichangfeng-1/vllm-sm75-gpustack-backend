# docker/gpustack/scripts — 面板构建/加载辅助脚本

两个脚本都只从公开 GitHub Releases 下载（无需凭据），按 `ASSETS-SHA256SUMS-v1.txt` 逐件 sha256 校验（`prefetch` 的 `harness` 件改按脚本内钉定的 sha 校验，见 `prefetch-panel-assets-v1.sh` 的 `HARNESS_SHA`），失败即停（fail-closed）。

## `load-panel-image-v1.sh` — 路线 B1：零构建起面板（推荐）

从 Release `pkg-v1.26-assets` 下载 `sm75-panel:v49` 镜像分卷（`sm75-panel-v49.tar.gz.part-*`），校验后 `docker load` 并断言：

- 镜像 Id = `sha256:56c834d28f21f4269923cec9b0c17a549824f493d3abe784b8489d6decf72f05`
- 镜像 Size = `4925394359`

```bash
bash docker/gpustack/scripts/load-panel-image-v1.sh --dry-run     # 先看 URL/目标/期望
bash docker/gpustack/scripts/load-panel-image-v1.sh               # 下载 → 校验 → docker load → 断言
bash docker/gpustack/scripts/load-panel-image-v1.sh --verify-only # 只下载+校验
bash docker/gpustack/scripts/load-panel-image-v1.sh --clean-parts # 成功后清掉分卷缓存
```

成功指纹：`PANEL_VERIFY_OK`、`PANEL_LOAD_OK id=… size=…`。
可选：`--format raw`（未压缩 `.tar.part-*`）、`--sums-file FILE`、`--assets-dir DIR`、`--part-glob GLOB`；环境变量 `GH_REPO`、`ASSETS_TAG`。

## `prefetch-panel-assets-v1.sh` — 路线 B2：自建前备件

下载并校验 `vendor-lo26-v49.tar[.zst]`、`vendor-ipsenav-v49.tar[.zst]`（解包到 `docker/gpustack/vendor/{lo26,ipsenav}` 并校验内层 `SHA256SUMS`）与 `harness`（Release `pkg-v1.20` 的 `vendor-harness-0.3.0-rc.4.tar.gz`，改名放到 `docker/gpustack/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` 并解包到 `ctx/harness/`），然后组装 `$BUILD_CTX/{panel,vendor,harness}`。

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
docker build -f .panel-build-ctx/panel/Dockerfile.sm75-panel -t sm75-panel:v49 .panel-build-ctx
```

构建仍需外网：基础镜像 `docker.m.daocloud.io/library/node:24-bookworm-slim`、apt `python3`/`pip`、两处 pip 安装与 `npm install`（详见 `docs/panel-deploy.md`）；只起面板可改用路线 B1 `load-panel-image-v1.sh`。

## 校验与退出码

- 退出码：`0` 成功；`2` 缺少依赖/参数/sums 条目或下载失败；`3` sha256 或镜像 Id/Size 断言失配。
- 失败信息前缀：`PANEL_LOAD_FAIL …` / `PREFETCH_FAIL …`。
- 缓存目录默认 `<repo>/.panel-assets` 与 `<repo>/.panel-build-ctx`（均不入库）。
- `ASSETS-SHA256SUMS-v1.txt` 解析：`--sums-file` > `docker/gpustack/scripts/ASSETS-SHA256SUMS-v1.txt`（若存在）> `$ASSETS_DIR/ASSETS-SHA256SUMS-v1.txt` > 从 Release 下载。
