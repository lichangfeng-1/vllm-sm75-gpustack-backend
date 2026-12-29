#!/usr/bin/env node
/**
 * sync-ppt-preset.mjs — keep the `preset-ppt-master` block of
 * dsh-seed/plugins/dsh-ppt-master/cordis.patch.yml in step with the shipped
 * `standard` preset of `@deepseek-ai/dsh-web-app`.
 *
 * Design (§3.1.3 / §4.3): a preset does not inherit another preset, so the
 * dedicated "PPT Master" preset restates the shipped `standard` plugin list
 * plus the `ppt-master-skill` row. This generator is the single writer of that
 * block; `--check` is the drift gate (exit 1 + unified diff when stale).
 * Zero third-party dependencies: the standard preset is read as a line-oriented
 * YAML subset (nested lists / mappings / block scalars / `!!js` tags).
 *
 * Usage:
 *   node dsh-seed/tools/sync-ppt-preset.mjs --check [--standard <standard.patch.yml>] [--patch <cordis.patch.yml>]
 *   node dsh-seed/tools/sync-ppt-preset.mjs --write [--standard <standard.patch.yml>] [--patch <cordis.patch.yml>]
 *   node dsh-seed/tools/sync-ppt-preset.mjs --refresh-bundled [--skills-source <dir>]
 *
 * Defaults (inside the panel image / seeded tree):
 *   standard: $DSH_INSTALL_DIR/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml
 *             otherwise /opt/harness/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml
 *   patch:    ../plugins/dsh-ppt-master/cordis.patch.yml (relative to this script)
 *   skills:   $DSH_INSTALL_DIR/node_modules/@deepseek-ai/dsh-agent-preset/skills
 *             otherwise /opt/harness/node_modules/@deepseek-ai/dsh-agent-preset/skills
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url))
export const SEED_DIR = path.resolve(TOOL_DIR, '..')
export const PLUGIN_DIR = path.join(SEED_DIR, 'plugins', 'dsh-ppt-master')
export const DEFAULT_PATCH_PATH = path.join(PLUGIN_DIR, 'cordis.patch.yml')
export const BUNDLED_SKILLS_DIR = path.join(PLUGIN_DIR, 'bundled-skills')

export const PRESET_ROW_ID = 'preset-ppt-master'
export const PRESET_ID = 'ppt-master'
export const PRESET_NAME = 'PPT Master'
export const PRESET_ORDER = 9
export const PRESET_DESCRIPTION =
  "Generates natively editable PPTX decks with the PPT Master skill; the session's permissions are pinned to Full access."
export const SKILL_ROW_ID = 'ppt-master-skill'
export const SKILL_ROW_NAME = '@local/dsh-ppt-master/preset'
export const INSERT_AFTER_ID = 'tool-skill'
export const PRESET_DISABLED_EXPR = "!ctx.get('agentPresets')"
export const BEGIN_MARK = '# BEGIN preset-ppt-master'
export const END_MARK = '# END preset-ppt-master'
export const GENERATED_PREFIX = '# @generated from standard.sha256='

/**
 * The fork's multi-strategy `skill-filesystem.customSkillDirs` expression: local
 * `bundled-skills/` snapshot, `$DSH_INSTALL_DIR`, an ancestor walk from the host
 * executable/entry script, and module resolution from `baseUrl`; never throws.
 */
export const CUSTOM_SKILL_DIRS_EXPR =
  `(() => { try { const p = process.getBuiltinModule('node:path'), m = process.getBuiltinModule('node:module'), f = process.getBuiltinModule('node:fs'); const ok = (d) => { try { return !!d && f.existsSync(p.join(d, 'dsh-doc', 'SKILL.md')) } catch { return false } }; const fromAnchor = (anchor) => { try { return p.join(p.dirname(m.createRequire(anchor).resolve('@deepseek-ai/dsh-agent-preset/package.json')), 'skills') } catch { return null } }; const candidates = []; if (typeof baseUrl !== 'undefined') { const a = fromAnchor(baseUrl); if (a) candidates.push(a) } if (process.env.DSH_INSTALL_DIR) { const b = fromAnchor(p.join(process.env.DSH_INSTALL_DIR, 'entry.js')); if (b) candidates.push(b) } for (const anchor of [process.execPath].concat(process.argv.slice(1, 2))) { try { let d = p.dirname(anchor); for (let i = 0; i < 8 && d && d !== p.dirname(d); i++) { candidates.push(p.join(d, 'node_modules', '@deepseek-ai', 'dsh-agent-preset', 'skills')); candidates.push(p.join(d, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-agent-preset', 'skills')); d = p.dirname(d) } } catch {} } if (typeof baseUrl !== 'undefined') { const c = p.join(p.dirname(baseUrl), 'bundled-skills'); if (f.existsSync(c)) candidates.push(c) } const found = candidates.find(ok); return found ? [found] : [] } catch { return [] } })()`

