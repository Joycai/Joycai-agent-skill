'use client'

import { useEffect, useState } from 'react'
import {
  BookMarked,
  CircleAlert,
  Loader2,
  Settings2,
  Sparkles,
  Square,
  X,
} from 'lucide-react'
import { engines, localModelPattern, type Engine, type LocalEffort, type LocalStatus } from '../../../shared/agent'
import { resolveProtocolEndpoint } from '../../../shared/model-presets'
import type { ProviderState } from '../../../shared/providers'
import type { AiTaskRecord } from '../../../shared/tasks'
import { readLocalCliPrefs } from '../assistant/types'
import { SelectMenu } from '../ui'

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`
}

export type AiIndexTarget =
  | {
      kind: 'remote'
      id: string
      label: string
      modelId: string
      model: string
      endpoint: string
      verifiedAt: number
    }
  | {
      kind: 'local'
      id: string
      label: string
      engine: Engine
      stamp: string
      model?: string
      effort?: LocalEffort
    }

export function buildAiIndexTargets(providers: ProviderState | null, localStatus: LocalStatus | undefined): AiIndexTarget[] {
  const targets: AiIndexTarget[] = []
  if (providers) {
    const providerMap = new Map(providers.providers.map((p) => [p.id, p]))
    for (const m of providers.models) {
      if (!m.verifiedAt) continue
      const p = providerMap.get(m.providerId)
      if (!p) continue
      targets.push({
        kind: 'remote',
        id: m.id,
        label: `${p.name} · ${m.name}`,
        modelId: m.id,
        model: m.model,
        endpoint: resolveProtocolEndpoint(p, m.protocol, m.model),
        verifiedAt: m.verifiedAt,
      })
    }
  }
  if (localStatus?.agy) {
    targets.push({ kind: 'local', id: 'local:agy', label: `${engines.agy} · 本机 CLI`, engine: 'agy', stamp: localStatus.agy })
  }
  if (localStatus?.codex) {
    targets.push({ kind: 'local', id: 'local:codex', label: `${engines.codex} · 本机 CLI`, engine: 'codex', stamp: localStatus.codex })
  }
  return targets
}

export function resolveSelectedAiTarget(targets: AiIndexTarget[], aiTargetId: string, defaultModelId?: string | null) {
  if (!targets.length) return null
  if (aiTargetId) {
    const exact = targets.find((t) => t.id === aiTargetId)
    if (exact) return exact
  }
  if (defaultModelId) {
    const def = targets.find((t) => t.id === defaultModelId)
    if (def) return def
  }
  return targets[0]
}

export function withLocalCliPrefs(target: AiIndexTarget): AiIndexTarget {
  if (target.kind !== 'local') return target
  const prefs = readLocalCliPrefs()
  const model = prefs.models[target.engine]?.trim()
  const effort = prefs.efforts[target.engine]
  return {
    ...target,
    ...(model && localModelPattern.test(model) ? { model } : {}),
    ...(effort ? { effort } : {}),
  }
}

export function ReferenceIndexBar({
  indexStale,
  aiTargets,
  selectedAiTarget,
  isLiveSynced,
  activeTask,
  hasOpenProposal,
  saving,
  starting,
  onSelectAiTarget,
  onOpenAiSettings,
  onRunAiIndexUpdate,
  onReviewDraft,
  onDiscardDraft,
}: {
  indexStale?: boolean
  aiTargets: AiIndexTarget[]
  selectedAiTarget: AiIndexTarget | null
  isLiveSynced: boolean
  activeTask?: AiTaskRecord | null
  hasOpenProposal?: boolean
  saving: boolean
  starting?: boolean
  onSelectAiTarget: (id: string) => void
  onOpenAiSettings: () => void
  onRunAiIndexUpdate: () => void
  onReviewDraft?: () => void
  onDiscardDraft?: () => void
}) {
  const aiUpdating = activeTask?.status === 'running'
  const hasReadyDraft = activeTask?.status === 'needs_review' && !hasOpenProposal
  const failedError = activeTask?.status === 'failed' ? activeTask.error : undefined
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!aiUpdating) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [aiUpdating])

  const aiReady = isLiveSynced && Boolean(selectedAiTarget)
  const aiButtonTooltip = !isLiveSynced
    ? '连接并启用本机项目同步后可使用 AI 更新参考索引'
    : !selectedAiTarget
      ? '需先在设置中接入已验证的 AI 模型或安装本机 CLI'
      : `使用 ${selectedAiTarget.label} 在后台异步更新此参考索引`

  return (
    <div
      className={
        'docs-index-bar' +
        (aiUpdating
          ? ' is-running'
          : hasReadyDraft
            ? ' is-review'
            : indexStale
              ? ' is-stale'
              : '')
      }
    >
      <div className="docs-index-info">
        {aiUpdating ? (
          <>
            <Loader2 size={14} className="task-spin" />
            <span className="docs-index-stage">
              {activeTask.progress.stage}
            </span>
            <span className="docs-index-elapsed">
              {formatElapsed(now - activeTask.startedAt)}
            </span>
            <span className="docs-index-hint">后台运行中，切换页面不会中断</span>
          </>
        ) : hasReadyDraft ? (
          <>
            <Sparkles size={14} />
            <span>
              AI 后台已生成参考索引草案（
              {activeTask.subtitle || activeTask.progress.detail || 'AI'}
              ），审阅确认后再写入磁盘
            </span>
          </>
        ) : failedError ? (
          <>
            <CircleAlert size={14} className="task-ic-err" />
            <span className="task-ic-err">上次更新失败：{failedError}</span>
          </>
        ) : (
          <>
            <BookMarked size={14} />
            <span>
              {indexStale
                ? '项目分类结构已变更，建议调用 AI 自动更新参考索引'
                : '参考索引 · 可根据最新项目分类与样本结构后台自动更新'}
            </span>
          </>
        )}
      </div>
      <div className="docs-index-actions">
        {hasReadyDraft ? (
          <>
            <button
              type="button"
              className="btn sm primary"
              disabled={saving}
              onClick={onReviewDraft}
            >
              <Sparkles size={13} />
              审阅并保存
            </button>
            <button
              type="button"
              className="btn sm ghost"
              disabled={saving}
              onClick={onDiscardDraft}
            >
              <X size={13} />
              放弃草案
            </button>
          </>
        ) : (
          <>
            {aiTargets.length > 1 && isLiveSynced && (
              <SelectMenu
                size="sm"
                ariaLabel="选择更新索引的 AI 引擎"
                disabled={aiUpdating || starting}
                value={selectedAiTarget?.id ?? ''}
                options={aiTargets.map((t) => ({ value: t.id, label: t.label }))}
                onChange={onSelectAiTarget}
              />
            )}
            {isLiveSynced && !selectedAiTarget && (
              <button
                type="button"
                className="btn sm ghost"
                onClick={onOpenAiSettings}
              >
                <Settings2 size={13} />
                配置 AI
              </button>
            )}
            <button
              type="button"
              className={'btn sm ' + (aiUpdating ? 'ghost' : 'primary')}
              title={aiButtonTooltip}
              disabled={(!aiReady && !aiUpdating) || saving || starting}
              onClick={onRunAiIndexUpdate}
            >
              {aiUpdating ? (
                <>
                  <Square size={12} fill="currentColor" />
                  停止更新
                </>
              ) : (
                <>
                  <Sparkles size={13} />
                  {starting ? '启动中…' : 'AI 更新参考索引'}
                </>
              )}
            </button>
          </>
        )}
      </div>
      {aiUpdating && <div className="docs-index-progress" aria-hidden="true" />}
    </div>
  )
}
