import type {
  AttachmentRef,
  Deletion,
  ImagePlan,
  ImportProposal,
  ReplaceProposal,
} from '../../../shared/agent.ts'
import type { Change, Meta, Sample } from '../../../shared/library.ts'

export type ToolKind = 'read' | 'inspect' | 'propose' | 'external'

export type ToolArgs = Record<string, unknown>

export type ImageInspectRequest = {
  samples: Sample[]
  refIds: string[]
  focus?: string
}

export type ImageInspectContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

export type ImageInspectResult = {
  content: ImageInspectContentBlock[]
  text?: string
}

export type ImageInspector = (
  request: ImageInspectRequest,
) => Promise<ImageInspectResult>

export type ToolSessionContext = {
  meta?: Meta
  active?: Sample[]
  scanRoots?: string[]
  attachments?: AttachmentRef[]
  allowInspectImages?: boolean
  allowProjectRefs?: boolean
  inspectImages?: ImageInspector
}

export type ToolExecutionOutput =
  | string
  | {
      text: string
      content?: ImageInspectContentBlock[]
    }

export type ToolDefinition<TArgs extends ToolArgs = ToolArgs> = {
  name: string
  kind: ToolKind
  description: string
  properties: ToolArgs
  required?: string[]
  enabled?: (ctx: ToolSessionContext) => boolean
  execute: (args: TArgs, ctx: ToolSessionContext) => unknown | Promise<unknown>
}

export type ToolSource = {
  id: string
  listTools: (ctx: ToolSessionContext) => Promise<ToolDefinition[]>
}

export type RefTable = {
  scope: Sample[]
  activeSamples: Sample[]
  refFor: (s: Sample) => { ref_id: string; in_scope: boolean }
  resolveRef: (ref: unknown) => Sample
  sample: (key: unknown) => Sample
  validateIds: (ids: unknown) => asserts ids is number[]
  idSchema: ToolArgs
  refIdSchema: ToolArgs
  idsSchema: ToolArgs
}

export type StagedProposals = {
  changes: () => Change[]
  deletions: () => Deletion[]
  matches: () => string[] | undefined
  imagePlan: () => ImagePlan | undefined
  imports: () => ImportProposal[]
  replacements: () => ReplaceProposal[]
}
