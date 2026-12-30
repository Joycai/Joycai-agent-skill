'use client'

import { useMemo } from 'react'
import { ArrowLeft, Copy } from 'lucide-react'
import {
  DOCUMENT_ORIGIN_LABELS,
  DOCUMENT_ORIGINS,
  DOCUMENT_STATUS_LABELS,
  type DocumentCategoryItem,
  type DocumentOrigin,
  type WorkspaceDocument,
} from '../../../shared/documents'
import { SegmentedControl, SelectMenu } from '../ui'
import { buildDocumentCategoryEntries } from './DocumentListPane'

export type DocumentViewMode = 'rendered' | 'edit' | 'raw'

function formatBytes(bytes?: number) {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function DocumentHeaderBar({
  doc,
  viewMode,
  canEdit,
  loadingContentPath,
  metaSaving,
  categories,
  onBack,
  onChangeViewMode,
  onChangeOrigin,
  onChangeCategory,
  onNotify,
}: {
  doc: WorkspaceDocument
  viewMode: DocumentViewMode
  canEdit: boolean
  loadingContentPath: string | null
  metaSaving: boolean
  categories: DocumentCategoryItem[]
  onBack: () => void
  onChangeViewMode: (next: DocumentViewMode) => void
  onChangeOrigin: (next: DocumentOrigin) => void
  onChangeCategory: (next: string) => void
  onNotify: (msg: string) => void
}) {
  const docCategoryEntries = useMemo(() => buildDocumentCategoryEntries(categories, false), [categories])

  const readModeOptions = useMemo(
    () => [
      { value: 'rendered', label: '阅读' },
      {
        value: 'edit',
        label: '编辑',
        disabled:
          !canEdit ||
          !doc.exists ||
          Boolean(doc.truncated) ||
          doc.content === undefined ||
          loadingContentPath === doc.path,
      },
      { value: 'raw', label: '源码' },
    ],
    [canEdit, doc.exists, doc.truncated, doc.content, doc.path, loadingContentPath],
  )

  async function copyPath(path: string) {
    try {
      await navigator.clipboard.writeText(path)
      onNotify('已复制文档路径')
    } catch {
      onNotify('复制失败，请手动选中路径')
    }
  }

  return (
    <>
      <header className="docs-reader-head">
        <button type="button" className="btn sm ghost docs-back-btn" onClick={onBack}>
          <ArrowLeft size={14} />
          返回列表
        </button>
        <div className="docs-reader-meta">
          <h2>{doc.title}</h2>
          <div className="docs-reader-sub">
            <code className="docs-path-pill">{doc.path}</code>
            <button
              type="button"
              className="icon docs-copy-btn"
              aria-label="复制文档路径"
              title="复制文档路径"
              onClick={() => void copyPath(doc.path)}
            >
              <Copy size={13} />
            </button>
            <span className={`doc-badge origin-${doc.origin}`}>{DOCUMENT_ORIGIN_LABELS[doc.origin]}</span>
            <span className={`doc-badge status-${doc.status}`}>{DOCUMENT_STATUS_LABELS[doc.status]}</span>
            {doc.category && <span className="doc-badge cat">{doc.category}</span>}
            {doc.bytes !== undefined && <span className="docs-size">{formatBytes(doc.bytes)}</span>}
          </div>
        </div>
        <SegmentedControl
          className="docs-mode-seg"
          ariaLabel="文档显示模式"
          size="sm"
          value={viewMode}
          options={readModeOptions}
          onChange={(next) => onChangeViewMode(next as DocumentViewMode)}
        />
      </header>

      {canEdit && (
        <div className="docs-meta-controls">
          <div className="docs-meta-field">
            <span className="docs-meta-label">类型</span>
            <SelectMenu
              size="sm"
              align="left"
              ariaLabel="修改文档类型"
              disabled={metaSaving}
              value={doc.origin}
              options={DOCUMENT_ORIGINS.map((value) => ({ value, label: DOCUMENT_ORIGIN_LABELS[value] }))}
              onChange={(next) => onChangeOrigin(next as DocumentOrigin)}
            />
          </div>
          <div className="docs-meta-field">
            <span className="docs-meta-label">分类</span>
            <SelectMenu
              size="sm"
              align="left"
              ariaLabel="修改文档分类"
              disabled={metaSaving}
              value={doc.category}
              options={docCategoryEntries}
              onChange={onChangeCategory}
            />
          </div>
        </div>
      )}
    </>
  )
}
