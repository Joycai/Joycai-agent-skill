import { useRef } from 'react'
import {
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  FileText,
  FolderOpen,
  Images,
} from 'lucide-react'
import { labels, type Meta, type Status } from '../../../shared/library'
import type { RecentWorkspace } from '../../../shared/recent'
import {
  CategoryTreeSection,
  type CategorySortMode,
} from './CategoryTreeSection'
import { RecentSidebarSection } from './RecentSidebarSection'

export type { RecentWorkspace } from '../../../shared/recent'
export type { CategorySortMode } from './CategoryTreeSection'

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
  const railInnerRef = useRef<HTMLDivElement>(null)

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
                  const active = workspaceMode === 'samples' && key === status
                  onSelectStatus(active ? null : key)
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
        <CategoryTreeSection
          workspaceMode={workspaceMode}
          category={category}
          subcategory={subcategory}
          meta={meta}
          byCategory={byCategory}
          bySubcategory={bySubcategory}
          readOnly={readOnly}
          busy={busy}
          categorySort={categorySort}
          scrollerRef={railInnerRef}
          onChangeCategorySort={onChangeCategorySort}
          onReorderCategories={onReorderCategories}
          onReorderSubcategories={onReorderSubcategories}
          onSelectCategory={onSelectCategory}
          onSelectSubcategory={onSelectSubcategory}
          onAddCategory={onAddCategory}
          onRenameCategory={onRenameCategory}
          onDeleteCategory={onDeleteCategory}
          onAddSubcategory={onAddSubcategory}
          onRenameSubcategory={onRenameSubcategory}
          onDeleteSubcategory={onDeleteSubcategory}
        />
        <RecentSidebarSection
          workspaces={workspaces}
          currentProjectId={currentProjectId}
          busy={busy}
          recentBusyId={recentBusyId}
          onOpenProjects={onOpenProjects}
          onOpenRecent={onOpenRecent}
          onTogglePinRecent={onTogglePinRecent}
          onRemoveRecent={onRemoveRecent}
        />
      </div>
    </aside>
  )
}
