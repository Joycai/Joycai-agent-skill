'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { CircleAlert, FileText, FolderOpen } from 'lucide-react'
import {
  defaultCategoryForOrigin,
  isSystemDocumentCategory,
  type DocumentCategoryItem,
  type DocumentCategoryOp,
  type DocumentOrigin,
  type WorkspaceDocument,
} from '../../../shared/documents'
import type { LocalStatus } from '../../../shared/agent'
import type { ProviderState } from '../../../shared/providers'
import type { AiTaskRecord, IndexUpdateTaskResult } from '../../../shared/tasks'
import { Disclosure, type ConfirmOptions } from '../ui'
import { DocumentCategoryDialog } from './DocumentCategoryDialog'
import { DocumentEditor, type DocumentAiProposal } from './DocumentEditor'
import { DocumentHeaderBar, type DocumentViewMode } from './DocumentHeaderBar'
import { DocumentFilterBar, DocumentListPane, filterDocuments, type OriginFilter } from './DocumentListPane'
import { MarkdownContent } from './MarkdownContent'
import {
  ReferenceIndexBar,
  buildAiIndexTargets,
  resolveSelectedAiTarget,
  withLocalCliPrefs,
  type AiIndexTarget,
} from './ReferenceIndexBar'

export type { AiIndexTarget }

