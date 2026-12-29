import { watch } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getRuntimeStore, type WatchMonitor } from '../core/runtime-store.ts'

// Directory notifications are hints. A periodic signature pass also catches
// missed notifications. Always check dependencies on open and before use.
export function observe(root: string): WatchMonitor | null {
  const monitors = getRuntimeStore().watchers
  let m = monitors.get(root)
  if (!m) {
    try {
      const handle = watch(
        root,
        { recursive: true, persistent: false },
        (_, name) => {
          if (
            !name ||
            !/^(dashboard[/\\]thumbnails|\.studio[/\\]backups)[/\\]/.test(name)
          )
            monitor.changed = true
        },
      )
      function stop() {
        handle.close()
        if (monitors.get(root) === monitor) monitors.delete(root)
        clearTimeout(monitor.timer)
      }
      const monitor: WatchMonitor = {
        handle,
        changed: true,
        checked: 0,
        timer: setTimeout(stop, 60000).unref(),
      }
      handle.on('error', stop)
      monitors.set(root, monitor)
      m = monitor
    } catch {
      return null
    }
  }
  m.timer.refresh()
  return m
}

export function unobserve(root: string) {
  const monitors = getRuntimeStore().watchers
  const m = monitors.get(root)
  if (!m) return
  clearTimeout(m.timer)
  try {
    m.handle.close()
  } catch {
    // ignore already-closed handles
  }
  monitors.delete(root)
}

export async function stamp(root: string) {
  return (
    await Promise.all(
      [
        '.studio/project.json',
        '.studio/meta.json',
        '.studio/categories.json',
        '.studio/dashboard-build.json',
        'dashboard/index.html',
      ].map(async (name) => {
        try {
          const s = await stat(join(root, name), { bigint: true })
          return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('-')
        } catch {
          return '-'
        }
      }),
    )
  ).join(':')
}