export function defaultInstallDir() {
  return process.env.DSH_INSTALL_DIR || '/opt/harness'
}

export function defaultStandardPath() {
  return path.join(defaultInstallDir(), 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml')
}

export function defaultBundledSkillsSource() {
  return path.join(defaultInstallDir(), 'node_modules', '@deepseek-ai', 'dsh-agent-preset', 'skills')
}

export function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex')
}

function normalize(text) {
  return String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
}

function indentOf(line) {
  const m = /^([ \t]*)/.exec(line)
  return m ? m[1].length : 0
}

function quoteYaml(value) {
  return "'" + String(value).replace(/'/g, "''") + "'"
}

function isCommentOrBlank(line) {
  const trimmed = line.trim()
  return trimmed === '' || trimmed.startsWith('#')
}

/**
 * Read the `preset-standard.config.plugins` row list out of the shipped
 * `standard.patch.yml` (line-oriented; throws when the shape is unexpected so
 * a DSH upgrade that renames/removes rows fails loudly).
 * @returns `{ sha, text, itemIndent, pluginsIndent, items }` where each item is
 *   `{ id, lines }` (lines keep the source indentation).
 */
export function extractStandardPlugins(standardYamlText) {
  const text = normalize(standardYamlText)
  const lines = text.split('\n')
  const rowIdx = lines.findIndex((line) => /^\s*-\s+id:\s*['"]?preset-standard['"]?\s*(?:#.*)?$/.test(line))
  if (rowIdx < 0) throw new Error('standard preset: row "- id: preset-standard" not found')
  let pluginsIdx = -1
  for (let i = rowIdx + 1; i < lines.length; i++) {
    if (/^\s*plugins:\s*(?:#.*)?$/.test(lines[i])) {
      pluginsIdx = i
      break
    }
    if (!isCommentOrBlank(lines[i]) && indentOf(lines[i]) <= indentOf(lines[rowIdx])) break
  }
  if (pluginsIdx < 0) throw new Error('standard preset: "plugins:" list not found under preset-standard')
  const pluginsIndent = indentOf(lines[pluginsIdx])

  let end = lines.length
  for (let i = pluginsIdx + 1; i < lines.length; i++) {
    const line = lines[i]
    if (isCommentOrBlank(line)) continue
    if (indentOf(line) <= pluginsIndent) {
      end = i
      break
    }
  }
  const listLines = lines.slice(pluginsIdx + 1, end)
  while (listLines.length > 0 && listLines[listLines.length - 1].trim() === '') listLines.pop()
  if (listLines.length === 0) throw new Error('standard preset: the "plugins:" list is empty')

  const first = listLines.find((line) => !isCommentOrBlank(line))
  const itemMatch = first && /^(\s*)-\s+id:\s*(\S+)\s*(?:#.*)?$/.exec(first)
  if (!itemMatch) throw new Error('standard preset: the "plugins:" list does not start with a "- id:" item')
  const itemIndent = itemMatch[1].length
  if (itemIndent <= pluginsIndent) throw new Error('standard preset: plugin rows are not indented under "plugins:"')

  const items = []
  let current = null
  const itemRe = new RegExp(`^${' '.repeat(itemIndent)}-\\s+id:\\s*(\\S+)\\s*(?:#.*)?$`)
  for (const line of listLines) {
    const m = itemRe.exec(line)
    if (m) {
      current = { id: m[1].replace(/^['"]|['"]$/g, ''), lines: [line] }
      items.push(current)
    } else if (current) {
      current.lines.push(line)
    } else if (!isCommentOrBlank(line)) {
      throw new Error(`standard preset: unexpected line before the first plugin row: ${line}`)
    }
  }
  if (items.length === 0) throw new Error('standard preset: no plugin rows parsed')
  return { sha: sha256(text), text, itemIndent, pluginsIndent, items }
}

function replaceCustomSkillDirs(item, expr) {
  const lines = item.lines.slice()
  const keyIdx = lines.findIndex((line) => /^\s*customSkillDirs:\s*(.*)$/.test(line))
  if (keyIdx < 0) throw new Error('standard preset: the skill-filesystem row has no "customSkillDirs" key')
  const keyIndent = indentOf(lines[keyIdx])
  const replacement = `${' '.repeat(keyIndent)}customSkillDirs: !!js "${expr}"`
  const inline = /^\s*customSkillDirs:\s*(.*)$/.exec(lines[keyIdx])[1].trim()
  if (inline !== '') {
    lines[keyIdx] = replacement
    return lines
  }
  // Block list form: drop the nested `- !!js ...` entries (and blank lines) under the key.
  let stop = keyIdx + 1
  while (stop < lines.length) {
    const line = lines[stop]
    if (line.trim() === '') {
      stop += 1
      continue
    }
    if (indentOf(line) > keyIndent) {
      stop += 1
      continue
    }
    break
  }
  lines.splice(keyIdx, stop - keyIdx, replacement)
  return lines
}

/**
 * Pure generator: standard preset YAML text -> the `preset-ppt-master` block
 * (including its BEGIN/END marker lines and the `@generated` sha comment).
 */
export function generatePresetBlock(standardYamlText, options = {}) {
  const {
    presetRowId = PRESET_ROW_ID,
    presetId = PRESET_ID,
    presetName = PRESET_NAME,
    presetOrder = PRESET_ORDER,
    description = PRESET_DESCRIPTION,
    skillRowId = SKILL_ROW_ID,
    skillRowName = SKILL_ROW_NAME,
    insertAfterId = INSERT_AFTER_ID,
    customSkillDirsExpr = CUSTOM_SKILL_DIRS_EXPR,
    markBegin = BEGIN_MARK,
    markEnd = END_MARK,
  } = options

  const parsed = extractStandardPlugins(standardYamlText)
  const pad = ' '.repeat(parsed.itemIndent)
  const items = parsed.items.map((item) => ({ id: item.id, lines: item.lines.slice() }))

  const fsIdx = items.findIndex((item) => item.id === 'skill-filesystem')
  if (fsIdx < 0) throw new Error('standard preset: no "skill-filesystem" row')
  items[fsIdx].lines = replaceCustomSkillDirs(items[fsIdx], customSkillDirsExpr)

  const afterIdx = items.findIndex((item) => item.id === insertAfterId)
  if (afterIdx < 0) throw new Error(`standard preset: no "${insertAfterId}" row to insert the skill row after`)
  items.splice(afterIdx + 1, 0, {
    id: skillRowId,
    lines: [`${pad}- id: ${skillRowId}`, `${pad}  name: ${quoteYaml(skillRowName)}`],
  })

  const body = items.flatMap((item) => item.lines)
  const out = [
    `    ${markBegin} (generated by dsh-seed/tools/sync-ppt-preset.mjs; do not edit by hand)`,
    `    ${GENERATED_PREFIX}${parsed.sha}`,
    `    - id: ${presetRowId}`,
    `      name: '@deepseek-ai/dsh-agent-preset'`,
    `      disabled: !!js "${PRESET_DISABLED_EXPR}"`,
    `      config:`,
    `        id: ${presetId}`,
    `        name: ${presetName}`,
    `        description: ${description}`,
    `        order: ${presetOrder}`,
    `        plugins:`,
    ...body,
    `    ${markEnd}`,
  ]
  return out.join('\n')
}

function locateMarkers(patchText) {
  const text = normalize(patchText)
  const lines = text.split('\n')
  const begins = []
  const ends = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(BEGIN_MARK)) begins.push(i)
    if (lines[i].includes(END_MARK)) ends.push(i)
  }
  if (begins.length !== 1) throw new Error(`expected exactly one "${BEGIN_MARK}" marker, found ${begins.length}`)
  if (ends.length !== 1) throw new Error(`expected exactly one "${END_MARK}" marker, found ${ends.length}`)
  if (ends[0] <= begins[0]) throw new Error('preset-ppt-master markers are out of order')
  return { text, lines, beginIdx: begins[0], endIdx: ends[0] }
}

/** Extract the current generated block (markers inclusive) from cordis.patch.yml. */
export function extractPresetBlock(patchText) {
  const { lines, beginIdx, endIdx } = locateMarkers(patchText)
  return lines.slice(beginIdx, endIdx + 1).join('\n')
}

/** Replace the block between the markers with `block`, preserving everything else. */
export function replacePresetBlock(patchText, block) {
  const { text, lines, beginIdx, endIdx } = locateMarkers(patchText)
  const blockLines = normalize(block).split('\n')
  const next = [...lines.slice(0, beginIdx), ...blockLines, ...lines.slice(endIdx + 1)].join('\n')
  const hadTrailingNewline = text.endsWith('\n')
  if (hadTrailingNewline && !next.endsWith('\n')) return next + '\n'
  if (!hadTrailingNewline && next.endsWith('\n')) return next.slice(0, -1)
  return next
}

function lcsOps(a, b) {
  const n = a.length
  const m = b.length
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const ops = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: ' ', line: a[i], oldNo: i + 1, newNo: j + 1 })
      i += 1
      j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      ops.push({ type: '-', line: a[i], oldNo: i + 1, newNo: null })
      i += 1
    } else {
      ops.push({ type: '+', line: b[j], oldNo: null, newNo: j + 1 })
      j += 1
    }
  }
  while (i < n) ops.push({ type: '-', line: a[i], oldNo: i + 1, newNo: null }), (i += 1)
  while (j < m) ops.push({ type: '+', line: b[j], oldNo: null, newNo: j + 1 }), (j += 1)
  return ops
}

/** Minimal unified diff (3 lines of context) with `@@ -a,b +c,d @@` hunks. */
export function unifiedDiff(oldText, newText, oldLabel = 'current', newLabel = 'generated', context = 3) {
  const a = normalize(oldText).split('\n')
  const b = normalize(newText).split('\n')
  const ops = lcsOps(a, b)
  const changed = []
  for (let k = 0; k < ops.length; k++) if (ops[k].type !== ' ') changed.push(k)
  if (changed.length === 0) return ''
  const ranges = []
  let start = changed[0]
  let last = changed[0]
  for (const k of changed.slice(1)) {
    if (k - last <= context * 2 + 1) {
      last = k
    } else {
      ranges.push([start, last])
      start = k
      last = k
    }
  }
  ranges.push([start, last])
  const out = [`--- ${oldLabel}`, `+++ ${newLabel}`]
  for (const [lo, hi] of ranges) {
    const from = Math.max(0, lo - context)
    const to = Math.min(ops.length - 1, hi + context)
    const slice = ops.slice(from, to + 1)
    const oldStart = slice.find((op) => op.oldNo !== null)?.oldNo ?? 0
    const newStart = slice.find((op) => op.newNo !== null)?.newNo ?? 0
    const oldCount = slice.filter((op) => op.type !== '+').length
    const newCount = slice.filter((op) => op.type !== '-').length
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)
    for (const op of slice) out.push(`${op.type}${op.line}`)
  }
  return out.join('\n') + '\n'
}

export function listFiles(dir, rel = '') {
  const out = []
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listFiles(dir, nextRel))
    else if (entry.isFile()) out.push(nextRel)
  }
  return out.sort()
}