export function DocumentsView({
  projectKey,
  documents,
  documentsError,
  onRetryDocuments,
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
  indexTasks,
  onStartReferenceIndexUpdate,
  onCancelTask,
  onDismissTask,
  onFetchTask,
  openDraftRequest,
  onConsumeDraftRequest,
  confirmLeaveRef,
  onConfirm,
  resolveImageUrl,
  searchInputRef,
  onNotify,
}: {
  projectKey: string
  documents: WorkspaceDocument[]
  documentsError?: string
  onRetryDocuments?: () => void
  categories: DocumentCategoryItem[]
  loading: boolean
  selectedPath: string | null
  onSelectPath: (path: string) => void
  canLoadFullContent: boolean
  onLoadFullContent: (path: string) => Promise<{ content: string; mtimeMs: number } | null>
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
  ) => Promise<{ ok: true; mtimeMs?: number } | { ok: false; conflict?: boolean; message: string }>
  onUpdateDocumentMeta: (path: string, patch: { origin?: DocumentOrigin; category?: string }) => Promise<boolean>
  onMutateDocumentCategory: (op: DocumentCategoryOp) => Promise<boolean>
  indexTasks: AiTaskRecord[]
  onStartReferenceIndexUpdate: (path: string, target: AiIndexTarget) => Promise<AiTaskRecord>
  onCancelTask: (taskId: string) => Promise<void>
  onDismissTask: (taskId: string, resolution?: 'applied' | 'dismissed') => Promise<void>
  onFetchTask: (taskId: string) => Promise<AiTaskRecord | null>
  openDraftRequest?: { seq: number; projectId?: string; docPath: string; taskId: string } | null
  onConsumeDraftRequest?: (seq: number) => void
  confirmLeaveRef?: { current: (() => Promise<boolean>) | null }
  onConfirm: (options: ConfirmOptions) => Promise<boolean>
  resolveImageUrl: (docPath: string, href: string) => string | null
  searchInputRef: RefObject<HTMLInputElement | null>
  onNotify: (msg: string) => void
}) {
  const [search, setSearch] = useState('')
  const [origin, setOrigin] = useState<OriginFilter>('all')
  const [category, setCategory] = useState<string>('')
  const [viewMode, setViewMode] = useState<DocumentViewMode>('rendered')
  const [mobileReading, setMobileReading] = useState(false)
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false)
  const [failedPaths, setFailedPaths] = useState<Set<string>>(() => new Set())
  const [attemptedPaths, setAttemptedPaths] = useState<Set<string>>(() => new Set())
  const [editSession, setEditSession] = useState<{
    path: string
    baseContent: string
    baseMtimeMs?: number
  } | null>(null)
  const [draftContent, setDraftContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [metaSaving, setMetaSaving] = useState(false)
  const [saveConflict, setSaveConflict] = useState('')
  const [aiTargetId, setAiTargetId] = useState('')
  const [aiStarting, setAiStarting] = useState(false)
  const [aiProposal, setAiProposal] = useState<DocumentAiProposal | null>(null)
  const runningTaskIdsRef = useRef<Set<string>>(new Set())
  const lastDraftReqSeqRef = useRef(0)
  const activeDocPathRef = useRef<string | null>(null)
  const syncedDocPathRef = useRef<string | null>(null)
  const dirtyRef = useRef(false)
  const draftRevisionRef = useRef(0)
  const reloadSeqRef = useRef(0)
  const readerBodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setFailedPaths(new Set())
    setAttemptedPaths(new Set())
    setSaveConflict('')
    setAiProposal(null)
    setEditSession(null)
    runningTaskIdsRef.current.clear()
    setAiStarting(false)
    reloadSeqRef.current++
  }, [projectKey])

  // Keep category filter valid when categories are renamed/deleted.
  useEffect(() => {
    if (category && !categoryItems.some((c) => c.name === category)) setCategory('')
  }, [category, categoryItems])

  const filtered = useMemo(
    () => filterDocuments(documents, search, origin, category),
    [documents, search, origin, category],
  )

  const isSessionDirty = Boolean(
    editSession && draftContent !== editSession.baseContent,
  )

  const activeDoc = useMemo(() => {
    if (isSessionDirty && editSession) {
      const pinned = documents.find((d) => d.path === editSession.path)
      if (pinned) return pinned
    }
    if (selectedPath) {
      const exact = filtered.find((d) => d.path === selectedPath)
      if (exact) return exact
      const inAll = documents.find((d) => d.path === selectedPath)
      if (inAll && !search.trim() && origin === 'all' && !category) return inAll
    }
    return filtered[0] ?? null
  }, [filtered, documents, selectedPath, search, origin, category, isSessionDirty, editSession])

  const activeDocKey = activeDoc ? `${activeDoc.path}:${activeDoc.mtimeMs ?? ''}` : ''
  const originalContent = activeDoc?.content ?? ''
  const sessionMatchesDoc = Boolean(
    editSession && activeDoc && editSession.path === activeDoc.path,
  )
  const isDirty = Boolean(
    sessionMatchesDoc && draftContent !== editSession!.baseContent,
  )
  const externalChanged = Boolean(
    isDirty &&
      activeDoc &&
      editSession &&
      editSession.baseMtimeMs !== undefined &&
      activeDoc.mtimeMs !== undefined &&
      activeDoc.mtimeMs !== editSession.baseMtimeMs,
  )
  useLayoutEffect(() => {
    activeDocPathRef.current = activeDoc?.path ?? null
    dirtyRef.current = isDirty
  })

  useEffect(() => {
    if (readerBodyRef.current) readerBodyRef.current.scrollTop = 0
  }, [activeDoc?.path])

  useEffect(() => {
    if (!activeDoc) {
      syncedDocPathRef.current = null
      setEditSession(null)
      setDraftContent('')
      setSaveConflict('')
      return
    }
    const pathChanged = syncedDocPathRef.current !== activeDoc.path
    if (pathChanged) {
      syncedDocPathRef.current = activeDoc.path
      setEditSession({
        path: activeDoc.path,
        baseContent: activeDoc.content ?? '',
        baseMtimeMs: activeDoc.mtimeMs,
      })
      setDraftContent(activeDoc.content ?? '')
      setSaveConflict('')
      setAiProposal((prev) => (prev && prev.path === activeDoc.path ? prev : null))
    } else if (!dirtyRef.current) {
      setEditSession({
        path: activeDoc.path,
        baseContent: activeDoc.content ?? '',
        baseMtimeMs: activeDoc.mtimeMs,
      })
      setDraftContent(activeDoc.content ?? '')
    }
    // Only auto-exit edit mode when clean; preserve dirty drafts across
    // transient read-only/truncated states so user work is never lost.
    if (
      viewMode === 'edit' &&
      !dirtyRef.current &&
      (!canEdit ||
        !activeDoc.exists ||
        (Boolean(activeDoc.truncated) &&
          !(aiProposal && aiProposal.path === activeDoc.path)) ||
        activeDoc.content === undefined)
    ) {
      setViewMode('rendered')
    }
  }, [activeDoc?.path, activeDoc?.content, activeDoc?.mtimeMs, activeDoc?.exists, activeDoc?.truncated, canEdit, viewMode, aiProposal])

  useEffect(() => {
    if (!isDirty) return
    const handleBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault()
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
    void onLoadFullContent(targetPath)
      .then((res) => {
        if (res === null) {
          setAttemptedPaths((prev) => {
            if (!prev.has(targetKey)) return prev
            const next = new Set(prev)
            next.delete(targetKey)
            return next
          })
        }
      })
      .catch(() => {
        setFailedPaths((prev) => new Set(prev).add(targetKey))
      })
  }, [canLoadFullContent, activeDoc, activeDocKey, loadingContentPath, attemptedPaths, failedPaths, onLoadFullContent])

  const aiTargets = useMemo(() => buildAiIndexTargets(providers, localStatus), [providers, localStatus])
  const selectedAiTarget = useMemo(
    () => resolveSelectedAiTarget(aiTargets, aiTargetId, providers?.defaultModelId),
    [aiTargets, aiTargetId, providers?.defaultModelId],
  )
  const isFiltered = Boolean(search.trim() || origin !== 'all' || category)

  async function confirmDiscardIfDirty(): Promise<boolean> {
    if (!dirtyRef.current) return true
    return onConfirm({
      title: '放弃未保存的修改？',
      message: '当前文档有未保存的编辑内容，离开后会丢失这些修改。',
      confirmLabel: '放弃修改',
      danger: true,
    })
  }

  const confirmDiscardRef = useRef(confirmDiscardIfDirty)
  useLayoutEffect(() => {
    confirmDiscardRef.current = confirmDiscardIfDirty
  })
  useEffect(() => {
    if (!confirmLeaveRef) return
    confirmLeaveRef.current = () => confirmDiscardRef.current()
    return () => {
      confirmLeaveRef.current = null
    }
  }, [confirmLeaveRef])

  async function runIfClean(fn: () => void) {
    if (isDirty && !(await confirmDiscardIfDirty())) return
    fn()
  }

  const activeIndexTask = useMemo(() => {
    if (!activeDoc) return null
    const matching = indexTasks.filter(
      (t) => t.kind === 'index_update' && t.docPath === activeDoc.path,
    )
    return (
      matching.find((t) => t.status === 'running') ??
      matching.find((t) => t.status === 'needs_review') ??
      matching.find((t) => t.status === 'failed') ??
      null
    )
  }, [activeDoc, indexTasks])

  async function openDraftFromTask(taskId: string, docPath: string) {
    if (dirtyRef.current && !(await confirmDiscardIfDirty())) return
    const startRev = draftRevisionRef.current
    const task = await onFetchTask(taskId)
    if (!task || task.status !== 'needs_review' || !task.result) {
      onNotify('该草案已失效或已处理')
      return
    }
    if (task.projectId !== projectKey) return
    const res = task.result as IndexUpdateTaskResult
    if (res.path !== docPath || activeDocPathRef.current !== docPath) return
    if (draftRevisionRef.current !== startRev) {
      onNotify('AI 草案已就绪，但你在等待期间编辑了文档，未覆盖当前内容。')
      return
    }
    setAiProposal({
      taskId: task.taskId,
      path: res.path,
      content: res.content,
      summary: res.summary,
      engineLabel: res.engineLabel,
      baseMtimeMs: res.baseMtimeMs,
    })
    setDraftContent(res.content)
    setSaveConflict('')
    setViewMode('edit')
    setMobileReading(true)
  }

  useEffect(() => {
    if (!activeIndexTask) return
    if (activeIndexTask.status === 'running') {
      runningTaskIdsRef.current.add(activeIndexTask.taskId)
      return
    }
    if (
      activeIndexTask.status === 'needs_review' &&
      runningTaskIdsRef.current.has(activeIndexTask.taskId)
    ) {
      runningTaskIdsRef.current.delete(activeIndexTask.taskId)
      if (!dirtyRef.current && activeDocPathRef.current === activeIndexTask.docPath) {
        void openDraftFromTask(activeIndexTask.taskId, activeIndexTask.docPath!)
      }
    }
  }, [activeIndexTask?.taskId, activeIndexTask?.status, activeIndexTask?.docPath])

  useEffect(() => {
    if (!openDraftRequest || openDraftRequest.seq === lastDraftReqSeqRef.current) return
    if (openDraftRequest.projectId && openDraftRequest.projectId !== projectKey) return
    if (!documents.some((d) => d.path === openDraftRequest.docPath)) return
    if (!activeDoc || activeDoc.path !== openDraftRequest.docPath) {
      setSearch('')
      setOrigin('all')
      setCategory('')
      onSelectPath(openDraftRequest.docPath)
      return
    }
    lastDraftReqSeqRef.current = openDraftRequest.seq
    onConsumeDraftRequest?.(openDraftRequest.seq)
    void openDraftFromTask(openDraftRequest.taskId, openDraftRequest.docPath)
  }, [openDraftRequest, projectKey, activeDoc?.path, documents, onSelectPath, onConsumeDraftRequest])

  async function handleSelect(path: string) {
    if (activeDoc?.path === path) {
      setMobileReading(true)
      return
    }
    if (!(await confirmDiscardIfDirty())) return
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
    setSearch('')
    setOrigin('all')
    setCategory('')
    setAiProposal(null)
    setSaveConflict('')
    onSelectPath(found.path)
    setMobileReading(true)
  }

  async function handleChangeViewMode(next: DocumentViewMode) {
    if (next === viewMode) return
    if (viewMode === 'edit' && next !== 'edit') {
      if (!(await confirmDiscardIfDirty())) return
      if (activeDoc) {
        setEditSession({
          path: activeDoc.path,
          baseContent: activeDoc.content ?? '',
          baseMtimeMs: activeDoc.mtimeMs,
        })
        setDraftContent(activeDoc.content ?? '')
      }
      setAiProposal(null)
      setSaveConflict('')
    }
    if (next === 'edit' && activeDoc) {
      setEditSession({
        path: activeDoc.path,
        baseContent: activeDoc.content ?? '',
        baseMtimeMs: activeDoc.mtimeMs,
      })
      setDraftContent(activeDoc.content ?? '')
    }
    setViewMode(next)
  }

  async function handleSave(contentToSave = draftContent, baseMtimeMs?: number) {
    if (!activeDoc || !canEdit || saving) return
    setSaving(true)
    setSaveConflict('')
    try {
      const expectedMtime =
        baseMtimeMs ??
        (editSession?.path === activeDoc.path
          ? editSession.baseMtimeMs
          : activeDoc.mtimeMs)
      const result = await onSaveDocument(activeDoc.path, contentToSave, expectedMtime)
      if (!result.ok) {
        if (result.conflict) setSaveConflict(result.message)
        onNotify(result.message)
        return
      }
      setEditSession((prev) =>
        prev && prev.path === activeDoc.path
          ? {
              ...prev,
              baseContent: contentToSave,
              ...(result.mtimeMs !== undefined
                ? { baseMtimeMs: result.mtimeMs }
                : {}),
            }
          : prev,
      )
      const savedTaskId = aiProposal && aiProposal.path === activeDoc.path ? aiProposal.taskId : undefined
      setAiProposal((prev) => (prev && prev.path === activeDoc.path ? null : prev))
      if (savedTaskId) {
        void onDismissTask(savedTaskId, 'applied').catch(() => {})
      }
    } finally {
      setSaving(false)
    }
  }

  async function handleReloadDoc() {
    if (!activeDoc || !canLoadFullContent) return
    const targetPath = activeDoc.path
    const reqSeq = ++reloadSeqRef.current
    const startRev = draftRevisionRef.current
    try {
      const fresh = await onLoadFullContent(targetPath)
      if (
        !fresh ||
        reqSeq !== reloadSeqRef.current ||
        activeDocPathRef.current !== targetPath
      ) {
        return
      }
      if (
        draftRevisionRef.current !== startRev &&
        !(await confirmDiscardIfDirty())
      ) {
        return
      }
      setEditSession({
        path: targetPath,
        baseContent: fresh.content,
        baseMtimeMs: fresh.mtimeMs,
      })
      setDraftContent(fresh.content)
      setAiProposal((prev) => (prev && prev.path === targetPath ? null : prev))
      setSaveConflict('')
      onNotify('已重新载入最新文档内容')
    } catch {
      if (reqSeq === reloadSeqRef.current && activeDocPathRef.current === targetPath) {
        onNotify('重新载入失败')
      }
    }
  }

  async function handleChangeOrigin(nextOrigin: DocumentOrigin) {
    if (!activeDoc || !canEdit || metaSaving || nextOrigin === activeDoc.origin) return
    if (origin !== 'all' && nextOrigin !== origin && !(await confirmDiscardIfDirty())) return
    setMetaSaving(true)
    try {
      let nextCategory: string | undefined
      if (nextOrigin === 'index' && isSystemDocumentCategory(activeDoc.category)) {
        nextCategory = '参考索引'
      } else if (activeDoc.origin === 'index' && activeDoc.category === '参考索引') {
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
    if (!activeDoc || !canEdit || metaSaving || nextCategory === activeDoc.category) return
    if (category && nextCategory !== category && !(await confirmDiscardIfDirty())) return
    setMetaSaving(true)
    try {
      await onUpdateDocumentMeta(activeDoc.path, { category: nextCategory })
    } finally {
      setMetaSaving(false)
    }
  }

  async function handleRunAiIndexUpdate() {
    if (!activeDoc || activeDoc.origin !== 'index' || !activeDoc.exists) return
    if (activeIndexTask?.status === 'running') {
      try {
        await onCancelTask(activeIndexTask.taskId)
        onNotify('已停止后台更新参考索引')
      } catch (e) {
        onNotify(e instanceof Error ? e.message : '停止任务失败')
      }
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
    setAiStarting(true)
    setSaveConflict('')
    try {
      const target = withLocalCliPrefs(selectedAiTarget)
      const task = await onStartReferenceIndexUpdate(activeDoc.path, target)
      runningTaskIdsRef.current.add(task.taskId)
      onNotify('已启动后台更新参考索引，切换页面不会中断')
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '启动 AI 更新参考索引失败')
    } finally {
      setAiStarting(false)
    }
  }

  const hasMeta =
    activeDoc &&
    Boolean(activeDoc.scope || activeDoc.source || activeDoc.confirmation || activeDoc.referenceTitle || activeDoc.taskTitle)

  return (
    <div className="docs-root">
      <DocumentFilterBar
        searchInputRef={searchInputRef}
        search={search}
        origin={origin}
        category={category}
        categories={categoryItems}
        canEdit={canEdit}
        isFiltered={isFiltered}
        filteredCount={filtered.length}
        totalCount={documents.length}
        onSearchChange={setSearch}
        onOriginChange={(next) => void runIfClean(() => setOrigin(next))}
        onCategoryChange={(next) => void runIfClean(() => setCategory(next))}
        onOpenCategoryDialog={() => setCategoryDialogOpen(true)}
      />

      {loading && !documents.length ? (
        <div className="empty" role="status">正在读取工作区文档…</div>
      ) : documentsError && !documents.length ? (
        <div className="empty" role="alert">
          <CircleAlert />
          <p>{documentsError}</p>
          {onRetryDocuments && (
            <button type="button" className="btn" onClick={onRetryDocuments}>
              重试
            </button>
          )}
        </div>
      ) : !documents.length ? (
        <div className="empty">
          <FileText />
          <p>当前工作区暂无 Markdown 文档</p>
          <small>支持读取 references/、tasks/ 以及项目根目录下的 .md 文件</small>
        </div>
      ) : !filtered.length && !isDirty ? (
        <div className="empty">
          <FolderOpen />
          <p>没有匹配的 Markdown 文档</p>
          <button type="button" className="btn" onClick={() => { setSearch(''); setOrigin('all'); setCategory('') }}>
            重置筛选条件
          </button>
        </div>
      ) : (
        <div className={'docs-layout' + (mobileReading ? ' is-reading' : '')}>
          <DocumentListPane
            documents={filtered}
            activeDocPath={activeDoc?.path ?? null}
            onSelect={(path) => void handleSelect(path)}
          />

          <section className="docs-reader" aria-label="文档阅读器">
            {activeDoc ? (
              <>
                <DocumentHeaderBar
                  doc={activeDoc}
                  viewMode={viewMode}
                  canEdit={canEdit}
                  loadingContentPath={loadingContentPath}
                  metaSaving={metaSaving}
                  categories={categoryItems}
                  onBack={() => setMobileReading(false)}
                  onChangeViewMode={(next) => void handleChangeViewMode(next)}
                  onChangeOrigin={(next) => void handleChangeOrigin(next)}
                  onChangeCategory={(next) => void handleChangeCategory(next)}
                  onNotify={onNotify}
                />

                {activeDoc.origin === 'index' && activeDoc.exists && (
                  <ReferenceIndexBar
                    indexStale={activeDoc.indexStale}
                    aiTargets={aiTargets}
                    selectedAiTarget={selectedAiTarget}
                    isLiveSynced={isLiveSynced}
                    activeTask={activeIndexTask}
                    hasOpenProposal={Boolean(aiProposal && aiProposal.path === activeDoc.path)}
                    saving={saving}
                    starting={aiStarting}
                    onSelectAiTarget={setAiTargetId}
                    onOpenAiSettings={onOpenAiSettings}
                    onRunAiIndexUpdate={() => void handleRunAiIndexUpdate()}
                    onReviewDraft={() => {
                      if (activeIndexTask?.status === 'needs_review') {
                        void openDraftFromTask(activeIndexTask.taskId, activeDoc.path)
                      }
                    }}
                    onDiscardDraft={() => {
                      if (activeIndexTask?.status === 'needs_review') {
                        void onDismissTask(activeIndexTask.taskId, 'dismissed')
                        onNotify('已放弃参考索引草案')
                      }
                    }}
                  />
                )}

                {hasMeta && viewMode !== 'edit' && (
                  <Disclosure summary="参考与来源信息" className="docs-meta-disclosure">
                    <dl className="docs-meta-grid">
                      {activeDoc.referenceTitle && (
                        <>
                          <dt>所属参考</dt>
                          <dd>{activeDoc.referenceId ? `${activeDoc.referenceId} · ` : ''}{activeDoc.referenceTitle}</dd>
                        </>
                      )}
                      {activeDoc.taskTitle && (
                        <>
                          <dt>所属任务</dt>
                          <dd>{activeDoc.taskId ? `${activeDoc.taskId} · ` : ''}{activeDoc.taskTitle}</dd>
                        </>
                      )}
                      {activeDoc.source && (<><dt>来源</dt><dd>{activeDoc.source}</dd></>)}
                      {activeDoc.scope && (<><dt>适用范围</dt><dd>{activeDoc.scope}</dd></>)}
                      {activeDoc.confirmation && (<><dt>确认依据</dt><dd>{activeDoc.confirmation}</dd></>)}
                    </dl>
                  </Disclosure>
                )}

                {viewMode === 'edit' && activeDoc.exists && (canEdit || isDirty) ? (
                  <DocumentEditor
                    key={activeDoc.path}
                    docPath={activeDoc.path}
                    value={draftContent}
                    isDirty={isDirty}
                    isLiveSynced={isLiveSynced}
                    readOnlyNotice={
                      !canEdit
                        ? '当前处于只读或同步异常状态，草稿已保留，恢复连接后可继续保存。'
                        : undefined
                    }
                    externalChanged={externalChanged}
                    saving={saving}
                    conflictMessage={saveConflict}
                    aiProposal={aiProposal && aiProposal.path === activeDoc.path ? aiProposal : null}
                    resolveImageUrl={resolveImageUrl}
                    onOpenDocument={(path) => void handleOpenRelativeDoc(path)}
                    onChange={(next) => {
                      draftRevisionRef.current++
                      setDraftContent(next)
                    }}
                    onSave={() =>
                      void handleSave(
                        draftContent,
                        aiProposal && aiProposal.path === activeDoc.path
                          ? aiProposal.baseMtimeMs
                          : undefined,
                      )
                    }
                    onRevert={() => {
                      const base =
                        editSession?.path === activeDoc.path
                          ? editSession.baseContent
                          : originalContent
                      draftRevisionRef.current++
                      setDraftContent(base)
                      setAiProposal((prev) =>
                        prev && prev.path === activeDoc.path ? null : prev,
                      )
                      setSaveConflict('')
                    }}
                    onReload={() => void handleReloadDoc()}
                    onAcceptAiProposal={() => { if (aiProposal) void handleSave(draftContent, aiProposal.baseMtimeMs) }}
                    onDiscardAiProposal={() => {
                      const taskId = aiProposal?.taskId
                      if (taskId) void onDismissTask(taskId, 'dismissed').catch(() => {})
                      setAiProposal(null)
                      setDraftContent(
                        editSession?.path === activeDoc.path
                          ? editSession.baseContent
                          : originalContent,
                      )
                      setViewMode('rendered')
                    }}
                  />
                ) : (
                  <div className="docs-reader-body" ref={readerBodyRef}>
                    {!activeDoc.exists ? (
                      <div className="docs-notice">
                        <CircleAlert size={16} />
                        <span>登记的文档文件已缺失，请在工作区核对路径。</span>
                      </div>
                    ) : loadingContentPath === activeDoc.path ? (
                      <div className="empty" role="status">正在载入完整文档…</div>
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
                                    setFailedPaths((prev) => new Set(prev).add(targetKey))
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
                            onOpenDocument={(path) => void handleOpenRelativeDoc(path)}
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
