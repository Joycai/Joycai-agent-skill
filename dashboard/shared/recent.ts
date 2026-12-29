export type RecentWorkspace = {
  id: string
  title: string
  folder: string
  opened?: number
  pinned?: boolean
  pinnedAt?: number
}

export function mergeRecents(
  items: RecentWorkspace[],
  unpinnedLimit = 10,
): RecentWorkspace[] {
  const byId = new Map<string, RecentWorkspace>()
  for (const item of items) {
    if (!item?.id) continue
    const prev = byId.get(item.id)
    if (!prev) {
      byId.set(item.id, {
        ...item,
        pinned: Boolean(item.pinned),
      })
      continue
    }
    const pinned = Boolean(prev.pinned || item.pinned)
    const prevPinTime = prev.pinnedAt ?? 0
    const nextPinTime = item.pinnedAt ?? 0
    const pinnedAt = pinned
      ? Math.max(prevPinTime, nextPinTime) || undefined
      : undefined
    const opened = Math.max(prev.opened ?? 0, item.opened ?? 0) || undefined
    const useNew = (item.opened ?? 0) >= (prev.opened ?? 0)
    byId.set(item.id, {
      id: item.id,
      title: (useNew ? item.title : prev.title) || item.title || prev.title,
      folder: (useNew ? item.folder : prev.folder) || item.folder || prev.folder,
      ...(opened !== undefined && { opened }),
      pinned,
      ...(pinnedAt !== undefined && { pinnedAt }),
    })
  }
  const pinnedList: RecentWorkspace[] = []
  const unpinnedList: RecentWorkspace[] = []
  for (const item of byId.values()) {
    if (item.pinned) pinnedList.push(item)
    else unpinnedList.push(item)
  }
  pinnedList.sort(
    (a, b) =>
      (b.pinnedAt ?? b.opened ?? 0) - (a.pinnedAt ?? a.opened ?? 0) ||
      (b.opened ?? 0) - (a.opened ?? 0),
  )
  unpinnedList.sort((a, b) => (b.opened ?? 0) - (a.opened ?? 0))
  return [...pinnedList, ...unpinnedList.slice(0, unpinnedLimit)]
}

export function mostRecentWorkspace(
  items: RecentWorkspace[],
): RecentWorkspace | undefined {
  let best: RecentWorkspace | undefined
  for (const item of items) {
    if (!best || (item.opened ?? 0) > (best.opened ?? 0)) {
      best = item
    }
  }
  return best
}

export function formatFolderLeaf(folder: string): string {
  const cleaned = folder.trim().replace(/[\\/]+$/, '')
  if (!cleaned) return folder
  const parts = cleaned.split(/[\\/]/)
  return parts[parts.length - 1] || cleaned
}

export function formatRelativeTime(ts?: number, now = Date.now()): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return ''
  const diff = now - ts
  if (diff < 60_000) return '刚刚'
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} 天前`
  const date = new Date(ts)
  const current = new Date(now)
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  if (date.getFullYear() === current.getFullYear()) return `${mm}/${dd}`
  return `${date.getFullYear()}/${mm}/${dd}`
}
