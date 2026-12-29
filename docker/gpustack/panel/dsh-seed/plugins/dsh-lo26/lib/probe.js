/**
 * LibreOffice 26 路径/版本探测（进程内缓存；失败缓存 30s；refresh 强制重探）。
 * kit 路径仅用于存在性报告（kit.present），绝不作为调用目标。
 * 增 UNO Python 子探测（pythonPath 解析＋--version＋import uno,unohelper）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn as defaultSpawn } from 'node:child_process'
import { minimalEnv, spawnWithTimeout } from './runner.js'
import { resolvePythonPath } from './uno.js'
import { FORMATS } from './formats.js'

export const DEFAULT_SOFFICE_PATH = '/opt/libreoffice26.8/program/soffice'
export const DEFAULT_PYTHON_PATH = '/opt/libreoffice26.8/program/python'
export const KIT_DSOFFICE_PATH =
  '/opt/harness/node_modules/@deepseek-ai/libreoffice-kit-linux-x64-glibc/bin/dsoffice'

const FAILURE_CACHE_MS = 30000
const VERSION_RE = /^LibreOffice (26\.\d+\.\d+\.\d+)/
const PYTHON_VERSION_RE = /^Python (3\.\d+(?:\.\d+)?)/
const PROBE_TIMEOUT_MS = 15000
const PROBE_KILL_GRACE_MS = 3000

/** soffice 路径解析优先级：Config > env SM75_LO26_SOFFICE > 默认独立安装路径。 */
export function resolveSofficePath(configured, env = process.env) {
  const fromConfig = typeof configured === 'string' ? configured.trim() : ''
  if (fromConfig !== '') return fromConfig
  const fromEnv = typeof env?.SM75_LO26_SOFFICE === 'string' ? env.SM75_LO26_SOFFICE.trim() : ''
  if (fromEnv !== '') return fromEnv
  return DEFAULT_SOFFICE_PATH
}

/** UNO Python 路径解析（转出口，保持与 uno.js 单一实现）。 */
export { resolvePythonPath }

