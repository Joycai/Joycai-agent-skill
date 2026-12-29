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

export type RuntimeStore = {
  edits: Map<string, Promise<unknown>>
  worker?: NodeJS.Timeout
  watchers: Map<string, WatchMonitor>
  prompts: Map<string, PromptCacheEntry>
  repairs: Map<string, RepairSessionEntry>
  identities: Map<string, { stamp: string; id: Promise<unknown> }>
  uploads: Map<string, UploadEntryBase>
  pendingArtwork: Map<string, PendingArtworkEntry>
  aiTasks: Map<string, AiTaskRuntimeEntry>
}

const g = globalThis as typeof globalThis & {
  framebaseEdits?: Map<string, Promise<unknown>>
  framebaseWorker?: NodeJS.Timeout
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
      watchers: new Map<string, WatchMonitor>(),
      prompts: new Map<string, PromptCacheEntry>(),
      repairs: new Map<string, RepairSessionEntry>(),
      identities: new Map<string, { stamp: string; id: Promise<unknown> }>(),
      uploads:
        (g as { framebaseUploads?: Map<string, UploadEntryBase> })
          .framebaseUploads ?? new Map<string, UploadEntryBase>(),
      pendingArtwork: new Map<string, PendingArtworkEntry>(),
      aiTasks: new Map<string, AiTaskRuntimeEntry>(),
    }
  }
  return g.framebaseRuntime
}

export function setRebuilderWorker(timer: NodeJS.Timeout | undefined) {
  const store = getRuntimeStore()
  store.worker = timer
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
  for (const entry of store.aiTasks.values()) entry.stop.abort()
  store.aiTasks.clear()
  store.prompts.clear()
  store.repairs.clear()
  store.identities.clear()
  store.edits.clear()
  if (store.worker) {
    clearInterval(store.worker)
    setRebuilderWorker(undefined)
  }
}
