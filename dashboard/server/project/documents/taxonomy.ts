import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import {
  isDocumentOrigin,
  isMarkdownPath,
  isReservedWorkspacePath,
  isSystemDocumentCategory,
  validateDocumentCategoryName,
  type DocumentIndexSync,
  type DocumentOrigin,
  type DocumentOverride,
  type DocumentStatus,
  type DocumentTaxonomy,
} from '../../../shared/documents.ts'
import { safePath } from '../../../shared/library.ts'
import { SyncError } from '../../core/errors.ts'
import { readJsonFile, writeFileAtomic } from './io.ts'

export { isSystemDocumentCategory }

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
