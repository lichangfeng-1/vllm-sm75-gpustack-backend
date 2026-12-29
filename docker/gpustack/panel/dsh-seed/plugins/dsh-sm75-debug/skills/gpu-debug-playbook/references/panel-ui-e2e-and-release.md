# 面板 UI 验收与独立面板缺陷族（2026-12-26）

## 一、教训：接口 200 ≠ 功能可用 → UI 必须浏览器逐页实测

- 背景：独立面板容器（sm75-panel:v2＋探针上报）接口级验收全绿（state/live-summary/探针 200），用户上手即发现 4 个 UI 级问题（设置页报错、工作台 400、P8 按钮消失、登录页提示错容器）。
- 门：凡交付**面板/UI 改动**，验收必须包含「浏览器逐页实操」硬项：登录 → 每页（快速会话 / 工作台 / 性能监控 / 模型测试 / 设置 各 tab）→ 记录 标题 / DOM 断言 / 控制台 error / 截图；不能拿 HTTP 200 代替。
- **工具优先级**：① Edge 插件控制 Edge（`browser-use`/Qoder Browser Connector）首选；② Qoder 内置浏览器（会话可自行打开侧边栏内置浏览器；`in-app-browser`）；③ 脚本兜底（以下示意，仅当 1/2 不可用）：Edge headless＋CDP——本机 Edge（Windows 默认安装路径的 msedge.exe）；`--headless=new --remote-debugging-port=9333 --user-data-dir=<临时目录> --window-size=1500,1600`；Node 24 内置 `WebSocket` 直连 `/json/new?about:blank` 的页面 ws；`Runtime.evaluate` 取状态、`Page.captureScreenshot`（`captureBeyondViewport`＋`clip` 可精准截元素）；登录＝页面 `#token` 填 key→click `#signin`（或 `POST /console-api/login {token}`＋cookie jar；key 在面板容器 `/var/lib/gpustack/panel/key`，读进内存、不打印）。
- 注意：读 key 只去**面板容器**（`docker exec sm75-panel-v1 cat /var/lib/gpustack/panel/key`）；**不要**去 `run-0`（模型行容器）读同路径——它的 `/var/lib/gpustack` 挂旧数据卷 `/data/gpustack-ee-data`，拿到的是**老密钥**（登录页旧提示文案即此坑）。

## 二、独立面板容器缺陷族（症状→根因→修法）

| 症状 | 根因 | 修法 |
|---|---|---|
| 设置页「Docker 启动参数未生效：电源模式无效」 | `console/server.mjs` externalEngine.profile 写死 `power:{mode:"off"}`；`config.mjs` validateProfile 只认 `sleep\|pstate`（启动导入 `server.mjs:1785` 必抛；store startup environment=failed） | external profile 的 power.mode 用合法值（或 validate 白名单放行） |
| 性能监控「手动 P8 按钮不见了」 | `public/app.js` p8Visible 判 `profiles.find(...)?.power?.mode === "pstate"`；external profile 为 `off` → 隐藏 4 控件 | 同源修复；按钮显隐与 external profile 的 power 语义对齐 |
| 工作台「启动失败（HTTP 400）」/「Cannot find module 'yaml' Require stack: /opt/harness/node_modules/anchor.cjs」 | 独立面板镜像只打了 panel 源码树，**没打 `/opt/harness`**（DSH node_modules 861MB，214 包，含 yaml）；`standalone.mjs:448` createRequire 失败 → 路由 catch 返 400 | 面板镜像补 `/opt/harness`（可从引擎镜像拷）＋ `dsh-seed/plugins-pkg`（SHA256SUMS＋dsh-firecrawl-*.tgz＋dsh-mineru-*.tgz） |
| 日志 `[sm75-seed] 本地插件播种失败：seed 缺少插件安装包 /opt/sm75-workbench/dsh-seed/plugins-pkg/dsh-firecrawl-1.2.0.tgz` | 面板镜像缺 plugins-pkg | 同上补件 |
| 登录页「首次使用如何获取 token」给到**老密钥** | 文案 `docker ps --filter name=run-0` 指模型行容器；新架构面板是独立容器（数据卷 /DSH/panel-v2） | 文案改指面板容器（`docker ps --filter name=sm75-panel` 或容器内 `node /opt/sm75-workbench/console/auth-cli.mjs show`） |
| 快速会话模型看起来写死 | 非法写死：`loadChatControls` 取 `route("models")` → external 引擎 `/v1/models` 只 1 条 | 设置化（配置模型列表/接入） |

## 三、独立面板架构要点（排查先分清两容器）

- **独立面板容器** `sm75-panel-v1`：镜像 `sm75-panel:v2/v3`，端口 1615，数据 `/DSH/panel-v2`（宿主）↔ 容器 `/var/lib/gpustack/panel`；env `SM75_ENGINE_URL=http://<GPUStack主机>:<port>`、`SM75_ENGINE_MODEL/ID`、`SM75_DEFAULT_PROFILE=gpustack-external`、`SM75_SINGLE_CONTAINER=0`、`SM75_EXTENSIONS=benchlocal,sql,speedtest`、`SM75_BENCH_*`；另接 BenchLocal 校验器网络（固定 IP，使校验器可达面板）。
- **模型行容器**（run-0）：跑引擎，env 含 `SM75_ENGINE_RUNTIME`、`SM75_PANEL_URL` 等；其 `/var/lib/gpustack` 挂旧卷（旧 panel/dsh）——读 key / 查面板数据别去这里。
- **源码位置**：本仓 `docker/gpustack/panel/`（面板源码、Dockerfile 与构建配方）。

## 四、GitHub 发布收口（本机 git 连不通时）

- 本机 `git push` 去 github.com:443 常超时/重置；`gh api` 正常 → 用 Git Data API：
  1. 改文档：`POST /git/blobs {content:b64, encoding:"base64"}`；`POST /git/trees {base_tree:<old tree sha>, tree:[{path,mode:"100644",type:"blob",sha}]}`（path 可带斜杠，嵌套目录自动建；建后 sha 与本地 `git rev-parse HEAD^{tree}` 对拍）；
  2. 孤儿根提交：`POST /git/commits {message, tree, parents: []}`；
  3. 换 main：`PATCH /git/refs/heads/main {sha, force:true}`；
  4. 重打 tags：轻量→PATCH ref；附注→`POST /git/tags {tag,message,object:<SHA 字符串!>,type:"commit",tagger}` 再 PATCH ref（`object` 必须 SHA 字符串，传对象 422）；
  5. Releases：`PATCH /releases/{id} {target_commitish}`；新建 `POST /releases`；每步 gh api 回读计数（tags/releases/资产）。
- `gh api` 偶发 `TLS handshake timeout` → 重试 3–5 次（幂等 GET/PATCH）。
- Windows 调 `subprocess` 读 git 中文输出要 `encoding='utf-8'`（默认 GBK 会挂）。
