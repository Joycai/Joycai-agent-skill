import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Tags,
  ChartNoAxesColumn,
  CheckCheck,
  ImagePlus,
  ArrowRight,
} from 'lucide-react'
import BatchPanel from './batch-panel'
import { Sample, Meta, Change, propose } from '../shared/library'
import { previewUrl } from './browser-library'

import { HttpError, live, type Snapshot } from './sync'
import type { CatalogScope } from '../shared/catalog'
import { readTargets, useAssistantRows } from './use-assistant-rows'
import {
  getEffectiveVisionVerifiedAt,
  type ProviderState,
} from '../shared/providers'
import { resolveProtocolEndpoint } from '../shared/model-presets'
import type {
  AiTaskRecord,
  AssistantRunTaskResult,
  ImagePlanTaskResult,
} from '../shared/tasks'
import {
  visionLimit,
  engines,
  localEffortLabels,
  type LocalStatus,
  type Artwork,
  type LocalMode,
  type RunKey,
  type Proposal,
} from '../shared/agent'
import { AssistantDock } from './components/assistant/AssistantDock'
import { AssistantHeader } from './components/assistant/AssistantHeader'
import { ProposalCardRenderer } from './components/assistant/proposals/ProposalCardRenderer'
import { Matches, Ribbon, TurnHeader } from './components/assistant/TurnTimeline'
import { rejectRun, type Turn } from './components/assistant/types'
import { useAssistantAttachments } from './hooks/useAssistantAttachments'
import { useLocalCliModels } from './hooks/useLocalCliModels'
import { POLL_INTERVALS } from './lib/constants'

