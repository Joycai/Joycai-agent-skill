import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readdir,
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
  buildDocumentCategoryItems,
  defaultCategoryForOrigin,
  extractMarkdownExcerpt,
  extractMarkdownTitle,
  isDefaultIndexPath,
  isDocumentOrigin,
  isMarkdownPath,
  isReservedWorkspacePath,
  isSystemDocumentCategory,
  sortWorkspaceDocuments,
  validateDocumentCategoryName,
  type DocumentCategoryItem,
  type DocumentCategoryOp,
  type DocumentIndexSync,
  type DocumentOrigin,
  type DocumentOverride,
  type DocumentStatus,
  type DocumentTaxonomy,
  type WorkspaceDocument,
} from '../../shared/documents.ts'
import { safePath } from '../../shared/library.ts'
import { verify } from '../bridge/python-cli.ts'
import { SyncError } from '../core/errors.ts'
import { getProjectRow, readImage } from './media.ts'

export const MAX_DOC_BYTES = 2 * 1024 * 1024
const MAX_INLINE_BYTES = 256 * 1024
const MAX_TOTAL_INLINE_BYTES = 4 * 1024 * 1024
const TAXONOMY_REL_PATH = '.studio/documents.json'
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const VALID_STATUS = new Set<DocumentStatus>([
  'confirmed',
  'provisional',
  'superseded',
  'unregistered',
])

const globalQueues = globalThis as typeof globalThis & {
  framebaseDocWriteQueues?: Map<string, Promise<unknown>>
}
const docWriteQueues = (globalQueues.framebaseDocWriteQueues ??= new Map())

