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
    setSnapshot(next)
  }, [])

  const refresh = useCallback(async () => {
    if (!enabled || inFlightRef.current) return
    inFlightRef.current = true
    try {
      const next = await live<AiTasksSnapshot>('listTasks', {})
      applySnapshot(next)
    } catch {
      // Transient polling errors should not disrupt the workspace
    } finally {
      inFlightRef.current = false
      setLoading(false)
    }
  }, [enabled, applySnapshot])

  useEffect(() => {
    if (!enabled) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined

    async function tick() {
      if (!active) return
      if (!document.hidden && !inFlightRef.current) {
        inFlightRef.current = true
        try {
          const next = await live<AiTasksSnapshot>('listTasks', {})
          if (active) applySnapshot(next)
        } catch {
          // ignore transient poll failures
        } finally {
          inFlightRef.current = false
          if (active) setLoading(false)
        }
      }
      if (!active) return
      const delay = activeCountRef.current > 0 ? 1000 : 8000
      timer = setTimeout(tick, delay)
    }

    setLoading(true)
    timer = setTimeout(tick, 0)

    const onVisibility = () => {
      if (!document.hidden && active) void refresh()
    }
    window.addEventListener('focus', onVisibility)
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      active = false
      if (timer) clearTimeout(timer)
      window.removeEventListener('focus', onVisibility)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, applySnapshot, refresh])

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
    fetchTask,
    cancelTask,
    dismissTask,
    clearFinished,
  }
}
