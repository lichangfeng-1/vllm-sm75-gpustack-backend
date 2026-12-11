# SM75 DSH 预装插件：实例地址与凭据的配置方式

本目录的三个插件随 SM75 工作台镜像预装，开箱即用。**镜像内不预置任何实例地址或密钥**——
每个部署方在 GPUStack 模型实例的环境变量里填自己的后端地址即可。

## 插件与对应环境变量

| 插件 | 环境变量 | 用途 | 缺省行为 |
|---|---|---|---|
| `dsh-firecrawl` | `FIRECRAWL_URL` | Firecrawl 实例地址，如 `http://your-host:3002` | 未设置时插件报「无可用 apiUrl」并优雅降级，不崩 |
| `dsh-firecrawl` | `FIRECRAWL_API_KEY` | Firecrawl 鉴权令牌 | 未设置时不发 `Authorization` 头（自托管无鉴权实例留空即可） |
| `dsh-mineru` | `MINERU_URL` | MinerU 服务地址，如 `http://your-host:8000` | 未设置时工具报不可用 |
| `dsh-web-search-searxng` | `SEARXNG_URL` 或 `SEARXNG_BASE_URL` | SearXNG 实例地址 | 未设置时 `web_search` 不走 SearXNG，插件记一条 warn |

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
> `console/standalone.mjs` 的 `launchHarness()`，已包含上表四个键以及
> `PATH`/`LANG`/`LC_ALL`/`TZ`/`NODE_EXTRA_CA_CERTS`。若要新增变量，改那一处数组。

## 优先级

行配置（`cordis.patch.yml` 里的 `config`）**优先于**环境变量；环境变量再缺省时插件降级。
本目录的 `cordis.patch.yml` 刻意**不写** `apiUrl`/`apiKey`/`baseUrl`，就是为了让部署方
从环境变量注入，而不是把某个内网地址烘进镜像。

## 搜索后端的部署不在本镜像内

Firecrawl 与 SearXNG 是**独立部署的服务**，不属于 SM75 工作台镜像。
拿到镜像的部署方需要自行准备：

- 一个 Firecrawl 实例（含其依赖的 Redis、Playwright、消息队列等）
- 如需 SearXNG 作为发现层，另需一个 SearXNG 实例，并让 Firecrawl 指向它

这两个后端的部署方式不在本目录范围内。