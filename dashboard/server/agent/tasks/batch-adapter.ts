import type { DatabaseSync } from 'node:sqlite'
import type { AiTaskRecord, AiTaskStatus } from '../../../shared/tasks.ts'
import { batchAction, recoverStaleBatchJobs } from '../../batch.ts'
import { runMigrations } from '../../storage/migrations.ts'
import { isFinished } from './store.ts'

const batchModeLabels: Record<string, string> = {
  category: '自动分类',
  subcategory: '二级分类',
  decision: '筛选采用',
  note: '生成备注',
  filter: '语义筛选',
  describe: '画面描述',
}

export function readBatchTasks(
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

export async function pauseBatchTask(
  db: DatabaseSync,
  jobId: string,
): Promise<{ task: AiTaskRecord | null; cancelled: boolean }> {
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

export async function discardBatchTask(
  db: DatabaseSync,
  jobId: string,
): Promise<boolean> {
  try {
    const row = db
      .prepare('SELECT project, state FROM batch_jobs WHERE job=?')
      .get(jobId) as { project: string; state: string } | undefined
    if (!row || !['completed', 'paused', 'failed'].includes(String(row.state)))
      return false
    await batchAction(db, {
      op: 'discard',
      id: String(row.project),
      job: jobId,
    })
    return true
  } catch {
    return false
  }
}

export async function clearFinishedBatchTasks(
  db: DatabaseSync,
): Promise<number> {
  let cleared = 0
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
        await batchAction(db, {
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
  return cleared
}
