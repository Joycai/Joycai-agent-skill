import { createHash, randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  engines,
  toolLabels,
  type AgentEvent,
  type LocalRoute,
  type Proposal,
  type RunInput,
} from '../../../shared/agent.ts'
import type {
  AiTaskRecord,
  AiTasksSnapshot,
  AiTaskStatus,
  AssistantRunTaskResult,
  ImagePlanTaskResult,
  IndexUpdateTaskResult,
} from '../../../shared/tasks.ts'
import type { WorkspaceInitTaskResult } from '../../../shared/workspace-init.ts'
import { SyncError } from '../../core/errors.ts'
import { getRuntimeStore } from '../../core/runtime-store.ts'
import type { CatalogQuery } from '../../../shared/catalog.ts'
import { discardImage } from '../../media/backends/local-cli-backend.ts'
import {
  applyWorkspaceInitPlan,
  hashProjectJson,
} from '../../project/workspace-init.ts'
import { connect } from '../../storage/db.ts'
import {
  executePreparedReferenceIndexUpdate,
  prepareReferenceIndexUpdate,
  type UpdateReferenceIndexInput,
} from '../document-index.ts'
import {
  executePreparedWorkspaceInit,
  prepareWorkspaceInit,
  type StartWorkspaceInitInput,
} from '../workspace-init.ts'
import { validateLocalRoute } from '../local/validation.ts'
import {
  cancelRun,
  executePlan,
  runAgent,
  safeFailure,
  validateRunInput,
} from '../orchestrator.ts'
import type { ProposalPayload } from '../proposals/types.ts'
import {
  activeRuns,
  ensureAgentSchema,
  hashProposal,
  validateRunKey,
} from '../run-store.ts'
import {
  clearFinishedBatchTasks,
  discardBatchTask,
  pauseBatchTask,
  readBatchTasks,
} from './batch-adapter.ts'
import {
  getTaskMap,
  invalidateWorkspaceInitTasks,
  isFinished,
  lookupProjectTitle,
  pruneTasks,
  toPublicTask,
  type ServerAiTaskEntry,
} from './store.ts'

export async function startIndexUpdateTask(
  db: DatabaseSync,
  input: UpdateReferenceIndexInput,
): Promise<AiTaskRecord> {
  pruneTasks()
  const prepared = await prepareReferenceIndexUpdate(db, input)
  const { engineLabel } = prepared
  const map = getTaskMap()

  for (const existing of map.values()) {
    if (
      existing.kind === 'index_update' &&
      existing.projectId === input.id &&
      existing.docPath === input.path &&
      existing.status === 'running'
    ) {
      throw new SyncError('该参考索引正在后台更新中，请稍候。', 409)
    }
  }

  const now = Date.now()
  for (const existing of map.values()) {
    if (
      existing.kind === 'index_update' &&
      existing.projectId === input.id &&
      existing.docPath === input.path &&
      existing.status === 'needs_review'
    ) {
      existing.status = 'cancelled'
      existing.updatedAt = now
      existing.finishedAt = now
      existing.progress = { stage: '已被新任务替代', detail: existing.subtitle }
      existing.result = undefined
    }
  }

  const taskId = randomUUID()
  const stop = new AbortController()
  const entry: ServerAiTaskEntry = {
    taskId,
    projectId: input.id,
    projectTitle: lookupProjectTitle(db, input.id),
    kind: 'index_update',
    title: `更新参考索引 · ${basename(input.path)}`,
    subtitle: engineLabel,
    status: 'running',
    progress: { stage: '正在准备参考索引上下文…', detail: engineLabel },
    startedAt: now,
    updatedAt: now,
    docPath: input.path,
    stop,
  }
  map.set(taskId, entry)

  void (async () => {
    try {
      const res: IndexUpdateTaskResult =
        await executePreparedReferenceIndexUpdate(
          prepared,
          stop.signal,
          (progress) => {
            if (entry.status !== 'running') return
            entry.progress = {
              ...progress,
              detail: progress.detail ?? engineLabel,
            }
            entry.updatedAt = Date.now()
          },
        )
      if (stop.signal.aborted || entry.status !== 'running') return
      const doneAt = Date.now()
      entry.status = 'needs_review'
      entry.updatedAt = doneAt
      entry.finishedAt = doneAt
      entry.subtitle = res.engineLabel
      entry.progress = {
        stage: '草案已就绪，待审阅保存',
        detail: res.engineLabel,
      }
      entry.result = res
    } catch (err) {
      if (entry.status !== 'running') return
      const doneAt = Date.now()
      if (stop.signal.aborted) {
        entry.status = 'cancelled'
        entry.progress = { stage: '已取消更新', detail: engineLabel }
      } else {
        entry.status = 'failed'
        entry.error = safeFailure(err)
        entry.progress = { stage: '更新失败', detail: engineLabel }
      }
      entry.updatedAt = doneAt
      entry.finishedAt = doneAt
    }
  })()

  return toPublicTask(entry, false)
}

