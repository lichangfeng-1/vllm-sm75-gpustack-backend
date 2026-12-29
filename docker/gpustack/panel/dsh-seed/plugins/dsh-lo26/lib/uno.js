/**
 * UNO/Python 自动化执行器（@local/dsh-lo26 1.1.0）。
 *
 * 生命周期（设计 §3.2）：校验 → 共享信号量 → 独立临时目录（0700：profile/home/scratch）→
 * 端点（socket 仅 127.0.0.1 随机端口 / pipe 随机名）→ 起独立 soffice（常驻后台，不等待）→
 * spawn UNO Python 执行脚本（argv 无 shell，env 仅最小集＋LO26_*）→ python 结束/总超时后
 * 对 soffice 进程组强杀（SIGTERM→3s SIGKILL）→ finally 删临时目录/清 pipe 残留/释放信号量。
 * 安全边界：绝不绑定 0.0.0.0；脚本限工作区边界与大小；UNO＝容器内代码执行面（文档醒目标注）。
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn as defaultSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { minimalEnv, spawnWithTimeout } from './runner.js'

export const DEFAULT_PYTHON_PATH = '/opt/libreoffice26.8/program/python'
const ARGS_LIMIT_BYTES = 16384
const SCRIPT_NAME = 'script.py'
const SOFFICE_CAPTURE_BYTES = 65536
const DEFAULT_UNO_TIMEOUT_MS = 60000
const DEFAULT_SCRIPT_LIMIT = 65536
const DEFAULT_OUTPUT_LIMIT = 1048576

/** python 路径解析优先级：Config > env SM75_LO26_PYTHON > 默认独立安装路径。 */
export function resolvePythonPath(configured, env = process.env) {
  const fromConfig = typeof configured === 'string' ? configured.trim() : ''
  if (fromConfig !== '') return fromConfig
  const fromEnv = typeof env?.SM75_LO26_PYTHON === 'string' ? env.SM75_LO26_PYTHON.trim() : ''
  if (fromEnv !== '') return fromEnv
  return DEFAULT_PYTHON_PATH
}

function hasDotDot(raw) {
  return String(raw).split(/[\\/]+/).some((segment) => segment === '..')
}

function insideRoot(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * lo26_doc_info 输入路径校验（同 lo26_export 规则：工作区边界/存在性/普通文件/大小上限）。
 * @returns {{ok:true, inputPath:string} | {ok:false, error:string}}
 */
export function validateUnoInputPath({ inputPath, settings, workspaceRoot, cwd, fsImpl = fs } = {}) {
  const maxInput = Number(settings?.maxInputBytes) > 0 ? Number(settings.maxInputBytes) : 209715200
  const root = typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '' ? path.resolve(workspaceRoot) : undefined
  const base = root ?? (typeof cwd === 'string' && cwd.trim() !== '' ? path.resolve(cwd) : process.cwd())
  if (typeof inputPath !== 'string' || inputPath.trim() === '') return { ok: false, error: 'inputPath 不能为空' }
  const trimmed = inputPath.trim()
  const abs = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(base, trimmed)
  if (root !== undefined) {
    if (!insideRoot(root, abs)) return { ok: false, error: `路径越界（超出工作区根 ${root}）：${trimmed}` }
  } else if (hasDotDot(trimmed)) {
    return { ok: false, error: `路径不得包含 .. 越界片段：${trimmed}` }
  }
  let stat
  try {
    stat = fsImpl.statSync(abs)
  } catch {
    return { ok: false, error: `输入文件不存在：${abs}` }
  }
  if (!stat.isFile()) return { ok: false, error: `输入路径不是普通文件：${abs}` }
  if (stat.size > maxInput) {
    return { ok: false, error: `输入文件超过上限（${stat.size} 字节 > ${maxInput} 字节）：${abs}` }
  }
  return { ok: true, inputPath: abs }
}

/** 取一个空闲 127.0.0.1 端口（bind(0) 后立即释放；随机端口来自内核）。 */
export function getFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address()?.port
      srv.close(() => (typeof port === 'number' && port > 0 ? resolve(port) : reject(new Error('无法取得空闲回环端口'))))
    })
  })
}

