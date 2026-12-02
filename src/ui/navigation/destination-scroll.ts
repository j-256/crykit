import { useCallback, useLayoutEffect, useRef } from 'react'
import type { AppRoute } from './types.ts'

interface ScrollPosition {
  readonly main: number
  readonly document: number
}

const START: ScrollPosition = { main: 0, document: 0 }

export function useDestinationScroll(route: AppRoute) {
  const scroller = useRef<HTMLElement | null>(null)
  const positions = useRef(new Map<number, ScrollPosition>())
  const pending = useRef<{ readonly position: ScrollPosition; readonly traversal: boolean } | undefined>(undefined)

  const registerMainScroller = useCallback((element: HTMLElement) => {
    scroller.current = element
    return () => { if (scroller.current === element) scroller.current = null }
  }, [])

  const trackDestinationScroll = useCallback((from: AppRoute, to: AppRoute, fromIndex: number, toIndex: number, traversal: boolean, start = false) => {
    const main = scroller.current
    if (!main) return

    if (fromIndex !== toIndex) {
      // Read while the outgoing page is still mounted. A shorter incoming page can clamp its scroll offset
      positions.current.set(fromIndex, { main: main.scrollTop, document: window.scrollY })
      // A new entry drops Forward entries that otherwise could supply positions for a reused index
      if (!traversal) for (const index of positions.current.keys()) if (index >= toIndex) positions.current.delete(index)
    } else if (from.page.page !== to.page.page) {
      positions.current.delete(toIndex)
    }

    // Nested dialogs, filters, editors and other same-destination changes own their existing scroll behavior
    const position = from.page.page === to.page.page ? undefined
      : traversal ? positions.current.get(toIndex) : start ? START : undefined
    pending.current = position ? { position, traversal } : undefined
  }, [])

  useLayoutEffect(() => {
    const main = scroller.current
    const request = pending.current
    if (!main || !request) return
    pending.current = undefined
    const restore = () => {
      if (main.scrollTop !== request.position.main) main.scrollTo({ top: request.position.main, behavior: 'instant' })
      if (window.scrollY !== request.position.document) window.scrollTo({ top: request.position.document, behavior: 'instant' })
    }
    restore()
    if (!request.traversal) return
    // Native history restoration can run after the destination commits and clamp against the outgoing layout
    const frame = window.requestAnimationFrame(restore)
    return () => window.cancelAnimationFrame(frame)
  }, [route])

  return { registerMainScroller, trackDestinationScroll }
}
