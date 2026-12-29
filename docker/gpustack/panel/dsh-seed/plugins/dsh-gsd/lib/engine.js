/**
 * gsd-tools 引擎子进程封装（@local/dsh-gsd）。
 *
 * 唯一引擎接触面：spawn(process.execPath, [<pluginRoot>/gsd-core/bin/gsd-tools.cjs, subcommand, ...args])。
 * 安全面（设计稿 §5）：子命令正则白名单＋deny 表（写宿主配置/网络/仓库变更类）、
 * 参数条数与长度上限、超时自 enforce（DSH 注册表不强制超时）、stdout 2MB 截断、stderr 末 4KB、
 * env 只透传 PATH/HOME/GSD_*（绝不透传面板 token/凭据类变量）、cwd 相对工作区根且拒 `..` 逃逸。
 * 所有失败路径返回中文可读文案，不抛异常拖垮宿主。
 */
import path from 'node:path'
import fs from 'node:fs'
import { spawn } from 'node:child_process'

export const SUBCOMMAND_RE = /^[a-z][a-z0-9-]{0,63}$/
export const MAX_ARGS = 32
export const MAX_ARG_CHARS = 512
export const DEFAULT_TIMEOUT_MS = 120000
export const MAX_TIMEOUT_MS = 600000
export const MIN_TIMEOUT_MS = 1000
export const DEFAULT_MAX_OUTPUT_BYTES = 2097152
export const STDERR_TAIL_BYTES = 4096

/** deny 表：引擎会写宿主配置/发起网络/变更仓库/长驻循环的子命令，DSH 插件模式一律中文拒绝。 */
export const DENY_SUBCOMMANDS = Object.freeze([
  // 安装器语义：DSH 下无宿主可装
  'install', 'uninstall', 'self-update', 'vendor', 'capability',
  // 写 GSD/宿主配置
  'migrate-config', 'config-set', 'config-set-model-profile', 'config-save-defaults', 'config-ensure-section',
  // 生成宿主配置文件（Claude 语义）
  'generate-claude-md', 'generate-claude-profile', 'generate-dev-preferences',
  // 宿主 hooks 目录扫描/恢复（无 hook 面，且涉及 wipe）
  'restore-custom-files',
  // 仓库变更类
  'git', 'commit', 'commit-docs-guard', 'commit-to-subrepo', 'pr-subrepo', 'select-revert-commits',
  // 外部网络
  'websearch',
  // 迁移/长驻循环
  'from-gsd2', 'loop',
])
const DENY_SET = new Set(DENY_SUBCOMMANDS)

/** 校验子命令；返回 null 或中文拒绝原因。 */
export function validateSubcommand(subcommand) {
  if (typeof subcommand !== 'string' || subcommand === '') return 'subcommand 必须为非空字符串'
  if (!SUBCOMMAND_RE.test(subcommand)) return 'subcommand 仅允许小写字母开头的 kebab 名（^[a-z][a-z0-9-]{0,63}$）'
  if (DENY_SET.has(subcommand)) return `该子命令在 DSH 插件模式不支持（写宿主配置/网络/仓库变更类）：${subcommand}`
  return null
}

/** 校验参数数组；返回 {error} 或 {args}。 */
export function normalizeArgs(input) {
  if (input === undefined || input === null) return { args: [] }
  if (!Array.isArray(input)) return { error: 'args 必须为字符串数组' }
  if (input.length > MAX_ARGS) return { error: `args 最多 ${MAX_ARGS} 项（收到 ${input.length} 项）` }
  for (const [i, item] of input.entries()) {
    if (typeof item !== 'string') return { error: `args[${i}] 必须为字符串` }
    if (item.length > MAX_ARG_CHARS) return { error: `args[${i}] 超过 ${MAX_ARG_CHARS} 字符上限（${item.length}）` }
  }
  return { args: input }
}

/**
 * 解析执行目录：cwd 为相对工作区根的相对路径；拒绝绝对路径与 `..` 逃逸。
 * 返回 {error} 或 {cwd}（workspaceRoot 本身可为 undefined→交由调用方决定）。
 */
export function resolveRunCwd({ cwdInput, workspaceRoot }) {
  if (cwdInput === undefined || cwdInput === null || cwdInput === '') {
    if (workspaceRoot === undefined || workspaceRoot === null || workspaceRoot === '') {
      return { error: '无法解析工作区目录（工具调用缺少工作区上下文，且未提供 cwd 参数）' }
    }
    return { cwd: workspaceRoot }
  }
  if (typeof cwdInput !== 'string') return { error: 'cwd 必须为字符串（相对工作区根的相对路径）' }
  if (path.isAbsolute(cwdInput) || /^[A-Za-z]:[\\/]/.test(cwdInput) || cwdInput.startsWith('~')) {
    return { error: 'cwd 必须是相对工作区根的相对路径（不接受绝对路径/家目录展开）' }
  }
  if (!workspaceRoot) return { error: '无法解析工作区目录（无工作区上下文时不能解析相对 cwd）' }
  const resolved = path.resolve(workspaceRoot, cwdInput)
  const rel = path.relative(workspaceRoot, resolved)
  if (rel === '') return { cwd: resolved }
  if (rel.startsWith('..') || path.isAbsolute(rel)) return { error: 'cwd 逃逸出工作区根，已拒绝' }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return { error: `cwd 目录不存在：${cwdInput}` }
  return { cwd: resolved }
}

