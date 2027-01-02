import type { DatabaseSync } from 'node:sqlite'
import type {
  AiTaskKind,
  AiTaskProgress,
  AiTaskRecord,
  AiTaskResult,
  AiTaskStatus,
} from '../../../shared/tasks.ts'
import type { WorkspaceInitReason } from '../../../shared/workspace-init.ts'
import { getRuntimeStore } from '../../core/runtime-store.ts'
import type { NormalizedWorkspaceInitPlan } from '../../project/workspace-init.ts'

export const FINISHED_TTL_MS = 30 * 60 * 1000
export const DRAFT_TTL_MS = 2 * 60 * 60 * 1000
export const MAX_FINISHED_TASKS = 20

export type ServerAiTaskEntry = {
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
  repairId?: string
  targetKey?: string
  folder?: string
  initReason?: WorkspaceInitReason
  /** Server-only private state, never serialized by toPublicTask. */
  repairToken?: string
  workspaceRoot?: string
  workspaceInitPlan?: NormalizedWorkspaceInitPlan
  workspaceProjectHash?: string | null
  applying?: boolean
  stop: AbortController
  result?: AiTaskResult
}

export function getTaskMap(): Map<string, ServerAiTaskEntry> {
  return getRuntimeStore().aiTasks as Map<string, ServerAiTaskEntry>
}

export function invalidateWorkspaceInitTasks(
  root: string,
  stage = '目录已更新，方案已失效',
): number {
  const now = Date.now()
  let count = 0
  for (const entry of getTaskMap().values()) {
    if (
      entry.kind === 'workspace_init' &&
      entry.workspaceRoot === root &&
      entry.status === 'needs_review' &&
      !entry.applying
    ) {
      entry.status = 'cancelled'
      entry.updatedAt = now
      entry.finishedAt = now
      entry.progress = { stage, detail: entry.subtitle }
      entry.result = undefined
      entry.workspaceInitPlan = undefined
      count++
    }
  }
  return count
}

export function isFinished(status: AiTaskStatus): boolean {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  )
}

export function lookupProjectTitle(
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

export function toPublicTask(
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
    ...(entry.repairId ? { repairId: entry.repairId } : {}),
    ...(entry.targetKey ? { targetKey: entry.targetKey } : {}),
    ...(entry.folder ? { folder: entry.folder } : {}),
    ...(entry.initReason ? { initReason: entry.initReason } : {}),
    canCancel: entry.status === 'running' && !entry.applying,
    hasResult: Boolean(entry.result),
    ...(includeResult && entry.result ? { result: entry.result } : {}),
  }
}

export function pruneTasks() {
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
        (entry.kind === 'index_update' || entry.kind === 'workspace_init') &&
        now - (entry.finishedAt ?? entry.updatedAt) > DRAFT_TTL_MS
      ) {
        entry.status = 'cancelled'
        entry.updatedAt = now
        entry.finishedAt = now
        entry.progress = {
          stage: entry.kind === 'workspace_init' ? '方案已过期' : '草案已过期',
          detail: entry.progress.detail,
        }
        entry.result = undefined
        entry.workspaceInitPlan = undefined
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
