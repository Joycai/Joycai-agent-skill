import { lstat, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  buildDocumentCategoryItems,
  extractMarkdownExcerpt,
  extractMarkdownTitle,
  isDefaultIndexPath,
  isMarkdownPath,
  isReservedWorkspacePath,
  sortWorkspaceDocuments,
  type DocumentCategoryItem,
  type DocumentStatus,
  type WorkspaceDocument,
} from '../../../shared/documents.ts'
import { safePath } from '../../../shared/library.ts'
import { verify } from '../../bridge/python-cli.ts'
import { getProjectRow, verifyProjectIdentity } from '../media.ts'
import { isInsideRoot, readJsonFile, readSafeMarkdownFile } from './io.ts'
import {
  computeSampleCategoriesHash,
  readDocumentTaxonomy,
  type DraftDoc,
  type RawArchive,
  type RawDocRef,
  type RawReference,
  type RawTask,
} from './taxonomy.ts'

const MAX_INLINE_BYTES = 256 * 1024
const MAX_TOTAL_INLINE_BYTES = 4 * 1024 * 1024
const VALID_STATUS = new Set<DocumentStatus>([
  'confirmed',
  'provisional',
  'superseded',
  'unregistered',
])

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function asStatus(value: unknown, fallback: DocumentStatus): DocumentStatus {
  return typeof value === 'string' && VALID_STATUS.has(value as DocumentStatus)
    ? (value as DocumentStatus)
    : fallback
}

export async function scanMarkdownDir(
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
          const inside = isInsideRoot(root, target)
          if (!inside) continue
          const st = await lstat(target)
          if (st.isDirectory()) {
            await walk(target, nextRel, depth + 1)
          } else if (st.isFile() && isMarkdownPath(entry.name) && isMarkdownPath(inside)) {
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
  await verifyProjectIdentity(root, row.project_id)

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
