import type { Change } from './library'

export const visionLimit = 8
export const visionEdge = 768

export type RunKey = { id: string; thread: string; runId: string }
export const engines = { codex: 'Codex', agy: 'agy' } as const
export type Engine = keyof typeof engines
export type LocalMode = 'organize' | 'generate' | 'edit'
export type LocalRoute = {
  engine: Engine
  stamp: string
  mode: LocalMode
  authorized: true
}
export type LocalStatus = Partial<Record<Engine, string>>
export type Artwork = {
  sha256: string
  width: number
  height: number
  bytes: number
  engine: Engine
  mode: 'generate' | 'edit'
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
    notes: boolean
  }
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
      artwork?: Artwork
    }
  | { type: 'error'; message: string }
  | { type: 'done' }