async function withDocWriteLock<T>(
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

async function writeFileAtomic(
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

function emptyTaxonomy(): DocumentTaxonomy {
  return {
    schema_version: 1,
    categories: [],
    overrides: {},
    indexSync: {},
  }
}

async function readJsonFile(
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

export async function readDocumentTaxonomy(
  root: string,
  strict = false,
): Promise<DocumentTaxonomy> {
  const abs = join(root, TAXONOMY_REL_PATH)
  let rawText: string
  try {
    const st = await lstat(abs)
    if (st.isSymbolicLink() || !st.isFile()) {
      if (strict) throw new SyncError('文档分类配置文件路径不可用。', 403)
      return emptyTaxonomy()
    }
    const real = await realpath(abs)
    const rel = relative(root, real)
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) {
      if (strict) throw new SyncError('文档分类配置文件路径不可用。', 403)
      return emptyTaxonomy()
    }
    if (st.size > 2 * 1024 * 1024) {
      if (strict) throw new SyncError('文档分类配置文件过大，无法写入。', 422)
      return emptyTaxonomy()
    }
    rawText = await readFile(real, 'utf8')
  } catch (err) {
    if (err instanceof SyncError) throw err
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return emptyTaxonomy()
    }
    if (strict) throw new SyncError('无法读取 .studio/documents.json，已中止写入以保护原有数据。', 422)
    return emptyTaxonomy()
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    if (strict) {
      throw new SyncError(
        '.studio/documents.json 格式无效，已中止写入以防止覆盖原配置。',
        422,
      )
    }
    return emptyTaxonomy()
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    (parsed as Record<string, unknown>).schema_version !== 1
  ) {
    if (strict) {
      throw new SyncError(
        '不支持当前 .studio/documents.json 的版本或结构，已中止写入以防止覆盖。',
        422,
      )
    }
    return emptyTaxonomy()
  }
  const raw = parsed as Record<string, unknown>

  const categories: string[] = []
  const seenCats = new Set<string>()
  if (Array.isArray(raw.categories)) {
    for (const item of raw.categories) {
      const name = validateDocumentCategoryName(item)
      if (!name || isSystemDocumentCategory(name) || seenCats.has(name))
        continue
      seenCats.add(name)
      categories.push(name)
    }
  }

  const overrides: Record<string, DocumentOverride> = {}
  if (
    raw.overrides &&
    typeof raw.overrides === 'object' &&
    !Array.isArray(raw.overrides)
  ) {
    for (const [docPath, entry] of Object.entries(
      raw.overrides as Record<string, unknown>,
    )) {
      if (
        !safePath(docPath) ||
        !isMarkdownPath(docPath) ||
        isReservedWorkspacePath(docPath) ||
        !entry ||
        typeof entry !== 'object' ||
        Array.isArray(entry)
      ) {
        continue
      }
      const obj = entry as Record<string, unknown>
      const next: DocumentOverride = {}
      if (isDocumentOrigin(obj.origin)) next.origin = obj.origin
      const cat = validateDocumentCategoryName(obj.category)
      if (cat) next.category = cat
      if (next.origin !== undefined || next.category !== undefined) {
        overrides[docPath] = next
      }
    }
  }

  const indexSync: Record<string, DocumentIndexSync> = {}
  if (
    raw.indexSync &&
    typeof raw.indexSync === 'object' &&
    !Array.isArray(raw.indexSync)
  ) {
    for (const [docPath, entry] of Object.entries(
      raw.indexSync as Record<string, unknown>,
    )) {
      if (
        !safePath(docPath) ||
        !isMarkdownPath(docPath) ||
        isReservedWorkspacePath(docPath) ||
        !entry ||
        typeof entry !== 'object' ||
        Array.isArray(entry)
      ) {
        continue
      }
      const obj = entry as Record<string, unknown>
      if (
        typeof obj.categoriesHash === 'string' &&
        /^[0-9a-f]{64}$/.test(obj.categoriesHash) &&
        typeof obj.updatedAt === 'number' &&
        Number.isFinite(obj.updatedAt)
      ) {
        indexSync[docPath] = {
          categoriesHash: obj.categoriesHash,
          updatedAt: obj.updatedAt,
        }
      }
    }
  }

  return {
    schema_version: 1,
    categories,
    overrides,
    indexSync,
  }
}

async function writeDocumentTaxonomy(
  root: string,
  taxonomy: DocumentTaxonomy,
): Promise<void> {
  const studioDir = join(root, '.studio')
  try {
    const dirStat = await lstat(studioDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new SyncError('.studio 目录路径不可用。', 403)
    }
  } catch (err) {
    if (err instanceof SyncError) throw err
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      await mkdir(studioDir, { recursive: true })
    } else {
      throw err
    }
  }
  const realStudioDir = await realpath(studioDir)
  const studioRel = relative(root, realStudioDir)
  if (
    !studioRel ||
    isAbsolute(studioRel) ||
    studioRel === '..' ||
    studioRel.startsWith('..' + sep)
  ) {
    throw new SyncError('.studio 目录超出项目根目录，拒绝写入。', 403)
  }

  const target = join(realStudioDir, 'documents.json')
  try {
    const st = await lstat(target)
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new SyncError('文档分类配置文件路径不可用。', 403)
    }
  } catch (err) {
    if (err instanceof SyncError) throw err
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
  }
  const normalized: DocumentTaxonomy = {
    schema_version: 1,
    categories: taxonomy.categories,
    overrides: taxonomy.overrides,
    ...(taxonomy.indexSync &&
      Object.keys(taxonomy.indexSync).length > 0 && {
        indexSync: taxonomy.indexSync,
      }),
  }
  await writeFileAtomic(target, JSON.stringify(normalized, null, 2) + '\n')
}

