'use client'

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  ArrowLeft,
  BookMarked,
  CircleAlert,
  Copy,
  FileText,
  FolderCog,
  FolderOpen,
  Settings2,
  Sparkles,
  Square,
  Tag,
} from 'lucide-react'
import {
  DOCUMENT_ORIGIN_LABELS,
  DOCUMENT_ORIGINS,
  DOCUMENT_STATUS_LABELS,
  defaultCategoryForOrigin,
  isSystemDocumentCategory,
  type DocumentCategoryItem,
  type DocumentCategoryOp,
  type DocumentOrigin,
  type WorkspaceDocument,
} from '../../../shared/documents'
import {
  engines,
  localModelPattern,
  type Engine,
  type LocalEffort,
  type LocalStatus,
} from '../../../shared/agent'
import { resolveProtocolEndpoint } from '../../../shared/model-presets'
import type { ProviderState } from '../../../shared/providers'
import { readLocalCliPrefs } from '../assistant/types'
import {
  Disclosure,
  SearchField,
  SegmentedControl,
  SelectMenu,
  type ConfirmOptions,
  type SelectOptionGroup,
} from '../ui'
import { DocumentCategoryDialog } from './DocumentCategoryDialog'
import { DocumentEditor, type DocumentAiProposal } from './DocumentEditor'
import { MarkdownContent } from './MarkdownContent'

type OriginFilter = 'all' | DocumentOrigin
type ViewMode = 'rendered' | 'edit' | 'raw'

export type AiIndexTarget =
  | {
      kind: 'remote'
      id: string
      label: string
      modelId: string
      model: string
      endpoint: string
      verifiedAt: number
    }
  | {
      kind: 'local'
      id: string
      label: string
      engine: Engine
      stamp: string
      model?: string
      effort?: LocalEffort
    }

