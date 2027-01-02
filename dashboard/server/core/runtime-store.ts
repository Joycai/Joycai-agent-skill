import type { FSWatcher } from 'node:fs'

export type WatchMonitor = {
  handle: FSWatcher
  changed: boolean
  checked: number
  timer: NodeJS.Timeout
}

export type PromptCacheEntry = {
  fingerprint: string
  prompts: Map<string, string>
}

export type RepairSessionEntry = {
  root: string
  created: number
}

export type UploadEntryBase = {
  uploadId: string
  project: string
  thread: string
  name: string
  sha256: string
  mime: string
  width: number
  height: number
  bytes: number
  expires: number
  buffer: Buffer
  timer: NodeJS.Timeout
}

export type PendingArtworkEntry = {
  png: Buffer
  expires: number
  timer: NodeJS.Timeout
}

export type AiTaskRuntimeEntry = {
  stop: AbortController
}

export type PreviewImage = { data: Buffer; type: string }

export type PreviewCacheState = {
  cache: Map<string, PreviewImage>
  pending: Map<string, Promise<PreviewImage>>
  bytes: number
  active: number
  queue: (() => void)[]
}

export type RuntimeStore = {
  edits: Map<string, Promise<unknown>>
  worker?: NodeJS.Timeout
  rebuilderCleanup?: () => void
  httpSession?: string
  watchers: Map<string, WatchMonitor>
  prompts: Map<string, PromptCacheEntry>
  repairs: Map<string, RepairSessionEntry>
  identities: Map<string, { stamp: string; id: Promise<unknown> }>
  uploads: Map<string, UploadEntryBase>
  pendingArtwork: Map<string, PendingArtworkEntry>
  activeRuns: Map<string, AbortController>
  batchRuns: Map<string, AbortController>
  aiTasks: Map<string, AiTaskRuntimeEntry>
  preview: PreviewCacheState
}

const g = globalThis as typeof globalThis & {
  framebaseEdits?: Map<string, Promise<unknown>>
  framebaseWorker?: NodeJS.Timeout
  framebaseActiveRuns?: Map<string, AbortController>
  framebaseHttpSession?: string
  framebaseRuntime?: RuntimeStore
}

// Next.js can load route handlers and the Node instrumentation hook in separate
// bundles, and HMR can reload modules. Share process-wide mutable runtime state
// on globalThis so edits, watchers, uploads, and pending artwork stay consistent.
export function getRuntimeStore(): RuntimeStore {
  if (!g.framebaseRuntime) {
    g.framebaseRuntime = {
      edits: (g.framebaseEdits ??= new Map<string, Promise<unknown>>()),
      worker: g.framebaseWorker,
      httpSession: g.framebaseHttpSession,
      watchers: new Map<string, WatchMonitor>(),
      prompts: new Map<string, PromptCacheEntry>(),
      repairs: new Map<string, RepairSessionEntry>(),
      identities: new Map<string, { stamp: string; id: Promise<unknown> }>(),
      uploads:
        (g as { framebaseUploads?: Map<string, UploadEntryBase> })
          .framebaseUploads ?? new Map<string, UploadEntryBase>(),
      pendingArtwork: new Map<string, PendingArtworkEntry>(),
      activeRuns: (g.framebaseActiveRuns ??= new Map<string, AbortController>()),
      batchRuns: new Map<string, AbortController>(),
      aiTasks: new Map<string, AiTaskRuntimeEntry>(),
      preview: {
        cache: new Map<string, PreviewImage>(),
        pending: new Map<string, Promise<PreviewImage>>(),
        bytes: 0,
        active: 0,
        queue: [],
      },
    }
  }
  return g.framebaseRuntime
}

export function setRebuilderWorker(
  timer: NodeJS.Timeout | undefined,
  cleanup?: () => void,
) {
  const store = getRuntimeStore()
  store.worker = timer
  store.rebuilderCleanup = cleanup
  g.framebaseWorker = timer
}

export function getRebuilderWorker(): NodeJS.Timeout | undefined {
  return getRuntimeStore().worker ?? g.framebaseWorker
}

export function clearRuntimeStore() {
  const store = getRuntimeStore()
  for (const m of store.watchers.values()) {
    clearTimeout(m.timer)
    m.handle.close()
  }
  store.watchers.clear()
  for (const entry of store.uploads.values()) clearTimeout(entry.timer)
  store.uploads.clear()
  for (const entry of store.pendingArtwork.values()) clearTimeout(entry.timer)
  store.pendingArtwork.clear()
  for (const controller of store.activeRuns.values()) controller.abort()
  store.activeRuns.clear()
  for (const controller of store.batchRuns.values()) controller.abort()
  store.batchRuns.clear()
  for (const entry of store.aiTasks.values()) entry.stop.abort()
  store.aiTasks.clear()
  store.preview.cache.clear()
  store.preview.pending.clear()
  store.preview.bytes = 0
  store.prompts.clear()
  store.repairs.clear()
  store.identities.clear()
  store.edits.clear()
  if (store.worker) {
    clearInterval(store.worker)
  }
  if (store.rebuilderCleanup) {
    try {
      store.rebuilderCleanup()
    } catch {
      // ignore close errors during teardown
    }
  }
  setRebuilderWorker(undefined, undefined)
}
