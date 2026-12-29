'use client'

import { useEffect, useMemo, useState, type RefObject } from 'react'
import {
  ArrowLeft,
  CircleAlert,
  Copy,
  FileText,
  FolderOpen,
  Tag,
} from 'lucide-react'
import {
  DOCUMENT_ORIGIN_LABELS,
  DOCUMENT_STATUS_LABELS,
  type DocumentOrigin,
  type WorkspaceDocument,
} from '../../../shared/documents'
import {
  Disclosure,
  SearchField,
  SegmentedControl,
  SelectMenu,
} from '../ui'
import { MarkdownContent } from './MarkdownContent'

type OriginFilter = 'all' | DocumentOrigin
type ViewMode = 'rendered' | 'raw'

const originOptions = [
  { value: 'all', label: '全部' },
  { value: 'reference', label: '参考资料' },
  { value: 'task', label: '任务文档' },
  { value: 'workspace', label: '工作区' },
] as const

const readModeOptions = [
  { value: 'rendered', label: '阅读' },
  { value: 'raw', label: '源码' },
] as const

function formatBytes(bytes?: number) {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function DocumentsView({
  projectKey,
  documents,
  loading,
  selectedPath,
  onSelectPath,
  canLoadFullContent,
  onLoadFullContent,
  loadingContentPath,
  resolveImageUrl,
  searchInputRef,
  onNotify,
}: {
  projectKey: string
  documents: WorkspaceDocument[]
  loading: boolean
  selectedPath: string | null
  onSelectPath: (path: string) => void
  canLoadFullContent: boolean
  onLoadFullContent: (path: string) => Promise<void>
  loadingContentPath: string | null
  resolveImageUrl: (docPath: string, href: string) => string | null
  searchInputRef: RefObject<HTMLInputElement | null>
  onNotify: (msg: string) => void
}) {
  const [search, setSearch] = useState('')
  const [origin, setOrigin] = useState<OriginFilter>('all')
  const [category, setCategory] = useState<string>('')
  const [viewMode, setViewMode] = useState<ViewMode>('rendered')
  const [mobileReading, setMobileReading] = useState(false)
  const [failedPaths, setFailedPaths] = useState<Set<string>>(() => new Set())
  const [attemptedPaths, setAttemptedPaths] = useState<Set<string>>(
    () => new Set(),
  )

  useEffect(() => {
    setFailedPaths(new Set())
    setAttemptedPaths(new Set())
  }, [projectKey])

  const categories = useMemo(() => {
    const set = new Set<string>()
    for (const doc of documents) {
      if (doc.category) set.add(doc.category)
    }
    const collator = new Intl.Collator('zh-CN')
    return [...set].sort((a, b) => collator.compare(a, b))
  }, [documents])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return documents.filter((doc) => {
      if (origin !== 'all' && doc.origin !== origin) return false
      if (category && doc.category !== category) return false
      if (!q) return true
      return [
        doc.title,
        doc.path,
        doc.category,
        doc.scope ?? '',
        doc.source ?? '',
        doc.taskTitle ?? '',
        doc.excerpt,
        doc.content ?? '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
  }, [documents, search, origin, category])

  const activeDoc = useMemo(() => {
    if (selectedPath) {
      const exact = filtered.find((d) => d.path === selectedPath)
      if (exact) return exact
      const inAll = documents.find((d) => d.path === selectedPath)
      if (inAll && !search.trim() && origin === 'all' && !category) return inAll
    }
    return filtered[0] ?? null
  }, [filtered, documents, selectedPath, search, origin, category])

  const activeDocKey = activeDoc
    ? `${activeDoc.path}:${activeDoc.mtimeMs ?? ''}`
    : ''

  useEffect(() => {
    if (
      !canLoadFullContent ||
      !activeDoc ||
      !activeDoc.exists ||
      !(activeDoc.truncated || activeDoc.content === undefined) ||
      loadingContentPath === activeDoc.path ||
      attemptedPaths.has(activeDocKey) ||
      failedPaths.has(activeDocKey)
    ) {
      return
    }
    const targetPath = activeDoc.path
    const targetKey = activeDocKey
    setAttemptedPaths((prev) => new Set(prev).add(targetKey))
    void onLoadFullContent(targetPath).catch(() => {
      setFailedPaths((prev) => new Set(prev).add(targetKey))
    })
  }, [
    canLoadFullContent,
    activeDoc,
    activeDocKey,
    loadingContentPath,
    attemptedPaths,
    failedPaths,
    onLoadFullContent,
  ])

  const isFiltered = Boolean(
    search.trim() || origin !== 'all' || category,
  )

  function handleSelect(path: string) {
    onSelectPath(path)
    setMobileReading(true)
  }

  function handleOpenRelativeDoc(path: string) {
    const found = documents.find((d) => d.path === path)
    if (!found) {
      onNotify(`未找到文档：${path}`)
      return
    }
    setSearch('')
    setOrigin('all')
    setCategory('')
    onSelectPath(found.path)
    setMobileReading(true)
  }

  async function copyPath(path: string) {
    try {
      await navigator.clipboard.writeText(path)
      onNotify('已复制文档路径')
    } catch {
      onNotify('复制失败，请手动选中路径')
    }
  }

  const hasMeta =
    activeDoc &&
    Boolean(
      activeDoc.scope ||
        activeDoc.source ||
        activeDoc.confirmation ||
        activeDoc.referenceTitle ||
        activeDoc.taskTitle,
    )

  return (
    <div className="docs-root">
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
            onChange={setSearch}
          />
          <SegmentedControl
            className="docs-origin-seg"
            ariaLabel="文档来源"
            size="sm"
            value={origin}
            options={originOptions}
            onChange={(next) => setOrigin(next as OriginFilter)}
          />
          <SelectMenu
            className="docs-cat-menu"
            size="sm"
            ariaLabel="文档分类"
            leadingIcon={<Tag size={13} />}
            value={category}
            options={[
              { value: '', label: '全部分类' },
              ...categories.map((c) => ({ value: c, label: c })),
            ]}
            onChange={setCategory}
          />
          {isFiltered && documents.length > 0 && (
            <span className="count" role="status">
              显示 {filtered.length} / {documents.length}
            </span>
          )}
        </div>
      </div>

      {loading && !documents.length ? (
        <div className="empty" role="status">
          正在读取工作区文档…
        </div>
      ) : !documents.length ? (
        <div className="empty">
          <FileText />
          <p>当前工作区暂无 Markdown 文档</p>
          <small>
            支持读取 references/、tasks/ 以及项目根目录下的 .md 文件
          </small>
        </div>
      ) : !filtered.length ? (
        <div className="empty">
          <FolderOpen />
          <p>没有匹配的 Markdown 文档</p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setSearch('')
              setOrigin('all')
              setCategory('')
            }}
          >
            重置筛选条件
          </button>
        </div>
      ) : (
        <div
          className={'docs-layout' + (mobileReading ? ' is-reading' : '')}
        >
          <div className="docs-list" role="listbox" aria-label="文档列表">
            {filtered.map((doc) => {
              const selected = activeDoc?.path === doc.path
              return (
                <button
                  key={doc.path}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={'docs-item' + (selected ? ' active' : '')}
                  onClick={() => handleSelect(doc.path)}
                >
                  <div className="docs-item-head">
                    <FileText size={14} />
                    <span className="docs-item-title">{doc.title}</span>
                  </div>
                  <div className="docs-item-path">{doc.path}</div>
                  <div className="docs-item-badges">
                    <span className={`doc-badge origin-${doc.origin}`}>
                      {DOCUMENT_ORIGIN_LABELS[doc.origin]}
                    </span>
                    {doc.status !== 'unregistered' && (
                      <span className={`doc-badge status-${doc.status}`}>
                        {DOCUMENT_STATUS_LABELS[doc.status]}
                      </span>
                    )}
                    {doc.category && (
                      <span className="doc-badge cat">{doc.category}</span>
                    )}
                    {!doc.exists && (
                      <span className="doc-badge missing">文件缺失</span>
                    )}
                  </div>
                  {doc.excerpt && (
                    <p className="docs-item-excerpt">{doc.excerpt}</p>
                  )}
                </button>
              )
            })}
          </div>

          <section className="docs-reader" aria-label="文档阅读器">
            {activeDoc ? (
              <>
                <header className="docs-reader-head">
                  <button
                    type="button"
                    className="btn sm ghost docs-back-btn"
                    onClick={() => setMobileReading(false)}
                  >
                    <ArrowLeft size={14} />
                    返回列表
                  </button>
                  <div className="docs-reader-meta">
                    <h2>{activeDoc.title}</h2>
                    <div className="docs-reader-sub">
                      <code className="docs-path-pill">{activeDoc.path}</code>
                      <button
                        type="button"
                        className="icon docs-copy-btn"
                        aria-label="复制文档路径"
                        title="复制文档路径"
                        onClick={() => void copyPath(activeDoc.path)}
                      >
                        <Copy size={13} />
                      </button>
                      <span className={`doc-badge origin-${activeDoc.origin}`}>
                        {DOCUMENT_ORIGIN_LABELS[activeDoc.origin]}
                      </span>
                      <span className={`doc-badge status-${activeDoc.status}`}>
                        {DOCUMENT_STATUS_LABELS[activeDoc.status]}
                      </span>
                      {activeDoc.category && (
                        <span className="doc-badge cat">
                          {activeDoc.category}
                        </span>
                      )}
                      {activeDoc.bytes !== undefined && (
                        <span className="docs-size">
                          {formatBytes(activeDoc.bytes)}
                        </span>
                      )}
                    </div>
                  </div>
                  <SegmentedControl
                    className="docs-mode-seg"
                    ariaLabel="文档显示模式"
                    size="sm"
                    value={viewMode}
                    options={readModeOptions}
                    onChange={(next) => setViewMode(next as ViewMode)}
                  />
                </header>

                {hasMeta && (
                  <Disclosure
                    summary="参考与来源信息"
                    className="docs-meta-disclosure"
                  >
                    <dl className="docs-meta-grid">
                      {activeDoc.referenceTitle && (
                        <>
                          <dt>所属参考</dt>
                          <dd>
                            {activeDoc.referenceId
                              ? `${activeDoc.referenceId} · `
                              : ''}
                            {activeDoc.referenceTitle}
                          </dd>
                        </>
                      )}
                      {activeDoc.taskTitle && (
                        <>
                          <dt>所属任务</dt>
                          <dd>
                            {activeDoc.taskId ? `${activeDoc.taskId} · ` : ''}
                            {activeDoc.taskTitle}
                          </dd>
                        </>
                      )}
                      {activeDoc.source && (
                        <>
                          <dt>来源</dt>
                          <dd>{activeDoc.source}</dd>
                        </>
                      )}
                      {activeDoc.scope && (
                        <>
                          <dt>适用范围</dt>
                          <dd>{activeDoc.scope}</dd>
                        </>
                      )}
                      {activeDoc.confirmation && (
                        <>
                          <dt>确认依据</dt>
                          <dd>{activeDoc.confirmation}</dd>
                        </>
                      )}
                    </dl>
                  </Disclosure>
                )}

                <div className="docs-reader-body">
                  {!activeDoc.exists ? (
                    <div className="docs-notice">
                      <CircleAlert size={16} />
                      <span>登记的文档文件已缺失，请在工作区核对路径。</span>
                    </div>
                  ) : loadingContentPath === activeDoc.path ? (
                    <div className="empty" role="status">
                      正在载入完整文档…
                    </div>
                  ) : (
                    <>
                      {activeDoc.truncated && (
                        <div className="docs-notice" style={{ marginBottom: 12 }}>
                          <CircleAlert size={16} />
                          <span>
                            {canLoadFullContent
                              ? failedPaths.has(activeDocKey)
                                ? '全文加载失败，当前仅显示前段预览。'
                                : '文档较大，当前仅显示前段预览。'
                              : '离线模式下仅显示前 512 KB 预览，请在本地编辑器查看完整内容。'}
                          </span>
                          {canLoadFullContent && (
                            <button
                              type="button"
                              className="btn sm"
                              disabled={loadingContentPath === activeDoc.path}
                              onClick={() => {
                                const targetPath = activeDoc.path
                                const targetKey = activeDocKey
                                setFailedPaths((prev) => {
                                  const next = new Set(prev)
                                  next.delete(targetKey)
                                  return next
                                })
                                void onLoadFullContent(targetPath).catch(() => {
                                  setFailedPaths((prev) =>
                                    new Set(prev).add(targetKey),
                                  )
                                })
                              }}
                            >
                              重试加载全文
                            </button>
                          )}
                        </div>
                      )}
                      {viewMode === 'raw' ? (
                        <pre className="doc-raw">{activeDoc.content ?? ''}</pre>
                      ) : (
                        <MarkdownContent
                          content={activeDoc.content ?? ''}
                          docPath={activeDoc.path}
                          resolveImageUrl={resolveImageUrl}
                          onOpenDocument={handleOpenRelativeDoc}
                        />
                      )}
                    </>
                  )}
                </div>
              </>
            ) : null}
          </section>
        </div>
      )}
    </div>
  )
}
