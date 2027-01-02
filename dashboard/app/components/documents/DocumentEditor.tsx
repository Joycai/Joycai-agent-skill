'use client'

import { useEffect, useRef, useState } from 'react'
import {
  Check,
  CircleAlert,
  Columns2,
  RotateCcw,
  Save,
  Sparkles,
  X,
} from 'lucide-react'
import { UI_TIMINGS } from '../../lib/constants'
import { MarkdownContent } from './MarkdownContent'

export type DocumentAiProposal = {
  taskId?: string
  path: string
  content: string
  summary: string
  engineLabel: string
  baseMtimeMs?: number
}

export function DocumentEditor({
  docPath,
  value,
  isDirty,
  isLiveSynced = true,
  readOnlyNotice,
  externalChanged,
  saving,
  conflictMessage,
  aiProposal,
  resolveImageUrl,
  onOpenDocument,
  onChange,
  onSave,
  onRevert,
  onReload,
  onAcceptAiProposal,
  onDiscardAiProposal,
}: {
  docPath: string
  value: string
  isDirty: boolean
  isLiveSynced?: boolean
  readOnlyNotice?: string
  externalChanged?: boolean
  saving: boolean
  conflictMessage: string
  aiProposal: DocumentAiProposal | null
  resolveImageUrl: (docPath: string, href: string) => string | null
  onOpenDocument: (path: string) => void
  onChange: (next: string) => void
  onSave: () => void
  onRevert: () => void
  onReload: () => void
  onAcceptAiProposal: () => void
  onDiscardAiProposal: () => void
}) {
  const [splitPreview, setSplitPreview] = useState(true)
  const [previewValue, setPreviewValue] = useState(value)
  const prevSplitRef = useRef(splitPreview)

  useEffect(() => {
    const justOpened = splitPreview && !prevSplitRef.current
    prevSplitRef.current = splitPreview
    if (!splitPreview) return
    if (justOpened) {
      setPreviewValue(value)
      return
    }
    const timer = setTimeout(
      () => setPreviewValue(value),
      UI_TIMINGS.editorPreviewDebounceMs,
    )
    return () => clearTimeout(timer)
  }, [value, splitPreview])

  return (
    <div className="doc-editor">
      <div className="doc-editor-bar">
        <div className="doc-editor-status">
          {isDirty ? (
            <span className="doc-badge stale">未保存</span>
          ) : isLiveSynced ? (
            <span className="doc-badge status-confirmed">已同步</span>
          ) : (
            <span className="doc-badge">仅保存至当前会话</span>
          )}
          <span className="docs-size">⌘S 保存</span>
        </div>
        <div className="doc-editor-actions">
          <button
            type="button"
            className={'btn sm ghost' + (splitPreview ? ' active' : '')}
            aria-pressed={splitPreview}
            onClick={() => setSplitPreview((v) => !v)}
          >
            <Columns2 size={13} />
            分栏预览
          </button>
          <button
            type="button"
            className="btn sm ghost"
            disabled={saving || !isDirty}
            onClick={onRevert}
          >
            <RotateCcw size={13} />
            还原
          </button>
          <button
            type="button"
            className="btn sm primary"
            disabled={saving || !isDirty || Boolean(readOnlyNotice)}
            onClick={onSave}
          >
            <Save size={13} />
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>

      {readOnlyNotice && (
        <div className="docs-notice doc-editor-banner" role="alert">
          <CircleAlert size={15} />
          <span>{readOnlyNotice}</span>
        </div>
      )}

      {!readOnlyNotice && externalChanged && !conflictMessage && (
        <div className="docs-notice doc-editor-banner" role="alert">
          <CircleAlert size={15} />
          <span>文档已在外部更新，你的草稿仍保留原基线版本，保存前建议先重新载入或核对。</span>
          <button type="button" className="btn sm" onClick={onReload}>
            重新载入最新内容
          </button>
        </div>
      )}

      {conflictMessage && (
        <div className="docs-notice doc-editor-banner" role="alert">
          <CircleAlert size={15} />
          <span>{conflictMessage}</span>
          <button type="button" className="btn sm" onClick={onReload}>
            重新载入最新内容
          </button>
        </div>
      )}

      {aiProposal && (
        <div className="doc-ai-proposal" role="status">
          <div className="doc-ai-proposal-head">
            <Sparkles size={14} />
            <strong>AI 已生成参考索引更新草案</strong>
            <span className="doc-badge origin-index">{aiProposal.engineLabel}</span>
          </div>
          <p className="doc-ai-proposal-summary">{aiProposal.summary}</p>
          <div className="doc-ai-proposal-actions">
            <button
              type="button"
              className="btn sm primary"
              disabled={saving}
              onClick={onAcceptAiProposal}
            >
              <Check size={13} />
              保存更新
            </button>
            <button
              type="button"
              className="btn sm ghost"
              disabled={saving}
              onClick={onDiscardAiProposal}
            >
              <X size={13} />
              放弃草案
            </button>
          </div>
        </div>
      )}

      <div className={'doc-editor-panes' + (splitPreview ? ' split' : '')}>
        <textarea
          className="doc-editor-textarea"
          aria-label="编辑 Markdown 内容"
          spellCheck={false}
          readOnly={Boolean(readOnlyNotice)}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              if (!saving && isDirty && !readOnlyNotice) onSave()
            }
          }}
        />
        {splitPreview && (
          <div className="doc-editor-preview" aria-label="实时预览">
            <MarkdownContent
              content={previewValue}
              docPath={docPath}
              resolveImageUrl={resolveImageUrl}
              onOpenDocument={onOpenDocument}
            />
          </div>
        )}
      </div>
    </div>
  )
}
