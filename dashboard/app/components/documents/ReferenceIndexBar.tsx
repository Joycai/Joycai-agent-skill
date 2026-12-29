'use client'

import { BookMarked, Settings2, Sparkles, Square } from 'lucide-react'
import { engines, localModelPattern, type Engine, type LocalEffort, type LocalStatus } from '../../../shared/agent'
import { resolveProtocolEndpoint } from '../../../shared/model-presets'
import type { ProviderState } from '../../../shared/providers'
import { readLocalCliPrefs } from '../assistant/types'
import { SelectMenu } from '../ui'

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
  aiUpdating,
  saving,
  onSelectAiTarget,
  onOpenAiSettings,
  onRunAiIndexUpdate,
}: {
  indexStale?: boolean
  aiTargets: AiIndexTarget[]
  selectedAiTarget: AiIndexTarget | null
  isLiveSynced: boolean
  aiUpdating: boolean
  saving: boolean
  onSelectAiTarget: (id: string) => void
  onOpenAiSettings: () => void
  onRunAiIndexUpdate: () => void
}) {
  const aiReady = isLiveSynced && Boolean(selectedAiTarget)
  const aiButtonTooltip = !isLiveSynced
    ? '连接并启用本机项目同步后可使用 AI 更新参考索引'
    : !selectedAiTarget
      ? '需先在设置中接入已验证的 AI 模型或安装本机 CLI'
      : `使用 ${selectedAiTarget.label} 根据最新项目分类结构更新此索引`

  return (
    <div className={'docs-index-bar' + (indexStale ? ' is-stale' : '')}>
      <div className="docs-index-info">
        <BookMarked size={14} />
        <span>
          {indexStale
            ? '项目分类结构已变更，建议调用 AI 自动更新参考索引'
            : '参考索引 · 可根据最新项目分类与样本结构自动更新'}
        </span>
      </div>
      <div className="docs-index-actions">
        {aiTargets.length > 1 && isLiveSynced && (
          <SelectMenu
            size="sm"
            ariaLabel="选择更新索引的 AI 引擎"
            disabled={aiUpdating}
            value={selectedAiTarget?.id ?? ''}
            options={aiTargets.map((t) => ({ value: t.id, label: t.label }))}
            onChange={onSelectAiTarget}
          />
        )}
        {isLiveSynced && !selectedAiTarget && (
          <button type="button" className="btn sm ghost" onClick={onOpenAiSettings}>
            <Settings2 size={13} />
            配置 AI
          </button>
        )}
        <button
          type="button"
          className={'btn sm ' + (aiUpdating ? 'ghost' : 'primary')}
          title={aiButtonTooltip}
          disabled={(!aiReady && !aiUpdating) || saving}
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
              AI 更新参考索引
            </>
          )}
        </button>
      </div>
    </div>
  )
}
