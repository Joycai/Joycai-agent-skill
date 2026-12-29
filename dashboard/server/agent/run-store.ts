import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { RunKey } from '../../shared/agent.ts'
import { SyncError } from '../core/errors.ts'
import { runMigrations } from '../storage/migrations.ts'

export const agentLimits = {
  scope: 100,
  rounds: 6,
  calls: 32,
  tokens: 64000,
  bytes: 128000,
  ms: 90000,
  visualRounds: 18,
  visualCalls: 64,
  visualBytes: 256000,
  visualMs: 240000,
  maxVisionBatches: 16,
  maxInspectedImages: 100,
  localMs: 600000,
  approval: 600000,
}

export const hashProposal = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex')

export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(v)

const g = globalThis as typeof globalThis & {
  framebaseActiveRuns?: Map<string, AbortController>
}
export const activeRuns = (g.framebaseActiveRuns ??= new Map<string, AbortController>())

export function ensureAgentSchema(db: DatabaseSync) {
  runMigrations(db)
  db.prepare(
    `UPDATE agent_runs SET state='expired' WHERE (state='pending' AND expires<=?) OR
      (state='running' AND started < CASE WHEN model LIKE 'local:%' THEN ? ELSE ? END)`,
  ).run(
    Date.now(),
    Date.now() - agentLimits.localMs - 5000,
    Date.now() - agentLimits.visualMs - 5000,
  )
}

export function validateRunKey(key: RunKey) {
  if (
    !key ||
    typeof key.id !== 'string' ||
    !isUuid(key.thread) ||
    !isUuid(key.runId)
  )
    throw new SyncError('无效的助手请求。', 400)
}
