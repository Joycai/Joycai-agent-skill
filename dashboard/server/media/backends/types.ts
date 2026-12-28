import type { Artwork, LocalRoute } from '../../../shared/agent.ts'
import type { Sample } from '../../../shared/library.ts'
import type { DatabaseSync } from 'node:sqlite'

export type ImageGenerationRequest = {
  db: DatabaseSync
  projectId: string
  route: LocalRoute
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
