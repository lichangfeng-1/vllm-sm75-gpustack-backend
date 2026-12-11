# Firecrawl 搜索与网页抓取插件

通过 [Firecrawl](https://firecrawl.dev) 实例进行网页搜索、抓取网页和爬取网站，并为内置 `web_search` 工具提供 Firecrawl 搜索提供方。

## 功能

### 模型工具

- **firecrawl_search**：关键词网页搜索，返回标题、链接和摘要；支持 `limit` 与 `timeRange`（day/week/month/year）过滤。优先调用 `/v2/search`，旧实例自动回退 `/v1/search`
- **firecrawl_scrape**：抓取单个网页，提取 Markdown、HTML 或纯文本内容（`/v2/scrape`）
- **firecrawl_crawl**：爬取整个网站，支持路径包含/排除过滤。当前 Firecrawl 版本的爬取是异步任务模型（`/v2/crawl` 返回任务 id），插件会轮询任务状态并按分页收齐结果，直到完成或超时（`/v2/crawl` 不接受深度参数，故未暴露 `maxDepth`）
- **firecrawl_map**：获取网站 URL 地图，无需抓取内容（`/v2/map` 同步返回链接列表）

### Web 搜索与网页获取提供方

插件向 `ctx.web` 注册 id 为 `firecrawl` 的 `WebSearchProvider` 与 `WebFetchProvider`。本插件的 `cordis.patch.yml` 会把 `web` 行的 `searchProvider` 固定为 `firecrawl`，因此内置 `web_search` 工具直接走 Firecrawl 搜索，不再依赖 SearXNG；`web_fetch` 在配置了 `apiUrl` 时也可改走 Firecrawl 抓取（`/v2/scrape`）。

## 配置

在插件配置中设置：

- `apiUrl`：Firecrawl API 地址（默认：`http://example.test:3002`）
- `apiKey`：API 密钥（自托管实例无鉴权时留空）
- `timeout`：单次 HTTP 请求超时（毫秒，默认 30000）
- `crawlTimeout`：爬取任务整体轮询期限（毫秒，默认 120000）
- `pollInterval`：爬取任务轮询间隔（毫秒，默认 2000）
- `providerId`：web seam 注册键（默认 `firecrawl`）
- `maxSnippetChars`：web 提供方每条结果的摘要上限（默认 600）

## 使用示例

### 搜索

```
搜索"北京今天限行尾号"，只看最近一周的结果
```

### 抓取单个网页

```
抓取 https://example.com 的内容
```

### 爬取网站

```
爬取 https://docs.example.com 网站，最多 20 页
```

### 获取网站结构

```
获取 https://example.com 的 URL 地图
```

## 注意事项

- 需要本地或远程部署的 Firecrawl 实例（本环境为 `http://example.test:3002`）
- 自托管实例默认不需要 API 密钥
- 抓取结果受 Firecrawl 实例的配置限制（如内网地址屏蔽）
- 修改本插件代码或配置后需要重启 DSH 宿主才能生效
- 若曾启用 SearXNG 搜索插件（`dsh-web-search-searxng`），应将其停用，避免混淆；本插件的 `web` 行补丁在 bundle 顺序上后应用，会将 `searchProvider` 覆盖为 `firecrawl`