export default function Assistant({
  open,
  onSelect,
  meta,
  scope,
  catalog,
  selected,
  close,
  save,
  busy,
  providers,
  snapshot,
  settings,
  approve,
  localStatus: sharedLocalStatus,
  localStatusManaged = false,
  backgroundTasks = [],
  onTasksMutated,
  focusRequest,
}: {
  open: boolean
  onSelect: (ids: string[]) => void
  meta: Meta
  scope: Sample[]
  catalog?: CatalogScope
  selected: boolean
  close: () => void
  busy: boolean
  save: (changes: Change[]) => Promise<boolean>
  snapshot: Snapshot | null
  providers: ProviderState | null
  settings: () => void
  approve: (key: Proposal, changes: Change[]) => Promise<boolean>
  localStatus?: LocalStatus
  localStatusManaged?: boolean
  backgroundTasks?: AiTaskRecord[]
  onTasksMutated?: () => void
  focusRequest?: {
    seq: number
    projectId?: string
    tab: 'chat' | 'batch'
    taskId?: string
  } | null
}) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [previewed, setPreviewed] = useState<string>()
  const [draft, setDraft] = useState('')
  const [choice, setChoice] = useState<string>()
  const [localMode, setLocalMode] = useState<LocalMode>('organize')
  const [authorization, setAuthorization] = useState('')
  const [consent, setConsent] = useState('')
  const [visionConsent, setVisionConsent] = useState('')
  const [allowProjectRefs, setAllowProjectRefs] = useState(false)
  const [sending, setSending] = useState(false)
  const activeRunTaskIds = turns
    .filter((t) => t.taskId && t.taskRunning)
    .map((t) => t.taskId!)
  const activePlanTaskIds = turns
    .filter((t) => t.planTaskId && t.planRunning)
    .map((t) => t.planTaskId!)
  const hasRunningPlan = turns.some((t) => Boolean(t.planRunning))
  const runActive = sending || activeRunTaskIds.length > 0
  const running = runActive || hasRunningPlan
  const [batch, setBatch] = useState(false)
  const [showInfo, setShowInfo] = useState(false)
  const thread = useRef('')
  const active = useRef<{
    key?: RunKey
    taskId?: string
    controller?: AbortController
  } | null>(null)
  const localAbortRef = useRef<AbortController | null>(null)
  const planAbortRef = useRef<AbortController | null>(null)
  const hydratedTasksRef = useRef<Set<string>>(new Set())
  const mountedRef = useRef(true)
  const prevProjectIdRef = useRef<string | undefined>(snapshot?.id)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const lastFocusSeqRef = useRef(0)
  const onTasksMutatedRef = useRef(onTasksMutated)
  useLayoutEffect(() => {
    onTasksMutatedRef.current = onTasksMutated
  })
  const conversationRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const end = useRef<HTMLDivElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)

  const {
    local,
    localStatus,
    localPrefs,
    setLocalPrefs,
    localModelsLoading,
    localModelsError,
    setLocalModelsReload,
    setCustomModelOpen,
    stamp,
    engineModels,
    localModel,
    localModelInvalid,
    localEffort,
    showCustomModel,
    selectModelValue,
  } = useLocalCliModels({
    open,
    initialized: !!snapshot?.initialized,
    choice,
    sharedLocalStatus,
    localStatusManaged,
  })

  const generate = !!local && localMode === 'generate'
  const editImage = !!local && localMode === 'edit'
  const media = generate || editImage
  const available =
    providers?.models.filter((m) => m.verifiedAt && m.category !== 'image') ??
    []
  const availableImageModels =
    providers?.models.filter((m) => m.verifiedAt && m.category === 'image') ??
    []
  const model = snapshot?.initialized
    ? available.find((m) => m.id === (choice ?? providers?.defaultModelId))
    : undefined
  const provider = providers?.providers.find((p) => p.id === model?.providerId)
  const route = model && provider
  const effectiveBatch = Boolean(snapshot?.initialized && batch)

  const {
    attachments,
    uploading,
    uploadError,
    dragging,
    fileInput,
    addFiles,
    removeAttachment,
    handlePaste,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    clearAttachments,
    resetAttachments,
  } = useAssistantAttachments({
    snapshot,
    thread,
    media,
    enabled: Boolean(local || route),
    running,
    busy,
  })
  const count = generate
    ? selected
      ? (catalog?.count ?? scope.length)
      : 0
    : (catalog?.count ?? scope.length)
  const hasAttachments = attachments.length > 0
  const attachmentKey = attachments.map((a) => a.uploadId).join(',')
  const modelEndpoint =
    provider && model
      ? resolveProtocolEndpoint(provider, model.protocol, model.model)
      : ''
  const effectiveVision = getEffectiveVisionVerifiedAt(model)
  // Large selections can only run in the batch panel. Never stringify
  // thousands of paths while the user types in the conversation composer.
  const disclosure =
    local && stamp && (media ? count <= visionLimit : count <= 100)
      ? JSON.stringify([
          local,
          stamp,
          localMode,
          localModel,
          localEffort,
          snapshot?.id,
          snapshot?.fingerprint,
          generate && !count ? null : (catalog ?? scope.map((s) => s.sample_id)),
          attachmentKey,
        ])
      : route && count <= 100
        ? JSON.stringify([
            model.id,
            model.verifiedAt,
            effectiveVision,
            model.model,
            provider.routeId,
            modelEndpoint,
            snapshot?.id,
            snapshot?.fingerprint,
            meta.revision,
            selected,
            catalog ?? scope.map((s) => s.sample_id),
            attachmentKey,
          ])
        : ''
  const notes = !media && !!disclosure && disclosure === consent
  const vision =
    !media &&
    (!!local || !!effectiveVision) &&
    disclosure === visionConsent &&
    !!disclosure &&
    ((count > 0 && count <= 100) || hasAttachments)
  const scopeName = selected ? '已选样本' : '当前视图'
  const targets = useAssistantRows(
    snapshot,
    open &&
      !batch &&
      ((vision && count <= visionLimit) ||
        (media && selected && count > 0 && count <= visionLimit))
      ? catalog
      : undefined,
  )
  const preview =
    vision && count <= visionLimit && !turns.length
      ? (targets.data?.samples ?? (catalog ? [] : scope)).map((sample) => ({
          sample,
          url: (targets.data?.inventory ?? snapshot?.inventory)?.find(
            (item) => item.path === sample.path,
          )?.url,
        }))
      : []
  const disabled =
    busy ||
    running ||
    uploading ||
    (!generate && !count && !hasAttachments) ||
    (generate && count > visionLimit) ||
    (!!(local || route) && !media && count > 100) ||
    (editImage && (!selected || count < 1 || count > visionLimit))
  const permission = JSON.stringify([disclosure, vision, notes])
  const sendDisabled =
    disabled ||
    localModelInvalid ||
    !!(
      ((vision && count <= visionLimit) || (media && count > 0)) &&
      catalog &&
      !targets.data
    ) ||
    !!(
      !local &&
      route &&
      hasAttachments &&
      (!effectiveVision || !vision)
    ) ||
    !!(local && (!stamp || authorization !== permission))
  const last = turns.at(-1)
  const pending = last?.proposal && !last.result ? last.proposal : undefined
  const reviewingImage = !!(pending && last?.artwork)
  // Returning to an earlier selection must not restore a previous consent.
  useEffect(() => {
    setConsent('')
    setVisionConsent('')
    setAllowProjectRefs(false)
  }, [disclosure, open, batch])
  useEffect(() => setAuthorization(''), [permission, open, batch])
  useEffect(() => {
    if (turns.length && conversationRef.current && stickToBottomRef.current) {
      conversationRef.current.scrollTop = conversationRef.current.scrollHeight
    }
  }, [turns, previewed, open, batch])
  const turnsRef = useRef(turns)
  turnsRef.current = turns
  const hydratingTasksRef = useRef<Set<string>>(new Set())

  // Reset conversation state when switching between projects
  useEffect(() => {
    if (prevProjectIdRef.current === snapshot?.id) return
    prevProjectIdRef.current = snapshot?.id
    localAbortRef.current?.abort()
    localAbortRef.current = null
    planAbortRef.current?.abort()
    planAbortRef.current = null
    active.current?.controller?.abort()
    active.current = null
    setSending(false)
    hydratedTasksRef.current.clear()
    hydratingTasksRef.current.clear()
    thread.current = ''
    setTurns([])
  }, [snapshot?.id])

  function stopTask(taskId: string) {
    setTurns((prev) =>
      prev.map((t) =>
        t.taskId === taskId
          ? {
              ...t,
              taskRunning: false,
              status: '',
              error: true,
              text: t.text || '已停止，未应用修改。',
            }
          : t.planTaskId === taskId
            ? {
                ...t,
                planRunning: false,
                status: '',
                text: t.text || '已停止生成。',
              }
            : t,
      ),
    )
    if (active.current?.taskId === taskId) {
      active.current.controller?.abort()
      active.current = null
    }
    void live('cancelTask', { taskId })
      .catch(() => null)
      .finally(() => onTasksMutatedRef.current?.())
  }

  function stop() {
    localAbortRef.current?.abort()
    localAbortRef.current = null
    planAbortRef.current?.abort()
    planAbortRef.current = null
    const a = active.current
    active.current = null
    const cancelledTaskIds = new Set<string>()
    const currentTurns = turnsRef.current
    if (a) {
      a.controller?.abort()
      if (a.taskId) {
        if (currentTurns.some((t) => t.taskId === a.taskId && t.taskRunning)) {
          cancelledTaskIds.add(a.taskId)
        }
      } else if (a.key) {
        void rejectRun(a.key).finally(() => onTasksMutatedRef.current?.())
      }
    }
    let hasUnstartedPlan = false
    for (const t of currentTurns) {
      if (t.taskId && t.taskRunning) {
        cancelledTaskIds.add(t.taskId)
      }
      if (t.planTaskId && t.planRunning) {
        cancelledTaskIds.add(t.planTaskId)
      } else if (t.planRunning) {
        hasUnstartedPlan = true
      }
    }
    if (cancelledTaskIds.size || hasUnstartedPlan) {
      setTurns((prev) =>
        prev.map((t) =>
          t.taskId && t.taskRunning && cancelledTaskIds.has(t.taskId)
            ? {
                ...t,
                taskRunning: false,
                status: '',
                error: true,
                text: t.text || '已停止，未应用修改。',
              }
            : t.planTaskId && t.planRunning && cancelledTaskIds.has(t.planTaskId)
              ? {
                  ...t,
                  planRunning: false,
                  status: '',
                  text: t.text || '已停止生成。',
                }
              : t.planRunning && !t.planTaskId
                ? {
                    ...t,
                    planRunning: false,
                    status: '',
                  }
                : t,
        ),
      )
      for (const targetTaskId of cancelledTaskIds) {
        void live('cancelTask', { taskId: targetTaskId })
          .catch(() => null)
          .finally(() => onTasksMutatedRef.current?.())
      }
    }
    setSending(false)
  }

  useEffect(() => {
    return () => {
      // Only abort local pre-request controllers; background server tasks stay alive.
      localAbortRef.current?.abort()
      localAbortRef.current = null
      planAbortRef.current?.abort()
      planAbortRef.current = null
    }
  }, [])

  // Handle explicit focus requests from the top-bar task indicator
  useEffect(() => {
    if (!focusRequest || focusRequest.seq === lastFocusSeqRef.current) return
    if (
      focusRequest.projectId &&
      snapshot?.id &&
      focusRequest.projectId !== snapshot.id
    )
      return
    lastFocusSeqRef.current = focusRequest.seq
    setBatch(focusRequest.tab === 'batch' && Boolean(snapshot?.initialized))
    if (focusRequest.tab === 'chat' && conversationRef.current) {
      conversationRef.current.scrollTop = conversationRef.current.scrollHeight
    }
  }, [focusRequest, snapshot?.id, snapshot?.initialized])

  // Hydrate running / needs_review background assistant tasks after reload or switch
  useEffect(() => {
    if (!snapshot?.id || !backgroundTasks.length) return
    const currentTurns = turnsRef.current
    const candidates = backgroundTasks.filter(
      (t) =>
        t.projectId === snapshot.id &&
        (t.kind === 'assistant_run' || t.kind === 'image_plan') &&
        (t.status === 'running' || t.status === 'needs_review') &&
        !hydratedTasksRef.current.has(t.taskId) &&
        !hydratingTasksRef.current.has(t.taskId) &&
        !currentTurns.some(
          (turn) =>
            turn.taskId === t.taskId ||
            turn.planTaskId === t.taskId ||
            (t.runId && turn.runKey?.runId === t.runId),
        ),
    )
    if (!candidates.length) return
    const targetProjectId = snapshot.id
    for (const candidate of candidates) {
      hydratingTasksRef.current.add(candidate.taskId)
      void live<{ task: AiTaskRecord }>('getTask', { taskId: candidate.taskId })
        .then(({ task }) => {
          if (!mountedRef.current || prevProjectIdRef.current !== targetProjectId)
            return
          if (task.kind === 'assistant_run') {
            const res = task.result as AssistantRunTaskResult | undefined
            if (!res && task.status !== 'running') {
              hydratedTasksRef.current.add(candidate.taskId)
              return
            }
            if (res?.thread) thread.current = res.thread
            const runKey =
              res?.thread && res?.runId
                ? {
                    id: task.projectId,
                    thread: res.thread,
                    runId: res.runId,
                  }
                : task.thread && task.runId
                  ? {
                      id: task.projectId,
                      thread: task.thread,
                      runId: task.runId,
                    }
                  : undefined
            const nextTurn: Turn = {
              id: `task:${task.taskId}`,
              taskId: task.taskId,
              taskRunning: task.status === 'running',
              runKey,
              user: res?.query ?? task.title,
              source: res?.source ?? task.subtitle,
              text: res?.text ?? '',
              status: task.status === 'running' ? task.progress.stage : '',
              tokens: res?.tokens,
              matches: res?.matches,
              descriptions: res?.descriptions,
              proposal: res?.proposal,
              changes: res?.changes ?? [],
              deletions: res?.deletions,
              artwork: res?.artwork,
              imagePlan: res?.imagePlan,
              imports: res?.imports,
              replacements: res?.replacements,
              rev: meta.revision,
              fingerprint: snapshot.fingerprint,
              previous: new Map(
                (snapshot.meta.samples ?? []).map((s) => [s.path, s]),
              ),
              urls: new Map(
                snapshot.inventory.map((item) => [item.path, item.url]),
              ),
            }
            if (task.status === 'running' || task.status === 'needs_review') {
              active.current = { key: runKey, taskId: task.taskId }
            }
            hydratedTasksRef.current.add(candidate.taskId)
            setTurns((prev) =>
              prev.some(
                (p) =>
                  p.taskId === task.taskId ||
                  (res?.runId && p.runKey?.runId === res.runId),
              )
                ? prev
                : [...prev, nextTurn],
            )
          } else if (task.kind === 'image_plan') {
            if (task.status === 'running') {
              const nextTurn: Turn = {
                id: `plan:${task.taskId}`,
                planTaskId: task.taskId,
                runKey:
                  task.thread && task.runId
                    ? {
                        id: task.projectId,
                        thread: task.thread,
                        runId: task.runId,
                      }
                    : undefined,
                user: task.title,
                source: task.subtitle,
                text: '',
                status: task.progress.stage,
                changes: [],
                planRunning: true,
                rev: meta.revision,
                fingerprint: snapshot.fingerprint,
                previous: new Map(),
              }
              hydratedTasksRef.current.add(candidate.taskId)
              setTurns((prev) =>
                prev.some((p) => p.planTaskId === task.taskId)
                  ? prev
                  : [...prev, nextTurn],
              )
              return
            }
            if (!task.result) {
              hydratedTasksRef.current.add(candidate.taskId)
              return
            }
            const res = task.result as ImagePlanTaskResult
            if (res.thread) thread.current = res.thread
            const runKey = {
              id: task.projectId,
              thread: res.thread,
              runId: res.runId,
            }
            active.current = { key: runKey, taskId: task.taskId }
            const nextTurn: Turn = {
              id: `plan:${task.taskId}`,
              planTaskId: task.taskId,
              runKey,
              user: '执行生图方案',
              source: task.subtitle,
              text: res.text,
              status: '',
              proposal: res.proposal,
              artwork: res.artwork,
              changes: res.changes ?? [],
              ...(res.deletions?.length ? { deletions: res.deletions } : {}),
              ...(res.imports?.length ? { imports: res.imports } : {}),
              ...(res.replacements?.length
                ? { replacements: res.replacements }
                : {}),
              planRunning: false,
              rev: meta.revision,
              fingerprint: snapshot.fingerprint,
              previous: new Map(),
            }
            hydratedTasksRef.current.add(candidate.taskId)
            setTurns((prev) =>
              prev.some((p) => p.planTaskId === task.taskId)
                ? prev
                : [...prev, nextTurn],
            )
          }
        })
        .catch(() => {
          // Leave unhydrated so next effect pass can retry
        })
        .finally(() => {
          hydratingTasksRef.current.delete(candidate.taskId)
        })
    }
  }, [snapshot?.id, backgroundTasks, meta.revision, snapshot?.fingerprint])

  // Poll ALL active background assistant / image plan tasks concurrently
  const pollingIdsKey = Array.from(
    new Set([...activeRunTaskIds, ...activePlanTaskIds]),
  ).join(',')

  useEffect(() => {
    const pollingIds = pollingIdsKey ? pollingIdsKey.split(',') : []
    if (!pollingIds.length) return
    let mounted = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let failureCount = 0

    async function pollOne(pollingId: string): Promise<boolean> {
      const { task } = await live<{ task: AiTaskRecord }>('getTask', {
        taskId: pollingId,
      })
      if (!mounted) return false
      if (task.kind === 'image_plan') {
        if (task.status === 'running') {
          setTurns((prev) =>
            prev.map((t) =>
              t.planTaskId === task.taskId
                ? { ...t, status: task.progress.stage, planRunning: true }
                : t,
            ),
          )
          return true
        }
        if (task.status === 'needs_review' && task.result) {
          const res = task.result as ImagePlanTaskResult
          active.current = {
            key: { id: task.projectId, thread: res.thread, runId: res.runId },
            taskId: task.taskId,
          }
          setTurns((prev) =>
            prev.map((t) =>
              t.planTaskId === task.taskId
                ? {
                    ...t,
                    planRunning: false,
                    status: '',
                    imagePlan: undefined,
                    proposal: res.proposal,
                    artwork: res.artwork,
                    changes: res.changes ?? t.changes,
                    deletions: res.deletions ?? t.deletions,
                    imports: res.imports ?? t.imports,
                    replacements: res.replacements ?? t.replacements,
                    text: res.text || t.text,
                  }
                : t,
            ),
          )
          onTasksMutatedRef.current?.()
          return false
        }
        setTurns((prev) =>
          prev.map((t) =>
            t.planTaskId === task.taskId
              ? {
                  ...t,
                  planRunning: false,
                  status: '',
                  error: task.status === 'failed',
                  text:
                    task.status === 'cancelled'
                      ? '已停止生成。'
                      : task.error || '执行生图方案失败。',
                }
              : t,
          ),
        )
        onTasksMutatedRef.current?.()
        return false
      }
      if (task.kind === 'assistant_run') {
        const res = task.result as AssistantRunTaskResult | undefined
        if (task.status === 'running') {
          setTurns((prev) =>
            prev.map((t) =>
              t.taskId === task.taskId
                ? {
                    ...t,
                    taskRunning: true,
                    text: res?.text ?? t.text,
                    status: res?.text ? '' : task.progress.stage,
                    tokens: res?.tokens ?? t.tokens,
                    matches: res?.matches ?? t.matches,
                    descriptions: res?.descriptions ?? t.descriptions,
                  }
                : t,
            ),
          )
          return true
        }
        setTurns((prev) =>
          prev.map((t) => {
            if (t.taskId !== task.taskId) return t
            if (task.status === 'cancelled') {
              return {
                ...t,
                taskRunning: false,
                status: '',
                error: true,
                text: '已停止，未应用修改。',
              }
            }
            if (task.status === 'failed') {
              return {
                ...t,
                taskRunning: false,
                status: '',
                error: true,
                text: task.error || '请求未完成。',
              }
            }
            return {
              ...t,
              taskRunning: false,
              status: '',
              text: res?.text ?? t.text,
              tokens: res?.tokens ?? t.tokens,
              matches: res?.matches ?? t.matches,
              descriptions: res?.descriptions ?? t.descriptions,
              proposal: res?.proposal,
              artwork: res?.artwork,
              changes: res?.changes ?? [],
              deletions: res?.deletions,
              imagePlan: res?.imagePlan,
              imports: res?.imports,
              replacements: res?.replacements,
            }
          }),
        )
        if (
          active.current?.taskId === task.taskId &&
          task.status !== 'needs_review'
        ) {
          active.current = null
        }
        onTasksMutatedRef.current?.()
        return false
      }
      return false
    }

    async function poll() {
      if (!mounted) return
      let anyStillRunning = false
      let anyTransientError = false
      await Promise.all(
        pollingIds.map(async (id) => {
          try {
            const still = await pollOne(id)
            if (still) anyStillRunning = true
          } catch (e) {
            if (
              e instanceof HttpError &&
              (e.status === 404 || e.status === 401 || e.status === 403)
            ) {
              if (active.current?.taskId === id) active.current = null
              setTurns((prev) =>
                prev.map((t) =>
                  t.taskId === id
                    ? { ...t, taskRunning: false, status: '任务已清理' }
                    : t.planTaskId === id
                      ? { ...t, planRunning: false }
                      : t,
                ),
              )
            } else {
              anyTransientError = true
              anyStillRunning = true
            }
          }
        }),
      )
      if (!mounted || !anyStillRunning) return
      if (anyTransientError) {
        failureCount++
        if (failureCount >= 6) {
          setTurns((prev) =>
            prev.map((t) =>
              t.taskRunning && pollingIds.includes(t.taskId ?? '')
                ? {
                    ...t,
                    taskRunning: false,
                    status: '网络异常，已暂停轮询，请刷新重试',
                    error: true,
                    text: t.text || '网络异常，已暂停轮询任务状态，请刷新重试。',
                  }
                : t.planRunning && pollingIds.includes(t.planTaskId ?? '')
                  ? {
                      ...t,
                      planRunning: false,
                      status: '网络异常，已暂停轮询，请刷新重试',
                      error: true,
                      text: t.text || '网络异常，已暂停轮询任务状态。',
                    }
                  : t,
            ),
          )
          return
        }
        const delay = Math.min(
          POLL_INTERVALS.assistantActiveMs * 2 ** (failureCount - 1),
          POLL_INTERVALS.assistantMaxBackoffMs,
        )
        timer = setTimeout(poll, delay)
      } else {
        failureCount = 0
        timer = setTimeout(poll, POLL_INTERVALS.assistantActiveMs)
      }
    }

    timer = setTimeout(poll, POLL_INTERVALS.assistantInitialMs)
    return () => {
      mounted = false
      if (timer) clearTimeout(timer)
    }
  }, [pollingIdsKey])
  useEffect(() => {
    if (!pending) return
    const pendingRunId = pending.runId
    function expire() {
      setTurns((prev) =>
        prev.map((t) =>
          t.proposal?.runId === pendingRunId
            ? { ...t, result: '提案已失效，请重新发送。' }
            : t,
        ),
      )
    }
    if (
      last?.rev !== meta.revision ||
      last.fingerprint !== snapshot?.fingerprint
    )
      return expire()
    const timer = setTimeout(expire, Math.max(0, pending.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [
    pending,
    meta.revision,
    last?.rev,
    last?.fingerprint,
    snapshot?.fingerprint,
  ])
  function updateTurnById(turnId: string, patch: Partial<Turn>) {
    setTurns((t) =>
      t.map((turn) => (turn.id === turnId ? { ...turn, ...patch } : turn)),
    )
  }
  function updateAt(index: number, patch: Partial<Turn>) {
    setTurns((t) =>
      t.map((turn, i) => (i === index ? { ...turn, ...patch } : turn)),
    )
  }
  function clear() {
    const prevTurns = turnsRef.current
    stop()
    for (const t of prevTurns) {
      if (t.result) continue
      if (t.taskId) {
        void live('dismissTask', {
          taskId: t.taskId,
          resolution: 'dismissed',
        })
          .catch(() => null)
          .finally(() => onTasksMutatedRef.current?.())
      }
      if (t.planTaskId) {
        void live('dismissTask', {
          taskId: t.planTaskId,
          resolution: 'dismissed',
        })
          .catch(() => null)
          .finally(() => onTasksMutatedRef.current?.())
      }
      if (t.runKey) {
        void rejectRun(t.runKey).catch(() => null)
      }
    }
    hydratedTasksRef.current.clear()
    hydratingTasksRef.current.clear()
    clearAttachments()
    setTurns([])
    setConsent('')
    setVisionConsent('')
    setAllowProjectRefs(false)
    setAuthorization('')
    thread.current = ''
  }
  function suggest(text: string) {
    if (!local) return void send(text)
    setDraft(text)
    editor.current?.focus()
  }
  async function send(input: string) {
    const query = input.trim()
    if (!query || sendDisabled) return
    stop()
    const turnId = crypto.randomUUID()
    const base = {
      id: turnId,
      user: query,
      rev: meta.revision,
      fingerprint: snapshot?.fingerprint,
      previous: new Map((catalog ? [] : scope).map((s) => [s.path, s])),
    }
    setDraft('')
    if ((!local && (!model || !provider)) || !snapshot) {
      if (catalog && snapshot) {
        const controller = new AbortController()
        active.current = { controller }
        setSending(true)
        setTurns((t) => [
          ...t,
          { ...base, text: '', status: '正在整理…', changes: [] },
        ])
        try {
          const { text, changes, previous } = await live<{
            text: string
            changes: Change[]
            previous: Sample[]
          }>(
            'propose',
            {
              id: snapshot.id,
              known: snapshot.fingerprint,
              ...catalog,
              instruction: query,
            },
            controller.signal,
          )
          controller.signal.throwIfAborted()
          updateTurnById(turnId, {
            status: '',
            text,
            changes,
            previous: new Map(previous.map((s) => [s.path, s])),
          })
        } catch (e) {
          updateTurnById(turnId, {
            status: '',
            error: true,
            text: controller.signal.aborted
              ? '已停止，未应用修改。'
              : e instanceof Error
                ? e.message
                : '无法读取样本。',
          })
        } finally {
          if (active.current?.controller === controller) {
            active.current = null
            setSending(false)
          }
        }
        return
      }
      setTurns((t) => [
        ...t,
        { ...base, ...propose(query, scope, meta.categories) },
      ])
      return
    }
    const turnAttachments = [...attachments]
    const sentAttachments = turnAttachments.length
      ? turnAttachments.map(
          ({ uploadId, sha256, name, width, height, bytes, mime }) => ({
            uploadId,
            sha256,
            ...(name ? { name } : {}),
            ...(width ? { width } : {}),
            ...(height ? { height } : {}),
            ...(bytes ? { bytes } : {}),
            ...(mime ? { mime } : {}),
          }),
        )
      : undefined
    resetAttachments()
    setAuthorization('')
    const targetProjectId = snapshot.id
    thread.current ||= crypto.randomUUID()
    const key = {
      id: targetProjectId,
      thread: thread.current,
      runId: crypto.randomUUID(),
    }
    const controller = new AbortController()
    localAbortRef.current = controller
    setSending(true)
    setConsent('')
    setVisionConsent('')
    setAllowProjectRefs(false)
    const sourceLabel = local
      ? engines[local] +
        (localModel ? ' · ' + localModel : '') +
        (localEffort ? ' · 强度' + localEffortLabels[localEffort] : '') +
        ' · ' +
        (generate
          ? count > 0
            ? `参考图生成 (${count})`
            : '生成图片'
          : editImage
            ? count > 1
              ? `修改图片 (${count} 图参考)`
              : '修改图片'
            : count +
              ' 张' +
              (vision
                ? count > visionLimit
                  ? ' · 分批看图'
                  : ' · 附缩略图'
                : '') +
              (turnAttachments.length
                ? ` · 附件 ${turnAttachments.length}`
                : '') +
              (notes ? ' · 含备注' : ''))
      : provider!.name +
        ' · ' +
        model!.name +
        ' · ' +
        count +
        ' 张' +
        (vision
          ? count > visionLimit
            ? ' · 分批视觉分析'
            : ' · 视觉分析'
          : '') +
        (turnAttachments.length
          ? ` · 附件 ${turnAttachments.length}`
          : '') +
        (notes ? ' · 含备注' : '')
    setTurns((t) => [
      ...t,
      {
        ...base,
        runKey: key,
        attachments: turnAttachments.length ? turnAttachments : undefined,
        text: '',
        changes: [],
        status: '正在启动后台任务…',
        source: sourceLabel,
      },
    ])
    try {
      const resolved =
        !(generate && !count) && catalog
          ? (targets.data ??
            (await readTargets(snapshot, catalog, controller.signal)))
          : undefined
      controller.signal.throwIfAborted()
      const samples = generate && !count ? [] : (resolved?.samples ?? scope)
      updateTurnById(turnId, {
        previous: new Map(samples.map((s) => [s.path, s])),
        urls: new Map(
          (resolved?.inventory ?? snapshot.inventory).map((item) => [
            item.path,
            item.url,
          ]),
        ),
      })
      const { task } = await live<{ task: AiTaskRecord }>(
        'startAgent',
        {
          source: sourceLabel,
          input: {
            ...key,
            ...(local
              ? {
                  local: {
                    engine: local,
                    stamp: stamp!,
                    mode: localMode,
                    ...(localModel ? { model: localModel } : {}),
                    ...(localEffort ? { effort: localEffort } : {}),
                    authorized: true as const,
                  },
                  sendImages: vision || editImage || (generate && count > 0),
                }
              : {
                  modelId: model!.id,
                  model: model!.model,
                  endpoint: modelEndpoint,
                  verifiedAt: model!.verifiedAt!,
                  ...(vision && {
                    sendImages: true,
                    visionVerifiedAt: effectiveVision!,
                    ...(allowProjectRefs ? { allowProjectRefs: true } : {}),
                  }),
                }),
            revision: meta.revision,
            fingerprint: snapshot.fingerprint,
            query,
            scope: samples.map((s) => s.sample_id!),
            scopeType: selected ? 'selected' : 'view',
            notes,
            ...(sentAttachments ? { attachments: sentAttachments } : {}),
          },
        },
        controller.signal,
      )
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        prevProjectIdRef.current !== targetProjectId
      ) {
        void live('cancelTask', { taskId: task.taskId }).catch(() => null)
        return
      }
      hydratedTasksRef.current.add(task.taskId)
      active.current = { key, taskId: task.taskId }
      updateTurnById(turnId, {
        taskId: task.taskId,
        taskRunning: true,
        status: task.progress.stage,
      })
      onTasksMutatedRef.current?.()
    } catch (e) {
      const cancelled = controller.signal.aborted
      updateTurnById(turnId, {
        status: '',
        text: cancelled
          ? '已停止，未应用修改。'
          : e instanceof Error
            ? e.message
            : '启动后台任务失败。',
        error: true,
      })
    } finally {
      if (localAbortRef.current === controller) {
        setSending(false)
        localAbortRef.current = null
      }
    }
  }
  return (
    <aside className="assistant">
      <AssistantHeader
        batch={effectiveBatch}
        onBatchChange={setBatch}
        initialized={!!snapshot?.initialized}
        local={local}
        vision={vision}
        hasRoute={!!route}
        hasTurns={turns.length > 0}
        busy={busy}
        running={running}
        reviewingImage={reviewingImage}
        onClear={clear}
        onClose={close}
      />
      {effectiveBatch && snapshot && (
        <BatchPanel
          open={open}
          snapshot={snapshot}
          providers={providers}
          modelId={model?.id}
          scope={scope}
          catalog={catalog}
          selected={selected}
          settings={settings}
          busy={busy}
          approve={approve}
          onSelect={onSelect}
          onMutated={onTasksMutated}
        />
      )}
      <div
        ref={conversationRef}
        className="conversation"
        hidden={effectiveBatch}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget
          stickToBottomRef.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 48
        }}
      >
        {!turns.length ? (
          <div className="welcome">
            <Ribbon />
            {media ? (
              <>
                <h2>{generate ? '想生成什么画面？' : '想修改哪张图片？'}</h2>
                <p>
                  {generate
                    ? '描述主体、构图与风格，无需选择样本。'
                    : '在画廊中勾选一张图片，说明想修改和保留的细节。'}
                  <br />
                  先看预览，再决定是否加入项目。
                </p>
                <div className="suggestions">
                  <button
                    onClick={() => {
                      setDraft(
                        generate
                          ? '生成一幅清晨山谷的横幅插画，薄雾、冷色调、柔和侧光。'
                          : '保持主体和构图不变，将背景改为黄昏的海滩，匹配光影。',
                      )
                      editor.current?.focus()
                    }}
                  >
                    <ImagePlus />
                    {generate ? '试试山谷晨雾' : '试试替换背景'}
                    <ArrowRight />
                  </button>
                </div>
              </>
            ) : vision ? (
              <>
                <h2>想从画面中找什么？</h2>
                <p>
                  可以描述主体、构图或色调。
                  <br />
                  发送前可编辑下方的示例问题。
                </p>
                <div className="vision-preview" aria-label="本次将发送的图片">
                  {preview.map(({ sample, url }) =>
                    url ? (
                      <img
                        key={sample.path}
                        src={previewUrl(url)}
                        alt={sample.title}
                        title={sample.title}
                      />
                    ) : (
                      <small key={sample.path}>缺图</small>
                    ),
                  )}
                </div>
              </>
            ) : (
              <>
                <h2>想怎么整理样本？</h2>
                <p>
                  我可以帮你梳理分类、统计采用情况，
                  <br />
                  也能批量修改样本信息。
                </p>
                <div className="suggestions">
                  <button
                    disabled={disabled}
                    onClick={() => suggest('整理未分类样本')}
                  >
                    <Tags />
                    整理未分类样本
                    <ArrowRight />
                  </button>
                  <button
                    disabled={disabled}
                    onClick={() => suggest('统计样本采用情况')}
                  >
                    <ChartNoAxesColumn />
                    统计样本采用情况
                    <ArrowRight />
                  </button>
                  <button
                    disabled={disabled}
                    onClick={() =>
                      suggest(
                        '将' +
                          (selected ? '所选' : '当前范围的') +
                          '样本标为已采用',
                      )
                    }
                  >
                    <CheckCheck />
                    {selected ? '采用选中样本' : '采用当前范围的样本'}
                    <ArrowRight />
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          turns.map((turn, i) => (
            <div key={turn.id ?? i} className="turn">
              <TurnHeader
                turn={turn}
                snapshot={snapshot}
                running={running}
                onRetry={(query) => setDraft(query)}
              />
              {turn.matches && !(running && i === turns.length - 1) && (
                <Matches
                  turn={turn}
                  snapshot={snapshot}
                  disabled={running || busy}
                  onSelect={onSelect}
                />
              )}
              <ProposalCardRenderer
                turn={turn}
                index={i}
                isLast={i === turns.length - 1}
                metaRevision={meta.revision}
                snapshot={snapshot}
                localStatus={localStatus}
                defaultEngine={local}
                providers={providers}
                availableImageModels={availableImageModels}
                localPrefs={localPrefs}
                busy={busy}
                running={runActive}
                previewed={previewed}
                onPreviewReady={(runId) => setPreviewed(runId)}
                onCancel={() => {
                  const target = turns[i]
                  stop()
                  if (target?.runKey) {
                    void rejectRun(target.runKey).catch(() => null)
                  }
                  if (target?.taskId) {
                    void live('dismissTask', {
                      taskId: target.taskId,
                      resolution: 'dismissed',
                    })
                      .catch(() => null)
                      .finally(() => onTasksMutated?.())
                  }
                  if (target?.planTaskId) {
                    void live('dismissTask', {
                      taskId: target.planTaskId,
                      resolution: 'dismissed',
                    })
                      .catch(() => null)
                      .finally(() => onTasksMutated?.())
                  }
                  updateAt(i, { result: '已取消' })
                }}
                onApprove={async (effectiveChanges) => {
                  const delCount = turn.deletions?.length ?? 0
                  const importCount = turn.imports?.length ?? 0
                  const replaceCount = turn.replacements?.length ?? 0
                  const ok = turn.proposal
                    ? await approve(turn.proposal, effectiveChanges)
                    : await save(effectiveChanges)
                  if (ok) {
                    active.current = null
                    onTasksMutated?.()
                    updateAt(i, {
                      result: turn.artwork
                        ? '已作为新样本加入项目'
                        : replaceCount
                          ? `已替换 ${replaceCount} 张样本`
                          : importCount
                            ? `已导入 ${importCount} 张图片`
                            : delCount && effectiveChanges.length
                              ? `已保存修改并永久删除 ${delCount} 张样本`
                              : delCount
                                ? `已永久删除 ${delCount} 张样本`
                                : '已保存修改',
                    })
                  } else if (turn.proposal) {
                    stop()
                    updateAt(i, {
                      result: '请重新载入并核对保存状态。',
                    })
                  }
                }}
                onCancelPlan={() => {
                  if (turn.planTaskId) stopTask(turn.planTaskId)
                  else stop()
                }}
                onExecutePlan={async (
                  target,
                ) => {
                  if (!turn.proposal || !turn.imagePlan || !turn.id) return
                  const turnId = turn.id
                  const startProjectId = snapshot?.id
                  planAbortRef.current?.abort()
                  const controller = new AbortController()
                  planAbortRef.current = controller
                  updateTurnById(turnId, {
                    planRunning: true,
                    status: '正在启动生图任务…',
                  })
                  try {
                    const payload =
                      target.kind === 'remote'
                        ? {
                            key: turn.proposal,
                            imageModelId: target.modelId,
                          }
                        : {
                            key: turn.proposal,
                            local: {
                              engine: target.engine,
                              stamp: target.stamp,
                              mode: turn.imagePlan.mode,
                              ...(target.model ? { model: target.model } : {}),
                              ...(target.effort
                                ? { effort: target.effort }
                                : {}),
                              authorized: true,
                            },
                          }
                    const { task } = await live<{ task: AiTaskRecord }>(
                      'startImagePlan',
                      payload,
                      controller.signal,
                    )
                    if (
                      controller.signal.aborted ||
                      !mountedRef.current ||
                      prevProjectIdRef.current !== startProjectId
                    ) {
                      void live('cancelTask', { taskId: task.taskId }).catch(
                        () => null,
                      )
                      return
                    }
                    hydratedTasksRef.current.add(task.taskId)
                    updateTurnById(turnId, {
                      planTaskId: task.taskId,
                      planRunning: true,
                      status: task.progress.stage,
                    })
                    onTasksMutatedRef.current?.()
                  } catch (e) {
                    if (
                      !mountedRef.current ||
                      prevProjectIdRef.current !== startProjectId
                    ) {
                      return
                    }
                    if (controller.signal.aborted) {
                      updateTurnById(turnId, {
                        planRunning: false,
                        status: '',
                      })
                      return
                    }
                    updateTurnById(turnId, {
                      planRunning: false,
                      status: '',
                      error: true,
                      text:
                        e instanceof Error ? e.message : '启动生图方案失败。',
                    })
                  } finally {
                    if (planAbortRef.current === controller) {
                      planAbortRef.current = null
                    }
                  }
                }}
              />
            </div>
          ))
        )}
        <div ref={end} />
      </div>
      <AssistantDock
        batch={effectiveBatch}
        reviewingImage={reviewingImage}
        snapshot={snapshot}
        local={local}
        localStatus={localStatus}
        localMode={localMode}
        onLocalModeChange={setLocalMode}
        stamp={stamp}
        count={count}
        selected={selected}
        media={media}
        generate={generate}
        editImage={editImage}
        vision={vision}
        notes={notes}
        hasAttachments={hasAttachments}
        attachments={attachments}
        uploading={uploading}
        uploadError={uploadError}
        dragging={dragging}
        fileInput={fileInput}
        addFiles={addFiles}
        removeAttachment={removeAttachment}
        handlePaste={handlePaste}
        handleDragOver={handleDragOver}
        handleDragLeave={handleDragLeave}
        handleDrop={handleDrop}
        disclosure={disclosure}
        setConsent={setConsent}
        setVisionConsent={setVisionConsent}
        allowProjectRefs={allowProjectRefs}
        setAllowProjectRefs={setAllowProjectRefs}
        permission={permission}
        authorization={authorization}
        setAuthorization={setAuthorization}
        targets={targets}
        localPrefs={localPrefs}
        setLocalPrefs={setLocalPrefs}
        engineModels={engineModels}
        localModel={localModel}
        localModelInvalid={localModelInvalid}
        localEffort={localEffort}
        showCustomModel={showCustomModel}
        selectModelValue={selectModelValue}
        setCustomModelOpen={setCustomModelOpen}
        localModelsLoading={localModelsLoading}
        localModelsError={localModelsError}
        setLocalModelsReload={setLocalModelsReload}
        busy={busy}
        running={running || hasRunningPlan}
        disabled={disabled}
        sendDisabled={sendDisabled || hasRunningPlan}
        route={Boolean(route)}
        model={model}
        available={available}
        providers={providers}
        modelEndpoint={modelEndpoint}
        effectiveVision={effectiveVision}
        scopeName={scopeName}
        showInfo={showInfo}
        setShowInfo={setShowInfo}
        draft={draft}
        setDraft={setDraft}
        editor={editor}
        onSend={send}
        onStop={stop}
        onClear={clear}
        onChoiceSelect={(next) => {
          clear()
          setLocalMode('organize')
          setShowInfo(false)
          setChoice(next)
        }}
        onSettings={settings}
      />
    </aside>
  )
}
