import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { getRuntimeStore } from './runtime-store.ts'

/**
 * Serialize async writes for a given project ID or workspace root key using
 * the shared global runtime queue so HMR and multi-bundle routes stay ordered.
 */
export async function withProjectWriteLock<T>(
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const edits = getRuntimeStore().edits
  const previous = edits.get(key) ?? Promise.resolve()
  const task = previous.catch(() => undefined).then(fn)
  edits.set(key, task)
  try {
    return await task
  } finally {
    if (edits.get(key) === task) edits.delete(key)
  }
}

export async function writeFileAtomic(
  filePath: string,
  content: string | Uint8Array,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, content)
    await rename(tmpPath, filePath)
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw err
  }
}

/**
 * Cross-platform check verifying that `target` resolves strictly inside
 * `realRoot` (or equals `realRoot`). Always resolves `root` via `realpath`
 * first so macOS `/var` -> `/private/var` or symlinks do not misalign.
 */
export async function isInsideRealRoot(
  root: string,
  target: string,
): Promise<boolean> {
  try {
    const [realRoot, realTarget] = await Promise.all([
      realpath(root),
      realpath(target),
    ])
    const rel = relative(realRoot, realTarget)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  } catch {
    return false
  }
}

export function isPathInsideResolvedRoot(
  realRoot: string,
  realTarget: string,
): boolean {
  const rel = relative(realRoot, realTarget)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Read at most `maxBytes` from disk without loading the whole file into RAM,
 * and trim any trailing partial UTF-8 sequence so multi-byte characters (e.g.
 * CJK text) never turn into U+FFFD replacement characters.
 */
export async function readBoundedUtf8(
  filePath: string,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean; totalBytes: number }> {
  const info = await lstat(filePath)
  const totalBytes = info.size
  const toRead = Math.max(0, Math.min(totalBytes, maxBytes))
  const truncated = totalBytes > maxBytes
  if (toRead === 0) {
    return { text: '', truncated, totalBytes }
  }
  const fh = await open(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(toRead)
    let offset = 0
    while (offset < toRead) {
      const { bytesRead } = await fh.read(buf, offset, toRead - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    let slice: Buffer = buf.subarray(0, offset)
    if (truncated && slice.length > 0) {
      slice = Buffer.from(trimIncompleteUtf8Tail(slice))
    }
    return {
      text: slice.toString('utf8'),
      truncated,
      totalBytes,
    }
  } finally {
    await fh.close()
  }
}

export function trimIncompleteUtf8Tail(buf: Buffer): Buffer {
  if (buf.length === 0) return buf
  let end = buf.length
  // Walk back over up to 3 trailing continuation bytes (10xxxxxx).
  let cont = 0
  while (end > 0 && cont < 4 && (buf[end - 1] & 0xc0) === 0x80) {
    end--
    cont++
  }
  if (end === 0) return buf.subarray(0, 0)
  const lead = buf[end - 1]
  // ASCII byte is complete.
  if ((lead & 0x80) === 0) return buf
  let expectedLen = 0
  if ((lead & 0xe0) === 0xc0) expectedLen = 2
  else if ((lead & 0xf0) === 0xe0) expectedLen = 3
  else if ((lead & 0xf8) === 0xf0) expectedLen = 4
  const actualLen = cont + 1
  if (expectedLen > 0 && actualLen < expectedLen) {
    return buf.subarray(0, end - 1)
  }
  return buf
}

export function resolveRealLockKey(root: string): Promise<string> {
  return realpath(root).catch(() => resolve(root))
}
