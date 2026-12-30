# SM75 DSH 预置插件清单、权限模型与升级/回退（v1）

> 适用：`docker/gpustack/panel/dsh-seed/`（镜像内 `/opt/sm75-workbench/dsh-seed/`，由 `Dockerfile.sm75-panel` 的 `COPY panel/ /opt/sm75-workbench/` 装入）。
> 与 `README-插件配置.md` 分工：旧文讲「实例地址/凭据怎么填」，本文讲「预置了什么、以什么身份跑、怎么升级/回退」。
> 升级/改版后请以源码实读为准并同步更新本文。

---

## 一、预置清单

### 1.1 8 枚本地插件（`LOCAL_PLUGINS`，`console/dsh-seed.mjs`）

seed 安装循环（`console/dsh-seed.mjs`）对每个条目：

1. 读 `seedRoot/plugins/<dir>/package.json` 作「期望清单」；
2. `standardProblem()` 判 6 项：`dependencies[<name>]` 存在且非 `link:`、`node_modules/<name>` 为实体目录、已装版本＝期望版本、`engines.dsh` 一致、`peerDependencies['@deepseek-ai/dsh-tools']` 一致、`dsh.profile.bundles` 含其名、`pnpm-lock.yaml` 含其名；
3. 任一项不过 → 取 `plugins-pkg/<dir>-<version>.tgz` → `dsh plugin --profile web add <tgz>`：
   - 入口 `DSH_BIN=/opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js`；
   - 以 `uid/gid=1000` 运行、`HOME=work`、`DSH_HOME=home`、PATH 前置 `/opt/harness/node_modules/.bin`，超时 180s；
4. 装后再断言一次 `standardProblem()===null`，不符即抛错（由上层捕获为 `seedWarning`，不阻塞引擎——见 §1.4）。

| # | seed 目录 `plugins/<dir>` | 包名（`package.json.name`） | 版本 | 安装包（`plugins-pkg/`） | 用途（`package.json` description） | 入口（`exports`/`main`） | 配置要点 / 是否需实例地址或凭据 |
|---|---|---|---|---|---|---|---|
| 1 | `dsh-firecrawl` | `@local/dsh-firecrawl` | `1.3.0` | `dsh-firecrawl-1.3.0.tgz`（旧 `1.2.0` 留档） | Firecrawl provider：web search 工具 + `web_search` provider、页面抓取、站点爬取、URL 映射 | `index.js`（`.`）、`client.js`（`./client`） | **需实例地址**：`FIRECRAWL_URL`，可选 `FIRECRAWL_API_KEY`；row config `apiUrl`/`apiKey` 优先（apiKey 非空才带 `Authorization: Bearer`）；`cordis.patch.yml` 仅设 `timeout: 30000`/`crawlTimeout: 120000`，并把内置 `web` row 固定为 `searchProvider: firecrawl`、`fetchProvider: http` |
| 2 | `dsh-mineru` | `@local/dsh-mineru` | `1.1.0` | `dsh-mineru-1.1.0.tgz`（旧 `1.0.0` 留档） | MinerU 文档解析工具（上传/解析/取结果） | `index.js`（`.`）、`client.js`（`./client`） | **需实例地址**：`MINERU_URL`；row config `apiUrl` 优先；`outputDir` 缺省 `join(tmpdir(),'mineru-results')`；`cordis.patch.yml` 设 `timeout: 600000`/`requestTimeout: 60000`。**当前插件不发 Authorization / 无 apiKey 字段**——白名单里的 `MINERU_API_KEY` 为透传预留 |
| 3 | `dsh-lo26` | `@local/dsh-lo26` | `1.1.1` | `dsh-lo26-1.1.1.tgz`（旧 `1.0.0`/`1.0.1`/`1.1.0` 留档） | LibreOffice 26 完整 CLI + UNO/Python 自动化：多格式导出过滤器、PDF 过滤选项、可信 UNO 脚本 | `index.js`（`.`）、`lib/`（`probe.js`/`uno.js`/`runner.js`/`compat.js`/`formats.js`/`tmpdir.js`） | **开箱即用**：LO 26 独立安装在镜像 `/opt/libreoffice26.8`（`soffice` 不在默认 PATH）；`cordis.patch.yml` `config: {}`（路径由代码常量/env 提供） |
| 4 | `dsh-gsd` | `@local/dsh-gsd` | `1.0.0` | `dsh-gsd-1.0.0.tgz` | GSD Core 1.26.0（MIT）：`gsd_run`/`gsd_status` 工具 + 73 个 `gsd-*` 技能 provider | `index.js`（`.`）、`lib/{compat,engine,skills}.js`、`gsd-core/` | **开箱即用**：引擎随包（`gsd-core/.gsd-runtime=dsh`）；`cordis.patch.yml` `config: {}` |
| 5 | `ipsenav-browser` | **`dsh-plugin-ipsenav-browser`**（npm 包名，无 `@local` 前缀；`dir` 名≠包名） | `0.13.0` | `ipsenav-browser-0.13.0.tgz`（另附依赖 `ipsenav-browser-core-0.24.0.tgz`） | 驱动真实 Chromium（Linux x64 另有 Firefox）的浏览器自动化：observe/click/fill/screenshot/record 等 | `index.js`（`.`）、`client.js`（`./client`）、`assets/*`（包体在镜像 `/opt/ipsenav/app/node_modules`；`plugins/ipsenav-browser/` 本树只有 `package.json` 期望清单） | **开箱即用**：Chromium 随镜像 `/opt/ipsenav/chromium/chrome-linux64/chrome`，`ENV IPSENAV_CHROME=…`，经 `IPSENAV_*` 整前缀透传给 DSH。**注意**：`dsh plugin add` 时 pnpm 需联网解析 `ipsenav-browser-core`+3 依赖（纯离线需 `--offline`＋预热 pnpm store，本层未做） |
| 6 | `dsh-ppt-master` | `@local/dsh-ppt-master` | `1.4.1-local.2` | `dsh-ppt-master-1.4.1-local.2.tgz` | PPT Master 本地 fork（适配 DSH 0.3.0-rc.4）：注册 `ppt-master` skill provider＋`ppt_master_env` 工具＋`preset-ppt-master` agent preset；内置 upstream 与 bundled-skills | `main: lib/index.js`；`exports`：`.`→`lib/index.js`、`./client`→`lib/client.js`、`./preset`→`lib/preset.js` | **开箱即用**：Python 依赖走镜像 `/opt/sm75-workbench/dsh-runtime/venv` 并前置到 harness PATH。**`preset-ppt-master` 块是生成物**：`dsh-seed/tools/sync-ppt-preset.mjs --check` 在镜像构建期为漂移门（`SYNC_PPT_PRESET_OK`/`PRESET_DRIFT_CHECK_OK`）；升级 DSH 后用 `--write` 重生成，勿手改（见 §3.3） |
| 7 | `dsh-sm75-debug` | `@local/dsh-sm75-debug` | `1.0.0` | `dsh-sm75-debug-1.0.0.tgz` | SM75 GPU 调试手册 skill：host-only skill provider（rank 600）交付 `gpu-debug-playbook`（GPU/vLLM/GPUStack 判据手册） | `index.js`（`.`） | **开箱即用**：纯文本资产（`plugins/dsh-sm75-debug/skills/gpu-debug-playbook/` 共 21 文件，镜像断言 `THREE_PLUGIN_SEED_OK`）；`cordis.patch.yml` 仅插入 `sm75-debug-skill` 行 |
| 8 | `dsh-zh-first` | `@local/dsh-zh-first` | `1.0.0` | `dsh-zh-first-1.0.0.tgz` | 中文优先规则：host-only `systemPrompt` section（唯一名 `local:zh-first`，order 1，紧跟 persona prefix）；另把 `AGENTS.template.md` 种到 `$DSH_HOME/AGENTS.md`（第二道保险） | `index.js`（`.`；`inject=['systemPrompt']`） | **开箱即用**：无实例配置；`AGENTS.md` no-clobber（见 §2.4/§3.1）；模板含 `managed-by: sm75-seed zh-first` |

