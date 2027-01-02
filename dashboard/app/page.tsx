'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ArrowDownUp,
  Check,
  CircleAlert,
  Clock3,
  Download,
  Folder,
  FolderOpen,
  HardDrive,
  ImageOff,
  RefreshCw,
  SquareCheck,
  Tags,
  Trash2,
  X,
} from 'lucide-react'
import {
  Meta,
  Project,
  MediaMap,
  Sample,
  Status,
  Change,
  CategoryOp,
  Patch,
  applyChanges,
  addSubcategory,
  renameCategory,
  deleteCategory,
  renameSubcategory,
  deleteSubcategory,
  reorderCategories,
  reorderSubcategories,
  labels,
  states,
  uncategorized,
  validateMeta,
} from '../shared/library'
import {
  buildDocumentCategoryItems,
  type DocumentCategoryItem,
  type WorkspaceDocument,
} from '../shared/documents'
import { demo, demoDocuments, readFolder } from './browser-library'
import { ViewProps } from './shared'
import Gallery from './gallery'
import List from './list'
import Review from './review'
import Settings from './settings'
import type { ProviderState } from '../shared/providers'
import type { LocalStatus, Proposal } from '../shared/agent'
import Assistant from './assistant'
import {
  Disclosure,
  SearchField,
  SelectMenu,
  useConfirm,
  useSafeDialogDismiss,
} from './components/ui'
import { useCatalog } from './use-catalog'
import { defaultQuery, type CatalogQuery, type CatalogPage } from '../shared/catalog'
import {
  libraryApi as api,
  live,
  SyncConflict,
  SyncRepairableError,
  type RepairReport,
  type Snapshot,
} from './sync'
import { mergeBuild, useBuildStatus } from './use-build-status'
import {
  mergeRecents,
  mostRecentWorkspace,
  type RecentWorkspace,
} from '../shared/recent'
import { useWorkspaceDocuments } from './hooks/useWorkspaceDocuments'
import { useRecentWorkspaces } from './hooks/useRecentWorkspaces'
import { useAiTasks } from './hooks/useAiTasks'
import { useWorkspaceShortcuts } from './hooks/useWorkspaceShortcuts'
import type { AiTaskRecord } from '../shared/tasks'
import type { AiIndexTarget } from './lib/ai-targets'
import { CategoryModals } from './components/workspace/CategoryModals'
import {
  SampleModals,
  UNCHANGED_CATEGORY,
} from './components/workspace/SampleModals'
import type { RepairTarget } from './components/workspace/WorkspaceRecoveryCard'
import {
  CategorySidebar,
  type CategorySortMode,
} from './components/workspace/CategorySidebar'
import { ProjectsModal } from './components/workspace/ProjectsModal'
import { DocumentsView } from './components/documents/DocumentsView'
import { ProjectWarnings } from './components/workspace/ProjectWarnings'
import { WorkspaceHeader } from './components/workspace/WorkspaceHeader'
import {
  DESKTOP_ASSISTANT_BREAKPOINT,
  STORAGE_KEYS,
  UI_TIMINGS,
} from './lib/constants'

type Recent = RecentWorkspace
type Modal =
  | 'projects'
  | 'category'
  | 'rename-category'
  | 'delete-category'
  | 'add-subcategory'
  | 'rename-subcategory'
  | 'delete-subcategory'
  | 'edit'
  | 'export'
  | 'delete'
  | null
const example = demo()
const views = [Gallery, List, Review]
const blank: MediaMap = new Map()
function release(media: MediaMap) {
  for (const { url } of media.values()) if (url) URL.revokeObjectURL(url)
}

