export const DESKTOP_ASSISTANT_BREAKPOINT = 1150

export const POLL_INTERVALS = {
  workspaceMs: 4000,
  buildStatusMs: 5000,
  tasksActiveMs: 1000,
  tasksIdleMs: 8000,
  assistantInitialMs: 350,
  assistantActiveMs: 450,
  assistantMaxBackoffMs: 5000,
} as const

export const UI_TIMINGS = {
  toastDurationMs: 4200,
  toastFadeMs: 200,
  downloadRevokeMs: 1000,
  searchDebounceMs: 120,
  editorPreviewDebounceMs: 120,
} as const

export const STORAGE_KEYS = {
  categorySort: 'framebase:cat-sort',
  theme: 'framebase.theme',
  reducedTransparency: 'framebase.reducedTransparency',
  localCliPrefs: 'framebase.localCliPrefs',
} as const
