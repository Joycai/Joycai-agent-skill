import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  engineEfforts,
  engines,
  localModelPattern,
  type AgentEvent,
  type LocalRoute,
  type Proposal,
  type RunInput,
} from '../../shared/agent.ts'
import type {
  AiTaskKind,
  AiTaskProgress,
  AiTaskRecord,
  AiTaskResult,
  AiTasksSnapshot,
  AiTaskStatus,
  AssistantRunTaskResult,
  ImagePlanTaskResult,
  IndexUpdateTaskResult,
} from '../../shared/tasks.ts'
import { batchAction, recoverStaleBatchJobs } from '../batch.ts'
import { SyncError } from '../core/errors.ts'
import { getRuntimeStore } from '../core/runtime-store.ts'
import { connect } from '../storage/db.ts'
import { runMigrations } from '../storage/migrations.ts'
import {
  updateReferenceIndexWithAi,
  validateReferenceIndexInput,
  type UpdateReferenceIndexInput,
} from './document-index.ts'
import {
  cancelRun,
  executePlan,
  runAgent,
  safeFailure,
  validateRunInput,
} from './orchestrator.ts'
import {
  activeRuns,
  ensureAgentSchema,
  hashProposal,
  validateRunKey,
} from './run-store.ts'
import { discardImage } from '../media/backends/local-cli-backend.ts'
import type { ProposalPayload } from './proposals/types.ts'

const FINISHED_TTL_MS = 30 * 60 * 1000
const DRAFT_TTL_MS = 2 * 60 * 60 * 1000
const MAX_FINISHED_TASKS = 20

const toolLabels: Record<string, string> = {
  organize: '本机代理正在整理',
  generate: '本机代理正在生成图片',
  edit: '本机代理正在修改图片',
  list_samples: '查看样本',
  get_sample: '读取样本',
  list_categories: '查看分类',
  search_samples: '检索样本',
  inspect_images: '查看样本画面',
  summarize: '统计样本',
  select_samples: '筛选样本',
  propose_category: '整理分类',
  propose_subcategory: '整理二级分类',
  propose_note: '拟定备注',
  propose_decision: '整理采用状态',
  propose_generate_image: '拟定生图方案',
  propose_import_attachment: '拟定导入图片',
  propose_replace_sample: '拟定替换图片',
  propose_delete: '拟定删除样本',
}

const batchModeLabels: Record<string, string> = {
  category: '自动分类',
  subcategory: '二级分类',
  decision: '筛选采用',
  note: '生成备注',
  filter: '语义筛选',
  describe: '画面描述',
}

type ServerAiTaskEntry = {
  taskId: string
  projectId: string
  projectTitle?: string
  kind: AiTaskKind
  title: string
  subtitle?: string
  status: AiTaskStatus
  progress: AiTaskProgress
  startedAt: number
  updatedAt: number
  finishedAt?: number
  error?: string
  docPath?: string
  thread?: string
  runId?: string
  stop: AbortController
  result?: AiTaskResult
}

function getTaskMap(): Map<string, ServerAiTaskEntry> {
  return getRuntimeStore().aiTasks as unknown as Map<string, ServerAiTaskEntry>
}

function isFinished(status: AiTaskStatus): boolean {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  )
}

function lookupProjectTitle(
  db: DatabaseSync,
  projectId: string,
): string | undefined {
  try {
    const row = db
      .prepare('SELECT title FROM projects WHERE id=?')
      .get(projectId) as { title?: string } | undefined
    return typeof row?.title === 'string' && row.title.trim()
      ? row.title.trim()
      : undefined
  } catch {
    return undefined
  }
}

function toPublicTask(
  entry: ServerAiTaskEntry,
  includeResult: boolean,
): AiTaskRecord {
  return {
    taskId: entry.taskId,
    projectId: entry.projectId,
    ...(entry.projectTitle ? { projectTitle: entry.projectTitle } : {}),
    kind: entry.kind,
    title: entry.title,
    ...(entry.subtitle ? { subtitle: entry.subtitle } : {}),
    status: entry.status,
    progress: { ...entry.progress },
    startedAt: entry.startedAt,
    updatedAt: entry.updatedAt,
    ...(entry.finishedAt ? { finishedAt: entry.finishedAt } : {}),
    ...(entry.error ? { error: entry.error } : {}),
    ...(entry.docPath ? { docPath: entry.docPath } : {}),
    ...(entry.thread ? { thread: entry.thread } : {}),
    ...(entry.runId ? { runId: entry.runId } : {}),
    hasResult: Boolean(entry.result),
    ...(includeResult && entry.result ? { result: entry.result } : {}),
  }
}