/**
 * 用户脚本/参数校验（纯函数，不 spawn）。
 * @returns {{ok:true, kind:'inline'|'path', scriptText:string, scriptFile:string, argsJson:string, timeoutMs:number} | {ok:false, error:string}}
 */
export function validateUnoRequest({ input, settings, workspaceRoot, cwd, fsImpl = fs } = {}) {
  const args = input && typeof input === 'object' ? input : {}
  const script = typeof args.script === 'string' ? args.script : ''
  const scriptPath = typeof args.scriptPath === 'string' ? args.scriptPath.trim() : ''
  if (script !== '' && scriptPath !== '') return { ok: false, error: '参数 script 与 scriptPath 二选一，不得同给' }
  if (script === '' && scriptPath === '') return { ok: false, error: '缺少脚本：script（内联源码）与 scriptPath（工作区 .py 文件）至少给一个' }
  const maxScript = Number(settings?.unoMaxScriptBytes) > 0 ? Number(settings.unoMaxScriptBytes) : DEFAULT_SCRIPT_LIMIT
  const root = typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '' ? path.resolve(workspaceRoot) : undefined
  const base = root ?? (typeof cwd === 'string' && cwd.trim() !== '' ? path.resolve(cwd) : process.cwd())

  let kind = 'inline'
  let scriptFile = ''
  if (scriptPath !== '') {
    if (!scriptPath.toLowerCase().endsWith('.py')) return { ok: false, error: `scriptPath 仅接受 .py 脚本文件：${scriptPath}` }
    const abs = path.isAbsolute(scriptPath) ? path.resolve(scriptPath) : path.resolve(base, scriptPath)
    if (root !== undefined) {
      if (!insideRoot(root, abs)) return { ok: false, error: `脚本路径越界（超出工作区根 ${root}）：${scriptPath}` }
    } else if (hasDotDot(scriptPath)) {
      return { ok: false, error: `路径不得包含 .. 越界片段：${scriptPath}` }
    }
    let stat
    try {
      stat = fsImpl.statSync(abs)
    } catch {
      return { ok: false, error: `脚本文件不存在：${abs}` }
    }
    if (!stat.isFile()) return { ok: false, error: `脚本路径不是普通文件：${abs}` }
    if (stat.size > maxScript) return { ok: false, error: `脚本超过上限（${stat.size} 字节 > ${maxScript} 字节）：${abs}` }
    kind = 'path'
    scriptFile = abs
  } else if (Buffer.byteLength(script, 'utf8') > maxScript) {
    return { ok: false, error: `脚本超过上限（${Buffer.byteLength(script, 'utf8')} 字节 > ${maxScript} 字节）` }
  }

  let argsRaw = args.args
  if (argsRaw === undefined || argsRaw === null) argsRaw = {}
  if (typeof argsRaw !== 'object' || Array.isArray(argsRaw)) {
    return { ok: false, error: 'args 必须是 JSON 可序列化的对象（不能是数组/标量）' }
  }
  let argsJson
  try {
    argsJson = JSON.stringify(argsRaw)
  } catch {
    return { ok: false, error: 'args 无法序列化为 JSON' }
  }
  if (Buffer.byteLength(argsJson, 'utf8') > ARGS_LIMIT_BYTES) {
    return { ok: false, error: `args 序列化后超过上限（${Buffer.byteLength(argsJson, 'utf8')} 字节 > ${ARGS_LIMIT_BYTES} 字节）` }
  }

  let timeoutMs = Number(settings?.unoTimeoutMs) > 0 ? Number(settings.unoTimeoutMs) : DEFAULT_UNO_TIMEOUT_MS
  if (args.timeoutMs !== undefined) {
    const requested = Number(args.timeoutMs)
    if (!Number.isFinite(requested) || requested <= 0) return { ok: false, error: 'timeoutMs 必须为正数（毫秒）' }
    timeoutMs = Math.min(Math.round(requested), timeoutMs)
  }
  return { ok: true, kind, scriptText: kind === 'inline' ? script : '', scriptFile, argsJson, timeoutMs }
}

