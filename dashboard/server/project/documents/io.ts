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
  extname,
  isAbsolute,
  join,
  relative,
  sep,
} from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  extractMarkdownExcerpt,
  extractMarkdownTitle,
  isDefaultIndexPath,
  isMarkdownPath,
  isReservedWorkspacePath,
} from '../../../shared/documents.ts'
import { safePath } from '../../../shared/library.ts'
import { verify } from '../../bridge/python-cli.ts'
import { SyncError } from '../../core/errors.ts'
import { getProjectRow, readImage, verifyProjectIdentity } from '../media.ts'
import { listWorkspaceDocumentsState } from './scanner.ts'
import {
  computeSampleCategoriesHash,
  readDocumentTaxonomy,
  writeDocumentTaxonomy,
} from './taxonomy.ts'

export const MAX_DOC_BYTES = 2 * 1024 * 1024
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])

const globalQueues = globalThis as typeof globalThis & {
  framebaseDocWriteQueues?: Map<string, Promise<unknown>>
}
const docWriteQueues = (globalQueues.framebaseDocWriteQueues ??= new Map())

export async function withDocWriteLock<T>(
  projectId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = docWriteQueues.get(projectId)
  const run = (async () => {
    if (prev) await prev.catch(() => {})
    return fn()
  })()
  docWriteQueues.set(projectId, run)
  try {
    return await run
  } finally {
    if (docWriteQueues.get(projectId) === run) docWriteQueues.delete(projectId)
  }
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
    return {
      exists: true,
      bytes,
      mtimeMs,
      content: buf.subarray(0, offset).toString('utf8'),
      truncated,
    }
  } finally {
    await handle.close()
  }
}

export async function readWorkspaceDocument(
  db: DatabaseSync,
  projectId: string,
  relPath: string,
) {
  const row = getProjectRow(db, projectId)
  await verify(row.root)
  await verifyProjectIdentity(row.root, row.project_id)
  if (!safePath(relPath) || isReservedWorkspacePath(relPath))
    throw new SyncError('文档路径不可用。', 403)
  if (!isMarkdownPath(relPath))
    throw new SyncError('仅支持读取 Markdown 文件。', 400)
  const file = await readSafeMarkdownFile(
    row.root,
    relPath,
    MAX_DOC_BYTES,
    true,
    true,
  )
  if (!file.exists) {
    if (file.rejected) throw new SyncError('文档路径不可用。', 403)
    throw new SyncError('找不到指定的文档。', 404)
  }
  if (file.oversize || file.bytes > MAX_DOC_BYTES)
    throw new SyncError('文档超过 2 MiB 限制，请在本地编辑器中打开。', 413)
  return {
    path: relPath,
    content: file.content ?? '',
    bytes: file.bytes,
    mtimeMs: file.mtimeMs,
  }
}

export async function saveWorkspaceDocument(
  db: DatabaseSync,
  projectId: string,
  relPath: string,
  content: string,
  expectedMtimeMs?: number,
) {
  return withDocWriteLock(projectId, async () => {
    const row = getProjectRow(db, projectId)
    const root = row.root
    await verify(root)
    await verifyProjectIdentity(root, row.project_id)

    if (!safePath(relPath) || isReservedWorkspacePath(relPath))
      throw new SyncError('文档路径不可用。', 403)
    if (!isMarkdownPath(relPath))
      throw new SyncError('仅支持保存 Markdown 文件。', 400)
    if (typeof content !== 'string')
      throw new SyncError('文档内容格式无效。', 400)
    if (Buffer.byteLength(content, 'utf8') > MAX_DOC_BYTES)
      throw new SyncError('文档超过 2 MiB 限制，无法保存。', 413)

    const targetAbs = join(root, relPath)
    let st
    try {
      st = await lstat(targetAbs)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        throw new SyncError('找不到指定的文档。', 404)
      }
      throw new SyncError('文档路径不可用。', 403)
    }
    if (st.isSymbolicLink()) {
      throw new SyncError('不允许写入符号链接文档。', 403)
    }
    if (!st.isFile()) {
      throw new SyncError('文档路径不可用。', 403)
    }

    const realRoot = await realpath(root)
    let realParent: string
    try {
      realParent = await realpath(dirname(targetAbs))
    } catch {
      throw new SyncError('文档路径不可用。', 403)
    }
    const expectedParent = join(realRoot, relative(root, dirname(targetAbs)))
    if (realParent !== expectedParent) {
      throw new SyncError('不允许写入符号链接目录下的文档。', 403)
    }
    let real: string
    try {
      real = await realpath(targetAbs)
    } catch {
      throw new SyncError('文档路径不可用。', 403)
    }
    const inside = isInsideRoot(root, real)
    if (!inside || !isMarkdownPath(inside)) {
      throw new SyncError('文档路径不可用。', 403)
    }

    if (
      expectedMtimeMs !== undefined &&
      typeof expectedMtimeMs === 'number' &&
      Number.isFinite(expectedMtimeMs) &&
      Math.abs(Number(st.mtimeMs) - expectedMtimeMs) > 1
    ) {
      throw new SyncError('文档已在外部被修改，请重新载入后再保存。', 409)
    }

    await writeFileAtomic(real, content, st.mode & 0o777 || 0o644)
    const afterStat = await lstat(real)

    // Record index sync hash when saving a document classified as 'index'.
    const taxonomy = await readDocumentTaxonomy(root, true)
    const effectiveOrigin =
      taxonomy.overrides[relPath]?.origin ??
      (isDefaultIndexPath(relPath) ? 'index' : 'reference')
    if (effectiveOrigin === 'index') {
      const categoriesHash = await computeSampleCategoriesHash(root)
      if (categoriesHash) {
        taxonomy.indexSync = {
          ...(taxonomy.indexSync ?? {}),
          [relPath]: { categoriesHash, updatedAt: Date.now() },
        }
        await writeDocumentTaxonomy(root, taxonomy)
      }
    }

    const state = await listWorkspaceDocumentsState(db, projectId)
    return {
      path: relPath,
      bytes: Number(afterStat.size),
      mtimeMs: Number(afterStat.mtimeMs),
      title: extractMarkdownTitle(content, relPath),
      excerpt: extractMarkdownExcerpt(content),
      state,
    }
  })
}

export async function readWorkspaceDocumentImage(
  db: DatabaseSync,
  projectId: string,
  relPath: string,
) {
  const row = getProjectRow(db, projectId)
  await verify(row.root)
  await verifyProjectIdentity(row.root, row.project_id)
  if (
    !safePath(relPath) ||
    isReservedWorkspacePath(relPath) ||
    !IMAGE_EXTS.has(extname(relPath).toLowerCase())
  )
    throw new SyncError('图片路径不可用。', 403)
  return readImage(row.root, relPath)
}