说明：

- 上述 8 枚为**默认安装**清单（`LOCAL_PLUGINS`）；另在 `dsh-seed/plugins-pkg/community/` 离线固化 **7 件社区可选插件（默认 off，不随 seed 安装）**——见 §四。
- `plugins/` 下另有 `skills/mineru-local-api`，只在**旧 SearXNG 分支**被拷到工作区 `.dsh/skills/mineru-local-api`；当前 seed 树无 `plugins/dsh-web-search-searxng`，该分支不执行。
- `ipsenav-browser` 是唯一「包名无 `@local` 前缀」的条目。
- 版本一致性由 `Dockerfile.sm75-panel` 的 `PLUGIN_VERSION_OK` 8 枚版本断言与 `plugins-pkg/SHA256SUMS` 14 行校验构建期强制。

### 1.2 默认启用的 DSH bundle（`DEFAULT_BUNDLES`，9 项）

`@deepseek-ai/dsh-experimental-auto-review`、`@deepseek-ai/dsh-experimental-plugin-market-bundle`、`@deepseek-ai/dsh-experimental-inspector-profile`、`@deepseek-ai/dsh-client-ui-connectors`、`@deepseek-ai/dsh-timeline`、`@deepseek-ai/dsh-experimental-terminal-bundle`、`@deepseek-ai/dsh-experimental-voice-input-bundle`、`@deepseek-ai/dsh-read-aloud-bundle`、`@deepseek-ai/dsh-experimental-forge-bundle`。

应用方式：只把**缺失**的项追加到 `profiles/web/package.json` 的 `dsh.profile.bundles`，已存在的保留不动。

### 1.3 默认 patch 块与插件市场索引

