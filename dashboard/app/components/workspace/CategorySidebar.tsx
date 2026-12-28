import {
  Check,
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  Folder,
  FolderOpen,
  History,
  Images,
  PencilLine,
  Plus,
  Trash2,
} from 'lucide-react'
import { labels, uncategorized, type Meta, type Status } from '../../../shared/library'
import { Dot } from '../../shared'

export type RecentWorkspace = {
  id: string
  title: string
  folder: string
}

export function CategorySidebar({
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
  workspaces,
  currentProjectId,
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
}: {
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
  workspaces: RecentWorkspace[]
  currentProjectId: string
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
}) {
  return (
    <aside className="rail" aria-label="项目与分类导航">
      <div className="rail-inner">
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
                (status === key && (key || category === null) ? 'active' : '')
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
      </section>
      <section className="catnav">
        <h3>
          样本分类{' '}
          <button
            className="icon"
            aria-label="新建分类"
            disabled={readOnly}
            onClick={onAddCategory}
          >
            <Plus size={16} />
          </button>
        </h3>
        {[...meta.categories, ''].map((c, i) => {
          if (!c) {
            return (
              <button
                key={c}
                className={'navitem ' + (category === c ? 'active' : '')}
                onClick={() => onSelectCategory(c === category ? null : c)}
              >
                <Dot index={-1} />
                <span>{uncategorized}</span>
                <small>{byCategory.get(c) ?? 0}</small>
              </button>
            )
          }
          const subs = meta.subcategories?.[c] ?? []
          const subCounts = bySubcategory.get(c)
          const showSubs = subs.length > 0 || category === c
          return (
            <div key={c} className="catgroup">
              <div
                className={
                  'catitem' +
                  (category === c && subcategory === null ? ' active' : '')
                }
              >
                <button
                  className={
                    'navitem ' +
                    (category === c && subcategory === null ? 'active' : '')
                  }
                  onClick={() =>
                    onSelectCategory(
                      c === category && subcategory === null ? null : c,
                    )
                  }
                >
                  <Dot index={i} />
                  <span>{c}</span>
                  <small>{byCategory.get(c) ?? 0}</small>
                </button>
                {!readOnly && (
                  <div className="catacts">
                    <button
                      type="button"
                      className="icon"
                      aria-label={'新建二级分类 ' + c}
                      title="新建二级分类"
                      onClick={(e) => {
                        e.stopPropagation()
                        onAddSubcategory(c)
                      }}
                    >
                      <Plus size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon"
                      aria-label={'重命名分类 ' + c}
                      title="重命名分类"
                      onClick={(e) => {
                        e.stopPropagation()
                        onRenameCategory(c)
                      }}
                    >
                      <PencilLine size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon catdel"
                      aria-label={'删除分类 ' + c}
                      title="删除分类"
                      onClick={(e) => {
                        e.stopPropagation()
                        onDeleteCategory(c)
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}
              </div>
              {showSubs && (
                <ul className="subcat-list">
                  {subs.map((sub) => {
                    const active = category === c && subcategory === sub
                    return (
                      <li
                        key={sub}
                        className={'subcat-item' + (active ? ' active' : '')}
                      >
                        <button
                          type="button"
                          className={'navitem' + (active ? ' active' : '')}
                          onClick={() =>
                            onSelectSubcategory(c, active ? null : sub)
                          }
                        >
                          <span>{sub}</span>
                          <small>{subCounts?.get(sub) ?? 0}</small>
                        </button>
                        {!readOnly && (
                          <div className="subcat-actions">
                            <button
                              type="button"
                              className="icon"
                              aria-label={'重命名二级分类 ' + c + ' / ' + sub}
                              title="重命名二级分类"
                              onClick={(e) => {
                                e.stopPropagation()
                                onRenameSubcategory(c, sub)
                              }}
                            >
                              <PencilLine size={12} />
                            </button>
                            <button
                              type="button"
                              className="icon catdel"
                              aria-label={'删除二级分类 ' + c + ' / ' + sub}
                              title="删除二级分类"
                              onClick={(e) => {
                                e.stopPropagation()
                                onDeleteSubcategory(c, sub)
                              }}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        )}
                      </li>
                    )
                  })}
                  {!readOnly && category === c && (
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
        <h3>
          最近打开
          <History size={14} />
        </h3>
        {workspaces.slice(0, 3).map((r) => (
          <button
            key={r.id}
            className="navitem"
            onClick={() =>
              r.id === currentProjectId ? onOpenProjects() : onOpenRecent(r)
            }
          >
            <Folder size={16} />
            <span>{r.title}</span>
            {r.id === currentProjectId && <Check size={14} />}
          </button>
        ))}
        <button className="btn open" onClick={onOpenProjects}>
          <FolderOpen />
          打开项目
        </button>
      </section>
      </div>
    </aside>
  )
}
