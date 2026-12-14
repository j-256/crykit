import { useId, type KeyboardEvent, type RefObject } from 'react'
import { IconButton } from './components'
import { Icon } from './icons'
import './search-field.css'

const RESULT_LINK = 'a[data-search-result]'

function plainKey(event: KeyboardEvent) {
  return !event.defaultPrevented && !event.nativeEvent.isComposing && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
}

export function moveResultFocus(event: KeyboardEvent<HTMLDivElement>, input: HTMLInputElement | null) {
  if (!plainKey(event) || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
  const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>(RESULT_LINK)]
  const index = links.findIndex(link => link === event.target)
  if (index < 0) return
  event.preventDefault()
  const next = index + (event.key === 'ArrowDown' ? 1 : -1)
  if (next < 0) input?.focus()
  else links[next]?.focus()
}

interface SearchFieldProps {
  readonly label: string
  readonly placeholder: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly inputRef: RefObject<HTMLInputElement | null>
  readonly resultsRef: RefObject<HTMLDivElement | null>
}

export function SearchField({ label, placeholder, value, onChange, inputRef, resultsRef }: SearchFieldProps) {
  const hint = useId()
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!plainKey(event) || (event.key !== 'ArrowDown' && event.key !== 'Enter')) return
    const first = resultsRef.current?.querySelector<HTMLAnchorElement>(RESULT_LINK)
    if (!first || (event.key === 'Enter' && !value.trim())) return
    event.preventDefault()
    // Activate the actual link so Enter goes through the same navigation and draft guards as a click
    if (event.key === 'Enter') first.click()
    else first.focus()
  }
  return <div className="search-field lookup-field">
    <Icon name="search"/>
    <input aria-describedby={hint} aria-label={label} autoComplete="off" enterKeyHint="search" onChange={event => onChange(event.target.value)} onKeyDown={onKeyDown} placeholder={placeholder} ref={inputRef} spellCheck={false} type="search" value={value}/>
    {value && <IconButton icon="close" label="Clear search" onClick={() => {
      onChange('')
      inputRef.current?.focus()
    }}/>}
    <span className="sr-only" id={hint}>Use the arrow keys to browse results. Press Enter to open the first match.</span>
  </div>
}