/**
 * 创建 UNO 执行器（每调用独立 soffice＋临时 profile；semaphore 与 lo26_export 共享）。
 * @param {{spawnImpl?:Function, killImpl?:Function, accessImpl?:Function, existsImpl?:Function,
 *          unlinkImpl?:Function, portProvider?:Function, docInfoPath?:string, killGraceMs?:number}} options
 */
export function createUnoRunner(options = {}) {
  const {
    spawnImpl = defaultSpawn,
    killImpl = (pid, signal) => process.kill(pid, signal),
    accessImpl = (file, mode) => fs.accessSync(file, mode),
    existsImpl = (file) => fs.existsSync(file),
    unlinkImpl = (file) => fs.unlinkSync(file),
    portProvider = getFreeLoopbackPort,
    docInfoPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'uno', 'doc_info.py'),
    killGraceMs = 3000,
  } = options

  const isExecutable = (file) => {
    try {
      accessImpl(file, fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  }

  /** 后台起 soffice（不等待）；返回 child 与退出跟踪状态。 */
  function startSoffice({ settings, args, env }) {
    const state = { spawnError: null, exited: false, code: null, signal: null, stderr: '', closed: null }
    let child
    try {
      child = spawnImpl(settings.sofficePath, args, { env, detached: true, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    } catch (error) {
      state.spawnError = error
      return { child: null, state, pid: null }
    }
    if (!child) {
      state.spawnError = new Error('spawn 未返回子进程')
      return { child: null, state, pid: null }
    }
    state.closed = new Promise((resolve) => {
      child.once?.('error', (error) => {
        state.spawnError = state.spawnError || error
        if (!state.exited) {
          state.exited = true
          resolve()
        }
      })
      child.once?.('close', (code, signal) => {
        state.exited = true
        state.code = code
        state.signal = signal
        resolve()
      })
    })
    state.pid = child.pid ?? null
    child.stderr?.on?.('data', (chunk) => {
      state.stderr = (state.stderr + String(chunk)).slice(-SOFFICE_CAPTURE_BYTES)
    })
    return { child, state, pid: child.pid ?? null }
  }

  async function killSoffice({ pid, state }) {
    if (typeof pid !== 'number' || pid <= 0) return
    try {
      killImpl(-pid, 'SIGTERM')
    } catch {
      return
    }
    if (state.closed) {
      await Promise.race([state.closed, sleep(killGraceMs)])
    }
    if (!state.exited) {
      try {
        killImpl(-pid, 'SIGKILL')
      } catch {
        // 已退出
      }
      await Promise.race([state.closed, sleep(1000)])
    }
  }

  async function runAttempt({ settings, scriptFile, argsJson, timeoutMs, workspaceRoot, tmpRoot, profileDir, homeDir, scratchDir }) {
    const mode = settings.unoEndpointMode === 'pipe' ? 'pipe' : 'socket'
    let pipeName = ''
    let accept = ''
    let endpoint = ''
    if (mode === 'pipe') {
      pipeName = `dsh-lo26-${process.pid}-${Math.random().toString(36).slice(2, 10)}`
      accept = `pipe,name=${pipeName};urp;StarOffice.ComponentContext`
      endpoint = `uno:${accept}`
    } else {
      const port = await portProvider()
      accept = `socket,host=127.0.0.1,port=${port};urp;StarOffice.ComponentContext`
      endpoint = `uno:${accept}`
    }
    const soffice = startSoffice({
      settings,
      args: [
        `-env:UserInstallation=file://${profileDir}`,
        '--headless',
        '--invisible',
        '--norestore',
        '--nolockcheck',
        '--nodefault',
        '--nologo',
        `--accept=${accept}`,
      ],
      env: minimalEnv(homeDir),
    })
    const unoEnv = {
      ...minimalEnv(homeDir),
      LO26_UNO_ENDPOINT: endpoint,
      LO26_ARGS: argsJson,
      LO26_ARGS_FILE: path.join(scratchDir, 'args.json'),
      LO26_WORKSPACE: typeof workspaceRoot === 'string' ? workspaceRoot : '',
      LO26_TMPDIR: tmpRoot,
      LO26_PROFILE: profileDir,
      LO26_SOFFICE: settings.sofficePath,
    }
    fs.writeFileSync(path.join(scratchDir, 'args.json'), argsJson, { mode: 0o600 })
    const pythonRun = await spawnWithTimeout({
      spawnImpl,
      killImpl,
      command: settings.pythonPath,
      args: [scriptFile],
      env: unoEnv,
      cwd: workspaceRoot && workspaceRoot !== '' ? workspaceRoot : tmpRoot,
      timeoutMs,
      detached: true,
      killGraceMs,
      maxCaptureBytes: Number(settings.unoMaxOutputBytes) > 0 ? Number(settings.unoMaxOutputBytes) : DEFAULT_OUTPUT_LIMIT,
    })
    await killSoffice(soffice)
    return { mode, pipeName, endpoint, pythonRun, soffice: soffice.state, sofficeSpawnError: soffice.state.spawnError }
  }

  /**
   * 执行一次 UNO 调用。lo26_uno 走 `internal=false`（校验用户脚本）；
   * lo26_doc_info 走 `internal=true`（内置脚本 docInfoPath，参数 internalArgs）。
   */
  async function execute(params = {}) {
    const started = Date.now()
    const { input = {}, settings, workspaceRoot, cwd, semaphore, internal = false } = params
    const endpointModeLabel = settings?.unoEndpointMode === 'pipe' ? 'pipe' : 'socket'
    if (settings?.unoEnabled === false) {
      return { ok: false, reason: 'UNO 已禁用（配置 lo26.unoEnabled=false，可在行配置重新打开）', endpointMode: endpointModeLabel }
    }
    if (!settings?.sofficePath || !isExecutable(settings.sofficePath)) {
      return { ok: false, reason: `未找到 LibreOffice 26 可执行文件：${settings?.sofficePath || '(未配置)'}（请确认面板镜像版本或配置 lo26.sofficePath）`, endpointMode: endpointModeLabel }
    }
    if (!settings?.pythonPath || !isExecutable(settings.pythonPath)) {
      return { ok: false, reason: `未找到 UNO Python：${settings?.pythonPath || '(未配置)'}（需镜像含 pyuno 或配置 lo26.pythonPath）`, endpointMode: endpointModeLabel }
    }

    let request
    if (internal) {
      if (!existsImpl(docInfoPath)) {
        return { ok: false, reason: `内置元数据脚本缺失：${docInfoPath}`, endpointMode: endpointModeLabel }
      }
      let argsJson = '{}'
      if (params.internalArgs !== undefined) {
        if (typeof params.internalArgs !== 'object' || params.internalArgs === null || Array.isArray(params.internalArgs)) {
          return { ok: false, reason: '内部参数必须为 JSON 对象', endpointMode: endpointModeLabel }
        }
        argsJson = JSON.stringify(params.internalArgs)
        if (Buffer.byteLength(argsJson, 'utf8') > ARGS_LIMIT_BYTES) {
          return { ok: false, reason: `内部参数超过上限（16KiB）`, endpointMode: endpointModeLabel }
        }
      }
      let timeoutMs = Number(settings.unoTimeoutMs) > 0 ? Number(settings.unoTimeoutMs) : DEFAULT_UNO_TIMEOUT_MS
      if (input.timeoutMs !== undefined) {
        const requested = Number(input.timeoutMs)
        if (!Number.isFinite(requested) || requested <= 0) return { ok: false, reason: 'timeoutMs 必须为正数（毫秒）', endpointMode: endpointModeLabel }
        timeoutMs = Math.min(Math.round(requested), timeoutMs)
      }
      request = { ok: true, kind: 'internal', scriptText: '', scriptFile: docInfoPath, argsJson, timeoutMs }
    } else {
      request = validateUnoRequest({ input, settings, workspaceRoot, cwd })
      if (!request.ok) return { ok: false, reason: request.error, endpointMode: endpointModeLabel }
    }

    const limit = Number(settings.maxConcurrency) > 0 ? Number(settings.maxConcurrency) : 1
    semaphore?.setLimit(limit)
    await semaphore?.acquire()

    let tmpRoot = null
    let pipeName = ''
    try {
      const base = typeof settings.profileRoot === 'string' && settings.profileRoot.trim() !== '' ? settings.profileRoot : os.tmpdir()
      fs.mkdirSync(base, { recursive: true })
      tmpRoot = fs.mkdtempSync(path.join(base, 'dsh-lo26-uno-'))
      try {
        fs.chmodSync(tmpRoot, 0o700)
      } catch {
        // 非 POSIX 平台忽略
      }
      const profileDir = path.join(tmpRoot, 'profile')
      const homeDir = path.join(tmpRoot, 'home')
      const scratchDir = path.join(tmpRoot, 'scratch')
      fs.mkdirSync(profileDir, { recursive: true })
      fs.mkdirSync(homeDir, { recursive: true })
      fs.mkdirSync(scratchDir, { recursive: true })

      let scriptFile = request.scriptFile
      if (request.kind === 'inline') {
        scriptFile = path.join(scratchDir, SCRIPT_NAME)
        fs.writeFileSync(scriptFile, request.scriptText, { encoding: 'utf8', mode: 0o600 })
      }

      let outcome
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const run = await runAttempt({
          settings,
          scriptFile,
          argsJson: request.argsJson,
          timeoutMs: request.timeoutMs,
          workspaceRoot,
          tmpRoot,
          profileDir,
          homeDir,
          scratchDir,
        })
        pipeName = run.pipeName
        const { pythonRun, soffice } = run
        if (pythonRun.spawnError) {
          outcome = {
            ok: false,
            reason: `无法启动 UNO Python：${pythonRun.spawnError.message || String(pythonRun.spawnError)}（${settings.pythonPath}）`,
            endpointMode: run.mode,
            durationMs: Date.now() - started,
            timedOut: false,
          }
          break
        }
        const bindConflict =
          run.mode === 'socket' &&
          soffice.exited &&
          soffice.code !== 0 &&
          /address already in use|cannot assign requested address|bind/i.test(soffice.stderr || '')
        if (attempt === 0 && bindConflict && !pythonRun.timedOut) {
          continue // 换随机端口重试一次（portProvider 重新取端口）
        }
        if (pythonRun.timedOut) {
          outcome = {
            ok: false,
            reason: `UNO 执行超时（超过 ${request.timeoutMs} ms），已终止 soffice 与 python 进程组并清理临时目录`,
            exitCode: pythonRun.code ?? null,
            timedOut: true,
            durationMs: Date.now() - started,
            stdout: pythonRun.stdout,
            stderr: pythonRun.stderr,
            truncated: Boolean(pythonRun.stdoutTruncated || pythonRun.stderrTruncated),
            endpointMode: run.mode,
          }
          break
        }
        outcome = {
          ok: pythonRun.code === 0,
          exitCode: pythonRun.code ?? null,
          signal: pythonRun.signal ?? null,
          timedOut: false,
          durationMs: Date.now() - started,
          stdout: pythonRun.stdout,
          stderr: pythonRun.stderr,
          truncated: Boolean(pythonRun.stdoutTruncated || pythonRun.stderrTruncated),
          endpointMode: run.mode,
        }
        if (pythonRun.code !== 0) {
          const tail = (pythonRun.stderr || soffice.stderr || '').trim().slice(-2048)
          outcome.reason = `UNO 脚本退出码 ${pythonRun.code ?? `信号 ${pythonRun.signal ?? 'null'}`}${tail ? `：${tail}` : ''}`
        }
        break
      }
      return outcome
    } catch (error) {
      return { ok: false, reason: `UNO 执行失败：${error?.message || String(error)}`, endpointMode: endpointModeLabel, timedOut: false, durationMs: Date.now() - started }
    } finally {
      if (pipeName) {
        try {
          unlinkImpl(path.join(os.tmpdir(), `OSL_PIPE_0_${pipeName}`))
        } catch {
          // 尽力清理（探针观察到 killpg 后残留）
        }
      }
      if (tmpRoot) {
        try {
          fs.rmSync(tmpRoot, { recursive: true, force: true })
        } catch {
          // 清理失败不掩盖主结果
        }
      }
      semaphore?.release()
    }
  }

  return { execute, docInfoPath }
}
