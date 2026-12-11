# SQL 判分扩展 sm75-finalanswer-v1

> 本文件是 2026-10-28 版本记录；当前版本见 [`UPSTREAM-v20261029.md`](UPSTREAM-v20261029.md)。20261028 保留作回退与判分基线。

- 上游仓：`wangxian001/SQL_LLM_benchmark`
- 上游 pin：`2aa49062f411928acd02d90ac8dddffe1b77a00e`（V1.2.4，上游无更新）
- 本地补丁：`sm75-finalanswer-v1`，只改判分器"选哪一发查询"，不改 DuckDB 版本、不改行/列/首行判定与容差

## 补丁口径

在"末发即答案"的上游语义上增加一发选择规则，优先级：

1. **explicit**：`results_ok.sql` 按空白归一化后在本轮已成功执行的查询里从后往前命中；
2. **shape**：最后一个"行数/列数/列名集合"与题目期望一致的候选；
3. **last-executed**：一个签名都不匹配时退回上游"末发"语义（答错仍 Fail）。

判定完全复用上游 `verifyResults`/`isCorrect`（行数、列数、列名、首行数值、容差、DuckDB 版本均不变）。口径名 `sm75-finalanswer-v1`，与上游"末发"口径不可直接混用；对外同时给两个数。

## 已知限界

- 无 `ORDER BY` 的题首行随机，判分本身有 ±1 题波动，与识别规则无关。
- 上游 agent 循环只处理一条 assistant 消息里的第一个 tool call；文内其它 SQL 块不执行、不参与判分。
- 同形探查（行列名与期望全同、数值不同）会被当成最后一发答案形状候选。
- 显式标记只在模型主动带 `sql` 时生效；不带时走 shape，带错时记日志并回退 shape。