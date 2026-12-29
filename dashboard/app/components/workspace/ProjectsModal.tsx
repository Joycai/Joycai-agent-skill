'use client'

import {
  Check,
  Folder,
  FolderInput,
  FolderOpen,
  Pin,
  PinOff,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { formatRelativeTime, type RecentWorkspace } from '../../../shared/recent'
import type { RepairReport } from '../../sync'

type RepairTarget = {
  repairToken?: string
  repairId?: string
  folder?: string
  error: string
}

export function ProjectsModal({
  workspaces,
  currentProjectId,
  busy,
  recentBusyId,
  repairTarget,
  repairReport,
  onChooseLocal,
  onImportDraft,
  onOpenWorkspace,
  onTogglePin,
  onRemove,
  onDiagnoseRepair,
  onApplyRepair,
  onClearRepair,
}: {
  workspaces: RecentWorkspace[]
  currentProjectId: string
  busy: boolean
  recentBusyId: string | null
  repairTarget: RepairTarget | null
  repairReport: RepairReport | null
  onChooseLocal: () => void
  onImportDraft: () => void
  onOpenWorkspace: (item: RecentWorkspace) => void
  onTogglePin: (item: RecentWorkspace) => void
  onRemove: (item: RecentWorkspace) => void
  onDiagnoseRepair: () => void
  onApplyRepair: () => void
  onClearRepair: () => void
}) {
  const pinnedList = workspaces.filter((w) => w.pinned)
  const recentList = workspaces.filter((w) => !w.pinned)

  function renderRow(r: RecentWorkspace) {
    const isActive = r.id === currentProjectId
    const isDemo = r.id === 'demo'
    const isSync = r.id.startsWith('sync:')
    const rowBusy = busy || recentBusyId === r.id
    const timeLabel = formatRelativeTime(r.opened)
    const badgeLabel = isSync ? '本机同步' : isDemo ? '内置示例' : '离线草稿'
    const badgeClass = isSync ? 'sync' : isDemo ? 'demo' : 'draft'
    const Icon = isActive ? FolderOpen : isDemo ? Sparkles : Folder

    return (
      <div
        key={r.id}
        className={
          'ws-row' +
          (isActive ? ' is-active' : '') +
          (r.pinned ? ' is-pinned' : '')
        }
      >
        <button
          type="button"
          className="ws-main"
          disabled={rowBusy}
          onClick={() => onOpenWorkspace(r)}
        >
          <span className="ws-icon" aria-hidden="true">
            <Icon size={16} />
          </span>
          <span className="ws-copy">
            <span className="ws-title-row">
              <span className="ws-title">{r.title}</span>
              {isActive && (
                <span className="ws-badge current">
                  <Check size={10} />
                  当前
                </span>
              )}
              <span className={`ws-badge ${badgeClass}`}>{badgeLabel}</span>
            </span>
            <span className="ws-meta-row">
              <span className="ws-path" title={r.folder}>
                {r.folder}
              </span>
              {timeLabel && <span className="ws-time">{timeLabel}</span>}
            </span>
          </span>
        </button>
        <div className="ws-actions">
          <button
            type="button"
            className={'icon ws-act' + (r.pinned ? ' lit' : '')}
            disabled={rowBusy}
            aria-pressed={Boolean(r.pinned)}
            aria-label={(r.pinned ? '取消固定 ' : '固定 ') + r.title}
            title={r.pinned ? '取消固定' : '固定到顶部'}
            onClick={(e) => {
              e.stopPropagation()
              onTogglePin(r)
            }}
          >
            {r.pinned ? <PinOff size={14} /> : <Pin size={14} />}
          </button>
          {!isDemo && (
            <button
              type="button"
              className="icon ws-act danger"
              disabled={rowBusy}
              aria-label={'移除最近记录 ' + r.title}
              title="从最近打开移除（不会删除本地文件）"
              onClick={(e) => {
                e.stopPropagation()
                onRemove(r)
              }}
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="projects-actions">
        <button
          type="button"
          className="project-action-tile primary"
          disabled={busy}
          onClick={onChooseLocal}
        >
          <span className="project-action-icon" aria-hidden="true">
            <FolderOpen size={17} />
          </span>
          <span className="project-action-copy">
            <strong>连接本机项目</strong>
            <small>同步含 .studio 的本地目录</small>
          </span>
        </button>
        <button
          type="button"
          className="project-action-tile"
          disabled={busy}
          onClick={onImportDraft}
        >
          <span className="project-action-icon" aria-hidden="true">
            <FolderInput size={17} />
          </span>
          <span className="project-action-copy">
            <strong>导入离线草稿</strong>
            <small>仅保存在本机浏览器</small>
          </span>
        </button>
      </div>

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
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={onDiagnoseRepair}
              >
                诊断并查看修复方案
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={onClearRepair}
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
              {repairReport.valid && repairReport.actions.length === 0 && (
                <p className="repair-error">
                  未发现结构异常，请尝试重新连接该目录。
                </p>
              )}
              <div className="repair-actions">
                {repairReport.can_apply && repairReport.actions.length > 0 && (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy}
                    onClick={onApplyRepair}
                  >
                    备份并应用修复
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={onClearRepair}
                >
                  取消
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {pinnedList.length > 0 && (
        <section className="ws-section" aria-label="已固定项目">
          <div className="ws-section-head">
            <span className="ws-section-title">
              <Pin size={12} />
              已固定
            </span>
            <span className="ws-count">{pinnedList.length}</span>
          </div>
          <div className="ws-group">{pinnedList.map(renderRow)}</div>
        </section>
      )}

      <section className="ws-section" aria-label="最近打开项目">
        <div className="ws-section-head">
          <span className="ws-section-title">最近打开</span>
          <span className="ws-count">{recentList.length}</span>
        </div>
        {recentList.length > 0 ? (
          <div className="ws-group">{recentList.map(renderRow)}</div>
        ) : (
          <p className="ws-empty">暂无其他最近记录，已固定项目显示在上方。</p>
        )}
      </section>

      <p className="ws-footnote">
        移除记录仅清除工作台列表与缓存，不会删除磁盘上的任何项目文件。
      </p>
    </>
  )
}
