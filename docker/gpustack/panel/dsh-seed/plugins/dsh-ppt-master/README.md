# @local/dsh-ppt-master 1.4.1-local.2

[中文](#中文) | English

---

## English

Local fork of [`@xt230/dsh-ppt-master`](https://github.com/XT230/dsh-ppt-master)
(MIT, © xt230) adapted to **DSH 0.3.0-rc.4** and shipped in the SM75 panel's
`dsh-seed` tree. It registers the [PPT Master](https://github.com/hugohe3/ppt-master)
skill and manages the Python interpreter that skill runs on. The upstream skill
(`hugohe3/ppt-master` **v8.3.0**, commit `5dbe3a2c`) is **vendored** under
`upstream/` — no clone or download is needed at runtime.

### What ships

- `lib/index.js` — host-global skill provider, `ppt_master_env` tool, Config,
  read-only `POST /ppt-master/env` route, session permission pin hooks,
  capability probe (`ppt-master caps: …`) and preset-facing `pptMaster` service.
- `lib/python.js` — interpreter discovery, real-execution validation, probe runner.
- `lib/skill.js` — frontmatter parsing and the injected runtime section.
- `lib/probe.py` — stdlib-only dependency report.
- `lib/preset.js` — the preset-mounted half: pins the session permission preset.
- `lib/client.js` — localized Configure page (`plugins.row.config` slot, key
  `@local/dsh-ppt-master#ppt-master`).
- `cordis.patch.yml` — host row `ppt-master` + the `preset-ppt-master` block
  (generated from the shipped `standard` preset by
  `dsh-seed/tools/sync-ppt-preset.mjs`).
- `upstream/` — vendored `skills/ppt-master/**`, `requirements.txt`, `LICENSE`,
  and `VENDOR.json` (repo, tag/commit, archive sha256, per-file sha256).
- `bundled-skills/` — last-resort `customSkillDirs` snapshot of
  `@deepseek-ai/dsh-agent-preset/skills` (dsh-doc, dsh-upgrade-plugin).
- `locale/{en,zh}.json`, `icon.svg`, `LICENSE` (xt230, MIT), `NOTICE`.

### Skill discovery

The `ppt-master` skill is registered **globally** by the host half (rank 600),
so any session whose preset mounts `tool-skill` can load it even if the
dedicated preset row is disabled or fails to activate. The skill directory is
resolved in this order:

1. `skillDir` config value, then `PPT_MASTER_SKILL_DIR` env
2. `~/ppt-master/skills/ppt-master`
3. `~/Documents/Workspace/ppt-master/skills/ppt-master`
4. `$DSH_HOME/ppt-master/skills/ppt-master`
5. `~/.ppt-master/skills/ppt-master`
6. packaged `upstream/skills/ppt-master` inside this package

Interpreter candidates (each executed once with `-I -B probe.py --quick`):
configured value → `<repo>/.venv` → `$DSH_HOME/ppt-master/{venv,.venv}` →
`~/.ppt-master/{venv,.venv}` → the image runtime venv
(`$SM75_RUNTIME_DIR` or `/opt/sm75-workbench/dsh-runtime/venv`) → `PATH`
(Microsoft Store stubs skipped) → the Windows launcher registry.

### Configure

| Field | Default | Meaning |
|---|---|---|
| `python` | `""` | Absolute interpreter path; empty = detect. Saving executes it once and refuses a path that is not a working Python. |
| `skillDir` | `""` | Directory holding `SKILL.md`; empty = auto (see order above). |
| `projectsRoot` | `"workspace"` | `workspace` = `<session dir>/projects`; `repo` = the upstream checkout's own `projects/`; or an absolute path. |
| `presetPermission` | `"danger-full-access"` | Permission preset pinned into sessions that select the PPT Master preset; empty leaves permissions untouched. |

Values live in the active profile patch (`$DSH_HOME/profiles/<name>/cordis.patch.yml`);
volatile fields reach the running plugin without a restart.

### The PPT Master preset

The bundle declares an agent preset **PPT Master** (roster id `ppt-master`,
`preset-ppt-master` row). A preset does not inherit another preset, so its
plugin list is the shipped `standard` list restated. That block is **generated**:

```bash
node dsh-seed/tools/sync-ppt-preset.mjs --check --standard <standard.patch.yml>   # drift gate (exit 1 + diff on drift)
node dsh-seed/tools/sync-ppt-preset.mjs --write --standard <standard.patch.yml>   # regenerate the preset block
node dsh-seed/tools/sync-ppt-preset.mjs --refresh-bundled --skills-source <dir>   # refresh bundled-skills snapshot
```

The generator injects the fork's multi-strategy `customSkillDirs` expression
and the `ppt-master-skill` row (`@local/dsh-ppt-master/preset`, after
`tool-skill`) and stamps `# @generated from standard.sha256=…`. The preset row
carries `disabled: !!js "!ctx.get('agentPresets')"` so a missing service never
breaks the bundle patch. After a DSH upgrade, re-run `--write`, bump the package
version and re-pack.

### Agent tool `ppt_master_env`

| action | what it does |
|---|---|
| `status` (default) | State (`skill-missing` / `invalid` / `configured` / `unconfigured` / `no-interpreter`), validated candidates with real versions, resolved paths, next step. |
| `probe` | Import-checks the skill's packages on the configured interpreter, by tier (`core` / `optional`). |
| `set` | Validates and fixes an interpreter path (or clears it with `""`). |

### License / attribution

MIT. Package © xt230 (see `LICENSE`); vendored upstream skill © Hugo He
(`hugohe3/ppt-master` v8.3.0, MIT, see `upstream/LICENSE`); see `NOTICE` and
`upstream/VENDOR.json`.

---

## 中文

这是 [`@xt230/dsh-ppt-master`](https://github.com/XT230/dsh-ppt-master)（MIT，© xt230）
的**本地 fork**，适配 DSH 0.3.0-rc.4，随 SM75 面板 `dsh-seed` 交付。它注册
[PPT Master](https://github.com/hugohe3/ppt-master) 技能并管理该技能使用的 Python
解释器。上游技能（`hugohe3/ppt-master` **v8.3.0**，commit `5dbe3a2c`）已 **vendor**
进包内 `upstream/`，运行期无需 clone 或下载。

### 包内内容

- `lib/index.js`：host 全局 skill provider、`ppt_master_env` 工具、Config、只读路由
  `POST /ppt-master/env`、会话权限 pin 钩子、能力探测日志（`ppt-master caps: …`）与
  `pptMaster` 服务。
- `lib/python.js`：解释器探测、真实执行校验、probe 运行器。
- `lib/skill.js`：frontmatter 解析与运行时注入段。
- `lib/probe.py`：纯标准库依赖报告。
- `lib/preset.js`：preset 半边，只保留会话权限 pin。
- `lib/client.js`：配置页（`plugins.row.config` 槽位，key
  `@local/dsh-ppt-master#ppt-master`）。
- `cordis.patch.yml`：host 行 `ppt-master` ＋ `preset-ppt-master` 块（由
  `dsh-seed/tools/sync-ppt-preset.mjs` 从 shipped `standard` preset 生成）。
- `upstream/`：vendored `skills/ppt-master/**`、`requirements.txt`、`LICENSE` 与
  `VENDOR.json`（repo、tag/commit、压缩包 sha256、逐文件 sha256）。
- `bundled-skills/`：`customSkillDirs` 最后兜底快照（dsh-doc、dsh-upgrade-plugin）。
- `locale/{en,zh}.json`、`icon.svg`、`LICENSE`（xt230，MIT）、`NOTICE`。

### 技能定位顺序

`ppt-master` 技能由 host 半边**全局**注册（rank 600）：任何挂载 `tool-skill` 的 preset
会话都能发现它，即使专用 preset 行被禁用或激活失败。技能目录解析顺序：

1. `skillDir` 配置值 → 环境变量 `PPT_MASTER_SKILL_DIR`
2. `~/ppt-master/skills/ppt-master`
3. `~/Documents/Workspace/ppt-master/skills/ppt-master`
4. `$DSH_HOME/ppt-master/skills/ppt-master`
5. `~/.ppt-master/skills/ppt-master`
6. 包内 `upstream/skills/ppt-master`

解释器候选（每个都先真实执行 `<python> -I -B probe.py --quick`）：配置值 →
`<repo>/.venv` → `$DSH_HOME/ppt-master/{venv,.venv}` → `~/.ppt-master/{venv,.venv}` →
镜像 runtime venv（`$SM75_RUNTIME_DIR` 或 `/opt/sm75-workbench/dsh-runtime/venv`）→
`PATH`（剔除 Microsoft Store 存根）→ Windows 启动器注册表。

### 配置

| 字段 | 默认 | 说明 |
|---|---|---|
| `python` | `""` | 解释器绝对路径；留空 = 自动探测。保存时真实执行一次，不可运行则拒绝。 |
| `skillDir` | `""` | 含 `SKILL.md` 的目录；留空 = 按上面顺序自动定位。 |
| `projectsRoot` | `"workspace"` | `workspace` = `<会话工作区>/projects`；`repo` = 上游仓库自己的 `projects/`；也可填绝对路径。 |
| `presetPermission` | `"danger-full-access"` | 钉进选择 PPT Master 预设会话的权限预设；留空 = 不改动权限。 |

值存在当前 profile 的 patch（`$DSH_HOME/profiles/<name>/cordis.patch.yml`），
volatile 字段即时生效、无需重启。

### 「PPT Master」预设

bundle 声明 agent preset **PPT Master**（花名册 id `ppt-master`，行
`preset-ppt-master`）。预设不继承另一个预设，所以它的插件列表是 shipped `standard`
列表的重述，且**由生成器生成**：

```bash
node dsh-seed/tools/sync-ppt-preset.mjs --check --standard <standard.patch.yml>   # 漂移门禁（漂移时打印 diff 并 exit 1）
node dsh-seed/tools/sync-ppt-preset.mjs --write --standard <standard.patch.yml>   # 重新生成 preset 块
node dsh-seed/tools/sync-ppt-preset.mjs --refresh-bundled --skills-source <dir>   # 刷新 bundled-skills 快照
```

生成器会注入 fork 的多策略 `customSkillDirs` 表达式、在 `tool-skill` 之后插入
`ppt-master-skill` 行（`@local/dsh-ppt-master/preset`），并写入
`# @generated from standard.sha256=…` 注释。preset 行带
`disabled: !!js "!ctx.get('agentPresets')"`，服务缺失时不会拖垮 bundle patch。
DSH 升级后重跑 `--write`、升版本号并重打包。

### 模型工具 `ppt_master_env`

| action | 作用 |
|---|---|
| `status`（默认） | 状态（`skill-missing` / `invalid` / `configured` / `unconfigured` / `no-interpreter`）、校验过的候选解释器与真实版本、解析路径、下一步建议。 |
| `probe` | 在生效解释器上按 `core` / `optional` 分级 import 检查依赖。 |
| `set` | 校验并固定解释器路径（传 `""` 清除）。 |

### 许可与归属

MIT。包 © xt230（见 `LICENSE`）；vendored 上游技能 © Hugo He（`hugohe3/ppt-master`
v8.3.0，MIT，见 `upstream/LICENSE`）；详见 `NOTICE` 与 `upstream/VENDOR.json`。