const startingWorkspaceRoots = new Set<string>()

export async function startWorkspaceInitTask(
  db: DatabaseSync,
  input: StartWorkspaceInitInput,
): Promise<AiTaskRecord> {
  pruneTasks()
  const prepared = await prepareWorkspaceInit(db, input)
  const { root, engineLabel, survey } = prepared
  const map = getTaskMap()

  if (startingWorkspaceRoots.has(root)) {
    throw new SyncError('该目录正在后台初始化中，请稍候。', 409)
  }
  for (const existing of map.values()) {
    if (
      existing.kind === 'workspace_init' &&
      existing.workspaceRoot === root &&
      existing.status === 'running'
    ) {
      throw new SyncError('该目录正在后台初始化中，请稍候。', 409)
    }
  }

  startingWorkspaceRoots.add(root)
  let baseProjectHash: string | null
  try {
    baseProjectHash = await hashProjectJson(root)
  } catch (err) {
    startingWorkspaceRoots.delete(root)
    throw err
  }

  const now = Date.now()
  for (const existing of map.values()) {
    if (
      existing.kind === 'workspace_init' &&
      existing.workspaceRoot === root &&
      existing.status === 'needs_review' &&
      !existing.applying
    ) {
      existing.status = 'cancelled'
      existing.updatedAt = now
      existing.finishedAt = now
      existing.progress = { stage: '已被新方案替代', detail: existing.subtitle }
      existing.result = undefined
      existing.workspaceInitPlan = undefined
    }
  }

  const taskId = randomUUID()
  const stop = new AbortController()
  const initReason = survey.summary.hasProjectJson
    ? 'broken_manifest'
    : 'missing_studio'
  const targetKey = createHash('sha256').update(root).digest('hex').slice(0, 24)
  const entry: ServerAiTaskEntry = {
    taskId,
    projectId: input.id || `init:${targetKey}`,
    projectTitle: survey.summary.folder,
    kind: 'workspace_init',
    title: `初始化工作区 · ${survey.summary.folder}`,
    subtitle: engineLabel,
    status: 'running',
    progress: { stage: '正在准备目录扫描上下文…', detail: engineLabel },
    startedAt: now,
    updatedAt: now,
    repairToken: input.repairToken,
    repairId: input.id,
    targetKey,
    folder: survey.summary.folder,
    initReason,
    workspaceRoot: root,
    workspaceProjectHash: baseProjectHash,
    stop,
  }
  map.set(taskId, entry)
  startingWorkspaceRoots.delete(root)

  void (async () => {
    try {
      const res = await executePreparedWorkspaceInit(
        prepared,
        stop.signal,
        (progress) => {
          if (entry.status !== 'running') return
          entry.progress = {
            ...progress,
            detail: progress.detail ?? engineLabel,
          }
          entry.updatedAt = Date.now()
        },
      )
      if (stop.signal.aborted || entry.status !== 'running') return
      const doneAt = Date.now()
      entry.status = 'needs_review'
      entry.updatedAt = doneAt
      entry.finishedAt = doneAt
      entry.subtitle = res.engineLabel
      entry.progress = {
        stage: '方案已就绪，待确认写入',
        detail: res.engineLabel,
      }
      entry.workspaceInitPlan = res.plan
      const result: WorkspaceInitTaskResult = {
        ...(input.id ? { repairId: input.id } : {}),
        targetKey,
        folder: survey.summary.folder,
        preview: res.preview,
      }
      entry.result = result
    } catch (err) {
      if (entry.status !== 'running') return
      const doneAt = Date.now()
      if (stop.signal.aborted) {
        entry.status = 'cancelled'
        entry.progress = { stage: '已取消初始化', detail: engineLabel }
      } else {
        entry.status = 'failed'
        entry.error = safeFailure(err)
        entry.progress = { stage: '初始化失败', detail: engineLabel }
      }
      entry.updatedAt = doneAt
      entry.finishedAt = doneAt
    }
  })()

  return toPublicTask(entry, false)
}

