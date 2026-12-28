import type { ComponentType } from 'react'
import {
  ChevronDown,
  Download,
  FolderOpen,
  Menu,
  RefreshCw,
  Settings2,
  Sparkles,
  Undo2,
} from 'lucide-react'
import type { Snapshot } from '../../sync'

export function WorkspaceHeader({
  navigation,
  onToggleNavigation,
  projectTitle,
  onOpenProjects,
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
}: {
  navigation: boolean
  onToggleNavigation: () => void
  projectTitle: string
  onOpenProjects: () => void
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
}) {
  return (
    <header>
      <button
        className="icon mobile-menu"
        aria-label="项目导航"
        onClick={onToggleNavigation}
      >
        <Menu size={21} />
      </button>
      <div className="brand">
        <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden>
          <path fill="#b7a6ff" d="M2 10 15 3l14 7v6l-14-7L2 16z" />
          <path fill="#9377ff" d="M2 17 15 10l14 7v6l-14-7-13 7z" />
          <path fill="#6843e6" d="M2 24 15 17l14 7-14 7z" />
        </svg>
        Framebase
      </div>
      <button className="project" onClick={onOpenProjects}>
        <FolderOpen size={18} />
        <b>{projectTitle}</b>
        <ChevronDown size={15} />
      </button>
      <span className="grow" />
      <span className="sync" title={syncTitle} role="status">
        <SyncIcon size={16} />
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
      {snapshot && (
        <button
          className="icon"
          disabled={busy}
          aria-label="重新同步"
          title="重新同步 · 按住 Shift 点击可完整校验所有图片"
          onClick={(event) => onRefresh(event.shiftKey ? 'audit' : 'refresh')}
        >
          <RefreshCw size={16} />
        </button>
      )}
      <button
        className="icon undo"
        title="撤销上次修改"
        aria-label="撤销上次修改"
        disabled={!canUndo}
        onClick={onUndo}
      >
        <Undo2 size={17} />
      </button>
      <button
        className="btn export"
        aria-label="导出元数据"
        onClick={onExport}
      >
        <Download />
        <span>导出</span>
      </button>
      <button
        className="icon settings-trigger"
        title="供应商与模型"
        aria-label="供应商与模型"
        onClick={onOpenSettings}
      >
        <Settings2 size={18} />
      </button>
      <button
        className={'btn ai-toggle ' + (assistantOpen ? 'lit' : '')}
        aria-pressed={assistantOpen}
        onClick={onToggleAssistant}
      >
        <Sparkles />
        AI 助手
      </button>
    </header>
  )
}
