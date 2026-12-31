/**
 * GSD 技能 provider（@local/dsh-gsd）。
 *
 * 扫描 <pluginRoot>/skills/<gsd-*>/SKILL.md（73 项，投影自上游，正文 GSD 原文＋固定「DSH 宿主说明」追加段）。
 * frontmatter 解析兼容双引号长行与未知键（argument-hint/effort 丢弃；allowed-tools 为 Claude 工具名，DSH 不消费，丢弃不改正文）。
 * modelInvocableSkills 目录体积门：'core'（默认，约 20 项主循环）/'all'（73 全入）/'none'（全部仅用户面），
 * 降低 73×~40–60 token 的固定目录成本（设计稿 §6.3）。解析失败的文件跳过＋warn，不抛（provider 契约）。
 */
import fs from 'node:fs'
import path from 'node:path'

export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const PROVIDER_NAME = 'dsh-gsd'

/** core 档默认子集（主循环工作流 20 项，实测目录名零失败）。 */
export const CORE_SKILLS = Object.freeze([
  'gsd-new-project', 'gsd-new-milestone', 'gsd-explore', 'gsd-discuss-phase', 'gsd-plan-phase',
  'gsd-execute-phase', 'gsd-verify-work', 'gsd-code-review', 'gsd-debug', 'gsd-quick',
  'gsd-fast', 'gsd-ship', 'gsd-progress', 'gsd-health', 'gsd-help',
  'gsd-pause-work', 'gsd-resume-work', 'gsd-add-tests', 'gsd-map-codebase', 'gsd-autonomous',
])
const CORE_SET = new Set(CORE_SKILLS)

/** 解析 SKILL.md 的简化 YAML frontmatter（name/description 等单行标量；双引号 JSON 反转义）。 */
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

function normalizeMode(mode) {
  const m = String(mode ?? 'core').trim().toLowerCase()
  return m === 'all' || m === 'none' ? m : 'core'
}

/**
 * 构造 dsh-gsd skill provider。list 进程内缓存一次（静态目录）；get 现读正文。
 * @param {{ pluginRoot: string, rank?: number, modelInvocable?: string, warn?: (msg: string) => void }} options
 */
export function createSkillProvider({ pluginRoot, rank = 600, modelInvocable = 'core', warn = () => {} } = {}) {
  const skillsDir = path.join(pluginRoot, 'skills')
  const mode = normalizeMode(modelInvocable)
  let cache = null

  const loadEntry = (dirName) => {
    const file = path.join(skillsDir, dirName, 'SKILL.md')
    const raw = fs.readFileSync(file, 'utf8')
    const { data, body } = parseSkillFrontmatter(raw)
    const name = typeof data.name === 'string' && data.name !== '' ? data.name : dirName
    const description = typeof data.description === 'string' ? data.description.trim() : ''
    return { dirName, file, name, description, body }
  }

  const summaryOf = (entry) => ({
    name: entry.name,
    description: entry.description,
    invocation: { modelInvocable: mode === 'all' || (mode === 'core' && CORE_SET.has(entry.name)), userInvocable: true },
    source: 'bundled',
    provider: PROVIDER_NAME,
    resourceBase: { kind: 'directory', path: path.join(skillsDir, entry.dirName) },
    rank,
    locator: entry.file,
  })

  const scan = () => {
    if (cache) return cache
    const entries = []
    let dirNames = []
    try {
      dirNames = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    } catch (error) {
      warn(`技能目录不可读：${skillsDir}（${error?.message || String(error)}）`)
      cache = []
      return cache
    }
    for (const dirName of dirNames.sort()) {
      try {
        const entry = loadEntry(dirName)
        if (!SKILL_NAME_RE.test(entry.name)) { warn(`技能名不合文法，跳过：${dirName}（${entry.name}）`); continue }
        if (entry.description === '') { warn(`技能缺 description，跳过：${dirName}`); continue }
        entries.push(entry)
      } catch (error) {
        warn(`技能解析失败，跳过：${dirName}（${error?.message || String(error)}）`)
      }
    }
    cache = entries
    return entries
  }

  return {
    name: PROVIDER_NAME,
    async list() {
      return scan().map(summaryOf)
    },
    async get(candidate) {
      const wanted = candidate?.name
      if (typeof wanted !== 'string' || wanted === '') return undefined
      const entry = scan().find((e) => e.name === wanted)
      if (!entry) return undefined
      let loaded
      try {
        loaded = loadEntry(entry.dirName)
      } catch (error) {
        throw new Error(`读取 skill 文件失败：${entry.file}（${error?.message || String(error)}）`)
      }
      return { ...summaryOf(loaded), content: loaded.body }
    },
  }
}

/** 供构建断言/排障：解析条数（不建 provider 全对象）。 */
export function countSkills(pluginRoot) {
  const skillsDir = path.join(pluginRoot, 'skills')
  try {
    return fs.readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsDir, d.name, 'SKILL.md'))).length
  } catch {
    return 0
  }
}
