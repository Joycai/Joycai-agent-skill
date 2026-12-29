'use client'

import { useEffect, useId, useRef, useState } from 'react'
import {
  Activity,
  Ban,
  CheckCircle2,
  CircleAlert,
  Loader2,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { formatRelativeTime } from '../../../shared/recent'
import { formatDuration, type AiTaskRecord } from '../../../shared/tasks'

const formatRelative = formatRelativeTime

function StatusIcon({ status }: { status: AiTaskRecord['status'] }) {
  switch (status) {
    case 'running':
      return <Loader2 size={14} className="task-spin task-ic-running" />
    case 'needs_review':
      return <Sparkles size={14} className="task-ic-review" />
    case 'completed':
      return <CheckCircle2 size={14} className="task-ic-ok" />
    case 'failed':
      return <CircleAlert size={14} className="task-ic-err" />
    case 'cancelled':
      return <Ban size={14} className="task-ic-muted" />
  }
}

export function TaskActivityButton({
  tasks,
  activeCount,
  reviewCount,
  currentProjectId,
  onOpenTask,
  onCancelTask,
  onDismissTask,
  onClearFinished,
}: {
  tasks: AiTaskRecord[]
  activeCount: number
  reviewCount: number
  currentProjectId: string
  onOpenTask: (task: AiTaskRecord) => void
  onCancelTask: (taskId: string) => void
  onDismissTask: (taskId: string) => void
  onClearFinished: () => void
}) {
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()

  const hasFinished = tasks.some(
    (t) =>
      t.status === 'completed' ||
      t.status === 'failed' ||
      t.status === 'cancelled',
  )
  const hasFailed = tasks.some((t) => t.status === 'failed')

  useEffect(() => {
    if (!open || activeCount === 0) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [open, activeCount])

  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const panel = wrapRef.current?.querySelector<HTMLElement>('.task-popover')
    panel?.focus()
    function onPointer(e: PointerEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    function onFocusIn(e: FocusEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const triggerLabel =
    activeCount > 0
      ? `${activeCount} 个 AI 任务正在后台运行`
      : reviewCount > 0
        ? `${reviewCount} 项 AI 任务待审阅`
        : hasFailed
          ? '后台 AI 任务（有失败项）'
          : '后台 AI 任务'

  return (
    <div
      className="task-activity"
      ref={wrapRef}
      data-popover-open={open ? 'true' : undefined}
    >
      {activeCount > 0 ? (
        <button
          ref={triggerRef}
          type="button"
          className={'task-pill is-running' + (open ? ' is-open' : '')}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={triggerLabel}
          title={triggerLabel}
          onClick={() => setOpen((v) => !v)}
        >
          <Loader2 size={13} className="task-spin" />
          <span className="task-pill-label">{activeCount} 个任务运行中</span>
          <span className="task-pill-count">{activeCount}</span>
        </button>
      ) : reviewCount > 0 ? (
        <button
          ref={triggerRef}
          type="button"
          className={'task-pill is-review' + (open ? ' is-open' : '')}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={triggerLabel}
          title={triggerLabel}
          onClick={() => setOpen((v) => !v)}
        >
          <Sparkles size={13} />
          <span className="task-pill-label">{reviewCount} 项待审阅</span>
          <span className="task-pill-count">{reviewCount}</span>
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          className={
            'icon task-pill-idle' +
            (open ? ' lit' : '') +
            (hasFailed ? ' has-error' : '')
          }
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={triggerLabel}
          title={triggerLabel}
          onClick={() => setOpen((v) => !v)}
        >
          <Activity size={16} />
          {hasFailed && <span className="task-idle-dot" aria-hidden="true" />}
        </button>
      )}

      {open && (
        <div
          id={panelId}
          tabIndex={-1}
          className="task-popover"
          role="dialog"
          aria-label="后台 AI 任务"
        >
          <div className="task-popover-head">
            <div className="task-popover-title">
              <strong>后台 AI 任务</strong>
              {activeCount > 0 && (
                <span className="count">{activeCount} 运行中</span>
              )}
              {activeCount === 0 && reviewCount > 0 && (
                <span className="count">{reviewCount} 待审阅</span>
              )}
            </div>
            {hasFinished && (
              <button
                type="button"
                className="btn ghost sm"
                onClick={onClearFinished}
              >
                <Trash2 size={12} />
                清除已完成
              </button>
            )}
          </div>

          {!tasks.length ? (
            <div className="task-empty">
              <Activity size={20} />
              <p>当前没有运行中的 AI 任务</p>
              <small>
                更新参考索引、AI 助手对话和批量视觉均在后台异步执行，关闭助手或切换页面不会中断。
              </small>
            </div>
          ) : (
            <div className="task-list">
              {tasks.map((task) => {
                const isOtherProject = task.projectId !== currentProjectId
                const determinate =
                  typeof task.progress.total === 'number' &&
                  task.progress.total > 0 &&
                  typeof task.progress.current === 'number'
                const pct = determinate
                  ? Math.min(
                      100,
                      Math.round(
                        (task.progress.current! / task.progress.total!) * 100,
                      ),
                    )
                  : 0
                const canJump =
                  task.kind === 'index_update' ||
                  task.kind === 'assistant_run' ||
                  task.kind === 'image_plan' ||
                  task.kind === 'batch' ||
                  task.kind === 'workspace_init'
                return (
                  <div
                    key={task.taskId}
                    className={'task-row status-' + task.status}
                  >
                    <div className="task-row-head">
                      <StatusIcon status={task.status} />
                      <span className="task-row-title" title={task.title}>
                        {task.title}
                      </span>
                      {isOtherProject && task.projectTitle && (
                        <span
                          className="task-project-tag"
                          title={`项目：${task.projectTitle}`}
                        >
                          {task.projectTitle}
                        </span>
                      )}
                    </div>

                    <div className="task-row-meta">
                      <span className="task-row-stage">
                        {task.progress.stage}
                      </span>
                      <span className="task-row-time">
                        {task.status === 'running'
                          ? formatDuration(now - task.startedAt)
                          : formatRelative(
                              task.finishedAt ?? task.updatedAt,
                              now,
                            )}
                      </span>
                    </div>

                    {task.subtitle && (
                      <div className="task-row-sub" title={task.subtitle}>
                        {task.subtitle}
                      </div>
                    )}

                    {task.status === 'running' && (
                      <div
                        className={
                          'task-bar' + (determinate ? '' : ' indeterminate')
                        }
                      >
                        <div
                          className="task-bar-fill"
                          style={determinate ? { width: `${pct}%` } : undefined}
                        />
                      </div>
                    )}

                    {task.status === 'failed' && task.error && (
                      <div className="task-row-error">{task.error}</div>
                    )}

                    <div className="task-row-actions">
                      {task.status === 'running' && (
                        <>
                          {canJump && (
                            <button
                              type="button"
                              className="btn ghost sm"
                              onClick={() => {
                                setOpen(false)
                                onOpenTask(task)
                              }}
                            >
                              查看
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn ghost sm"
                            disabled={task.canCancel === false}
                            onClick={() => onCancelTask(task.taskId)}
                          >
                            <Square size={10} fill="currentColor" />
                            {task.canCancel === false ? '写入中…' : '停止'}
                          </button>
                        </>
                      )}
                      {task.status === 'needs_review' && (
                        <>
                          <button
                            type="button"
                            className="btn primary sm"
                            onClick={() => {
                              setOpen(false)
                              onOpenTask(task)
                            }}
                          >
                            审阅
                          </button>
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() => onDismissTask(task.taskId)}
                          >
                            忽略
                          </button>
                        </>
                      )}
                      {(task.status === 'completed' ||
                        task.status === 'failed' ||
                        task.status === 'cancelled') && (
                        <>
                          {canJump && (
                            <button
                              type="button"
                              className="btn ghost sm"
                              onClick={() => {
                                setOpen(false)
                                onOpenTask(task)
                              }}
                            >
                              查看
                            </button>
                          )}
                          {task.kind !== 'batch' && (
                            <button
                              type="button"
                              className="icon task-dismiss-btn"
                              aria-label="移除记录"
                              title="移除记录"
                              onClick={() => onDismissTask(task.taskId)}
                            >
                              <X size={13} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