export async function applyWorkspaceInitTask(
  db: DatabaseSync,
  taskId: string,
  planDigest: string,
  query?: CatalogQuery,
  expectedTargetKey?: string,
) {
  pruneTasks()
  const map = getTaskMap()
  const entry = map.get(taskId)
  if (
    !entry ||
    entry.kind !== 'workspace_init' ||
    entry.status !== 'needs_review' ||
    !entry.workspaceRoot ||
    !entry.workspaceInitPlan
  ) {
    throw new SyncError('初始化方案已失效或不存在，请重新运行 AI 初始化。', 409)
  }
  if (
    expectedTargetKey &&
    entry.targetKey &&
    expectedTargetKey !== entry.targetKey
  ) {
    throw new SyncError('初始化任务与当前目标目录不匹配，已阻止写入。', 409)
  }
  if (entry.workspaceInitPlan.planDigest !== planDigest) {
    throw new SyncError('初始化方案摘要不匹配，请重新审阅后再确认。', 409)
  }

  const root = entry.workspaceRoot
  const plan = entry.workspaceInitPlan
  if (entry.applying) {
    throw new SyncError('初始化方案正在写入中，请勿重复提交。', 409)
  }
  entry.applying = true
  entry.status = 'running'
  entry.updatedAt = Date.now()
  entry.progress = { stage: '正在备份并写入工作区…', detail: entry.subtitle }
  try {
    const snapshot = await applyWorkspaceInitPlan(db, root, plan, query, {
      expectedProjectHash: entry.workspaceProjectHash,
    })
    if (!snapshot) {
      throw new SyncError('初始化完成但未能打开项目快照，请重试。', 500)
    }
    if (entry.repairToken) {
      getRuntimeStore().repairs.delete(entry.repairToken)
    }
    const doneAt = Date.now()
    entry.projectId = snapshot.id
    entry.status = 'completed'
    entry.updatedAt = doneAt
    entry.finishedAt = doneAt
    entry.progress = { stage: '已初始化并打开项目', detail: entry.subtitle }
    entry.workspaceInitPlan = undefined
    entry.result = undefined
    invalidateWorkspaceInitTasks(root, '目录已完成初始化，其他草案已失效')
    return snapshot
  } catch (err) {
    if (err instanceof SyncError && err.code === 'WORKSPACE_CHANGED') {
      const doneAt = Date.now()
      entry.status = 'cancelled'
      entry.updatedAt = doneAt
      entry.finishedAt = doneAt
      entry.progress = { stage: '目录状态已变化，方案已失效', detail: entry.subtitle }
      entry.workspaceInitPlan = undefined
      entry.result = undefined
    } else if (entry.status === 'running') {
      entry.status = 'needs_review'
      entry.updatedAt = Date.now()
      entry.progress = { stage: '写入失败，可重试或调整方案', detail: entry.subtitle }
    }
    throw err
  } finally {
    entry.applying = false
  }
}

