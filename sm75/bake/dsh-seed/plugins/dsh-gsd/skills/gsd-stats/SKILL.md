---
name: gsd-stats
description: "Display project statistics — phases, plans, requirements, git metrics, and timeline"
allowed-tools:
  - Read
  - Bash
  - Grep
---

> **DSH 宿主说明（SM75 投影追加；以下为 GSD Core 1.26.0 原文，未改动）**
> 本插件运行于 DSH 宿主：GSD 引擎根目录请先调用 `gsd_status` 工具获取（字段 `engineRoot`）。
> 正文中的 `~/.claude/gsd-core/…` 一律按 `<engineRoot>/…` 理解；`~/.claude/` 目录在本宿主不存在，不要直接读它。
> GSD CLI 一律经 `gsd_run` 工具执行（参数 `subcommand`＋`args` 数组），不要在终端里调 `gsd_run`/`gsd-tools.cjs` 脚本路径。
> 本宿主无 hook 事件总线：正文假定的 hook 守卫（path-export/prompt-guard 等）不生效，主循环查询类子命令不受影响。

<objective>
Display comprehensive project statistics including phase progress, plan execution metrics, requirements completion, git history stats, and project timeline.
</objective>

<execution_context>
@~/.claude/gsd-core/workflows/stats.md
</execution_context>

<process>
Execute end-to-end.
</process>
