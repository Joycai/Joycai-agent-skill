import {
  Check,
  Folder,
  FolderOpen,
  Pin,
  PinOff,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { formatFolderLeaf, type RecentWorkspace } from '../../../shared/recent'

export function RecentSidebarSection({
  workspaces,
  currentProjectId,
  busy = false,
  recentBusyId = null,
  onOpenProjects,
  onOpenRecent,
  onTogglePinRecent,
  onRemoveRecent,
}: {
  workspaces: RecentWorkspace[]
  currentProjectId: string
  busy?: boolean
  recentBusyId?: string | null
  onOpenProjects: () => void
  onOpenRecent: (recent: RecentWorkspace) => void
  onTogglePinRecent: (recent: RecentWorkspace) => void
  onRemoveRecent: (recent: RecentWorkspace) => void
}) {
  const pinnedWorkspaces = workspaces.filter((r) => r.pinned).slice(0, 6)
  const unpinnedCap = Math.max(2, 5 - pinnedWorkspaces.length)
  const unpinnedWorkspaces = workspaces
    .filter((r) => !r.pinned)
    .slice(0, Math.min(3, unpinnedCap))
  const visibleCount = pinnedWorkspaces.length + unpinnedWorkspaces.length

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
          onClick={() => (isActive ? onOpenProjects() : onOpenRecent(r))}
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
    <section className="recent">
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
        {pinnedWorkspaces.length > 0 && unpinnedWorkspaces.length > 0 && (
          <div className="recent-sep" aria-hidden="true" />
        )}
        {unpinnedWorkspaces.map(renderRecentRow)}
      </div>
      <button className="btn open" onClick={onOpenProjects}>
        <FolderOpen />
        打开项目
      </button>
    </section>
  )
}
