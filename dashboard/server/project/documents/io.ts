import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  sep,
} from 'node:path'
import {
  isMarkdownPath,
  isReservedWorkspacePath,
} from '../../../shared/documents.ts'
import { safePath } from '../../../shared/library.ts'
import {
  trimIncompleteUtf8Tail,
  withProjectWriteLock,
} from '../../core/fs-safe.ts'

export const MAX_DOC_BYTES = 2 * 1024 * 1024
export const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])

export function withDocWriteLock<T>(
  projectId: string,
  fn: () => Promise<T>,
): Promise<T> {
  return withProjectWriteLock(projectId, fn)
}

export async function writeFileAtomic(
  absPath: string,
  content: string,
  mode = 0o644,
): Promise<void> {
  const dir = dirname(absPath)
  await mkdir(dir, { recursive: true })
  const tmpPath = join(dir, `.${basename(absPath)}.${randomUUID()}.tmp`)
  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', flag: 'wx', mode })
    await rename(tmpPath, absPath)
  } catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }
}

export function isInsideRoot(root: string, candidate: string): string | null {
  const rel = relative(root, candidate)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep))
    return null
  const posix = rel.replaceAll('\\', '/')
  if (isReservedWorkspacePath(posix)) return null
  return posix
}

export async function readJsonFile(
  root: string,
  relPath: string,
): Promise<Record<string, unknown> | null> {
  if (!safePath(relPath)) return null
  const abs = join(root, relPath)
  try {
    const real = await realpath(abs)
    const rel = relative(root, real)
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep))
      return null
    const st = await lstat(real)
    if (!st.isFile() || st.size > 8_000_000) return null
    const text = await readFile(real, 'utf8')
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export async function readSafeMarkdownFile(
  root: string,
  relPath: string,
  maxBytes: number,
  includeContent: boolean,
  rejectOversize = false,
): Promise<
  | { exists: false; rejected?: boolean }
  | {
      exists: true
      bytes: number
      mtimeMs: number
      content?: string
      truncated: boolean
      oversize?: boolean
    }
> {
  if (
    !safePath(relPath) ||
    isReservedWorkspacePath(relPath) ||
    !isMarkdownPath(relPath)
  ) {
    return { exists: false, rejected: true }
  }
  const source = join(root, relPath)
  let real: string
  try {
    real = await realpath(source)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { exists: false }
    return { exists: false, rejected: true }
  }
  const inside = isInsideRoot(root, real)
  if (!inside || !isMarkdownPath(inside)) return { exists: false, rejected: true }
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(
      real,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { exists: false }
    if (code === 'ELOOP') return { exists: false, rejected: true }
    throw err
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) return { exists: false, rejected: true }
    const bytes = Number(stat.size)
    const mtimeMs = Number(stat.mtimeMs)
    if (rejectOversize && bytes > maxBytes) {
      return { exists: true, bytes, mtimeMs, truncated: true, oversize: true }
    }
    if (!includeContent) {
      return { exists: true, bytes, mtimeMs, truncated: bytes > maxBytes }
    }
    const truncated = bytes > maxBytes
    const toRead = Math.min(bytes, maxBytes)
    const buf = Buffer.alloc(toRead)
    let offset = 0
    while (offset < toRead) {
      const { bytesRead } = await handle.read(buf, offset, toRead - offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    let slice: Buffer = buf.subarray(0, offset)
    if (truncated && slice.length > 0) {
      slice = trimIncompleteUtf8Tail(slice)
    }
    return {
      exists: true,
      bytes,
      mtimeMs,
      content: slice.toString('utf8'),
      truncated,
    }
  } finally {
    await handle.close()
  }
}
