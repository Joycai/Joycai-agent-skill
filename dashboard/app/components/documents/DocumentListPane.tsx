'use client'

import { useMemo, type RefObject } from 'react'
import { BookMarked, FileText, FolderCog, Tag } from 'lucide-react'
import {
  DOCUMENT_ORIGIN_LABELS,
  DOCUMENT_STATUS_LABELS,
  type DocumentCategoryItem,
  type DocumentOrigin,
  type WorkspaceDocument,
} from '../../../shared/documents'
import { SearchField, SegmentedControl, SelectMenu, type SelectOptionGroup } from '../ui'

export type OriginFilter = 'all' | DocumentOrigin

const originOptions = [
  { value: 'all', label: '全部' },
  { value: 'index', label: '参考索引' },
  { value: 'reference', label: '参考资料' },
  { value: 'task', label: '任务文档' },
  { value: 'workspace', label: '工作区' },
] as const

export function filterDocuments(
  documents: WorkspaceDocument[],
  search: string,
  origin: OriginFilter,
  category: string,
): WorkspaceDocument[] {
  const q = search.trim().toLowerCase()
  return documents.filter((doc) => {
    if (origin !== 'all' && doc.origin !== origin) return false
    if (category && doc.category !== category) return false
    if (!q) return true
    return [doc.title, doc.path, doc.category, doc.scope ?? '', doc.source ?? '', doc.taskTitle ?? '', doc.excerpt, doc.content ?? '']
      .join(' ')
      .toLowerCase()
      .includes(q)
  })
}

export function buildDocumentCategoryEntries(categoryItems: DocumentCategoryItem[], includeCounts = false) {
  const customCats = categoryItems.filter((c) => !c.system)
  const systemCats = categoryItems.filter((c) => c.system)
  const formatLabel = (c: DocumentCategoryItem) => (includeCounts ? `${c.name} (${c.count})` : c.name)
  const groups: SelectOptionGroup[] = []
  if (customCats.length) {
    groups.push({ group: '自定义分类', items: customCats.map((c) => ({ value: c.name, label: formatLabel(c) })) })
  }
  groups.push({ group: '系统兜底分类', items: systemCats.map((c) => ({ value: c.name, label: formatLabel(c) })) })
  return groups
}

export function DocumentFilterBar({
  searchInputRef,
  search,
  origin,
  category,
  categories,
  canEdit,
  isFiltered,
  filteredCount,
  totalCount,
  onSearchChange,
  onOriginChange,
  onCategoryChange,
  onOpenCategoryDialog,
}: {
  searchInputRef: RefObject<HTMLInputElement | null>
  search: string
  origin: OriginFilter
  category: string
  categories: DocumentCategoryItem[]
  canEdit: boolean
  isFiltered: boolean
  filteredCount: number
  totalCount: number
  onSearchChange: (next: string) => void
  onOriginChange: (next: OriginFilter) => void
  onCategoryChange: (next: string) => void
  onOpenCategoryDialog: () => void
}) {
  const filterCategoryEntries = useMemo(
    () => [{ value: '', label: '全部分类' }, ...buildDocumentCategoryEntries(categories, true)],
    [categories],
  )

  return (
    <div className="tools docs-tools">
      <div className="actions filters wrap">
        <SearchField
          className="search"
          inputRef={searchInputRef}
          placeholder="搜索文档标题、路径、分类或正文"
          ariaLabel="搜索设定资料"
          maxLength={512}
          shortcut="/"
          value={search}
          onChange={(next) => {
            if (next === search) return
            onSearchChange(next)
          }}
        />
        <SegmentedControl
          className="docs-origin-seg"
          ariaLabel="文档类型"
          size="sm"
          value={origin}
          options={originOptions}
          onChange={(next) => {
            if (next === origin) return
            onOriginChange(next as OriginFilter)
          }}
        />
        <SelectMenu
          className="docs-cat-menu"
          size="sm"
          ariaLabel="筛选文档分类"
          leadingIcon={<Tag size={13} />}
          value={category}
          options={filterCategoryEntries}
          onChange={(next) => {
            if (next === category) return
            onCategoryChange(next)
          }}
        />
        {canEdit && (
          <button type="button" className="btn sm ghost docs-manage-cats-btn" onClick={onOpenCategoryDialog}>
            <FolderCog size={14} />
            管理分类
          </button>
        )}
        {isFiltered && totalCount > 0 && (
          <span className="count" role="status">
            显示 {filteredCount} / {totalCount}
          </span>
        )}
      </div>
    </div>
  )
}

export function DocumentListPane({
  documents,
  activeDocPath,
  onSelect,
}: {
  documents: WorkspaceDocument[]
  activeDocPath: string | null
  onSelect: (path: string) => void
}) {
  return (
    <div className="docs-list" role="listbox" aria-label="文档列表">
      {!documents.length ? (
        <div className="empty" role="status">
          <p>没有匹配的文档</p>
        </div>
      ) : null}
      {documents.map((doc) => {
        const selected = activeDocPath === doc.path
        return (
          <button
            key={doc.path}
            type="button"
            role="option"
            aria-selected={selected}
            className={'docs-item' + (selected ? ' active' : '')}
            onClick={() => onSelect(doc.path)}
          >
            <div className="docs-item-head">
              {doc.origin === 'index' ? <BookMarked size={14} /> : <FileText size={14} />}
              <span className="docs-item-title">{doc.title}</span>
            </div>
            <div className="docs-item-path">{doc.path}</div>
            <div className="docs-item-badges">
              <span className={`doc-badge origin-${doc.origin}`}>{DOCUMENT_ORIGIN_LABELS[doc.origin]}</span>
              {doc.indexStale && <span className="doc-badge stale">待同步</span>}
              {doc.status !== 'unregistered' && (
                <span className={`doc-badge status-${doc.status}`}>{DOCUMENT_STATUS_LABELS[doc.status]}</span>
              )}
              {doc.category && <span className="doc-badge cat">{doc.category}</span>}
              {!doc.exists && <span className="doc-badge missing">文件缺失</span>}
            </div>
            {doc.excerpt && <p className="docs-item-excerpt">{doc.excerpt}</p>}
          </button>
        )
      })}
    </div>
  )
}
