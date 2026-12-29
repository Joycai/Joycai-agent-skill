import {
  Layers,
  MessagesSquare,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react'
import { engines, type Engine } from '../../../shared/agent'
import { SegmentedControl } from '../ui'

export function AssistantHeader({
  batch,
  onBatchChange,
  initialized,
  local,
  vision,
  hasRoute,
  hasTurns,
  busy,
  running,
  reviewingImage,
  onClear,
  onClose,
}: {
  batch: boolean
  onBatchChange: (batch: boolean) => void
  initialized: boolean
  local?: Engine
  vision: boolean
  hasRoute: boolean
  hasTurns: boolean
  busy: boolean
  running: boolean
  reviewingImage: boolean
  onClear: () => void
  onClose: () => void
}) {
  return (
    <>
      <div className="actions chat-title">
        <Sparkles size={18} />
        <strong>AI 助手</strong>
        <span className="demo" hidden={batch}>
          {local
            ? engines[local]
            : vision
              ? '视觉分析'
              : hasRoute
                ? '已验证'
                : '本地规则'}
        </span>
        <span className="grow" />
        {!batch && hasTurns && (
          <button
            className="icon"
            aria-label="新对话"
            title="新对话"
            disabled={busy || running || reviewingImage}
            onClick={onClear}
          >
            <RotateCcw size={16} />
          </button>
        )}
        <button className="icon" aria-label="关闭助手" onClick={onClose}>
          <X size={17} />
        </button>
      </div>
      {initialized && (
        <div className="assistant-modes-wrap">
          <SegmentedControl
            ariaLabel="助手模式"
            fullWidth
            value={batch ? 'batch' : 'chat'}
            options={[
              {
                value: 'chat',
                label: (
                  <>
                    <MessagesSquare size={14} /> 对话
                  </>
                ),
              },
              {
                value: 'batch',
                label: (
                  <>
                    <Layers size={14} /> 批量视觉
                  </>
                ),
                disabled: running,
              },
            ]}
            onChange={(next) => onBatchChange(next === 'batch')}
          />
        </div>
      )}
    </>
  )
}
