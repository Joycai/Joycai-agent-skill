'use client'

import { useEffect, type RefObject } from 'react'

export function useWorkspaceShortcuts({
  workspaceMode,
  docSearchRef,
  sampleSearchRef,
  onChangeView,
  onEscape,
}: {
  workspaceMode: 'samples' | 'documents'
  docSearchRef: RefObject<HTMLInputElement | null>
  sampleSearchRef: RefObject<HTMLInputElement | null>
  onChangeView: (view: number) => void
  onEscape: () => void
}) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        !el ||
        el.matches('input,textarea,select') ||
        el.isContentEditable ||
        document.querySelector('dialog[open], [data-popover-open="true"]') ||
        Boolean(el.closest('.assistant, .rail'))
      ) {
        return
      }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        if (workspaceMode === 'documents') docSearchRef.current?.focus()
        else sampleSearchRef.current?.focus()
        return
      }
      if (
        workspaceMode === 'samples' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        if (e.key === '1') onChangeView(0)
        else if (e.key === '2') onChangeView(1)
        else if (e.key === '3') onChangeView(2)
      }
      if (e.key === 'Escape') {
        onEscape()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [workspaceMode, docSearchRef, sampleSearchRef, onChangeView, onEscape])
}
