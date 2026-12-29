/**
 * 转换执行器：argv 数组（无 shell）、最小 env、每次独立临时 profile/out/home、
 * 进程组超时强杀（SIGTERM → 3s SIGKILL）、并发队列、输出唯一性/大小校验、
 * 不覆盖已存在输出、finally 清理临时目录。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn as defaultSpawn } from 'node:child_process'

const DEFAULT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
const DEFAULT_KILL_GRACE_MS = 3000

/** 最小子进程环境（不继承面板进程其它敏感变量）。 */
export function minimalEnv(homeDir, basePath = process.env.PATH) {
  return {
    PATH: typeof basePath === 'string' && basePath !== '' ? basePath : DEFAULT_PATH,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    HOME: homeDir,
    TMPDIR: homeDir,
  }
}

function hasDotDot(raw) {
  return String(raw).split(/[\\/]+/).some((segment) => segment === '..')
}

function insideRoot(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function positiveLimit(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback
}

/**
 * 校验输入/输出路径（不 spawn）：存在性、普通文件、大小上限、不覆盖输入/已存在文件、
 * 工作区越界（提供 workspaceRoot 时），并 mkdir -p 输出父目录。
 * @returns {{ok:true, inputPath:string, outputPath:string} | {ok:false, error:string}}
 */
export function validateExportPaths({ inputPath, outputPath, format, settings, workspaceRoot, cwd } = {}) {
  const maxInputBytes = positiveLimit(settings?.maxInputBytes, 209715200)
  const root = typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '' ? path.resolve(workspaceRoot) : undefined
  const base = root ?? (typeof cwd === 'string' && cwd.trim() !== '' ? path.resolve(cwd) : process.cwd())

  const resolveOne = (raw, label) => {
    if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: `${label} 不能为空` }
    const trimmed = raw.trim()
    const abs = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(base, trimmed)
    if (root !== undefined) {
      if (!insideRoot(root, abs)) return { ok: false, error: `路径越界（超出工作区根 ${root}）：${trimmed}` }
    } else if (hasDotDot(trimmed)) {
      return { ok: false, error: `路径不得包含 .. 越界片段：${trimmed}` }
    }
    return { ok: true, abs }
  }

  const inResolved = resolveOne(inputPath, 'inputPath')
  if (!inResolved.ok) return inResolved
  const outResolved = resolveOne(outputPath, 'outputPath')
  if (!outResolved.ok) return outResolved

  if (typeof format === 'string' && format !== '' && !outResolved.abs.toLowerCase().endsWith(`.${format.toLowerCase()}`)) {
    return { ok: false, error: `输出文件扩展名与 format=${format} 不一致：${outResolved.abs}` }
  }

  let stat
  try {
    stat = fs.statSync(inResolved.abs)
  } catch {
    return { ok: false, error: `输入文件不存在：${inResolved.abs}` }
  }
  if (!stat.isFile()) return { ok: false, error: `输入路径不是普通文件：${inResolved.abs}` }
  if (stat.size > maxInputBytes) {
    return { ok: false, error: `输入文件超过上限（${stat.size} 字节 > ${maxInputBytes} 字节）：${inResolved.abs}` }
  }
  if (path.resolve(inResolved.abs) === path.resolve(outResolved.abs)) {
    return { ok: false, error: `输出路径不得与输入路径相同：${outResolved.abs}` }
  }
  if (fs.existsSync(outResolved.abs)) {
    return { ok: false, error: `输出文件已存在，拒绝覆盖：${outResolved.abs}` }
  }
  try {
    fs.mkdirSync(path.dirname(outResolved.abs), { recursive: true })
  } catch (error) {
    return { ok: false, error: `无法创建输出目录：${path.dirname(outResolved.abs)}（${error?.message || String(error)}）` }
  }
  return { ok: true, inputPath: inResolved.abs, outputPath: outResolved.abs }
}

/** 计数信号量：支持动态调整并发上限（随 volatile 配置生效）。 */
export function createSemaphore(initialLimit = 1) {
  let limit = Math.max(1, Math.floor(Number(initialLimit)) || 1)
  let active = 0
  const waiters = []
  const pump = () => {
    while (active < limit && waiters.length > 0) {
      const wake = waiters.shift()
      active += 1
      wake()
    }
  }
  return {
    get active() {
      return active
    },
    get pending() {
      return waiters.length
    },
    setLimit(next) {
      limit = Math.max(1, Math.floor(Number(next)) || 1)
      pump()
    },
    async acquire() {
      if (active < limit) {
        active += 1
        return
      }
      await new Promise((resolve) => waiters.push(resolve))
    },
    release() {
      if (active > 0) active -= 1
      pump()
    },
  }
}

