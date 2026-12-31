# panel/scripts — 面板部署/加载/预取辅助脚本

四个脚本（位于 `panel/scripts/`，在仓库根目录用 `bash panel/scripts/<脚本>` 调用）：

| 脚本 | 用途 |
|---|---|
| `deploy-panel-stack-v1.sh` | 组件化一键部署（`panel` / `search` / `bench`；推荐起步） |
| `load-panel-image-v1.sh` | 路线 B1：从 Release `panel-v58` 下载 `sm75-panel:v58` 镜像分卷 → 校验 → `docker load` → 断言 Image Id（零构建） |
| `load-search-stack-v1.sh` | 从 Release `panel-v58` 下载搜索栈 6 镜像包 → 校验 → `docker load` → 断言 6 个镜像 tag |
| `prefetch-panel-assets-v1.sh` | 路线 B2：自建面板镜像前预取 `vendor/{lo26,ipsenav}` 与 `harness`，组装构建上下文 |

另：`scripts/build-offline-v1.sh`、`scripts/prefetch-offline-v1.sh`（离线构建，见 `offline/README.md`）；`scripts/pack-dsh-seed-plugins.py`（dsh-seed 确定性打包工具）。

## `deploy-panel-stack-v1.sh` — 组件化一键部署（推荐起步）

组件（`--components`，逗号分隔；`panel` 始终包含）：

| 组件 | 服务（容器数） | 所需镜像 |
|---|---|---|
| `panel` | `sm75-panel`（1） | `sm75-panel:v58`（Release `panel-v58` 面板分卷） |
| `search` | `firecrawl-api` `firecrawl-playwright` `firecrawl-redis` `firecrawl-rabbitmq` `firecrawl-postgres` `searxng`（6） | 搜索栈 6 镜像（Release `panel-v58` 搜索包） |
| `bench` | `sm75-bench-bugfind` `sm75-bench-cli` `sm75-bench-hermes`（3） | `sm75-bench:20261228-v1`（约 4.1 GB，非公开 registry） |

```bash
bash panel/scripts/deploy-panel-stack-v1.sh                        # 交互：选择组件（默认推荐 panel+search）
bash panel/scripts/deploy-panel-stack-v1.sh --components panel,search --non-interactive
bash panel/scripts/deploy-panel-stack-v1.sh --panel-only           # 仅面板（1 容器；--no-deps）
bash panel/scripts/deploy-panel-stack-v1.sh --with-bench           # 追加 BenchLocal 3 验证器
bash panel/scripts/deploy-panel-stack-v1.sh --list-components      # 组件/服务/镜像清单
bash panel/scripts/deploy-panel-stack-v1.sh --dry-run              # 只打印计划/校验，不写 .env、不建网络、不 up
bash panel/scripts/deploy-panel-stack-v1.sh --no-up                # 只准备 .env（不建网络、不启动容器）
bash panel/scripts/deploy-panel-stack-v1.sh --skip-contact-url     # 允许 SEARXNG_CONTACT_URL 留空（警告三引擎不可用）
bash panel/scripts/deploy-panel-stack-v1.sh --env-file FILE        # 指定 .env 路径（相对路径按调用 cwd 归一）
bash panel/scripts/deploy-panel-stack-v1.sh --help
```