export async function computeSampleCategoriesHash(
  root: string,
): Promise<string | null> {
  const meta = await readJsonFile(root, '.studio/meta.json')
  if (!meta) return null
  const categories = Array.isArray(meta.categories)
    ? meta.categories.filter((c): c is string => typeof c === 'string')
    : []
  const subcategories: Record<string, string[]> = {}
  if (
    meta.subcategories &&
    typeof meta.subcategories === 'object' &&
    !Array.isArray(meta.subcategories)
  ) {
    for (const key of Object.keys(
      meta.subcategories as Record<string, unknown>,
    ).sort()) {
      const val = (meta.subcategories as Record<string, unknown>)[key]
      if (Array.isArray(val)) {
        subcategories[key] = val.filter(
          (s): s is string => typeof s === 'string',
        )
      }
    }
  }
  if (categories.length === 0 && Object.keys(subcategories).length === 0) {
    return null
  }
  return createHash('sha256')
    .update(JSON.stringify({ categories, subcategories }))
    .digest('hex')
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

export async function listWorkspaceDocumentsState(
  db: DatabaseSync,
  projectId: string,
): Promise<{
  documents: WorkspaceDocument[]
  categories: DocumentCategoryItem[]
}> {
  const row = getProjectRow(db, projectId)
  const root = row.root
  await verify(root)

  const manifest = await readJsonFile(root, '.studio/project.json')
  if (!manifest) {
    return {
      documents: [],
      categories: buildDocumentCategoryItems([], []),
    }
  }

  const [taxonomy, categoriesHash] = await Promise.all([
    readDocumentTaxonomy(root),
    computeSampleCategoriesHash(root),
  ])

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
    const defaultIndex = isDefaultIndexPath(path)
    const explicitCat = asString(ref.category)
    addDraft({
      path,
      explicitTitle: refTitle,
      category: explicitCat ?? (defaultIndex ? '参考索引' : '未分类'),
      origin: defaultIndex ? 'index' : 'reference',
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
      const defaultIndex = isDefaultIndexPath(path)
      const explicitCat = asString(doc.category)
      addDraft({
        path,
        explicitTitle: asString(doc.title),
        category: explicitCat ?? (defaultIndex ? '参考索引' : '未分类'),
        origin: defaultIndex ? 'index' : 'reference',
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
    const defaultIndex = isDefaultIndexPath(path)
    addDraft({
      path,
      category: defaultIndex ? '参考索引' : '未分类',
      origin: defaultIndex ? 'index' : 'reference',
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

  // Apply persisted user overrides from .studio/documents.json
  for (const draft of drafts.values()) {
    const override = taxonomy.overrides[draft.path]
    if (!override) continue
    if (override.origin) draft.origin = override.origin
    if (override.category) draft.category = override.category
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
      inlineBudget = Math.max(
        0,
        inlineBudget - Buffer.byteLength(content, 'utf8'),
      )
    }
    const truncated =
      file.truncated || (content === undefined && file.bytes > 0)
    const indexStale =
      draft.origin === 'index' && categoriesHash !== null
        ? taxonomy.indexSync?.[draft.path]?.categoriesHash !== categoriesHash
        : undefined
    results.push({
      path: draft.path,
      title:
        draft.explicitTitle || extractMarkdownTitle(content ?? '', draft.path),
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
      ...(indexStale !== undefined && { indexStale }),
    })
  }
  const sorted = sortWorkspaceDocuments(results)
  return {
    documents: sorted,
    categories: buildDocumentCategoryItems(sorted, taxonomy.categories),
  }
}

export async function listWorkspaceDocuments(
  db: DatabaseSync,
  projectId: string,
): Promise<WorkspaceDocument[]> {
  return (await listWorkspaceDocumentsState(db, projectId)).documents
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

    let real: string
    try {
      real = await realpath(targetAbs)
    } catch {
      throw new SyncError('文档路径不可用。', 403)
    }
    if (!isInsideRoot(root, real)) {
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

export async function updateWorkspaceDocumentMeta(
  db: DatabaseSync,
  projectId: string,
  relPath: string,
  patch: { origin?: unknown; category?: unknown },
) {
  return withDocWriteLock(projectId, async () => {
    const row = getProjectRow(db, projectId)
    const root = row.root
    await verify(root)

    if (!safePath(relPath) || isReservedWorkspacePath(relPath))
      throw new SyncError('文档路径不可用。', 403)
    if (!isMarkdownPath(relPath))
      throw new SyncError('仅支持修改 Markdown 文档属性。', 400)

    const current = await listWorkspaceDocumentsState(db, projectId)
    if (!current.documents.some((d) => d.path === relPath)) {
      throw new SyncError('找不到指定的文档。', 404)
    }

    let nextOrigin: DocumentOrigin | undefined
    if (patch.origin !== undefined) {
      if (!isDocumentOrigin(patch.origin)) {
        throw new SyncError('无效的文档类型。', 400)
      }
      nextOrigin = patch.origin
    }

    let nextCategory: string | undefined
    if (patch.category !== undefined) {
      const validCat = validateDocumentCategoryName(patch.category)
      if (!validCat) {
        throw new SyncError('分类名称需为 1–40 个有效字符。', 400)
      }
      nextCategory = validCat
    }

    if (nextOrigin === undefined && nextCategory === undefined) {
      return current
    }

    const taxonomy = await readDocumentTaxonomy(root, true)
    const prev = taxonomy.overrides[relPath] ?? {}
    taxonomy.overrides[relPath] = {
      ...prev,
      ...(nextOrigin !== undefined && { origin: nextOrigin }),
      ...(nextCategory !== undefined && { category: nextCategory }),
    }
    if (
      nextCategory !== undefined &&
      !isSystemDocumentCategory(nextCategory) &&
      !taxonomy.categories.includes(nextCategory)
    ) {
      taxonomy.categories.push(nextCategory)
    }
    await writeDocumentTaxonomy(root, taxonomy)
    return listWorkspaceDocumentsState(db, projectId)
  })
}

export async function mutateDocumentCategory(
  db: DatabaseSync,
  projectId: string,
  op: DocumentCategoryOp,
) {
  return withDocWriteLock(projectId, async () => {
    const row = getProjectRow(db, projectId)
    const root = row.root
    await verify(root)

    if (!op || typeof op !== 'object') {
      throw new SyncError('无效的分类操作。', 400)
    }

    const state = await listWorkspaceDocumentsState(db, projectId)
    const taxonomy = await readDocumentTaxonomy(root, true)
    const existingNames = new Set(state.categories.map((c) => c.name))

    if (op.type === 'create') {
      const name = validateDocumentCategoryName(op.name)
      if (!name) throw new SyncError('分类名称需为 1–40 个有效字符。', 400)
      if (isSystemDocumentCategory(name)) {
        throw new SyncError('该名称为系统兜底分类，不可重复创建。', 400)
      }
      if (existingNames.has(name)) {
        throw new SyncError('分类名称已存在。', 409)
      }
      taxonomy.categories.push(name)
    } else if (op.type === 'rename') {
      const from = validateDocumentCategoryName(op.from)
      const to = validateDocumentCategoryName(op.to)
      if (!from || !to)
        throw new SyncError('分类名称需为 1–40 个有效字符。', 400)
      if (isSystemDocumentCategory(from)) {
        throw new SyncError('系统兜底分类不可重命名。', 400)
      }
      if (isSystemDocumentCategory(to)) {
        throw new SyncError('目标名称不能与系统兜底分类重名。', 400)
      }
      if (from === to) {
        throw new SyncError('新分类名称不能与原名称相同。', 400)
      }
      if (!existingNames.has(from)) {
        throw new SyncError('找不到要重命名的分类。', 404)
      }
      if (existingNames.has(to)) {
        throw new SyncError('目标分类名称已存在。', 409)
      }
      const idx = taxonomy.categories.indexOf(from)
      if (idx >= 0) taxonomy.categories[idx] = to
      else taxonomy.categories.push(to)

      for (const doc of state.documents) {
        if (doc.category === from) {
          taxonomy.overrides[doc.path] = {
            ...(taxonomy.overrides[doc.path] ?? {}),
            category: to,
          }
        }
      }
      for (const override of Object.values(taxonomy.overrides)) {
        if (override.category === from) override.category = to
      }
    } else if (op.type === 'delete') {
      const name = validateDocumentCategoryName(op.name)
      if (!name) throw new SyncError('分类名称无效。', 400)
      if (isSystemDocumentCategory(name)) {
        throw new SyncError('系统兜底分类不可删除。', 400)
      }
      if (!existingNames.has(name)) {
        throw new SyncError('找不到要删除的分类。', 404)
      }
      const idx = taxonomy.categories.indexOf(name)
      if (idx >= 0) taxonomy.categories.splice(idx, 1)

      for (const doc of state.documents) {
        if (doc.category === name) {
          taxonomy.overrides[doc.path] = {
            ...(taxonomy.overrides[doc.path] ?? {}),
            category: defaultCategoryForOrigin(doc.origin),
          }
        }
      }
      for (const override of Object.values(taxonomy.overrides)) {
        if (override.category === name) {
          override.category = defaultCategoryForOrigin(
            override.origin ?? 'reference',
          )
        }
      }
    } else {
      throw new SyncError('无效的分类操作。', 400)
    }

    await writeDocumentTaxonomy(root, taxonomy)
    return listWorkspaceDocumentsState(db, projectId)
  })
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