export function createProbe(options = {}) {
  const {
    getConfiguredPath = () => '',
    getPythonConfiguredPath = () => '',
    getProfileRoot = () => '',
    env = process.env,
    spawnImpl = defaultSpawn,
    killImpl = (pid, signal) => process.kill(pid, signal),
    accessSyncImpl = (file, mode) => fs.accessSync(file, mode),
    existsSyncImpl = (file) => fs.existsSync(file),
    now = () => Date.now(),
    kitPath = KIT_DSOFFICE_PATH,
    probeTimeoutMs = PROBE_TIMEOUT_MS,
    killGraceMs = PROBE_KILL_GRACE_MS,
  } = options
  let cache = null

  const kitInfo = () => ({ dsofficePath: kitPath, present: Boolean(existsSyncImpl(kitPath)) })
  const missingResult = (sofficePath, python) => ({
    available: false,
    reason: `未找到 LibreOffice 26 可执行文件：${sofficePath}（请确认面板镜像版本或配置 lo26.sofficePath）`,
    sofficePath,
    python,
    features: { formats: [...FORMATS], pdfFilterOptions: true, macroTool: false, uno: Boolean(python.available && python.importOk) },
    kit: kitInfo(),
  })

  /** UNO Python 轻探测：access → --version → import uno,unohelper。 */
  async function runPythonProbe() {
    const pythonPath = resolvePythonPath(getPythonConfiguredPath(), env)
    const base = { path: pythonPath, available: false, version: '', importOk: false }
    let accessible = false
    try {
      accessSyncImpl(pythonPath, fs.constants.X_OK)
      accessible = true
    } catch {
      accessible = false
    }
    if (!accessible) {
      return { ...base, reason: `未找到 UNO Python：${pythonPath}（需镜像含 pyuno 或配置 lo26.pythonPath）` }
    }
    let tmpRoot = null
    try {
      const rawRoot = typeof getProfileRoot === 'function' ? getProfileRoot() : getProfileRoot
      const root = typeof rawRoot === 'string' && rawRoot.trim() !== '' ? rawRoot.trim() : os.tmpdir()
      fs.mkdirSync(root, { recursive: true })
      tmpRoot = fs.mkdtempSync(path.join(root, 'dsh-lo26-py-'))
      const versionRun = await spawnWithTimeout({
        spawnImpl,
        killImpl,
        command: pythonPath,
        args: ['--version'],
        env: minimalEnv(tmpRoot),
        timeoutMs: probeTimeoutMs,
        killGraceMs,
      })
      if (versionRun.spawnError) {
        return { ...base, available: true, reason: `无法启动 UNO Python：${versionRun.spawnError.message || String(versionRun.spawnError)}` }
      }
      if (versionRun.timedOut) {
        return { ...base, available: true, reason: `UNO Python --version 超时（超过 ${probeTimeoutMs} ms）` }
      }
      const line = `${versionRun.stdout || ''}\n${versionRun.stderr || ''}`
        .split(/\r?\n/)
        .map((item) => item.trim())
        .find((item) => item !== '') || ''
      const match = PYTHON_VERSION_RE.exec(line)
      const importRun = await spawnWithTimeout({
        spawnImpl,
        killImpl,
        command: pythonPath,
        args: ['-c', 'import uno, unohelper'],
        env: minimalEnv(tmpRoot),
        timeoutMs: probeTimeoutMs,
        killGraceMs,
      })
      const importOk = !importRun.spawnError && !importRun.timedOut && importRun.code === 0
      const result = {
        ...base,
        available: true,
        version: match ? line : '',
        importOk,
      }
      if (!match) result.reason = `无法识别 Python 版本（期望 Python 3.x）：${line.slice(0, 160) || `退出码 ${versionRun.code}`}`
      else if (!importOk) {
        result.reason = `import uno, unohelper 失败（退出码 ${importRun.timedOut ? '超时' : importRun.code ?? 'null'}）：${(importRun.stderr || '').trim().slice(-300) || '请确认 pyuno 已安装'}`
      }
      return result
    } catch (error) {
      return { ...base, available: true, reason: `UNO Python 探测失败：${error?.message || String(error)}` }
    } finally {
      if (tmpRoot) {
        try {
          fs.rmSync(tmpRoot, { recursive: true, force: true })
        } catch {
          // 清理失败不影响探测结果
        }
      }
    }
  }

  async function runVersionProbe(sofficePath, python) {
    let tmpRoot = null
    try {
      const rawRoot = typeof getProfileRoot === 'function' ? getProfileRoot() : getProfileRoot
      const root = typeof rawRoot === 'string' && rawRoot.trim() !== '' ? rawRoot.trim() : os.tmpdir()
      fs.mkdirSync(root, { recursive: true })
      tmpRoot = fs.mkdtempSync(path.join(root, 'dsh-lo26-probe-'))
      const profileDir = path.join(tmpRoot, 'profile')
      const homeDir = path.join(tmpRoot, 'home')
      fs.mkdirSync(profileDir, { recursive: true })
      fs.mkdirSync(homeDir, { recursive: true })
      const args = [`-env:UserInstallation=file://${profileDir}`, '--headless', '--version']
      const run = await spawnWithTimeout({
        spawnImpl,
        killImpl,
        command: sofficePath,
        args,
        env: minimalEnv(homeDir),
        timeoutMs: probeTimeoutMs,
        killGraceMs,
      })
      if (run.spawnError) {
        return {
          available: false,
          reason: `无法启动 LibreOffice 26：${run.spawnError.message || String(run.spawnError)}（${sofficePath}）`,
          sofficePath,
          python,
          features: { formats: [...FORMATS], pdfFilterOptions: true, macroTool: false, uno: Boolean(python.available && python.importOk) },
          kit: kitInfo(),
        }
      }
      if (run.timedOut) {
        return {
          available: false,
          reason: `探测 LibreOffice 26 版本超时（超过 ${probeTimeoutMs} ms）：${sofficePath}`,
          sofficePath,
          python,
          features: { formats: [...FORMATS], pdfFilterOptions: true, macroTool: false, uno: Boolean(python.available && python.importOk) },
          kit: kitInfo(),
        }
      }
      const output = `${run.stdout || ''}\n${run.stderr || ''}`
      const line =
        output
          .split(/\r?\n/)
          .map((item) => item.trim())
          .find((item) => item !== '') || ''
      const match = VERSION_RE.exec(line)
      if (!match) {
        return {
          available: false,
          reason: `无法识别 LibreOffice 26 版本（需要 26.x）：${line.slice(0, 160) || `退出码 ${run.code}`}`,
          sofficePath,
          python,
          features: { formats: [...FORMATS], pdfFilterOptions: true, macroTool: false, uno: Boolean(python.available && python.importOk) },
          kit: kitInfo(),
        }
      }
      return {
        available: true,
        version: line,
        versionNumber: match[1],
        sofficePath,
        python,
        features: { formats: [...FORMATS], pdfFilterOptions: true, macroTool: false, uno: Boolean(python.available && python.importOk) },
        kit: kitInfo(),
      }
    } catch (error) {
      return {
        available: false,
        reason: `探测 LibreOffice 26 失败：${error?.message || String(error)}`,
        sofficePath,
        python,
        features: { formats: [...FORMATS], pdfFilterOptions: true, macroTool: false, uno: Boolean(python.available && python.importOk) },
        kit: kitInfo(),
      }
    } finally {
      if (tmpRoot) {
        try {
          fs.rmSync(tmpRoot, { recursive: true, force: true })
        } catch {
          // 清理失败不影响探测结果
        }
      }
    }
  }

  /** 探测可用性与版本；结果结构遵循设计 §6.4 lo26_probe。 */
  async function probe(request = {}) {
    const refresh = request?.refresh === true
    const sofficePath = resolveSofficePath(getConfiguredPath(), env)
    const at = now()
    if (!refresh && cache && cache.path === sofficePath) {
      if (cache.result.available || at - cache.at < FAILURE_CACHE_MS) return { ...cache.result }
    }
    let accessible = false
    try {
      accessSyncImpl(sofficePath, fs.constants.X_OK)
      accessible = true
    } catch {
      accessible = false
    }
    const python = await runPythonProbe()
    const result = accessible ? await runVersionProbe(sofficePath, python) : missingResult(sofficePath, python)
    cache = { path: sofficePath, at, result }
    return { ...result }
  }

  return {
    probe,
    resetCache() {
      cache = null
    },
  }
}