行为要点：
- **镜像前置检查**：按所选组件逐个 `docker image inspect`；缺任一 → 列出缺件与获取方式，退出 3（不写 `.env`、不起任何容器）。`--dry-run` 只打印所需镜像；`--no-up` 跳过检查。
- **默认组件**：交互终端未给组件参数 → 菜单（默认推荐 `panel+search`；搜索镜像未就绪时推荐 `panel`）；非交互未给参数 → `panel+search`（缺搜索镜像则失败并指引 `--panel-only` 或先 load 搜索包）。
- **密钥**：自动生成 4 项必填随机值写入 `.env`（600 权限，不回显）；`SEARXNG_CONTACT_URL` 仅在选中 `search` 时要求/提示（`--skip-contact-url` 可跳过；仅 `panel` 时不要求）。
- **网络**：确保 bench external 网络存在（默认 `sm75-bench-verifiers`，子网随 `SM75_PANEL_BENCH_IP` 推导，默认 `172.30.4.0/24`）。
- **端口预检**：起服前检查宿主 `SM75_PANEL_PORT`（默认 1615）与（含 `search` 时）`FIRECRAWL_HOSTPORT`（默认 3002）是否被占用，冲突时打印 `WARN_PORT_BUSY port=… key=…` 并提示改 `.env`（不阻塞：同项目既有容器占用属正常；其它服务占用请改端口后重跑）；端口值非法（非 1–65535）时打印 `WARN_PORT_INVALID key=…` 并跳过该端口预检。
- **只用镜像**：脚本固定 `--no-build --pull never`，不触发构建（部署包不含 `vendor/{firecrawl,searxng}` 源码树）；手动 `docker compose up` 同样应带这两个参数。
- **启动**：**未选 `search`**（`--panel-only` 或 `--components panel,bench` 等）→ `up -d --no-deps --no-build --pull never <选中服务列表>`（`--no-deps` 避免 compose 的 `depends_on` 把搜索栈连带拉起）；**含 `search`** → `up -d --no-build --pull never <选中服务列表>`（显式服务列表）。
- **健康等待**：面板 ≤120 s；含 `search` 等 `searxng`/`firecrawl-api` healthy（≤180 s）；含 `bench` 等 3 个 `sm75-bench-*` healthy（start_period 20 s，≤180 s）；超时打印 `docker compose ps` 并退出 3。
- **输出**：`DEPLOY_OK components=… url=http://127.0.0.1:<端口>/`；不打印任何密钥值。
- 依赖：`bash`、`openssl`；真正 up 时还需 `docker`、`docker compose` 插件与 `curl`（`--dry-run`/`--no-up` 不需要 docker）。
- 退出码：`0` 成功／`2` 参数或依赖错误／`3` 校验·必填·镜像缺失·健康检查超时。

## `load-panel-image-v1.sh` — 路线 B1：零构建起面板（推荐）

从 Release `panel-v58` 下载 `sm75-panel:v58` 镜像分卷（`sm75-panel-v58.tar.gz.part-*`），校验后 `docker load` 并断言：

- 镜像 Id = `sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b`
- 参考 Size = `4,992,705,471` B（14 层）——**只打印参考，不作失败判据**（Docker 29 的 containerd 镜像存储可能报压缩后的 Size；仅打印参考，以 Image Id 为准）

```bash
bash panel/scripts/load-panel-image-v1.sh --dry-run     # 先看 URL/目标/期望
bash panel/scripts/load-panel-image-v1.sh               # 下载 → 校验 → docker load → 断言
bash panel/scripts/load-panel-image-v1.sh --verify-only # 只下载+校验
bash panel/scripts/load-panel-image-v1.sh --clean-parts # 成功后清掉分卷缓存
```

成功指纹：`PANEL_VERIFY_OK`、`PANEL_LOAD_OK id=… size=…`（Size 与参考不同时打印 `PANEL_SIZE_NOTE`，不失败）。
可选：`--format raw`（未压缩 `.tar.part-*`）、`--sums-file FILE`、`--assets-dir DIR`、`--part-glob GLOB`；环境变量 `GH_REPO`、`ASSETS_TAG`。

## `load-search-stack-v1.sh` — 搜索栈 6 镜像包加载

从 Release `panel-v58` 下载搜索栈镜像包（`sm75-search-stack-v58.tar.gz.part-*`），校验后 `docker load`，并断言以下 6 个 tag 存在：

- `sm75-firecrawl:v2.11.987-f9f78be`
- `sm75-firecrawl-playwright:2.0-20261225`
- `sm75-firecrawl-nuq-postgres:17`
- `sm75-searxng:2026.12.26-34c1913-cnfix1`
- `redis:alpine`
- `rabbitmq:3-management`

```bash
bash panel/scripts/load-search-stack-v1.sh --dry-run
bash panel/scripts/load-search-stack-v1.sh
bash panel/scripts/load-search-stack-v1.sh --verify-only
bash panel/scripts/load-search-stack-v1.sh --clean-parts
```

成功指纹：`SEARCH_VERIFY_OK parts=…`、`SEARCH_TAG_OK <tag> id=…`、`SEARCH_LOAD_OK images=6`。选项同 `load-panel-image-v1.sh`（`--format`/`--sums-file`/`--assets-dir`/`--part-glob`）。

