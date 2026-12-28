import { SyncError } from '../../core/errors.ts'
import type { ImageBackend, ImageGenerationRequest } from './types.ts'

export type {
  ImageBackend,
  ImageGenerationRequest,
  ImageGenerationResult,
} from './types.ts'

const backends = new Map<string, ImageBackend>()

export function registerImageBackend(backend: ImageBackend) {
  backends.set(backend.id, backend)
}

export function unregisterImageBackend(id: string) {
  backends.delete(id)
}

export function getImageBackend(id: string): ImageBackend | undefined {
  return backends.get(id)
}

export function listImageBackends(): ImageBackend[] {
  return [...backends.values()]
}

export function resolveImageBackend(
  request: ImageGenerationRequest,
): ImageBackend {
  // Iterate in reverse registration order so custom backends registered after
  // built-in defaults take priority.
  const list = [...backends.values()]
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].supports(request)) return list[i]
  }
  throw new SyncError('没有可用的图片生成后端。', 400)
}