export function startAssistantTask(
  db: DatabaseSync,
  input: RunInput,
  source?: string,
): AiTaskRecord {
  pruneTasks()
  validateRunInput(input)
  ensureAgentSchema(db)
  if (activeRuns.size >= 4 || activeRuns.has(input.runId)) {
    throw new SyncError('助手正忙，请稍后重试。', 429)
  }

  const now = Date.now()
  const taskId = randomUUID()
  const stop = new AbortController()
  activeRuns.set(input.runId, stop)
  const trimmedQuery = typeof input.query === 'string' ? input.query.trim() : ''
  const title =
    'AI 助手 · ' +
    (trimmedQuery.slice(0, 28) + (trimmedQuery.length > 28 ? '…' : '') ||
      '对话任务')
  const accumulator: AssistantRunTaskResult = {
    thread: input.thread,
    runId: input.runId,
    query: input.query,
    ...(source ? { source } : {}),
    text: '',
    changes: [],
  }
  const entry: ServerAiTaskEntry = {
    taskId,
    projectId: input.id,
    projectTitle: lookupProjectTitle(db, input.id),
    kind: 'assistant_run',
    title,
    ...(source ? { subtitle: source } : {}),
    status: 'running',
    progress: {
      stage: '正在连接 AI…',
      ...(source ? { detail: source } : {}),
    },
    startedAt: now,
    updatedAt: now,
    thread: input.thread,
    runId: input.runId,
    stop,
    result: accumulator,
  }
  getTaskMap().set(taskId, entry)

  let lastStep = ''
  const onEvent = (event: AgentEvent) => {
    if (entry.status !== 'running') return
    entry.updatedAt = Date.now()
    switch (event.type) {
      case 'vision':
        entry.progress = {
          stage:
            event.stage === 'prepare'
              ? `正在本机准备 ${event.count} 张缩略图…`
              : `正在分析 ${event.count} 张图片…`,
          ...(source ? { detail: source } : {}),
        }
        break
      case 'tool':
        lastStep = toolLabels[event.name] ?? event.name
        entry.progress = {
          stage: `${lastStep}…`,
          ...(source ? { detail: source } : {}),
        }
        break
      case 'round':
        accumulator.text = ''
        entry.progress = {
          stage: lastStep ? `${lastStep} · 正在处理…` : '正在思考…',
          ...(source ? { detail: source } : {}),
        }
        break
      case 'text':
        accumulator.text += event.text
        entry.progress = {
          stage: '正在生成回复…',
          ...(source ? { detail: source } : {}),
        }
        break
      case 'usage':
        accumulator.tokens = event.usage.total_tokens
        break
      case 'matches':
        accumulator.matches = event.ids
        break
      case 'observations':
        accumulator.descriptions = event.descriptions
        break
      case 'proposal':
        accumulator.proposal = event.proposal
        accumulator.changes = event.changes
        accumulator.deletions = event.deletions
        accumulator.artwork = event.artwork
        accumulator.imagePlan = event.imagePlan
        accumulator.imports = event.imports
        accumulator.replacements = event.replacements
        accumulator.extensions = event.extensions
        break
    }
  }

  void (async () => {
    let taskDb: ReturnType<typeof connect> | undefined
    try {
      taskDb = connect()
      await runAgent(taskDb, input, stop.signal, onEvent, {
        reservedStop: stop,
      })
      if (stop.signal.aborted || entry.status !== 'running') return
      const doneAt = Date.now()
      entry.updatedAt = doneAt
      entry.finishedAt = doneAt
      if (accumulator.proposal) {
        entry.status = 'needs_review'
        entry.progress = {
          stage: '提案已就绪，待确认',
          ...(source ? { detail: source } : {}),
        }
      } else {
        entry.status = 'completed'
        entry.progress = {
          stage: '已完成',
          ...(source ? { detail: source } : {}),
        }
      }
    } catch (err) {
      if (entry.status !== 'running') return
      const doneAt = Date.now()
      if (stop.signal.aborted) {
        entry.status = 'cancelled'
        entry.progress = {
          stage: '已停止',
          ...(source ? { detail: source } : {}),
        }
      } else {
        entry.status = 'failed'
        entry.error = safeFailure(err)
        entry.progress = {
          stage: '执行失败',
          ...(source ? { detail: source } : {}),
        }
      }
      entry.updatedAt = doneAt
      entry.finishedAt = doneAt
    } finally {
      if (activeRuns.get(input.runId) === stop) activeRuns.delete(input.runId)
      taskDb?.close()
    }
  })()

  return toPublicTask(entry, false)
}