- `DEFAULT_PATCH_BLOCKS` 2 项：`subagent` → `maxActiveSubagents: 3`；`ui-sidebar-documentpreview` → `newFilePreview: true`。只对 `profiles/web/cordis.patch.yml` 中**缺该 id 的条目**追加。
- 插件市场 bundle：`PLUGIN_MARKET_BUNDLE='@deepseek-ai/dsh-experimental-plugin-market-bundle'`；`dsh.profile.bundles` 缺失才追加。
- 插件市场索引源：`cordis.patch.yml` 无 `plugin-market` 条目才追加默认块——默认索引 `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`、`fetchTimeoutMs` 默认 `60000`。可用 env 覆盖：
  - `SM75_PLUGIN_INDEXES`：逗号分隔，逐项须匹配 `^https?://`，去重；全部非法/未设 → 用默认索引；
  - `SM75_PLUGIN_INDEX_FETCH_TIMEOUT_MS`：十进制整数且 ≥1，否则默认 60000。
  - 注意：`SM75_PLUGIN_INDEXES`/`SM75_PLUGIN_INDEX_FETCH_TIMEOUT_MS` 由**面板进程 env** 读取（seed 在 console 侧执行），不是 DSH 子进程环境，不在 `harnessChildEnv` 白名单内。

### 1.4 执行时机与失败语义（不阻塞引擎）

- `seedDshPlugins()` 在 `Standalone.startHarness()` 内、生成 DSH 配置/拉起 DSH 之前调用；即每次 `POST /api/harness/start` 或工作台按需拉起（`HarnessLifecycle.ensure`）时执行。容器 entrypoint（`panel-entrypoint.sh`）启动时**不**执行 seed。
- 失败时：`this.seedWarning = '本地插件播种/标准安装失败（…）：' + error.message`＋ `console.error('[sm75-seed] …')`，DSH 继续启动；`/api/harness/start` 响应带 `seedWarning`，`status()` 同带。
- `seedDshPlugins` 内的 pluginMarket/defaults/userAssets 三段各自 try/catch 隔离。
- 返回值：`{seeded, installed[], skipped[], backups[], pluginMarket, defaults, userAssets}`。

---


### 1.5 PTC 无参工具调用约定、PPT Master 默认解释器与 lo26 临时目录

- **PTC binding 报错 `binding arguments must be lossless JSON`（GSD `gsd_status` / Ipsenav `ipsenav_state`）＝调用方式问题，非插件缺陷**：harness `@deepseek-ai/dsh-ptc-runtime-node/lib/process.js` 的 `makeNamespaces` 把每个工具绑定为单参数 `value: async (args) => …`，先 `snapshotPtcJsonValue(args)`；`undefined` 不是 lossless JSON → 抛出该错。模型在 `run_code` 里写 `await tools.gsd_status()` 时实参缺失→`args=undefined`；写 `await tools.gsd_status({})` 时 `{}` 是合法 lossless JSON→正常。
- **正确调用**：`await tools.gsd_status({})`、`await tools.ipsenav_state({})`（所有工具在 PTC `run_code` 中一律传对象实参，无参工具也传 `{}`）。构建期另有一层兜底：`console/patch-ptc-args.mjs` 把 harness 的 `dsh-ptc-runtime-node/lib/{process.js,persistent-process.js}` 两处 wrapper 改为 `value: async (args = {}) => {`——**仅**把 `undefined` 归一为 `{}`（`null`/`NaN`/函数/Date/循环引用等仍走原校验）；幂等；host 侧 `index.js` 不改；构建期断言 `PTC_ARG_NORMALIZE_OK`。
- **PPT Master 默认解释器（`seedPptMasterPython`，`console/dsh-seed.mjs`）**：默认 `/opt/sm75-workbench/dsh-runtime/venv/bin/python3`；`SM75_PPT_MASTER_PYTHON` 可覆盖（`off` 禁用）；候选不存在则不写。四档语义（先 marker）：①marker `profiles/web/.sm75-ppt-python-v1` 存在→`skipped(marker)`（删行后不回填＝可回退；删 marker 可重新启用）；②无 `ppt-master` 行→追加 `- id: ppt-master` 块＋marker；③已有行 `python` 非空→`existing-entry` 不覆盖、不写 marker、逐字节保留；④已有行 `python` 为空/缺键→块内最小补全（`filled-empty`；支持 flow `config: { python: "", ... }` 与 block `config:`；只替换空值或插入 `python: "…"`，其余字节不变；异常形状 `unsupported-shape` 跳过 warning）；成功后写 marker。
- **lo26 1.1.1 临时目录隔离（`lib/tmpdir.js`）**：默认 `profileRoot = <os.tmpdir()>/dsh-lo26-<uid>`（按 uid 隔离；不再是共享固定 `/tmp/dsh-lo26`）；`makeTempDir` 候选顺序＝显式非空 `profileRoot` → 默认 uid 目录 → `<home>/.cache/dsh-lo26-<uid>` → `os.tmpdir()`，逐级 mkdir/access/mkdtemp/chmod 0700；`lo26_probe`/`lo26_export` runner/`lo26_uno`/`lo26_doc_info` 统一走该 helper；构建期 `node --test` 后清理 `/tmp/dsh-lo26*` 并断言无残留（`TMP_LO26_CLEAN_OK`）。

## 二、权限模型

### 2.1 运行身份与目录

