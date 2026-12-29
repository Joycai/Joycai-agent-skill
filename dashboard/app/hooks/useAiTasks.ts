'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AiTaskRecord,
  AiTasksSnapshot,
  AiTaskStatus,
} from '../../shared/tasks'
import { live } from '../sync'

const EMPTY_SNAPSHOT: AiTasksSnapshot = {
  activeCount: 0,
  reviewCount: 0,
  tasks: [],
}

function sameTasksSnapshot(a: AiTasksSnapshot, b: AiTasksSnapshot): boolean {
  if (
    a.activeCount !== b.activeCount ||
    a.reviewCount !== b.reviewCount ||
    a.tasks.length !== b.tasks.length
  )
    return false
  for (let i = 0; i < a.tasks.length; i++) {
    const x = a.tasks[i]
    const y = b.tasks[i]
    if (
      x.taskId !== y.taskId ||
      x.status !== y.status ||
      x.updatedAt !== y.updatedAt ||
      x.error !== y.error ||
      x.canCancel !== y.canCancel ||
      x.progress.stage !== y.progress.stage ||
      x.progress.current !== y.progress.current ||
      x.progress.total !== y.progress.total
    ) {
      return false
    }
  }
  return true
}

export function useAiTasks({
  enabled,
  onTaskFinished,
}: {
  enabled: boolean
  onTaskFinished?: (task: AiTaskRecord) => void
}) {
  const [snapshot, setSnapshot] = useState<AiTasksSnapshot>(EMPTY_SNAPSHOT)
  const [loading, setLoading] = useState(false)
  const seenStatusRef = useRef<Map<string, AiTaskStatus> | null>(null)
  const onFinishedRef = useRef(onTaskFinished)
  onFinishedRef.current = onTaskFinished
  const inFlightRef = useRef(false)
  const pendingRefreshRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const reqSeqRef = useRef(0)
  const activeRef = useRef(false)
  const tickRef = useRef<(() => void) | null>(null)
  const activeCountRef = useRef(0)
  activeCountRef.current = snapshot.activeCount

  const applySnapshot = useCallback((next: AiTasksSnapshot) => {
    const prev = seenStatusRef.current
    const nextMap = new Map<string, AiTaskStatus>()
    for (const task of next.tasks) {
      nextMap.set(task.taskId, task.status)
      if (prev) {
        const oldStatus = prev.get(task.taskId)
        if (
          oldStatus === 'running' &&
          (task.status === 'needs_review' ||
            task.status === 'completed' ||
            task.status === 'failed')
        ) {
          onFinishedRef.current?.(task)
        }
      }
    }
    seenStatusRef.current = nextMap
    activeCountRef.current = next.activeCount
    setSnapshot((curr) => (sameTasksSnapshot(curr, next) ? curr : next))
  }, [])

  const trackStartedTask = useCallback((task: AiTaskRecord) => {
    if (!seenStatusRef.current) seenStatusRef.current = new Map()
    seenStatusRef.current.set(task.taskId, 'running')
  }, [])

  const refresh = useCallback(async () => {
    if (!enabled) return
    if (inFlightRef.current) {
      pendingRefreshRef.current = true
      return
    }
    inFlightRef.current = true
    const seq = ++reqSeqRef.current
    const prevActive = activeCountRef.current
    try {
      const next = await live<AiTasksSnapshot>('listTasks', {})
      if (activeRef.current && seq === reqSeqRef.current) {
        applySnapshot(next)
        if (prevActive === 0 && next.activeCount > 0 && activeRef.current) {
          if (timerRef.current) clearTimeout(timerRef.current)
          timerRef.current = setTimeout(() => {
            tickRef.current?.()
          }, 1000)
        }
      }
    } catch {
      // Transient polling errors should not disrupt the workspace
    } finally {
      inFlightRef.current = false
      if (activeRef.current && seq === reqSeqRef.current) setLoading(false)
      if (pendingRefreshRef.current && activeRef.current) {
        pendingRefreshRef.current = false
        void refresh()
      }
    }
  }, [enabled, applySnapshot])

  useEffect(() => {
    if (!enabled) return
    activeRef.current = true

    async function tick() {
      if (!activeRef.current) return
      if (!document.hidden && !inFlightRef.current) {
        await refresh()
      }
      if (!activeRef.current) return
      const delay = activeCountRef.current > 0 ? 1000 : 8000
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(tick, delay)
    }

    tickRef.current = () => {
      void tick()
    }
    setLoading(true)
    timerRef.current = setTimeout(tick, 0)

    const onVisibility = () => {
      if (!document.hidden && activeRef.current) void refresh()
    }
    window.addEventListener('focus', onVisibility)
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      activeRef.current = false
      tickRef.current = null
      pendingRefreshRef.current = false
      reqSeqRef.current++
      if (timerRef.current) clearTimeout(timerRef.current)
      window.removeEventListener('focus', onVisibility)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, refresh])

  const fetchTask = useCallback(
    async (taskId: string): Promise<AiTaskRecord | null> => {
      try {
        const res = await live<{ task: AiTaskRecord }>('getTask', { taskId })
        return res.task
      } catch {
        return null
      }
    },
    [],
  )

  const cancelTask = useCallback(
    async (taskId: string) => {
      await live('cancelTask', { taskId })
      await refresh()
    },
    [refresh],
  )

  const dismissTask = useCallback(
    async (taskId: string, resolution: 'applied' | 'dismissed' = 'dismissed') => {
      await live('dismissTask', { taskId, resolution })
      await refresh()
    },
    [refresh],
  )

  const clearFinished = useCallback(async () => {
    await live('clearFinishedTasks', {})
    await refresh()
  }, [refresh])

  return {
    tasks: snapshot.tasks,
    activeCount: snapshot.activeCount,
    reviewCount: snapshot.reviewCount,
    loading,
    refresh,
    trackStartedTask,
    fetchTask,
    cancelTask,
    dismissTask,
    clearFinished,
  }
}