const originOptions = [
  { value: 'all', label: '全部' },
  { value: 'index', label: '参考索引' },
  { value: 'reference', label: '参考资料' },
  { value: 'task', label: '任务文档' },
  { value: 'workspace', label: '工作区' },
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
  categories: categoryItems,
  loading,
  selectedPath,
  onSelectPath,
  canLoadFullContent,
  onLoadFullContent,
  loadingContentPath,
  canEdit,
  isLiveSynced,
  providers,
  localStatus,
  onOpenAiSettings,
  onSaveDocument,
  onUpdateDocumentMeta,
  onMutateDocumentCategory,
  onUpdateReferenceIndex,
  onConfirm,
  resolveImageUrl,
  searchInputRef,
  onNotify,
}: {
  projectKey: string
  documents: WorkspaceDocument[]
  categories: DocumentCategoryItem[]
  loading: boolean
  selectedPath: string | null
  onSelectPath: (path: string) => void
  canLoadFullContent: boolean
  onLoadFullContent: (path: string) => Promise<void>
  loadingContentPath: string | null
  canEdit: boolean
  isLiveSynced: boolean
  providers: ProviderState | null
  localStatus: LocalStatus | undefined
  onOpenAiSettings: () => void
  onSaveDocument: (
    path: string,
    content: string,
    expectedMtimeMs?: number,
  ) => Promise<{ ok: true } | { ok: false; conflict?: boolean; message: string }>
  onUpdateDocumentMeta: (
    path: string,
    patch: { origin?: DocumentOrigin; category?: string },
  ) => Promise<boolean>
  onMutateDocumentCategory: (op: DocumentCategoryOp) => Promise<boolean>
  onUpdateReferenceIndex: (
    path: string,
    target: AiIndexTarget,
    signal: AbortSignal,
  ) => Promise<DocumentAiProposal>
  onConfirm: (options: ConfirmOptions) => Promise<boolean>
  resolveImageUrl: (docPath: string, href: string) => string | null
  searchInputRef: RefObject<HTMLInputElement | null>
  onNotify: (msg: string) => void
}) {
  const [search, setSearch] = useState('')
  const [origin, setOrigin] = useState<OriginFilter>('all')
  const [category, setCategory] = useState<string>('')
  const [viewMode, setViewMode] = useState<ViewMode>('rendered')
  const [mobileReading, setMobileReading] = useState(false)
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false)
  const [failedPaths, setFailedPaths] = useState<Set<string>>(() => new Set())
  const [attemptedPaths, setAttemptedPaths] = useState<Set<string>>(
    () => new Set(),
  )
  const [draftContent, setDraftContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [metaSaving, setMetaSaving] = useState(false)
  const [saveConflict, setSaveConflict] = useState('')
  const [aiTargetId, setAiTargetId] = useState('')
  const [aiUpdating, setAiUpdating] = useState(false)
  const [aiProposal, setAiProposal] = useState<DocumentAiProposal | null>(null)
  const aiAbortRef = useRef<AbortController | null>(null)
  const activeDocPathRef = useRef<string | null>(null)
  const syncedDocPathRef = useRef<string | null>(null)
  const dirtyRef = useRef(false)

  useEffect(() => {
    setFailedPaths(new Set())
    setAttemptedPaths(new Set())
    setSaveConflict('')
    setAiProposal(null)
    aiAbortRef.current?.abort()
    aiAbortRef.current = null
    setAiUpdating(false)
  }, [projectKey])

  useEffect(() => {
    return () => {
      aiAbortRef.current?.abort()
    }
  }, [])

  // Keep category filter valid when categories are renamed/deleted.
  useEffect(() => {
    if (category && !categoryItems.some((c) => c.name === category)) {
      setCategory('')
    }
  }, [category, categoryItems])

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
  const originalContent = activeDoc?.content ?? ''
  const isDirty = viewMode === 'edit' && draftContent !== originalContent
  activeDocPathRef.current = activeDoc?.path ?? null
  dirtyRef.current = isDirty

  useEffect(() => {
    if (!activeDoc) {
      syncedDocPathRef.current = null
      setDraftContent('')
      setSaveConflict('')
      return
    }
    const pathChanged = syncedDocPathRef.current !== activeDoc.path
    if (pathChanged) {
      syncedDocPathRef.current = activeDoc.path
      setDraftContent(activeDoc.content ?? '')
      setSaveConflict('')
      setAiProposal((prev) =>
        prev && prev.path === activeDoc.path ? prev : null,
      )
      aiAbortRef.current?.abort()
      aiAbortRef.current = null
      setAiUpdating(false)
    } else if (!dirtyRef.current) {
      setDraftContent(activeDoc.content ?? '')
    }
    if (
      viewMode === 'edit' &&
      (!canEdit ||
        !activeDoc.exists ||
        Boolean(activeDoc.truncated) ||
        activeDoc.content === undefined)
    ) {
      setViewMode('rendered')
    }
  }, [
    activeDoc?.path,
    activeDoc?.content,
    activeDoc?.exists,
    activeDoc?.truncated,
    canEdit,
    viewMode,
  ])

  useEffect(() => {
    if (!isDirty) return
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [isDirty])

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

  const aiTargets = useMemo<AiIndexTarget[]>(() => {
    const targets: AiIndexTarget[] = []
    if (providers) {
      const providerMap = new Map(providers.providers.map((p) => [p.id, p]))
      for (const m of providers.models) {
        if (!m.verifiedAt) continue
        const p = providerMap.get(m.providerId)
        if (!p) continue
        const endpoint = resolveProtocolEndpoint(p, m.protocol, m.model)
        targets.push({
          kind: 'remote',
          id: m.id,
          label: `${p.name} · ${m.name}`,
          modelId: m.id,
          model: m.model,
          endpoint,
          verifiedAt: m.verifiedAt,
        })
      }
    }
    if (localStatus?.agy) {
      targets.push({
        kind: 'local',
        id: 'local:agy',
        label: `${engines.agy} · 本机 CLI`,
        engine: 'agy',
        stamp: localStatus.agy,
      })
    }
    if (localStatus?.codex) {
      targets.push({
        kind: 'local',
        id: 'local:codex',
        label: `${engines.codex} · 本机 CLI`,
        engine: 'codex',
        stamp: localStatus.codex,
      })
    }
    return targets
  }, [providers, localStatus])

  const selectedAiTarget = useMemo(() => {
    if (!aiTargets.length) return null
    if (aiTargetId) {
      const exact = aiTargets.find((t) => t.id === aiTargetId)
      if (exact) return exact
    }
    if (providers?.defaultModelId) {
      const def = aiTargets.find((t) => t.id === providers.defaultModelId)
      if (def) return def
    }
    return aiTargets[0]
  }, [aiTargets, aiTargetId, providers?.defaultModelId])

  const aiReady = isLiveSynced && Boolean(selectedAiTarget)

  const customCats = categoryItems.filter((c) => !c.system)
  const systemCats = categoryItems.filter((c) => c.system)

  const filterCategoryEntries = useMemo(() => {
    const entries: Array<
      { value: string; label: string } | SelectOptionGroup
    > = [{ value: '', label: '全部分类' }]
    if (customCats.length) {
      entries.push({
        group: '自定义分类',
        items: customCats.map((c) => ({
          value: c.name,
          label: `${c.name} (${c.count})`,
        })),
      })
    }
    entries.push({
      group: '系统兜底分类',
      items: systemCats.map((c) => ({
        value: c.name,
        label: `${c.name} (${c.count})`,
      })),
    })
    return entries
  }, [customCats, systemCats])

  const docCategoryEntries = useMemo(() => {
    const entries: SelectOptionGroup[] = []
    if (customCats.length) {
      entries.push({
        group: '自定义分类',
        items: customCats.map((c) => ({ value: c.name, label: c.name })),
      })
    }
    entries.push({
      group: '系统兜底分类',
      items: systemCats.map((c) => ({ value: c.name, label: c.name })),
    })
    return entries
  }, [customCats, systemCats])

  const readModeOptions = useMemo(
    () => [
      { value: 'rendered', label: '阅读' },
      {
        value: 'edit',
        label: '编辑',
        disabled:
          !canEdit ||
          !activeDoc?.exists ||
          Boolean(activeDoc?.truncated) ||
          activeDoc?.content === undefined ||
          loadingContentPath === activeDoc?.path,
      },
      { value: 'raw', label: '源码' },
    ],
    [canEdit, activeDoc?.exists, activeDoc?.truncated],
  )

  const isFiltered = Boolean(search.trim() || origin !== 'all' || category)

  async function confirmDiscardIfDirty(): Promise<boolean> {
    if (!isDirty) return true
    return onConfirm({
      title: '放弃未保存的修改？',
      message: '当前文档有未保存的编辑内容，离开后会丢失这些修改。',
      confirmLabel: '放弃修改',
      danger: true,
    })
  }

  async function handleSelect(path: string) {
    if (activeDoc?.path === path) {
      setMobileReading(true)
      return
    }
    if (!(await confirmDiscardIfDirty())) return
    aiAbortRef.current?.abort()
    aiAbortRef.current = null
    setAiUpdating(false)
    setAiProposal(null)
    setSaveConflict('')
    onSelectPath(path)
    setMobileReading(true)
  }

  async function handleOpenRelativeDoc(path: string) {
    const found = documents.find((d) => d.path === path)
    if (!found) {
      onNotify(`未找到文档：${path}`)
      return
    }
    if (!(await confirmDiscardIfDirty())) return
    aiAbortRef.current?.abort()
    aiAbortRef.current = null
    setAiUpdating(false)
    setSearch('')
    setOrigin('all')
    setCategory('')
    setAiProposal(null)
    setSaveConflict('')
    onSelectPath(found.path)
    setMobileReading(true)
  }

  async function handleChangeViewMode(next: ViewMode) {
    if (next === viewMode) return
    if (viewMode === 'edit' && next !== 'edit' && !(await confirmDiscardIfDirty()))
      return
    setViewMode(next)
  }

  async function handleSave(contentToSave = draftContent, baseMtimeMs?: number) {
    if (!activeDoc || !canEdit || saving) return
    setSaving(true)
    setSaveConflict('')
    try {
      const result = await onSaveDocument(
        activeDoc.path,
        contentToSave,
        baseMtimeMs ?? activeDoc.mtimeMs,
      )
      if (!result.ok) {
        if (result.conflict) setSaveConflict(result.message)
        onNotify(result.message)
        return
      }
      setAiProposal((prev) =>
        prev && prev.path === activeDoc.path ? null : prev,
      )
    } finally {
      setSaving(false)
    }
  }

  async function handleReloadDoc() {
    if (!activeDoc || !canLoadFullContent) return
    try {
      await onLoadFullContent(activeDoc.path)
      setSaveConflict('')
      onNotify('已重新载入最新文档内容')
    } catch {
      onNotify('重新载入失败')
    }
  }

  async function handleChangeOrigin(nextOrigin: DocumentOrigin) {
    if (!activeDoc || !canEdit || metaSaving || nextOrigin === activeDoc.origin)
      return
    if (origin !== 'all' && nextOrigin !== origin && !(await confirmDiscardIfDirty()))
      return
    setMetaSaving(true)
    try {
      let nextCategory: string | undefined
      if (
        nextOrigin === 'index' &&
        isSystemDocumentCategory(activeDoc.category)
      ) {
        nextCategory = '参考索引'
      } else if (
        activeDoc.origin === 'index' &&
        activeDoc.category === '参考索引'
      ) {
        nextCategory = defaultCategoryForOrigin(nextOrigin)
      }
      await onUpdateDocumentMeta(activeDoc.path, {
        origin: nextOrigin,
        ...(nextCategory !== undefined && { category: nextCategory }),
      })
    } finally {
      setMetaSaving(false)
    }
  }

  async function handleChangeCategory(nextCategory: string) {
    if (
      !activeDoc ||
      !canEdit ||
      metaSaving ||
      nextCategory === activeDoc.category
    )
      return
    if (category && nextCategory !== category && !(await confirmDiscardIfDirty()))
      return
    setMetaSaving(true)
    try {
      await onUpdateDocumentMeta(activeDoc.path, { category: nextCategory })
    } finally {
      setMetaSaving(false)
    }
  }

  async function handleRunAiIndexUpdate() {
    if (!activeDoc || activeDoc.origin !== 'index' || !activeDoc.exists) return
    if (aiUpdating) {
      aiAbortRef.current?.abort()
      return
    }
    if (!isLiveSynced) {
      onNotify('请先连接并启用本机项目同步')
      return
    }
    if (!selectedAiTarget) {
      onNotify('请先接入并验证 AI 模型，或安装本机 CLI')
      return
    }
    if (!(await confirmDiscardIfDirty())) return
    const targetPath = activeDoc.path
    const controller = new AbortController()
    aiAbortRef.current = controller
    setAiUpdating(true)
    setSaveConflict('')
    try {
      const target: AiIndexTarget =
        selectedAiTarget.kind === 'local'
          ? {
              ...selectedAiTarget,
              ...(() => {
                const prefs = readLocalCliPrefs()
                const model = prefs.models[selectedAiTarget.engine]?.trim()
                const effort = prefs.efforts[selectedAiTarget.engine]
                return {
                  ...(model && localModelPattern.test(model) ? { model } : {}),
                  ...(effort ? { effort } : {}),
                }
              })(),
            }
          : selectedAiTarget
      const proposal = await onUpdateReferenceIndex(
        targetPath,
        target,
        controller.signal,
      )
      if (
        controller.signal.aborted ||
        activeDocPathRef.current !== targetPath ||
        proposal.path !== targetPath
      )
        return
      setAiProposal(proposal)
      setDraftContent(proposal.content)
      setViewMode('edit')
      onNotify('AI 已生成参考索引草案，请审阅后保存')
    } catch (e) {
      if (controller.signal.aborted) {
        onNotify('已取消 AI 更新')
        return
      }
      onNotify(e instanceof Error ? e.message : 'AI 更新参考索引失败')
    } finally {
      if (aiAbortRef.current === controller) aiAbortRef.current = null
      setAiUpdating(false)
    }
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

  const aiButtonTooltip = !isLiveSynced
    ? '连接并启用本机项目同步后可使用 AI 更新参考索引'
    : !selectedAiTarget
      ? '需先在设置中接入已验证的 AI 模型或安装本机 CLI'
      : `使用 ${selectedAiTarget.label} 根据最新项目分类结构更新此索引`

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
            onChange={(next) => {
              if (next === search) return
              void (async () => {
                if (isDirty && !(await confirmDiscardIfDirty())) return
                setSearch(next)
              })()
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
              void (async () => {
                if (isDirty && !(await confirmDiscardIfDirty())) return
                setOrigin(next as OriginFilter)
              })()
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
              void (async () => {
                if (isDirty && !(await confirmDiscardIfDirty())) return
                setCategory(next)
              })()
            }}
          />
          {canEdit && (
            <button
              type="button"
              className="btn sm ghost docs-manage-cats-btn"
              onClick={() => setCategoryDialogOpen(true)}
            >
              <FolderCog size={14} />
              管理分类
            </button>
          )}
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
                  onClick={() => void handleSelect(doc.path)}
                >
                  <div className="docs-item-head">
                    {doc.origin === 'index' ? (
                      <BookMarked size={14} />
                    ) : (
                      <FileText size={14} />
                    )}
                    <span className="docs-item-title">{doc.title}</span>
                  </div>
                  <div className="docs-item-path">{doc.path}</div>
                  <div className="docs-item-badges">
                    <span className={`doc-badge origin-${doc.origin}`}>
                      {DOCUMENT_ORIGIN_LABELS[doc.origin]}
                    </span>
                    {doc.indexStale && (
                      <span className="doc-badge stale">待同步</span>
                    )}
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
                    onChange={(next) => void handleChangeViewMode(next as ViewMode)}
                  />
                </header>

                {canEdit && (
                  <div className="docs-meta-controls">
                    <div className="docs-meta-field">
                      <span className="docs-meta-label">类型</span>
                      <SelectMenu
                        size="sm"
                        ariaLabel="修改文档类型"
                        disabled={metaSaving}
                        value={activeDoc.origin}
                        options={DOCUMENT_ORIGINS.map((value) => ({
                          value,
                          label: DOCUMENT_ORIGIN_LABELS[value],
                        }))}
                        onChange={(next) =>
                          void handleChangeOrigin(next as DocumentOrigin)
                        }
                      />
                    </div>
                    <div className="docs-meta-field">
                      <span className="docs-meta-label">分类</span>
                      <SelectMenu
                        size="sm"
                        ariaLabel="修改文档分类"
                        disabled={metaSaving}
                        value={activeDoc.category}
                        options={docCategoryEntries}
                        onChange={(next) => void handleChangeCategory(next)}
                      />
                    </div>
                  </div>
                )}

                {activeDoc.origin === 'index' && activeDoc.exists && (
                  <div
                    className={
                      'docs-index-bar' +
                      (activeDoc.indexStale ? ' is-stale' : '')
                    }
                  >
                    <div className="docs-index-info">
                      <BookMarked size={14} />
                      <span>
                        {activeDoc.indexStale
                          ? '项目分类结构已变更，建议调用 AI 自动更新参考索引'
                          : '参考索引 · 可根据最新项目分类与样本结构自动更新'}
                      </span>
                    </div>
                    <div className="docs-index-actions">
                      {aiTargets.length > 1 && isLiveSynced && (
                        <SelectMenu
                          size="sm"
                          ariaLabel="选择更新索引的 AI 引擎"
                          disabled={aiUpdating}
                          value={selectedAiTarget?.id ?? ''}
                          options={aiTargets.map((t) => ({
                            value: t.id,
                            label: t.label,
                          }))}
                          onChange={setAiTargetId}
                        />
                      )}
                      {isLiveSynced && !selectedAiTarget && (
                        <button
                          type="button"
                          className="btn sm ghost"
                          onClick={onOpenAiSettings}
                        >
                          <Settings2 size={13} />
                          配置 AI
                        </button>
                      )}
                      <button
                        type="button"
                        className={
                          'btn sm ' + (aiUpdating ? 'ghost' : 'primary')
                        }
                        title={aiButtonTooltip}
                        disabled={(!aiReady && !aiUpdating) || saving}
                        onClick={() => void handleRunAiIndexUpdate()}
                      >
                        {aiUpdating ? (
                          <>
                            <Square size={12} fill="currentColor" />
                            停止更新
                          </>
                        ) : (
                          <>
                            <Sparkles size={13} />
                            AI 更新参考索引
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {hasMeta && viewMode !== 'edit' && (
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

                {viewMode === 'edit' && activeDoc.exists && canEdit ? (
                  <DocumentEditor
                    docPath={activeDoc.path}
                    value={draftContent}
                    originalValue={originalContent}
                    saving={saving}
                    conflictMessage={saveConflict}
                    aiProposal={
                      aiProposal && aiProposal.path === activeDoc.path
                        ? aiProposal
                        : null
                    }
                    resolveImageUrl={resolveImageUrl}
                    onOpenDocument={(path) => void handleOpenRelativeDoc(path)}
                    onChange={setDraftContent}
                    onSave={() => void handleSave()}
                    onRevert={() => {
                      setDraftContent(originalContent)
                      setSaveConflict('')
                    }}
                    onReload={() => void handleReloadDoc()}
                    onAcceptAiProposal={() => {
                      if (!aiProposal) return
                      void handleSave(draftContent, aiProposal.baseMtimeMs)
                    }}
                    onDiscardAiProposal={() => {
                      setAiProposal(null)
                      setDraftContent(originalContent)
                      setViewMode('rendered')
                    }}
                  />
                ) : (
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
                          <div
                            className="docs-notice"
                            style={{ marginBottom: 12 }}
                          >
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
                                  void onLoadFullContent(targetPath).catch(
                                    () => {
                                      setFailedPaths((prev) =>
                                        new Set(prev).add(targetKey),
                                      )
                                    },
                                  )
                                }}
                              >
                                重试加载全文
                              </button>
                            )}
                          </div>
                        )}
                        {viewMode === 'raw' ? (
                          <pre className="doc-raw">
                            {activeDoc.content ?? ''}
                          </pre>
                        ) : (
                          <MarkdownContent
                            content={activeDoc.content ?? ''}
                            docPath={activeDoc.path}
                            resolveImageUrl={resolveImageUrl}
                            onOpenDocument={(path) =>
                              void handleOpenRelativeDoc(path)
                            }
                          />
                        )}
                      </>
                    )}
                  </div>
                )}
              </>
            ) : null}
          </section>
        </div>
      )}

      <DocumentCategoryDialog
        open={categoryDialogOpen}
        categories={categoryItems}
        busy={metaSaving || saving}
        onClose={() => setCategoryDialogOpen(false)}
        onMutate={onMutateDocumentCategory}
        onConfirm={onConfirm}
        onNotify={onNotify}
      />
    </div>
  )
}
