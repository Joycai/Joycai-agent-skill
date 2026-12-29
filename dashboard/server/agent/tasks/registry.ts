import type { DatabaseSync } from 'node:sqlite'
import type { AiTaskKind, AiTaskRecord } from '../../../shared/tasks.ts'

export type TaskRunnerAdapter = {
  kind: AiTaskKind | string
  start?: (db: DatabaseSync, input: unknown) => AiTaskRecord | Promise<AiTaskRecord>
  cancel?: (
    db: DatabaseSync,
    taskId: string,
  ) => Promise<{ task: AiTaskRecord | null; cancelled: boolean }>
}

const runners = new Map<string, TaskRunnerAdapter>()

export function registerTaskRunner(adapter: TaskRunnerAdapter) {
  runners.set(adapter.kind, adapter)
}

export function unregisterTaskRunner(kind: string) {
  runners.delete(kind)
}

export function getTaskRunner(kind: string): TaskRunnerAdapter | undefined {
  return runners.get(kind)
}

export function listTaskRunners(): TaskRunnerAdapter[] {
  return [...runners.values()]
}
