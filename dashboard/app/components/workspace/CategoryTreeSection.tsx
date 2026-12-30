import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  GripVertical,
  MoreHorizontal,
  PencilLine,
  Plus,
  Trash2,
} from 'lucide-react'
import {
  getSubcategories,
  uncategorized,
  type Meta,
} from '../../../shared/library'
import { Dot } from '../../shared'
import { useFloatingMenu } from '../ui/useMenuPlacement'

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

export function CategoryTreeSection({
  workspaceMode,
  category,
  subcategory,
  meta,
  byCategory,
  bySubcategory,
  readOnly,
  busy = false,
  categorySort,
  scrollerRef,
  onChangeCategorySort,
  onReorderCategories,
  onReorderSubcategories,
  onSelectCategory,
  onSelectSubcategory,
  onAddCategory,
  onRenameCategory,
  onDeleteCategory,
  onAddSubcategory,
  onRenameSubcategory,
  onDeleteSubcategory,
}: {
  workspaceMode: 'samples' | 'documents'
  category: string | null
  subcategory: string | null
  meta: Meta
  byCategory: Map<string, number>
  bySubcategory: Map<string, Map<string, number>>
  readOnly: boolean
  busy?: boolean
  categorySort: CategorySortMode
  scrollerRef: RefObject<HTMLDivElement | null>
  onChangeCategorySort: (next: CategorySortMode) => void
  onReorderCategories: (order: string[]) => void
  onReorderSubcategories: (cat: string, order: string[]) => void
  onSelectCategory: (next: string | null) => void
  onSelectSubcategory: (cat: string, sub: string | null) => void
  onAddCategory: () => void
  onRenameCategory: (name: string) => void
  onDeleteCategory: (name: string) => void
  onAddSubcategory: (cat: string) => void
  onRenameSubcategory: (cat: string, name: string) => void
  onDeleteSubcategory: (cat: string, name: string) => void
}) {
  const [sortMenuOpen, setSortMenuOpen] = useState(false)
  const [openMenu, setOpenMenu] = useState<{ key: string } | null>(null)
  const sortWrapRef = useRef<HTMLDivElement>(null)
  const sortTriggerRef = useRef<HTMLButtonElement>(null)
  const sortMenuRef = useRef<HTMLDivElement>(null)
  const actionTriggerRef = useRef<HTMLButtonElement | null>(null)
  const actionMenuRef = useRef<HTMLDivElement>(null)
  const closeSortMenu = useCallback(() => setSortMenuOpen(false), [])
  const closeActionMenu = useCallback(() => setOpenMenu(null), [])
  const sortPlacement = useFloatingMenu(sortMenuOpen, sortTriggerRef, sortMenuRef, {
    preferredDirection: 'down',
    preferredAlign: 'right',
    preferredMaxHeight: 240,
    estimatedWidth: 168,
    gap: 5,
    onOutOfView: closeSortMenu,
  })
  const actionPlacement = useFloatingMenu(
    Boolean(openMenu),
    actionTriggerRef,
    actionMenuRef,
    {
      preferredDirection: 'down',
      preferredAlign: 'right',
      preferredMaxHeight: 260,
      estimatedWidth: 152,
      gap: 4,
      onOutOfView: closeActionMenu,
    },
  )
  const [drag, setDrag] = useState<DragItem | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)

  useEffect(() => {
    if (!sortMenuOpen && !openMenu) return
    function onDocClick(e: MouseEvent) {
      const target = e.target as Element | null
      if (
        sortMenuOpen &&
        !sortWrapRef.current?.contains(target) &&
        !sortMenuRef.current?.contains(target)
      ) {
        setSortMenuOpen(false)
      }
      if (
        openMenu &&
        !target?.closest('.cat-action-wrap') &&
        !actionMenuRef.current?.contains(target)
      ) {
        setOpenMenu(null)
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setSortMenuOpen(false)
        setOpenMenu(null)
      }
    }
    function onScroll() {
      setOpenMenu(null)
    }
    const scroller = scrollerRef.current
    document.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown', onKey, true)
    scroller?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      window.removeEventListener('keydown', onKey, true)
      scroller?.removeEventListener('scroll', onScroll)
    }
  }, [sortMenuOpen, openMenu, scrollerRef])

  function toggleActionMenu(key: string, buttonEl: HTMLButtonElement) {
    setSortMenuOpen(false)
    actionTriggerRef.current = buttonEl
    setOpenMenu((prev) => (prev?.key === key ? null : { key }))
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
    const list = [...getSubcategories(meta, cat)]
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
    <section className="catnav">
      <h3 className="catnav-head">
        <span>样本分类</span>
        <span className="catnav-tools">
          <span className="cat-sort-wrap" ref={sortWrapRef}>
            <button
              ref={sortTriggerRef}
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
              <div
                ref={sortMenuRef}
                popover="manual"
                className={
                  'cat-sort-menu' +
                  (sortPlacement.direction === 'up' ? ' up' : '') +
                  (sortPlacement.align === 'left' ? ' left' : '')
                }
                style={sortPlacement.style}
                role="menu"
              >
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
                (workspaceMode === 'samples' && category === c ? 'active' : '')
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
        const canDragCat = canReorder && !busy && meta.categories.length > 1
        const isDraggingCat = drag?.kind === 'cat' && drag.name === c
        const catDropPos =
          dropTarget?.kind === 'cat' && dropTarget.name === c
            ? dropTarget.pos
            : undefined
        const catMenuKey = `cat:${c}`
        const catMenuOpen = openMenu?.key === catMenuKey
        const subs = getDisplayedSubs(c)
        const rawSubs = getSubcategories(meta, c)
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
                    if (!drag || drag.kind !== 'cat' || drag.name === c) return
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
                          onReorderCategories(stepItem(meta.categories, c, -1))
                        }}
                      >
                        <ChevronUp size={12} />
                      </button>
                      <button
                        type="button"
                        className="icon"
                        disabled={busy || catIdx >= meta.categories.length - 1}
                        aria-label={'下移分类 ' + c}
                        title="下移"
                        onClick={(e) => {
                          e.stopPropagation()
                          onReorderCategories(stepItem(meta.categories, c, 1))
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
                        ref={actionMenuRef}
                        popover="manual"
                        className={
                          'cat-action-menu' +
                          (actionPlacement.direction === 'up' ? ' up' : '') +
                          (actionPlacement.align === 'left' ? ' left' : '')
                        }
                        style={actionPlacement.style}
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
                  const canDragSub = canReorder && !busy && rawSubs.length > 1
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
                  const subMenuKey = JSON.stringify(['sub', c, sub])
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
                                aria-label={'上移二级分类 ' + c + ' / ' + sub}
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
                                disabled={busy || subIdx >= rawSubs.length - 1}
                                aria-label={'下移二级分类 ' + c + ' / ' + sub}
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
                              className={'icon' + (subMenuOpen ? ' lit' : '')}
                              disabled={busy}
                              aria-label={'更多操作 ' + c + ' / ' + sub}
                              aria-haspopup="menu"
                              aria-expanded={subMenuOpen}
                              title="更多操作"
                              onClick={(e) => {
                                e.stopPropagation()
                                toggleActionMenu(subMenuKey, e.currentTarget)
                              }}
                            >
                              <MoreHorizontal size={12} />
                            </button>
                            {subMenuOpen && (
                              <div
                                ref={actionMenuRef}
                                popover="manual"
                                className={
                                  'cat-action-menu' +
                                  (actionPlacement.direction === 'up' ? ' up' : '') +
                                  (actionPlacement.align === 'left' ? ' left' : '')
                                }
                                style={actionPlacement.style}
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
                      <button type="button" onClick={() => onAddSubcategory(c)}>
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
  )
}
