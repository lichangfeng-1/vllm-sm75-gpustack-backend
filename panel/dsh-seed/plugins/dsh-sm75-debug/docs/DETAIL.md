# DETAIL — @local/dsh-sm75-debug 工程细节

## 1 机制与来源

- 目标：把项目自研调试判据手册 `gpu-debug-playbook` 以 DSH 公开机制投递到所有挂载 `tool-skill` 的会话，
  **不复制 preset、不写 `$DSH_HOME/skills`、不依赖事件/slot**。
- 来源：项目自研调试判据手册 `gpu-debug-playbook`（v0.1.2，2026-12-26，已去敏），逐文件 sha256 对拍，
  计数：总 21＝SKILL.md＋CHANGELOG.md＋references×12＋scripts×4＋assets×3。

## 2 DSH 接触面（唯一）

| API | 用法 | 等级/依据 |
|---|---|---|
| `ctx.skills.registerProvider(create)` | `create(control) => provider`；同步注册，返回 disposer；经 `ctx.effect(() => registerProvider(...))` 管生命周期 | A（dsh-skill README） |
| provider 形状 | `{ name, list(), get(candidate) }`；候选 `{name,description,invocation:{modelInvocable,userInvocable},provider,source,rank,resourceBase:{kind:'directory',path},path,locator}`；`get` 返回 `{...summary, description, content}` | B（以 dsh-lo26 先例为准，同 `dsh-skill` 0.3.0-rc.4） |
| `rank=600` | 对齐 `BUNDLED_SKILL_RANK=600`（同层按 rank→注册序；`gpu-debug-playbook` 与内置技能不同名，无冲突） | A |
| `description` | 取自 SKILL.md frontmatter（171 字符 ≤ `tool-skill` `catalogDescriptionMaxLength=500`） | A |

不依赖：`Config`/schemastery、`ctx.tools`、`ctx.systemPrompt`、事件、slot、网络、工作区路径、`dsh.client`。

## 3 降级与边界

- `inject:['skills']`：服务缺失 → 插件 inactive；`apply` 内 `resolveSkills(ctx)`（`ctx.get('skills') ?? ctx.skills`）
  再探测 `typeof registerProvider === 'function'`，缺失记警告返回，不抛。
- `apply` 顶层 try/catch + `loggerOf` 安全取 logger（缺失用 noop）。
- `list()`：读 `SKILL.md` 失败或 description 为空 → `[]`。
- `get(candidate)`：`candidate.name` 非 `gpu-debug-playbook` → `undefined`；读失败 → 抛
  `读取 skill 文件失败：<path>（…）`（由 registry 归为 `SKILL_READ_FAILED`）。
- 可见范围：host 全局层 ⇒ standard/ptc/cordis 等挂 `tool-skill` 的 preset 可见；
  chat/minimal 无 `tool-skill`/`skill-filesystem` ⇒ 不显示（预期边界）。
- 兜底开关（默认关）：维护方可手动把同一 skill 目录投放 `$DSH_HOME/skills/gpu-debug-playbook`
  （user-dsh rank 400，preset 层优先于 host 600）；默认不双发。

## 4 随包资产

```
skills/gpu-debug-playbook/
  SKILL.md            # 判据手册主索引（症状路由表＋铁律＋工作流＋十道门）
  CHANGELOG.md        # 源资产更新记录
  references/ ×12     # 按症状路由只读命中的一篇（evidence-and-gates / shape-and-phase-gating / perf-measurement /
                      #   porting-third-party / numeric-judging / gpustack-ops / platform-environment-probe /
                      #   framework-gate-patching / false-signals-catalog / panel-and-video-gates /
                      #   panel-ui-e2e-and-release / upstream-fetch-and-push）
  scripts/ ×4         # selfband.py / sha_chain.py / marker_check.py / bench_probe.py（纯 stdlib）
  assets/ ×3          # TEMPLATE-任务书.md / TEMPLATE-判定件.md / TEMPLATE-窗口件.md
```

## 5 打包与校验

- tgz：`dsh-seed/plugins-pkg/dsh-sm75-debug-1.0.0.tgz`，由 `docker/gpustack/pack-dsh-seed-plugins.py` 生成
  （npm 风格 `package/` 前缀、条目排序、mtime=0、uid=gid=0、gzip mtime=0）。
- 校验：`console/test/dsh-plugin-packages.test.mjs` 与 `dsh-plugin-runtime-compat.test.mjs` 逐项断言
  （manifest 契约、cordis 行、21 文件计数、tgz 内与源字节一致、description ≤500）。

## 6 测试对应

- fake ctx（`skills.registerProvider` 捕获）→ `list()` 1 条、name/rank/invocation/resourceBase/locator；
  `get()` 返回 `content` 含「症状路由」；负控：无 `skills` 不抛、`list` 读不到文件返回 `[]`。
- 上述冒烟由 `console/test/dsh-plugin-runtime-compat.test.mjs` 覆盖（零载体本地运行）。