/** Copy `<skillsSource>/{dsh-doc,dsh-upgrade-plugin}` over `bundled-skills/`. */
export function refreshBundledSkills(skillsSource, target = BUNDLED_SKILLS_DIR) {
  if (!fs.existsSync(skillsSource)) throw new Error(`skills source not found: ${skillsSource}`)
  const copied = []
  for (const name of ['dsh-doc', 'dsh-upgrade-plugin']) {
    const from = path.join(skillsSource, name)
    if (!fs.existsSync(from)) throw new Error(`skills source is missing ${name}/: ${skillsSource}`)
    const to = path.join(target, name)
    fs.rmSync(to, { recursive: true, force: true })
    fs.cpSync(from, to, { recursive: true })
    copied.push(...listFiles(to).map((rel) => `${name}/${rel}`))
  }
  return { copied: copied.length, target }
}

function parseArgs(argv) {
  const args = { mode: null, standard: null, patch: null, skillsSource: null, help: false }
  const take = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} requires a value`)
    return argv[i + 1]
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--check') args.mode = args.mode ?? 'check'
    else if (arg === '--write') args.mode = 'write'
    else if (arg === '--refresh-bundled') args.mode = 'refresh-bundled'
    else if (arg === '--standard') args.standard = take(i++, '--standard')
    else if (arg.startsWith('--standard=')) args.standard = arg.slice('--standard='.length)
    else if (arg === '--patch') args.patch = take(i++, '--patch')
    else if (arg.startsWith('--patch=')) args.patch = arg.slice('--patch='.length)
    else if (arg === '--skills-source') args.skillsSource = take(i++, '--skills-source')
    else if (arg.startsWith('--skills-source=')) args.skillsSource = arg.slice('--skills-source='.length)
    else if (arg === '--help' || arg === '-h') args.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return args
}

function usage() {
  return [
    'Usage:',
    '  node sync-ppt-preset.mjs --check  [--standard <standard.patch.yml>] [--patch <cordis.patch.yml>]',
    '  node sync-ppt-preset.mjs --write  [--standard <standard.patch.yml>] [--patch <cordis.patch.yml>]',
    '  node sync-ppt-preset.mjs --refresh-bundled [--skills-source <dir>]',
  ].join('\n')
}

export function run(argv, log = console.log, error = console.error) {
  const args = parseArgs(argv)
  if (args.help) {
    log(usage())
    return 0
  }
  if (args.mode === 'refresh-bundled') {
    const source = args.skillsSource || defaultBundledSkillsSource()
    const result = refreshBundledSkills(source)
    log(`SYNC_PPT_BUNDLED_OK files=${result.copied} source=${source}`)
    return 0
  }

  const mode = args.mode || 'check'
  const standardPath = args.standard || defaultStandardPath()
  const patchPath = args.patch || DEFAULT_PATCH_PATH
  if (!fs.existsSync(standardPath)) {
    error(`sync-ppt-preset: standard preset not found: ${standardPath}`)
    return 2
  }
  if (!fs.existsSync(patchPath)) {
    error(`sync-ppt-preset: patch file not found: ${patchPath}`)
    return 2
  }
  const standardText = fs.readFileSync(standardPath, 'utf8')
  const patchText = fs.readFileSync(patchPath, 'utf8')
  const block = generatePresetBlock(standardText)
  const standardSha = sha256(normalize(standardText))
  const rowCount = extractStandardPlugins(standardText).items.length + 1

  if (mode === 'write') {
    const next = replacePresetBlock(patchText, block)
    if (next === patchText) {
      log(`SYNC_PPT_PRESET_OK mode=write unchanged standard.sha256=${standardSha} rows=${rowCount} patch=${patchPath}`)
      return 0
    }
    fs.writeFileSync(patchPath, next, 'utf8')
    log(`SYNC_PPT_PRESET_WRITTEN standard.sha256=${standardSha} rows=${rowCount} bytes ${Buffer.byteLength(patchText, 'utf8')} -> ${Buffer.byteLength(next, 'utf8')} patch=${patchPath}`)
    return 0
  }

  const current = extractPresetBlock(patchText)
  if (normalize(current) === normalize(block)) {
    log(`SYNC_PPT_PRESET_OK mode=check standard.sha256=${standardSha} rows=${rowCount} patch=${patchPath}`)
    return 0
  }
  error(`sync-ppt-preset: DRIFT — the preset-ppt-master block in ${patchPath} does not match ${standardPath}`)
  error('  run with --write to regenerate, then bump the package version and re-pack.')
  error(unifiedDiff(current, block, `${patchPath} (current)`, `generated from ${standardPath} (standard.sha256=${standardSha})`))
  return 1
}

function isMain() {
  const entry = process.argv[1]
  if (!entry) return false
  const resolve = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p))
  return resolve(entry) === resolve(fileURLToPath(import.meta.url))
}

if (isMain()) {
  try {
    process.exitCode = run(process.argv.slice(2))
  } catch (cause) {
    console.error(`sync-ppt-preset: ${String(cause?.message ?? cause)}`)
    process.exitCode = 2
  }
}
