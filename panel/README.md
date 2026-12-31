# panel/ — 独立面板（sm75-panel:v58 · 自包含目录）

SM75 面板独立版：**部署不依赖本仓其它目录的代码/脚本**（只拉 `panel/` 即可部署；文档中提及其它引擎目录处为可选纯文本提示，整仓克隆时可见）。面板是独立容器（不随引擎镜像合并），不接引擎也能用（工作台/设置/监控；无引擎时如实显示"无引擎上报"）。

- 版本：`sm75-panel:v58` — Image Id `sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b`，参考 Size `4,992,705,471` B（14 层；Docker 29 的 containerd 镜像存储可能报压缩后的 Size，仅参考，以 Image Id 为准）
- Release：`panel-v58`（资产清单见 `docs/panel-deploy-from-zero.md` §十二）

> 部署包（Release 资产 `panel-v58-deploy-bundle.tar.gz`，1.4 MB，弱网首选）：含本目录部署必需件（`docker-compose.stack.yml`、`.env.stack.example`、`scripts/`、`searxng/` 配置、`docs/`、`probe/`、`README*.md`、`assets/panel-*.png`、`vendor/README.md`、`offline/README.md`）；包内指向仓库根 `README.md`/`NOTICE.md` 或 `sm75/`、`rt/` 的链接指向整仓（部署包不含根文件与其它目录），属预期。**部署包不含 `vendor/` 源码构建树**（`firecrawl`、`searxng` 源树仅整仓有）：compose 一律用镜像（`--no-build --pull never`），勿触发 build。弱网下载/断点续传/最少件校验对照见 `docs/panel-deploy-from-zero.md` §三。

## 快速开始（3 步）

```bash
# 1) 载入镜像（自动下载 Release panel-v58 资产 → sha256 校验 → docker load → 断言）
bash panel/scripts/load-panel-image-v1.sh      # 面板镜像（Id 断言）
bash panel/scripts/load-search-stack-v1.sh     # 搜索栈 6 镜像（只起面板可跳过）

# 2) 一键部署（交互选组件；默认推荐 panel+search = 7 容器）
bash panel/scripts/deploy-panel-stack-v1.sh

# 3) 验收
docker compose -f panel/docker-compose.stack.yml ps
curl -fsS http://127.0.0.1:1615/ | head -c 200; echo
```

只起面板：`bash panel/scripts/deploy-panel-stack-v1.sh --panel-only`。
完整从零教程（含 `.env` 必填项、探针接入、升级回退、FAQ）：[docs/panel-deploy-from-zero.md](docs/panel-deploy-from-zero.md)（[English](docs/panel-deploy-from-zero.en.md)）。
**AI agent 部署**：把 [docs/agent-deploy-prompt.md](docs/agent-deploy-prompt.md) 的提示词整段交给你的 agent（[English](docs/agent-deploy-prompt.en.md)）。

## 目录速查

| 路径 | 内容 |
|---|---|
| `docker-compose.stack.yml` | 统一编排（项目名 `sm75-stack`：面板＋Firecrawl/SearXNG＋BenchLocal 3 验证器，共 10 容器） |
| `.env.stack.example` | 环境变量样例（复制为 `.env`；4 项必填见 `docs/panel-deploy.md` §三） |
| `Dockerfile.sm75-panel`（＋`.offline`） | 面板镜像构建配方（路线 B2 / 离线） |
| `scripts/` | 部署 / 加载 / 预取脚本（见 [scripts/README.md](scripts/README.md)） |
| `docs/` | [部署手册](docs/panel-deploy.md) · [从零教程](docs/panel-deploy-from-zero.md) · [平台截图](docs/platform.md) · [agent 提示词](docs/agent-deploy-prompt.md) |
| `README-stack.md` | 栈细节（服务/端口/卷/生产差异/BenchLocal/离线构建/回退） |
| `probe/` | 探针源码与部署脚本（面板接入引擎用；`probe/deploy/deploy-probe.sh`） |
| `vendor/` | 离线构建物料（node/pnpm/python 轮子已随仓；lo26/ipsenav/harness 走 Release） |
| `console/ dsh-seed/ extensions/ harness/ lmcache/ licenses/ profiles/ vllm/` | 面板源码与随镜像运行件 |
| `benchlocal-native/ benchlocal-verifiers/` | BenchLocal 扩展与题包 |
| `firecrawl/ searxng/ fix-layers/ offline/` | 搜索栈源码/配置、SearXNG 配置与补丁、离线构建件 |
| `bench/` | BenchLocal 验证器镜像的 Dockerfile 与入口脚本 |
| `assets/` | 面板截图（`docs/platform.md` 引用） |

## 组件与部署脚本

| 组件 | 服务（容器数） | 所需镜像 |
|---|---|---|
| `panel` | `sm75-panel`（1） | `sm75-panel:v58` |
| `search` | `firecrawl-api` `firecrawl-playwright` `firecrawl-redis` `firecrawl-rabbitmq` `firecrawl-postgres` `searxng`（6） | 搜索栈 6 镜像 |
| `bench` | `sm75-bench-bugfind` `sm75-bench-cli` `sm75-bench-hermes`（3） | `sm75-bench:20261228-v1` |

`bash panel/scripts/deploy-panel-stack-v1.sh [--components panel|search|bench|all] [--panel-only] [--with-search] [--with-bench] [--list-components] [--dry-run] [--no-up] [--non-interactive] [--skip-contact-url] [--env-file FILE]`。
缺镜像时脚本先列出缺件＋获取方式并退出 3（不写 `.env`、不起任何容器）；`SEARXNG_CONTACT_URL` 仅选中 `search` 时要求/提示。