| 项 | 事实 |
|---|---|
| DSH 运行身份 | `uid=1000`、`gid=1000`、`cwd=/dsh/workspace`（`work`）；`launchHarness` 传 `{uid:1000, gid:1000, cwd, env: childEnv}`，`launch` 的 `spawn` 用 `...identity` 覆写 |
| 禁止 root 回退 | spawn EPERM 时抛出明确错误「DSH 无法切换到 UID/GID 1000…禁止以 root 回退启动」 |
| 基础镜像与 `node` 用户 | `FROM docker.m.daocloud.io/library/node:24-bookworm-slim`（自带 uid/gid 1000 的 `node` 用户） |
| 面板进程本身 | root 运行 `node /opt/sm75-workbench/console/server.mjs`（`exec` 直启） |
| 目录布局 | `home=/dsh/home`（`DSH_HOME`；根 `SM75_DSH_ROOT` 默认 `/dsh`）、`work=/dsh/workspace`（`HOME`）；两者 `chown 1000:1000`＋`chmod 0700`，`dshHome` `chmod 0755` |
| `profiles` 属主修复 | `/dsh/home/profiles` 若为 root 属主 755（旧卷）→ 仅当 `st.uid===0` 非递归 `chown 1000:1000`＋`chmod 755`（幂等） |
| 文件写入 | `writeHarnessFile`：同目录临时文件 `wx` 0600 → `writeFileSync` → `fchownSync(fd,1000,1000)` → `renameSync` 原子替换；失败清理临时件 |
| `TOOL_UID` | `1000`（seed 侧统一常量） |

### 2.2 pnpm 与 Node/DSH 二进制路径

- `DSH_BIN = /opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js`：`dsh plugin add` 用 `process.execPath`（镜像内 `/usr/local/bin/node`）直跑该 JS。
- `PNPM_BIN_DIR = /opt/harness/node_modules/.bin`；`withPnpmPath(env)` 把该目录前置到 PATH（已前置则不动）。
- `dsh plugin add` 与 `installProfile`（`pnpm install --prefer-offline --ignore-scripts`）都以 `withPnpmPath` 的 PATH 运行、`uid/gid=1000`、`HOME=work`；超时 180s。
- DSH 子进程 PATH 额外前置镜像内 Python runtime venv：`/opt/sm75-workbench/dsh-runtime/venv/bin`；`DSH_INSTALL_DIR=/opt/harness`。

### 2.3 子进程 env 白名单（`harnessChildEnv`，逐键）

`console/standalone.mjs` 的 `harnessChildEnv(env, source=process.env)`：

- 起点＝显式 `dshEnv`（`{...env}`）；
- 从 `source` 只把下列 **11 个具名键**（值为 `undefined` 或 `dshEnv` 已显式给出时跳过）补进：
  `PATH`、`LANG`、`LC_ALL`、`TZ`、`NODE_EXTRA_CA_CERTS`、`SEARXNG_URL`、`SEARXNG_BASE_URL`、`FIRECRAWL_URL`、`FIRECRAWL_API_KEY`、`MINERU_URL`、`MINERU_API_KEY`；
- 整前缀透传：所有 `IPSENAV_*`，如镜像 `ENV IPSENAV_CHROME=/opt/ipsenav/chromium/chrome-linux64/chrome`。

显式 `dshEnv`（每次拉起 DSH 现构）：

| 键 | 值 / 来源 |
|---|---|
| `DSH_HOME` | `home`（`/dsh/home`） |
| `HOME` | `work`（`/dsh/workspace`） |
| `DSH_INSTALL_DIR` | `/opt/harness` |
| `PATH` | 前置 runtime venv bin 的 PATH |
| `DSH_TELEMETRY_DISABLED` | `1` |
| `SM75_ENGINE_KEY` | `this.harnessEngineKey()`（默认卡 `apiKey` 优先，无卡/无 key 回退 `engineKey()`；不打印/不进日志） |
| `SM75_WORKBENCH_CONTROL_KEY` | `randomUUID()`（每次启动随机；`/sm75/*` 控制路由校验用） |
| `CUDA_VISIBLE_DEVICES` | `""`（不让 DSH 占 GPU） |

**不透传**：容器 `process.env` 的其余一切，包括面板/管理面凭据与 `SM75_*` 家族（如 `SM75_CONSOLE_*`、`SM75_GPUSTACK_API_URL/KEY`、`SM75_PROBE_TOKEN`、`SM75_BENCH_VERIFIER_KEY`、面板 key 等）。原因：DSH 能执行用户工具，不能持有面板/管理凭据；子进程只拿显式 `dshEnv`＋白名单。落地点：`launchHarness` 把 `env: childEnv` 放进 `identity`，`spawn` 中 `...identity` 覆盖掉 `env: {...process.env, ...env}`；**例外说明**：`SM75_ENGINE_KEY` 与 `SM75_WORKBENCH_CONTROL_KEY` 是面板主动放进 `dshEnv` 的两把（前者＝模型默认卡 key，DSH 调模型必需；后者＝本轮随机控制键），并非从 `process.env` 透传。

> 补充：旧 `README-插件配置.md` 的「上表四个键」按本函数实际是 6 个模型/搜索键（含 `SEARXNG_URL`/`SEARXNG_BASE_URL`，以及当前 dsh-mineru 1.1.0 并未消费的 `MINERU_API_KEY`），已同步更正。

### 2.4 seed 文件属主与备份后缀

