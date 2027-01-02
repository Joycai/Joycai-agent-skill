import type {
  Artwork,
  Deletion,
  ImagePlan,
  ImportProposal,
  Proposal,
  ReplaceProposal,
} from './agent.ts'
import type { Change } from './library.ts'
import type {
  WorkspaceInitReason,
  WorkspaceInitTaskResult,
} from './workspace-init.ts'

export type AiTaskKind =
  | 'index_update'
  | 'assistant_run'
  | 'image_plan'
  | 'batch'
  | 'workspace_init'

export type AiTaskStatus =
  | 'running'
  | 'needs_review'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type AiTaskProgress = {
  stage: string
  current?: number
  total?: number
  detail?: string
}

export type IndexUpdateTaskResult = {
  path: string
  content: string
  summary: string
  engineLabel: string
  baseMtimeMs?: number
}

export type AssistantRunTaskResult = {
  thread: string
  runId: string
  query: string
  source?: string
  text: string
  tokens?: number
  matches?: string[]
  descriptions?: string[]
  proposal?: Proposal
  changes: Change[]
  deletions?: Deletion[]
  artwork?: Artwork
  imagePlan?: ImagePlan
  imports?: ImportProposal[]
  replacements?: ReplaceProposal[]
  extensions?: Record<string, unknown>
}

export type ImagePlanTaskResult = {
  thread: string
  runId: string
  proposal: Proposal
  artwork: Artwork
  text: string
  changes?: Change[]
  deletions?: Deletion[]
  imports?: ImportProposal[]
  replacements?: ReplaceProposal[]
}

export type AiTaskResult =
  | IndexUpdateTaskResult
  | AssistantRunTaskResult
  | ImagePlanTaskResult
  | WorkspaceInitTaskResult

export type AiTaskRecord = {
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
  batchJobId?: string
  repairId?: string
  targetKey?: string
  folder?: string
  initReason?: WorkspaceInitReason
  canCancel?: boolean
  hasResult?: boolean
  result?: AiTaskResult
}

export type AiTasksSnapshot = {
  activeCount: number
  reviewCount: number
  tasks: AiTaskRecord[]
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`
}
