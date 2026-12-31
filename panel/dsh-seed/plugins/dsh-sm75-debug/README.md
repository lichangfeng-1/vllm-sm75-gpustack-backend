# @local/dsh-sm75-debug — SM75 调试手册 skill 插件（DSH Host-only）

把项目自研的「GPU 推理服务调试手册」`gpu-debug-playbook`（v0.1.2，2026-12-26）
整包投进 DSH：**Host-only 插件，无 Config、无 client、无事件/网络/路径依赖**。

## 做什么

| 面 | 内容 |
|---|---|
| Skill provider | `ctx.skills.registerProvider` 注册 `dsh-sm75-debug` provider，`list()` 返回 1 条 `gpu-debug-playbook` 候选：`invocation:{modelInvocable:true,userInvocable:true}`、`source:'bundled'`、`rank:600`（对齐 `dsh-skill` 的 `BUNDLED_SKILL_RANK`）、`resourceBase:{kind:'directory',path:<插件>/skills/gpu-debug-playbook}`、`locator:<…>/SKILL.md` |
| Skill 正文 | `get(candidate)` 读 `SKILL.md` body（frontmatter 之后）返回；description 取自 frontmatter（171 字符 ≤ `tool-skill` catalog 上限 500）；resource guidance 由 `tool-skill` 依 `resourceBase` 自动追加，模型按路径读 `references/*.md`、跑 `scripts/*.py` |
| 随包资产 | `skills/gpu-debug-playbook/`：`SKILL.md`＋`CHANGELOG.md`＋`references`×12＋`scripts`×4（纯 stdlib）＋`assets`×3（TEMPLATE-任务书/判定件/窗口件）= 21 文件，与源逐字节一致 |

## 兼容与降级（DSH 0.3.0-rc.4）

- `inject = ['skills']`：缺 `skills` 服务时 Cordis 置 inactive，不拖垮 DSH；`apply` 内再做一次
  `typeof skills.registerProvider === 'function'` 探测，缺失只记警告返回。
- `apply` 顶层 try/catch；`list()` 读文件失败返回 `[]`；`get()` 文件缺失抛标准错（registry 标 `SKILL_READ_FAILED`）。
- 可见范围：host 全局层 ⇒ 所有挂载 `tool-skill` 的 preset（standard、ptc、cordis 等）会话可见；
  **chat/minimal 无 `tool-skill`/`skill-filesystem`，不显示为预期边界**。
- 兜底开关（默认关，不在本包内做）：仅在诊断出 provider 注册失败时，由维护窗把同一 skill 目录
  投放到 `$DSH_HOME/skills/gpu-debug-playbook`（user-dsh rank 400）；默认不双发（避免影子冲突/漂移）。

## 文件

- `package.json`：`@local/dsh-sm75-debug@1.0.0`；`engines.dsh ^0.3.0-rc.4`；peer `@deepseek-ai/dsh-tools`＋`@deepseek-ai/dsh-skill`（均 `0.3.0-rc.4`，optional）；`dependencies` 空；`dsh.manifestVersion=1`＋`dsh.bundle.patch`。
- `cordis.patch.yml`：仅 `- insert:` 一行（`id: sm75-debug-skill`／`name: '@local/dsh-sm75-debug'`），不覆写任何 shipped row。
- `index.js`：Host 入口（`name`/`inject`/`apply`＋`parseSkillFrontmatter`/`createSkillProvider` 供单测）。
- `locale/{zh,en}.json`、`docs/DETAIL.md`、`icon.svg`、`NOTICE`。

## 安全

- 插件本身无网络、无子进程、无文件写入；只读随包 `SKILL.md`。
- 随包 scripts 为纯标准库、只做只读探测或由调用方传参（沿用源资产的约束，凭据零转录）。
- tgz 由 `docker/gpustack/pack-dsh-seed-plugins.py` 确定性打包（USTAR/gzip mtime=0）。
