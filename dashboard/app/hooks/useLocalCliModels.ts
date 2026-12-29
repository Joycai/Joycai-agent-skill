import { useEffect, useRef, useState } from 'react'
import { live } from '../sync'
import {
  engineEfforts,
  localModelPattern,
  type Engine,
  type LocalEffort,
  type LocalModelOption,
  type LocalStatus,
} from '../../shared/agent'
import {
  CUSTOM_MODEL_VALUE,
  LOCAL_CLI_PREFS_KEY,
  readLocalCliPrefs,
  type LocalCliPrefs,
} from '../components/assistant/types'

export function useLocalCliModels({
  open,
  initialized,
  choice,
  sharedLocalStatus,
  localStatusManaged = false,
}: {
  open: boolean
  initialized: boolean
  choice: string | undefined
  sharedLocalStatus?: LocalStatus
  localStatusManaged?: boolean
}) {
  const [ownLocalStatus, setLocalStatus] = useState<LocalStatus>()
  const localStatus = sharedLocalStatus ?? ownLocalStatus
  const [localPrefs, setLocalPrefs] = useState<LocalCliPrefs>({
    models: {},
    efforts: {},
  })
  const [prefsReady, setPrefsReady] = useState(false)
  const [localModels, setLocalModels] = useState<
    Partial<Record<Engine, LocalModelOption[]>>
  >({})
  const loadedModelsKey = useRef<Partial<Record<Engine, string>>>({})
  const [localModelsLoading, setLocalModelsLoading] = useState(false)
  const [localModelsError, setLocalModelsError] = useState('')
  const [localModelsReload, setLocalModelsReload] = useState<
    Record<Engine, number>
  >({ codex: 0, agy: 0 })
  const [customModelOpen, setCustomModelOpen] = useState<
    Partial<Record<Engine, boolean>>
  >({})

  useEffect(() => {
    setLocalPrefs(readLocalCliPrefs())
    setPrefsReady(true)
  }, [])

  useEffect(() => {
    if (!prefsReady) return
    try {
      localStorage.setItem(LOCAL_CLI_PREFS_KEY, JSON.stringify(localPrefs))
    } catch {
      /* Ignore storage quota or private mode errors. */
    }
  }, [localPrefs, prefsReady])

  useEffect(() => {
    if (localStatusManaged || sharedLocalStatus !== undefined || !open || !initialized) return
    let active = true
    live<LocalStatus>('localStatus', {})
      .then((res) => {
        if (active) setLocalStatus(res)
      })
      .catch(() => {
        if (active) setLocalStatus({})
      })
    return () => {
      active = false
    }
  }, [localStatusManaged, sharedLocalStatus, open, initialized])

  const local: Engine | undefined = initialized
    ? choice === 'local:codex'
      ? 'codex'
      : choice === 'local:agy'
        ? 'agy'
        : undefined
    : undefined
  const stamp = local && localStatus?.[local]
  const reloadCount = local ? localModelsReload[local] : 0

  useEffect(() => {
    if (!open || !initialized || !local || !stamp) {
      setLocalModelsLoading(false)
      setLocalModelsError('')
      return
    }
    const key = stamp + ':' + reloadCount
    if (loadedModelsKey.current[local] === key && localModels[local]) {
      setLocalModelsLoading(false)
      setLocalModelsError('')
      return
    }
    const controller = new AbortController()
    let active = true
    let started = false
    let done = false
    setLocalModelsLoading(true)
    setLocalModelsError('')
    const timer = setTimeout(() => {
      started = true
      live<{ models: LocalModelOption[] }>(
        'localModels',
        { engine: local, stamp },
        controller.signal,
      )
        .then((res) => {
          if (!active || controller.signal.aborted) return
          loadedModelsKey.current[local] = key
          setLocalModels((prev) => ({
            ...prev,
            [local]: Array.isArray(res.models) ? res.models : [],
          }))
        })
        .catch((e) => {
          if (!active || controller.signal.aborted) return
          setLocalModelsError(e instanceof Error ? e.message : '无法加载模型列表')
        })
        .finally(() => {
          done = true
          if (active && !controller.signal.aborted) setLocalModelsLoading(false)
        })
    }, 0)
    return () => {
      active = false
      clearTimeout(timer)
      if (started && !done) controller.abort()
      setLocalModelsLoading(false)
    }
  }, [open, initialized, local, stamp, reloadCount])

  const engineModels = local ? (localModels[local] ?? []) : []
  const localModel = local ? (localPrefs.models[local] ?? '').trim() : ''
  const localModelInvalid =
    !!local && !!localModel && !localModelPattern.test(localModel)
  const rawEffort = local ? (localPrefs.efforts[local] ?? '') : ''
  const localEffort: LocalEffort | '' =
    local && rawEffort && engineEfforts[local].includes(rawEffort)
      ? rawEffort
      : ''
  const modelInList =
    !!localModel && engineModels.some((m) => m.id === localModel)
  const showCustomModel =
    !!local && (!!customModelOpen[local] || (!!localModel && !modelInList))
  const selectModelValue = !local
    ? ''
    : showCustomModel
      ? CUSTOM_MODEL_VALUE
      : localModel

  return {
    local,
    localStatus,
    localPrefs,
    setLocalPrefs,
    localModels,
    localModelsLoading,
    localModelsError,
    localModelsReload,
    setLocalModelsReload,
    customModelOpen,
    setCustomModelOpen,
    stamp,
    engineModels,
    localModel,
    localModelInvalid,
    localEffort,
    modelInList,
    showCustomModel,
    selectModelValue,
  }
}
