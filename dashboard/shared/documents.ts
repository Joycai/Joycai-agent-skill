export type DocumentOrigin = 'reference' | 'task' | 'workspace'
export type DocumentStatus =
  | 'confirmed'
  | 'provisional'
  | 'superseded'
  | 'unregistered'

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
}

export const DOCUMENT_ORIGIN_LABELS: Record<DocumentOrigin, string> = {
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
    const match = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)
    if (match && match[1]) return match[1].trim()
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
  reference: 0,
  task: 1,
  workspace: 2,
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
    if (a.origin === 'reference') {
      const statusDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status]
      if (statusDiff !== 0) return statusDiff
    }
    return collator.compare(a.path, b.path)
  })
}
