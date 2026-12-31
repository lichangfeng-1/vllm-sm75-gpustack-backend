/**
 * 统一临时目录解析（1.1.1）：按 uid 隔离默认 profileRoot＋逐级回退。
 *
 * 背景：镜像构建期以 root 跑单测可能在 /tmp 留下 root:root 0755 的 dsh-lo26 共享目录，
 * 运行期 DSH uid1000 直接在该目录 mkdtemp 会 EACCES。本模块把默认根改为
 * `<os.tmpdir()>/dsh-lo26-<uid>`，并允许显式/默认根不可写时依次回退到
 * `~/.cache/dsh-lo26-<uid>` → `os.tmpdir()`（直接在其下建临时目录，不再建共享子目录）。
 *
 * makeTempDir 候选顺序：
 *   1) 显式非空 profileRoot（保持既有测试/用户配置语义，可写时优先）
 *   2) defaultProfileRoot() = <os.tmpdir()>/dsh-lo26-<uid>
 *   3) <os.homedir()>/.cache/dsh-lo26-<uid>
 *   4) <os.tmpdir()>（直接 mkdtemp，不建 dsh-lo26 子目录）
 * 每个候选：mkdirSync(recursive) → accessSync(W_OK|X_OK) → mkdtempSync(prefix) → chmod 0700；
 * 任一步失败记录并继续下一候选；全失败抛中文错误（含已尝试路径与末错）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 当前运行用户 uid；非 POSIX 平台（无 process.getuid）用 'user' 占位。 */
export function currentUid() {
  return typeof process.getuid === 'function' ? process.getuid() : 'user'
}

/** 默认 profileRoot：<os.tmpdir()>/dsh-lo26-<uid>（按 uid 隔离，避免共享固定目录撞权限）。 */
export function defaultProfileRoot() {
  return path.join(os.tmpdir(), `dsh-lo26-${currentUid()}`)
}

/**
 * 在可写基目录下创建 0700 临时目录，返回 { dir, base }。
 * @param {{profileRoot?: string, prefix?: string}} [options]
 * @returns {{dir: string, base: string}}
 */
export function makeTempDir({ profileRoot = '', prefix = 'dsh-lo26-' } = {}) {
  const explicit = typeof profileRoot === 'string' ? profileRoot.trim() : ''
  const candidates = []
  if (explicit !== '') candidates.push(path.resolve(explicit))
  candidates.push(defaultProfileRoot())
  candidates.push(path.join(os.homedir(), '.cache', `dsh-lo26-${currentUid()}`))
  candidates.push(os.tmpdir())

  const tried = []
  const failures = []
  const seen = new Set()
  let lastError = null
  for (const candidate of candidates) {
    const base = path.resolve(candidate)
    if (seen.has(base)) continue
    seen.add(base)
    tried.push(base)
    try {
      fs.mkdirSync(base, { recursive: true })
      fs.accessSync(base, fs.constants.W_OK | fs.constants.X_OK)
      const dir = fs.mkdtempSync(path.join(base, prefix))
      try {
        fs.chmodSync(dir, 0o700)
      } catch {
        // 非 POSIX 平台忽略 chmod
      }
      return { dir, base }
    } catch (error) {
      lastError = error
      failures.push(`${base}（${error?.code || error?.message || '未知错误'}）`)
    }
  }
  const reason = lastError?.code || lastError?.message || '未知错误'
  throw new Error(`无法创建 dsh-lo26 临时目录；已尝试：${failures.join('、') || tried.join('、')}；末错：${reason}`)
}