- 属主：seed 写入/复制的文件均 `chown 1000:1000`——`copyTreeNoClobber`（含目录递归 `chownSync`）、`writeHarnessFile`；`dsh plugin add` 以 `uid/gid 1000` 落盘 profile 包。
- 备份后缀：`LEGACY_BACKUP_SUFFIX = '.bak-20261223-rc4'`；旧 workspace 副本 `work/<dir>` 仅 rename 为 `<dir>.bak-20261223-rc4`；若备份目标已存在则抛错不覆盖。
- `AGENTS.md`：`$DSH_HOME/AGENTS.md` 经 `writeHarnessFile` 写（0600/1000），no-clobber 规则见 §3.1。

### 2.5 插件配置优先级（row config > env）

| 插件 | row config 字段 | env 回退 | 缺省 |
|---|---|---|---|
| `dsh-firecrawl` | `apiUrl`、`apiKey`（`apiUrl` 规范化须 http/https） | `FIRECRAWL_URL`、`FIRECRAWL_API_KEY` | `apiUrl:''`、`apiKey:''`（apiKey 空则不发 Authorization） |
| `dsh-mineru` | `apiUrl`、`outputDir` | `MINERU_URL` | `apiUrl:undefined`；`outputDir`＝`<tmpdir>/mineru-results` |

- 组合 compose 的面板 env 默认：`FIRECRAWL_URL=${FIRECRAWL_URL:-http://firecrawl-api:3002}`、`FIRECRAWL_API_KEY` 空、`MINERU_URL` 空、`MINERU_API_KEY` 空、`SEARXNG_URL` 不设（见 `docker-compose.stack.yml` 与 `README-stack.md`）。
- 两插件 `cordis.patch.yml` 刻意不写 `apiUrl`/`apiKey`/`baseUrl`，让部署方从 env 或插件配置页注入；`dsh-firecrawl` 的 patch 另固定 `web` row。

---

## 三、升级 / 回退

### 3.1 幂等机制、标记与默认项一次性

| 对象 | 机制 |
|---|---|
| 8 枚本地插件 | `standardProblem()===null` → `skipped` 跳过；任一不过 → `dsh plugin add` 重装 → 再断言 |
| PPT Master 默认 Python | 四档（marker/追加/非空不覆盖/空值补全）；marker `profiles/web/.sm75-ppt-python-v1`；env `SM75_PPT_MASTER_PYTHON` 覆盖/`off` 禁用；删行后 marker 防回填 | `console/dsh-seed.mjs:seedPptMasterPython` |
| 9 项默认 bundle＋2 项默认 patch | **一次性**：marker `profiles/web/.sm75-defaults-v1`（`DEFAULTS_VERSION=1`）；存在即整体 `skipped`；写入内容 `{version:1, bundles:[9], patch:[id1,id2]}`；写失败不写 marker，下次重试 |
| 插件市场 bundle / 索引行 | 缺才补（bundle 缺失才 push；`cordis.patch.yml` 无 `plugin-market` 条目才追加）；已有内容逐字节保留 |
| `$DSH_HOME/AGENTS.md` | no-clobber：缺失→写（`written`）；与模板相同→`skipped`；不同→`kept`（保留用户修改，不覆盖） |
| 旧 workspace 插件副本 | 存在即 rename 备份（`.bak-20261223-rc4`），不删；备份名冲突抛错 |
| 旧 `link:` 安装 | `standardProblem` 判 `dependencies` 为 `link:` → 重装标准包 |
| 旧 SearXNG 载体 | 仅当 seed 树含 `plugins/dsh-web-search-searxng` 才走 legacy 分支；当前树已移除→不执行；新卷模板 `profile-web/package.json` 仍带该名，但会被过滤掉 |

> 注意：默认项只生效一次（marker 存在即跳过）。用户在 UI 里关掉的默认开关或手改的 `cordis.patch.yml` 不会被 seed 回填；要让默认项重新生效需删除 `.sm75-defaults-v1` 后重启 harness（但已存在的条目仍不会被覆盖）。

### 3.2 加 / 删 / 升级一个预置本地插件（标准路径）

**加新插件**
1. 产出标准包 tgz（`dsh plugin add` 可装形态），放 `dsh-seed/plugins-pkg/<dir>-<version>.tgz`；
2. `dsh-seed/plugins/<dir>/package.json` 放期望清单（`name`/`version`/`engines.dsh`/`peerDependencies`）；
3. `console/dsh-seed.mjs` 的 `LOCAL_PLUGINS` 加一行（`{name, dir}`）；
4. 更新 `dsh-seed/plugins-pkg/SHA256SUMS`（当前 14 行；构建期 `cd plugins-pkg && sha256sum -c SHA256SUMS`）；
5. 同步 `Dockerfile.sm75-panel`：SHAS 新增件、`PLUGIN_VERSION_OK` 版本断言、必要的 `node --check`/镜像结构断言，然后重建镜像。
6. 非 `@local` 的 npm 包（如 `dsh-plugin-ipsenav-browser`）安装时 pnpm 需联网解析其依赖。

**升级插件（版本迭代）**
- 改 `dsh-seed/plugins/<dir>/package.json` 的 `version`（及必要的 `engines.dsh`/peer）＋把新 `<dir>-<newver>.tgz` 放进 `plugins-pkg/`（旧 tgz 留档作回退面；seed 仅按 `expected.version` 选 tgz）；
- 既有卷下次 harness 启动时：`standardProblem` 报「版本不一致（装 X，seed Y）」→ 自动 `dsh plugin add` 新包 → 再断言；
- 同步 `SHA256SUMS` 与 Dockerfile 断言后重建镜像。

