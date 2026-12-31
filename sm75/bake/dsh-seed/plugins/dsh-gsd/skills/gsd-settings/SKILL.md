---
name: gsd-settings
description: "Configure GSD workflow toggles and model profile"
allowed-tools:
  - Read
  - Write
  - Bash
  - Grep
  - AskUserQuestion
---

> **DSH 宿主说明（SM75 投影追加；以下为 GSD Core 1.26.0 原文，未改动）**
> 本插件运行于 DSH 宿主：GSD 引擎根目录请先调用 `gsd_status` 工具获取（字段 `engineRoot`）。
> 正文中的 `~/.claude/gsd-core/…` 一律按 `<engineRoot>/…` 理解；`~/.claude/` 目录在本宿主不存在，不要直接读它。
> GSD CLI 一律经 `gsd_run` 工具执行（参数 `subcommand`＋`args` 数组），不要在终端里调 `gsd_run`/`gsd-tools.cjs` 脚本路径。
> 本宿主无 hook 事件总线：正文假定的 hook 守卫（path-export/prompt-guard 等）不生效，主循环查询类子命令不受影响。


<objective>
Interactive configuration of GSD workflow agents and model profile via multi-question prompt.

Routes to the settings workflow which handles:
- Config existence ensuring
- Current settings reading and parsing
- Interactive multi-question prompt covering model profile and workflow toggles (research, plan_check, verifier, drift guard, TDD, code review, worktrees, compact content, and more — see `gsd-core/workflows/settings.md` for the current set)
- Config merging and writing
- Confirmation display with quick command references
</objective>

<execution_context>
@~/.claude/gsd-core/workflows/settings.md
</execution_context>

<process>
Execute end-to-end.
</process>
