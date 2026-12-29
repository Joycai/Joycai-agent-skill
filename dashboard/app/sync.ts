import { AGENT_ACTIONS, type AttachmentRef } from '../shared/agent'
import type { CatalogCounts, CatalogPage, CatalogQuery } from '../shared/catalog'
import { type Meta, type Media, type Change, type Patch, validateMeta } from '../shared/library'
import type {
  WorkspaceDirectorySummary,
  WorkspaceInitReason,
} from '../shared/workspace-init'

export type BuildStatus = {
  fingerprint: string
  needs_build: boolean
  buildError?: string
  build?: {
    state: 'queued' | 'running' | 'failed' | 'ready'
    revision: number
    attempts: number
    retryAt?: number
    mode?: 'incremental' | 'full'
    error?: string
  }
}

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

export type Snapshot = BuildStatus & {
  page?: CatalogPage
  query?: CatalogQuery
  counts?: CatalogCounts
  recordCount?: number
  undoId?: string
  warningCount?: number
  id: string
  folder: string
  title: string
  meta: Meta
  initialized: boolean
  inventory: (Media & { path: string })[]
  warnings?: string[]
  offline?: string
  repair?: RepairReport
  scan?: {
    quick: boolean
    hashed: number
    reused: number
    inserted: number
    updated: number
    deleted: number
  }
}
export class SyncConflict extends Error {
  status = 409
}
export class HttpError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}
export class SyncRepairableError extends Error {
  status = 422
  repairToken?: string
  repairId?: string
  targetKey?: string
  folder?: string
  needsInit?: boolean
  initReason?: WorkspaceInitReason
  workspaceSummary?: WorkspaceDirectorySummary
  constructor(
    message: string,
    info: {
      repairToken?: string
      repairId?: string
      targetKey?: string
      folder?: string
      needsInit?: boolean
      initReason?: WorkspaceInitReason
      workspaceSummary?: WorkspaceDirectorySummary
    },
  ) {
    super(message)
    this.repairToken = info.repairToken
    this.repairId = info.repairId
    this.targetKey = info.targetKey
    this.folder = info.folder
    this.needsInit = info.needsInit
    this.initReason = info.initReason
    this.workspaceSummary = info.workspaceSummary
  }
}
function endpointForAction(action: string): string {
  if (action === 'discardUpload') return '/api/uploads'
  if (action === 'batch') return '/api/batch'
  if (action === 'providers') return '/api/providers'
  if (AGENT_ACTIONS.has(action)) return '/api/agent'
  return '/api/projects'
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function libraryApi<T = any>(
  action: string,
  params: object = {},
): Promise<T> {
  const res = await fetch('/api/library', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Framebase': '1' },
    body: JSON.stringify({ action, ...params }),
  })
  if (!res.ok) {
    throw Error(
      res.status === 409
        ? '草稿已在其他窗口更改，请重新打开项目。'
        : '本机数据库不可用，未保存修改。',
    )
  }
  return res.json()
}

export async function live<T = Snapshot>(
  action: string,
  params: object = {},
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(endpointForAction(action), {
    signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Framebase': '1' },
    body: JSON.stringify({ action, ...params }),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    const message = data?.message ?? '请求失败，请重新同步。'
    if (res.status === 409) throw new SyncConflict(message)
    if (data?.repairToken || data?.repairId)
      throw new SyncRepairableError(message, {
        repairToken: data.repairToken,
        repairId: data.repairId,
        targetKey: data.targetKey,
        folder: data.folder,
        needsInit: Boolean(data.needsInit),
        initReason: data.initReason,
        workspaceSummary: data.workspaceSummary,
      })
    throw new HttpError(message, res.status)
  }
  const value = await res.json()
  // Only the current page is ever materialized here. Whole-project export
  // uses its own explicit action, independent of any search or selection.
  if (value?.page && value.meta) {
    value.meta.samples = value.page.samples
    value.inventory = value.page.inventory
  }
  if (value?.meta) validateMeta(value.meta)
  return value
}

// Undo uses the same narrow change format. Never send an entire client
// snapshot back to disk: provenance and unrecognized fields belong to Skill.
export function difference(before: Meta, after: Meta): Change[] {
  const previous = new Map(before.samples.map((s) => [s.path, s]))
  const changes: Change[] = []
  for (const sample of after.samples) {
    const old = previous.get(sample.path)
    if (!old) throw Error('样本清单已变化，请重新同步。')
    const patch: Patch = {}
    if (old.decision !== sample.decision) patch.decision = sample.decision
    if (old.category !== sample.category) patch.category = sample.category
    if ((old.subcategory ?? '') !== (sample.subcategory ?? ''))
      patch.subcategory = sample.subcategory ?? ''
    if (old.note !== sample.note) patch.note = sample.note
    if (Object.keys(patch).length) changes.push({ path: sample.path, patch })
  }
  return changes
}

export async function uploadAttachment(
  projectId: string,
  thread: string,
  file: File,
  signal?: AbortSignal,
): Promise<AttachmentRef> {
  const form = new FormData()
  form.append('project', projectId)
  form.append('thread', thread)
  form.append('file', file)
  const res = await fetch('/api/uploads', {
    method: 'POST',
    signal,
    headers: { 'X-Framebase': '1' },
    body: form,
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw Error(data?.message ?? '图片上传失败，请检查格式和大小。')
  }
  return res.json()
}