**删插件**
- 从 `LOCAL_PLUGINS` 删除对应行，并清理 `plugins/<dir>/`、`plugins-pkg/<tgz>`、`SHA256SUMS` 与 Dockerfile 断言；
- **重要**：seed 只遍历 `LOCAL_PLUGINS` 做「缺则装/旧则升级」，**不会卸载**既有卷 profile 里已装的包。既有卷要真正移除需用 DSH 插件管理器的标准移除命令（`dsh plugin --profile web remove <name>`；本仓构建期仅实证过 `add` 形态，`remove` 未经构建期断言）或手工改 `profiles/web/package.json` 后执行 `pnpm install` 并重启 harness。

### 3.3 升级 DSH runtime（`/opt/harness`）与配套重生成

- 安装根：`/opt/harness`（`DSH_BIN`；`DSH_INSTALL_DIR`）。镜像内版本构建期断言：`@deepseek-ai/dsh` `0.3.0-rc.4`、`libreoffice-kit` `0.2.5` / `-linux-x64-glibc` `0.2.4`。
- 来源：构建上下文 `harness/`（`COPY harness /opt/harness`）。**源树 `harness/package.json` 只是占位旧版本**，不是镜像版本依据；升级时须替换构建机 `harness/` 暂存内容并同步 `Dockerfile.sm75-panel` 断言。
- DSH 升级后必须做：
  1. 重跑 `node dsh-seed/tools/sync-ppt-preset.mjs --check`（默认读 `$DSH_INSTALL_DIR/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml` 与 `../plugins/dsh-ppt-master/cordis.patch.yml`；用法见脚本头注 `--check/--write/--refresh-bundled`）；若 shipped `standard` preset 有变 → `--write` 重生成 `preset-ppt-master` 块（勿手改）并升插件版本；
  2. 核对 shipped `cordis.patch.yml` 仍含 `id: ui-sidebar-browser`（面板覆盖层 `harnessPatch` 的 row id；`UI_SIDEBAR_BROWSER_ROW_OK`）；
  3. 重跑 `SYNC_PPT_PRESET_OK`/`PRESET_DRIFT_CHECK_OK` 与 `PLUGIN_VERSION_OK`。
- 离线包位置：`dsh-seed/plugins-pkg/*.tgz`（14 个，含历史旧版；`SHA256SUMS` 同目录）→ 镜像内 `/opt/sm75-workbench/dsh-seed/plugins-pkg/`。

### 3.4 失败/降级与可观测

- 顶层：`startHarness` 捕获 seed 异常 → `seedWarning`＋`[sm75-seed]` 错误日志，DSH 照常启动；`/api/harness/start` 响应带 `seedWarning`；`status().seedWarning`。
- 分段隔离：pluginMarket、defaults、userAssets 各自 try/catch，失败只进 `warnings`，不互相影响。
- 插件安装断言失败会抛错（被顶层捕获为 `seedWarning`），当次跳过该插件后续项。

### 3.5 回退面

- **镜像 tag**：`sm75-panel:vN` 每次构建新 tag，旧 tag 全留不覆盖 → 回退＝改回旧 tag 重新部署（部署/回退口径见 `README-stack.md`）。
- **数据卷**：seed 会改写 `/dsh/home/profiles/web/` 下 `package.json`、`pnpm-lock.yaml`、`node_modules/`、`cordis.patch.yml`，以及写入 `$DSH_HOME/AGENTS.md` 与 marker `.sm75-defaults-v1`。**回退镜像不会自动还原这些已写入内容**（seed 幂等只增/只升级不删）。回退前建议备份 `/dsh/home/profiles/web/` 与 `/dsh/home/AGENTS.md`；要恢复默认项可删 `profiles/web/.sm75-defaults-v1` 后重启 harness（只补缺失条目，不覆盖已有），或恢复备份。
- **旧工作区副本**：`/dsh/workspace/<dir>.bak-20261223-rc4` 原样保留，可手工回拷。
- **旧 SearXNG**：当前 seed 树无载体，无对应回退面（历史卷里的旧实体仍在原处）。
- **旧插件 tgz**：`plugins-pkg/` 保留历史版本（`dsh-firecrawl-1.2.0`、`dsh-mineru-1.0.0`、`dsh-lo26-1.0.0/1.0.1/1.1.0`），配合回退镜像使用。

---

## 四、社区可选插件（A 档 7 件，默认 off）

> **默认 off 声明**：这 7 件**不在 `LOCAL_PLUGINS`**（仍 8 枚）、**不在 `DEFAULT_BUNDLES`**（仍 9 项）；`seedDshPlugins` 只遍历 `LOCAL_PLUGINS`，**不会**安装它们；镜像只把 tgz 离线固化在 `/opt/sm75-workbench/dsh-seed/plugins-pkg/community/`，只有用户主动执行 `dsh plugin add`（或插件管理器）时才进入 profile。原 `plugins-pkg/SHA256SUMS`（13 行）未动；社区件用独立清单 `community/SHA256SUMS-community-v1.txt`（7 行）＋`community/manifest-v1.json`（7 项）。

