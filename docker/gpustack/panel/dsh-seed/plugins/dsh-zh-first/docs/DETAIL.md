# DETAIL — @local/dsh-zh-first 工程细节

## 1 机制与依据

- 目标：中文优先规则对全部 preset 生效，**零 preset 复制**。
- 依据（DSH 0.3.0-rc.4 公开文档/源码实读）：
  - `ctx.systemPrompt.section({name, order, text, interpolate})`：section **按 name 匹配**，同 scope 最新胜、近 scope 胜；
    不同名 section 独立并存 ⇒ 唯一名 `local:zh-first` 不被任何 preset 覆盖。
  - `dsh-persona`：preset/agent scope 覆盖外层同名 `deployment:persona-*` section ⇒ 旧全局 `personaPrefix` 中文规则不可靠。
  - `dsh-agent-instructions`：user-global 链首条 `$DSH_HOME/AGENTS.md`（standard/ptc/cordis/ppt-master 挂载）⇒ 第二道保险。
  - `dsh-agent-preset`：修改 shipped preset 必须重述完整 config（`compositions.md`）⇒ 整份复制脆弱，淘汰。

## 2 注册形状

```js
systemPrompt.section({
  name: 'local:zh-first',
  order: 1,                    // 紧跟 persona prefix (order 0)
  text: () => rule(),          // 每次 assemble 求值；volatile rule 改动即时生效
  interpolate: false,          // 规则含中文/冒号，避免 {{}} 解释
})
```

- 注册经 `ctx.effect(() => section(...), 'zh-first: language section')` 管 disposer（无 `ctx.effect` 时直接注册）。
- `resolveSystemPrompt(ctx)`：`ctx.get('systemPrompt') ?? ctx.systemPrompt`（安全取值，异常返回 undefined）。
- 失败路径：缺服务/`section` 抛错 → 仅 `logger.warn`，`apply` 不抛。

## 3 Config（schemastery）

| 字段 | 类型 | 默认 | volatile | 说明 |
|---|---|---|---|---|
| `rule` | string | `DEFAULT_RULE`（设计 §3.3 原句） | 是 | `text` 回调每次 assemble 读 `readVolatile(config.rule)`；置空 → section 文本为空（负控用） |
| `order` | number | `1` | 是（apply 时读取） | 顺序号；改动后需重载插件生效 |

- `readVolatile(v)`：`v` 为带 `.get()` 的 Volatile 包装时取 `v.get()`，否则取原值（与 dsh-lo26/gsd 的 `uv()` 同型）。
- schemastery 加载：顶层 `await import('@deepseek-ai/schemastery')`，取 `mod.default ?? mod`，校验 `.object` 为函数；
  失败退化 `createFallbackZ()`（object/string/number/boolean＋default/description/volatile/min/max/role；volatile 字段包装
  `createVolatile(value)` 提供 `get/set/subscribe`）。因此本包**不依赖静态 import**：零载体单测可动态 import `index.js`，peer 解析失败也不拖垮 DSH。
- `Config.dict`（真实 schemastery 3.20.1）字段节点带 `type`/`meta.volatile`/`meta.default`/`meta.description`（D4 沙箱断言用）。

## 4 AGENTS.template.md（第二道保险）

- 内容：`DEFAULT_RULE` 原句＋一行 `<!-- managed-by: sm75-seed zh-first; edit with care -->`。
- 接线在 `console/dsh-seed.mjs` 的 `seedUserAssets()`：
  目标 `$DSH_HOME/AGENTS.md` 不存在 → `writeHarnessFile`（临时 0600＋fchown 1000＋rename）；
  已存在且与模板一致 → skip；不同 → 保留用户文件，日志 `AGENTS.md exists, kept`（用户优先，no-clobber）。

## 5 打包与校验

- tgz：`dsh-seed/plugins-pkg/dsh-zh-first-1.0.0.tgz`，`pack-dsh-seed-plugins-v5.py` 确定性打包（同 D2）。
- `SHA256SUMS`/`dsh-seed.mjs`/`standalone.mjs` 由面板包统一维护。

## 6 测试对应

- fake ctx（`systemPrompt.section` 捕获）→ 断言 `{name:'local:zh-first', order:1, text(), interpolate:false}`；
  `text()` 含「始终使用中文」；`Config({})` 默认值；volatile/read 变化后 `text()` 变化；负控：无 `systemPrompt` 不抛、`section` 抛错不抛。
- 上述冒烟由 `console/test/dsh-plugin-runtime-compat.test.mjs` 覆盖。
