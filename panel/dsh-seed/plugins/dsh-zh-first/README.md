# @local/dsh-zh-first — 中文优先插件（DSH Host-only，零 preset 复制）

用 DSH 公开的 `ctx.systemPrompt.section()` 注册**唯一名** section `local:zh-first`（order 1），
让中文规则对**所有 preset**（standard/chat/minimal/ptc/cordis/ppt-master）生效；
不再整份复制 `preset-standard`（旧 `@local/dsh-zh-persona-preset` 退场）。
设计说明见 docs/DETAIL.md。

## 机制（为什么这样生效）

- `dsh-system-prompt` 的 section **按 name 匹配**：同名才覆盖（近层胜），**不同名天然并存**。
  旧方案注册 `deployment:persona-prefix` 会被各 preset 的 `persona` 行（preset 层同名 section）覆盖；
  本插件用唯一名 `local:zh-first`，任何 preset 都没有同名 section ⇒ 全局层生效。
- order=1 紧跟 persona prefix（order 0），位于所有首方 tool guidance 之前 ⇒ 等效「首要规则」，不冒充 persona。
- 不依赖 `agent-instructions`/`tool-skill`，故含 chat/minimal 在内全部 preset 生效（chat/minimal 看不到 skill 目录，但看得到本 section）。
- 第二道保险：随包 `AGENTS.template.md`（规则文本＋`<!-- managed-by: sm75-seed zh-first; edit with care -->`），
  由 seed 在 `/dsh/home/AGENTS.md` 不存在时写入（0600/uid 1000；已存在且不同则保留用户文件）。

## 配置（设置页插件行，volatile 可热更）

| 字段 | 默认 | 作用 | 原理 | 代价 | 回退 |
|---|---|---|---|---|---|
| `rule` | 内置中文优先规则句（见 `DEFAULT_RULE`） | 中文优先规则文本 | section `text` 为回调，每次 system prompt assemble 求值 → 改后下一次 assemble 生效 | 置空则 section 文本为空（用于负控/临时停用规则） | 改回默认句或禁用本插件行 |
| `order` | `1` | section 顺序号 | 紧跟 persona prefix（order 0） | apply 时读取（改动后需重载插件生效） | 改回 1 |

非默认值说明：`order` 设为 0 会与 persona prefix 同序（排序退化为注册序，不推荐）；`rule` 置空＝规则文本为空（负控用）。

## 兼容与降级（DSH 0.3.0-rc.4）

- `inject = ['systemPrompt']`：缺服务 → Cordis 置 inactive；`apply` 内再探测 `typeof systemPrompt.section === 'function'`，
  缺失只记警告返回；`section()` 抛错被 try/catch 捕获只记警告（此时仅依赖 AGENTS.md 兜底）。
- schemastery：优先动态 `import('@deepseek-ai/schemastery')`（安装作用域 peer，`~3.20.1`）；不可解析时退化本地最小等价
  schema（`Config({})` 默认值与 volatile 读取仍可用），保证零载体单测与降级不抛。
- 无事件、无工具、无 slot、无网络、无工作区路径依赖。

## 文件

- `package.json`：`@local/dsh-zh-first@1.0.0`；`engines.dsh ^0.3.0-rc.4`；peer `@deepseek-ai/dsh-tools` `0.3.0-rc.4`＋`@deepseek-ai/schemastery` `~3.20.1`（均 optional）；`dependencies` 空；`dsh.manifestVersion=1`＋`dsh.bundle.patch`。
- `cordis.patch.yml`：仅 `- insert:` 一行（`id: zh-first`／`name: '@local/dsh-zh-first'`／`config: {}`），不覆写任何 shipped row。
- `index.js`：Host 入口（`name`/`inject`/`DEFAULT_RULE`/`Config`/`apply`＋`readVolatile`/`SECTION_NAME`）。
- `AGENTS.template.md`、`locale/{zh,en}.json`、`docs/DETAIL.md`、`icon.svg`、`NOTICE`。

## 与旧 `@local/dsh-zh-persona-preset` 的关系

- 旧包（整份复制 `preset-standard` 覆写）标 deprecated、不进 seed；本包取代其职责，零 preset 复制。
