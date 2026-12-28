import type { Change, Status } from './library.ts'
import type { Proposal } from './agent.ts'

export const batchLimit = 10000
export type BatchMode =
  | 'category'
  | 'subcategory'
  | 'filter'
  | 'decision'
  | 'note'
  | 'describe'
export type BatchResult = {
  description: string
  category?: string
  subcategory?: string
  match?: boolean
  decision?: Status
  note?: string
}
export type BatchTarget = {
  modelId: string
  endpoint: string
  model: string
  verifiedAt: number
  visionVerifiedAt: number
}
export type BatchStart = BatchTarget & {
  op: 'start'
  id: string
  sendImages: true
  revision: number
  fingerprint: string
  scope: string[]
  query: string
  mode: BatchMode
  batchSize: number
  parentCategory?: string
  knownCategories?: string[]
  knownSubcategories?: Record<string, string[]>
}
export type BatchRequest =
  | BatchStart
  | { op: 'status'; id: string }
  | { op: 'pause' | 'discard' | 'report'; id: string; job: string }
  | ({
      op: 'resume'
      id: string
      job: string
      sendImages: true
      batchSize?: number
    } & BatchTarget)
export type BatchState =
  'running' | 'pausing' | 'paused' | 'failed' | 'completed' | 'discarded'
export type BatchSummary = BatchTarget & {
  id: string
  job: string
  revision: number
  fingerprint: string
  query: string
  mode: BatchMode
  batchSize: number
  state: BatchState
  total: number
  done: number
  cached: number
  calls: number
  tokens: number
  error?: string
  parentCategory?: string
  knownCategories?: string[]
  knownSubcategories?: Record<string, string[]>
}
export type BatchReport = {
  changedIds?: string[]
  rows: (BatchResult & { sampleId: string })[]
  changes: Change[]
  proposal?: Proposal
  applied: boolean
}
