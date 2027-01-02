import { lstat, realpath } from 'node:fs/promises'
import { dirname, extname, join, relative } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  defaultCategoryForOrigin,
  extractMarkdownExcerpt,
  extractMarkdownTitle,
  isDefaultIndexPath,
  isDocumentOrigin,
  isMarkdownPath,
  isReservedWorkspacePath,
  validateDocumentCategoryName,
  type DocumentCategoryOp,
  type DocumentOrigin,
} from '../../../shared/documents.ts'
import { safePath } from '../../../shared/library.ts'
import { verify } from '../../bridge/python-cli.ts'
import { SyncError } from '../../core/errors.ts'
import { getProjectRow, readImage, verifyProjectIdentity } from '../media.ts'
import {
  IMAGE_EXTS,
  isInsideRoot,
  MAX_DOC_BYTES,
  readSafeMarkdownFile,
  withDocWriteLock,
  writeFileAtomic,
} from './io.ts'
import { listWorkspaceDocumentsState } from './scanner.ts'
import {
  computeSampleCategoriesHash,
  isSystemDocumentCategory,
  readDocumentTaxonomy,
  writeDocumentTaxonomy,
} from './taxonomy.ts'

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
    const inside = isInsideRoot(realRoot, real)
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
    await verifyProjectIdentity(root, row.project_id)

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
    await verifyProjectIdentity(root, row.project_id)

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