function pruneTasks() {
  const map = getTaskMap()
  const now = Date.now()
  const finished: ServerAiTaskEntry[] = []

  for (const entry of map.values()) {
    if (entry.status === 'needs_review') {
      if (
        (entry.kind === 'assistant_run' || entry.kind === 'image_plan') &&
        entry.result &&
        'proposal' in entry.result &&
        entry.result.proposal &&
        entry.result.proposal.expires <= now
      ) {
        entry.status = 'cancelled'
        entry.updatedAt = now
        entry.finishedAt = now
        entry.progress = { stage: '提案已过期', detail: entry.progress.detail }
      } else if (
        entry.kind === 'index_update' &&
        now - (entry.finishedAt ?? entry.updatedAt) > DRAFT_TTL_MS
      ) {
        entry.status = 'cancelled'
        entry.updatedAt = now
        entry.finishedAt = now
        entry.progress = { stage: '草案已过期', detail: entry.progress.detail }
        entry.result = undefined
      }
    }
    if (isFinished(entry.status)) {
      const doneAt = entry.finishedAt ?? entry.updatedAt
      if (now - doneAt > FINISHED_TTL_MS) {
        map.delete(entry.taskId)
      } else {
        finished.push(entry)
      }
    }
  }

  if (finished.length > MAX_FINISHED_TASKS) {
    finished.sort(
      (a, b) =>
        (a.finishedAt ?? a.updatedAt) - (b.finishedAt ?? b.updatedAt),
    )
    const removeCount = finished.length - MAX_FINISHED_TASKS
    for (let i = 0; i < removeCount; i++) {
      map.delete(finished[i].taskId)
    }
  }
}

function readBatchTasks(
  db: DatabaseSync,
  projectId?: string,
): AiTaskRecord[] {
  try {
    runMigrations(db)
    recoverStaleBatchJobs(db, projectId)
    const rows = (
      projectId
        ? db
            .prepare(
              `SELECT b.project, b.job, b.config, b.state, b.error, b.total, b.done, b.heartbeat, b.started_at, p.title AS projectTitle
               FROM batch_jobs b
               LEFT JOIN projects p ON p.id = b.project
               WHERE b.project = ?`,
            )
            .all(projectId)
        : db
            .prepare(
              `SELECT b.project, b.job, b.config, b.state, b.error, b.total, b.done, b.heartbeat, b.started_at, p.title AS projectTitle
               FROM batch_jobs b
               LEFT JOIN projects p ON p.id = b.project`,
            )
            .all()
    ) as Array<{
      project: string
      job: string
      config: string
      state: string
      error?: string | null
      total: number
      done: number
      heartbeat: number
      started_at?: number | null
      projectTitle?: string | null
    }>

    return rows.map((row) => {
      let mode = ''
      let model = ''
      try {
        const parsed = JSON.parse(String(row.config)) as {
          mode?: string
          model?: string
        }
        mode = typeof parsed.mode === 'string' ? parsed.mode : ''
        model = typeof parsed.model === 'string' ? parsed.model : ''
      } catch {
        // ignore invalid json
      }
      const total = Number(row.total ?? 0)
      const done = Number(row.done ?? 0)
      const heartbeat = Number(row.heartbeat ?? Date.now())
      const startedAt =
        row.started_at != null && Number.isFinite(Number(row.started_at))
          ? Number(row.started_at)
          : heartbeat
      const rawState = String(row.state)
      const status: AiTaskStatus =
        rawState === 'running' || rawState === 'pausing'
          ? 'running'
          : rawState === 'completed'
            ? 'completed'
            : rawState === 'failed'
              ? 'failed'
              : 'cancelled'
      const stage =
        rawState === 'pausing'
          ? '正在暂停…'
          : rawState === 'running'
            ? `已分析 ${done}/${total} 张`
            : rawState === 'completed'
              ? `已完成 ${total} 张`
              : rawState === 'paused'
                ? `已暂停（${done}/${total}）`
                : '执行失败'

      return {
        taskId: 'batch:' + String(row.job),
        batchJobId: String(row.job),
        projectId: String(row.project),
        ...(row.projectTitle ? { projectTitle: String(row.projectTitle) } : {}),
        kind: 'batch' as const,
        title: '批量视觉 · ' + (batchModeLabels[mode] ?? (mode || '分析')),
        ...(model ? { subtitle: model } : {}),
        status,
        progress: {
          stage,
          current: done,
          total,
          ...(model ? { detail: model } : {}),
        },
        startedAt,
        updatedAt: heartbeat,
        ...(isFinished(status) ? { finishedAt: heartbeat } : {}),
        ...(row.error ? { error: String(row.error) } : {}),
        hasResult: rawState === 'completed',
      }
    })
  } catch {
    return []
  }
}

