import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  FileText,
  Folder,
  FolderOpen,
  GripVertical,
  Images,
  MoreHorizontal,
  PencilLine,
  Pin,
  PinOff,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { labels, uncategorized, type Meta, type Status } from '../../../shared/library'
import { formatFolderLeaf, type RecentWorkspace } from '../../../shared/recent'
import { Dot } from '../../shared'

export type { RecentWorkspace } from '../../../shared/recent'

export type CategorySortMode = 'custom' | 'name' | 'count'

const SORT_LABELS: Record<CategorySortMode, string> = {
  custom: '自定义顺序',
  name: '按名称排序',
  count: '按样本数排序',
}

type DragItem =
  | { kind: 'cat'; name: string }
  | { kind: 'sub'; category: string; name: string }

type DropTarget =
  | { kind: 'cat'; name: string; pos: 'before' | 'after' }
  | { kind: 'sub'; category: string; name: string; pos: 'before' | 'after' }

function moveItem(
  list: string[],
  fromName: string,
  toName: string,
  pos: 'before' | 'after',
): string[] {
  if (fromName === toName) return list
  const fromIdx = list.indexOf(fromName)
  if (fromIdx < 0) return list
  const next = list.filter((item) => item !== fromName)
  const targetIdx = next.indexOf(toName)
  if (targetIdx < 0) return list
  next.splice(pos === 'before' ? targetIdx : targetIdx + 1, 0, fromName)
  return next
}

function stepItem(list: string[], name: string, delta: -1 | 1): string[] {
  const idx = list.indexOf(name)
  const target = idx + delta
  if (idx < 0 || target < 0 || target >= list.length) return list
  const next = [...list]
  ;[next[idx], next[target]] = [next[target], next[idx]]
  return next
}

function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

