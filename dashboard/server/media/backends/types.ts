import type { Artwork, LocalRoute } from '../../../shared/agent.ts'
import type { Sample } from '../../../shared/library.ts'
import type { DatabaseSync } from 'node:sqlite'

export type ImageGenerationRoute =
  | LocalRoute
  | ({ kind: 'local' } & LocalRoute)
  | {
      kind: 'remote'
      modelId: string
      endpoint: string
      model: string
      mode: 'generate' | 'edit'
      apiKey?: string
      params?: Record<string, unknown>
    }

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
