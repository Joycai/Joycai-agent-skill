import { constants } from 'node:fs'
import { lstat, open, readdir, readFile, realpath } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  extractMarkdownExcerpt,
  extractMarkdownTitle,
  isMarkdownPath,
  isReservedWorkspacePath,
  sortWorkspaceDocuments,
  type DocumentOrigin,
  type DocumentStatus,
  type WorkspaceDocument,
} from '../../shared/documents.ts'
import { safePath } from '../../shared/library.ts'
import { verify } from '../bridge/python-cli.ts'
import { SyncError } from '../core/errors.ts'
import { getProjectRow, readImage } from './media.ts'

const MAX_DOC_BYTES = 2 * 1024 * 1024
const MAX_INLINE_BYTES = 256 * 1024
const MAX_TOTAL_INLINE_BYTES = 4 * 1024 * 1024
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const VALID_STATUS = new Set<DocumentStatus>([
  'confirmed',
  'provisional',
  'superseded',
  'unregistered',
])

type RawDocRef = {
  title?: unknown
  path?: unknown
  category?: unknown
  scope?: unknown
  status?: unknown
  source?: unknown
  confirmation?: unknown
}

type RawReference = RawDocRef & {
  id?: unknown
  documents?: unknown
}

type RawTask = {
  id?: unknown
  title?: unknown
  documents?: unknown
}

type RawArchive = {
  path?: unknown
  archived?: unknown
  deleted?: unknown
}

type DraftDoc = {
  path: string
  explicitTitle?: string
  category: string
  origin: DocumentOrigin
  status: DocumentStatus
  scope?: string
  source?: string
  confirmation?: string
  taskId?: string
  taskTitle?: string
  referenceId?: string
  referenceTitle?: string
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function asStatus(value: unknown, fallback: DocumentStatus): DocumentStatus {
  return typeof value === 'string' && VALID_STATUS.has(value as DocumentStatus)
    ? (value as DocumentStatus)
    : fallback
}

function isInsideRoot(root: string, candidate: string): string | null {
  const rel = relative(root, candidate)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep))
    return null
  const posix = rel.replaceAll('\\', '/')
  if (isReservedWorkspacePath(posix)) return null
  return posix
}

