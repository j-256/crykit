import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject, type SelectHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { Dropdown } from './Dropdown'
import { Icon } from './icons'
import './select.css'

const TYPEAHEAD_DELAY_MS = 650

// The closed control can show a short location while the popup names the merchant and price
const menuLabel = (option: HTMLOptionElement) => option.dataset.menuLabel ?? option.label

// Keep the select in the form so native labels, validation, editor focus and change events
// all refer to the same field, including when its options change while the popup is open
export function Select({ children, className, disabled, selectRef, ...props }: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size' | 'multiple'> & { selectRef?: RefObject<HTMLSelectElement | null> }) {
  const internalAnchor = useRef<HTMLSelectElement>(null)
  const anchor = selectRef ?? internalAnchor
  const id = useId()
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState<HTMLOptionElement[]>([])
  const [active, setActive] = useState<HTMLOptionElement>()
  const typed = useRef({ prefix: '', time: 0 })
  const select = anchor.current
  const showing = open && !disabled
  const enabled = options.filter(option => !option.matches(':disabled'))

  useLayoutEffect(() => {
    if (!showing || !select) return
    const refresh = () => {
      const choices = Array.from(select.options).filter(option => !option.hidden && !option.closest('optgroup[hidden]'))
      const available = choices.filter(option => !option.matches(':disabled'))
      setOptions(choices)
      setActive(previous => previous && available.includes(previous) ? previous : available.find(option => option.selected) ?? available[0])
    }
    refresh()
    const observer = new MutationObserver(refresh)
    observer.observe(select, {
      attributeFilter: ['label', 'disabled', 'hidden', 'style', 'value', 'selected', 'data-mod-state', 'data-menu-label'],
      childList: true, characterData: true, subtree: true,
    })
    return () => observer.disconnect()
  }, [select, showing, props.value])

  useEffect(() => {
    if (!showing || !active) return
    const frame = requestAnimationFrame(() => document.getElementById(`${id}-${active.index}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [active, id, showing])

  const close = () => { setOpen(false); setActive(undefined); setOptions([]); typed.current.prefix = '' }
  useEffect(() => { if (disabled) setOpen(false) }, [disabled])
  const choose = (option: HTMLOptionElement) => {
    if (!select || select.matches(':disabled') || option.matches(':disabled') || !select.contains(option)) return
    if (select.selectedIndex !== option.index) {
      select.selectedIndex = option.index
      select.dispatchEvent(new Event('input', { bubbles: true }))
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    close()
  }
  const keyboard = (event: KeyboardEvent<HTMLSelectElement>) => {
    props.onKeyDown?.(event)
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    if (event.key === 'Tab') { if (showing) close(); return }
    if (!showing) {
      if (!['ArrowDown', 'ArrowUp', ' ', 'Enter', 'F4'].includes(event.key)) return
      setOpen(true)
    } else {
      const index = active ? enabled.indexOf(active) : -1
      switch (event.key) {
        case 'ArrowDown': setActive(enabled[Math.min(index + 1, enabled.length - 1)]); break
        case 'ArrowUp': setActive(enabled[Math.max(0, index - 1)]); break
        case 'Home': setActive(enabled[0]); break
        case 'End': setActive(enabled.at(-1)); break
        case 'Enter': case ' ': if (active) choose(active); break
        case 'F4': close(); break
        default: {
          if (event.key.length !== 1 || event.altKey) return
          const now = performance.now()
          const key = event.key.toLocaleLowerCase()
          const prefix = (now - typed.current.time < TYPEAHEAD_DELAY_MS ? typed.current.prefix : '') + key
          typed.current = { prefix, time: now }
          const repeating = [...prefix].every(letter => letter === key)
          const start = Math.max(0, repeating ? index + 1 : index)
          const match = [...enabled.slice(start), ...enabled.slice(0, start)].find(option => menuLabel(option).trimStart().toLocaleLowerCase().startsWith(repeating ? key : prefix))
          if (match) setActive(match)
        }
      }
    }
    event.preventDefault()
    event.stopPropagation()
  }

  const renderOption = (option: HTMLOptionElement) => <div aria-disabled={option.matches(':disabled') || undefined} aria-selected={option.selected} className="select-option" data-active={option === active || undefined} data-mod-state={option.dataset.modState} id={`${id}-${option.index}`} key={option.index} onMouseDown={event => event.preventDefault()} onClick={event => { event.preventDefault(); choose(option) }} role="option">
    <span style={option.style.color ? { color: option.style.color } : undefined}>{menuLabel(option)}</span>{option.selected && <Icon name="check"/>}
  </div>
  const rows = []
  for (let index = 0; index < options.length;) {
    const option = options[index++]!
    const group = option.closest('optgroup')
    if (!group) { rows.push(renderOption(option)); continue }
    const members = [option]
    while (index < options.length && options[index]!.parentElement === group) members.push(options[index++]!)
    rows.push(<div aria-label={group.label} key={`group-${option.index}`} role="group"><div aria-hidden="true" className="select-group-label">{group.label}</div>{members.map(renderOption)}</div>)
  }

  // Mount outside the field label so the choices do not become part of its accessible name
  // A nearby host stays inside its modal or fullscreen stage across top-layer transitions
  const owner = showing && select ? (select.closest('label') ?? select).parentElement : null
  const label = owner ? select?.labels?.[0] : undefined
  const title = props['aria-label'] ?? label?.querySelector('.field__label')?.textContent
    ?? Array.from(label?.childNodes ?? []).find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())?.textContent?.trim()
    ?? 'Choices'
  return <>
    <select {...props} aria-activedescendant={showing && active ? `${id}-${active.index}` : undefined}
      aria-controls={showing ? id : undefined} aria-expanded={!!showing} className={`crykit-select ${className ?? ''}`}
      disabled={disabled} onClick={event => {
        props.onClick?.(event)
        if (event.defaultPrevented) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        if (showing) close()
        else setOpen(true)
      }} onPointerDown={event => {
        props.onPointerDown?.(event)
        if (event.button === 0) event.preventDefault()
      }} onMouseDown={event => {
        props.onMouseDown?.(event)
        if (event.button === 0) event.preventDefault()
      }} onKeyDown={keyboard} ref={anchor}>{children}</select>
    {owner && createPortal(<Dropdown anchorRef={anchor} className="select-popup" id={id} initialFocusRef={anchor} onClose={close} onDismiss={close} open role="listbox" size="field" title={title} labelledBy={props['aria-labelledby']}>{rows}</Dropdown>, owner)}
  </>
}
