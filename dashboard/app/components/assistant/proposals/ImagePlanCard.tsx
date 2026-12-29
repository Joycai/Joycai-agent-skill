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
import { previewUrl } from '../../../browser-library'
import type { Snapshot } from '../../../sync'
import { SelectMenu } from '../../ui'
import type { LocalCliPrefs, Turn } from '../types'

export function ImagePlanCard({
  plan,
  turn,
  snapshot,
  localStatus,
  defaultEngine,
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
  localPrefs: LocalCliPrefs
  disabled: boolean
  expired: boolean
  onCancel: () => void
  onCancelPlan?: () => void
  onExecute: (
    engine: Engine,
    stamp: string,
    model?: string,
    effort?: LocalEffort,
  ) => Promise<void>
}) {
  const initialEngine: Engine =
    defaultEngine && localStatus?.[defaultEngine]
      ? defaultEngine
      : localStatus?.agy
        ? 'agy'
        : localStatus?.codex
          ? 'codex'
          : (defaultEngine ?? 'agy')
  const [engine, setEngine] = useState<Engine>(initialEngine)
  const [engineTouched, setEngineTouched] = useState(false)
  const [model, setModel] = useState<string>(
    localPrefs.models[initialEngine] ?? '',
  )
  const [effort, setEffort] = useState<LocalEffort | ''>(
    localPrefs.efforts[initialEngine] ?? '',
  )
  useEffect(() => {
    if (engineTouched || localStatus?.[engine]) return
    const next: Engine | undefined =
      defaultEngine && localStatus?.[defaultEngine]
        ? defaultEngine
        : localStatus?.agy
          ? 'agy'
          : localStatus?.codex
            ? 'codex'
            : undefined
    if (next && next !== engine) {
      setEngine(next)
      setModel(localPrefs.models[next] ?? '')
      setEffort(localPrefs.efforts[next] ?? '')
    }
  }, [localStatus, defaultEngine, engine, engineTouched, localPrefs])
  const stamp = localStatus?.[engine]
  const invalidModel = !!model.trim() && !localModelPattern.test(model.trim())
  const modeLabel =
    plan.mode === 'edit'
      ? '改图'
      : plan.referencePaths.length > 0
        ? '基于参考图生成'
        : '文生图'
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
              value={engine}
              options={(Object.keys(engines) as Engine[]).map((k) => ({
                value: k,
                label:
                  engines[k] + (localStatus && !localStatus[k] ? '（未安装）' : ''),
              }))}
              onChange={(val) => {
                const next = val as Engine
                setEngineTouched(true)
                setEngine(next)
                setModel(localPrefs.models[next] ?? '')
                setEffort(localPrefs.efforts[next] ?? '')
              }}
            />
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
          </div>
          {!stamp && (
            <small className="dock-warn" role="status">
              未检测到 {engines[engine]} CLI，请先安装并登录。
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
              disabled={disabled || !stamp || invalidModel || turn.planRunning}
              onClick={() =>
                void onExecute(
                  engine,
                  stamp!,
                  model.trim() || undefined,
                  effort || undefined,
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