export function startImagePlanTask(
  db: DatabaseSync,
  key: Proposal,
  local?: LocalRoute,
  remoteImageModelId?: string,
): AiTaskRecord {
  pruneTasks()
  validateRunKey(key)
  const validLocal = remoteImageModelId
    ? undefined
    : local
      ? validateLocalRoute(local, { requireMode: false })
      : undefined
  if (!remoteImageModelId && !validLocal) {
    throw new SyncError('请选择本机 CLI 引擎或远程生图模型。', 400)
  }
  ensureAgentSchema(db)
  const pendingRow = db
    .prepare(
      "SELECT proposal, digest FROM agent_runs WHERE project=? AND thread=? AND run=? AND state='pending'",
    )
    .get(key.id, key.thread, key.runId)
  const pendingData: ProposalPayload | undefined =
    pendingRow && JSON.parse(String(pendingRow.proposal))
  if (
    !pendingData ||
    !pendingData.imagePlan ||
    pendingData.id !== key.id ||
    pendingData.thread !== key.thread ||
    pendingData.runId !== key.runId ||
    pendingRow?.digest !== key.digest ||
    hashProposal(pendingData) !== key.digest ||
    pendingData.expires <= Date.now() ||
    key.expires !== pendingData.expires
  ) {
    throw new SyncError('提案已失效，请重新发送并核对。', 409)
  }

  const map = getTaskMap()
  for (const existing of map.values()) {
    if (
      existing.kind === 'image_plan' &&
      existing.runId === key.runId &&
      existing.status === 'running'
    ) {
      throw new SyncError('生图方案正在执行中，请稍候。', 409)
    }
  }

  const now = Date.now()
  const taskId = randomUUID()
  const stop = new AbortController()
  const detail = remoteImageModelId
    ? '远程生图模型'
    : engines[validLocal!.engine] +
      (validLocal!.model ? ' · ' + validLocal!.model : '')
  const entry: ServerAiTaskEntry = {
    taskId,
    projectId: key.id,
    projectTitle: lookupProjectTitle(db, key.id),
    kind: 'image_plan',
    title: pendingData.imagePlan.mode === 'edit' ? '执行改图方案' : '执行生图方案',
    subtitle: detail,
    status: 'running',
    progress: { stage: '正在按方案生成图片…', detail },
    startedAt: now,
    updatedAt: now,
    thread: key.thread,
    runId: key.runId,
    stop,
  }
  map.set(taskId, entry)

  void (async () => {
    let taskDb: ReturnType<typeof connect> | undefined
    try {
      taskDb = connect()
      const res = await executePlan(
        taskDb,
        key,
        validLocal,
        stop.signal,
        remoteImageModelId,
      )
      if (stop.signal.aborted || entry.status !== 'running') return
      const doneAt = Date.now()
      for (const other of map.values()) {
        if (
          other.taskId !== taskId &&
          other.kind === 'assistant_run' &&
          other.runId === key.runId &&
          other.status === 'needs_review'
        ) {
          other.status = 'completed'
          other.updatedAt = doneAt
          other.finishedAt = doneAt
          other.progress = { stage: '已进入图片预览', detail: other.subtitle }
        }
      }
      const result: ImagePlanTaskResult = {
        thread: key.thread,
        runId: key.runId,
        proposal: res.proposal,
        artwork: res.artwork,
        text: res.text,
        changes: res.changes,
        ...(res.deletions?.length ? { deletions: res.deletions } : {}),
        ...(res.imports?.length ? { imports: res.imports } : {}),
        ...(res.replacements?.length ? { replacements: res.replacements } : {}),
      }
      entry.status = 'needs_review'
      entry.updatedAt = doneAt
      entry.finishedAt = doneAt
      entry.progress = { stage: '图片已生成，待预览确认', detail }
      entry.result = result
    } catch (err) {
      if (entry.status !== 'running') return
      const doneAt = Date.now()
      if (stop.signal.aborted) {
        entry.status = 'cancelled'
        entry.progress = { stage: '已停止', detail }
      } else {
        entry.status = 'failed'
        entry.error = safeFailure(err)
        entry.progress = { stage: '生成失败', detail }
      }
      entry.updatedAt = doneAt
      entry.finishedAt = doneAt
    } finally {
      taskDb?.close()
    }
  })()

  return toPublicTask(entry, false)
}

export function listAiTasks(
  db: DatabaseSync,
  projectId?: string,
): AiTasksSnapshot {
  pruneTasks()
  const map = getTaskMap()
  const tasks: AiTaskRecord[] = []

  for (const entry of map.values()) {
    if (projectId && entry.projectId !== projectId) continue
    tasks.push(toPublicTask(entry, false))
  }

  tasks.push(...readBatchTasks(db, projectId))

  const rank = (s: AiTaskStatus) =>
    s === 'running' ? 0 : s === 'needs_review' ? 1 : 2
  tasks.sort((a, b) => {
    const ra = rank(a.status)
    const rb = rank(b.status)
    if (ra !== rb) return ra - rb
    if (ra === 0) return b.startedAt - a.startedAt
    return b.updatedAt - a.updatedAt
  })

  let activeCount = 0
  let reviewCount = 0
  for (const t of tasks) {
    if (t.status === 'running') activeCount++
    else if (t.status === 'needs_review') reviewCount++
  }
  return { activeCount, reviewCount, tasks }
}

