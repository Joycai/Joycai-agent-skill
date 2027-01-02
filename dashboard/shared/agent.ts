import type { Change, Status } from './library.ts'

export const visionLimit = 8
export const visionEdge = 768

export const AGENT_ACTIONS = new Set([
  'localStatus',
  'localModels',
  'agent',
  'cancelRun',
  'executePlan',
  'approve',
  'updateReferenceIndex',
  'listTasks',
  'getTask',
  'startIndexUpdate',
  'startWorkspaceInit',
  'startAgent',
  'startImagePlan',
  'cancelTask',
  'dismissTask',
  'clearFinishedTasks',
])

export const toolLabels: Record<string, string> = {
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

export type RunKey = { id: string; thread: string; runId: string }
export const engines = { codex: 'Codex', agy: 'agy' } as const
export type Engine = keyof typeof engines
export const localModelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
export const localEffortLabels = {
  '': '默认',
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
} as const
export type LocalEffort = Exclude<keyof typeof localEffortLabels, ''>
export const engineEfforts: Record<Engine, readonly LocalEffort[]> = {
  codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
  agy: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
}
export type LocalModelOption = { id: string; label: string }
export const codexModelPresets: readonly LocalModelOption[] = [
  { id: 'gpt-5.4', label: 'gpt-5.4' },
  { id: 'gpt-5.4-mini', label: 'gpt-5.4-mini' },
  { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex' },
  { id: 'gpt-5.2-codex', label: 'gpt-5.2-codex' },
  { id: 'o3', label: 'o3' },
]
export type LocalMode = 'organize' | 'generate' | 'edit'
export type LocalRoute = {
  engine: Engine
  stamp: string
  mode: LocalMode
  model?: string
  effort?: LocalEffort
  authorized: true
}
export type LocalStatus = Partial<Record<Engine, string>>
export type Artwork = {
  sha256: string
  width: number
  height: number
  bytes: number
  engine: Engine | 'remote'
  modelLabel?: string
  mode: 'generate' | 'edit'
  referenceCount?: number
  targetCategory?: string
  targetSubcategory?: string
}
export type AttachmentRef = {
  uploadId: string
  sha256: string
  name?: string
  width?: number
  height?: number
  bytes?: number
  mime?: string
  url?: string
}
export type ImagePlan = {
  prompt: string
  mode: 'generate' | 'edit'
  referenceSampleIds: string[]
  referencePaths: string[]
  targetCategory?: string
  targetSubcategory?: string
}
export type ImportProposal = {
  uploadId: string
  sha256: string
  directory: string
  filename: string
  title?: string
  category?: string
  subcategory?: string
  decision?: Status
  note?: string
}
export type ReplaceProposal = {
  uploadId: string
  sha256: string
  targetSampleId: string
  targetPath: string
  targetSha256: string
  reason: string
  category?: string
  subcategory?: string
  decision?: Status
  note?: string
}

type Recipient =
  | {
      local?: never
      modelId: string
      endpoint: string
      model: string
      verifiedAt: number
      // Only supplied on an explicitly authorized, single-use vision run.
      sendImages?: boolean
      visionVerifiedAt?: number
    }
  | {
      local: LocalRoute
      modelId?: never
      endpoint?: never
      model?: never
      verifiedAt?: never
      sendImages?: boolean
      visionVerifiedAt?: never
    }
export type RunInput = RunKey &
  Recipient & {
    query: string
    fingerprint: string
    revision: number
    scope: string[]
    scopeType?: 'selected' | 'view'
    notes: boolean
    allowProjectRefs?: boolean
    attachments?: AttachmentRef[]
  }
export type Deletion = { path: string; reason: string }
export type Proposal = RunKey & { digest: string; expires: number }
export type AgentEvent =
  | { type: 'vision'; stage: 'prepare' | 'analyze'; count: number }
  | { type: 'observations'; descriptions: string[] }
  | { type: 'matches'; ids: string[] }
  | { type: 'round'; round: number }
  | { type: 'text'; text: string }
  | { type: 'tool' | 'result'; name: string; callId: string }
  | { type: 'usage'; usage: Record<string, number> }
  | {
      type: 'proposal'
      proposal: Proposal
      changes: Change[]
      deletions?: Deletion[]
      artwork?: Artwork
      imagePlan?: ImagePlan
      imports?: ImportProposal[]
      replacements?: ReplaceProposal[]
      extensions?: Record<string, unknown>
    }
  | { type: 'error'; message: string }
  | { type: 'done' }
