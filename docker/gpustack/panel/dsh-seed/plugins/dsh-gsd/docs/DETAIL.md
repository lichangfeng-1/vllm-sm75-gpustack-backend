# DETAIL — @local/dsh-gsd 工程细节

## 1 引擎接触面与宿主身份链

- 唯一入口：`spawn(process.execPath, [<pluginRoot>/gsd-core/bin/gsd-tools.cjs, subcommand, ...args])`；
  不 import 引擎 JS API（CJS 大泥球、无稳定入口承诺）。
- 宿主解析链（源码证据，`gsd-core/bin/lib/runtime-slash.cjs`）：
  `env.GSD_RUNTIME > config.runtime > <engine root>/.gsd-runtime marker > 'claude'`（L115 marker 路径＝`join(__dirname,'..','..','.gsd-runtime')`，即 `gsd-core/.gsd-runtime`；注释 L2499/L3138）。
  本投影写 marker=`dsh`，且 `buildChildEnv` 刻意不透传 `GSD_RUNTIME`，让 marker 生效。
- 未登记宿主语义（`capability-registry.cjs` 19 宿主表无 dsh/qoder）：`dispatch-should-flatten` 等查询 fail-closed
  → inline、maxDepth 归零（gsd-tools.cjs L2510+ 注释「unknown runtime → inline」）。
- `runtime-identity` 为纯本地读（L6098 注释 #3146）→ `--network none` 可跑。
- 实测（本机 node v24.18，无 git/无 .planning 临时目录）：
  - `runtime-identity --raw` → `{"packageName":"@opengsd/gsd-core","version":"1.26.0"}`（exit 0）
  - `state --raw` → 默认值文本（不报错）；`progress --raw` → 空 phases JSON（不报错）
  - `config-get runtime --raw` → exit 1「No config.json found …」（中文失败头＋stderr 末 4KB，符合预期）
  - `skills-root dsh --raw` → exit 1「Unknown runtime "dsh" — must be a registered runtime id」（引擎防御性校验，非缺陷）
  - `getDirName('dsh')` 路径会抛 UnknownRuntimeError（`runtime-name-policy.cjs` assertKnownRuntime）——
    上述只读子命令实测未触达；若某子命令因此失败，走统一中文失败文案（v1 已知边界）。

## 2 DSH 宿主 API 依据（0.3.0-rc.4，镜像内只读实查）

- 工具：`defineTool`＋`ctx.tools.register`；`timeoutMs` 仅声明、注册表不强制（dsh-tools README L210）→ 工具体内部 spawn `timeout`＋看门狗双保险。
- host：`'independent'`（效果只依赖容器内文件系统）。
- 技能：`ctx.skills.registerProvider`；候选字段 `{name, description, invocation, source, provider, resourceBase, rank, locator}`；
  重名 rank 小者胜（dsh-skill src L86–87），BUNDLED_SKILL_RANK=600 → 默认同层；`modelInvocable:false` 不进模型目录（README L55–62）。
- 工作区：`exec.workspaceRoot → exec.cwd → workingDirectory.ensure(agent, signal)`（lo26 compat 同款三级解析）。
- 不依赖：`ctx.commands`（命令面不产生模型消息）、`dsh-agent-team`、hooks（宿主无事件总线，389 包清单无 hook 类包）。

## 3 投影与打包

- 投影脚本：`build-plugin-dsh.cjs`（从 GSD Core 投影生成；独立于其它宿主版本）。
  指纹（构建日志）：`GSD_SKILLS_PARSED=73`、`GSD_AGENTS_COPIED=36`、`GSD_CORE_FILES=729`、`ABS_PATH_SCAN=0`、
  `GENERIC_WINDOWS_EXAMPLE_PROSE=3 files`（上游注释里的通用示例 `C:\Users\John Smith` 类文案，非本机路径烘焙，不计死）。
- 扫描口径：本机特有标识符（用户主目录、宿主配置目录、盘符路径）命中必须=0。
- skills 正文零改写，仅 frontmatter 后追加固定「DSH 宿主说明」引用块（5 行，同一文本；含 `~/.claude/gsd-core → <engineRoot>` 映射指引与 `gsd_run` 工具调用指引）。
- agents 仅收 36 个非 `.compact.md` 角色卡。
- tgz：`plugins-pkg/dsh-gsd-1.0.0.tgz`（npm 风格 `package/` 前缀、mtime=0 确定性 gzip；脚本 `docker/gpustack/pack-dsh-seed-plugins.py`），
  `SHA256SUMS` 追加第 8 行，旧 7 行逐字节保留。

## 4 测试矩阵（console/test/dsh-gsd.test.mjs 对应）

| 组 | 断言 |
|---|---|
| 包契约 | manifest name/version/type/exports/files；engines.node>=24、dsh ^0.3.0-rc.4；peers 三项 optional（standardProblem 口径）；patch 仅 insert gsd 行 |
| 源码卫生 | 自研文件无 CRLF/凭据样式/内网 IP/盘符；index.js＋lib/*.js 无本机宿主路径 |
| engine | 白名单正则（合法/非法/超长）；deny 23 项逐个中文拒绝；args 条数/长度上限；cwd 绝对/`..` 逃逸/不存在三拒；env 白名单（伪造 token 键不透传、GSD_RUNTIME 被剔除）；真实 spawn runtime-identity→1.26.0；假引擎超时（signal kill 判定）；stdout 截断标记 |
| skills | provider 名 dsh-gsd；73 条零失败；name 文法/非空描述/无重名；core=20/all=73/none=0；get 含 DSH 宿主说明段；resourceBase/locator 指向磁盘 |
| 工具组装 | buildTools 两件；gsd_run 无工作区→中文；gsd_status 字段齐（engineVersion/runtimeMarker=dsh/node/peers/planningDetected/caps/denyCount） |
| seed 联动 | dsh-seed.mjs LOCAL_PLUGINS 含第四枚正则断言；tgz 存在且与 SHA256SUMS 行一致 |

## 5 体积与性能

- 解包 ≈19MB（引擎 729 文件 17MB＋skills 420KB＋agents 850KB＋杂件）；tgz ≈数 MB（代码/文本 gzip）。
- `runtime-identity` 引擎冷启动 ≈300ms（本机实测）；默认 timeout 120s 富余。
- 技能目录 token：name+description 粗测 core 档 ≈423、all 档 ≈1603（÷4 字符法；设计稿 3–5K 为含格式化上界，实测更低）。

## 6 回退面

- DSH 插件页关闭 gsd 行（cordis.patch 不删 bundle 行亦可 config 关）→ 工具/provider 全部消失；引擎子进程无常驻。
- seed 幂等：standardProblem 达标即 skip；tgz/SHA256SUMS 旧行保留。