/**
 * spawn 子进程并在超时后强杀整个进程组（detached 下 -pid）。
 * `maxCaptureBytes`：给出正数时按「前缀保留」捕获 stdout/stderr 至该上限并置
 * `stdoutTruncated/stderrTruncated`（UNO 工具输出为整体 JSON，截尾会破坏解析）；
 * 缺省保持旧行为（尾部保留 4096）。
 * @returns {Promise<{code?:number|null, signal?:string|null, stdout:string, stderr:string, timedOut?:boolean, spawnError?:Error, stdoutTruncated?:boolean, stderrTruncated?:boolean}>}
 */
export function spawnWithTimeout({ spawnImpl, killImpl, command, args, env, timeoutMs, detached = true, killGraceMs = DEFAULT_KILL_GRACE_MS, cwd, maxCaptureBytes } = {}) {
  const headCapture = Number.isFinite(maxCaptureBytes) && maxCaptureBytes > 0
  const captureLimit = headCapture ? Math.round(maxCaptureBytes) : 4096
  return new Promise((resolve) => {
    let child
    try {
      child = spawnImpl(command, args, { env, detached, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      resolve({ spawnError: error, stdout: '', stderr: '', timedOut: false })
      return
    }
    if (!child) {
      resolve({ spawnError: new Error('spawn 未返回子进程'), stdout: '', stderr: '', timedOut: false })
      return
    }
    let stdout = ''
    let stderr = ''
    let stdoutSeen = 0
    let stderrSeen = 0
    let stdoutTruncated = false
    let stderrTruncated = false
    let settled = false
    let timedOut = false
    let timeoutTimer = null
    let killTimer = null
    const finish = (outcome) => {
      if (settled) return
      settled = true
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (killTimer) clearTimeout(killTimer)
      resolve({ stdout, stderr, timedOut, ...(headCapture ? { stdoutTruncated, stderrTruncated } : {}), ...outcome })
    }
    child.stdout?.on?.('data', (chunk) => {
      const text = String(chunk)
      if (headCapture) {
        stdoutSeen += text.length
        if (stdout.length < captureLimit) stdout = (stdout + text).slice(0, captureLimit)
        if (stdoutSeen > stdout.length) stdoutTruncated = true
      } else {
        stdout = (stdout + text).slice(-captureLimit)
      }
    })
    child.stderr?.on?.('data', (chunk) => {
      const text = String(chunk)
      if (headCapture) {
        stderrSeen += text.length
        if (stderr.length < captureLimit) stderr = (stderr + text).slice(0, captureLimit)
        if (stderrSeen > stderr.length) stderrTruncated = true
      } else {
        stderr = (stderr + text).slice(-captureLimit)
      }
    })
    child.once?.('error', (error) => finish({ spawnError: error }))
    child.once?.('close', (code, signal) => finish({ code, signal }))
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true
        const pid = child.pid
        if (typeof pid === 'number' && pid > 0) {
          try {
            killImpl(-pid, 'SIGTERM')
          } catch {
            // 进程可能已退出
          }
          if (!settled) {
            killTimer = setTimeout(() => {
              try {
                killImpl(-pid, 'SIGKILL')
              } catch {
                // 进程可能已退出
              }
            }, killGraceMs)
            killTimer.unref?.()
          }
        }
      }, timeoutMs)
    }
  })
}

/**
 * 创建转换执行器（模块内共享并发队列；每调用读入设定项）。
 * @param {{spawnImpl?:Function, killImpl?:Function, killGraceMs?:number}} options
 */
