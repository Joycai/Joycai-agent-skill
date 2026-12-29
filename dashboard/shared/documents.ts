export type DocumentOrigin = 'index' | 'reference' | 'task' | 'workspace'
export type DocumentStatus =
  | 'confirmed'
  | 'provisional'
  | 'superseded'
  | 'unregistered'

export const DOCUMENT_ORIGINS = [
  'index',
  'reference',
  'task',
  'workspace',
] as const

export const SYSTEM_DOCUMENT_CATEGORIES = [
  '未分类',
  '参考索引',
  '任务文档',
  '工作区说明',
] as const

export type SystemDocumentCategory =
  (typeof SYSTEM_DOCUMENT_CATEGORIES)[number]

export type DocumentCategoryItem = {
  name: string
  system: boolean
  count: number
}

export type DocumentOverride = {
  origin?: DocumentOrigin
  category?: string
}

export type DocumentIndexSync = {
  categoriesHash: string
  updatedAt: number
}

export type DocumentTaxonomy = {
  schema_version: 1
  categories: string[]
  overrides: Record<string, DocumentOverride>
  indexSync?: Record<string, DocumentIndexSync>
}

export type DocumentCategoryOp =
  | { type: 'create'; name: string }
  | { type: 'rename'; from: string; to: string }
  | { type: 'delete'; name: string }

export type WorkspaceDocument = {
  path: string
  title: string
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
  exists: boolean
  bytes?: number
  mtimeMs?: number
  excerpt: string
  content?: string
  truncated?: boolean
  indexStale?: boolean
}

export const DOCUMENT_ORIGIN_LABELS: Record<DocumentOrigin, string> = {
  index: '参考索引',
  reference: '参考资料',
  task: '任务文档',
  workspace: '工作区',
}

export const DOCUMENT_STATUS_LABELS: Record<DocumentStatus, string> = {
  confirmed: '已确认',
  provisional: '待确认',
  superseded: '已替代',
  unregistered: '未登记',
}

const SYSTEM_CATEGORY_SET = new Set<string>(SYSTEM_DOCUMENT_CATEGORIES)
const VALID_ORIGIN_SET = new Set<string>(DOCUMENT_ORIGINS)

export function isDocumentOrigin(value: unknown): value is DocumentOrigin {
  return typeof value === 'string' && VALID_ORIGIN_SET.has(value)
}

export function isSystemDocumentCategory(name: string): boolean {
  return SYSTEM_CATEGORY_SET.has(name)
}

export function defaultCategoryForOrigin(
  origin: DocumentOrigin,
): SystemDocumentCategory {
  if (origin === 'index') return '参考索引'
  if (origin === 'task') return '任务文档'
  if (origin === 'workspace') return '工作区说明'
  return '未分类'
}

export function isDefaultIndexPath(path: string): boolean {
  return /^references\/index\.(?:md|markdown)$/i.test(path)
}

export function validateDocumentCategoryName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (/[\x00-\x1f\x7f\r\n]/.test(raw)) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 40) return null
  return trimmed
}

export function isMarkdownPath(path: string): boolean {
  return /\.(?:md|markdown)$/i.test(path)
}

export function isReservedWorkspacePath(path: string): boolean {
  const parts = path.split('/')
  return parts.some((segment) =>
    /^(?:\.studio|dashboard|training|node_modules)$/i.test(segment),
  )
}

function stripFrontmatter(content: string): string {
  const match = content.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)
  return match ? content.slice(match[0].length) : content
}

