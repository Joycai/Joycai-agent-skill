'use client'

import { useEffect, useState } from 'react'

/**
 * Shared 1-second wall-clock hook so multiple active task rows can reuse one interval.
 */
export function useNowClock(active: boolean, refreshKey?: unknown): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active, refreshKey])
  return now
}

export function useElapsedClock(active: boolean, startedAt?: number): number {
  const now = useNowClock(active)
  if (!active || !startedAt) return 0
  return Math.max(0, now - startedAt)
}
