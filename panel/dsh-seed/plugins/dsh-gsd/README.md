# @local/dsh-gsd — GSD Core 1.26.0 的 DSH 插件（SM75 面板）

把 [open-gsd/gsd-core](https://github.com/open-gsd/gsd-core) v1.26.0（MIT）投影进 DSH 0.3.0-rc.4：
捆绑 `gsd-core/` 引擎（子进程执行）、73 项 `gsd-*` 技能 provider、`gsd_run`/`gsd_status` 两工具。
上游 LICENSE 原件保留；投影规则与追加内容见 `NOTICE`。

## 功能

| 面 | 内容 |
|---|---|
| 工具 `gsd_run` | 执行引擎子命令（只读/规划类）。子命令白名单正则 `^[a-z][a-z0-9-]{0,63}$`＋deny 表；args ≤32 项、每项 ≤512 字符；`cwd` 相对会话工作区根（拒绝绝对路径与 `..` 逃逸）；超时默认 120s（≤600s，工具内自 enforce）；stdout 截断 2MiB、stderr 只回传末 4KB；失败为中文说明，不抛异常。`.planning/` 落在 `cwd`（GSD 原生语义）。 |
| 工具 `gsd_status` | JSON 指纹：engineVersion/runtimeMarker（应为 `dsh`）/node/peers/planningDetected/caps/pluginRoot/engineRoot/skills 统计/deny 计数——排障与镜像冒烟断言用。 |
| 技能 provider | `skills/` 下 73 个 `gsd-*` 技能（用户可调用恒开）；模型目录三档 `modelInvocableSkills`（见下）。 |
| 引擎 | `gsd-core/`（bin/gsd-tools.cjs＋lib/workflows/templates/contexts/references，729 文件）＋ `VERSION`＋`.gsd-runtime=dsh`；调用面 `process.execPath` spawn，路径 `import.meta.url` 自定位（无任何本机绝对路径烘焙）。 |

## 配置（设置页插件行，均可热更除 skillRank）

- `modelInvocableSkills`：`'core'`（默认，20 项主循环进模型目录，≈400 token）｜`'all'`（73 项全进，实测 name+description ≈1600 token）｜`'none'`（全部仅用户 `/技能` 面，不进模型目录）。**作用**：控制技能目录常驻上下文的 token 成本；**原理**：DSH `modelInvocable:false` 的技能不出现在模型可见目录；**代价**：`core` 档下长尾技能需用户显式调用；**回退**：改回档位或关插件。
- `timeoutMs`：`gsd_run` 上限；`maxOutputBytes`：stdout 截断；`skillRank`（默认 600＝与 bundled 同层，`gsd-` 前缀使重名面≈0，非热更）。

## 不支持面（DSH 宿主事实，不假装可行）

1. **hooks（27/28 项）不支持**：DSH 无 hook 事件总线（宿主 389 包无对应扩展点）。path-export/prompt-guard/read-guard/worktree-guard/context-monitor 等守卫缺位；技能正文中假定 hook 在场的段落由投影追加的「DSH 宿主说明」段提示，主循环查询/规划类子命令不受影响。
2. **commands（73 项）不以斜杠命令注册**：DSH 命令面不产生模型消息，与 GSD「注入提示词」语义错位；命令价值由同名 skill（`userInvocable`）承载，`commands/` 目录不打包（省 405KB）。
3. **agents（36 项）不预注册**：DSH 无「命名子代理角色」注册扩展点；角色卡保留在 `agents/` 磁盘文件，由主编排技能指示「起 `subagent` 工具时读取对应角色卡作 prompt 前缀」实现等价 inline 降级。
4. **`allowed-tools` frontmatter 丢弃**：字段值是 Claude 工具名，DSH 不消费；正文原文未改。
5. **引擎无登记宿主**：`dsh` 不在引擎 capability registry 19 宿主表 → fail-closed：dispatch 归零、isolation=none、inline 执行（与上游 runtime 语义一致）；`skills-root` 等要求登记宿主 id 的子命令会明确报错（已实测记录）。
6. **deny 表（23 项）**：`install/uninstall/self-update/vendor/capability`（安装器语义）、`config-set*/migrate-config/config-ensure-section/config-save-defaults/config-set-model-profile`（写宿主配置）、`generate-claude-md/generate-claude-profile/generate-dev-preferences`、`restore-custom-files`、`git/commit/commit-docs-guard/commit-to-subrepo/pr-subrepo/select-revert-commits`（仓库变更）、`websearch`（外网）、`from-gsd2/loop`（迁移/长驻）。命中返回中文拒绝。
7. **正文遗留（未改写项）**：技能正文仍含 Claude 工具名与 `~/.claude/gsd-core/…` 引用（按「DSH 宿主说明」段映射到 `<engineRoot>/…`）；`docs/`、`vscode/`、`pi/`、多语言 README 等上游仓库件不属投影范围。

## 安全与降级

- **凭据隔离**：引擎子进程 env 只含 `PATH/HOME/GSD_*`（单测断言）；面板 token/ApiKey 类变量一律不透传。
- **工作区解析失败**（无会话工作区上下文）→ 不 spawn，中文错误；绝不落到面板进程 cwd。
- **工作区不可写**（容器 uid 1000 权限面）→ 引擎 EACCES 由子进程退出码路径转中文失败文案，插件不崩。运行时依赖：写入 `.planning/` 需要工作区卷对 uid 1000 可写；不可写时插件与只读子命令仍工作。
- **离线可用**：全链路无网络必要（`runtime-identity` 为纯本地读；镜像 `--network none` 实测通过）。
- **apply 降级**：tools/skills 服务任一缺失只跳过对应注册并 warn，不抛。

## 排障

1. `gsd_status` → 看 `runtimeMarker:"dsh"`、`engineVersion:"1.26.0"`、`skills.parsed:73`。
2. 技能目录没有 `gsd-*` → 确认插件已启用（本地插件行开关）；provider 注册在 apply 日志 `GSD_SKILLS_PARSED=73`。
3. `gsd_run` 报「无法解析工作区目录」→ 在无工作区上下文的会话调用；在有项目的工作区会话使用，或传相对 `cwd`。
4. 子命令被拒（deny/白名单）→ 见上表；DSH 模式无安装器语义，需要完整 GSD CLI 时在终端自备 node≥24。

## 版本与来源

- 投影自 `@opengsd/gsd-core@1.26.0`（MIT）；插件版本 1.0.0（2026-12-27）。
- 回退：DSH 插件页关闭本插件行即全回退。