export function extractMarkdownTitle(
  content: string,
  fallbackPath: string,
): string {
  const body = stripFrontmatter(content)
  for (const line of body.split(/\r?\n/)) {
    const match = line.match(/^#{1,6}\s+(.+)$/)
    if (match && match[1]) {
      const cleaned = match[1].replace(/\s+#+\s*$/, '').trim()
      if (cleaned) return cleaned
    }
  }
  const base = fallbackPath.split('/').pop() || fallbackPath
  return base.replace(/\.(?:md|markdown)$/i, '') || base
}

export function extractMarkdownExcerpt(content: string, maxLen = 180): string {
  const body = stripFrontmatter(content)
  const text = body
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !/^(?:#{1,6}\s+|---+$|\*\*\*+$|___+$|\|[\s:|-]+\|$)/.test(line),
    )
    .map((line) =>
      line
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[*_~`>#]/g, '')
        .replace(/^[-+]\s+\[[ xX]\]\s+/, ''),
    )
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length <= maxLen) return text
  return text.slice(0, maxLen).trimEnd() + '…'
}

export function resolveDocumentRelativePath(
  docPath: string,
  href: string,
): string | null {
  const raw = href.trim()
  if (!raw || raw.startsWith('#')) return null
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) return null
  const clean = raw.split('#')[0].split('?')[0]
  if (!clean || clean.startsWith('/') || /[\\:\0]/.test(clean)) return null
  let decoded = clean
  try {
    decoded = decodeURIComponent(clean)
  } catch {
    return null
  }
  if (decoded.startsWith('/') || /[\\:\0]/.test(decoded)) return null
  const baseParts = docPath.split('/').slice(0, -1)
  const resolved: string[] = [...baseParts]
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!resolved.length) return null
      resolved.pop()
      continue
    }
    resolved.push(part)
  }
  if (!resolved.length) return null
  const normalized = resolved.join('/')
  if (isReservedWorkspacePath(normalized)) return null
  return normalized
}

const ORIGIN_RANK: Record<DocumentOrigin, number> = {
  index: 0,
  reference: 1,
  task: 2,
  workspace: 3,
}

const STATUS_RANK: Record<DocumentStatus, number> = {
  confirmed: 0,
  provisional: 1,
  unregistered: 2,
  superseded: 3,
}

export function sortWorkspaceDocuments(
  docs: WorkspaceDocument[],
): WorkspaceDocument[] {
  const collator = new Intl.Collator('zh-CN')
  return [...docs].sort((a, b) => {
    const originDiff = ORIGIN_RANK[a.origin] - ORIGIN_RANK[b.origin]
    if (originDiff !== 0) return originDiff
    if (a.origin === 'reference' || a.origin === 'index') {
      const statusDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status]
      if (statusDiff !== 0) return statusDiff
    }
    return collator.compare(a.path, b.path)
  })
}

export function buildDocumentCategoryItems(
  docs: WorkspaceDocument[],
  customCategories: string[] = [],
): DocumentCategoryItem[] {
  const counts = new Map<string, number>()
  for (const doc of docs) {
    if (!doc.category) continue
    counts.set(doc.category, (counts.get(doc.category) ?? 0) + 1)
  }

  const seen = new Set<string>()
  const custom: DocumentCategoryItem[] = []
  for (const raw of customCategories) {
    const name = validateDocumentCategoryName(raw)
    if (!name || isSystemDocumentCategory(name) || seen.has(name)) continue
    seen.add(name)
    custom.push({
      name,
      system: false,
      count: counts.get(name) ?? 0,
    })
  }

  const collator = new Intl.Collator('zh-CN')
  const discovered = [...counts.keys()]
    .filter((name) => !isSystemDocumentCategory(name) && !seen.has(name))
    .sort((a, b) => collator.compare(a, b))
  for (const name of discovered) {
    seen.add(name)
    custom.push({
      name,
      system: false,
      count: counts.get(name) ?? 0,
    })
  }

  const system: DocumentCategoryItem[] = SYSTEM_DOCUMENT_CATEGORIES.map(
    (name) => ({
      name,
      system: true,
      count: counts.get(name) ?? 0,
    }),
  )

  return [...custom, ...system]
}

export function applyDocumentCategoryOpInMemory(
  docs: WorkspaceDocument[],
  customCategories: string[],
  op: DocumentCategoryOp,
): {
  documents: WorkspaceDocument[]
  customCategories: string[]
  categories: DocumentCategoryItem[]
} {
  const currentItems = buildDocumentCategoryItems(docs, customCategories)
  const existingNames = new Set(currentItems.map((c) => c.name))
  const nextCustom = [...customCategories].filter(
    (name) => !isSystemDocumentCategory(name),
  )
  let nextDocs = docs

  if (op.type === 'create') {
    const name = validateDocumentCategoryName(op.name)
    if (!name) throw new Error('分类名称需为 1–40 个有效字符。')
    if (isSystemDocumentCategory(name)) {
      throw new Error('该名称为系统兜底分类，不可重复创建。')
    }
    if (existingNames.has(name)) {
      throw new Error('分类名称已存在。')
    }
    nextCustom.push(name)
  } else if (op.type === 'rename') {
    const from = validateDocumentCategoryName(op.from)
    const to = validateDocumentCategoryName(op.to)
    if (!from || !to) throw new Error('分类名称需为 1–40 个有效字符。')
    if (isSystemDocumentCategory(from)) {
      throw new Error('系统兜底分类不可重命名。')
    }
    if (isSystemDocumentCategory(to)) {
      throw new Error('目标名称不能与系统兜底分类重名。')
    }
    if (from === to) throw new Error('新分类名称不能与原名称相同。')
    if (!existingNames.has(from)) throw new Error('找不到要重命名的分类。')
    if (existingNames.has(to)) throw new Error('目标分类名称已存在。')
    const idx = nextCustom.indexOf(from)
    if (idx >= 0) nextCustom[idx] = to
    else nextCustom.push(to)
    nextDocs = docs.map((d) =>
      d.category === from ? { ...d, category: to } : d,
    )
  } else if (op.type === 'delete') {
    const name = validateDocumentCategoryName(op.name)
    if (!name) throw new Error('分类名称无效。')
    if (isSystemDocumentCategory(name)) {
      throw new Error('系统兜底分类不可删除。')
    }
    if (!existingNames.has(name)) throw new Error('找不到要删除的分类。')
    const idx = nextCustom.indexOf(name)
    if (idx >= 0) nextCustom.splice(idx, 1)
    nextDocs = docs.map((d) =>
      d.category === name
        ? { ...d, category: defaultCategoryForOrigin(d.origin) }
        : d,
    )
  }

  return {
    documents: nextDocs,
    customCategories: nextCustom,
    categories: buildDocumentCategoryItems(nextDocs, nextCustom),
  }
}