export default function Dashboard() {
  const [project, setProject] = useState<Project>(example)
  const [draftMedia, setMedia] = useState<MediaMap>(blank)
  const [workspaceMode, setWorkspaceMode] = useState<'samples' | 'documents'>(
    'samples',
  )
  const workspaceModeRef = useRef(workspaceMode)
  workspaceModeRef.current = workspaceMode
  const [categorySort, setCategorySort] = useState<CategorySortMode>('custom')
  const [localStatus, setLocalStatus] = useState<LocalStatus>()
  const docSearchRef = useRef<HTMLInputElement>(null)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const { failed, retry, retrying } = useBuildStatus(snapshot, setSnapshot)
  const [syncError, setSyncError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [version, setVersion] = useState(0)
  const [past, setPast] = useState<(Meta | string)[]>([])
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status | null>(null)
  const [category, setCategory] = useState<string | null>(null)
  const [subcategory, setSubcategory] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<CatalogQuery['sort']>('default')
  const [selected, setSelected] = useState<string[]>([])
  const [editing, setEditing] = useState<string[]>([])
  const [editCategory, setEditCategory] = useState(UNCHANGED_CATEGORY)
  const [editSubcategory, setEditSubcategory] = useState('')
  const [detail, setDetail] = useState<CatalogPage>()
  const [modal, setModal] = useState<Modal>(null)
  const [categoryTarget, setCategoryTarget] = useState('')
  const [subCategoryTarget, setSubCategoryTarget] = useState<{
    category: string
    name?: string
  }>({ category: '' })
  const [deleteReason, setDeleteReason] = useState('用户从工作台删除')
  const [repairTarget, setRepairTarget] = useState<RepairTarget | null>(null)
  const [repairReport, setRepairReport] = useState<RepairReport | null>(null)
  const [initTaskId, setInitTaskId] = useState<string | null>(null)
  const [initTaskDetail, setInitTaskDetail] = useState<AiTaskRecord | null>(null)
  const [initPreviewError, setInitPreviewError] = useState('')
  const [initPreviewRetry, setInitPreviewRetry] = useState(0)
  const [initStarting, setInitStarting] = useState(false)
  const [initApplying, setInitApplying] = useState(false)
  const workspaceSeqRef = useRef(0)
  const confirmLeaveDocRef = useRef<(() => Promise<boolean>) | null>(null)
  function clearRepairState() {
    setRepairTarget(null)
    setRepairReport(null)
    setInitTaskId(null)
    setInitTaskDetail(null)
    setInitPreviewError('')
  }
  async function guardDocumentLeave(): Promise<boolean> {
    if (workspaceModeRef.current !== 'documents') return true
    if (!confirmLeaveDocRef.current) return true
    return confirmLeaveDocRef.current()
  }
  const desktopOpenProjectRef = useRef<() => void>(() => {})
  desktopOpenProjectRef.current = () => {
    if (document.querySelector('dialog[open]')) return
    void guardDocumentLeave().then((ok) => {
      if (ok) void loadLive('choose')
    })
  }
  useEffect(() => {
    const desktop = (
      window as Window & {
        framebaseDesktop?: {
          platform?: string
          isDesktop?: boolean
          onOpenProject?: (cb: () => void) => () => void
        }
      }
    ).framebaseDesktop
    if (!desktop?.platform) return
    document.documentElement.dataset.desktop = desktop.platform
    const unsubscribe = desktop.onOpenProject?.(() =>
      desktopOpenProjectRef.current(),
    )
    return () => {
      unsubscribe?.()
      delete document.documentElement.dataset.desktop
    }
  }, [])
  const providersAutoLoadedRef = useRef(false)
  const providersSeqRef = useRef(0)
  const [providers, setProviders] = useState<ProviderState | null>(null)
  const [providersLoading, setProvidersLoading] = useState(false)
  const [settings, setSettings] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'appearance' | 'providers'>(
    'appearance',
  )
  const { confirm, confirmSheet } = useConfirm()
  async function loadProviders(
    show = false,
    tab: 'appearance' | 'providers' = 'providers',
  ) {
    if (show) {
      setSettingsTab(tab)
      setSettings(true)
    }
    const seq = ++providersSeqRef.current
    setProvidersLoading(true)
    try {
      const next = await live<ProviderState>('providers', {
        request: { op: 'list' },
      })
      if (seq === providersSeqRef.current) setProviders(next)
    } catch (e) {
      if (!show && seq === providersSeqRef.current) report(e)
    } finally {
      if (seq === providersSeqRef.current) setProvidersLoading(false)
    }
  }
  const [assistant, setAssistant] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [navigation, setNavigation] = useState(false)
  const [editDecision, setEditDecision] = useState('')
  const [view, setView] = useState(0)
  const [mount, remount] = useState(0)
  const [message, tell] = useState('')
  const [toastText, setToastText] = useState('')
  const [session, setSession] = useState(0)
  const [sessionReady, setSessionReady] = useState(false)
  const [openDraftRequest, setOpenDraftRequest] = useState<{
    seq: number
    projectId: string
    docPath: string
    taskId: string
  } | null>(null)
  const [assistantFocus, setAssistantFocus] = useState<{
    seq: number
    projectId: string
    tab: 'chat' | 'batch'
    taskId?: string
  } | null>(null)
  const [pendingTaskFocus, setPendingTaskFocus] = useState<AiTaskRecord | null>(
    null,
  )
  const dialog = useRef<HTMLDialogElement>(null)
  const dialogTitleId = useId()
  const contentRef = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const reconnect = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const meta = project.meta
  const query = useMemo<CatalogQuery>(
    () => ({ search, category, subcategory, decision: status, sort }),
    [search, category, subcategory, status, sort],
  )
  const catalog = useCatalog(snapshot, query)
  const media = snapshot ? catalog.media : draftMedia
  const isDemo = project.id === 'demo'
  const disconnected = !isDemo && !snapshot && media === blank
  const readOnly =
    !!snapshot &&
    (!snapshot.initialized || !!snapshot.offline || !!syncError || conflict)
  const build = snapshot?.build
  const building = build?.state === 'running'
  const buildLabel = failed
    ? '静态页更新失败'
    : building
      ? '静态页更新中'
      : '静态页待更新'
  const SyncIcon =
    busy || readOnly || !snapshot?.needs_build
      ? HardDrive
      : failed
        ? CircleAlert
        : building
          ? RefreshCw
          : Clock3
  const syncLabel =
    snapshot?.offline || syncError
      ? '只读缓存'
      : snapshot?.initialized
        ? snapshot.needs_build
          ? '已保存 · ' + buildLabel
          : '已同步 · v' + snapshot.meta.revision
        : '只读预览'
  const { all, byCategory, bySubcategory, byDecision } = useMemo(() => {
    if (snapshot?.counts) {
      const bySubcategory = new Map<string, Map<string, number>>()
      if (snapshot.counts.bySubcategory) {
        for (const [cat, entries] of Object.entries(
          snapshot.counts.bySubcategory,
        )) {
          bySubcategory.set(cat, new Map(entries))
        }
      }
      return {
        all: [] as Sample[],
        byCategory: new Map(snapshot.counts.byCategory),
        bySubcategory,
        byDecision: snapshot.counts.byDecision,
      }
    }
    const all = meta.samples.filter(
      (s) => isDemo || disconnected || media.has(s.path),
    )
    const byCategory = new Map<string, number>()
    const bySubcategory = new Map<string, Map<string, number>>()
    const byDecision = { accepted: 0, rejected: 0, pending: 0 }
    for (const sample of all) {
      byCategory.set(
        sample.category,
        (byCategory.get(sample.category) ?? 0) + 1,
      )
      if (sample.category && sample.subcategory) {
        let map = bySubcategory.get(sample.category)
        if (!map) {
          map = new Map()
          bySubcategory.set(sample.category, map)
        }
        map.set(sample.subcategory, (map.get(sample.subcategory) ?? 0) + 1)
      }
      byDecision[sample.decision]++
    }
    return { all, byCategory, bySubcategory, byDecision }
  }, [meta.samples, isDemo, disconnected, media, snapshot?.counts])
  const localItems = useMemo(() => {
    const query = search.trim().toLowerCase()
    const filtered = all.filter(
      (s) =>
        (status === null || s.decision === status) &&
        (category === null || s.category === category) &&
        (subcategory === null || (s.subcategory ?? '') === subcategory) &&
        (!query ||
          [s.title, s.path, s.category, s.subcategory ?? '', s.note]
            .join(' ')
            .toLowerCase()
            .includes(query)),
    )
    if (sort === 'name' || sort === 'category') {
      const field = sort === 'name' ? 'title' : 'category'
      const { compare } = new Intl.Collator('zh-CN')
      filtered.sort((a, b) => compare(a[field], b[field]))
    }
    if (sort === 'reverse') filtered.reverse()
    return filtered
  }, [all, search, sort, status, category, subcategory])
  const items = snapshot ? catalog.items : localItems
  const remoteScope = useMemo(
    () =>
      snapshot
        ? {
            count: selected.length || items.length,
            query,
            paths: selected.length ? selected : undefined,
          }
        : undefined,
    [!!snapshot, selected, items.length, query],
  )
  const selection = useMemo(() => new Set(selected), [selected])
  const scope = useMemo(
    () =>
      selection.size
        ? localItems.filter((s) => selection.has(s.path))
        : localItems,
    [localItems, selection],
  )
  const stats = snapshot?.scan
  const scanLabel =
    stats && !snapshot.offline
      ? (stats.quick ? '快速检查' : '增量扫描') +
        ' · 重新计算 ' +
        stats.hashed +
        ' 张 · 复用 ' +
        stats.reused +
        ' 张 · 索引新增 ' +
        stats.inserted +
        '、更新 ' +
        stats.updated +
        '、移除 ' +
        stats.deleted
      : undefined
  const syncTitle = [
    build && !readOnly
      ? '静态页 v' +
        build.revision +
        ' · ' +
        (snapshot?.needs_build
          ? buildLabel
          : build.mode === 'incremental'
            ? '已增量更新'
            : build.mode === 'full'
              ? '已完整重建'
              : '已同步')
      : undefined,
    scanLabel,
  ]
    .filter(Boolean)
    .join('\n')
  const heading =
    workspaceMode === 'documents'
      ? '设定资料'
      : [
          category === null ? '' : category || uncategorized,
          category && subcategory ? subcategory : '',
          status ? labels[status] : '',
        ]
          .filter(Boolean)
          .join(' · ') || '全部样本'
  const Current = views[view]
  const changeView = (i: number) => {
    const url = new URL(location.href)
    url.searchParams.set('v', String(i + 1))
    history.replaceState(history.state, '', url)
    setView(i)
    remount((v) => v + 1)
  }
  function reset() {
    setWorkspaceMode('samples')
    setSelected([])
    setSearch('')
    setCategory(null)
    setSubcategory(null)
    setStatus(null)
    setNavigation(false)
  }
  function report(err: unknown) {
    tell(err instanceof Error ? err.message : String(err))
  }
  const openRef = useRef<((info?: Recent, files?: File[]) => Promise<boolean>) | null>(null)
  const {
    documents,
    setDocuments,
    documentCategories,
    setDocumentCategories,
    setCustomDocCategories,
    documentsLoading,
    documentsError,
    setDocumentsLoading,
    selectedDocPath,
    setSelectedDocPath,
    loadingDocPath,
    setLoadingDocPath,
    setDocImageUrls,
    docsRequestRef,
    docLoadReqRef,
    refreshDocuments,
    selectDocument: loadFullDocument,
    saveDocument: handleSaveDocument,
    updateDocumentMeta: handleUpdateDocumentMeta,
    mutateDocumentCategory: handleMutateDocumentCategory,
    startReferenceIndexUpdate: handleStartReferenceIndexUpdate,
    resolveDocImageUrl,
  } = useWorkspaceDocuments({
    projectId: project.id,
    snapshot,
    readOnly,
    draftMedia,
    tell,
    report,
  })
  const {
    tasks: aiTasks,
    activeCount: activeTaskCount,
    reviewCount: reviewTaskCount,
    refresh: refreshAiTasks,
    fetchTask: fetchAiTask,
    cancelTask: cancelAiTask,
    dismissTask: dismissAiTask,
    clearFinished: clearFinishedAiTasks,
  } = useAiTasks({
    enabled: sessionReady,
    onTaskFinished: (task) => {
      if (task.status === 'needs_review') {
        if (task.kind === 'index_update') {
          tell('参考索引更新草案已就绪，可在顶栏任务中审阅保存')
        } else if (task.kind === 'workspace_init') {
          tell('AI 初始化方案已就绪，点击顶栏任务或项目窗口确认写入')
          void fetchAiTask(task.taskId).then((full) => {
            if (full) setInitTaskDetail(full)
          })
        } else {
          tell('AI 助手方案已就绪，可打开助手确认')
        }
      } else if (task.status === 'completed') {
        tell(`${task.title} 已完成`)
      } else if (task.status === 'failed') {
        tell(`${task.title} 失败：${task.error || '请重试'}`)
      }
    },
  })
  const projectAiTasks = useMemo(
    () => aiTasks.filter((t) => t.projectId === project.id),
    [aiTasks, project.id],
  )
  const activeInitTask = useMemo(() => {
    if (!repairTarget) return null
    return (
      aiTasks.find((t) => {
        if (t.kind !== 'workspace_init') return false
        if (repairTarget.targetKey && t.targetKey) {
          return t.targetKey === repairTarget.targetKey
        }
        if (repairTarget.repairId && t.repairId) {
          return t.repairId === repairTarget.repairId
        }
        if (initTaskId && !repairTarget.targetKey && !repairTarget.repairId) {
          return t.taskId === initTaskId
        }
        return false
      }) ?? null
    )
  }, [aiTasks, repairTarget, initTaskId])
  useEffect(() => {
    if (
      activeInitTask?.status === 'needs_review' &&
      initTaskDetail?.taskId !== activeInitTask.taskId
    ) {
      let alive = true
      setInitPreviewError('')
      void fetchAiTask(activeInitTask.taskId).then((full) => {
        if (!alive) return
        if (full) {
          setInitTaskDetail(full)
          setInitPreviewError('')
        } else {
          setInitPreviewError('未能读取初始化预览，请重试或重新启动初始化。')
          void refreshAiTasks()
        }
      })
      return () => {
        alive = false
      }
    }
  }, [
    activeInitTask?.taskId,
    activeInitTask?.status,
    initTaskDetail?.taskId,
    initPreviewRetry,
    fetchAiTask,
    refreshAiTasks,
  ])
  useEffect(() => {
    if (modal !== 'projects' || !repairTarget) {
      providersAutoLoadedRef.current = false
      return
    }
    if (
      providers === null &&
      !providersLoading &&
      !providersAutoLoadedRef.current
    ) {
      providersAutoLoadedRef.current = true
      void loadProviders(false)
    }
  }, [modal, repairTarget, providers, providersLoading])
  function applyTaskFocus(task: AiTaskRecord) {
    if (task.kind === 'index_update' && task.docPath) {
      setWorkspaceMode('documents')
      setSelectedDocPath(task.docPath)
      if (snapshot && !snapshot.offline) {
        void refreshDocuments(task.projectId)
      }
      if (task.status === 'needs_review') {
        setOpenDraftRequest({
          seq: Date.now(),
          projectId: task.projectId,
          docPath: task.docPath,
          taskId: task.taskId,
        })
      }
      return
    }
    if (task.kind === 'assistant_run' || task.kind === 'image_plan') {
      setAssistant(true)
      setAssistantFocus({
        seq: Date.now(),
        projectId: task.projectId,
        tab: 'chat',
        taskId: task.taskId,
      })
      return
    }
    if (task.kind === 'batch') {
      setAssistant(true)
      setAssistantFocus({
        seq: Date.now(),
        projectId: task.projectId,
        tab: 'batch',
        taskId: task.taskId,
      })
    }
  }
  function handleOpenTask(task: AiTaskRecord) {
    if (task.kind === 'workspace_init') {
      setInitTaskId(task.taskId)
      setInitPreviewError('')
      setRepairTarget((curr) =>
        curr &&
        ((task.targetKey && curr.targetKey === task.targetKey) ||
          (task.repairId && curr.repairId === task.repairId))
          ? curr
          : {
              repairId: task.repairId,
              targetKey: task.targetKey,
              folder: task.folder,
              error: '可继续查看或确认 AI 工作区初始化方案。',
              needsInit: task.initReason !== 'broken_manifest',
              initReason: task.initReason,
            },
      )
      setRepairReport(null)
      setModal('projects')
      void fetchAiTask(task.taskId).then((full) => {
        if (full) {
          setInitTaskDetail(full)
          setInitPreviewError('')
        } else {
          setInitPreviewError('未能读取初始化预览，请重试。')
          void refreshAiTasks()
        }
      })
      return
    }
    if (task.projectId !== project.id) {
      void guardDocumentLeave().then((ok) => {
        if (!ok) return
        setPendingTaskFocus(task)
        void loadLive('open', task.projectId).then((loaded) => {
          if (!loaded)
            setPendingTaskFocus((curr) =>
              curr?.taskId === task.taskId ? null : curr,
            )
        })
      })
      return
    }
    if (
      task.kind === 'index_update' &&
      task.docPath &&
      task.docPath !== selectedDocPath
    ) {
      void guardDocumentLeave().then((ok) => {
        if (ok) applyTaskFocus(task)
      })
      return
    }
    applyTaskFocus(task)
  }
  useEffect(() => {
    if (!pendingTaskFocus || pendingTaskFocus.projectId !== project.id) return
    const target = pendingTaskFocus
    setPendingTaskFocus(null)
    applyTaskFocus(target)
  }, [pendingTaskFocus, project.id])
  const {
    setRecent,
    recentBusyId,
    workspaces,
    remember,
    togglePinRecent,
    removeRecent,
  } = useRecentWorkspaces({
    example,
    project,
    snapshot,
    busy,
    version,
    setVersion,
    open: (info, files) => openRef.current ? openRef.current(info, files) : Promise.resolve(false),
    api,
    confirm,
    tell,
    report,
    onClearRepair: (removedId) => {
      if (repairTarget?.repairId === removedId) clearRepairState()
    },
  })
  useEffect(() => {
    let active = true
    const v = Number(new URLSearchParams(location.search).get('v'))
    if ([1, 2, 3].includes(v)) setView(v - 1)
    if (window.innerWidth >= DESKTOP_ASSISTANT_BREAKPOINT) setAssistant(true)
    try {
      const savedSort = localStorage.getItem(STORAGE_KEYS.categorySort)
      if (
        savedSort === 'custom' ||
        savedSort === 'name' ||
        savedSort === 'count'
      ) {
        setCategorySort(savedSort)
      }
    } catch {
      // ignore storage errors
    }
    picker.current?.setAttribute('webkitdirectory', '')
    setBusy(true)
    Promise.allSettled([api('recent'), live<Recent[]>('recent')])
      .then(async ([draftsRes, linkedRes]) => {
        const drafts = draftsRes.status === 'fulfilled' ? draftsRes.value : []
        const linked = linkedRes.status === 'fulfilled' ? linkedRes.value : []
        const list = mergeRecents([...linked, ...drafts], 10)
        if (!active) return
        setSessionReady(true)
        setRecent(list)
        void loadProviders()
        const last = mostRecentWorkspace(list) ?? example
        if (last.id.startsWith('sync:')) {
          try {
            const next = await live('open', { id: last.id })
            if (active) adopt(next, true)
          } catch (e) {
            if (!active) return
            if (e instanceof SyncRepairableError) {
              setRepairTarget({
                repairToken: e.repairToken,
                repairId: e.repairId,
                targetKey: e.targetKey,
                folder: e.folder,
                error: e.message,
                needsInit: e.needsInit,
                initReason: e.initReason,
                workspaceSummary: e.workspaceSummary,
              })
              setRepairReport(null)
              setInitTaskId(null)
              setInitTaskDetail(null)
              setInitPreviewError('')
              setModal('projects')
              return
            }
            report(e)
          }
          return
        }
        const saved = await api('load', { id: last.id })
        if (active && saved) {
          setProject({ ...last, meta: validateMeta(saved.meta) })
          setVersion(saved.version)
        }
      })
      .catch(report)
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [])
  useWorkspaceShortcuts({
    workspaceMode,
    docSearchRef,
    sampleSearchRef: input,
    onChangeView: changeView,
    onEscape: () => {
      setNavigation(false)
      setSelected([])
      if (innerWidth < DESKTOP_ASSISTANT_BREAKPOINT) setAssistant(false)
    },
  })
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (modal) {
      if (!el.open) el.showModal()
      el.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    } else if (el.open) {
      el.close()
    }
  }, [modal])
  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0
  }, [view, mount, session, status, category, subcategory, search, sort])
  useSafeDialogDismiss(
    dialog,
    () => {
      setModal(null)
      clearRepairState()
    },
    Boolean(modal) && !busy && !initApplying,
  )
  useEffect(() => {
    if (message) {
      const timer = setTimeout(() => tell(''), UI_TIMINGS.toastDurationMs)
      return () => clearTimeout(timer)
    }
  }, [message])
  useEffect(() => {
    if (message) {
      setToastText(message)
      return
    }
    const timer = setTimeout(() => setToastText(''), 200)
    return () => clearTimeout(timer)
  }, [message])
  useEffect(() => () => release(draftMedia), [draftMedia])

  function handleChangeCategorySort(next: CategorySortMode) {
    setCategorySort(next)
    try {
      localStorage.setItem(STORAGE_KEYS.categorySort, next)
    } catch {
      // ignore storage errors
    }
  }

  useEffect(() => {
    if (!sessionReady && !repairTarget && !assistant) return
    let active = true
    live<LocalStatus>('localStatus', {})
      .then((res) => {
        if (active) setLocalStatus(res)
      })
      .catch(() => {
        if (active) setLocalStatus({})
      })
    return () => {
      active = false
    }
  }, [sessionReady, snapshot?.initialized, Boolean(repairTarget), assistant])

  function adopt(next: Snapshot, switching = false) {
    const { id, title, folder, meta } = next
    setSnapshot(next)
    setProject({ id, title, folder, meta })
    setMedia(blank)
    setDocImageUrls(new Map())
    setSyncError('')
    setConflict(false)
    setSelected([])
    if (switching) {
      workspaceSeqRef.current++
      setOpenDraftRequest(null)
      setAssistantFocus(null)
      docLoadReqRef.current++
      setLoadingDocPath(null)
      if (next.offline) {
        docsRequestRef.current++
        setDocumentsLoading(false)
        setDocuments([])
        setDocumentCategories(buildDocumentCategoryItems([]))
        setSelectedDocPath(null)
      } else {
        void refreshDocuments(id)
      }
      reset()
      setSort('default')
      setModal(null)
      clearRepairState()
      remember(next)
    } else if (next.offline) {
      docsRequestRef.current++
      docLoadReqRef.current++
      setDocumentsLoading(false)
      setLoadingDocPath(null)
      setDocuments([])
      setDocumentCategories(buildDocumentCategoryItems([]))
      setSelectedDocPath(null)
    } else if (workspaceModeRef.current === 'documents') {
      void refreshDocuments(id)
    }
    if (category && !meta.categories.includes(category)) {
      setCategory(null)
      setSubcategory(null)
    } else if (
      category &&
      subcategory &&
      !meta.subcategories?.[category]?.includes(subcategory)
    ) {
      setSubcategory(null)
    }
  }
  async function deleteSelection(reason: string) {
    if (busy || !snapshot || readOnly || !selected.length) return
    const text = reason.trim()
    if (!text) return tell('请填写删除原因')
    setBusy(true)
    try {
      const count = selected.length
      const next = await live<Snapshot>('delete', {
        id: project.id,
        paths: selected,
        reason: text,
        known: snapshot.fingerprint,
        query,
      })
      adopt(next, false)
      setPast([])
      setModal(null)
      setSession((s) => s + 1)
      tell(`已永久删除 ${count} 张样本`)
    } catch (e) {
      if (e instanceof SyncConflict) setConflict(true)
      report(e)
    } finally {
      setBusy(false)
    }
  }
  async function loadLive(
    action: 'choose' | 'initialize' | 'refresh' | 'open' | 'audit',
    id = project.id,
  ): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    try {
      const next = await live(action, { id, known: snapshot?.fingerprint })
      setSessionReady(true)
      adopt(next, true)
      setSession((s) => s + 1)
      setPast([])
      if (action === 'audit')
        tell('已完整校验 ' + (next.scan?.hashed ?? 0) + ' 张图片')
      if (action === 'refresh')
        tell(
          !next.initialized
            ? '已刷新只读预览'
            : next.needs_build
              ? '已读取项目，静态页将在后台更新'
              : '已重新载入项目',
        )
      return true
    } catch (e) {
      if (e instanceof SyncConflict) setConflict(true)
      if (e instanceof SyncRepairableError) {
        setRepairTarget({
          repairToken: e.repairToken,
          repairId: e.repairId,
          targetKey: e.targetKey,
          folder: e.folder,
          error: e.message,
          needsInit: e.needsInit,
          initReason: e.initReason,
          workspaceSummary: e.workspaceSummary,
        })
        setRepairReport(null)
        setInitTaskId(null)
        setInitTaskDetail(null)
        setInitPreviewError('')
        setModal('projects')
        return false
      }
      report(e)
      return false
    } finally {
      setBusy(false)
    }
  }
  async function diagnoseRepair() {
    if (busy || !repairTarget) return
    setBusy(true)
    try {
      const reportData = await live<RepairReport>('diagnose', {
        id: repairTarget.repairId,
        repairToken: repairTarget.repairToken,
      })
      setRepairReport(reportData)
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  async function applyRepair() {
    if (busy || !repairTarget) return
    setBusy(true)
    try {
      const next = await live<Snapshot>('repair', {
        id: repairTarget.repairId,
        repairToken: repairTarget.repairToken,
        query,
      })
      adopt(next, true)
      setSession((s) => s + 1)
      setPast([])
      tell(`已备份并修复 ${next.repair?.actions.length ?? 0} 项，项目已打开`)
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  function finishWorkspaceInit(next: Snapshot, message: string) {
    adopt(next, true)
    setSession((s) => s + 1)
    setPast([])
    clearRepairState()
    setModal(null)
    void refreshAiTasks()
    void live<Recent[]>('recent')
      .then(async (linked) => {
        const drafts = await api('recent')
        setRecent(mergeRecents([...linked, ...drafts], 10))
      })
      .catch(() => {})
    tell(message)
  }
  async function startWorkspaceInit(target: AiIndexTarget) {
    if (initStarting || initApplying || !repairTarget) return
    setInitStarting(true)
    try {
      const payload =
        target.kind === 'local'
          ? {
              id: repairTarget.repairId,
              repairToken: repairTarget.repairToken,
              local: {
                engine: target.engine,
                stamp: target.stamp,
                ...(target.model ? { model: target.model } : {}),
                ...(target.effort ? { effort: target.effort } : {}),
                authorized: true as const,
              },
            }
          : {
              id: repairTarget.repairId,
              repairToken: repairTarget.repairToken,
              modelId: target.modelId,
              model: target.model,
              endpoint: target.endpoint,
              verifiedAt: target.verifiedAt,
            }
      const res = await live<{ task: AiTaskRecord }>(
        'startWorkspaceInit',
        payload,
      )
      setInitTaskId(res.task.taskId)
      setInitTaskDetail(null)
      await refreshAiTasks()
      tell('已启动后台 AI 初始化任务，可关闭弹窗继续浏览')
    } catch (e) {
      report(e)
    } finally {
      setInitStarting(false)
    }
  }
  async function applyWorkspaceInit(taskId: string, planDigest: string) {
    if (initApplying || busy) return
    const expectedTargetKey = repairTarget?.targetKey
    const startSeq = workspaceSeqRef.current
    setInitApplying(true)
    try {
      const next = await live<Snapshot>('applyWorkspaceInit', {
        taskId,
        planDigest,
        query,
        ...(expectedTargetKey ? { targetKey: expectedTargetKey } : {}),
      })
      if (workspaceSeqRef.current !== startSeq) {
        void refreshAiTasks()
        tell('工作区已初始化完成，可在最近项目中打开。')
        return
      }
      finishWorkspaceInit(next, '工作区已初始化并打开')
    } catch (e) {
      report(e)
      void refreshAiTasks()
    } finally {
      setInitApplying(false)
    }
  }
  async function runTemplateInit() {
    if (busy || initStarting || initApplying || !repairTarget) return
    setBusy(true)
    try {
      const next = await live<Snapshot>('templateInit', {
        id: repairTarget.repairId,
        repairToken: repairTarget.repairToken,
        query,
      })
      finishWorkspaceInit(next, '已使用基础模板初始化并打开项目')
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!snapshot || busy || modal || conflict || snapshot.offline || syncError)
      return
    let active = true,
      running = false
    const { id, fingerprint } = snapshot
    async function poll() {
      if (running || document.hidden) return
      running = true
      try {
        const next = await live<Snapshot | null>('poll', {
          id,
          known: fingerprint,
          query,
        })
        if (!active || !next) return
        if (next.fingerprint === fingerprint) {
          setSnapshot((previous) => mergeBuild(previous, id, next))
          return
        }
        adopt(next)
        setPast([])
        setSession((n) => n + 1)
        tell('已载入项目的最新修改')
      } catch (e) {
        if (active) setSyncError(e instanceof Error ? e.message : '读取失败')
      } finally {
        running = false
      }
    }
    const timer = setInterval(poll, 4000)
    window.addEventListener('focus', poll)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('focus', poll)
    }
  }, [
    snapshot?.id,
    snapshot?.fingerprint,
    snapshot?.offline,
    query,
    busy,
    modal,
    conflict,
    syncError,
  ])
  async function open(info?: Recent, files?: File[]): Promise<boolean> {
    if (busy) return false
    if (info?.id.startsWith('sync:') && !files) return loadLive('open', info.id)
    setBusy(true)
    let nextMedia = blank
    let nextDocs: WorkspaceDocument[] =
      !files && (!info || info.id === 'demo') ? demoDocuments() : []
    let nextDocCats: DocumentCategoryItem[] =
      buildDocumentCategoryItems(nextDocs)
    let nextCustomDocCats: string[] = []
    let nextDocImages = new Map<string, string>()
    try {
      let next = example
      if (files) {
        const loaded = await readFolder(files)
        next = loaded.project
        nextMedia = loaded.media
        nextDocs = loaded.documents
        nextDocCats = loaded.documentCategories
        nextCustomDocCats = loaded.customDocCategories
        nextDocImages = loaded.docImages
        // Reconnect only when the user explicitly chose a saved directory entry.
        if (info) {
          const prior = await api('load', { id: info.id })
          const hasMeta = files.some(
            (f) => f.webkitRelativePath === next.folder + '/.studio/meta.json',
          )
          if (
            !prior ||
            (hasMeta
              ? prior.meta.project_id !== next.meta.project_id
              : info.folder !== next.folder ||
                next.title !== info.title ||
                !prior.meta.samples.some((s: Sample) => nextMedia.has(s.path)))
          ) {
            throw Error('目录与当前草稿不匹配，请从“打开项目”独立导入。')
          } else {
            next.id = info.id
            next.meta.project_id = prior.meta.project_id
          }
        }
      }
      const id = files ? next.id : (info?.id ?? 'demo')
      const saved = await api('load', { id })
      if (saved) {
        const old = validateMeta(saved.meta)
        if (files) {
          if (
            next.meta.revision !== old.revision &&
            !(await confirm({
              title: '草稿版本不一致',
              message:
                '本机草稿与目录版本不同。确定继续使用本机草稿？取消将中止打开。',
              confirmLabel: '继续使用草稿',
            }))
          ) {
            release(nextMedia)
            for (const url of nextDocImages.values()) URL.revokeObjectURL(url)
            return false
          }
          const seen = new Set(old.samples.map((s) => s.path))
          next.meta = {
            ...old,
            samples: [
              ...old.samples,
              ...next.meta.samples.filter((s) => !seen.has(s.path)),
            ],
          }
        } else next = { ...info!, id, meta: old }
      }
      const result = await api('save', {
        ...next,
        version: saved?.version ?? 0,
      })
      setVersion(result.version)
      workspaceSeqRef.current++
      docsRequestRef.current++
      docLoadReqRef.current++
      setDocumentsLoading(false)
      setLoadingDocPath(null)
      setSnapshot(null)
      setSyncError('')
      setConflict(false)
      setProject(next)
      setMedia(nextMedia)
      setDocuments(nextDocs)
      setDocumentCategories(nextDocCats)
      setCustomDocCategories(nextCustomDocCats)
      setDocImageUrls(nextDocImages)
      setSelectedDocPath(nextDocs[0]?.path ?? null)
      remember(next, { touchOpened: true })
      setPast([])
      reset()
      setModal(null)
      setSession((x) => x + 1)
      setSort('default')
      return true
    } catch (e) {
      release(nextMedia)
      for (const url of nextDocImages.values()) URL.revokeObjectURL(url)
      report(e)
      return false
    } finally {
      setBusy(false)
    }
  }
  async function commit(
    changes: Change[],
    addCategory?: string,
    proposal?: Proposal,
    undo = false,
  ) {
    if (busy || readOnly) {
      if (readOnly) tell('项目为只读，请先启用同步或重新载入。')
      return false
    }
    setBusy(true)
    try {
      if (snapshot) {
        const categories = new Set(meta.categories)
        if (addCategory) categories.add(addCategory)
        for (const { patch } of changes)
          if (patch.category) categories.add(patch.category)
        const subcategories =
          meta.subcategories !== undefined
            ? Object.fromEntries(
                Object.entries(meta.subcategories).map(([k, v]) => [k, [...v]]),
              )
            : undefined
        const id = project.id
        const known = snapshot.fingerprint
        const saved = undo
          ? await live('undo', { id, known, undoId: past.at(-1), query })
          : proposal
            ? await live('approve', { key: proposal, query })
            : await live('apply', {
                id,
                query,
                mutation: {
                  operation_id: crypto.randomUUID(),
                  base_revision: meta.revision,
                  fingerprint: known,
                  changes,
                  categories: [...categories],
                  ...(subcategories !== undefined && { subcategories }),
                },
              })
        if (saved.fingerprint === known) {
          setModal(null)
          tell('未发生修改')
          return false
        }
        adopt(saved)
        setPast(
          undo
            ? past.slice(0, -1)
            : saved.undoId
              ? [...past.slice(-19), saved.undoId]
              : [],
        )
        tell(undo ? '已撤销并保存到项目' : '修改已保存到项目')
      } else {
        const next = undo
          ? { ...(past.at(-1) as Meta), revision: meta.revision + 1 }
          : applyChanges(meta, changes, addCategory)
        const result = await api('save', { ...project, meta: next, version })
        setVersion(result.version)
        remember(project)
        setProject({ ...project, meta: next })
        setPast(undo ? past.slice(0, -1) : [...past.slice(-19), meta])
        if (category && !next.categories.includes(category)) {
          setCategory(null)
          setSubcategory(null)
        } else if (
          category &&
          subcategory &&
          !next.subcategories?.[category]?.includes(subcategory)
        ) {
          setSubcategory(null)
        }
        tell(undo ? '已撤销上次修改' : '已更新本机草稿')
      }
      setSelected([])
      setModal(null)
      return true
    } catch (e) {
      if (e instanceof SyncConflict) setConflict(true)
      report(e)
      return false
    } finally {
      setBusy(false)
    }
  }
  function save(changes: Change[]) {
    return commit(changes)
  }
  async function createSubcategory(parentCategory: string, name: string) {
    if (busy || readOnly) {
      if (readOnly) tell('项目为只读，请先启用同步或重新载入。')
      return false
    }
    setBusy(true)
    try {
      if (snapshot) {
        const known = snapshot.fingerprint
        const subcategories: Record<string, string[]> = {}
        if (meta.subcategories) {
          for (const [k, v] of Object.entries(meta.subcategories)) {
            Object.defineProperty(subcategories, k, {
              value: [...v],
              enumerable: true,
              writable: true,
              configurable: true,
            })
          }
        }
        const list = Object.hasOwn(subcategories, parentCategory)
          ? subcategories[parentCategory]
          : (() => {
              const arr: string[] = []
              Object.defineProperty(subcategories, parentCategory, {
                value: arr,
                enumerable: true,
                writable: true,
                configurable: true,
              })
              return arr
            })()
        if (!list.includes(name)) list.push(name)
        const saved = await live('apply', {
          id: project.id,
          query,
          mutation: {
            operation_id: crypto.randomUUID(),
            base_revision: meta.revision,
            fingerprint: known,
            changes: [],
            categories: meta.categories,
            subcategories,
          },
        })
        if (saved.fingerprint === known) {
          setModal(null)
          tell('未发生修改')
          return false
        }
        adopt(saved)
        setPast(saved.undoId ? [...past.slice(-19), saved.undoId] : [])
        tell('已新建二级分类')
      } else {
        const next = addSubcategory(meta, parentCategory, name)
        const result = await api('save', { ...project, meta: next, version })
        setVersion(result.version)
        remember(project)
        setProject({ ...project, meta: next })
        setPast([...past.slice(-19), meta])
        tell('已新建二级分类')
      }
      setModal(null)
      return true
    } catch (e) {
      if (e instanceof SyncConflict) setConflict(true)
      report(e)
      return false
    } finally {
      setBusy(false)
    }
  }
  async function mutateCategory(op: CategoryOp) {
    if (busy || readOnly) {
      if (readOnly) tell('项目为只读，请先启用同步或重新载入。')
      return false
    }
    setBusy(true)
    try {
      const nextQuery =
        op.type === 'rename' && category === op.from
          ? { ...query, category: op.to }
          : op.type === 'delete' && category === op.name
            ? { ...query, category: null, subcategory: null }
            : op.type === 'rename_sub' &&
                category === op.category &&
                subcategory === op.from
              ? { ...query, subcategory: op.to }
              : op.type === 'delete_sub' &&
                  category === op.category &&
                  subcategory === op.name
                ? { ...query, subcategory: null }
                : query
      const toastText =
        op.type === 'rename'
          ? '已重命名分类'
          : op.type === 'delete'
            ? '已删除分类'
            : op.type === 'rename_sub'
              ? '已重命名二级分类'
              : op.type === 'delete_sub'
                ? '已删除二级分类'
                : op.type === 'reorder'
                  ? '已更新分类顺序'
                  : '已更新二级分类顺序'
      if (snapshot) {
        const known = snapshot.fingerprint
        const saved = await live('apply', {
          id: project.id,
          query: nextQuery,
          mutation: {
            operation_id: crypto.randomUUID(),
            base_revision: meta.revision,
            fingerprint: known,
            changes: [],
            categories: meta.categories,
            ...(meta.subcategories !== undefined && {
              subcategories: meta.subcategories,
            }),
            category_op: op,
          },
        })
        if (saved.fingerprint === known) {
          setModal(null)
          tell('未发生修改')
          return false
        }
        adopt(saved)
        if (op.type === 'rename' && category === op.from) {
          setCategory(op.to)
          if (subcategory) setSubcategory(subcategory)
        }
        if (op.type === 'delete' && category === op.name) {
          setCategory(null)
          setSubcategory(null)
        }
        if (
          op.type === 'rename_sub' &&
          category === op.category &&
          subcategory === op.from
        )
          setSubcategory(op.to)
        if (
          op.type === 'delete_sub' &&
          category === op.category &&
          subcategory === op.name
        )
          setSubcategory(null)
        setPast(saved.undoId ? [...past.slice(-19), saved.undoId] : [])
        tell(toastText)
      } else {
        const next =
          op.type === 'rename'
            ? renameCategory(meta, op.from, op.to)
            : op.type === 'delete'
              ? deleteCategory(meta, op.name)
              : op.type === 'rename_sub'
                ? renameSubcategory(meta, op.category, op.from, op.to)
                : op.type === 'delete_sub'
                  ? deleteSubcategory(meta, op.category, op.name)
                  : op.type === 'reorder'
                    ? reorderCategories(meta, op.order)
                    : reorderSubcategories(meta, op.category, op.order)
        const result = await api('save', { ...project, meta: next, version })
        setVersion(result.version)
        remember(project)
        setProject({ ...project, meta: next })
        setPast([...past.slice(-19), meta])
        if (op.type === 'rename' && category === op.from) setCategory(op.to)
        if (op.type === 'delete' && category === op.name) {
          setCategory(null)
          setSubcategory(null)
        }
        if (
          op.type === 'rename_sub' &&
          category === op.category &&
          subcategory === op.from
        )
          setSubcategory(op.to)
        if (
          op.type === 'delete_sub' &&
          category === op.category &&
          subcategory === op.name
        )
          setSubcategory(null)
        tell(toastText)
      }
      setSelected([])
      setModal(null)
      return true
    } catch (e) {
      if (e instanceof SyncConflict) setConflict(true)
      report(e)
      return false
    } finally {
      setBusy(false)
    }
  }
  function edit(sample: Sample) {
    setDetail({
      offset: 0,
      total: 1,
      samples: [sample],
      inventory: [{ path: sample.path, source: '', ...media.get(sample.path) }],
    })
    setEditing([sample.path])
    setEditCategory(sample.category)
    setEditSubcategory(sample.subcategory ?? '')
    setEditDecision(sample.decision)
    setModal('edit')
  }
  async function editSelection() {
    if (busy || !selected.length) return
    if (selected.length === 1) {
      const loaded = items.find((s) => s?.path === selected[0])
      if (loaded) return edit(loaded)
      if (!snapshot) return
      setBusy(true)
      try {
        const fetched = await live<CatalogPage>('rows', {
          id: project.id,
          known: snapshot.fingerprint,
          paths: selected,
          offline: !!snapshot.offline,
        })
        setDetail(fetched)
        const sample = fetched.samples[0]
        if (!sample) {
          report(new Error('未找到目标样本，请刷新后重试。'))
          return
        }
        setEditCategory(sample.category)
        setEditSubcategory(sample.subcategory ?? '')
        setEditDecision(sample.decision ?? '')
      } catch (err) {
        report(err)
        return
      } finally {
        setBusy(false)
      }
    } else {
      setDetail(undefined)
      setEditCategory(UNCHANGED_CATEGORY)
      setEditSubcategory('')
      setEditDecision('')
    }
    setEditing(selected)
    setModal('edit')
  }
  // Explicit selections span every matching page. Scrolling cannot alter
  // their membership, and unselected samples need no browser-side record.
  const rangeKey = JSON.stringify([project.id, snapshot?.fingerprint, query])
  const activeRange = useRef(rangeKey)
  activeRange.current = rangeKey
  async function selectRange(ids?: string[]) {
    if (busy) return
    if (!snapshot) {
      setSelected(localItems.map((s) => s.path))
      return
    }
    setBusy(true)
    try {
      const refs = (filter: CatalogQuery) =>
        live<{ path: string }[]>('refs', {
          id: project.id,
          known: snapshot.fingerprint,
          query: filter,
          ids,
        })
      let matched = await refs(query)
      if (activeRange.current !== rangeKey) return
      if (ids && matched.length !== ids.length) {
        matched = await refs(defaultQuery)
        if (activeRange.current !== rangeKey) return
        if (!matched.length || matched.length !== ids.length)
          throw Error('筛选结果已变化，请重新分析。')
        reset()
      }
      setSelected(matched.map((s) => s.path))
      if (ids) {
        if (view === 2) changeView(0)
        if (window.innerWidth < DESKTOP_ASSISTANT_BREAKPOINT) setAssistant(false)
        tell('已选中 ' + matched.length + ' 张匹配样本')
      }
    } catch (error) {
      report(error)
    } finally {
      setBusy(false)
    }
  }
  const props: ViewProps = {
    items,
    loadRange: snapshot ? catalog.loadRange : undefined,
    media,
    categories: meta.categories,
    selected: selection,
    toggle: (s) =>
      setSelected((old) =>
        old.includes(s.path)
          ? old.filter((p) => p !== s.path)
          : [...old, s.path],
      ),
    edit,
    decide: (s, decision) => void save([{ path: s.path, patch: { decision } }]),
  }
  async function download() {
    let data: Meta
    try {
      data = snapshot
        ? validateMeta(
            await live<Meta>('export', {
              id: project.id,
              known: snapshot.fingerprint,
            }),
          )
        : isDemo
          ? { ...meta, samples: meta.samples.map(({ tile, ...rest }) => rest) }
          : meta
    } catch (error) {
      report(error)
      return
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2) + '\n'], {
        type: 'application/json',
      }),
    )
    a.download = 'meta.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    setModal(null)
  }
  const one = detail?.samples[0]
  const info = detail?.inventory[0]
  openRef.current = open
  const canvasToast = (
    <div
      className={'toast' + (message ? ' visible' : '')}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {toastText}
    </div>
  )
  const modalToast = message && (
    <div className="toast visible" role="status">
      {message}
    </div>
  )
  return (
    <div
      className={
        'app' +
        (assistant ? ' with-chat' : '') +
        (!sidebarOpen ? ' rail-collapsed' : '') +
        (navigation ? ' nav-open' : '')
      }
    >
      <input
        hidden
        type="file"
        multiple
        ref={picker}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (files.length)
            void open(reconnect.current ? project : undefined, files)
        }}
      />
      <button
        type="button"
        className="scrim"
        tabIndex={navigation ? 0 : -1}
        aria-hidden={!navigation}
        onClick={() => setNavigation(false)}
        aria-label="收起导航"
      />
      <CategorySidebar
        workspaceMode={workspaceMode}
        documentCount={documents.length}
        projectTitle={project.title}
        status={status}
        category={category}
        subcategory={subcategory}
        meta={meta}
        totalCount={snapshot?.counts?.total ?? all.length}
        byDecision={byDecision}
        byCategory={byCategory}
        bySubcategory={bySubcategory}
        readOnly={readOnly}
        busy={busy}
        workspaces={workspaces}
        currentProjectId={project.id}
        recentBusyId={recentBusyId}
        categorySort={categorySort}
        onChangeCategorySort={handleChangeCategorySort}
        onReorderCategories={(order) =>
          void mutateCategory({ type: 'reorder', order })
        }
        onReorderSubcategories={(cat, order) =>
          void mutateCategory({ type: 'reorder_sub', category: cat, order })
        }
        onSelectDocuments={() => {
          setSelected([])
          setNavigation(false)
          setWorkspaceMode('documents')
          if (snapshot && !snapshot.offline) {
            void refreshDocuments(snapshot.id)
          }
        }}
        onReset={() => {
          void guardDocumentLeave().then((ok) => {
            if (ok) reset()
          })
        }}
        onSelectStatus={(next) => {
          void guardDocumentLeave().then((ok) => {
            if (!ok) return
            setWorkspaceMode('samples')
            setSelected([])
            setNavigation(false)
            setStatus(next)
          })
        }}
        onSelectCategory={(next) => {
          void guardDocumentLeave().then((ok) => {
            if (!ok) return
            setWorkspaceMode('samples')
            setSelected([])
            setNavigation(false)
            setCategory(next)
            setSubcategory(null)
          })
        }}
        onSelectSubcategory={(cat, sub) => {
          void guardDocumentLeave().then((ok) => {
            if (!ok) return
            setWorkspaceMode('samples')
            setSelected([])
            setNavigation(false)
            setCategory(cat)
            setSubcategory(sub)
          })
        }}
        onAddCategory={() => setModal('category')}
        onRenameCategory={(name) => {
          setCategoryTarget(name)
          setModal('rename-category')
        }}
        onDeleteCategory={(name) => {
          setCategoryTarget(name)
          setModal('delete-category')
        }}
        onAddSubcategory={(cat) => {
          setSubCategoryTarget({ category: cat })
          setModal('add-subcategory')
        }}
        onRenameSubcategory={(cat, name) => {
          setSubCategoryTarget({ category: cat, name })
          setModal('rename-subcategory')
        }}
        onDeleteSubcategory={(cat, name) => {
          setSubCategoryTarget({ category: cat, name })
          setModal('delete-subcategory')
        }}
        onOpenProjects={() => setModal('projects')}
        onOpenRecent={(r) => {
          void guardDocumentLeave().then((ok) => {
            if (ok) void open(r)
          })
        }}
        onTogglePinRecent={(r) => void togglePinRecent(r)}
        onRemoveRecent={(r) => void removeRecent(r)}
      />
      <main>
        <WorkspaceHeader
          workspaceMode={workspaceMode}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleNavigation={() => setNavigation(!navigation)}
          heading={heading}
          itemCount={
            workspaceMode === 'documents' ? documents.length : items.length
          }
          view={view}
          onChangeView={changeView}
          syncTitle={syncTitle}
          syncLabel={syncLabel}
          SyncIcon={SyncIcon}
          busy={busy}
          snapshot={snapshot}
          version={version}
          isDemo={isDemo}
          onRefresh={(mode) => {
            void guardDocumentLeave().then((ok) => {
              if (ok) void loadLive(mode)
            })
          }}
          canUndo={!!past.length && !busy && !readOnly}
          onUndo={() => commit([], undefined, undefined, true)}
          onExport={() => setModal('export')}
          onOpenSettings={() => void loadProviders(true, 'appearance')}
          assistantOpen={assistant}
          onToggleAssistant={() => setAssistant(!assistant)}
          tasks={aiTasks}
          activeTaskCount={activeTaskCount}
          reviewTaskCount={reviewTaskCount}
          currentProjectId={project.id}
          onOpenTask={handleOpenTask}
          onCancelTask={(taskId) => {
            void cancelAiTask(taskId)
              .then(() => tell('已请求停止后台任务'))
              .catch(report)
          }}
          onDismissTask={(taskId) => {
            void dismissAiTask(taskId, 'dismissed').catch(report)
          }}
          onClearFinishedTasks={() => {
            void clearFinishedAiTasks().catch(report)
          }}
        />
        <div className="content" ref={contentRef}>
          {workspaceMode === 'documents' ? (
            <DocumentsView
              projectKey={project.id}
              documents={documents}
              documentsError={documentsError}
              onRetryDocuments={() => {
                if (snapshot && !snapshot.offline) void refreshDocuments(snapshot.id)
              }}
              categories={documentCategories}
              loading={documentsLoading}
              selectedPath={selectedDocPath}
              onSelectPath={setSelectedDocPath}
              canLoadFullContent={!!snapshot && !snapshot.offline}
              onLoadFullContent={loadFullDocument}
              loadingContentPath={loadingDocPath}
              canEdit={!readOnly && (!snapshot || snapshot.initialized)}
              isLiveSynced={Boolean(snapshot && snapshot.initialized && !readOnly)}
              providers={providers}
              localStatus={localStatus}
              onOpenAiSettings={() => void loadProviders(true, 'providers')}
              onSaveDocument={handleSaveDocument}
              onUpdateDocumentMeta={handleUpdateDocumentMeta}
              onMutateDocumentCategory={handleMutateDocumentCategory}
              indexTasks={aiTasks.filter(
                (t) =>
                  t.projectId === project.id && t.kind === 'index_update',
              )}
              onStartReferenceIndexUpdate={async (docPath, target) => {
                const task = await handleStartReferenceIndexUpdate(
                  docPath,
                  target,
                )
                void refreshAiTasks()
                return task
              }}
              onCancelTask={cancelAiTask}
              onDismissTask={dismissAiTask}
              onFetchTask={fetchAiTask}
              openDraftRequest={openDraftRequest}
              onConsumeDraftRequest={(seq) =>
                setOpenDraftRequest((curr) => (curr?.seq === seq ? null : curr))
              }
              confirmLeaveRef={confirmLeaveDocRef}
              onConfirm={confirm}
              resolveImageUrl={resolveDocImageUrl}
              searchInputRef={docSearchRef}
              onNotify={tell}
            />
          ) : (
            <>
              <div className="tools">
            <div className="actions filters">
              <SearchField
                className="search"
                inputRef={input}
                placeholder="搜索名称、路径、分类或备注"
                ariaLabel="搜索样本"
                maxLength={2048}
                shortcut="/"
                value={search}
                onChange={(val) => {
                  setSelected([])
                  setSearch(val)
                }}
              />
              <span className="grow" />
              {snapshot && !readOnly && (
                <span className="mobile-sync" role="status">
                  {snapshot.needs_build
                    ? buildLabel
                    : '已同步 · v' + meta.revision}
                </span>
              )}
              <button
                type="button"
                className="btn ghost sm"
                disabled={!items.length || busy}
                onClick={() =>
                  selected.length ? setSelected([]) : void selectRange()
                }
              >
                <SquareCheck size={14} />
                {selected.length ? '取消选择' : '全选'}
              </button>
              <SelectMenu
                className="sort-menu"
                size="sm"
                ariaLabel="排序"
                leadingIcon={<ArrowDownUp size={13} />}
                value={sort}
                options={[
                  { value: 'default', label: '默认排序' },
                  { value: 'name', label: '按名称' },
                  { value: 'category', label: '按分类' },
                  { value: 'reverse', label: '逆序排列' },
                ]}
                onChange={(next) => setSort(next as CatalogQuery['sort'])}
              />
            </div>
            {snapshot &&
              (conflict ||
                syncError ||
                snapshot.offline ||
                !snapshot.initialized ||
                failed) && (
                <div className="notice live-notice" role="status">
                  {conflict || syncError || snapshot.offline ? (
                    <>
                      <span>
                        {conflict
                          ? '项目版本发生变化，请载入最新记录。'
                          : (syncError || snapshot.offline) + ' · 当前只读'}
                      </span>
                      <button disabled={busy} onClick={() => loadLive('refresh')}>
                        重新载入
                      </button>
                    </>
                  ) : !snapshot.initialized ? (
                    <>
                      <span>
                        旧项目只读预览。启用后创建 .studio/meta.json
                        并在后台生成静态页。
                      </span>
                      <button
                        disabled={busy}
                        onClick={() => loadLive('initialize')}
                      >
                        启用同步
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="build-failure">
                        修改已保存，静态页更新失败。
                        {!!build?.retryAt && (
                          <span>
                            计划于 {new Date(build.retryAt).toLocaleTimeString()}{' '}
                            自动重试。
                          </span>
                        )}
                        {(snapshot.buildError || build?.error) && (
                          <Disclosure summary="查看原因">
                            <p>{snapshot.buildError || build?.error}</p>
                          </Disclosure>
                        )}
                      </div>
                      <button
                        disabled={busy || retrying}
                        onClick={() => void retry().catch(report)}
                      >
                        {retrying ? '提交中…' : '立即重试'}
                      </button>
                    </>
                  )}
                </div>
              )}
            {!!snapshot?.warnings?.length && (
              <ProjectWarnings
                key={snapshot.id + snapshot.fingerprint}
                snapshot={snapshot}
              />
            )}
            {disconnected && (
              <div className="notice">
                当前为离线草稿{' '}
                <button
                  onClick={() => {
                    reconnect.current = true
                    picker.current?.click()
                  }}
                >
                  重新连接原图
                </button>
              </div>
            )}
            {snapshot && catalog.error && (
              <div className="notice live-notice" role="alert">
                {catalog.error}
                <button onClick={catalog.retry}>重试</button>
              </div>
            )}
          </div>
          <div key={`${view}:${mount}`}>
            {catalog.loading ? (
              <div className="empty" role="status">
                正在读取样本…
              </div>
            ) : items.length ? (
              <Current {...props} />
            ) : catalog.error ? null : (
              <div className="empty">
                <ImageOff />
                <p>没有匹配的样本</p>
                <button className="btn" onClick={reset}>
                  查看全部样本
                </button>
              </div>
            )}
          </div>
            </>
          )}
        </div>
        {/* Floating Multi-Select Action Island (zero layout shift) */}
        <div
          className={
            'selection-island' +
            (workspaceMode === 'samples' && selected.length ? ' visible' : '')
          }
          role="toolbar"
          aria-label="批量操作"
          aria-hidden={workspaceMode !== 'samples' || !selected.length}
          inert={workspaceMode !== 'samples' || !selected.length || undefined}
        >
          <b>已选 {selected.length} 张</b>
          <span className="island-div" aria-hidden="true" />
          <button
            type="button"
            className="btn sm"
            disabled={busy || !selected.length}
            onClick={editSelection}
          >
            <Tags size={13} />
            批量编辑
          </button>
          <button
            type="button"
            className="btn sm primary"
            disabled={busy || readOnly || !selected.length}
            onClick={() =>
              save(
                selected.map((path) => ({
                  path,
                  patch: { decision: 'accepted' },
                })),
              )
            }
          >
            <Check size={13} />
            采用
          </button>
          {snapshot && (
            <button
              type="button"
              className="btn sm ghost danger"
              disabled={busy || readOnly || !selected.length}
              onClick={() => {
                setDeleteReason('用户从工作台删除')
                setModal('delete')
              }}
            >
              <Trash2 size={13} />
              删除
            </button>
          )}
          <span className="island-div" aria-hidden="true" />
          <button
            type="button"
            className="icon"
            style={{ width: 24, height: 24 }}
            aria-label="取消选择"
            title="取消选择"
            disabled={!selected.length}
            onClick={() => setSelected([])}
          >
            <X size={13} />
          </button>
        </div>
      </main>
      <div
        className={'chat-slot' + (assistant ? ' is-open' : '')}
        aria-hidden={!assistant}
        inert={!assistant || undefined}
      >
        <Assistant
          key={project.id}
          open={assistant}
          onSelect={(ids) => void selectRange(ids)}
          catalog={remoteScope}
          snapshot={snapshot}
          providers={providers}
          localStatus={localStatus}
          localStatusManaged
          backgroundTasks={projectAiTasks}
          onTasksMutated={() => void refreshAiTasks()}
          focusRequest={assistantFocus}
          settings={() => void loadProviders(true, 'providers')}
          approve={(key, changes) => commit(changes, undefined, key)}
          meta={meta}
          scope={scope}
          selected={!!selected.length}
          save={save}
          busy={busy || readOnly}
          close={() => setAssistant(false)}
        />
      </div>
      {settings && (
        <Settings
          state={providers}
          loading={providersLoading}
          initialTab={settingsTab}
          onReloadProviders={() => void loadProviders(false)}
          onChange={(next) => {
            providersSeqRef.current++
            setProviders(next)
          }}
          close={() => setSettings(false)}
        />
      )}
      {!modal && canvasToast}
      {confirmSheet}
      <dialog
        ref={dialog}
        className={modal === 'projects' ? 'projects-dialog' : undefined}
        aria-labelledby={modal ? dialogTitleId : undefined}
        onCancel={(e) => {
          if (busy || initApplying) {
            e.preventDefault()
            return
          }
          setModal(null)
          clearRepairState()
        }}
      >
        {modal && (
          <>
            <div className="sheet-head">
              <h2 id={dialogTitleId}>
                {
                  {
                    projects: '打开项目',
                    category: '新建分类',
                    'rename-category': '重命名分类',
                    'delete-category': '删除分类',
                    'add-subcategory': '新建二级分类',
                    'rename-subcategory': '重命名二级分类',
                    'delete-subcategory': '删除二级分类',
                    edit: one
                      ? '样本详情'
                      : '编辑 ' + editing.length + ' 张样本',
                    export: '导出元数据',
                    delete: '永久删除样本',
                  }[modal]
                }
              </h2>
              <span className="grow" />
              <button
                type="button"
                className="icon"
                aria-label="关闭"
                disabled={busy || initApplying}
                onClick={() => {
                  setModal(null)
                  clearRepairState()
                }}
              >
                <X size={19} />
              </button>
            </div>
            <div className="dialog-body" key={modal}>
            {modal === 'projects' && (
              <ProjectsModal
                workspaces={workspaces}
                currentProjectId={project.id}
                busy={busy}
                recentBusyId={recentBusyId}
                repairTarget={repairTarget}
                repairReport={repairReport}
                providers={providers}
                localStatus={localStatus}
                initTask={activeInitTask}
                initTaskDetail={initTaskDetail}
                initPreviewError={initPreviewError}
                initStarting={initStarting}
                initApplying={initApplying}
                onChooseLocal={() => {
                  void guardDocumentLeave().then((ok) => {
                    if (ok) void loadLive('choose')
                  })
                }}
                onImportDraft={() => {
                  void guardDocumentLeave().then((ok) => {
                    if (!ok) return
                    reconnect.current = false
                    picker.current?.click()
                  })
                }}
                onOpenWorkspace={(r) => {
                  if (r.id === project.id) return setModal(null)
                  void guardDocumentLeave().then((ok) => {
                    if (ok) void open(r)
                  })
                }}
                onTogglePin={(r) => void togglePinRecent(r)}
                onRemove={(r) => void removeRecent(r)}
                onDiagnoseRepair={() => void diagnoseRepair()}
                onApplyRepair={() => void applyRepair()}
                onStartAiInit={(target) => void startWorkspaceInit(target)}
                onApplyAiInit={(taskId, digest) =>
                  void applyWorkspaceInit(taskId, digest)
                }
                onCancelAiInit={(taskId) => {
                  void cancelAiTask(taskId).catch(report)
                }}
                onDismissAiInit={(taskId) => {
                  setInitTaskDetail(null)
                  setInitPreviewError('')
                  void dismissAiTask(taskId, 'dismissed').catch(report)
                }}
                onRetryInitPreview={() => {
                  setInitTaskDetail(null)
                  setInitPreviewError('')
                  setInitPreviewRetry((n) => n + 1)
                }}
                onTemplateInit={() => void runTemplateInit()}
                onOpenAiSettings={() => void loadProviders(true, 'providers')}
                onClearRepair={clearRepairState}
              />
            )}
            <CategoryModals
              modal={modal}
              meta={meta}
              busy={busy}
              categoryTarget={categoryTarget}
              subCategoryTarget={subCategoryTarget}
              byCategory={byCategory}
              bySubcategory={bySubcategory}
              onTell={tell}
              onCommitCategory={(name) => void commit([], name)}
              onCreateSubcategory={(cat, name) => void createSubcategory(cat, name)}
              onMutateCategory={(op) => void mutateCategory(op)}
              onClose={() => setModal(null)}
            />
            <SampleModals
              modal={modal}
              meta={meta}
              project={project}
              snapshot={snapshot}
              media={media}
              busy={busy}
              readOnly={readOnly}
              isDemo={isDemo}
              conflict={conflict}
              one={one}
              info={info}
              editing={editing}
              selected={selected}
              editCategory={editCategory}
              editSubcategory={editSubcategory}
              editDecision={editDecision}
              deleteReason={deleteReason}
              onEditCategoryChange={setEditCategory}
              onEditSubcategoryChange={setEditSubcategory}
              onEditDecisionChange={setEditDecision}
              onDeleteReasonChange={setDeleteReason}
              onSaveSamples={(changes) => void save(changes)}
              onRefreshConflict={() => void loadLive('refresh')}
              onExport={() => void download()}
              onDeleteSelection={(reason) => void deleteSelection(reason)}
              onTell={tell}
              onClose={() => setModal(null)}
            />
            {modalToast}
            </div>
          </>
        )}
      </dialog>
    </div>
  )
}
