export const DESKTOP_ASSISTANT_BREAKPOINT = 1150

export const POLL_INTERVALS = {
  assistantInitialMs: 350,
  assistantActiveMs: 450,
  assistantMaxBackoffMs: 5000,
} as const

export const UI_TIMINGS = {
  toastDurationMs: 4200,
  editorPreviewDebounceMs: 120,
} as const

export const STORAGE_KEYS = {
  categorySort: 'framebase:cat-sort',
} as const
