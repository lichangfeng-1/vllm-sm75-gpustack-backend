/**
 * GSD Core 1.26.0 DSH 投影（@local/dsh-gsd）。
 *
 * 薄封装：compat（DSH API 接触面）→ engine（gsd-tools 子进程白名单执行）→
 * tools（gsd_run / gsd_status）＋ skills（gsd-* 73 项 provider，core/all/none 目录门，rank 600）。
 * 降级原则：apply 不抛异常；引擎缺失/工作区不可解析/子命令 deny 命中均返回中文提示。
 * 凭据隔离：子进程 env 只透传 PATH/HOME/GSD_*（见 lib/engine.js buildChildEnv）。
 * 不支持面（hooks/命令面板注册/命名子代理注册）如实写入 README 与 NOTICE，不假装可行。
 *
 * @module @local/dsh-gsd
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { z, defineTool, uv, loggerOf, resolveSkills, probeCaps, peers, resolveWorkspaceRoot } from './lib/compat.js'
import {
  validateSubcommand, normalizeArgs, resolveRunCwd, runGsd, formatRunResult,
  enginePathOf, readEngineMeta, DENY_SUBCOMMANDS,
  DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, MIN_TIMEOUT_MS, DEFAULT_MAX_OUTPUT_BYTES,
} from './lib/engine.js'
import { createSkillProvider, countSkills, CORE_SKILLS, SKILL_NAME_RE } from './lib/skills.js'

/** 插件名（cordis.patch.yml row id 对应 'gsd'）。 */
export const name = 'gsd'

/** 必需服务：仅 tools；skills 缺失时仅跳过 skill provider。 */
export const inject = ['tools']

const DEFAULTS = {
  timeoutMs: DEFAULT_TIMEOUT_MS,
  maxConcurrency: 1,
  skillRank: 600,
  modelInvocableSkills: 'core',
  maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
}

/** Host Config（volatile 字段可热更；skillRank 固定非 volatile）。 */
export const Config = z.object({
  timeoutMs: z.number().min(1000).max(600000).default(120000).description('gsd_run 单次执行超时（毫秒，1000–600000；DSH 注册表不强制超时，由本工具自 enforce）').volatile(),
  modelInvocableSkills: z.string().default('core').description("技能目录门：'core'＝约 20 项主循环进模型目录（默认，省 token）；'all'＝73 全进；'none'＝全部仅用户面可见").volatile(),
  maxOutputBytes: z.number().default(2097152).description('gsd_run stdout 截断上限（字节，默认 2MiB；stderr 恒只回传末 4KB）').volatile(),
  skillRank: z.number().default(600).description('skill provider 优先级（非 volatile，默认 600 与内置 bundled 同值）'),
})

const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url))

