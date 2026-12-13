import { StatText } from './StatText'
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type ReactElement, type ReactNode } from 'react'

const PREVIEW_WIDTH = 380
const PREVIEW_MAX_HEIGHT = 440
const PREVIEW_SCROLL_STEP = 40
const VIEWPORT_MARGIN = 8
const ANCHOR_GAP = 6
const HOVER_LEAVE_DELAY_MS = 120
const HOVER_QUERY = '(hover: hover)'

interface PreviewGroup {
  readonly active: { readonly id: string; readonly pinned: boolean } | null
  readonly hover: (id: string, moved: boolean) => void
  readonly focus: (id: string) => void
  readonly toggle: (id: string) => void
  readonly release: (id: string) => void
  readonly dismiss: (id: string) => void
}
const PreviewContext = createContext<PreviewGroup | null>(null)

export function AbilityPreviewGroup({ children }: { readonly children: ReactNode }) {
  const [active, setActive] = useState<PreviewGroup['active']>(null)
  const suppressHover = useRef(false)
  const hover = useCallback((id: string, moved: boolean) => {
    if (moved) suppressHover.current = false
    if (!suppressHover.current) setActive(current => current?.id === id ? current : { id, pinned: false })
  }, [])
  const focus = useCallback((id: string) => { suppressHover.current = false; setActive(current => current?.id === id ? current : { id, pinned: false }) }, [])
  const toggle = useCallback((id: string) => { suppressHover.current = false; setActive(current => current?.id === id && current.pinned ? null : { id, pinned: true }) }, [])
  const release = useCallback((id: string) => setActive(current => current?.id === id && !current.pinned ? null : current), [])
  const dismiss = useCallback((id: string) => setActive(current => current?.id === id ? null : current), [])
  useEffect(() => {
    if (!active) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      // Removing a top-layer popup can expose another row under the stationary pointer
      suppressHover.current = true
      setActive(null)
    }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [active])
  return <PreviewContext value={{ active, hover, focus, toggle, release, dismiss }}>{children}</PreviewContext>
}

type PreviewProps = { readonly name: string; readonly lines: readonly (string | ReactElement)[] } & (
  | { readonly icon: ReactNode; readonly cost: string }
  | { readonly href: string; readonly children: ReactNode; readonly requirement: string }
)

