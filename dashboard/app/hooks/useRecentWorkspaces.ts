'use client'

import { useRef, useState } from 'react'
import type { Project } from '../../shared/library'
import {
  mergeRecents,
  mostRecentWorkspace,
  type RecentWorkspace,
} from '../../shared/recent'
import type { ConfirmOptions } from '../components/ui'
import { live, type Snapshot } from '../sync'

type Recent = RecentWorkspace

export type UseRecentWorkspacesOptions = {
  example: Project
  project: Project
  snapshot: Snapshot | null
  busy: boolean
  version: number
  setVersion: (version: number) => void
  open: (info?: Recent, files?: File[]) => Promise<boolean>
  api: (action: string, params?: object) => Promise<unknown>
  confirm: (options: ConfirmOptions) => Promise<boolean>
  tell: (message: string) => void
  report: (err: unknown) => void
  onClearRepair?: (removedId: string) => void
}

export function useRecentWorkspaces({
  example,
  project,
  snapshot,
  busy,
  version,
  setVersion,
  open,
  api,
  confirm,
  tell,
  report,
  onClearRepair,
}: UseRecentWorkspacesOptions) {
  const [recent, setRecent] = useState<Recent[]>([])
  const [recentBusyId, setRecentBusyId] = useState<string | null>(null)
  const recentRef = useRef<Recent[]>(recent)
  recentRef.current = recent
  const activeProjectIdRef = useRef(project.id)
  activeProjectIdRef.current = project.id

  const workspaces = mergeRecents(
    [...recent, ...(recent.some((r) => r.id === 'demo') ? [] : [example])],
    11,
  )

  function remember(p: Recent, options?: { touchOpened?: boolean }) {
    const { id, title, folder, opened, pinned, pinnedAt } = p
    setRecent((list) => {
      const existing = list.find((r) => r.id === id)
      return mergeRecents(
        [
          {
            id,
            title,
            folder,
            opened: options?.touchOpened ? Date.now() : (opened ?? Date.now()),
            pinned: pinned ?? existing?.pinned ?? false,
            pinnedAt: pinnedAt ?? existing?.pinnedAt,
          },
          ...list.filter((r) => r.id !== id),
        ],
        10,
      )
    })
  }

  async function togglePinRecent(item: Recent) {
    if (busy || recentBusyId) return
    setRecentBusyId(item.id)
    const nextPinned = !item.pinned
    try {
      let pinned = nextPinned
      let pinnedAt: number | undefined
      if (item.id.startsWith('sync:')) {
        const res = await live<{
          id: string
          pinned: boolean
          pinnedAt?: number
        }>('pinRecent', { id: item.id, pinned: nextPinned })
        pinned = Boolean(res.pinned)
        pinnedAt = res.pinnedAt
      } else {
        const res = (await api('pin', {
          id: item.id,
          pinned: nextPinned,
          ...(item.id === 'demo'
            ? {
                title: example.title,
                folder: example.folder,
                meta: example.meta,
              }
            : {}),
        })) as {
          id: string
          pinned: boolean
          pinnedAt?: number
          version?: number
        }
        pinned = Boolean(res.pinned)
        pinnedAt = res.pinnedAt
        if (
          item.id === project.id &&
          !snapshot &&
          typeof res.version === 'number' &&
          version === 0
        ) {
          setVersion(res.version)
        }
      }
      setRecent((list) => {
        const existing = list.find((r) => r.id === item.id)
        const updated: Recent = {
          ...(existing ?? item),
          id: item.id,
          title: existing?.title ?? item.title,
          folder: existing?.folder ?? item.folder,
          opened: existing?.opened ?? item.opened,
          pinned,
          pinnedAt,
        }
        return mergeRecents(
          [updated, ...list.filter((r) => r.id !== item.id)],
          10,
        )
      })
      tell(
        pinned ? `已固定「${item.title}」` : `已取消固定「${item.title}」`,
      )
    } catch (e) {
      report(e)
    } finally {
      setRecentBusyId(null)
    }
  }

  async function removeRecent(item: Recent) {
    if (busy || recentBusyId || item.id === 'demo') return
    const isSync = item.id.startsWith('sync:')
    const ok = await confirm({
      title: '移除最近打开记录',
      message: isSync
        ? `仅从列表和本地缓存中移除「${item.title}」，不会删除磁盘目录 ${item.folder} 中的任何文件。后续可随时重新连接。`
        : `移除离线草稿「${item.title}」的本地记录（不会删除磁盘上的原始文件夹，但未导出的离线标注将被清除）。`,
      confirmLabel: '移除记录',
      danger: true,
    })
    if (!ok) return
    setRecentBusyId(item.id)
    let remaining: Recent[] = []
    try {
      if (isSync) {
        await live('removeRecent', { id: item.id })
      } else {
        await api('remove', { id: item.id })
      }
      const remaining = recentRef.current.filter((r) => r.id !== item.id)
      setRecent(remaining)
      onClearRepair?.(item.id)
      setRecentBusyId(null)
      if (item.id === activeProjectIdRef.current) {
        const nextTarget = mostRecentWorkspace(remaining) ?? example
        const switched = await open(nextTarget)
        if (!switched && nextTarget.id !== 'demo') {
          await open(example)
        }
      }
      tell(`已移除记录「${item.title}」（本地文件未删除）`)
    } catch (e) {
      setRecentBusyId(null)
      report(e)
    }
  }

  return {
    recent,
    setRecent,
    recentBusyId,
    workspaces,
    remember,
    togglePinRecent,
    removeRecent,
  }
}
