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
  applyDocumentCategoryOpInMemory,
  buildDocumentCategoryItems,
  extractMarkdownExcerpt,
  extractMarkdownTitle,
  resolveDocumentRelativePath,
  sortWorkspaceDocuments,
  type DocumentCategoryItem,
  type DocumentCategoryOp,
  type DocumentOrigin,
  type WorkspaceDocument,
} from '../shared/documents'
import { demo, demoDocuments, readFolder } from './browser-library'
import { Art, AssetCode, Dot, ViewProps } from './shared'
import Gallery from './gallery'
import List from './list'
import Review from './review'
import Settings from './settings'
import type { ProviderState } from '../shared/providers'
import type { LocalStatus, Proposal } from '../shared/agent'
import Assistant from './assistant'
import {
  ComboInput,
  Disclosure,
  HoldConfirmButton,
  SearchField,
  SelectMenu,
  useConfirm,
  useSafeDialogDismiss,
} from './components/ui'
import { useCatalog } from './use-catalog'
import { defaultQuery, type CatalogQuery, type CatalogPage } from '../shared/catalog'
import {
  live,
  SyncConflict,
  SyncRepairableError,
  type RepairReport,
  type Snapshot,
} from './sync'
import { mergeBuild, useBuildStatus } from './use-build-status'

type Recent = Omit<Project, 'meta'> & { opened?: number }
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
import {
  CategorySidebar,
  type CategorySortMode,
} from './components/workspace/CategorySidebar'
import {
  DocumentsView,
  type AiIndexTarget,
} from './components/documents/DocumentsView'
import type { DocumentAiProposal } from './components/documents/DocumentEditor'
import { ProjectWarnings } from './components/workspace/ProjectWarnings'
import { WorkspaceHeader } from './components/workspace/WorkspaceHeader'
const example = demo()
const views = [Gallery, List, Review]
const blank: MediaMap = new Map()
function release(media: MediaMap) {
  for (const { url } of media.values()) if (url) URL.revokeObjectURL(url)
}
async function api(action: string, params: object = {}) {
  const res = await fetch('/api/library', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...params }),
  })
  if (!res.ok)
    throw Error(
      res.status === 409
        ? '草稿已在其他窗口更改，请重新打开项目。'
        : '本机数据库不可用，未保存修改。',
    )
  return res.json()
}