## 公开拉取镜像清单

| 镜像 / 物料 | tag / 版本 | 大小 | 何时需要 | Release `panel-v58` 是否自带 | 公开来源 / 替代 |
|---|---|---|---|---|---|
| 面板镜像分卷 | `sm75-panel:v58` | 1.46 GB（解压约 4.65 GB） | 默认部署（panel 组件） | 是（`sm75-panel-v58.tar.gz.part-aa`） | —（Release 自带） |
| 搜索栈 6 镜像包 | firecrawl / playwright / nuq-postgres / searxng / redis:alpine / rabbitmq:3-management | 1.25 GB | 需搜索栈（默认 panel+search） | 是（`sm75-search-stack-v58.tar.gz.part-aa`） | —（Release 自带） |
| BenchLocal 验证器镜像 | `sm75-bench:20261228-v1` | 约 4.1 GB | 可选（`bench` 组件；需 `SM75_EXTENSIONS` 加 `benchlocal`） | 否 | **非公开 registry**：向提供方获取离线 tar 后 `docker load`，或 `SM75_BENCH_IMAGE` 指向本地等效镜像 |
| 自建面板基础镜像（路线 B2） | `docker.m.daocloud.io/library/node:24-bookworm-slim`（或 `node:24-bookworm-slim`） | ~200 MB | 自建面板镜像时 | 否 | Docker Hub / daocloud 镜像源；另需 apt/pip/npm 外网 |
| 自建面板构建件（路线 B2） | `vendor-lo26-v58.tar.zst`、`vendor-ipsenav-v58.tar.zst`、`vendor-harness-0.3.0-rc.4.tar.gz` | 284 MB / 252 MB / 234 MB | 自建面板镜像时 | 是（Release 资产） | —（Release 自带） |
| 探针 overlay 目标引擎基础镜像 | 例 `vllm/vllm-openai:v0.35.0` | 约 36.4 GB | 可选（探针 overlay 构建时） | 否 | 公开 Docker Hub；只做 sidecar / 接已有引擎则无需拉取 |

> 默认部署（panel+search）**0 公开拉取**（本 Release 资产即可离线起栈）。

## 版本与指纹（摘要）

- `sm75-panel:v58`：Id `sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b`；参考 Size `4,992,705,471` B（Docker 29 的 containerd 镜像存储可能报压缩后的 Size；仅参考），14 层。
- 加载脚本只断言 Image Id（Docker 29 的 containerd 镜像存储可能报压缩后的 Size，仅打印参考）。
- 离线等价 `sm75-panel:v58-offline` **尚未构建**（历史 `sm75-panel:v20-offline` 保留，见 `offline/README.md`）。
- 自建（路线 B2，产物本地标签 `sm75-panel:v54-src`，**勿占用 `sm75-panel:v58`**）：`bash panel/scripts/prefetch-panel-assets-v1.sh` → `docker build -f panel/.panel-build-ctx/panel/Dockerfile.sm75-panel -t sm75-panel:v54-src panel/.panel-build-ctx`（要用自建镜像部署，在 `.env` 设 `SM75_PANEL_IMAGE=sm75-panel:v54-src`）。
- 源树基线：本 Release 预构建镜像 `sm75-panel:v58` 由项目方构建并钉定 Image Id；本仓 `panel/` 源树为公开基线（`Dockerfile.sm75-panel` 头注 `sm75-panel:v54`）——路线 B2 按该源树构建的镜像（本地标签 `sm75-panel:v54-src`，勿占用 `sm75-panel:v58`）与 `sm75-panel:v58` 不等价（需要 v58 请走路线 B1：载入本 Release 镜像分卷）。
- 升级/回退：改 `.env` 的 `SM75_PANEL_IMAGE`（旧 tag 保留不删）后 `docker compose -f panel/docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel`。

## 文档索引

| 文档 | 内容 |
|---|---|
| [docs/panel-deploy-from-zero.md](docs/panel-deploy-from-zero.md) · [.en.md](docs/panel-deploy-from-zero.en.md) | 从零部署教程：TL;DR → 物料 → 载镜像 → `.env` → 起容器（组件化）→ 接入引擎 → 可选增强 → 升级回退 → FAQ → 资产清单 |
| [docs/panel-deploy.md](docs/panel-deploy.md) | 独立面板栈与探针部署手册（前提与不随仓件、参数对拍表） |
| [docs/agent-deploy-prompt.md](docs/agent-deploy-prompt.md) · [.en.md](docs/agent-deploy-prompt.en.md) | 交给 AI agent 的部署提示词（可复制） |
| [docs/platform.md](docs/platform.md) | 平台界面截图 |
| [README-stack.md](README-stack.md) | 栈细节：文件清单、服务/端口/卷、生产差异、BenchLocal、离线构建、回退、上游版本 |
| [scripts/README.md](scripts/README.md) | 4 个脚本的用法、选项、退出码、成功指纹 |
| [probe/README.md](probe/README.md) | 探针字段、部署与自检 |
| [vendor/README.md](vendor/README.md) | 离线构建物料放置与校验 |
| [offline/README.md](offline/README.md) | 离线构建（历史 v20-offline 配方） |

可选相关（整仓门户见根 [README.md](../README.md)）：`sm75/`（SM75 vLLM 主线引擎构建）、`rt/`（Pure-RT 引擎线）——仅拉 `panel/` 时无需这两个目录。
