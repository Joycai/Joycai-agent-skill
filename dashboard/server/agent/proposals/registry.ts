import {
  artworkProposalHandler,
  deleteSamplesProposalHandler,
  importFileProposalHandler,
  metadataPatchProposalHandler,
  replaceFileProposalHandler,
} from './handlers.ts'
import type { ProposalHandler } from './types.ts'

export type { ProposalExecutionContext, ProposalHandler, ProposalPayload } from './types.ts'

export type ProposalRegistry = {
  register: (handler: ProposalHandler) => void
  unregister: (kind: string) => void
  list: () => ProposalHandler[]
}

export function createProposalRegistry(
  initial: readonly ProposalHandler[] = [],
): ProposalRegistry {
  const map = new Map<string, ProposalHandler>()
  for (const h of initial) map.set(h.kind, h)
  return {
    register(handler) {
      map.set(handler.kind, handler)
    },
    unregister(kind) {
      map.delete(kind)
    },
    list() {
      return [...map.values()]
    },
  }
}

export const defaultProposalRegistry = createProposalRegistry([
  artworkProposalHandler,
  metadataPatchProposalHandler,
  importFileProposalHandler,
  replaceFileProposalHandler,
  deleteSamplesProposalHandler,
])

export function registerProposalHandler(handler: ProposalHandler) {
  defaultProposalRegistry.register(handler)
}

export function unregisterProposalHandler(kind: string) {
  defaultProposalRegistry.unregister(kind)
}
