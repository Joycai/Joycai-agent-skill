import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  defaultCategoryForOrigin,
  isDocumentOrigin,
  isMarkdownPath,
  isReservedWorkspacePath,
  isSystemDocumentCategory,
  validateDocumentCategoryName,
  type DocumentCategoryOp,
  type DocumentIndexSync,
  type DocumentOrigin,
  type DocumentOverride,
  type DocumentStatus,
  type DocumentTaxonomy,
} from '../../../shared/documents.ts'
import { safePath } from '../../../shared/library.ts'
import { verify } from '../../bridge/python-cli.ts'
import { SyncError } from '../../core/errors.ts'
import { getProjectRow, verifyProjectIdentity } from '../media.ts'
import { readJsonFile, withDocWriteLock, writeFileAtomic } from './io.ts'
import { listWorkspaceDocumentsState } from './scanner.ts'

const TAXONOMY_REL_PATH = '.studio/documents.json'

export type RawDocRef = {
  title?: unknown
  path?: unknown
  category?: unknown
  scope?: unknown
  status?: unknown
  source?: unknown
  confirmation?: unknown
}

export type RawReference = RawDocRef & {
  id?: unknown
  documents?: unknown
}

export type RawTask = {
  id?: unknown
  title?: unknown
  documents?: unknown
}

export type RawArchive = {
  path?: unknown
  archived?: unknown
  deleted?: unknown
}

export type DraftDoc = {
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

export function emptyTaxonomy(): DocumentTaxonomy {
  return {
    schema_version: 1,
    categories: [],
    overrides: {},
    indexSync: {},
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

export async function writeDocumentTaxonomy(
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
