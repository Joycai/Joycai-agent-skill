import {
  engineEfforts,
  engines,
  localModelPattern,
  type Engine,
  type LocalEffort,
  type LocalMode,
  type LocalRoute,
} from '../../../shared/agent.ts'
import { SyncError } from '../../core/errors.ts'

export type RawLocalRouteInput = {
  engine?: unknown
  stamp?: unknown
  mode?: unknown
  model?: unknown
  effort?: unknown
  authorized?: unknown
}

export function validateLocalRoute<M extends LocalMode = LocalMode>(
  local: RawLocalRouteInput | undefined | null,
  options?: {
    requireMode?: boolean
    allowedModes?: readonly M[]
    errorMessage?: string
  },
): LocalRoute & { mode: M } {
  const errMsg = options?.errorMessage ?? '请重新选择本机代理并确认本次授权。'
  if (
    !local ||
    local.authorized !== true ||
    typeof local.engine !== 'string' ||
    !Object.hasOwn(engines, local.engine) ||
    typeof local.stamp !== 'string' ||
    !/^[a-f0-9]{64}$/.test(local.stamp)
  ) {
    throw new SyncError(errMsg, 400)
  }
  const engine = local.engine as Engine
  const modeRaw = local.mode ?? 'organize'
  if (
    (options?.requireMode && local.mode === undefined) ||
    (modeRaw !== 'organize' && modeRaw !== 'generate' && modeRaw !== 'edit') ||
    (options?.allowedModes && !options.allowedModes.includes(modeRaw as M))
  ) {
    throw new SyncError(errMsg, 400)
  }
  if (
    local.model !== undefined &&
    (typeof local.model !== 'string' || !localModelPattern.test(local.model))
  ) {
    throw new SyncError('本机模型名称无效。', 400)
  }
  if (
    local.effort !== undefined &&
    (typeof local.effort !== 'string' ||
      !engineEfforts[engine].includes(local.effort as LocalEffort))
  ) {
    throw new SyncError('该本机代理不支持所选思考强度。', 400)
  }
  return {
    engine,
    stamp: local.stamp,
    mode: modeRaw as M,
    ...(local.model !== undefined ? { model: local.model } : {}),
    ...(local.effort !== undefined
      ? { effort: local.effort as LocalEffort }
      : {}),
    authorized: true,
  }
}
