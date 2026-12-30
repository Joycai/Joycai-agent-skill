import { createHash, randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  chooseDirectory,
  getSkillPath,
  run,
  verify,
} from '../bridge/python-cli.ts'
import { SyncError } from '../core/errors.ts'
import { getRuntimeStore } from '../core/runtime-store.ts'
import type { CatalogQuery } from '../../shared/catalog.ts'
import { getProjectRow } from './media.ts'
import { register, synchronize } from './sync.ts'
import {
  applyWorkspaceInitPlan,
  assertSafeWorkspaceRoot,
  buildTemplateInitPlan,
  inspectWorkspaceDirectory,
} from './workspace-init.ts'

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

export function workspaceTargetKey(root: string): string {
  return createHash('sha256').update(root).digest('hex').slice(0, 24)
}

export function rememberRepair(root: string): string {
  const pendingRepairs = getRuntimeStore().repairs
  pruneRepairs()
  const token = randomUUID()
  pendingRepairs.set(token, { root, created: Date.now() })
  return token
}

function isMissingEntryError(err: unknown): boolean {
  if (
    err &&
    typeof err === 'object' &&
    'code' in err &&
    (err as NodeJS.ErrnoException).code === 'ENOENT'
  ) {
    return true
  }
  return err instanceof SyncError && err.message === '缺少项目登记表。'
}

export async function resolveRepairRoot(
  db: DatabaseSync,
  target: { id?: string; repairToken?: string },
  options: { requireStudio?: boolean } = {},
): Promise<string> {
  const requireStudio = options.requireStudio ?? true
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
  if (requireStudio) {
    await verify(root)
  } else {
    await assertSafeWorkspaceRoot(root)
  }
  return root
}

async function runRepairCli(root: string, apply: boolean): Promise<RepairReport> {
  const output = await run(process.env.FRAMEBASE_PYTHON || 'python3', [
    '-I',
    '-B',
    '-X',
    'utf8',
    getSkillPath(),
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

export async function openChosenRoot(
  db: DatabaseSync,
  chosenPath: string,
  query?: CatalogQuery,
) {
  let root: string
  try {
    root = await realpath(resolve(chosenPath))
  } catch (err) {
    if (isMissingEntryError(err)) {
      throw new SyncError('找不到该项目目录，请检查文件夹是否已被移动或删除。', 404)
    }
    throw err
  }
  try {
    const id = await register(db, root)
    return await synchronize(db, id, 'open', undefined, undefined, query)
  } catch (err) {
    if (isMissingEntryError(err)) {
      const summary = await inspectWorkspaceDirectory(root)
      if (!summary.hasProjectJson) {
        throw new SyncError(
          '该目录缺少 .studio/project.json 等工作区文件，可能是旧版 Skill 目录或尚未初始化。',
          422,
          {
            repairToken: rememberRepair(root),
            targetKey: workspaceTargetKey(root),
            folder: summary.folder,
            needsInit: true,
            initReason: 'missing_studio',
            workspaceSummary: summary,
          },
        )
      }
    }
    if (err instanceof SyncError && err.status === 422) {
      try {
        await verify(root)
        const summary = await inspectWorkspaceDirectory(root).catch(() => undefined)
        throw new SyncError(err.message, 422, {
          repairToken: rememberRepair(root),
          targetKey: workspaceTargetKey(root),
          folder: basename(root),
          initReason: 'broken_manifest',
          ...(summary ? { workspaceSummary: summary } : {}),
        })
      } catch (verifyErr) {
        if (verifyErr instanceof SyncError && verifyErr.extra?.repairToken)
          throw verifyErr
      }
    }
    throw err
  }
}

export async function chooseProject(db: DatabaseSync, query?: CatalogQuery) {
  const chosen = await chooseDirectory()
  return openChosenRoot(db, chosen, query)
}

export async function handleOpenFailure(
  db: DatabaseSync,
  id: string,
  err: unknown,
): Promise<never> {
  let root: string
  try {
    root = getProjectRow(db, id).root
  } catch {
    throw err
  }
  try {
    await stat(root)
  } catch (statErr) {
    if (isMissingEntryError(statErr)) {
      throw new SyncError('找不到该项目目录，请检查文件夹是否已被移动或删除。', 404)
    }
    throw err
  }
  if (isMissingEntryError(err)) {
    const summary = await inspectWorkspaceDirectory(root)
    if (!summary.hasProjectJson) {
      throw new SyncError(
        '该目录缺少 .studio/project.json 等工作区文件，可能是旧版 Skill 目录或尚未初始化。',
        422,
        {
          repairId: id,
          targetKey: workspaceTargetKey(root),
          folder: summary.folder,
          needsInit: true,
          initReason: 'missing_studio',
          workspaceSummary: summary,
        },
      )
    }
  }
  if (err instanceof SyncError && err.status === 422) {
    const summary = await inspectWorkspaceDirectory(root).catch(() => undefined)
    throw new SyncError(err.message, 422, {
      repairId: id,
      targetKey: workspaceTargetKey(root),
      folder: basename(root),
      initReason: 'broken_manifest',
      ...(summary ? { workspaceSummary: summary } : {}),
    })
  }
  throw err
}

export async function templateInitWorkspace(
  db: DatabaseSync,
  target: { id?: string; repairToken?: string },
  query?: CatalogQuery,
) {
  const root = await resolveRepairRoot(db, target, { requireStudio: false })
  const plan = await buildTemplateInitPlan(root)
  const snapshot = await applyWorkspaceInitPlan(db, root, plan, query)
  invalidatePendingWorkspaceInit(root)
  if (target.repairToken) getRuntimeStore().repairs.delete(target.repairToken)
  return snapshot
}

export async function diagnoseProject(
  db: DatabaseSync,
  target: { id?: string; repairToken?: string },
): Promise<RepairReport> {
  const root = await resolveRepairRoot(db, target)
  return runRepairCli(root, false)
}

function invalidatePendingWorkspaceInit(root: string) {
  const now = Date.now()
  const aiTasks = getRuntimeStore().aiTasks as Map<
    string,
    {
      kind?: string
      workspaceRoot?: string
      status?: string
      updatedAt?: number
      finishedAt?: number
      subtitle?: string
      progress?: { stage: string; detail?: string }
      result?: unknown
      workspaceInitPlan?: unknown
    }
  >
  for (const entry of aiTasks.values()) {
    if (
      entry.kind === 'workspace_init' &&
      entry.workspaceRoot === root &&
      entry.status === 'needs_review'
    ) {
      entry.status = 'cancelled'
      entry.updatedAt = now
      entry.finishedAt = now
      entry.progress = { stage: '目录已更新，方案已失效', detail: entry.subtitle }
      entry.result = undefined
      entry.workspaceInitPlan = undefined
    }
  }
}

export async function repairProject(
  db: DatabaseSync,
  target: { id?: string; repairToken?: string },
  query?: CatalogQuery,
) {
  const root = await resolveRepairRoot(db, target)
  const report = await runRepairCli(root, true)
  invalidatePendingWorkspaceInit(root)
  if (target.repairToken) getRuntimeStore().repairs.delete(target.repairToken)
  const id = await register(db, root)
  const snapshot = await synchronize(db, id, 'open', undefined, undefined, query)
  return { ...snapshot, repair: report }
}