export function getAiTask(
  db: DatabaseSync,
  taskId: string,
): AiTaskRecord | null {
  pruneTasks()
  if (taskId.startsWith('batch:')) {
    const jobId = taskId.slice('batch:'.length)
    return readBatchTasks(db).find((t) => t.batchJobId === jobId) ?? null
  }
  const entry = getTaskMap().get(taskId)
  return entry ? toPublicTask(entry, true) : null
}

export async function cancelAiTask(
  db: DatabaseSync,
  taskId: string,
): Promise<{ task: AiTaskRecord | null; cancelled: boolean }> {
  if (taskId.startsWith('batch:')) {
    return pauseBatchTask(db, taskId.slice('batch:'.length))
  }

  const entry = getTaskMap().get(taskId)
  if (!entry) return { task: null, cancelled: false }
  if (entry.status !== 'running' || entry.applying) {
    return { task: toPublicTask(entry, false), cancelled: false }
  }
  const now = Date.now()
  entry.status = 'cancelled'
  entry.updatedAt = now
  entry.finishedAt = now
  entry.progress = { stage: '已停止', detail: entry.subtitle }
  entry.stop.abort()
  if (entry.kind === 'assistant_run' && entry.thread && entry.runId) {
    try {
      cancelRun(db, {
        id: entry.projectId,
        thread: entry.thread,
        runId: entry.runId,
      })
    } catch {
      // ignore if already finished
    }
  }
  return { task: toPublicTask(entry, false), cancelled: true }
}

export async function dismissAiTask(
  taskId: string,
  resolution: 'applied' | 'dismissed' = 'dismissed',
  db?: DatabaseSync,
): Promise<{ ok: boolean }> {
  if (taskId.startsWith('batch:')) {
    if (!db) return { ok: false }
    return { ok: await discardBatchTask(db, taskId.slice('batch:'.length)) }
  }
  const map = getTaskMap()
  const entry = map.get(taskId)
  if (!entry) return { ok: false }
  if (entry.status === 'running' || entry.applying) return { ok: false }

  if (resolution === 'applied' && entry.status === 'needs_review') {
    const now = Date.now()
    entry.status = 'completed'
    entry.updatedAt = now
    entry.finishedAt = now
    entry.progress = {
      stage: entry.kind === 'index_update' ? '已保存更新' : '已应用提案',
      detail: entry.subtitle,
    }
    entry.result = undefined
    entry.workspaceInitPlan = undefined
    return { ok: true }
  }
  if (entry.kind === 'workspace_init') {
    entry.workspaceInitPlan = undefined
    entry.result = undefined
  }
  if (
    resolution === 'dismissed' &&
    entry.status === 'needs_review' &&
    (entry.kind === 'assistant_run' || entry.kind === 'image_plan') &&
    entry.runId
  ) {
    discardImage(entry.runId)
    if (db && entry.thread) {
      try {
        cancelRun(db, {
          id: entry.projectId,
          thread: entry.thread,
          runId: entry.runId,
        })
      } catch {
        // ignore if already resolved
      }
    }
  }
  map.delete(taskId)
  return { ok: true }
}

export async function clearFinishedAiTasks(
  db?: DatabaseSync,
): Promise<{ cleared: number }> {
  const map = getTaskMap()
  let cleared = 0
  for (const [id, entry] of map.entries()) {
    if (isFinished(entry.status)) {
      map.delete(id)
      cleared++
    }
  }
  if (db) {
    cleared += await clearFinishedBatchTasks(db)
  }
  return { cleared }
}

export function markRunTaskResolved(
  runId: string,
  resolution: 'applied' | 'cancelled',
) {
  const now = Date.now()
  for (const entry of getTaskMap().values()) {
    if (entry.runId !== runId) continue
    if (entry.kind !== 'assistant_run' && entry.kind !== 'image_plan') continue
    if (resolution === 'applied' && entry.status === 'needs_review') {
      entry.status = 'completed'
      entry.updatedAt = now
      entry.finishedAt = now
      entry.progress = { stage: '已应用提案', detail: entry.subtitle }
      entry.result = undefined
    } else if (
      resolution === 'cancelled' &&
      (entry.status === 'running' || entry.status === 'needs_review')
    ) {
      entry.status = 'cancelled'
      entry.updatedAt = now
      entry.finishedAt = now
      entry.progress = { stage: '已取消', detail: entry.subtitle }
      entry.result = undefined
      entry.stop.abort()
    }
  }
}