async function readSafeMarkdownFile(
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
  if (!isInsideRoot(root, real)) return { exists: false, rejected: true }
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

async function scanMarkdownDir(
  root: string,
  startRel: string,
  maxDepth: number,
  out: string[],
) {
  const startAbs = join(root, startRel)
  let startReal: string
  try {
    startReal = await realpath(startAbs)
  } catch {
    return
  }
  if (!isInsideRoot(root, startReal)) return
  const visited = new Set<string>()
  async function walk(absDir: string, relDir: string, depth: number) {
    if (depth > maxDepth) return
    let realDir: string
    try {
      realDir = await realpath(absDir)
    } catch {
      return
    }
    if (!isInsideRoot(root, realDir) || visited.has(realDir)) return
    visited.add(realDir)
    let entries
    try {
      entries = await readdir(absDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name.toLowerCase() === '.studio')
        continue
      const nextRel = relDir ? relDir + '/' + entry.name : entry.name
      if (isReservedWorkspacePath(nextRel)) continue
      const nextAbs = join(absDir, entry.name)
      if (entry.isSymbolicLink()) {
        try {
          const target = await realpath(nextAbs)
          if (!isInsideRoot(root, target)) continue
          const st = await lstat(target)
          if (st.isDirectory()) {
            await walk(target, nextRel, depth + 1)
          } else if (st.isFile() && isMarkdownPath(entry.name)) {
            out.push(nextRel)
          }
        } catch {
          continue
        }
        continue
      }
      if (entry.isDirectory()) {
        await walk(nextAbs, nextRel, depth + 1)
      } else if (entry.isFile() && isMarkdownPath(entry.name)) {
        out.push(nextRel)
      }
    }
  }
  await walk(startAbs, startRel, 0)
}

async function readJsonFile(
  root: string,
  relPath: string,
): Promise<Record<string, unknown> | null> {
  if (!safePath(relPath)) return null
  const abs = join(root, relPath)
  try {
    const real = await realpath(abs)
    if (real !== abs && !isInsideRoot(root, real)) return null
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

export async function listWorkspaceDocuments(
  db: DatabaseSync,
  projectId: string,
): Promise<WorkspaceDocument[]> {
  const row = getProjectRow(db, projectId)
  const root = row.root
  await verify(root)

  const manifest = await readJsonFile(root, '.studio/project.json')
  if (!manifest) return []

  const archived = new Set<string>()
  if (Array.isArray(manifest.archives)) {
    for (const entry of manifest.archives as RawArchive[]) {
      if ((entry?.archived || entry?.deleted) && typeof entry.path === 'string')
        archived.add(entry.path)
    }
  }

  const drafts = new Map<string, DraftDoc>()
  const addDraft = (draft: DraftDoc) => {
    if (
      !safePath(draft.path) ||
      !isMarkdownPath(draft.path) ||
      isReservedWorkspacePath(draft.path) ||
      archived.has(draft.path) ||
      drafts.has(draft.path)
    )
      return
    drafts.set(draft.path, draft)
  }

  const refs = Array.isArray(manifest.references)
    ? (manifest.references as RawReference[])
    : []

  // Priority 1: registered reference .md entries
  for (const ref of refs) {
    const path = asString(ref?.path)
    if (!path || !isMarkdownPath(path)) continue
    const refId = asString(ref.id)
    const refTitle = asString(ref.title)
    addDraft({
      path,
      explicitTitle: refTitle,
      category: asString(ref.category) ?? '未分类',
      origin: 'reference',
      status: asStatus(ref.status, 'unregistered'),
      scope: asString(ref.scope),
      source: asString(ref.source),
      confirmation: asString(ref.confirmation),
      referenceId: refId,
      referenceTitle: refTitle,
    })
  }

  // Priority 2: reference .md attachments
  for (const ref of refs) {
    if (!Array.isArray(ref?.documents)) continue
    const refId = asString(ref.id)
    const refTitle = asString(ref.title)
    const refStatus = asStatus(ref.status, 'unregistered')
    for (const doc of ref.documents as RawDocRef[]) {
      const path = asString(doc?.path)
      if (!path || !isMarkdownPath(path)) continue
      addDraft({
        path,
        explicitTitle: asString(doc.title),
        category: asString(doc.category) ?? '未分类',
        origin: 'reference',
        status: asStatus(doc.status, refStatus),
        scope: asString(doc.scope),
        source: asString(doc.source),
        confirmation: asString(doc.confirmation),
        referenceId: refId,
        referenceTitle: refTitle,
      })
    }
  }

  // Load task manifests (explicit manifest.tasks + tasks/*/task.json)
  const taskPaths = new Set<string>()
  if (Array.isArray(manifest.tasks)) {
    for (const p of manifest.tasks) {
      if (typeof p === 'string' && safePath(p)) taskPaths.add(p)
    }
  }
  try {
    const taskEntries = await readdir(join(root, 'tasks'), {
      withFileTypes: true,
    })
    for (const entry of taskEntries) {
      if (!entry.isDirectory()) continue
      const candidate = `tasks/${entry.name}/task.json`
      if (safePath(candidate)) taskPaths.add(candidate)
    }
  } catch {
    // tasks/ may not exist
  }

  const taskByFolder = new Map<string, { id?: string; title?: string }>()
  for (const taskPath of [...taskPaths].sort()) {
    const task = (await readJsonFile(root, taskPath)) as RawTask | null
    if (!task) continue
    const taskId = asString(task.id)
    const taskTitle = asString(task.title)
    const folderParts = taskPath.split('/')
    if (folderParts.length >= 2 && folderParts[0] === 'tasks') {
      taskByFolder.set(folderParts.slice(0, 2).join('/'), {
        id: taskId,
        title: taskTitle,
      })
    }
    // Priority 3: task .md attachments
    if (Array.isArray(task.documents)) {
      for (const doc of task.documents as RawDocRef[]) {
        const path = asString(doc?.path)
        if (!path || !isMarkdownPath(path)) continue
        addDraft({
          path,
          explicitTitle: asString(doc.title),
          category: asString(doc.category) ?? '任务文档',
          origin: 'task',
          status: asStatus(doc.status, 'unregistered'),
          scope: asString(doc.scope),
          source: asString(doc.source),
          confirmation: asString(doc.confirmation),
          taskId,
          taskTitle,
        })
      }
    }
  }

  // Priority 4: recursive scan of references/**/*.md
  const refDiscovered: string[] = []
  await scanMarkdownDir(root, 'references', 8, refDiscovered)
  for (const path of refDiscovered) {
    addDraft({
      path,
      category: '未分类',
      origin: 'reference',
      status: 'unregistered',
    })
  }

  // Priority 5: scan of tasks/<task-id>/**/*.md (depth <= 3 inside tasks/)
  const taskDiscovered: string[] = []
  await scanMarkdownDir(root, 'tasks', 3, taskDiscovered)
  for (const path of taskDiscovered) {
    const parts = path.split('/')
    const folderKey = parts.length >= 2 ? parts.slice(0, 2).join('/') : ''
    const taskInfo = taskByFolder.get(folderKey)
    addDraft({
      path,
      category: '任务文档',
      origin: 'task',
      status: 'unregistered',
      taskId: taskInfo?.id,
      taskTitle: taskInfo?.title,
    })
  }

  // Priority 6: top-level workspace *.md
  try {
    const rootEntries = await readdir(root, { withFileTypes: true })
    rootEntries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of rootEntries) {
      if (!isMarkdownPath(entry.name)) continue
      if (isReservedWorkspacePath(entry.name)) continue
      if (entry.isDirectory()) continue
      if (entry.isSymbolicLink()) {
        try {
          const target = await realpath(join(root, entry.name))
          if (!isInsideRoot(root, target)) continue
          const st = await lstat(target)
          if (!st.isFile()) continue
        } catch {
          continue
        }
      } else if (!entry.isFile()) {
        continue
      }
      addDraft({
        path: entry.name,
        category: '工作区说明',
        origin: 'workspace',
        status: 'unregistered',
      })
    }
  } catch {
    // ignore unreadable root
  }

  let inlineBudget = MAX_TOTAL_INLINE_BYTES
  const results: WorkspaceDocument[] = []
  for (const draft of drafts.values()) {
    const file = await readSafeMarkdownFile(
      root,
      draft.path,
      MAX_INLINE_BYTES,
      inlineBudget > 0,
    )
    if (!file.exists) {
      // Preserve missing registered docs so users notice broken links,
      // but never emit phantom discovered docs.
      if (draft.status === 'unregistered' && !draft.referenceId && !draft.taskId)
        continue
      results.push({
        path: draft.path,
        title: draft.explicitTitle || extractMarkdownTitle('', draft.path),
        category: draft.category,
        origin: draft.origin,
        status: draft.status,
        ...(draft.scope && { scope: draft.scope }),
        ...(draft.source && { source: draft.source }),
        ...(draft.confirmation && { confirmation: draft.confirmation }),
        ...(draft.taskId && { taskId: draft.taskId }),
        ...(draft.taskTitle && { taskTitle: draft.taskTitle }),
        ...(draft.referenceId && { referenceId: draft.referenceId }),
        ...(draft.referenceTitle && { referenceTitle: draft.referenceTitle }),
        exists: false,
        excerpt: '',
      })
      continue
    }
    const content = file.content
    if (content !== undefined) {
      inlineBudget = Math.max(0, inlineBudget - Buffer.byteLength(content, 'utf8'))
    }
    const truncated =
      file.truncated || (content === undefined && file.bytes > 0)
    results.push({
      path: draft.path,
      title:
        draft.explicitTitle ||
        extractMarkdownTitle(content ?? '', draft.path),
      category: draft.category,
      origin: draft.origin,
      status: draft.status,
      ...(draft.scope && { scope: draft.scope }),
      ...(draft.source && { source: draft.source }),
      ...(draft.confirmation && { confirmation: draft.confirmation }),
      ...(draft.taskId && { taskId: draft.taskId }),
      ...(draft.taskTitle && { taskTitle: draft.taskTitle }),
      ...(draft.referenceId && { referenceId: draft.referenceId }),
      ...(draft.referenceTitle && { referenceTitle: draft.referenceTitle }),
      exists: true,
      bytes: file.bytes,
      mtimeMs: file.mtimeMs,
      excerpt: extractMarkdownExcerpt(content ?? ''),
      ...(content !== undefined && { content }),
      ...(truncated && { truncated: true }),
    })
  }
  return sortWorkspaceDocuments(results)
}

export async function readWorkspaceDocument(
  db: DatabaseSync,
  projectId: string,
  relPath: string,
) {
  const row = getProjectRow(db, projectId)
  await verify(row.root)
  if (!safePath(relPath) || isReservedWorkspacePath(relPath))
    throw new SyncError('文档路径不可用。', 403)
  if (!isMarkdownPath(relPath)) throw new SyncError('仅支持读取 Markdown 文件。', 400)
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

export async function readWorkspaceDocumentImage(
  db: DatabaseSync,
  projectId: string,
  relPath: string,
) {
  const row = getProjectRow(db, projectId)
  await verify(row.root)
  if (
    !safePath(relPath) ||
    isReservedWorkspacePath(relPath) ||
    !IMAGE_EXTS.has(extname(relPath).toLowerCase())
  )
    throw new SyncError('图片路径不可用。', 403)
  return readImage(row.root, relPath)
}
