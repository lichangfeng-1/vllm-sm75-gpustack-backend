/**
 * 中文优先（@local/dsh-zh-first）。
 *
 * Host-only 薄插件：经 DSH 公开服务 ctx.systemPrompt.section 注册唯一名 section
 * `local:zh-first`（order 1，紧跟 persona prefix order 0）：section 按 name 独立并存，
 * 不同名天然不受任何 preset 的同名 section（deployment:persona-*）覆盖，
 * standard/chat/minimal/ptc/cordis/ppt-master 全生效；不复制任何 preset。
 * 第二道保险：随包 AGENTS.template.md 由 seed 写入 $DSH_HOME/AGENTS.md（D5 汇总窗接线）。
 * 降级原则：缺 systemPrompt 服务 ⇒ inject 使其 inactive；apply 内探测 + try/catch，
 * 任何失败仅记警告，不抛异常、不拖垮 DSH（此时由 AGENTS.md 兜底）。
 * Config rule/order：volatile；rule 变更经 section text 回调每次 assemble 求值生效。
 * schemastery 优先动态 import 安装作用域 peer；不可解析时退化为最小等价 schema（零载体单测/降级不抛）。
 *
 * @module @local/dsh-zh-first
 */

/** 插件名（与 cordis.patch.yml 行 id `zh-first` 对应）。 */
export const name = 'zh-first'

/** 必需服务：仅 systemPrompt（缺失时 Cordis 置 inactive，不拖垮 DSH）。 */
export const inject = ['systemPrompt']

/** section 唯一名（不与 deployment:persona-* 撞名，避免被 preset 层同名覆盖）。 */
export const SECTION_NAME = 'local:zh-first'

/** 内置默认规则文本（设计 §3.3 原句；与 AGENTS.template.md 一致）。 */
export const DEFAULT_RULE =
  '语言首要规则：除非用户明确要求改用其他语言，否则始终使用中文（简体）与用户交流；代码、命令、配置、日志与专有名词保持原文。'

const noopLogger = Object.freeze({ info() {}, warn() {}, debug() {}, error() {} })

function loggerOf(ctx) {
  try {
    if (typeof ctx?.logger === 'function') return ctx.logger(name) || noopLogger
    if (ctx?.logger && typeof ctx.logger === 'object') return ctx.logger
  } catch {
    // 日志不可用不影响主流程
  }
  return noopLogger
}

function createVolatile(value) {
  let current = value
  const listeners = new Set()
  return {
    get: () => current,
    set(next) {
      current = next
      for (const listener of listeners) {
        try {
          listener(next)
        } catch {
          // 监听器异常不得影响配置读取
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

function createFallbackZ() {
  const makeSchema = (kind, opts = {}) => {
    const schema = (input) => invoke(kind, opts, input)
    schema.kind = kind
    schema.opts = opts
    schema.dict = opts.dict
    schema.meta = { ...(opts.meta || {}) }
    const withMeta = (patch) =>
      makeSchema(kind, { ...opts, ...patch, meta: { ...schema.meta, ...(patch.meta || {}) } })
    schema.min = (n) => withMeta({ min: n, meta: { min: n } })
    schema.max = (n) => withMeta({ max: n, meta: { max: n } })
    schema.default = (v) => withMeta({ default: v, meta: { default: v } })
    schema.description = (s) => withMeta({ description: s, meta: { description: s } })
    schema.role = (r) => withMeta({ role: r, meta: { role: r } })
    schema.volatile = () => withMeta({ volatile: true, meta: { volatile: true } })
    return schema
  }

  const invoke = (kind, opts, input) => {
    if (kind === 'object') {
      const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
      const out = {}
      for (const [key, child] of Object.entries(opts.dict || {})) {
        const raw = source[key]
        const value = invoke(child.kind, child.opts, raw)
        out[key] = child.meta?.volatile === true ? createVolatile(value) : value
      }
      return out
    }
    let value = input === undefined ? opts.default : input
    if (kind === 'number' && value !== undefined) {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError('配置值必须为数字')
      if (typeof opts.min === 'number' && value < opts.min) throw new RangeError(`配置值不得小于 ${opts.min}`)
      if (typeof opts.max === 'number' && value > opts.max) throw new RangeError(`配置值不得大于 ${opts.max}`)
    }
    if (kind === 'string' && value !== undefined && typeof value !== 'string') throw new TypeError('配置值必须为字符串')
    return value
  }

  return {
    object: (dict) => makeSchema('object', { dict }),
    string: () => makeSchema('string', {}),
    number: () => makeSchema('number', {}),
    boolean: () => makeSchema('boolean', {}),
  }
}

let peerZ = null
try {
  const mod = await import('@deepseek-ai/schemastery')
  const candidate = mod?.default ?? mod
  if (typeof candidate?.object === 'function') peerZ = candidate
} catch {
  // peer 不可解析：使用本地最小等价 schema（apply 与 Config 默认值仍可用）
}

/** 实际使用的 schema 工厂（真实 peer 优先；仅诊断用）。 */
export const z = peerZ ?? createFallbackZ()

/** 当前加载到的 peer 情况（仅诊断用）。 */
export const peers = Object.freeze({ schemastery: peerZ !== null })

/** 读取 Volatile<T> 引用或普通值。 */
export function readVolatile(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

/** Host Config：rule/order 均可热更（volatile）。 */
export const Config = z.object({
  rule: z
    .string()
    .default(DEFAULT_RULE)
    .description(
      '中文优先规则文本（volatile：修改后下一次 system prompt assemble 生效；置空则 section 文本为空）',
    )
    .volatile(),
  order: z
    .number()
    .default(1)
    .description('section 顺序号（默认 1＝紧跟 persona prefix order 0；apply 时读取，改动后需重载插件生效）')
    .volatile(),
})

function resolveSystemPrompt(ctx) {
  try {
    return ctx?.get?.('systemPrompt') ?? ctx?.systemPrompt
  } catch {
    return undefined
  }
}

/**
 * 插件入口：apply 不抛异常（顶层 try/catch 兜底）。
 * @param {object} ctx Cordis 上下文
 * @param {object} [config] 行配置（volatile 字段可能为 Volatile<T> 包装；可缺省）
 */
export function apply(ctx, config) {
  const logger = loggerOf(ctx)
  try {
    const systemPrompt = resolveSystemPrompt(ctx)
    const caps = { systemPrompt: typeof systemPrompt?.section === 'function' }
    logger.info(`zh-first caps: ${JSON.stringify(caps)}`)
    if (!caps.systemPrompt) {
      logger.warn('zh-first: systemPrompt 服务不可用，跳过语言 section')
      return
    }
    const rule = () => String(readVolatile(config?.rule) ?? DEFAULT_RULE)
    const order = () => {
      const n = Number(readVolatile(config?.order) ?? 1)
      return Number.isFinite(n) ? n : 1
    }
    const register = () =>
      systemPrompt.section({
        name: SECTION_NAME,
        order: order(),
        text: () => rule(),
        interpolate: false,
      })
    if (typeof ctx.effect === 'function') ctx.effect(register, 'zh-first: language section')
    else register()
  } catch (error) {
    try {
      logger.warn(`zh-first: systemPrompt.section unavailable, skip: ${error?.message || String(error)}`)
    } catch {
      // 日志也不可用时静默降级（由 seed 的 AGENTS.md 兜底）
    }
  }
}