### 4.1 7 件清单（tgz 与 `manifest-v1.json` 逐项实读）

| # | 包名@版本 | tgz（`plugins-pkg/community/`） | 许可（package.json `license`；包内 `package/LICENSE` 在） | 用途（`description` 实读） | 来源 URL | 依赖实读（`dependencies` / peer / 安装类 scripts） |
|---|---|---|---|---|---|---|
| 1 | `dsh-notify-me@1.28.19` | `dsh-notify-me-1.28.19.tgz` | MIT | 离开 DSH 页面也能收到提醒：需操作/后台回复完成时发系统通知、标题标记与提示音，支持审批快捷裁决与外部推送（Web/桌面） | https://www.npmjs.com/package/dsh-notify-me ・ https://github.com/chromoany/dsh-notify-me | `dependencies: {}`；peer 1（`@deepseek-ai/dsh-client-locale`）；无 install/postinstall；`engines` 仅 `node>=18`（**无 `engines.dsh`**） |
| 2 | `dsh-manage-session@2.1.76` | `dsh-manage-session-2.1.76.tgz` | MIT | 会话控制台：活跃/已归档会话归档视图、按工作区搜索、恢复、删除进回收站（可还原）、周期压缩归档、四门会话体检 | https://www.npmjs.com/package/dsh-manage-session ・ https://github.com/drscrewdriver/dsh-manage-session | `dependencies: {}`；peer 7（全 `@deepseek-ai/*`）；无 install/postinstall；`engines.dsh >=0.1.0-rc.2 <0.5.0-0` |
| 3 | `@michengai/dsh-archive-manager@1.12.2` | `dsh-archive-manager-1.12.2.tgz` | Apache-2.0 | 归档、恢复、收藏和永久删除会话，并诊断损坏的会话日志 | https://www.npmjs.com/package/@michengai/dsh-archive-manager ・ https://github.com/MichengAI/dsh-archive-manager | `dependencies: {}`；peer 19（全 `@deepseek-ai/*`）；无 install/postinstall；`engines.dsh >=0.2.2-rc.1 <0.5.0-0` |
| 4 | `@nanmicoder/dsh-agent-teams@0.1.34` | `dsh-agent-teams-0.1.34.tgz` | MIT | AgentTeams for DSH：多智能体团队协作（captain/members/任务依赖/消息），Web GUI 树形监视器 | https://www.npmjs.com/package/@nanmicoder/dsh-agent-teams ・ https://github.com/NanmiCoder/dsh-agent-teams | `dependencies: {}`；peer 24（非 `@deepseek-ai`：`react ^18.2.0 \|\| ^19.0.0`）；无 install/postinstall；`bin: dsh-agent-teams-doctor`；`engines.dsh >=0.1.2-alpha.2` |
| 5 | `dsh-thinking-levels@4.17.27` | `dsh-thinking-levels-4.17.27.tgz` | MIT | 思考档位（`reasoning_effort`）控制：按工具轮自动调整、可选手动锁定、按工具计时遥测；可选「第三方接管」驱动 `dsh-llm-openai-completions` 传输 | https://www.npmjs.com/package/dsh-thinking-levels ・ https://github.com/drscrewdriver/dsh-thinking-levels | `dependencies`: `@deepseek-ai/schemastery ^3.18.4`、`zod ^4.4.3`（2）；peer 9（非 `@deepseek-ai`：`dsh-llm-openai-completions >=0.4.4`）；无 install/postinstall；`engines.dsh >=0.1.0-rc.8 <0.5.0-0` |
| 6 | `dsh-context@0.101.2` | `dsh-context-0.101.2.tgz` | Apache-2.0 | 上下文洞察与管理：context dashboard 与 context 命令（理解上下文构成与演化） | https://www.npmjs.com/package/dsh-context ・ https://github.com/bowenliang123/dsh-context | `dependencies`: `zod ^4.6.6`（1）；peer 6（非 `@deepseek-ai`：`react`、`react-dom` ^18.3.1\|\|^19.3.1）；scripts 含 `prepare=husky && bun run build`（**非 install/postinstall**）；`engines.dsh >=0.2.0-rc.2 \|\| >=0.2.1-rc.2 \|\| >=0.2.2-rc.1 \|\| >=0.3.0-rc.5 \|\| >=0.4.0-rc.1`（按 DSH 同款 `includePrerelease` 判含 0.3.0-rc.4） |
| 7 | `dsh-ppt@1.3.5` | `dsh-ppt-1.3.5.tgz` | MIT | 演示文稿插件：用 Markdown/Word/Excel/PDF/HTML 生成可编辑 PPTX 和离线放映网页（24 主题、逐页编辑、旧 PPTX 翻新、母版复用） | https://www.npmjs.com/package/dsh-ppt ・ https://github.com/STARDUSTLC666/dsh-ppt | `dependencies` 7：`@office-kit/pptx 0.21.0`、`@stardustlc/dsh-updates 0.2.13`、`csv-parse 6.1.0`、`fflate 0.8.3`、`jsep 1.4.0`、`latex-utensils 7.0.0`、`zod 4.6.6`；peer 1（`@deepseek-ai/libreoffice-kit`）；无 install/postinstall；`engines.dsh >=0.2.2-rc.3` |

