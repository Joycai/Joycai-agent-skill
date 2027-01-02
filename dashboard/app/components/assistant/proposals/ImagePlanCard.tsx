import { useEffect, useState } from 'react'
import { Wand2 } from 'lucide-react'
import {
  engineEfforts,
  engines,
  localEffortLabels,
  localModelPattern,
  type Engine,
  type ImagePlan,
  type LocalEffort,
  type LocalStatus,
} from '../../../../shared/agent'
import type { Model, ProviderState } from '../../../../shared/providers'
import { previewUrl } from '../../../browser-library'
import type { Snapshot } from '../../../sync'
import { decodeTargetKey, encodeTargetKey } from '../../../lib/ai-targets'
import { SelectMenu } from '../../ui'
import type { LocalCliPrefs, Turn } from '../types'

export type ImagePlanExecutionTarget =
  | {
      kind: 'local'
      engine: Engine
      stamp: string
      model?: string
      effort?: LocalEffort
    }
  | {
      kind: 'remote'
      modelId: string
    }

export function ImagePlanCard({
  plan,
  turn,
  snapshot,
  localStatus,
  defaultEngine,
  providers,
  availableImageModels = [],
  localPrefs,
  disabled,
  expired,
  onCancel,
  onCancelPlan,
  onExecute,
}: {
  plan: ImagePlan
  turn: Turn
  snapshot: Snapshot | null
  localStatus?: LocalStatus
  defaultEngine?: Engine
  providers?: ProviderState | null
  availableImageModels?: Model[]
  localPrefs: LocalCliPrefs
  disabled: boolean
  expired: boolean
  onCancel: () => void
  onCancelPlan?: () => void
  onExecute: (target: ImagePlanExecutionTarget) => Promise<void>
}) {
  const defaultRemote =
    providers?.defaultImageModelId &&
    availableImageModels.find((m) => m.id === providers.defaultImageModelId)
      ? providers.defaultImageModelId
      : undefined
  const initialSelection = defaultRemote
    ? encodeTargetKey({ kind: 'remote', modelId: defaultRemote })
    : defaultEngine && localStatus?.[defaultEngine]
      ? encodeTargetKey({ kind: 'local', engine: defaultEngine })
      : localStatus?.agy
        ? encodeTargetKey({ kind: 'local', engine: 'agy' })
        : localStatus?.codex
          ? encodeTargetKey({ kind: 'local', engine: 'codex' })
          : availableImageModels[0]
            ? encodeTargetKey({ kind: 'remote', modelId: availableImageModels[0].id })
            : encodeTargetKey({ kind: 'local', engine: defaultEngine ?? 'agy' })

  const [selection, setSelection] = useState<string>(initialSelection)
  const [selectionTouched, setSelectionTouched] = useState(false)
  const decoded = decodeTargetKey(selection)
  const isRemote = decoded?.kind === 'remote'
  const remoteModelId = isRemote ? decoded.modelId : ''
  const remoteModel = isRemote
    ? availableImageModels.find((m) => m.id === remoteModelId)
    : undefined
  const engine: Engine =
    decoded?.kind === 'local' ? decoded.engine : (defaultEngine ?? 'agy')

  const [model, setModel] = useState<string>(
    localPrefs.models[engine] ?? '',
  )
  const [effort, setEffort] = useState<LocalEffort | ''>(
    localPrefs.efforts[engine] ?? '',
  )
  useEffect(() => {
    if (selectionTouched) return
    if (isRemote && remoteModel) return
    if (!isRemote && localStatus?.[engine]) return
    const next = defaultRemote
      ? encodeTargetKey({ kind: 'remote', modelId: defaultRemote })
      : defaultEngine && localStatus?.[defaultEngine]
        ? encodeTargetKey({ kind: 'local', engine: defaultEngine })
        : localStatus?.agy
          ? encodeTargetKey({ kind: 'local', engine: 'agy' })
          : localStatus?.codex
            ? encodeTargetKey({ kind: 'local', engine: 'codex' })
            : availableImageModels[0]
              ? encodeTargetKey({ kind: 'remote', modelId: availableImageModels[0].id })
              : undefined
    if (next && next !== selection) {
      setSelection(next)
      const nextDecoded = decodeTargetKey(next)
      if (nextDecoded?.kind === 'local') {
        setModel(localPrefs.models[nextDecoded.engine] ?? '')
        setEffort(localPrefs.efforts[nextDecoded.engine] ?? '')
      }
    }
  }, [
    localStatus,
    defaultEngine,
    defaultRemote,
    availableImageModels,
    selection,
    selectionTouched,
    isRemote,
    remoteModel,
    engine,
    localPrefs,
  ])

  const stamp = isRemote ? undefined : localStatus?.[engine]
  const editUnsupported =
    isRemote &&
    plan.mode === 'edit' &&
    remoteModel?.supportsImageEdit === false
  const invalidModel =
    !isRemote && !!model.trim() && !localModelPattern.test(model.trim())
  const canSubmit = isRemote
    ? Boolean(remoteModel && !editUnsupported)
    : Boolean(stamp && !invalidModel)

  const modeLabel =
    plan.mode === 'edit'
      ? '改图'
      : plan.referencePaths.length > 0
        ? '基于参考图生成'
        : '文生图'

  const options = [
    ...availableImageModels.map((m) => {
      const prov = providers?.providers.find((p) => p.id === m.providerId)
      return {
        value: encodeTargetKey({ kind: 'remote', modelId: m.id }),
        label: `${prov ? prov.name + ' · ' : ''}${m.name}（远程生图）`,
      }
    }),
    ...(Object.keys(engines) as Engine[]).map((k) => ({
      value: encodeTargetKey({ kind: 'local', engine: k }),
      label: engines[k] + (localStatus && !localStatus[k] ? '（未安装）' : ''),
    })),
  ]

  return (
    <div className="plan-card">
      <div className="plan-card-head">
        <Wand2 size={14} />
        <strong>生图方案</strong>
        <span className="plan-badge">{modeLabel}</span>
        {plan.targetCategory && (
          <span className="plan-badge">
            {plan.targetCategory}
            {plan.targetSubcategory ? ' / ' + plan.targetSubcategory : ''}
          </span>
        )}
      </div>
      <p className="plan-prompt">{plan.prompt}</p>
      {plan.referencePaths.length > 0 && (
        <div className="plan-refs" aria-label="参考图">
          {plan.referencePaths.map((p) => {
            const url =
              turn.urls?.get(p) ??
              snapshot?.inventory.find((item) => item.path === p)?.url
            return url ? (
              <img
                key={p}
                src={previewUrl(url)}
                alt={p}
                title={p}
                loading="lazy"
              />
            ) : (
              <small key={p} title={p}>
                缺图
              </small>
            )
          })}
        </div>
      )}
      {!turn.result && !expired && (
        <>
          <div className="plan-engine-row">
            <SelectMenu
              size="sm"
              fullWidth
              align="left"
              placement="up"
              ariaLabel="生图引擎"
              disabled={disabled || turn.planRunning}
              value={selection}
              options={options}
              onChange={(val) => {
                setSelectionTouched(true)
                setSelection(val)
                const nextDecoded = decodeTargetKey(val)
                if (nextDecoded?.kind === 'local') {
                  setModel(localPrefs.models[nextDecoded.engine] ?? '')
                  setEffort(localPrefs.efforts[nextDecoded.engine] ?? '')
                }
              }}
            />
            {!isRemote && (
              <>
                <SelectMenu
                  size="sm"
                  fullWidth
                  align="right"
                  placement="up"
                  ariaLabel="生图思考强度"
                  disabled={disabled || turn.planRunning}
                  value={effort}
                  options={[
                    { value: '', label: '强度：默认' },
                    ...engineEfforts[engine].map((lvl) => ({
                      value: lvl,
                      label: '强度：' + localEffortLabels[lvl],
                    })),
                  ]}
                  onChange={(val) => setEffort(val as LocalEffort | '')}
                />
                <input
                  type="text"
                  className="ui-input sm plan-model-input"
                  aria-label="生图模型（可选）"
                  placeholder="CLI 默认模型"
                  disabled={disabled || turn.planRunning}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                />
              </>
            )}
          </div>
          {!isRemote && !stamp && (
            <small className="dock-warn" role="status">
              未检测到 {engines[engine]} CLI，请先安装并登录。
            </small>
          )}
          {editUnsupported && (
            <small className="dock-warn" role="alert">
              当前远程生图模型未启用参考图编辑，请切换支持改图的模型或本机 CLI。
            </small>
          )}
          {invalidModel && (
            <small className="dock-warn" role="alert">
              模型 ID 仅支持字母、数字及 . _ : / -，且不能以 - 开头。
            </small>
          )}
          <div className="plan-actions">
            {turn.planRunning && onCancelPlan ? (
              <button className="btn" onClick={onCancelPlan}>
                停止生成
              </button>
            ) : (
              <button
                className="btn"
                disabled={disabled || turn.planRunning}
                onClick={onCancel}
              >
                取消
              </button>
            )}
            <button
              className="btn primary"
              disabled={disabled || !canSubmit || turn.planRunning}
              onClick={() =>
                void onExecute(
                  isRemote
                    ? { kind: 'remote', modelId: remoteModelId }
                    : {
                        kind: 'local',
                        engine,
                        stamp: stamp!,
                        model: model.trim() || undefined,
                        effort: effort || undefined,
                      },
                )
              }
            >
              {turn.planRunning ? '生成中…' : '确认生成'}
            </button>
          </div>
        </>
      )}
      {turn.result ? (
        <small>{turn.result}</small>
      ) : expired ? (
        <small>提案已失效，请重新发送。</small>
      ) : null}
    </div>
  )
}
