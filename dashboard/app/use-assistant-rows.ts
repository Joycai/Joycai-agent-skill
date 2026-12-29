import { useEffect, useState } from 'react'
import type { CatalogPage, CatalogScope } from '../shared/catalog'
import { live, type Snapshot } from './sync'

type Target = { ids: string[] } | { paths: string[] } | CatalogScope

// A gallery's current window is never an authorization boundary. Read the
// bounded conversation scope, or the IDs of just one visible report page.
export function readTargets(
  snapshot: Snapshot,
  target: Target,
  signal: AbortSignal,
) {
  const { id, fingerprint: known } = snapshot
  return live<CatalogPage>(
    'query' in target ? 'scope' : 'rows',
    { id, known, ...target },
    signal,
  ).then((page) => {
    const count =
      'query' in target
        ? target.count
        : 'ids' in target
          ? target.ids.length
          : target.paths.length
    if (
      page.samples.length !== count ||
      !page.samples.every((s) => s.sample_id)
    )
      throw Error('范围内的样本已变化，请重新同步。')
    return page
  })
}

export function useAssistantRows(snapshot: Snapshot | null, target?: Target) {
  const [version, retry] = useState(0)
  const [result, setResult] = useState<{
    key: string
    data?: CatalogPage
    error?: string
  }>()
  const key =
    snapshot && target
      ? JSON.stringify([snapshot.id, snapshot.fingerprint, target, version])
      : ''
  useEffect(() => {
    if (!key || !snapshot || !target) return
    const controller = new AbortController()
    let active = true
    let started = false
    let done = false
    const timer = setTimeout(() => {
      started = true
      readTargets(snapshot, target, controller.signal)
        .then((data) => {
          if (active && !controller.signal.aborted) setResult({ key, data })
        })
        .catch((e) => {
          if (active && !controller.signal.aborted)
            setResult({
              key,
              error: e instanceof Error ? e.message : '读取样本失败',
            })
        })
        .finally(() => {
          done = true
        })
    }, 0)
    return () => {
      active = false
      clearTimeout(timer)
      if (started && !done) controller.abort()
    }
    // Only the identity, exact revision and target matter. A build status
    // poll or re-render may replace both objects without changing any of them.
  }, [key])
  const current = result?.key === key ? result : undefined
  return {
    data: current?.data,
    loading: !!key && !current,
    error: current?.error,
    retry: () => retry((v) => v + 1),
  }
}