export function CategorySidebar({
  workspaceMode,
  documentCount,
  projectTitle,
  status,
  category,
  subcategory,
  meta,
  totalCount,
  byDecision,
  byCategory,
  bySubcategory,
  readOnly,
  busy = false,
  workspaces,
  currentProjectId,
  recentBusyId = null,
  categorySort,
  onChangeCategorySort,
  onReorderCategories,
  onReorderSubcategories,
  onSelectDocuments,
  onReset,
  onSelectStatus,
  onSelectCategory,
  onSelectSubcategory,
  onAddCategory,
  onRenameCategory,
  onDeleteCategory,
  onAddSubcategory,
  onRenameSubcategory,
  onDeleteSubcategory,
  onOpenProjects,
  onOpenRecent,
  onTogglePinRecent,
  onRemoveRecent,
}: {
  workspaceMode: 'samples' | 'documents'
  documentCount: number
  projectTitle: string
  status: Status | null
  category: string | null
  subcategory: string | null
  meta: Meta
  totalCount: number
  byDecision: Record<Status, number>
  byCategory: Map<string, number>
  bySubcategory: Map<string, Map<string, number>>
  readOnly: boolean
  busy?: boolean
  workspaces: RecentWorkspace[]
  currentProjectId: string
  recentBusyId?: string | null
  categorySort: CategorySortMode
  onChangeCategorySort: (next: CategorySortMode) => void
  onReorderCategories: (order: string[]) => void
  onReorderSubcategories: (cat: string, order: string[]) => void
  onSelectDocuments: () => void
  onReset: () => void
  onSelectStatus: (next: Status | null) => void
  onSelectCategory: (next: string | null) => void
  onSelectSubcategory: (cat: string, sub: string | null) => void
  onAddCategory: () => void
  onRenameCategory: (name: string) => void
  onDeleteCategory: (name: string) => void
  onAddSubcategory: (cat: string) => void
  onRenameSubcategory: (cat: string, name: string) => void
  onDeleteSubcategory: (cat: string, name: string) => void
  onOpenProjects: () => void
  onOpenRecent: (recent: RecentWorkspace) => void
  onTogglePinRecent: (recent: RecentWorkspace) => void
  onRemoveRecent: (recent: RecentWorkspace) => void
}) {
  const [sortMenuOpen, setSortMenuOpen] = useState(false)
  const [openMenu, setOpenMenu] = useState<{ key: string; up: boolean } | null>(
    null,
  )
  const railInnerRef = useRef<HTMLDivElement>(null)
  const sortWrapRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<DragItem | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)

  useEffect(() => {
    if (!sortMenuOpen && !openMenu) return
    function onDocClick(e: MouseEvent) {
      const target = e.target as Element | null
      if (sortMenuOpen && !sortWrapRef.current?.contains(target)) {
        setSortMenuOpen(false)
      }
      if (openMenu && !target?.closest('.cat-action-wrap')) {
        setOpenMenu(null)
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setSortMenuOpen(false)
        setOpenMenu(null)
      }
    }
    function onScroll() {
      setOpenMenu(null)
      setSortMenuOpen(false)
    }
    const scroller = railInnerRef.current
    document.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown', onKey)
    scroller?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      window.removeEventListener('keydown', onKey)
      scroller?.removeEventListener('scroll', onScroll)
    }
  }, [sortMenuOpen, openMenu])

  function toggleActionMenu(key: string, buttonEl: HTMLButtonElement) {
    setSortMenuOpen(false)
    setOpenMenu((prev) => {
      if (prev?.key === key) return null
      const btnRect = buttonEl.getBoundingClientRect()
      const containerRect = railInnerRef.current?.getBoundingClientRect()
      const spaceBelow = (containerRect?.bottom ?? window.innerHeight) - btnRect.bottom
      return { key, up: spaceBelow < 140 }
    })
  }

  const collator = useMemo(() => new Intl.Collator('zh-CN'), [])

  const displayedCategories = useMemo(() => {
    const list = [...meta.categories]
    if (categorySort === 'name') {
      list.sort((a, b) => collator.compare(a, b))
    } else if (categorySort === 'count') {
      list.sort(
        (a, b) =>
          (byCategory.get(b) ?? 0) - (byCategory.get(a) ?? 0) ||
          collator.compare(a, b),
      )
    }
    return list
  }, [meta.categories, categorySort, byCategory, collator])

  const canApplyOrder =
    categorySort !== 'custom' &&
    !readOnly &&
    !busy &&
    meta.categories.length > 1 &&
    !sameOrder(displayedCategories, meta.categories)

  const canReorder = categorySort === 'custom' && !readOnly

  function getDisplayedSubs(cat: string): string[] {
    const list = [...(meta.subcategories?.[cat] ?? [])]
    if (categorySort === 'name') {
      list.sort((a, b) => collator.compare(a, b))
    } else if (categorySort === 'count') {
      const subCounts = bySubcategory.get(cat)
      list.sort(
        (a, b) =>
          (subCounts?.get(b) ?? 0) - (subCounts?.get(a) ?? 0) ||
          collator.compare(a, b),
      )
    }
    return list
  }

  function clearDrag() {
    setDrag(null)
    setDropTarget(null)
  }

  return (
    <aside className="rail" aria-label="项目与分类导航">
      <div className="rail-inner" ref={railInnerRef}>
        <div className="brand">
          <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
            <path fill="#a99bff" d="M2 10 15 3l14 7v6l-14-7L2 16z" />
            <path fill="#7b61f2" d="M2 17 15 10l14 7v6l-14-7-13 7z" />
            <path fill="#5b46e8" d="M2 24 15 17l14 7-14 7z" />
          </svg>
          <span>Framebase</span>
        </div>
        <button
          type="button"
          className="project-pill"
          title="切换或打开项目"
          onClick={onOpenProjects}
        >
          <FolderOpen size={15} />
          <span>{projectTitle}</span>
          <ChevronDown size={13} />
        </button>
        <section>
          <h3>样本库</h3>
          {([null, 'accepted', 'pending', 'rejected'] as const).map((key, i) => {
            const Icon = [Images, CircleCheck, CircleDashed, CircleMinus][i]
            return (
              <button
                key={i}
                className={
                  'navitem ' +
                  (workspaceMode === 'samples' &&
                  status === key &&
                  (key || category === null)
                    ? 'active'
                    : '')
                }
                onClick={() => {
                  if (!key) return onReset()
                  onSelectStatus(key === status ? null : key)
                }}
              >
                <Icon size={17} />
                {key ? labels[key] : '全部样本'}
                <small>{key ? byDecision[key] : totalCount}</small>
              </button>
            )
          })}
          <button
            type="button"
            className={
              'navitem docs-navitem ' +
              (workspaceMode === 'documents' ? 'active' : '')
            }
            onClick={onSelectDocuments}
          >
            <FileText size={17} />
            <span>设定资料</span>
            <small>{documentCount}</small>
          </button>
        </section>
        <section className="catnav">
          <h3 className="catnav-head">
            <span>样本分类</span>
            <span className="catnav-tools">
              <span className="cat-sort-wrap" ref={sortWrapRef}>
                <button
                  type="button"
                  className={
                    'icon cat-sort-btn' +
                    (categorySort !== 'custom' ? ' lit' : '')
                  }
                  aria-label="分类排序方式"
                  aria-haspopup="menu"
                  aria-expanded={sortMenuOpen}
                  title={`排序：${SORT_LABELS[categorySort]}`}
                  onClick={() => {
                    setOpenMenu(null)
                    setSortMenuOpen((v) => !v)
                  }}
                >
                  <ArrowUpDown size={14} />
                </button>
                {sortMenuOpen && (
                  <div className="cat-sort-menu" role="menu">
                    {(['custom', 'name', 'count'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        role="menuitemradio"
                        aria-checked={categorySort === mode}
                        className={
                          'ui-menu-option' +
                          (categorySort === mode ? ' selected' : '')
                        }
                        onClick={() => {
                          onChangeCategorySort(mode)
                          setSortMenuOpen(false)
                        }}
                      >
                        <span>{SORT_LABELS[mode]}</span>
                        {categorySort === mode && (
                          <Check size={13} className="ui-menu-check" />
                        )}
                      </button>
                    ))}
                    {canApplyOrder && (
                      <div className="ui-menu-foot">
                        <button
                          type="button"
                          role="menuitem"
                          className="ui-menu-option action"
                          onClick={() => {
                            onReorderCategories(displayedCategories)
                            onChangeCategorySort('custom')
                            setSortMenuOpen(false)
                          }}
                        >
                          <span>应用为自定义顺序</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </span>
              <button
                className="icon"
                aria-label="新建分类"
                disabled={readOnly || busy}
                onClick={onAddCategory}
              >
                <Plus size={16} />
              </button>
            </span>
          </h3>
          {[...displayedCategories, ''].map((c) => {
            if (!c) {
              return (
                <button
                  key="__uncategorized__"
                  className={
                    'navitem ' +
                    (workspaceMode === 'samples' && category === c
                      ? 'active'
                      : '')
                  }
                  onClick={() => onSelectCategory(c === category ? null : c)}
                >
                  <Dot index={-1} />
                  <span>{uncategorized}</span>
                  <small>{byCategory.get(c) ?? 0}</small>
                </button>
              )
            }
            const dotIndex = meta.categories.indexOf(c)
            const catIdx = meta.categories.indexOf(c)
            const canDragCat =
              canReorder && !busy && meta.categories.length > 1
            const isDraggingCat = drag?.kind === 'cat' && drag.name === c
            const catDropPos =
              dropTarget?.kind === 'cat' && dropTarget.name === c
                ? dropTarget.pos
                : undefined
            const catMenuKey = `cat:${c}`
            const catMenuOpen = openMenu?.key === catMenuKey
            const subs = getDisplayedSubs(c)
            const rawSubs = meta.subcategories?.[c] ?? []
            const subCounts = bySubcategory.get(c)
            const showSubs =
              subs.length > 0 || (workspaceMode === 'samples' && category === c)
            return (
              <div
                key={c}
                className={'catgroup' + (isDraggingCat ? ' is-dragging' : '')}
                data-drop={catDropPos}
                draggable={canDragCat}
                onDragStart={
                  canDragCat
                    ? (e) => {
                        e.dataTransfer.effectAllowed = 'move'
                        e.dataTransfer.setData('text/plain', c)
                        setOpenMenu(null)
                        setDrag({ kind: 'cat', name: c })
                      }
                    : undefined
                }
                onDragOver={
                  canDragCat
                    ? (e) => {
                        if (!drag || drag.kind !== 'cat' || drag.name === c)
                          return
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'move'
                        const rect = e.currentTarget.getBoundingClientRect()
                        const pos =
                          e.clientY < rect.top + rect.height / 2
                            ? 'before'
                            : 'after'
                        if (
                          dropTarget?.kind !== 'cat' ||
                          dropTarget.name !== c ||
                          dropTarget.pos !== pos
                        ) {
                          setDropTarget({ kind: 'cat', name: c, pos })
                        }
                      }
                    : undefined
                }
                onDragLeave={
                  canDragCat
                    ? (e) => {
                        if (
                          !e.currentTarget.contains(e.relatedTarget as Node) &&
                          dropTarget?.kind === 'cat' &&
                          dropTarget.name === c
                        ) {
                          setDropTarget(null)
                        }
                      }
                    : undefined
                }
                onDrop={
                  canDragCat
                    ? (e) => {
                        if (!drag || drag.kind !== 'cat') return
                        e.preventDefault()
                        const rect = e.currentTarget.getBoundingClientRect()
                        const pos =
                          e.clientY < rect.top + rect.height / 2
                            ? 'before'
                            : 'after'
                        const nextOrder = moveItem(
                          meta.categories,
                          drag.name,
                          c,
                          pos,
                        )
                        clearDrag()
                        if (!sameOrder(nextOrder, meta.categories)) {
                          onReorderCategories(nextOrder)
                        }
                      }
                    : undefined
                }
                onDragEnd={canDragCat ? clearDrag : undefined}
              >
                <div
                  className={
                    'catitem' +
                    (workspaceMode === 'samples' &&
                    category === c &&
                    subcategory === null
                      ? ' active'
                      : '') +
                    (catMenuOpen ? ' menu-open' : '')
                  }
                >
                  {canReorder && meta.categories.length > 1 && (
                    <span
                      className="cat-drag-handle"
                      aria-hidden="true"
                      title="拖动调整顺序"
                    >
                      <GripVertical size={11} />
                    </span>
                  )}
                  <button
                    className={
                      'navitem ' +
                      (workspaceMode === 'samples' &&
                      category === c &&
                      subcategory === null
                        ? 'active'
                        : '')
                    }
                    title={c}
                    onClick={() =>
                      onSelectCategory(
                        workspaceMode === 'samples' &&
                          c === category &&
                          subcategory === null
                          ? null
                          : c,
                      )
                    }
                  >
                    <Dot index={dotIndex} />
                    <span>{c}</span>
                    <small>{byCategory.get(c) ?? 0}</small>
                  </button>
                  {!readOnly && (
                    <div className="catacts">
                      {canReorder && meta.categories.length > 1 && (
                        <>
                          <button
                            type="button"
                            className="icon"
                            disabled={busy || catIdx <= 0}
                            aria-label={'上移分类 ' + c}
                            title="上移"
                            onClick={(e) => {
                              e.stopPropagation()
                              onReorderCategories(
                                stepItem(meta.categories, c, -1),
                              )
                            }}
                          >
                            <ChevronUp size={12} />
                          </button>
                          <button
                            type="button"
                            className="icon"
                            disabled={
                              busy || catIdx >= meta.categories.length - 1
                            }
                            aria-label={'下移分类 ' + c}
                            title="下移"
                            onClick={(e) => {
                              e.stopPropagation()
                              onReorderCategories(
                                stepItem(meta.categories, c, 1),
                              )
                            }}
                          >
                            <ChevronDown size={12} />
                          </button>
                        </>
                      )}
                      <span className="cat-action-wrap">
                        <button
                          type="button"
                          className={'icon' + (catMenuOpen ? ' lit' : '')}
                          disabled={busy}
                          aria-label={'更多操作 ' + c}
                          aria-haspopup="menu"
                          aria-expanded={catMenuOpen}
                          title="更多操作"
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleActionMenu(catMenuKey, e.currentTarget)
                          }}
                        >
                          <MoreHorizontal size={13} />
                        </button>
                        {catMenuOpen && (
                          <div
                            className={
                              'cat-action-menu' + (openMenu.up ? ' up' : '')
                            }
                            role="menu"
                          >
                            <button
                              type="button"
                              role="menuitem"
                              className="ui-menu-option"
                              onClick={(e) => {
                                e.stopPropagation()
                                setOpenMenu(null)
                                onAddSubcategory(c)
                              }}
                            >
                              <span className="ui-menu-option-main">
                                <Plus size={13} />
                                <span>新建二级分类</span>
                              </span>
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="ui-menu-option"
                              onClick={(e) => {
                                e.stopPropagation()
                                setOpenMenu(null)
                                onRenameCategory(c)
                              }}
                            >
                              <span className="ui-menu-option-main">
                                <PencilLine size={13} />
                                <span>重命名分类</span>
                              </span>
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="ui-menu-option danger"
                              onClick={(e) => {
                                e.stopPropagation()
                                setOpenMenu(null)
                                onDeleteCategory(c)
                              }}
                            >
                              <span className="ui-menu-option-main">
                                <Trash2 size={13} />
                                <span>删除分类</span>
                              </span>
                            </button>
                          </div>
                        )}
                      </span>
                    </div>
                  )}
                </div>
                {showSubs && (
                  <ul className="subcat-list">
                    {subs.map((sub) => {
                      const active =
                        workspaceMode === 'samples' &&
                        category === c &&
                        subcategory === sub
                      const subIdx = rawSubs.indexOf(sub)
                      const canDragSub =
                        canReorder && !busy && rawSubs.length > 1
                      const isDraggingSub =
                        drag?.kind === 'sub' &&
                        drag.category === c &&
                        drag.name === sub
                      const subDropPos =
                        dropTarget?.kind === 'sub' &&
                        dropTarget.category === c &&
                        dropTarget.name === sub
                          ? dropTarget.pos
                          : undefined
                      const subMenuKey = `sub:${c}:${sub}`
                      const subMenuOpen = openMenu?.key === subMenuKey
                      return (
                        <li
                          key={sub}
                          className={
                            'subcat-item' +
                            (active ? ' active' : '') +
                            (isDraggingSub ? ' is-dragging' : '') +
                            (subMenuOpen ? ' menu-open' : '')
                          }
                          data-drop={subDropPos}
                          draggable={canDragSub}
                          onDragStart={
                            canDragSub
                              ? (e) => {
                                  e.stopPropagation()
                                  e.dataTransfer.effectAllowed = 'move'
                                  e.dataTransfer.setData('text/plain', sub)
                                  setOpenMenu(null)
                                  setDrag({ kind: 'sub', category: c, name: sub })
                                }
                              : undefined
                          }
                          onDragOver={
                            canDragSub
                              ? (e) => {
                                  if (
                                    !drag ||
                                    drag.kind !== 'sub' ||
                                    drag.category !== c ||
                                    drag.name === sub
                                  )
                                    return
                                  e.preventDefault()
                                  e.stopPropagation()
                                  e.dataTransfer.dropEffect = 'move'
                                  const rect =
                                    e.currentTarget.getBoundingClientRect()
                                  const pos =
                                    e.clientY < rect.top + rect.height / 2
                                      ? 'before'
                                      : 'after'
                                  if (
                                    dropTarget?.kind !== 'sub' ||
                                    dropTarget.category !== c ||
                                    dropTarget.name !== sub ||
                                    dropTarget.pos !== pos
                                  ) {
                                    setDropTarget({
                                      kind: 'sub',
                                      category: c,
                                      name: sub,
                                      pos,
                                    })
                                  }
                                }
                              : undefined
                          }
                          onDragLeave={
                            canDragSub
                              ? (e) => {
                                  if (
                                    !e.currentTarget.contains(
                                      e.relatedTarget as Node,
                                    ) &&
                                    dropTarget?.kind === 'sub' &&
                                    dropTarget.category === c &&
                                    dropTarget.name === sub
                                  ) {
                                    setDropTarget(null)
                                  }
                                }
                              : undefined
                          }
                          onDrop={
                            canDragSub
                              ? (e) => {
                                  if (
                                    !drag ||
                                    drag.kind !== 'sub' ||
                                    drag.category !== c
                                  )
                                    return
                                  e.preventDefault()
                                  e.stopPropagation()
                                  const rect =
                                    e.currentTarget.getBoundingClientRect()
                                  const pos =
                                    e.clientY < rect.top + rect.height / 2
                                      ? 'before'
                                      : 'after'
                                  const nextOrder = moveItem(
                                    rawSubs,
                                    drag.name,
                                    sub,
                                    pos,
                                  )
                                  clearDrag()
                                  if (!sameOrder(nextOrder, rawSubs)) {
                                    onReorderSubcategories(c, nextOrder)
                                  }
                                }
                              : undefined
                          }
                          onDragEnd={
                            canDragSub
                              ? (e) => {
                                  e.stopPropagation()
                                  clearDrag()
                                }
                              : undefined
                          }
                        >
                          <button
                            type="button"
                            className={'navitem' + (active ? ' active' : '')}
                            title={sub}
                            onClick={() =>
                              onSelectSubcategory(c, active ? null : sub)
                            }
                          >
                            <span>{sub}</span>
                            <small>{subCounts?.get(sub) ?? 0}</small>
                          </button>
                          {!readOnly && (
                            <div className="subcat-actions">
                              {canReorder && rawSubs.length > 1 && (
                                <>
                                  <button
                                    type="button"
                                    className="icon"
                                    disabled={busy || subIdx <= 0}
                                    aria-label={
                                      '上移二级分类 ' + c + ' / ' + sub
                                    }
                                    title="上移"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      onReorderSubcategories(
                                        c,
                                        stepItem(rawSubs, sub, -1),
                                      )
                                    }}
                                  >
                                    <ChevronUp size={11} />
                                  </button>
                                  <button
                                    type="button"
                                    className="icon"
                                    disabled={
                                      busy || subIdx >= rawSubs.length - 1
                                    }
                                    aria-label={
                                      '下移二级分类 ' + c + ' / ' + sub
                                    }
                                    title="下移"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      onReorderSubcategories(
                                        c,
                                        stepItem(rawSubs, sub, 1),
                                      )
                                    }}
                                  >
                                    <ChevronDown size={11} />
                                  </button>
                                </>
                              )}
                              <span className="cat-action-wrap">
                                <button
                                  type="button"
                                  className={
                                    'icon' + (subMenuOpen ? ' lit' : '')
                                  }
                                  disabled={busy}
                                  aria-label={
                                    '更多操作 ' + c + ' / ' + sub
                                  }
                                  aria-haspopup="menu"
                                  aria-expanded={subMenuOpen}
                                  title="更多操作"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    toggleActionMenu(
                                      subMenuKey,
                                      e.currentTarget,
                                    )
                                  }}
                                >
                                  <MoreHorizontal size={12} />
                                </button>
                                {subMenuOpen && (
                                  <div
                                    className={
                                      'cat-action-menu' +
                                      (openMenu.up ? ' up' : '')
                                    }
                                    role="menu"
                                  >
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="ui-menu-option"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        setOpenMenu(null)
                                        onRenameSubcategory(c, sub)
                                      }}
                                    >
                                      <span className="ui-menu-option-main">
                                        <PencilLine size={13} />
                                        <span>重命名二级分类</span>
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="ui-menu-option danger"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        setOpenMenu(null)
                                        onDeleteSubcategory(c, sub)
                                      }}
                                    >
                                      <span className="ui-menu-option-main">
                                        <Trash2 size={13} />
                                        <span>删除二级分类</span>
                                      </span>
                                    </button>
                                  </div>
                                )}
                              </span>
                            </div>
                          )}
                        </li>
                      )
                    })}
                    {!readOnly &&
                      workspaceMode === 'samples' &&
                      category === c && (
                        <li className="subcat-add">
                          <button
                            type="button"
                            onClick={() => onAddSubcategory(c)}
                          >
                            <Plus size={12} />
                            <span>二级分类</span>
                          </button>
                        </li>
                      )}
                  </ul>
                )}
              </div>
            )
          })}
        </section>
        <section className="recent">
          {(() => {
            const pinnedWorkspaces = workspaces
              .filter((r) => r.pinned)
              .slice(0, 6)
            const unpinnedCap = Math.max(2, 5 - pinnedWorkspaces.length)
            const unpinnedWorkspaces = workspaces
              .filter((r) => !r.pinned)
              .slice(0, Math.min(3, unpinnedCap))
            const visibleCount =
              pinnedWorkspaces.length + unpinnedWorkspaces.length
            const renderRecentRow = (r: RecentWorkspace) => {
              const isActive = r.id === currentProjectId
              const isDemo = r.id === 'demo'
              const rowBusy = busy || recentBusyId === r.id
              const Icon = isActive ? FolderOpen : isDemo ? Sparkles : Folder
              return (
                <div
                  key={r.id}
                  className={
                    'recent-row' +
                    (isActive ? ' is-active' : '') +
                    (r.pinned ? ' is-pinned' : '')
                  }
                >
                  <button
                    type="button"
                    className="recent-main"
                    title={r.folder}
                    disabled={rowBusy}
                    onClick={() =>
                      isActive ? onOpenProjects() : onOpenRecent(r)
                    }
                  >
                    <span className="recent-icon" aria-hidden="true">
                      <Icon size={13} />
                    </span>
                    <span className="recent-copy">
                      <span className="recent-title">{r.title}</span>
                      <span className="recent-sub">
                        {isDemo ? '内置示例' : formatFolderLeaf(r.folder)}
                      </span>
                    </span>
                    {(r.pinned || isActive) && (
                      <span className="recent-status" aria-hidden="true">
                        {r.pinned && <Pin size={10} />}
                        {isActive && <Check size={12} />}
                      </span>
                    )}
                  </button>
                  <div className="recent-actions">
                    <button
                      type="button"
                      className={'icon recent-act' + (r.pinned ? ' lit' : '')}
                      disabled={rowBusy}
                      aria-pressed={Boolean(r.pinned)}
                      aria-label={(r.pinned ? '取消固定 ' : '固定 ') + r.title}
                      title={r.pinned ? '取消固定' : '固定到顶部'}
                      onClick={(e) => {
                        e.stopPropagation()
                        onTogglePinRecent(r)
                      }}
                    >
                      {r.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                    </button>
                    {!isDemo && (
                      <button
                        type="button"
                        className="icon recent-act danger"
                        disabled={rowBusy}
                        aria-label={'移除最近记录 ' + r.title}
                        title="从最近打开移除（不会删除本地文件）"
                        onClick={(e) => {
                          e.stopPropagation()
                          onRemoveRecent(r)
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              )
            }
            return (
              <>
                <h3 className="recent-head">
                  <span>最近打开</span>
                  <button
                    type="button"
                    className="recent-manage"
                    onClick={onOpenProjects}
                    title="管理全部项目记录"
                  >
                    {workspaces.length > visibleCount
                      ? `全部 ${workspaces.length}`
                      : '管理'}
                  </button>
                </h3>
                <div className="recent-list">
                  {pinnedWorkspaces.map(renderRecentRow)}
                  {pinnedWorkspaces.length > 0 &&
                    unpinnedWorkspaces.length > 0 && (
                      <div className="recent-sep" aria-hidden="true" />
                    )}
                  {unpinnedWorkspaces.map(renderRecentRow)}
                </div>
              </>
            )
          })()}
          <button className="btn open" onClick={onOpenProjects}>
            <FolderOpen />
            打开项目
          </button>
        </section>
      </div>
    </aside>
  )
}
