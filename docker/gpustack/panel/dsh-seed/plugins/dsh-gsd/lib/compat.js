/**
 * 唯一 DSH API 接触面（自 @local/dsh-lo26 lib/compat.js 移植）：
 * 定义工具（defineTool）、配置 schema（schemastery）、日志/服务能力探测（tools / skills / workingDirectory）。
 *
 * 生产环境动态加载 @deepseek-ai/dsh-tools 与 @deepseek-ai/schemastery；
 * 本地零载体单测或 peer 不可解析时退化为最小等价实现（不抛、不影响工具逻辑）。
 */
import fs from 'node:fs'

const noopLogger = Object.freeze({
  info() {},
  warn() {},
  debug() {},
  error() {},
})

let peerDefineTool = null
let peerZ = null
try {
  const mod = await import('@deepseek-ai/dsh-tools')
  if (typeof mod?.defineTool === 'function') peerDefineTool = mod.defineTool
} catch {
  // peer 不可解析：使用本地恒等实现
}
try {
  const mod = await import('@deepseek-ai/schemastery')
  const candidate = mod?.default ?? mod
  if (typeof candidate?.object === 'function') peerZ = candidate
} catch {
  // peer 不可解析：使用本地最小 schema 实现
}

/** 当前加载到的 peer 情况（仅诊断用）。 */
export const peers = Object.freeze({
  dshTools: peerDefineTool !== null,
  schemastery: peerZ !== null,
})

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
    const withMeta = (patch) => makeSchema(kind, { ...opts, ...patch, meta: { ...schema.meta, ...(patch.meta || {}) } })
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
    if (kind === 'boolean' && value !== undefined && typeof value !== 'boolean') throw new TypeError('配置值必须为布尔值')
    return value
  }

  return {
    object: (dict) => makeSchema('object', { dict }),
    string: () => makeSchema('string', {}),
    number: () => makeSchema('number', {}),
    boolean: () => makeSchema('boolean', {}),
  }
}

/** schemastery 兼容对象（真实 peer 优先）。 */
export const z = peerZ ?? createFallbackZ()

/** defineTool 兼容函数（真实 peer 优先；缺失时为恒等函数）。 */
export const defineTool = peerDefineTool ?? ((definition) => definition)

/** 读取 Volatile<T> 引用或普通值。 */
export function uv(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

/** 安全获取插件 logger（缺失时返回空实现）。 */
export function loggerOf(ctx, name = 'gsd') {
  try {
    if (typeof ctx?.logger === 'function') return ctx.logger(name) || noopLogger
    if (ctx?.logger && typeof ctx.logger === 'object') return ctx.logger
  } catch {
    // 日志不可用不影响主流程
  }
  return noopLogger
}

/** 解析 skills 服务（`ctx.get('skills')` 或 `ctx.skills`）。 */
export function resolveSkills(ctx) {
  try {
    return ctx?.get?.('skills') ?? ctx?.skills
  } catch {
    return undefined
  }
}

/** 同步探测 services 能力（只查存在性，不发网络、不抛）。 */
export function probeCaps(ctx) {
  const skills = resolveSkills(ctx)
  return {
    tools: typeof ctx?.tools?.register === 'function',
    skills: typeof skills?.registerProvider === 'function',
  }
}

/**
 * 尽力解析调用工作区根：exec.workspaceRoot / exec.cwd / workingDirectory.ensure(agent)。
 * 解析不到时返回 undefined（不阻塞调用）。
 */
export async function resolveWorkspaceRoot(ctx, exec) {
  try {
    if (typeof exec?.workspaceRoot === 'string' && exec.workspaceRoot.trim() !== '') return exec.workspaceRoot
    if (typeof exec?.cwd === 'string' && exec.cwd.trim() !== '') return exec.cwd
    if (exec?.agent !== undefined) {
      const wd = ctx?.get?.('workingDirectory') ?? ctx?.workingDirectory
      if (typeof wd?.ensure === 'function') {
        const cwd = await wd.ensure(exec.agent, exec.signal)
        if (typeof cwd === 'string' && cwd !== '') return cwd
      }
    }
  } catch {
    // 工作区根不可得：降级为无边界模式
  }
  return undefined
}

/** 供单测/诊断读取本地可执行性。 */
export function isExecutableSync(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}
