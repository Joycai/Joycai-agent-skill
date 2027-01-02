'use client'

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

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
  const onChangeViewRef = useRef(onChangeView)
  const onEscapeRef = useRef(onEscape)
  const modeRef = useRef(workspaceMode)
  useLayoutEffect(() => {
    onChangeViewRef.current = onChangeView
    onEscapeRef.current = onEscape
    modeRef.current = workspaceMode
  })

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
        if (modeRef.current === 'documents') docSearchRef.current?.focus()
        else sampleSearchRef.current?.focus()
        return
      }
      if (
        modeRef.current === 'samples' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        if (e.key === '1') onChangeViewRef.current(0)
        else if (e.key === '2') onChangeViewRef.current(1)
        else if (e.key === '3') onChangeViewRef.current(2)
      }
      if (e.key === 'Escape') {
        onEscapeRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [docSearchRef, sampleSearchRef])
}