**通用 tag 冲突提示（`redis:alpine` / `rabbitmq:3-management`）**：搜索包含这两个通用 tag。加载前脚本记录已存在同名 tag（打印 `SEARCH_PRE_TAG tag=… current_id=…`）；加载后若某既有 tag 的 Image Id 被改指，打印 `WARN_SEARCH_TAG_CONFLICT tag=… old_id=… new_id=…` 与恢复命令 `docker tag <old_id> <tag>`（旧镜像仍在盘上，运行中容器按 Image Id 绑定不受影响）；无冲突打印 `SEARCH_TAG_CONFLICT none`。`--dry-run` 下若本机有 docker，会列出 `SEARCH_EXISTING_TAG` 供预判。

## `prefetch-panel-assets-v1.sh` — 路线 B2：自建前备件

下载并校验 `vendor-lo26-v58.tar[.zst]`、`vendor-ipsenav-v58.tar[.zst]`（解包到 `panel/vendor/{lo26,ipsenav}` 并校验内层 `SHA256SUMS`）与 `harness`（Release `panel-v58` 的 `vendor-harness-0.3.0-rc.4.tar.gz`，改名放到 `panel/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` 并解包到 `panel/.panel-build-ctx/harness/`），然后组装 `panel/.panel-build-ctx/{panel,vendor,harness}`。

```bash
bash panel/scripts/prefetch-panel-assets-v1.sh --dry-run
bash panel/scripts/prefetch-panel-assets-v1.sh                    # all（默认保留下载缓存）
bash panel/scripts/prefetch-panel-assets-v1.sh --only harness     # lo26|ipsenav|harness
bash panel/scripts/prefetch-panel-assets-v1.sh --prune-cache      # 成功后清理 .panel-assets 中的下载包
```

成功指纹：`PREFETCH_LO26_OK`、`PREFETCH_IPSENAV_OK`、`PREFETCH_HARNESS_OK`、`PREFETCH_CTX_OK ctx=… files=N nested=0`、`PREFETCH_OK`（任一步失败以非 0 退出、不打印 `PREFETCH_OK`）。构建上下文拷贝排除 `.panel-build-ctx` 与 `.panel-assets`（默认 ctx 在 `panel/` 内也不自嵌套；文件计数与源一致）。默认保留下载缓存（弱网重跑无需重下；`--prune-cache` 才在成功后清理）。
依赖：`curl`、`tar`、`sha256sum`、`docker`；`vendor-*.tar.zst` 资产还需 `zstd`（缺失时以 `missing=zstd` 退出 2）。`--only lo26|ipsenav|harness` 仅处理所选件、不触发构建上下文组装（`assemble_ctx` 只在 `--only all` 时执行）——构建前请以默认 `--only all` 跑一次完成 `panel/.panel-build-ctx/` 组装。
随后：

```bash
docker build -f panel/.panel-build-ctx/panel/Dockerfile.sm75-panel -t sm75-panel:v54-src panel/.panel-build-ctx
```

产物为**本地源码基线镜像**，标签固定 `sm75-panel:v54-src`（**勿占用 `sm75-panel:v58`**——该 tag 仅属 Release 预构建镜像，需要 v58 请走路线 B1 `load-panel-image-v1.sh`）；要用自建镜像部署，在 `.env` 设 `SM75_PANEL_IMAGE=sm75-panel:v54-src`（compose 默认仍为 `sm75-panel:v58`）。

构建仍需外网：基础镜像 `docker.m.daocloud.io/library/node:24-bookworm-slim`、apt `python3`/`pip`、两处 pip 安装与 `npm install`（详见 `docs/panel-deploy.md`）；只起面板可改用路线 B1 `load-panel-image-v1.sh`。

## 校验与退出码

- 退出码：`0` 成功；`2` 缺少依赖/参数/sums 条目或下载失败；`3` sha256 或镜像断言失配（deploy 脚本的 3 也含镜像缺失、健康检查超时）。
- 失败信息前缀：`PANEL_LOAD_FAIL …` / `SEARCH_LOAD_FAIL …` / `PREFETCH_FAIL …`。
- 缓存目录默认 `panel/.panel-assets` 与 `panel/.panel-build-ctx`（均不入库）。
- `ASSETS-SHA256SUMS-v1.txt` 解析：`--sums-file` > `panel/scripts/ASSETS-SHA256SUMS-v1.txt`（若存在）> `$ASSETS_DIR/ASSETS-SHA256SUMS-v1.txt` > 从 Release 下载。