（sha256 逐项见 `plugins-pkg/community/manifest-v1.json` 与 `SHA256SUMS-community-v1.txt`；两份双录一致由测试 `console/test/dsh-seed-community.test.mjs` 断言。）

### 4.2 启用方式（用户主动；默认不执行）

容器内以 DSH 运行身份（uid 1000）用 DSH 插件管理器把 tgz 装进 `web` profile（与 seed 对预置插件的安装同一路径）：

```bash
docker exec -u node -e DSH_HOME=/dsh/home -e HOME=/dsh/workspace \
  -e PATH=/opt/harness/node_modules/.bin:/usr/local/bin:/usr/bin:/bin \
  sm75-stack-sm75-panel-1 sh -c \
  'cd /dsh/home/profiles/web && dsh plugin --profile web add /opt/sm75-workbench/dsh-seed/plugins-pkg/community/<tgz 文件名>'
```

装完重启工作台使新插件行生效：`POST /console-api/harness/stop` → `POST /console-api/harness/start`（或面板「重启工作台」）。一次只装一个 tgz；`<tgz 文件名>` 取 §4.1 表。

**离线前提（逐包 `package.json` 实读；容器内逐件实测未做，如实记录）**：

- `dsh plugin add` 由 pnpm 安装，pnpm 会为**声明的 `dependencies`** 向 registry 解析/下载；镜像**未预置**这些第三方包，因此：
  - **无 `dependencies`（4 件）**：`dsh-notify-me`、`dsh-manage-session`、`@michengai/dsh-archive-manager`、`@nanmicoder/dsh-agent-teams`——tgz 内运行期依赖为空（纯自带代码；peer 多为 `@deepseek-ai/*`，由镜像 `/opt/harness` 提供，且 `profile-web/pnpm-workspace.yaml` 为 `autoInstallPeers: false`，peer 不自动安装）。是否仍需联网走通 pnpm 锁解析：**未实测**（请以容器内 `dsh plugin add` 输出为准）。
  - **有 `dependencies`（3 件）**：`dsh-thinking-levels`（2 个：`@deepseek-ai/schemastery`、`zod`）、`dsh-context`（1 个：`zod`）、`dsh-ppt`（7 个：见 §4.1）——**需联网 pnpm 可从 npm registry 下载这些依赖**（或为该 profile 预热 pnpm store / 配置内网镜像源）；离线（无外网）环境下这几件不能仅凭 tgz 独立装入。
- **非 `@deepseek-ai` peer**：`@nanmicoder/dsh-agent-teams`（`react`）、`dsh-context`（`react`/`react-dom`）、`dsh-thinking-levels`（`dsh-llm-openai-completions`，仅其可选「第三方接管」功能）；在 `autoInstallPeers: false` 下不自动安装，是否被工作台已有依赖满足**未逐件实测**。
- **安装类脚本**：仅 `dsh-context` 的 `scripts` 含 `prepare`（`husky && bun run build`；非 `install`/`postinstall`），其余 6 件无 install/preinstall/postinstall。
- `dsh-notify-me` 的 `engines` 只声明 `node>=18`（无 `engines.dsh`）——按 DSH 兼容判据由其 peer 约束判定。

### 4.3 禁用 / 回退

- 禁用/卸载：用 DSH 插件管理器标准移除（`dsh plugin --profile web remove <包名>`，同一 `DSH_HOME/HOME/PATH` 环境；本仓构建期仅实证过 `add`，`remove` 未在构建期断言）或在插件管理 UI 关闭/移除对应行，然后重启工作台；仅 UI 关闭插件行＝禁用不卸载。
- 回退到未装状态：从 `/dsh/home/profiles/web/package.json` 的 `dependencies`/`dsh.profile.bundles` 删该包条目、删 `node_modules/<包名>` 与 `pnpm-lock.yaml` 对应条目后 `pnpm install --prefer-offline --ignore-scripts`，或直接恢复 `/dsh/home/profiles/web` 事前备份。
- 镜像内社区 tgz 只读固化，不受运行时装/卸影响；回退镜像 tag 见 §3.5。

### 4.4 安全提示与许可来源

- **第三方社区代码**：这 7 件来自社区作者（MIT/Apache-2.0），**未逐行审计**；仅用户主动启用才装入 profile，默认 off 不随 seed 安装、不随镜像自动运行。
- **许可来源**：各包 `package.json` 的 `license` 字段（MIT：notify-me / manage-session / agent-teams / thinking-levels / ppt；Apache-2.0：archive-manager / context）＋包内 `package/LICENSE` 实读（7/7 含 `package/LICENSE`）。
- **来源**：npm registry `dist.tarball` 直下（已做 npm sha1/sha512 校验）；随仓 tgz 二次 sha256 对拍（`SHA256SUMS-community-v1.txt`＋`manifest-v1.json`）。
- **启用前建议**：确认可接受第三方代码风险；先用 `sha256sum -c SHA256SUMS-community-v1.txt` 校验镜像内 tgz；关注 `dsh plugin add` 的 pnpm 联网输出。
