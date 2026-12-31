---
name: gsd-audit-uat
description: "Cross-phase audit of all outstanding UAT and verification items"
allowed-tools:
  - Read
  - Glob
  - Grep
  - Bash
---

> **DSH 宿主说明（SM75 投影追加；以下为 GSD Core 1.26.0 原文，未改动）**
> 本插件运行于 DSH 宿主：GSD 引擎根目录请先调用 `gsd_status` 工具获取（字段 `engineRoot`）。
> 正文中的 `~/.claude/gsd-core/…` 一律按 `<engineRoot>/…` 理解；`~/.claude/` 目录在本宿主不存在，不要直接读它。
> GSD CLI 一律经 `gsd_run` 工具执行（参数 `subcommand`＋`args` 数组），不要在终端里调 `gsd_run`/`gsd-tools.cjs` 脚本路径。
> 本宿主无 hook 事件总线：正文假定的 hook 守卫（path-export/prompt-guard 等）不生效，主循环查询类子命令不受影响。

<objective>
Scan all phases for pending, skipped, blocked, and human_needed UAT items. Cross-reference against codebase to detect stale documentation. Produce prioritized human test plan.
</objective>

<execution_context>
@~/.claude/gsd-core/workflows/audit-uat.md
</execution_context>

<context>
Core planning files are loaded in-workflow via CLI.

**Scope:**
Glob: {planning_root}/phases/*/*-UAT.md (`{planning_root}`: the active scope's root, from `planning.inspect`)
Glob: {planning_root}/phases/*/*-VERIFICATION.md
Archive (also scanned, same two patterns inside each phase directory): `{planning_root}/milestones/v*-phases/*/` and `{planning_root}/milestones/ws-*/phases/*/`, and the same two shapes (`.planning/workstreams/<name>/milestones/v*-phases/*/`, `.planning/workstreams/<name>/milestones/ws-*/phases/*/`) for every workstream
</context>