/** env 白名单：仅 PATH/HOME/GSD_*；绝不透传面板 token/凭据类变量。 */
export function buildChildEnv(sourceEnv = process.env) {
  const env = {}
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue
    if (key === 'PATH' || key === 'HOME' || key.startsWith('GSD_')) env[key] = value
  }
  if (!('HOME' in env)) {
    try { env.HOME = process.env.HOME || process.env.USERPROFILE || '' } catch { env.HOME = '' }
  }
  // 不设置 GSD_RUNTIME：让 .gsd-runtime=dsh 安装标记生效（env 是第一优先级会遮蔽标记）
  delete env.GSD_RUNTIME
  return env
}

export function enginePathOf(pluginRoot) {
  return path.join(pluginRoot, 'gsd-core', 'bin', 'gsd-tools.cjs')
}

/** 读引擎元数据（VERSION/.gsd-runtime）；缺文件返回空串不抛。 */
export function readEngineMeta(pluginRoot) {
  const read = (p) => {
    try { return fs.readFileSync(p, 'utf8').trim() } catch { return '' }
  }
  return {
    engineVersion: read(path.join(pluginRoot, 'gsd-core', 'VERSION')),
    runtimeMarker: read(path.join(pluginRoot, 'gsd-core', '.gsd-runtime')),
  }
}

/**
 * 执行一次引擎子命令。返回结构化结果（不抛）：
 * { ok, exit, timedOut, spawnError, stdout, stdoutTruncated, stderrTail, durationMs }
 */
export function runGsd({
  pluginRoot,
  enginePath = enginePathOf(pluginRoot),
  execPath = process.execPath,
  subcommand,
  args = [],
  cwd,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  env = process.env,
}) {
  return new Promise((resolve) => {
    const started = Date.now()
    const rejected = (spawnError) => resolve({ ok: false, exit: null, timedOut: false, spawnError, stdout: '', stdoutTruncated: false, stderrTail: '', durationMs: Date.now() - started })
    let child
    try {
      child = spawn(execPath, [enginePath, subcommand, ...args], {
        cwd: cwd || undefined,
        env: buildChildEnv(env),
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: Math.min(Math.max(timeoutMs, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS),
        windowsHide: true,
      })
    } catch (error) {
      rejected(error?.message || String(error))
      return
    }
    let outChunks = []
    let outBytes = 0
    let truncated = false
    let errTail = ''
    let timedOut = false
    const killTimer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL') } catch { /* 已退出 */ } }, Math.min(Math.max(timeoutMs, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS) + 1000)
    child.stdout.on('data', (chunk) => {
      if (outBytes >= maxOutputBytes) { truncated = true; return }
      outBytes += chunk.length
      if (outBytes > maxOutputBytes) { truncated = true; outChunks.push(chunk.subarray(0, chunk.length - (outBytes - maxOutputBytes))) } else outChunks.push(chunk)
    })
    child.stderr.on('data', (chunk) => {
      errTail = (errTail + chunk.toString('utf8')).slice(-STDERR_TAIL_BYTES)
    })
    child.on('error', (error) => {
      clearTimeout(killTimer)
      const message = error?.code === 'ETIMEDOUT' ? 'spawn timeout' : error?.message || String(error)
      const stdout = Buffer.concat(outChunks).toString('utf8')
      resolve({ ok: false, exit: null, timedOut: timedOut || error?.code === 'ETIMEDOUT', spawnError: message, stdout, stdoutTruncated: truncated, stderrTail: errTail, durationMs: Date.now() - started })
    })
    child.on('close', (code, signal) => {
      clearTimeout(killTimer)
      const stdout = Buffer.concat(outChunks).toString('utf8')
      const elapsed = Date.now() - started
      const effectiveTimeout = Math.min(Math.max(timeoutMs, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS)
      // spawn 的 timeout 选项以信号杀子进程：exit code 为 null 且有信号且耗时达到超时带 → 判超时
      const signalTimeout = code === null && Boolean(signal) && elapsed >= effectiveTimeout - 50
      const wasTimeout = timedOut || signalTimeout
      resolve({
        ok: !wasTimeout && code === 0,
        exit: code,
        timedOut: wasTimeout,
        spawnError: null,
        stdout,
        stdoutTruncated: truncated,
        stderrTail: errTail,
        durationMs: elapsed,
      })
    })
  })
}

/** 把结构化结果渲染成工具返回文本（成功＝stdout；失败＝中文头＋stderr 末 4KB＋stdout 摘要）。 */
export function formatRunResult(result, { subcommand, timeoutMs }) {
  if (result.timedOut || result.spawnError === 'spawn timeout') {
    return `gsd_run 失败：子命令 ${subcommand} 超过 ${timeoutMs} ms 已终止（可先调 gsd_status 排障，或在插件设置调大 timeoutMs）`
  }
  if (result.spawnError) {
    return `gsd_run 失败：无法启动 GSD 引擎子进程（${result.spawnError}）`
  }
  const truncatedMark = result.stdoutTruncated ? `\n…[stdout 已按上限截断]` : ''
  if (result.ok) return `${result.stdout}${truncatedMark}`
  const stdoutHead = String(result.stdout || '').slice(0, 2000)
  return [
    `gsd_run 失败：子命令 ${subcommand} 退出码 ${result.exit ?? '未知'}（耗时 ${result.durationMs} ms）`,
    result.stderrTail ? `--- stderr（末 ${STDERR_TAIL_BYTES} 字节）---\n${result.stderrTail}` : '--- 无 stderr ---',
    stdoutHead ? `--- stdout 摘要 ---\n${stdoutHead}${truncatedMark}` : '',
  ].filter(Boolean).join('\n')
}