export function createRunner(options = {}) {
  const {
    spawnImpl = defaultSpawn,
    killImpl = (pid, signal) => process.kill(pid, signal),
    killGraceMs = DEFAULT_KILL_GRACE_MS,
  } = options
  const semaphore = createSemaphore(1)

  async function convert(params = {}) {
    const {
      sofficePath,
      version = '',
      inputPath,
      outputPath,
      format,
      spec,
      timeoutMs = 120000,
      maxConcurrency = 1,
      profileRoot = '',
      maxOutputBytes = 524288000,
    } = params
    semaphore.setLimit(maxConcurrency)
    await semaphore.acquire()
    const started = Date.now()
    let tmpRoot = null
    try {
      const base = typeof profileRoot === 'string' && profileRoot.trim() !== '' ? profileRoot : os.tmpdir()
      fs.mkdirSync(base, { recursive: true })
      tmpRoot = fs.mkdtempSync(path.join(base, 'dsh-lo26-'))
      try {
        fs.chmodSync(tmpRoot, 0o700)
      } catch {
        // 非 POSIX 平台忽略
      }
      const profileDir = path.join(tmpRoot, 'profile')
      const outDir = path.join(tmpRoot, 'out')
      const homeDir = path.join(tmpRoot, 'home')
      fs.mkdirSync(profileDir, { recursive: true })
      fs.mkdirSync(outDir, { recursive: true })
      fs.mkdirSync(homeDir, { recursive: true })

      const args = [
        `-env:UserInstallation=file://${profileDir}`,
        '--headless',
        '--norestore',
        '--nolockcheck',
        '--nodefault',
        '--nologo',
        '--convert-to',
        spec,
        '--outdir',
        outDir,
        inputPath,
      ]

      const run = await spawnWithTimeout({
        spawnImpl,
        killImpl,
        command: sofficePath,
        args,
        env: minimalEnv(homeDir),
        timeoutMs,
        detached: true,
        killGraceMs,
      })

      if (run.spawnError) {
        return { ok: false, error: `无法启动 LibreOffice：${run.spawnError.message || String(run.spawnError)}` }
      }
      if (run.timedOut) {
        return { ok: false, error: `转换超时（超过 ${timeoutMs} ms），已终止 LibreOffice 进程` }
      }
      if (run.code !== 0) {
        const detail = (run.stderr || run.stdout || '').trim().slice(-400)
        const reason = run.signal ? `信号 ${run.signal}` : `退出码 ${run.code ?? 'null'}`
        return { ok: false, error: `LibreOffice 转换失败（${reason}）${detail ? `：${detail}` : ''}` }
      }

      const producedFiles = fs
        .readdirSync(outDir)
        .filter((name) => !name.startsWith('.'))
        .map((name) => path.join(outDir, name))
        .filter((full) => {
          try {
            return fs.statSync(full).isFile()
          } catch {
            return false
          }
        })
      if (producedFiles.length === 0) {
        return { ok: false, error: '未生成输出文件（LibreOffice 没有产生结果）' }
      }
      if (producedFiles.length > 1) {
        return { ok: false, error: `输出目录出现了多个文件（${producedFiles.length} 个），无法确定唯一输出` }
      }
      const produced = producedFiles[0]
      const bytes = fs.statSync(produced).size
      if (Number.isFinite(maxOutputBytes) && maxOutputBytes > 0 && bytes > maxOutputBytes) {
        try {
          fs.rmSync(produced, { force: true })
        } catch {
          // 临时目录随后整体清理
        }
        return { ok: false, error: `输出文件超过上限（${bytes} 字节 > ${maxOutputBytes} 字节）` }
      }
      if (fs.existsSync(outputPath)) {
        return { ok: false, error: `输出文件已存在，拒绝覆盖：${outputPath}` }
      }
      try {
        fs.renameSync(produced, outputPath)
      } catch (error) {
        if (error?.code === 'EXDEV') {
          const tempTarget = `${outputPath}.tmp-${process.pid}-${Date.now()}`
          fs.copyFileSync(produced, tempTarget)
          fs.renameSync(tempTarget, outputPath)
        } else {
          throw error
        }
      }
      return {
        ok: true,
        inputPath,
        outputPath,
        format,
        bytes,
        durationMs: Date.now() - started,
        version,
      }
    } catch (error) {
      return { ok: false, error: `转换失败：${error?.message || String(error)}` }
    } finally {
      if (tmpRoot) {
        try {
          fs.rmSync(tmpRoot, { recursive: true, force: true })
        } catch {
          // 清理失败不掩盖主结果
        }
      }
      semaphore.release()
    }
  }

  return { convert, semaphore }
}
