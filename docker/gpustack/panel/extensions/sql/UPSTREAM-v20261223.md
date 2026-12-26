# SQL_LLM_benchmark 本地补丁说明（2026-12-23，升级至 d580a09d）

- 上游：`wangxian001/SQL_LLM_benchmark`，commit `d580a09dcd7b82c59fe955200716cf35af684d65`（V1.2.6，2026-11-08）
- 上游原始页面（d580）：`2e899893e769ef1a28c25b41284d1fb3d4928c9571508cf28acf8d462269d105`（197,620 字节）
- 本版页面：`sql_benchmark-v20261223.html` ＝ 同字节 `sql_benchmark.html`（canonical 入口），sha256 `936c51be51d80369764bb22d11d534e608b521d581d0610d29db33000ad5e24d`（203,795 字节）
- 判分口径：`sm75-finalanswer-v1`（2026-10-28 的“取最终答案查询”修复继续保留）
- 页面版本标签：`V1.2.6-sm75.1（20261223）`（`<title>` 与 `<h1>` 两处）

## 上游 d580 相对 2aa49062 的变化

- 仅 2 个文件变更：`index.html`、`sql_benchmark.html`（tables/*.csv 未变，8 个 csv sha 不变）。
- 新增 `reasoning_effort` 选择器（low/medium/high/max，V1.2.5）与 OFF 模式（映射 `reasoning_effort=none`，V1.2.6）。
- `runQuestionBenchmark` 签名由 13 参变为 14 参：第 7 位插入 `reasoningEffort`：
  `(question, endpoint, apiKey, model, maxTokens, temperature, reasoningEffort, cacheSalt, timeoutMs, maxRetries, signal, onLog, onStepResult, onAttempt)`。
  面板 `console/sql-benchmark-runner.mjs` 调用处已同步插入 `null`（reasoningEffort=null，官方口径）。

## 本版补丁（在 d580 上重打 10-28/10-29 三件）

1. **sm75-finalanswer-v1**：系统提示词要求 `results_ok` 可带可选 `sql` 参数；`results_ok` schema 增加可选 `sql`；`verifyResults` 增加 `checkedFirstRowColumns`（期望列一个都不存在时 `firstRowMatch` 强制 false）；新增 `cleanColumnKey` / `normalizeSqlForMatch` / `resultShapeMatches` / `selectAnswerQuery`（位于 `formatSchema` 与 `executeSql` 之间，保住 runner 抽取锚点）；`runQuestionBenchmark` 记录 `executedQueries` 并回填 `generatedSql`/`queryResult`/`answerSelection`；结果面板显示“判分所用查询”。
2. **财年/财季格式约束**：`getSystemPrompt()` 增加一句 `Preserve the original formatting of fiscal period labels...`。
3. **工具结果截断**：`formatResultSummary()` 单字段 `clip(firstRow[col], 500)`，整条 `summary.length > 4000` 截断。

重打方式：以 10-29 版相对上游 2aa49062 原件的 19-hunk diff 套到 d580，17 hunk 带偏移自动通过，2 个失败 hunk 为版本标识两行（`<title>` 与 `<h1>`）→ 手工改为 `V1.2.6-sm75.1（20261223）`。d580 新增的 `reasoning_effort` 功能全部保留。

## 验证（2026-12-23，本机只读）

- `grep -c "sm75-finalanswer"` ≥ 2
- `grep -c "Preserve the original formatting of fiscal period labels"` = 1
- `grep -c "clip(firstRow[col], 500)"` = 1
- `grep -c "summary.length > 4000"` = 1
- `grep -c 'id="api-reasoning-effort"'` = 1
- `grep -c "reasoningEffort, cacheSalt, timeoutMs, maxRetries"` = 1
- 注入/抽取锚点全部仍在：`id="api-endpoint"`、`id="api-model"`、`</body>`、`<head`、`const questionsList =`、`function formatSchema(schema)`、`async function executeSql(sql)`、`function extractThinking(content)`、`async function saveTraceToServer(`、`function runQuestionBenchmark(`

## 回退清单

- 旧上游原件另存：`sql_benchmark-upstream-2aa49062.html`（sha `f8209c2d…`）。
- 旧 10-29 补丁版：`sql_benchmark-v20261029.html`（sha `6f8c836f…`）原位保留。
- 旧 manifest：`manifest-v20261029.json`（`9acabc…`）、`manifest-v20261028.json` 原位保留；本版同内容副本 `manifest-v20261223.json`。
- 回退：`sql_benchmark.html`/`manifest.json` 恢复 10-29 版（sha `6f8c836f…`/`9acabc…`），`sql-benchmark-runner.mjs` 调用处去掉插入的 `null` 回到 13 参。

## 可比性说明

与 10-29 相同：本版同时改动系统提示词与工具结果截断，**分数不再与上游原始基准逐题严格可比**；对外引用应写明“SM75 本地口径（finalanswer + 财年格式约束 + 工具结果截断）”。