export default function Dashboard() {
  const [project, setProject] = useState<Project>(example)
  const [draftMedia, setMedia] = useState<MediaMap>(blank)
  const [workspaceMode, setWorkspaceMode] = useState<'samples' | 'documents'>(
    'samples',
  )
  const [categorySort, setCategorySort] = useState<CategorySortMode>('custom')
  const [documents, setDocuments] = useState<WorkspaceDocument[]>(() =>
    demoDocuments(),
  )
  const [documentCategories, setDocumentCategories] = useState<
    DocumentCategoryItem[]
  >(() => buildDocumentCategoryItems(demoDocuments()))
  const [customDocCategories, setCustomDocCategories] = useState<string[]>([])
  const [localStatus, setLocalStatus] = useState<LocalStatus>()
  const [documentsLoading, setDocumentsLoading] = useState(false)
  const [selectedDocPath, setSelectedDocPath] = useState<string | null>(null)
  const [loadingDocPath, setLoadingDocPath] = useState<string | null>(null)
  const [docImageUrls, setDocImageUrls] = useState<Map<string, string>>(
    () => new Map(),
  )
  const docsRequestRef = useRef(0)
  const docLoadReqRef = useRef(0)
  const activeProjectIdRef = useRef(project.id)
  activeProjectIdRef.current = project.id
  const docSearchRef = useRef<HTMLInputElement>(null)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const { failed, retry, retrying } = useBuildStatus(snapshot, setSnapshot)
  const [syncError, setSyncError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [version, setVersion] = useState(0)
  const [recent, setRecent] = useState<Recent[]>([])
  const [past, setPast] = useState<(Meta | string)[]>([])
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status | null>(null)
  const [category, setCategory] = useState<string | null>(null)
  const [subcategory, setSubcategory] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<CatalogQuery['sort']>('default')
  const [selected, setSelected] = useState<string[]>([])
  const [editing, setEditing] = useState<string[]>([])
  const [editCategory, setEditCategory] = useState('-1')
  const [editSubcategory, setEditSubcategory] = useState('')
  const [detail, setDetail] = useState<CatalogPage>()
  const [modal, setModal] = useState<Modal>(null)
  const [categoryTarget, setCategoryTarget] = useState('')
  const [subCategoryTarget, setSubCategoryTarget] = useState<{
    category: string
    name?: string
  }>({ category: '' })
  const [deleteReason, setDeleteReason] = useState('用户从工作台删除')
  const [repairTarget, setRepairTarget] = useState<{
    repairToken?: string
    repairId?: string
    folder?: string
    error: string
  } | null>(null)
  const [repairReport, setRepairReport] = useState<RepairReport | null>(null)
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
    setProvidersLoading(true)
    try {
      setProviders(
        await live<ProviderState>('providers', { request: { op: 'list' } }),
      )
    } catch (e) {
      if (!show) report(e)
    } finally {
      setProvidersLoading(false)
    }
  }
  const [assistant, setAssistant] = useState(true)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [navigation, setNavigation] = useState(false)
  const [editDecision, setEditDecision] = useState('')
  const [view, setView] = useState(0)
  const [mount, remount] = useState(0)
  const [message, tell] = useState('')
  const [toastText, setToastText] = useState('')
  const [session, setSession] = useState(0)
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
  useEffect(() => {
    let active = true
    const v = Number(new URLSearchParams(location.search).get('v'))
    if ([1, 2, 3].includes(v)) setView(v - 1)
    if (window.innerWidth < 1150) setAssistant(false)
    try {
      const savedSort = localStorage.getItem('framebase:cat-sort')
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
    Promise.all([api('recent'), live<Recent[]>('recent')])
      .then(async ([drafts, linked]) => {
        const list: Recent[] = [...linked, ...drafts]
          .sort((a, b) => (b.opened || 0) - (a.opened || 0))
          .slice(0, 10)
        if (!active) return
        setRecent(list)
        void loadProviders()
        const last = list[0] ?? example
        if (last.id.startsWith('sync:')) {
          const next = await live('open', { id: last.id })
          if (active) adopt(next, true)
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
  useEffect(() => {
    function key(e: KeyboardEvent) {
      const el = e.target as HTMLElement
      if (
        el.matches('input,textarea,select') ||
        el.isContentEditable ||
        document.querySelector('dialog[open]')
      )
        return
      if (e.key === '/') {
        e.preventDefault()
        if (workspaceMode === 'documents') docSearchRef.current?.focus()
        else input.current?.focus()
      }
      if (
        workspaceMode === 'samples' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        if (e.key === '1') changeView(0)
        else if (e.key === '2') changeView(1)
        else if (e.key === '3') changeView(2)
      }
      if (e.key === 'Escape') {
        setNavigation(false)
        setSelected([])
        if (innerWidth < 1150) setAssistant(false)
      }
    }
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
    }
  }, [workspaceMode])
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
      setRepairTarget(null)
      setRepairReport(null)
    },
    Boolean(modal) && !busy,
  )
  useEffect(() => {
    if (message) {
      const timer = setTimeout(() => tell(''), 4200)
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
  useEffect(
    () => () => {
      for (const url of docImageUrls.values()) URL.revokeObjectURL(url)
    },
    [docImageUrls],
  )

  function handleChangeCategorySort(next: CategorySortMode) {
    setCategorySort(next)
    try {
      localStorage.setItem('framebase:cat-sort', next)
    } catch {
      // ignore storage errors
    }
  }

  useEffect(() => {
    if (!snapshot?.initialized) {
      setLocalStatus(undefined)
      return
    }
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
  }, [snapshot?.initialized])

  function applyDocState(next: {
    documents: WorkspaceDocument[]
    categories: DocumentCategoryItem[]
  }) {
    setDocuments(next.documents)
    setDocumentCategories(next.categories)
    setSelectedDocPath((prev) =>
      prev && next.documents.some((d) => d.path === prev)
        ? prev
        : (next.documents[0]?.path ?? null),
    )
  }

  async function refreshDocuments(projectId: string) {
    const reqId = ++docsRequestRef.current
    setDocumentsLoading(true)
    try {
      const res = await live<{
        documents: WorkspaceDocument[]
        categories?: DocumentCategoryItem[]
      }>('documents', {
        id: projectId,
      })
      if (
        docsRequestRef.current !== reqId ||
        activeProjectIdRef.current !== projectId
      )
        return
      const nextDocs = res.documents ?? []
      applyDocState({
        documents: nextDocs,
        categories: res.categories ?? buildDocumentCategoryItems(nextDocs),
      })
    } catch {
      if (
        docsRequestRef.current === reqId &&
        activeProjectIdRef.current === projectId
      ) {
        setDocuments([])
        setDocumentCategories(buildDocumentCategoryItems([]))
      }
    } finally {
      if (docsRequestRef.current === reqId) setDocumentsLoading(false)
    }
  }

  async function handleSaveDocument(
    docPath: string,
    content: string,
    expectedMtimeMs?: number,
  ): Promise<{ ok: true } | { ok: false; conflict?: boolean; message: string }> {
    if (snapshot && snapshot.initialized && !readOnly) {
      try {
        const res = await live<{
          state: {
            documents: WorkspaceDocument[]
            categories: DocumentCategoryItem[]
          }
        }>('saveDocument', {
          id: project.id,
          path: docPath,
          content,
          ...(expectedMtimeMs !== undefined && { expectedMtimeMs }),
        })
        applyDocState(res.state)
        tell('文档已保存')
        return { ok: true }
      } catch (e) {
        return {
          ok: false,
          conflict: e instanceof SyncConflict,
          message: e instanceof Error ? e.message : '保存文档失败。',
        }
      }
    }
    const nextDocs = documents.map((d) =>
      d.path === docPath
        ? {
            ...d,
            content,
            bytes: new TextEncoder().encode(content).byteLength,
            title: extractMarkdownTitle(content, d.path),
            excerpt: extractMarkdownExcerpt(content),
            ...(d.origin === 'index' && { indexStale: false }),
          }
        : d,
    )
    applyDocState({
      documents: nextDocs,
      categories: buildDocumentCategoryItems(nextDocs, customDocCategories),
    })
    tell('已保存到示例预览（连接本机项目可写回磁盘）')
    return { ok: true }
  }

  async function handleUpdateDocumentMeta(
    docPath: string,
    patch: { origin?: DocumentOrigin; category?: string },
  ): Promise<boolean> {
    if (snapshot && snapshot.initialized && !readOnly) {
      try {
        const res = await live<{
          documents: WorkspaceDocument[]
          categories: DocumentCategoryItem[]
        }>('updateDocumentMeta', {
          id: project.id,
          path: docPath,
          ...patch,
        })
        applyDocState(res)
        tell('已更新文档属性')
        return true
      } catch (e) {
        report(e)
        return false
      }
    }
    const nextDocs = sortWorkspaceDocuments(
      documents.map((d) =>
        d.path === docPath
          ? {
              ...d,
              ...(patch.origin !== undefined && { origin: patch.origin }),
              ...(patch.category !== undefined && { category: patch.category }),
            }
          : d,
      ),
    )
    applyDocState({
      documents: nextDocs,
      categories: buildDocumentCategoryItems(nextDocs, customDocCategories),
    })
    tell('已更新文档属性（示例预览）')
    return true
  }

  async function handleMutateDocumentCategory(
    op: DocumentCategoryOp,
  ): Promise<boolean> {
    if (snapshot && snapshot.initialized && !readOnly) {
      try {
        const res = await live<{
          documents: WorkspaceDocument[]
          categories: DocumentCategoryItem[]
        }>('documentCategoryOp', {
          id: project.id,
          op,
        })
        applyDocState(res)
        tell(
          op.type === 'create'
            ? '已新建文档分类'
            : op.type === 'rename'
              ? '已重命名文档分类'
              : '已删除文档分类',
        )
        return true
      } catch (e) {
        report(e)
        return false
      }
    }
    try {
      const next = applyDocumentCategoryOpInMemory(
        documents,
        customDocCategories,
        op,
      )
      setCustomDocCategories(next.customCategories)
      applyDocState({
        documents: next.documents,
        categories: next.categories,
      })
      tell(
        op.type === 'create'
          ? '已新建文档分类（示例预览）'
          : op.type === 'rename'
            ? '已重命名文档分类（示例预览）'
            : '已删除文档分类（示例预览）',
      )
      return true
    } catch (e) {
      report(e)
      return false
    }
  }

  async function handleUpdateReferenceIndex(
    docPath: string,
    target: AiIndexTarget,
    signal: AbortSignal,
  ): Promise<DocumentAiProposal> {
    if (!snapshot?.initialized) {
      throw new Error('请先连接并启用本机项目同步。')
    }
    if (target.kind === 'local') {
      return live<DocumentAiProposal>(
        'updateReferenceIndex',
        {
          id: project.id,
          path: docPath,
          local: {
            engine: target.engine,
            stamp: target.stamp,
            ...(target.model ? { model: target.model } : {}),
            ...(target.effort ? { effort: target.effort } : {}),
            authorized: true,
          },
        },
        signal,
      )
    }
    return live<DocumentAiProposal>(
      'updateReferenceIndex',
      {
        id: project.id,
        path: docPath,
        modelId: target.modelId,
        model: target.model,
        endpoint: target.endpoint,
        verifiedAt: target.verifiedAt,
      },
      signal,
    )
  }

  async function loadFullDocument(docPath: string) {
    if (!snapshot || snapshot.offline) return
    const reqId = ++docLoadReqRef.current
    const targetProjectId = project.id
    setLoadingDocPath(docPath)
    try {
      const full = await live<{
        path: string
        content: string
        bytes: number
        mtimeMs: number
      }>('document', { id: targetProjectId, path: docPath })
      if (
        docLoadReqRef.current !== reqId ||
        activeProjectIdRef.current !== targetProjectId
      )
        return
      setDocuments((list) =>
        list.map((d) =>
          d.path === full.path
            ? {
                ...d,
                content: full.content,
                bytes: full.bytes,
                mtimeMs: full.mtimeMs,
                truncated: false,
              }
            : d,
        ),
      )
    } catch (e) {
      if (
        docLoadReqRef.current === reqId &&
        activeProjectIdRef.current === targetProjectId
      ) {
        report(e)
        throw e
      }
    } finally {
      if (docLoadReqRef.current === reqId) {
        setLoadingDocPath((prev) => (prev === docPath ? null : prev))
      }
    }
  }

  function resolveDocImageUrl(docPath: string, href: string): string | null {
    const resolved = resolveDocumentRelativePath(docPath, href)
    if (!resolved) return null
    if (snapshot) {
      return (
        '/api/projects?' +
        new URLSearchParams({
          project: project.id,
          docImage: resolved,
          v: snapshot.fingerprint,
        })
      )
    }
    return docImageUrls.get(resolved) ?? draftMedia.get(resolved)?.url ?? null
  }

  function remember(p: Recent) {
    const { id, title, folder } = p
    setRecent((list) =>
      [{ id, title, folder }, ...list.filter((r) => r.id !== id)].slice(0, 10),
    )
  }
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
      setRepairTarget(null)
      setRepairReport(null)
      remember(next)
    } else if (next.offline) {
      docsRequestRef.current++
      docLoadReqRef.current++
      setDocumentsLoading(false)
      setLoadingDocPath(null)
      setDocuments([])
      setDocumentCategories(buildDocumentCategoryItems([]))
      setSelectedDocPath(null)
    } else if (workspaceMode === 'documents') {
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
  ) {
    if (busy) return
    setBusy(true)
    try {
      const next = await live(action, { id, known: snapshot?.fingerprint })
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
    } catch (e) {
      if (e instanceof SyncConflict) setConflict(true)
      if (e instanceof SyncRepairableError) {
        setRepairTarget({
          repairToken: e.repairToken,
          repairId: e.repairId,
          folder: e.folder,
          error: e.message,
        })
        setRepairReport(null)
        setModal('projects')
      }
      report(e)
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
  async function open(info?: Recent, files?: File[]) {
    if (busy) return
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
            return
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
      remember(next)
      setPast([])
      reset()
      setModal(null)
      setSession((x) => x + 1)
      setSort('default')
    } catch (e) {
      release(nextMedia)
      for (const url of nextDocImages.values()) URL.revokeObjectURL(url)
      report(e)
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
          for (const [k, v] of Object.entries(meta.subcategories))
            subcategories[k] = [...v]
        }
        const list = (subcategories[parentCategory] ??= [])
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
          ? { ...query, category: op.to, offset: 0 }
          : op.type === 'delete' && category === op.name
            ? { ...query, category: null, subcategory: null, offset: 0 }
            : op.type === 'rename_sub' &&
                category === op.category &&
                subcategory === op.from
              ? { ...query, subcategory: op.to, offset: 0 }
              : op.type === 'delete_sub' &&
                  category === op.category &&
                  subcategory === op.name
                ? { ...query, subcategory: null, offset: 0 }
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
        setEditCategory(sample ? sample.category : '-1')
        setEditSubcategory(sample?.subcategory ?? '')
        setEditDecision(sample?.decision ?? '')
      } catch (err) {
        report(err)
        return
      } finally {
        setBusy(false)
      }
    } else {
      setDetail(undefined)
      setEditCategory('-1')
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
        if (window.innerWidth < 1150) setAssistant(false)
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
  const workspaces = [
    ...recent,
    ...(recent.some((r) => r.id === 'demo') ? [] : [example]),
  ]
  const one = detail?.samples[0]
  const info = detail?.inventory[0]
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
        onReset={reset}
        onSelectStatus={(next) => {
          setWorkspaceMode('samples')
          setSelected([])
          setNavigation(false)
          setStatus(next)
        }}
        onSelectCategory={(next) => {
          setWorkspaceMode('samples')
          setSelected([])
          setNavigation(false)
          setCategory(next)
          setSubcategory(null)
        }}
        onSelectSubcategory={(cat, sub) => {
          setWorkspaceMode('samples')
          setSelected([])
          setNavigation(false)
          setCategory(cat)
          setSubcategory(sub)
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
        onOpenRecent={(r) => open(r)}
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
          onRefresh={(mode) => loadLive(mode)}
          canUndo={!!past.length && !busy && !readOnly}
          onUndo={() => commit([], undefined, undefined, true)}
          onExport={() => setModal('export')}
          onOpenSettings={() => void loadProviders(true, 'appearance')}
          assistantOpen={assistant}
          onToggleAssistant={() => setAssistant(!assistant)}
        />
        <div className="content" ref={contentRef}>
          {workspaceMode === 'documents' ? (
            <DocumentsView
              projectKey={project.id}
              documents={documents}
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
              onUpdateReferenceIndex={handleUpdateReferenceIndex}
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
          <div
            key={JSON.stringify([
              view,
              mount,
              session,
              status,
              category,
              subcategory,
              search,
              sort,
            ])}
          >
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
            disabled={busy || !selected.length}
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
          key={session + '-' + project.id}
          open={assistant}
          onSelect={(ids) => void selectRange(ids)}
          catalog={remoteScope}
          snapshot={snapshot}
          providers={providers}
          localStatus={localStatus}
          localStatusManaged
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
          onChange={setProviders}
          close={() => setSettings(false)}
        />
      )}
      {!modal && canvasToast}
      {confirmSheet}
      <dialog
        ref={dialog}
        aria-labelledby={modal ? dialogTitleId : undefined}
        onCancel={(e) => {
          if (busy) {
            e.preventDefault()
            return
          }
          setModal(null)
          setRepairTarget(null)
          setRepairReport(null)
        }}
      >
        {modal && (
          <div className="dialog-body" key={modal}>
            <div className="actions">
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
                disabled={busy}
                onClick={() => {
                  setModal(null)
                  setRepairTarget(null)
                  setRepairReport(null)
                }}
              >
                <X size={19} />
              </button>
            </div>
            {modal === 'projects' && (
              <>
                <p>
                  选择包含 .studio/project.json
                  的本机目录。连接后直接同步分类、采用状态和备注，并在后台更新静态页。旧项目可先只读预览。
                </p>
                {repairTarget && (
                  <div className="repair-card">
                    <strong>
                      项目校验失败
                      {repairTarget.folder ? `：${repairTarget.folder}` : ''}
                    </strong>
                    <p className="repair-error">{repairTarget.error}</p>
                    {!repairReport && (
                      <div className="repair-actions">
                        <button
                          className="btn primary"
                          disabled={busy}
                          onClick={() => void diagnoseRepair()}
                        >
                          诊断并查看修复方案
                        </button>
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={() => {
                            setRepairTarget(null)
                            setRepairReport(null)
                          }}
                        >
                          取消
                        </button>
                      </div>
                    )}
                    {repairReport && (
                      <>
                        {repairReport.actions.length > 0 && (
                          <>
                            <small className="repair-heading">
                              将执行以下修复（修改前自动备份到 .studio/backups/）：
                            </small>
                            <ul className="repair-list">
                              {repairReport.actions.map((act, i) => (
                                <li key={`${act.code}-${act.file}-${i}`}>
                                  <strong>{act.summary}</strong>
                                  <span>
                                    {act.file} · {act.detail}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                        {repairReport.unfixable.length > 0 && (
                          <div className="repair-unfixable">
                            <small className="repair-heading">
                              以下问题需要手工处理：
                            </small>
                            <ul className="repair-list">
                              {repairReport.unfixable.map((issue, i) => (
                                <li key={`${issue.file}-${i}`}>
                                  <strong>{issue.file}</strong>
                                  <span>{issue.message}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {repairReport.valid &&
                          repairReport.actions.length === 0 && (
                            <p className="repair-error">
                              未发现结构异常，请尝试重新连接该目录。
                            </p>
                          )}
                        <div className="repair-actions">
                          {repairReport.can_apply &&
                            repairReport.actions.length > 0 && (
                              <button
                                className="btn primary"
                                disabled={busy}
                                onClick={() => void applyRepair()}
                              >
                                备份并应用修复
                              </button>
                            )}
                          <button
                            className="btn"
                            disabled={busy}
                            onClick={() => {
                              setRepairTarget(null)
                              setRepairReport(null)
                            }}
                          >
                            取消
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
                <button
                  className="btn primary wide"
                  disabled={busy}
                  onClick={() => loadLive('choose')}
                >
                  <FolderOpen />
                  连接本机项目
                </button>
                <button
                  className="btn wide"
                  disabled={busy}
                  onClick={() => {
                    reconnect.current = false
                    picker.current?.click()
                  }}
                >
                  导入离线草稿（仅存本机）
                </button>
                <h3>最近打开</h3>
                {workspaces.map((r) => (
                  <button
                    className="workspace"
                    key={r.id}
                    disabled={busy}
                    onClick={() =>
                      r.id === project.id ? setModal(null) : open(r)
                    }
                  >
                    <Folder />
                    <span>
                      {r.title}
                      <small>
                        {r.id.startsWith('sync:')
                          ? '同步 · '
                          : r.id === 'demo'
                            ? ''
                            : '草稿 · '}
                        {r.folder}
                      </small>
                    </span>
                    {r.id === project.id && <Check />}
                  </button>
                ))}
              </>
            )}
            {modal === 'category' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const name = String(
                    new FormData(e.currentTarget).get('name'),
                  ).trim()
                  if (
                    !name ||
                    name === uncategorized ||
                    meta.categories.includes(name)
                  )
                    return tell('请填写不重复的分类名')
                  void commit([], name)
                }}
              >
                <label>
                  分类名称
                  <input
                    required
                    name="name"
                    maxLength={28}
                    placeholder="例如：服装设定"
                    data-autofocus
                  />
                </label>
                <button className="btn primary wide" disabled={busy}>
                  创建分类
                </button>
              </form>
            )}
            {modal === 'rename-category' && (
              <form
                key={categoryTarget}
                onSubmit={(e) => {
                  e.preventDefault()
                  const name = String(
                    new FormData(e.currentTarget).get('name'),
                  ).trim()
                  if (
                    !name ||
                    name === uncategorized ||
                    name === categoryTarget ||
                    meta.categories.includes(name)
                  )
                    return tell('请填写不重复且不同于原名的分类名')
                  void mutateCategory({
                    type: 'rename',
                    from: categoryTarget,
                    to: name,
                  })
                }}
              >
                <label>
                  分类名称
                  <input
                    required
                    name="name"
                    maxLength={28}
                    defaultValue={categoryTarget}
                    data-autofocus
                  />
                </label>
                <div className="actions">
                  <span className="grow" />
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => setModal(null)}
                  >
                    取消
                  </button>
                  <button className="btn primary" disabled={busy}>
                    保存名称
                  </button>
                </div>
              </form>
            )}
            {modal === 'delete-category' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void mutateCategory({ type: 'delete', name: categoryTarget })
                }}
              >
                <p>
                  确定删除分类 <strong>「{categoryTarget}」</strong> 吗？该分类下共{' '}
                  <strong>{byCategory.get(categoryTarget) ?? 0}</strong>{' '}
                  张样本将移至「{uncategorized}」，磁盘原图不会被删除，操作支持撤销。
                </p>
                <div className="actions">
                  <span className="grow" />
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    data-autofocus
                    onClick={() => setModal(null)}
                  >
                    取消
                  </button>
                  <button className="btn danger-solid" disabled={busy}>
                    <Trash2 size={15} />
                    确认删除分类
                  </button>
                </div>
              </form>
            )}
            {modal === 'add-subcategory' && (
              <form
                key={subCategoryTarget.category}
                onSubmit={(e) => {
                  e.preventDefault()
                  const name = String(
                    new FormData(e.currentTarget).get('name'),
                  ).trim()
                  const existing =
                    meta.subcategories?.[subCategoryTarget.category] ?? []
                  if (
                    !name ||
                    name === uncategorized ||
                    existing.includes(name)
                  )
                    return tell('请填写不重复的二级分类名')
                  void createSubcategory(subCategoryTarget.category, name)
                }}
              >
                <p>
                  所属分类：<strong>{subCategoryTarget.category}</strong>
                </p>
                <label>
                  二级分类名称
                  <input
                    required
                    name="name"
                    maxLength={28}
                    placeholder="例如：正面站姿"
                    data-autofocus
                  />
                </label>
                <button className="btn primary wide" disabled={busy}>
                  创建二级分类
                </button>
              </form>
            )}
            {modal === 'rename-subcategory' && (
              <form
                key={subCategoryTarget.category + '/' + subCategoryTarget.name}
                onSubmit={(e) => {
                  e.preventDefault()
                  const name = String(
                    new FormData(e.currentTarget).get('name'),
                  ).trim()
                  const existing =
                    meta.subcategories?.[subCategoryTarget.category] ?? []
                  if (
                    !name ||
                    name === uncategorized ||
                    name === subCategoryTarget.name ||
                    existing.includes(name)
                  )
                    return tell('请填写不重复且不同于原名的二级分类名')
                  void mutateCategory({
                    type: 'rename_sub',
                    category: subCategoryTarget.category,
                    from: subCategoryTarget.name ?? '',
                    to: name,
                  })
                }}
              >
                <p>
                  所属分类：<strong>{subCategoryTarget.category}</strong>
                </p>
                <label>
                  二级分类名称
                  <input
                    required
                    name="name"
                    maxLength={28}
                    defaultValue={subCategoryTarget.name}
                    data-autofocus
                  />
                </label>
                <div className="actions">
                  <span className="grow" />
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => setModal(null)}
                  >
                    取消
                  </button>
                  <button className="btn primary" disabled={busy}>
                    保存名称
                  </button>
                </div>
              </form>
            )}
            {modal === 'delete-subcategory' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void mutateCategory({
                    type: 'delete_sub',
                    category: subCategoryTarget.category,
                    name: subCategoryTarget.name ?? '',
                  })
                }}
              >
                <p>
                  确定删除二级分类{' '}
                  <strong>
                    「{subCategoryTarget.category} / {subCategoryTarget.name}」
                  </strong>{' '}
                  吗？该二级分类下共{' '}
                  <strong>
                    {bySubcategory
                      .get(subCategoryTarget.category)
                      ?.get(subCategoryTarget.name ?? '') ?? 0}
                  </strong>{' '}
                  张样本将保留在「{subCategoryTarget.category}」下并清空二级分类，操作支持撤销。
                </p>
                <div className="actions">
                  <span className="grow" />
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    data-autofocus
                    onClick={() => setModal(null)}
                  >
                    取消
                  </button>
                  <button className="btn danger-solid" disabled={busy}>
                    <Trash2 size={15} />
                    确认删除二级分类
                  </button>
                </div>
              </form>
            )}
            {modal === 'edit' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const data = new FormData(e.currentTarget)
                  const patch: Patch = {}
                  if (editCategory !== '-1') patch.category = editCategory
                  const nextSub =
                    editCategory && editCategory !== '-1'
                      ? editSubcategory.trim()
                      : ''
                  if (data.get('decision'))
                    patch.decision = data.get('decision') as Status
                  if (one) {
                    const note = String(data.get('note'))
                    if (note !== one.note) patch.note = note
                    if (patch.category === one.category) delete patch.category
                    if (patch.decision === one.decision) delete patch.decision
                    if (nextSub !== (one.subcategory ?? ''))
                      patch.subcategory = nextSub
                  } else if (editCategory && editCategory !== '-1' && nextSub) {
                    patch.subcategory = nextSub
                  }
                  if (!Object.keys(patch).length) {
                    if (one) setModal(null)
                    tell(one ? '未发生修改' : '请选择要修改的字段')
                    return
                  }
                  void save(editing.map((path) => ({ path, patch })))
                }}
              >
                {one && (
                  <>
                    <Art
                      sample={one}
                      media={
                        info && snapshot ? new Map([[one.path, info]]) : media
                      }
                    />
                    <strong>{one.title}</strong>
                    {one.review_required && <p>原图内容已变化，请重新审核。</p>}
                    <small>
                      <AssetCode
                        sample={one}
                        media={
                          info && snapshot ? new Map([[one.path, info]]) : media
                        }
                      />
                      {one.path}
                    </small>
                    <Disclosure summary="来源与提示词">
                      <p>
                        {info?.source || (isDemo ? '示例项目' : '未连接原图')} ·{' '}
                        {info?.model || '模型未记录'}
                      </p>
                      <p>{info?.prompt || '未记录提示词'}</p>
                    </Disclosure>
                  </>
                )}
                <div className="fields">
                  <div className="form-field">
                    <label>样本分类</label>
                    <SelectMenu
                      name="category"
                      ariaLabel="样本分类"
                      fullWidth
                      align="left"
                      value={editCategory}
                      options={[
                        ...(!one ? [{ value: '-1', label: '保持不变' }] : []),
                        ...[...meta.categories, ''].map((c) => ({
                          value: c,
                          label: c || uncategorized,
                        })),
                      ]}
                      onChange={(next) => {
                        setEditCategory(next)
                        if (!next || next === '-1') setEditSubcategory('')
                        else if (
                          one &&
                          next !== one.category &&
                          editSubcategory === (one.subcategory ?? '')
                        )
                          setEditSubcategory('')
                      }}
                    />
                  </div>
                  <div className="form-field">
                    <label>采用状态</label>
                    <SelectMenu
                      name="decision"
                      ariaLabel="采用状态"
                      fullWidth
                      align="right"
                      value={editDecision}
                      options={[
                        ...(!one ? [{ value: '', label: '保持不变' }] : []),
                        ...states.map((s) => ({
                          value: s,
                          label: labels[s],
                        })),
                      ]}
                      onChange={setEditDecision}
                    />
                  </div>
                </div>
                <div className="form-field">
                  <label>二级分类（可选）</label>
                  <ComboInput
                    name="subcategory"
                    ariaLabel="二级分类"
                    maxLength={28}
                    disabled={!editCategory || editCategory === '-1'}
                    value={editSubcategory}
                    onChange={setEditSubcategory}
                    suggestions={
                      editCategory && editCategory !== '-1'
                        ? (meta.subcategories?.[editCategory] ?? [])
                        : []
                    }
                    placeholder={
                      !editCategory || editCategory === '-1'
                        ? '请先选择一级分类'
                        : '输入或选择二级分类…'
                    }
                  />
                </div>
                {one && (
                  <label>
                    备注
                    <textarea
                      className="ui-textarea"
                      name="note"
                      defaultValue={one.note}
                      placeholder="记录筛选理由…"
                    />
                  </label>
                )}
                {conflict && (
                  <div className="notice live-notice">
                    项目已变化，修改未提交。请先复制需要保留的内容。
                    <button type="button" onClick={() => loadLive('refresh')}>
                      放弃编辑并载入
                    </button>
                  </div>
                )}
                <button
                  className="btn primary wide"
                  disabled={busy || readOnly}
                >
                  {readOnly
                    ? '当前只读'
                    : snapshot
                      ? '保存并同步'
                      : '保存到本机草稿'}
                </button>
              </form>
            )}
            {modal === 'export' && (
              <>
                <p>
                  将「{project.title}」的{' '}
                  {snapshot?.recordCount ?? meta.samples.length}{' '}
                  条样本记录、分类、采用状态与备注下载为 meta.json。
                </p>
                <p>
                  {snapshot
                    ? '下载当前记录的副本，不改动项目。'
                    : '离线草稿不会写回目录。如需双向同步，请连接本机项目。'}
                </p>
                <button className="btn primary wide" onClick={download}>
                  <Download />
                  下载 meta.json
                </button>
              </>
            )}
            {modal === 'delete' && (
              <form onSubmit={(e) => e.preventDefault()}>
                <p>
                  将永久删除以下 <strong>{selected.length}</strong> 张原图文件。
                  此操作无法通过撤销恢复，删除记录将写入{' '}
                  <code>.studio/delete-audit.json</code>。
                </p>
                <ul className="delete-list">
                  {selected.slice(0, 8).map((path) => (
                    <li key={path}>{path}</li>
                  ))}
                  {selected.length > 8 && (
                    <li>…及其他 {selected.length - 8} 张文件</li>
                  )}
                </ul>
                <label>
                  删除原因
                  <input
                    value={deleteReason}
                    onChange={(e) => setDeleteReason(e.target.value)}
                    required
                    maxLength={300}
                    placeholder="填写删除原因"
                  />
                </label>
                <div className="actions">
                  <span className="grow" />
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    data-autofocus
                    onClick={() => setModal(null)}
                  >
                    取消
                  </button>
                  <HoldConfirmButton
                    disabled={busy || !deleteReason.trim()}
                    holdingLabel="按住确认删除…"
                    onConfirm={() => void deleteSelection(deleteReason)}
                  >
                    <Trash2 size={15} />
                    按住永久删除
                  </HoldConfirmButton>
                </div>
              </form>
            )}
            {modalToast}
          </div>
        )}
      </dialog>
    </div>
  )
}