export function AbilityPreview(props: PreviewProps) {
  const { name, lines } = props
  const link = 'href' in props
  const group = useContext(PreviewContext)
  if (!group) throw new Error('Ability previews need a preview group')
  const id = useId()
  const costId = `${id}-cost`
  const root = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLElement>(null)
  const connect = useCallback((element: HTMLElement | null) => { trigger.current = element }, [])
  const preview = useRef<HTMLDivElement>(null)
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const visible = group.active?.id === id
  const dismiss = group.dismiss
  useEffect(() => () => clearTimeout(leaveTimer.current), [])

  useLayoutEffect(() => {
    const popup = preview.current
    const control = trigger.current
    if (!visible || !popup || !control) return
    // The top layer keeps descriptions visible outside the inspector's scrolling container
    const viewport = window.visualViewport
    const position = () => {
      const anchor = control.getBoundingClientRect()
      if (!anchor.width || !anchor.height) return dismiss(id)
      const left = (viewport?.offsetLeft ?? 0) + VIEWPORT_MARGIN
      const top = (viewport?.offsetTop ?? 0) + VIEWPORT_MARGIN
      const right = left + (viewport?.width ?? window.innerWidth) - VIEWPORT_MARGIN * 2
      const bottom = top + (viewport?.height ?? window.innerHeight) - VIEWPORT_MARGIN * 2
      const width = Math.min(PREVIEW_WIDTH, right - left)
      popup.style.width = `${width}px`
      const below = Math.max(0, bottom - anchor.bottom - ANCHOR_GAP)
      const above = Math.max(0, anchor.top - top - ANCHOR_GAP)
      const height = Math.min(PREVIEW_MAX_HEIGHT, popup.scrollHeight + popup.offsetHeight - popup.clientHeight)
      // Keep adjacent skills reachable while comparing them on a wide screen
      const tree = link && control.closest('ol')?.getBoundingClientRect()
      const fitsRight = tree && tree.right + ANCHOR_GAP + width <= right
      const fitsLeft = tree && tree.left - ANCHOR_GAP - width >= left
      if (tree && (fitsRight || fitsLeft)) {
        const useRight = fitsRight && (!fitsLeft || tree.right - anchor.right < anchor.left - tree.left)
        popup.style.maxHeight = `${Math.min(PREVIEW_MAX_HEIGHT, bottom - top)}px`
        popup.style.left = `${useRight ? tree.right + ANCHOR_GAP : tree.left - ANCHOR_GAP - width}px`
        popup.style.top = `${Math.max(top, Math.min(anchor.top, bottom - height))}px`
        return
      }
      const upwards = below < height && above > below
      popup.style.maxHeight = `${Math.min(PREVIEW_MAX_HEIGHT, upwards ? above : below)}px`
      popup.style.left = `${Math.max(left, Math.min(anchor.right - width, right - width))}px`
      popup.style.top = `${Math.max(top, upwards ? anchor.top - ANCHOR_GAP - popup.getBoundingClientRect().height : anchor.bottom + ANCHOR_GAP)}px`
    }
    popup.showPopover({ source: control })
    position()
    const pointerDown = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) dismiss(id) }
    const observer = new ResizeObserver(position)
    observer.observe(control)
    observer.observe(popup)
    window.addEventListener('resize', position)
    document.addEventListener('scroll', position, true)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    document.addEventListener('pointerdown', pointerDown)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, true)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
      document.removeEventListener('pointerdown', pointerDown)
      if (popup.matches(':popover-open')) popup.hidePopover()
    }
  }, [visible, lines, dismiss, id, link])

  const summary = link ? props.children : <>{props.icon}<span>{name}</span><small id={costId}><StatText cost>{props.cost}</StatText></small></>
  if (!link && !lines.length) return <span className="ability-preview__trigger">{summary}</span>
  const scroll: KeyboardEventHandler<HTMLElement> = event => {
    const popup = preview.current
    if (!visible || !popup || popup.scrollHeight <= popup.clientHeight) return
    const offset = event.key === 'ArrowDown' ? PREVIEW_SCROLL_STEP : event.key === 'ArrowUp' ? -PREVIEW_SCROLL_STEP : event.key === 'PageDown' ? popup.clientHeight : event.key === 'PageUp' ? -popup.clientHeight : undefined
    if (offset !== undefined) { popup.scrollBy({ top: offset }); event.preventDefault() }
    else if (event.key === 'Home' || event.key === 'End') { popup.scrollTop = event.key === 'Home' ? 0 : popup.scrollHeight; event.preventDefault() }
  }
  const events = { ref: connect, onBlur: () => dismiss(id), onFocus: () => group.focus(id), onKeyDown: scroll }
  const requirementId = `${id}-requirement`
  return <span className="ability-preview" onPointerEnter={event => { clearTimeout(leaveTimer.current); if (event.pointerType !== 'touch' && window.matchMedia(HOVER_QUERY).matches) group.hover(id, false) }} onPointerMove={event => { if (event.pointerType !== 'touch' && window.matchMedia(HOVER_QUERY).matches) group.hover(id, event.movementX !== 0 || event.movementY !== 0) }} onPointerLeave={() => { leaveTimer.current = setTimeout(() => { if (document.activeElement !== trigger.current) group.release(id) }, HOVER_LEAVE_DELAY_MS) }} ref={root}>
    {link
      ? <a {...events} aria-describedby={visible ? id : props.requirement ? requirementId : undefined} className="learn-tree__skill" href={props.href}>{summary}</a>
      : <button {...events} aria-describedby={`${costId}${visible ? ` ${id}` : ''}`} aria-expanded={visible} aria-label={`${name} details`} className="ability-preview__trigger" onClick={() => group.toggle(id)} type="button">{summary}</button>}
    {link && props.requirement && !visible && <span hidden id={requirementId}>{props.requirement}</span>}
    {(!link || visible) && <div className="ability-preview__popup" id={id} popover="manual" ref={preview} role="tooltip">
      <strong>{name}</strong>
      {lines.map((line, index) => <p key={index}>{typeof line === 'string' ? <StatText>{line}</StatText> : line}</p>)}
      {link && props.requirement && <p className="ability-preview__requirement">{props.requirement}</p>}
    </div>}
  </span>
}
