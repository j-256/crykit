import { useEffect, useRef, type RefObject } from 'react'
import { useNavigation } from './navigation'

export function useStockReturnFocus(target: RefObject<HTMLElement | null>, preventScroll = false) {
  const open = useNavigation().route.overlays[0]?.kind === 'stock'
  const pending = useRef(false)
  useEffect(() => {
    if (open || !pending.current) return
    pending.current = false
    // The invoker gets first chance on close. A corrected count can remove the row or warning,
    // so the containing panel restores focus only when the child left it on the document
    if (document.activeElement === document.body) target.current?.focus({ preventScroll })
  }, [open, target, preventScroll])
  return () => { pending.current = true }
}