function boundedNumber(value, min, max, fallback) {
  const n = Number(uv(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function positiveNumber(value, fallback) {
  const n = Number(uv(value))
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback
}

/** 行配置 → 完整设置（支持 Volatile<T> 包装）。 */
export function resolveSettings(config) {
  const source = config && typeof config === 'object' ? config : {}
  const modeRaw = String(uv(source.modelInvocableSkills) ?? DEFAULTS.modelInvocableSkills).trim().toLowerCase()
  return {
    timeoutMs: boundedNumber(source.timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, DEFAULTS.timeoutMs),
    maxConcurrency: DEFAULTS.maxConcurrency,
    skillRank: positiveNumber(source.skillRank, DEFAULTS.skillRank),
    modelInvocableSkills: ['core', 'all', 'none'].includes(modeRaw) ? modeRaw : 'core',
    maxOutputBytes: positiveNumber(source.maxOutputBytes, DEFAULTS.maxOutputBytes),
  }
}

function toolOutput() {
  return {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: value }],
  }
}

/** 构造两个工具定义（供 apply 注册与单测直接断言）。 */
export function buildTools({ readSettings, ctx, pluginRoot = PLUGIN_ROOT }) {
  const runTool = defineTool({
    name: 'gsd_run',
    description:
      '执行捆绑的 GSD Core 1.26.0 引擎（gsd-tools）一个子命令：只读/规划类查询（如 runtime-identity、config-get、state、progress、roadmap、skills-root 等）。参数 subcommand 为小写 kebab 名（写宿主配置/网络/仓库变更类子命令被拒绝，清单见插件 README deny 表），args 为字符串数组（≤32 项、每项 ≤512 字符）。cwd 可选，相对当前会话工作区根（拒绝对路径与 .. 逃逸）；.planning/ 落在 cwd 下。超时默认 120s（可配 ≤600s），stdout 截断 2MiB，stderr 只回传末 4KB，失败为中文说明。不继承面板凭据环境变量。',
    parameters: {
      subcommand: {
        type: 'string',
        required: true,
        description: 'gsd-tools 子命令名（^[a-z][a-z0-9-]{0,63}$，deny 表除外）',
      },
      args: {
        type: 'array',
        items: { type: 'string' },
        description: '子命令参数数组（可选，≤32 项，每项 ≤512 字符；全局旗标如 --raw/--json 也放这里）',
      },
      cwd: {
        type: 'string',
        description: '执行目录（可选，相对工作区根；缺省＝工作区根）',
      },
      timeoutMs: {
        type: 'number',
        description: '本次执行超时（毫秒，可选，不超过插件 timeoutMs 配置）',
      },
    },
    output: toolOutput(),
    host: 'independent',
    async execute(args, exec) {
      try {
        const settings = readSettings()
        const input = args && typeof args === 'object' ? args : {}
        const denyError = validateSubcommand(input.subcommand)
        if (denyError) return `gsd_run 失败：${denyError}`
        const norm = normalizeArgs(input.args)
        if (norm.error) return `gsd_run 失败：${norm.error}`
        const workspaceRoot = await resolveWorkspaceRoot(ctx, exec)
        const resolved = resolveRunCwd({ cwdInput: input.cwd, workspaceRoot })
        if (resolved.error) return `gsd_run 失败：${resolved.error}`
        const enginePath = enginePathOf(pluginRoot)
        if (!fs.existsSync(enginePath)) return `gsd_run 不可用：引擎文件缺失（${enginePath}）`
        let timeoutMs = settings.timeoutMs
        if (input.timeoutMs !== undefined) {
          const requested = Number(input.timeoutMs)
          if (!Number.isFinite(requested) || requested <= 0) return 'gsd_run 失败：timeoutMs 必须为正数（毫秒）'
          timeoutMs = Math.min(Math.round(requested), settings.timeoutMs)
        }
        const result = await runGsd({
          enginePath,
          subcommand: input.subcommand,
          args: norm.args,
          cwd: resolved.cwd,
          timeoutMs,
          maxOutputBytes: settings.maxOutputBytes,
        })
        return formatRunResult(result, { subcommand: input.subcommand, timeoutMs })
      } catch (error) {
        return `gsd_run 失败：${error?.message || String(error)}`
      }
    },
  })

  const statusTool = defineTool({
    name: 'gsd_status',
    description:
      '返回 GSD Core 插件与引擎状态 JSON（engineVersion/runtimeMarker/node/peers/planningDetected/caps/pluginRoot/engineRoot/skills 统计/deny 清单计数），用于排障与镜像冒烟断言。runtimeMarker 应为 "dsh"；planningDetected 指当前工作区根是否存在 .planning/。',
    parameters: {},
    output: toolOutput(),
    host: 'independent',
    async execute(_args, exec) {
      try {
        const settings = readSettings()
        const workspaceRoot = await resolveWorkspaceRoot(ctx, exec)
        const meta = readEngineMeta(pluginRoot)
        const caps = probeCaps(ctx)
        let skillsParsed = 0
        let modelInvocableCount = 0
        try {
          const provider = createSkillProvider({ pluginRoot, rank: settings.skillRank, modelInvocable: settings.modelInvocableSkills })
          const listed = await provider.list()
          skillsParsed = listed.length
          modelInvocableCount = listed.filter((c) => c.invocation.modelInvocable).length
        } catch {
          skillsParsed = countSkills(pluginRoot)
        }
        let planningDetected = false
        try {
          planningDetected = Boolean(workspaceRoot) && fs.existsSync(path.join(workspaceRoot, '.planning'))
        } catch {
          planningDetected = false
        }
        return JSON.stringify({
          engineVersion: meta.engineVersion,
          runtimeMarker: meta.runtimeMarker,
          node: process.version,
          peers,
          planningDetected,
          workspaceRoot: workspaceRoot ?? null,
          caps,
          pluginRoot,
          engineRoot: path.join(pluginRoot, 'gsd-core'),
          skills: { parsed: skillsParsed, modelInvocableMode: settings.modelInvocableSkills, modelInvocableCount, coreSize: CORE_SKILLS.length },
          denyCount: DENY_SUBCOMMANDS.length,
          timeoutMs: settings.timeoutMs,
          maxOutputBytes: settings.maxOutputBytes,
        })
      } catch (error) {
        return JSON.stringify({ error: `gsd_status 失败：${error?.message || String(error)}` })
      }
    },
  })

  return [runTool, statusTool]
}

/**
 * 插件入口：apply 不抛异常（顶层 try/catch 兜底）。
 * @param {object} ctx Cordis 上下文
 * @param {object} [config] 行配置（volatile 字段可能为 Volatile<T> 包装）
 */
export function apply(ctx, config) {
  const logger = loggerOf(ctx, 'gsd')
  try {
    const caps = probeCaps(ctx)
    logger.info(`gsd caps: ${JSON.stringify(caps)}`)
    if (!caps.tools) {
      logger.warn('gsd: tools 服务不可用，跳过工具注册')
      return
    }

    const readSettings = () => resolveSettings(config)
    const initial = readSettings()
    const enginePath = enginePathOf(PLUGIN_ROOT)
    if (!fs.existsSync(enginePath)) logger.warn(`gsd: 引擎文件缺失（${enginePath}），gsd_run 将中文降级`)

    for (const definition of buildTools({ readSettings, ctx })) {
      try {
        ctx.tools.register(definition)
      } catch (error) {
        logger.warn(`gsd: 工具注册失败（${definition?.name}）：${error?.message || String(error)}`)
      }
    }

    const skills = resolveSkills(ctx)
    if (typeof skills?.registerProvider === 'function') {
      try {
        const register = () => skills.registerProvider(() => createSkillProvider({
          pluginRoot: PLUGIN_ROOT,
          rank: readSettings().skillRank,
          modelInvocable: readSettings().modelInvocableSkills,
          warn: (msg) => logger.warn(`gsd skills: ${msg}`),
        }))
        if (typeof ctx.effect === 'function') ctx.effect(register, 'gsd: skill provider')
        else register()
        // 目录解析指纹（构建日志/运行日志双处可查）
        Promise.resolve()
          .then(() => createSkillProvider({ pluginRoot: PLUGIN_ROOT, modelInvocable: readSettings().modelInvocableSkills }).list())
          .then((listed) => logger.info(`GSD_SKILLS_PARSED=${listed.length} modelInvocable=${listed.filter((c) => c.invocation.modelInvocable).length}`))
          .catch(() => logger.warn('gsd skills: 目录解析失败（不影响工具）'))
      } catch (error) {
        logger.warn(`gsd: skill provider 注册失败：${error?.message || String(error)}`)
      }
    } else {
      logger.info('gsd: skills 服务不可用，跳过 skill provider（工具仍可用）')
    }
  } catch (error) {
    try {
      logger.warn(`gsd: apply 降级：${error?.message || String(error)}`)
    } catch {
      // 日志也不可用时静默降级
    }
  }
}

export { SKILL_NAME_RE }
