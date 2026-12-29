'use client'

import type { ComponentType } from 'react'
import {
  Download,
  Menu,
  Monitor,
  Moon,
  PanelLeft,
  RefreshCw,
  Settings2,
  Sparkles,
  Sun,
  Undo2,
} from 'lucide-react'
import type { AiTaskRecord } from '../../../shared/tasks'
import type { Snapshot } from '../../sync'
import { useTheme, type ThemeMode } from '../../theme'
import { SegmentedControl } from '../ui'
import { TaskActivityButton } from './TaskActivityButton'

const viewOptions = [
  { value: 0, label: '画廊', ariaLabel: '画廊视图' },
  { value: 1, label: '列表', ariaLabel: '列表视图' },
  { value: 2, label: '审片', ariaLabel: '审片视图' },
] as const

const themeOptions: readonly {
  value: ThemeMode
  label: React.ReactNode
  title: string
  ariaLabel: string
}[] = [
  { value: 'light', label: <Sun size={13} />, title: '浅色模式', ariaLabel: '浅色模式' },
  { value: 'auto', label: <Monitor size={13} />, title: '跟随系统', ariaLabel: '跟随系统' },
  { value: 'dark', label: <Moon size={13} />, title: '深色模式', ariaLabel: '深色模式' },
]

export function WorkspaceHeader({
  workspaceMode = 'samples',
  sidebarOpen,
  onToggleSidebar,
  onToggleNavigation,
  heading,
  itemCount,
  view,
  onChangeView,
  syncTitle,
  syncLabel,
  SyncIcon,
  busy,
  snapshot,
  version,
  isDemo,
  onRefresh,
  canUndo,
  onUndo,
  onExport,
  onOpenSettings,
  assistantOpen,
  onToggleAssistant,
  tasks = [],
  activeTaskCount = 0,
  reviewTaskCount = 0,
  currentProjectId = '',
  onOpenTask,
  onCancelTask,
  onDismissTask,
  onClearFinishedTasks,
}: {
  workspaceMode?: 'samples' | 'documents'
  sidebarOpen: boolean
  onToggleSidebar: () => void
  onToggleNavigation: () => void
  heading: string
  itemCount: number
  view: number
  onChangeView: (next: number) => void
  syncTitle: string
  syncLabel: string
  SyncIcon: ComponentType<{ size?: number }>
  busy: boolean
  snapshot: Snapshot | null
  version: number
  isDemo: boolean
  onRefresh: (mode: 'audit' | 'refresh') => void
  canUndo: boolean
  onUndo: () => void
  onExport: () => void
  onOpenSettings: () => void
  assistantOpen: boolean
  onToggleAssistant: () => void
  tasks?: AiTaskRecord[]
  activeTaskCount?: number
  reviewTaskCount?: number
  currentProjectId?: string
  onOpenTask?: (task: AiTaskRecord) => void
  onCancelTask?: (taskId: string) => void
  onDismissTask?: (taskId: string) => void
  onClearFinishedTasks?: () => void
}) {
  const { mode, setMode } = useTheme()
  return (
    <header className="toolbar">
      <button
        type="button"
        className="icon mobile-menu"
        aria-label="项目导航"
        onClick={onToggleNavigation}
      >
        <Menu size={19} />
      </button>
      <button
        type="button"
        className="icon desktop-rail-toggle"
        aria-label={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
        title={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
        onClick={onToggleSidebar}
      >
        <PanelLeft size={17} />
      </button>
      <div className="toolbar-title">
        <h1 title={heading}>{heading}</h1>
        <span className="count">{itemCount}</span>
      </div>
      <span className="grow" />
      {workspaceMode === 'samples' && (
        <SegmentedControl
          className="view-seg"
          ariaLabel="视图模式"
          size="sm"
          value={view}
          options={viewOptions}
          onChange={onChangeView}
        />
      )}
      <span className="grow" />
      <span className="sync" title={syncTitle} role="status">
        <SyncIcon size={13} />
        <span>
          {busy
            ? '处理中…'
            : snapshot
              ? syncLabel
              : version
                ? '本机草稿已保存'
                : isDemo
                  ? '示例项目'
                  : '本机草稿'}
        </span>
      </span>
      {snapshot && (
        <button
          type="button"
          className="icon"
          disabled={busy}
          aria-label="重新同步"
          title="重新同步 · 按住 Shift 点击可完整校验所有图片"
          onClick={(event) => onRefresh(event.shiftKey ? 'audit' : 'refresh')}
        >
          <RefreshCw size={15} />
        </button>
      )}
      <button
        type="button"
        className="icon undo"
        title="撤销上次修改"
        aria-label="撤销上次修改"
        disabled={!canUndo}
        onClick={onUndo}
      >
        <Undo2 size={16} />
      </button>
      <button
        type="button"
        className="icon export"
        title="导出元数据"
        aria-label="导出元数据"
        onClick={onExport}
      >
        <Download size={16} />
      </button>
      <SegmentedControl
        className="theme-seg"
        ariaLabel="外观主题"
        size="sm"
        value={mode}
        options={themeOptions}
        onChange={setMode}
      />
      {onOpenTask && onCancelTask && onDismissTask && onClearFinishedTasks && (
        <TaskActivityButton
          tasks={tasks}
          activeCount={activeTaskCount}
          reviewCount={reviewTaskCount}
          currentProjectId={currentProjectId}
          onOpenTask={onOpenTask}
          onCancelTask={onCancelTask}
          onDismissTask={onDismissTask}
          onClearFinished={onClearFinishedTasks}
        />
      )}
      <button
        type="button"
        className="icon settings-trigger"
        title="设置"
        aria-label="打开设置"
        onClick={onOpenSettings}
      >
        <Settings2 size={16} />
      </button>
      <button
        type="button"
        className={'icon ai-toggle ' + (assistantOpen ? 'lit' : '')}
        title="AI 助手"
        aria-label="切换 AI 助手"
        aria-pressed={assistantOpen}
        onClick={onToggleAssistant}
      >
        <Sparkles size={16} />
      </button>
    </header>
  )
}
