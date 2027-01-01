import type { Artwork, LocalRoute } from '../../../shared/agent.ts'
import type { ImageProtocol, ReasoningEffort } from '../../../shared/model-presets.ts'
import type { Sample } from '../../../shared/library.ts'
import type { DatabaseSync } from 'node:sqlite'

export type RemoteImageRoute = {
  kind: 'remote'
  modelId: string
  endpoint: string
  model: string
  protocol: ImageProtocol
  mode: 'generate' | 'edit'
  apiKey?: string
  aspectRatio?: string
  quality?: string
  resolution?: string
  outputFormat?: string
  background?: string
  reasoningEffort?: ReasoningEffort
  modelLabel?: string
  params?: Record<string, unknown>
}

export type ImageGenerationRoute =
  | LocalRoute
  | ({ kind: 'local' } & LocalRoute)
  | RemoteImageRoute

export type ImageGenerationRequest = {
  db: DatabaseSync
  projectId: string
  route: ImageGenerationRoute
  samples: Sample[]
  prompt: string
  signal: AbortSignal
  targetCategory?: string
  targetSubcategory?: string
}

export type ImageGenerationResult = {
  artwork: Artwork
  png: Buffer
}

export type ImageBackend = {
  id: string
  supports: (request: ImageGenerationRequest) => boolean
  generate: (request: ImageGenerationRequest) => Promise<ImageGenerationResult>
}
