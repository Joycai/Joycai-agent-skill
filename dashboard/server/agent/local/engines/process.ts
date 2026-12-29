import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { SyncError } from '../../../core/errors.ts'
import type { ExecutableInfo } from './types.ts'

export const OUTPUT_BYTE_LIMIT = 32 * 1024 * 1024

export async function executable(engine: string): Promise<ExecutableInfo | undefined> {
  const envKey = 'FRAMEBASE_' + engine.toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_BIN'
  const configured = process.env[envKey]
  const files = configured
    ? [configured]
    : [
        ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute),
        join(homedir(), '.local', 'bin'),
      ].map((dir) =>
        join(dir, engine + (process.platform === 'win32' ? '.exe' : '')),
      )
  for (const path of files) {
    if (!isAbsolute(path)) continue
    try {
      const file = await realpath(path)
      await access(file, constants.X_OK)
      const info = await stat(file, { bigint: true })
      if (!info.isFile()) continue
      const stamp = createHash('sha256')
        .update([engine, file, info.ino, info.size, info.ctimeNs].join('\n'))
        .digest('hex')
      return { file, stamp }
    } catch {
      /* Not installed in this directory. */
    }
  }
}

export function environment() {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV }
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SYSTEMROOT',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
    'CODEX_HOME',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
    'ALL_PROXY',
    'SSL_CERT_FILE',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

export function runProcess(
  file: string,
  args: string[],
  cwd: string,
  input: string,
  signal: AbortSignal,
  extraEnv?: Record<string, string>,
) {
  signal.throwIfAborted()
  return new Promise<string>((resolve, reject) => {
    const group = process.platform !== 'win32'
    const child = spawn(file, args, {
      cwd,
      env: extraEnv ? { ...environment(), ...extraEnv } : environment(),
      detached: group,
      windowsHide: true,
      stdio: 'pipe',
    })
    const chunks: Buffer[] = []
    let size = 0
    let killed = false
    function kill() {
      killed = true
      if (!child.pid) return
      try {
        if (group) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        /* Exited before cancellation. */
      }
    }
    signal.addEventListener('abort', kill, { once: true })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.stderr.resume() // never relay CLI logs or credential failures verbatim
    child.stdout.on('data', (part: Buffer) => {
      size += part.length
      if (size > 512 * 1024) kill()
      else chunks.push(part)
    })
    child.on('error', () => {
      signal.removeEventListener('abort', kill)
      reject(new SyncError('无法启动本机 CLI，请检查安装和执行权限。'))
    })
    child.on('close', (code) => {
      signal.removeEventListener('abort', kill)
      if (killed || code !== 0)
        reject(
          new SyncError(
            killed
              ? '请求已停止或输出超限。'
              : '本机 CLI 执行失败，请检查版本、登录状态、沙箱权限和额度。',
          ),
        )
      else resolve(Buffer.concat(chunks).toString('utf8').trim())
    })
  })
}

export async function verifyDirectory(
  dir: string,
  identity: { dev: number; ino: number },
) {
  try {
    const current = await stat(dir)
    if (
      current.dev === identity.dev &&
      current.ino === identity.ino &&
      (await realpath(dir)) === dir
    )
      return
  } catch {
    // Missing or inaccessible directories must not trigger artifact fallback.
  }
  throw new SyncError('图片输出目录已变化。')
}

// Never dereference agent-provided URLs or absolute paths. Only accept a
// bounded, single-link regular file inside the verified output directory.
export async function readOutput(
  dir: string,
  identity: { dev: number; ino: number },
  name = 'result.png',
  since = 0,
) {
  await verifyDirectory(dir, identity)
  const file = await open(
    join(dir, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = await file.stat()
    await verifyDirectory(dir, identity)
    if (info.ctimeMs < since || info.mtimeMs < since)
      throw new SyncError('图片不属于本次调用，无法导入。')
    if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > OUTPUT_BYTE_LIMIT)
      throw new SyncError('结果必须是 32 MiB 以内的独立图片。')
    const buffer = Buffer.alloc(info.size)
    for (let pos = 0; pos < buffer.length;) {
      const { bytesRead } = await file.read(
        buffer,
        pos,
        buffer.length - pos,
        pos,
      )
      if (!bytesRead) throw new SyncError('图片返回不完整。')
      pos += bytesRead
    }
    return buffer
  } finally {
    await file.close()
  }
}
