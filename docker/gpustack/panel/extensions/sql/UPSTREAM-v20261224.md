# SQL_LLM_benchmark 本地补丁说明（2026-12-24，reasoning_effort 选项对齐 Qwen4）

- 上游：`wangxian001/SQL_LLM_benchmark`，commit `d580a09dcd7b82c59fe955200716cf35af684d65`（V1.2.6，2026-11-08）
- 上游原始页面（d580）：`2e899893e769ef1a28c25b41284d1fb3d4928c9571508cf28acf8d462269d105`（197,620 字节）
- 本版页面：`sql_benchmark-v20261224.html` ＝ 同字节 `sql_benchmark.html`（canonical 入口），sha256 `75da4f093cd9c78d8d78ba062e7daf603aa6d4e9ab35232d17c245fb72049b55`（204,187 字节）
- 判分口径：`sm75-finalanswer-v1`（2026-10-28 的“取最终答案查询”修复继续保留，本版未改判分）
- 页面版本标签：`V1.2.6-sm75.2（20261224）`（`<title>` 与 `<h1>` 两处）
- 上一版：`sql_benchmark-v20261223.html`（sha256 `936c51be51d80369764bb22d11d534e608b521d581d0610d29db33000ad5e24d`，203,795 字节）原位保留作回退

## 本次改动（在 v20261223 基础上）

1. **Reasoning Effort 下拉值域对齐 Qwen4**：选项由 `""` / `none` / `low` / `medium` / `high` / `max` 改为 `""`（不传，官方口径）/ `off`（OFF，显式关闭思考）/ `low` / `high` / `xhigh`。
   - 依据：vLLM 0.35 的 Qwen4 编码器 `encoding_qwen4.py` 中 `SUPPORTED_REASONING_EFFORTS = ("xhigh", "high", "low", "off")`；旧值 `max` / `medium` / `none` 会返回 400。
   - 页面自身即发 Qwen4 认可的值（选 XHIGH 发 `reasoning_effort=xhigh`），不依赖服务端 `--reasoning-effort-map` 映射。
2. **OFF 写法**：选择 OFF 时不再发 `reasoning_effort`，改发 `chat_template_kwargs: { enable_thinking: false }`（请求注入处与 `formatReasoningEffort` 显示同步改 `off`）。
   - 原因：API schema 的 `ReasoningEffort` 字面量不含 `"off"`（发送 `reasoning_effort:"off"` 被 Pydantic 拒绝 400）；把旧 `none` 映射为 `off` 又会撞 `protocol.py` 的 `enable_thinking = reasoning_effort != "none"` 推导（`(True,"off")` → conflict）。实测 `chat_template_kwargs.enable_thinking=false` 返回 200，带 tools 亦正常。
3. **日志与本地配置恢复**：提示日志文案改为「已显式关闭思考（chat_template_kwargs.enable_thinking=false）(OFF)」；本地配置恢复校验白名单改为 `['', 'off', 'low', 'high', 'xhigh']`。

## 验证（2026-12-24，本机只读 + 177 实例实测）

- 静态：`grep -c "sm75-finalanswer"` ≥ 2；`id="api-reasoning-effort"` = 1；`value="xhigh"` = 1；`value="none"` / `value="medium"` / `value="max"` = 0；`enable_thinking: false` ≥ 1；`reasoningEffort === 'off'` ≥ 2；`questionsList` 25 题；`runQuestionBenchmark.length` = 14；`callLLM` 14 参签名未变。
- 页面行为沙箱：`off` → 请求体含 `chat_template_kwargs.enable_thinking=false` 且不含 `reasoning_effort`；`low` / `high` / `xhigh` → 请求体 `reasoning_effort` 对应；`""` → 两者都不含。
- 真实实例：对在役生产实例（`/v1/chat/completions`）按上述 4 种 body 各发 1 次，均返回 200。

## 回退清单

- 上一版页面：`sql_benchmark-v20261223.html`（sha `936c51be…`）原位保留；旧上游原件 `sql_benchmark-upstream-2aa49062.html`（sha `f8209c2d…`）与更早版本均原位保留。
- 旧 manifest：`manifest-v20261223.json`（sha `ca7d51a1…`，1250 字节）原位保留；本版同内容副本 `manifest-v20261224.json`（sha `60001e40…`，1371 字节）。
- 回退：`sql_benchmark.html`/`manifest.json` 恢复为 v20261223 版（sha `936c51be…`/`ca7d51a1…`），并同步 `SEED-MANIFEST.json` 的 `manifest.json` 条目（sha `ca7d51a1…`，1250 字节）。

## 可比性说明

本版只改思考等级选项与 OFF 请求写法，未改系统提示词、判分与截断逻辑；默认「不传（官方口径）」与 v20261223 完全一致。
