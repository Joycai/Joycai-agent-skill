import type { DatabaseSync } from 'node:sqlite'
import type {
  Artwork,
  Deletion,
  ImagePlan,
  ImportProposal,
  Proposal,
  ReplaceProposal,
} from '../../../shared/agent.ts'
import type { CatalogQuery } from '../../../shared/catalog.ts'
import type { Change, Meta, Sample } from '../../../shared/library.ts'
import type { StoredUpload } from '../../uploads.ts'

export type ProposalPayload = Omit<Proposal, 'digest'> & {
  fingerprint: string
  revision: number
  scope: string[]
  changes: Change[]
  deletions?: Deletion[]
  artwork?: Artwork
  artworkPrompt?: string
  promptDigest?: string
  referencePaths?: string[]
  imagePlan?: ImagePlan
  imports?: ImportProposal[]
  replacements?: ReplaceProposal[]
  extensions?: Record<string, unknown>
}

export type ProposalExecutionContext = {
  db: DatabaseSync
  key: Proposal
  data: ProposalPayload
  question: string
  meta: Meta
  scope: Sample[]
  activeSamples: Sample[]
  png?: Buffer
  currentFingerprint: string
  currentRevision: number
  query?: CatalogQuery
  preparedImports: { imp: ImportProposal; upload: StoredUpload }[]
  preparedReplacements: {
    rep: ReplaceProposal
    encoded: { buffer: Buffer; sha256: string }
  }[]
  snapshot?: { fingerprint: string; [k: string]: unknown }
  usedUploadIds: Set<string>
}

export type ProposalHandler = {
  kind: 'artwork' | 'metadata-patch' | 'import-file' | 'replace-file' | 'delete-samples' | string
  matches: (ctx: ProposalExecutionContext) => boolean
  prepare?: (ctx: ProposalExecutionContext) => Promise<void> | void
  commit: (ctx: ProposalExecutionContext) => Promise<void>
  cleanup?: (ctx: ProposalExecutionContext) => Promise<void> | void
}
