import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { live, type BuildStatus, type Snapshot } from './sync'

// A publication never changes the working selection, undo stack or assistant.
// Only the regular project poll may install a new catalogue.
export function mergeBuild(
  snapshot: Snapshot | null,
  id: string,
  { fingerprint, needs_build, build, buildError }: BuildStatus,
) {
  if (
    !snapshot ||
    snapshot.offline ||
    snapshot.id !== id ||
    snapshot.fingerprint !== fingerprint ||
    (snapshot.needs_build === needs_build &&
      snapshot.buildError === buildError &&
      JSON.stringify(snapshot.build) === JSON.stringify(build))
  )
    return snapshot
  return { ...snapshot, needs_build, build, buildError }
}

export function useBuildStatus(
  snapshot: Snapshot | null,
  setSnapshot: Dispatch<SetStateAction<Snapshot | null>>,
) {
  const [retrying, setRetrying] = useState(false)
  const id = snapshot?.id
  const fingerprint = snapshot?.fingerprint
  const pending =
    snapshot?.initialized && !snapshot.offline && snapshot.needs_build
  const failed = snapshot?.build?.state === 'failed' || !!snapshot?.buildError

  useEffect(() => {
    if (!pending || !id || retrying) return
    const controller = new AbortController()
    let running = false
    const poll = async () => {
      if (running || document.hidden) return
      running = true
      try {
        const result = await live<BuildStatus>(
          'buildStatus',
          { id },
          controller.signal,
        )
        if (!controller.signal.aborted && result.fingerprint === fingerprint)
          setSnapshot((previous) => mergeBuild(previous, id, result))
      } catch {
        // A transient status failure should not disable editing. The project
        // poll handles connection errors and external changes separately.
      } finally {
        running = false
      }
    }
    const timer = setInterval(poll, failed ? 5000 : 1000)
    document.addEventListener('visibilitychange', poll)
    return () => {
      if (running) controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [id, fingerprint, pending, failed, retrying, setSnapshot])

  async function retry() {
    if (!id || retrying || !failed) return
    setRetrying(true)
    try {
      const result = await live<BuildStatus>('retryBuild', { id })
      if (result.fingerprint === fingerprint)
        setSnapshot((previous) => mergeBuild(previous, id, result))
    } finally {
      setRetrying(false)
    }
  }

  return { failed: pending && failed, retry, retrying }
}