export async function startIndexUpdateTask(
  db: DatabaseSync,
  input: UpdateReferenceIndexInput,
): Promise<AiTaskRecord> {
  pruneTasks()
  const { engineLabel } = await validateReferenceIndexInput(db, input)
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

  // Supersede prior unreviewed draft for the same doc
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
    const taskDb = connect()
    try {
      const res: IndexUpdateTaskResult = await updateReferenceIndexWithAi(
        taskDb,
        input,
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
    } finally {
      taskDb.close()
    }
  })()

  return toPublicTask(entry, false)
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
  // Reserve the concurrency slot synchronously so rapid concurrent requests
  // cannot race past the 4-run cap before runAgent starts.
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
        break
    }
  }

  void (async () => {
    const taskDb = connect()
    try {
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
      taskDb.close()
    }
  })()

  return toPublicTask(entry, false)
}

export function startImagePlanTask(
  db: DatabaseSync,
  key: Proposal,
  local: LocalRoute,
): AiTaskRecord {
  pruneTasks()
  validateRunKey(key)
  if (
    !local ||
    local.authorized !== true ||
    typeof local.engine !== 'string' ||
    !Object.hasOwn(engines, local.engine) ||
    typeof local.stamp !== 'string' ||
    !/^[a-f0-9]{64}$/.test(local.stamp)
  ) {
    throw new SyncError('请重新选择本机代理并确认本次授权。', 400)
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
      !engineEfforts[local.engine].includes(local.effort))
  ) {
    throw new SyncError('该本机代理不支持所选思考强度。', 400)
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
  const detail = engines[local.engine] + (local.model ? ' · ' + local.model : '')
  const entry: ServerAiTaskEntry = {
    taskId,
    projectId: key.id,
    projectTitle: lookupProjectTitle(db, key.id),
    kind: 'image_plan',
    title: local.mode === 'edit' ? '执行改图方案' : '执行生图方案',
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
    const taskDb = connect()
    try {
      const res = await executePlan(taskDb, key, local, stop.signal)
      if (stop.signal.aborted || entry.status !== 'running') return
      const doneAt = Date.now()
      // Supersede earlier assistant_run needs_review task for the same runId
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
      taskDb.close()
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
    const jobId = taskId.slice('batch:'.length)
    try {
      const row = db
        .prepare('SELECT project, job FROM batch_jobs WHERE job=?')
        .get(jobId) as { project: string; job: string } | undefined
      if (!row) return { task: null, cancelled: false }
      await batchAction(db, {
        op: 'pause',
        id: String(row.project),
        job: String(row.job),
      })
      return {
        task: readBatchTasks(db).find((t) => t.batchJobId === jobId) ?? null,
        cancelled: true,
      }
    } catch {
      return { task: null, cancelled: false }
    }
  }

  const entry = getTaskMap().get(taskId)
  if (!entry) return { task: null, cancelled: false }
  if (entry.status !== 'running') {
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

export function dismissAiTask(
  taskId: string,
  resolution: 'applied' | 'dismissed' = 'dismissed',
  db?: DatabaseSync,
): { ok: boolean } {
  if (taskId.startsWith('batch:')) {
    if (!db) return { ok: false }
    const jobId = taskId.slice('batch:'.length)
    try {
      const row = db
        .prepare('SELECT project, state FROM batch_jobs WHERE job=?')
        .get(jobId) as { project: string; state: string } | undefined
      if (!row || !['completed', 'paused', 'failed'].includes(String(row.state)))
        return { ok: false }
      void batchAction(db, {
        op: 'discard',
        id: String(row.project),
        job: jobId,
      })
      return { ok: true }
    } catch {
      return { ok: false }
    }
  }
  const map = getTaskMap()
  const entry = map.get(taskId)
  if (!entry) return { ok: false }
  if (entry.status === 'running') return { ok: false }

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
    return { ok: true }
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

export function clearFinishedAiTasks(db?: DatabaseSync): { cleared: number } {
  const map = getTaskMap()
  let cleared = 0
  for (const [id, entry] of map.entries()) {
    if (isFinished(entry.status)) {
      map.delete(id)
      cleared++
    }
  }
  if (db) {
    try {
      runMigrations(db)
      recoverStaleBatchJobs(db)
      const finishedBatch = db
        .prepare(
          "SELECT project, job FROM batch_jobs WHERE state IN ('completed','paused','failed')",
        )
        .all() as Array<{ project: string; job: string }>
      for (const row of finishedBatch) {
        try {
          void batchAction(db, {
            op: 'discard',
            id: String(row.project),
            job: String(row.job),
          })
          cleared++
        } catch {
          // ignore concurrent batch change
        }
      }
    } catch {
      // ignore if batch table unavailable
    }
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
