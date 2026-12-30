> 预置插件全清单（8 枚本地插件＋默认 bundle/patch/插件市场）、运行权限（UID/HOME/环境变量白名单）与升级/回退流程见：[`README-预置插件清单与升级-v1.md`](README-预置插件清单与升级-v1.md)。

# SM75 DSH 预装插件：实例地址与凭据的配置方式

本目录预装的 8 枚本地插件（`dsh-firecrawl`、`dsh-mineru`、`dsh-lo26`、`dsh-gsd`、`dsh-plugin-ipsenav-browser`、`dsh-ppt-master`、`dsh-sm75-debug`、`dsh-zh-first`；`dsh-plugin-ipsenav-browser` 为 npm 包名，无 `@local` 前缀）随 SM75 工作台镜像预装，开箱即用。**镜像内不预置任何实例地址或密钥**——
每个部署方在 GPUStack 模型实例的环境变量里填自己的后端地址即可。

下表只列需要实例地址/凭据的插件；`dsh-lo26`（LibreOffice 26 本地执行）、`dsh-gsd`（GSD Core 本地引擎）、`dsh-plugin-ipsenav-browser`（镜像内置 Chromium，`IPSENAV_CHROME`）、`dsh-ppt-master`（PPT Master skill；Python 依赖走镜像内 `/opt/sm75-workbench/dsh-runtime/venv`，已前置到工作台 PATH；v51/v52 起 seed 默认预置 `ppt-master` 行 `python=/opt/sm75-workbench/dsh-runtime/venv/bin/python3`（缺行追加；既有行 `python` 为空/缺键则块内最小补全、非空用户值不覆盖；可用 env `SM75_PPT_MASTER_PYTHON` 覆盖或 `off` 禁用））、`dsh-sm75-debug`（SM75 调试手册 skill，纯文本资产）与 `dsh-zh-first`（中文优先规则 section＋seed 写 `/dsh/home/AGENTS.md`）无需实例地址配置。

## 插件与对应环境变量

| 插件 | 环境变量 | 用途 | 缺省行为 |
|---|---|---|---|
| `dsh-firecrawl` | `FIRECRAWL_URL` | Firecrawl 实例地址，如 `http://your-host:3002` | 未设置时插件报「无可用 apiUrl」并优雅降级，不崩 |
| `dsh-firecrawl` | `FIRECRAWL_API_KEY` | Firecrawl 鉴权令牌 | 未设置时不发 `Authorization` 头（自托管无鉴权实例留空即可） |
| `dsh-mineru` | `MINERU_URL` | MinerU 服务地址，如 `http://your-host:8000` | 未设置时工具报不可用 |
| `dsh-web-search-searxng`（**历史遗留**：当前 seed 树已不含该插件；仅旧树/旧卷 legacy 分支） | `SEARXNG_URL` 或 `SEARXNG_BASE_URL` | SearXNG 实例地址 | 未设置时 `web_search` 不走 SearXNG，插件记一条 warn |

> 说明：当前预装 8 枚本地插件见上段与 `README-预置插件清单与升级-v1.md` §1.1；`dsh-web-search-searxng` 已不在 seed 树（`console/dsh-seed.mjs:16-18`、`:384-385`），其 env 键仍在白名单（`console/standalone.mjs:99-100`）。`dsh-mineru` 当前版本（1.1.0）不消费 `MINERU_API_KEY`（不发鉴权头），白名单里的该键为透传预留。

## 在 GPUStack 里怎么填

1. 打开 GPUStack 面板，进入要用的**模型实例**配置。
2. 在**环境变量**一栏加入上表中的键值，例如：

   ```
   FIRECRAWL_URL=http://your-firecrawl-host:3002
   FIRECRAWL_API_KEY=your-key
   MINERU_URL=http://your-mineru-host:8000
   ```

3. 保存并重启该实例。DSH 进程会继承这些变量。

> **注意**：DSH 由工作台管理器以 UID 1000 降权拉起，且**只透传一份具名白名单**，
> 以免把容器的管理凭据泄露给能执行用户工具的 DSH。白名单位于
> `console/standalone.mjs` 的 `harnessChildEnv()`，已包含 `FIRECRAWL_URL`/`FIRECRAWL_API_KEY`/`MINERU_URL`/`MINERU_API_KEY`/`SEARXNG_URL`/`SEARXNG_BASE_URL` 六个键以及
> `PATH`/`LANG`/`LC_ALL`/`TZ`/`NODE_EXTRA_CA_CERTS`，并额外整前缀透传 `IPSENAV_*`
> （ipsenav-browser 运行时用，如镜像 ENV `IPSENAV_CHROME`；`SM75_*` 等面板凭据不透传）。
> 若要新增其它变量，改那一处函数（`console/standalone.mjs:93-108`）。

## 优先级

行配置（`cordis.patch.yml` 里的 `config`）**优先于**环境变量；环境变量再缺省时插件降级。
本目录的 `cordis.patch.yml` 刻意**不写** `apiUrl`/`apiKey`/`baseUrl`，就是为了让部署方
从环境变量注入，而不是把某个内网地址烘进镜像。另：`dsh-firecrawl` 的 patch 还把内置 `web` row
固定为 `searchProvider: firecrawl`、`fetchProvider: http`（`dsh-seed/plugins/dsh-firecrawl/cordis.patch.yml:18-22`）。

## 搜索后端随 compose 默认内置

Firecrawl 与 SearXNG 是**独立容器**，随面板的统一 compose（`docker-compose.stack.yml`，项目名 `sm75-stack`）默认内置并自动接线：

- `docker compose -f docker-compose.stack.yml up -d` 会同时启动面板、Firecrawl（含 Redis、Playwright、RabbitMQ、Postgres）与 SearXNG 共 7 个容器；面板默认拿到 `FIRECRAWL_URL=http://firecrawl-api:3002`，Firecrawl 默认指向 `SEARXNG_ENDPOINT=http://searxng:8080`（无 Nginx 代理层）。
- SearXNG 仅作为 Firecrawl 的搜索后端，面板不直连；`SEARXNG_URL` 默认不设。
- 如对接外部 Firecrawl 实例：在 `.env` 中覆盖 `FIRECRAWL_URL`（及 `FIRECRAWL_API_KEY`），或在插件配置页的 row config 里覆盖 `apiUrl`/`apiKey`（优先级 row config > env）。
- 部署细节、端口与回退方式见 `README-stack.md`。