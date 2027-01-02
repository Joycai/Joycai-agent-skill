import {
  engineEfforts,
  engines,
  localModelPattern,
  type Engine,
  type LocalEffort,
  type LocalStatus,
} from '../../shared/agent'
import { resolveProtocolEndpoint } from '../../shared/model-presets'
import type { ProviderState } from '../../shared/providers'
import { readLocalCliPrefs } from '../components/assistant/types'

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

export type DecodedTargetKey =
  | { kind: 'local'; engine: Engine }
  | { kind: 'remote'; modelId: string }

export function encodeTargetKey(target: DecodedTargetKey): string {
  return target.kind === 'local'
    ? `local:${target.engine}`
    : `remote:${target.modelId}`
}

export function decodeTargetKey(key: string): DecodedTargetKey | null {
  if (key.startsWith('local:')) {
    const engine = key.slice('local:'.length)
    if (engine === 'agy' || engine === 'codex') {
      return { kind: 'local', engine }
    }
    return null
  }
  if (key.startsWith('remote:')) {
    const modelId = key.slice('remote:'.length)
    return modelId ? { kind: 'remote', modelId } : null
  }
  return null
}

export function buildAiIndexTargets(
  providers: ProviderState | null,
  localStatus: LocalStatus | undefined,
): AiIndexTarget[] {
  const targets: AiIndexTarget[] = []
  if (providers) {
    const providerMap = new Map(providers.providers.map((p) => [p.id, p]))
    for (const m of providers.models) {
      if (!m.verifiedAt || m.category === 'image') continue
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
    targets.push({
      kind: 'local',
      id: 'local:agy',
      label: `${engines.agy} · 本机 CLI`,
      engine: 'agy',
      stamp: localStatus.agy,
    })
  }
  if (localStatus?.codex) {
    targets.push({
      kind: 'local',
      id: 'local:codex',
      label: `${engines.codex} · 本机 CLI`,
      engine: 'codex',
      stamp: localStatus.codex,
    })
  }
  return targets
}

export function resolveSelectedAiTarget(
  targets: AiIndexTarget[],
  aiTargetId: string,
  defaultModelId?: string | null,
) {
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
  const rawModel = prefs.models[target.engine]
  const model = typeof rawModel === 'string' ? rawModel.trim() : ''
  const rawEffort = prefs.efforts[target.engine]
  const effort =
    rawEffort && engineEfforts[target.engine].includes(rawEffort)
      ? rawEffort
      : undefined
  return {
    ...target,
    ...(model && localModelPattern.test(model) ? { model } : {}),
    ...(effort ? { effort } : {}),
  }
}
