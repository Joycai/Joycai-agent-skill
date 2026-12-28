import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  chooseDirectory,
  run,
  skill,
  verify,
} from '../bridge/python-cli.ts'
import { SyncError } from '../core/errors.ts'
import { getRuntimeStore } from '../core/runtime-store.ts'
import type { CatalogQuery } from '../../shared/catalog.ts'
import { getProjectRow } from './media.ts'
import { register, synchronize } from './sync.ts'

export type RepairAction = {
  code: string
  file: string
  summary: string
  detail: string
}
export type RepairIssue = {
  file: string
  message: string
}
export type RepairReport = {
  valid: boolean
  applied: boolean
  can_apply: boolean
  actions: RepairAction[]
  unfixable: RepairIssue[]
  backups: string[]
  folder?: string
}

const REPAIR_TTL_MS = 30 * 60 * 1000
const MAX_PENDING_REPAIRS = 20

function pruneRepairs() {
  const pendingRepairs = getRuntimeStore().repairs
  const now = Date.now()
  for (const [token, entry] of pendingRepairs) {
    if (now - entry.created > REPAIR_TTL_MS) pendingRepairs.delete(token)
  }
  while (pendingRepairs.size > MAX_PENDING_REPAIRS) {
    const oldest = pendingRepairs.keys().next().value
    if (!oldest) break
    pendingRepairs.delete(oldest)
  }
}

export function rememberRepair(root: string): string {
  const pendingRepairs = getRuntimeStore().repairs
  pruneRepairs()
  const token = randomUUID()
  pendingRepairs.set(token, { root, created: Date.now() })
  return token
}

async function resolveRepairRoot(
  db: DatabaseSync,
  target: { id?: string; repairToken?: string },
): Promise<string> {
  let root: string | undefined
  if (typeof target.id === 'string' && target.id) {
    root = getProjectRow(db, target.id).root
  } else if (typeof target.repairToken === 'string' && target.repairToken) {
    pruneRepairs()
    const entry = getRuntimeStore().repairs.get(target.repairToken)
    if (!entry)
      throw new SyncError('修复会话已过期，请重新选择项目目录。', 404)
    root = entry.root
  } else {
    throw new SyncError('无效的修复请求。', 400)
  }
  await verify(root)
  return root
}

async function runRepairCli(root: string, apply: boolean): Promise<RepairReport> {
  const output = await run(process.env.FRAMEBASE_PYTHON || 'python3', [
    '-I',
    '-B',
    '-X',
    'utf8',
    skill,
    'repair',
    root,
    '--json',
    ...(apply ? ['--apply'] : []),
  ])
  const parsed = JSON.parse(output)
  if (
    !parsed ||
    typeof parsed.valid !== 'boolean' ||
    typeof parsed.can_apply !== 'boolean' ||
    !Array.isArray(parsed.actions) ||
    !Array.isArray(parsed.unfixable)
  )
    throw new SyncError('Skill 修复接口返回格式不兼容。')
  return { ...parsed, folder: basename(root) }
}

export async function chooseProject(db: DatabaseSync, query?: CatalogQuery) {
  const chosen = await chooseDirectory()
  const root = await realpath(resolve(chosen))
  try {
    const id = await register(db, root)
    return await synchronize(db, id, 'open', undefined, undefined, query)
  } catch (err) {
    if (err instanceof SyncError && err.status === 422) {
      try {
        await verify(root)
        throw new SyncError(err.message, 422, {
          repairToken: rememberRepair(root),
          folder: basename(root),
        })
      } catch (verifyErr) {
        if (verifyErr instanceof SyncError && verifyErr.extra?.repairToken)
          throw verifyErr
      }
    }
    throw err
  }
}

export async function diagnoseProject(
  db: DatabaseSync,
  target: { id?: string; repairToken?: string },
): Promise<RepairReport> {
  const root = await resolveRepairRoot(db, target)
  return runRepairCli(root, false)
}

export async function repairProject(
  db: DatabaseSync,
  target: { id?: string; repairToken?: string },
  query?: CatalogQuery,
) {
  const root = await resolveRepairRoot(db, target)
  const report = await runRepairCli(root, true)
  if (target.repairToken) getRuntimeStore().repairs.delete(target.repairToken)
  const id = await register(db, root)
  const snapshot = await synchronize(db, id, 'open', undefined, undefined, query)
  return { ...snapshot, repair: report }
}
