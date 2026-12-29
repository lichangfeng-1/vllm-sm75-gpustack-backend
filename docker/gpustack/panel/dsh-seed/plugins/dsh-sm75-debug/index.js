/**
 * SM75 调试手册（@local/dsh-sm75-debug）。
 *
 * Host-only 薄插件：经 DSH 公开服务 ctx.skills.registerProvider 注册一个 skill provider
 * （rank 600，对齐 dsh-skill BUNDLED_SKILL_RANK），投递随包 skill `gpu-debug-playbook`
 * （SKILL.md＋CHANGELOG.md＋references×12＋scripts×4＋assets×3，全部文本资产）。
 * 降级原则：缺 skills 服务 ⇒ inject 使其 inactive（apply 内探测到缺失也只记日志返回，不抛）；
 * provider list() 读文件失败返回 []；get() 读不到文件抛标准错（registry 标 SKILL_READ_FAILED）。
 * 无 Config、无 client、无事件/网络/工作区路径依赖；scripts 纯 Python stdlib，参数一律调用方传入。
 *
 * @module @local/dsh-sm75-debug
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 插件名（与 cordis.patch.yml 行 id `sm75-debug-skill` 对应）。 */
export const name = 'sm75-debug-skill'

/** 必需服务：仅 skills（缺失时 Cordis 置 inactive，不拖垮 DSH）。 */
export const inject = ['skills']

const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url))
const SKILL_NAME = 'gpu-debug-playbook'
const SKILL_PROVIDER = 'dsh-sm75-debug'
const SKILL_RANK = 600
const SKILL_ROOT = path.join(PLUGIN_ROOT, 'skills', SKILL_NAME)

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

/** 解析 SKILL.md 的简化 YAML frontmatter（name/description 等单行标量；同 dsh-lo26 形制）。 */
export function parseSkillFrontmatter(raw) {
  const text = String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  if (!match) return { data: {}, body: text.trim() }
  const data = {}
  for (const line of match[1].split('\n')) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (!m) continue
    let value = m[2].trim()
    if (value.startsWith('"') && value.endsWith('"')) {
      try {
        value = JSON.parse(value)
      } catch {
        value = value.slice(1, -1)
      }
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1)
    }
    data[m[1]] = value
  }
  return { data, body: match[2].trim() }
}

/** 构造 gpu-debug-playbook skill provider（rank 默认 600，对齐 BUNDLED_SKILL_RANK）。 */
export function createSkillProvider({ rank = SKILL_RANK, skillRoot = SKILL_ROOT } = {}) {
  const dir = skillRoot
  const file = path.join(dir, 'SKILL.md')
  const load = () => {
    const raw = fs.readFileSync(file, 'utf8')
    return parseSkillFrontmatter(raw)
  }
  const summaryOf = (data) => ({
    name: typeof data.name === 'string' && data.name !== '' ? data.name : SKILL_NAME,
    description: typeof data.description === 'string' ? data.description : '',
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'bundled',
    provider: SKILL_PROVIDER,
    resourceBase: { kind: 'directory', path: dir },
    path: file,
  })
  return {
    name: SKILL_PROVIDER,
    async list() {
      try {
        const { data } = load()
        const summary = summaryOf(data)
        if (summary.description === '') return []
        return [{ ...summary, rank, locator: file }]
      } catch {
        return []
      }
    },
    async get(candidate) {
      if (candidate?.name !== undefined && candidate.name !== SKILL_NAME) return undefined
      let loaded
      try {
        loaded = load()
      } catch (error) {
        throw new Error(`读取 skill 文件失败：${file}（${error?.message || String(error)}）`)
      }
      const summary = summaryOf(loaded.data)
      return { ...summary, description: summary.description, content: loaded.body }
    },
  }
}

function resolveSkills(ctx) {
  try {
    return ctx?.get?.('skills') ?? ctx?.skills
  } catch {
    return undefined
  }
}

/**
 * 插件入口：apply 不抛异常（顶层 try/catch 兜底）。
 * @param {object} ctx Cordis 上下文
 */
export function apply(ctx) {
  const logger = loggerOf(ctx)
  try {
    const skills = resolveSkills(ctx)
    const caps = { skills: typeof skills?.registerProvider === 'function' }
    logger.info(`sm75-debug caps: ${JSON.stringify(caps)}`)
    if (!caps.skills) {
      logger.warn('sm75-debug: skills 服务不可用，跳过 skill provider')
      return
    }
    const register = () => skills.registerProvider(() => createSkillProvider({ rank: SKILL_RANK }))
    if (typeof ctx.effect === 'function') ctx.effect(register, 'sm75-debug: skill provider')
    else register()
  } catch (error) {
    try {
      logger.warn(`sm75-debug: apply 降级：${error?.message || String(error)}`)
    } catch {
      // 日志也不可用时静默降级
    }
  }
}
