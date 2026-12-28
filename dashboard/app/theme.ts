'use client'

import { useCallback, useEffect, useState } from 'react'

export type ThemeMode = 'light' | 'dark' | 'auto'

export const THEME_STORAGE_KEY = 'framebase.theme'
export const RT_STORAGE_KEY = 'framebase.reducedTransparency'
const THEME_EVENT = 'framebase:theme-change'

/**
 * Synchronous, minimal inline script run immediately after
 * `<meta name="color-scheme" content="light dark">` in `<head>` to prevent FOUC.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var m=document.querySelector('meta[name="color-scheme"]');var s=localStorage.getItem('${THEME_STORAGE_KEY}');if(s==='light'||s==='dark'){if(m)m.content=s;document.documentElement.dataset.theme=s;}else{if(m)m.content='light dark';delete document.documentElement.dataset.theme;}if(localStorage.getItem('${RT_STORAGE_KEY}')==='1'){document.documentElement.dataset.reducedTransparency='true';}}catch(e){}})();`

export function readThemeMode(): ThemeMode {
  if (typeof window === 'undefined') return 'auto'
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    return saved === 'light' || saved === 'dark' ? saved : 'auto'
  } catch {
    return 'auto'
  }
}

export function readReducedTransparency(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return localStorage.getItem(RT_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function applyThemeMode(mode: ThemeMode, persist = true): void {
  if (typeof document === 'undefined') return
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="color-scheme"]',
  )
  if (mode === 'light' || mode === 'dark') {
    if (meta) meta.content = mode
    document.documentElement.dataset.theme = mode
  } else {
    if (meta) meta.content = 'light dark'
    delete document.documentElement.dataset.theme
  }
  if (persist && typeof window !== 'undefined') {
    try {
      if (mode === 'light' || mode === 'dark') {
        localStorage.setItem(THEME_STORAGE_KEY, mode)
      } else {
        localStorage.removeItem(THEME_STORAGE_KEY)
      }
    } catch {
      /* Ignore storage quota or private mode errors. */
    }
    window.dispatchEvent(new Event(THEME_EVENT))
  }
}

export function applyReducedTransparency(
  enabled: boolean,
  persist = true,
): void {
  if (typeof document === 'undefined') return
  if (enabled) {
    document.documentElement.dataset.reducedTransparency = 'true'
  } else {
    delete document.documentElement.dataset.reducedTransparency
  }
  if (persist && typeof window !== 'undefined') {
    try {
      if (enabled) localStorage.setItem(RT_STORAGE_KEY, '1')
      else localStorage.removeItem(RT_STORAGE_KEY)
    } catch {
      /* Ignore storage quota or private mode errors. */
    }
    window.dispatchEvent(new Event(THEME_EVENT))
  }
}

export function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>('auto')
  const [systemDark, setSystemDark] = useState(false)
  const [reducedTransparency, setReducedTransparencyState] = useState(false)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = () => {
      setModeState(readThemeMode())
      setReducedTransparencyState(readReducedTransparency())
      setSystemDark(mq.matches)
    }
    sync()
    const onMedia = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY || e.key === null) {
        const next = readThemeMode()
        applyThemeMode(next, false)
        setModeState(next)
      }
      if (e.key === RT_STORAGE_KEY || e.key === null) {
        const nextRt = readReducedTransparency()
        applyReducedTransparency(nextRt, false)
        setReducedTransparencyState(nextRt)
      }
    }
    mq.addEventListener('change', onMedia)
    window.addEventListener('storage', onStorage)
    window.addEventListener(THEME_EVENT, sync)
    return () => {
      mq.removeEventListener('change', onMedia)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(THEME_EVENT, sync)
    }
  }, [])

  const setMode = useCallback((next: ThemeMode) => {
    applyThemeMode(next, true)
    setModeState(next)
  }, [])

  const setReducedTransparency = useCallback((next: boolean) => {
    applyReducedTransparency(next, true)
    setReducedTransparencyState(next)
  }, [])

  const resolved: 'light' | 'dark' =
    mode === 'auto' ? (systemDark ? 'dark' : 'light') : mode

  return {
    mode,
    systemDark,
    resolved,
    reducedTransparency,
    setMode,
    setReducedTransparency,
  }
}
