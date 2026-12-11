import { Dropdown } from './Dropdown'
import { useEffect, useId, useRef, useState } from 'react'
import { normalizeBuildTags } from '../domain/build-tags'
import { MAX_SHORT_TEXT_LENGTH } from '../domain/limits'
import { Button, Field, IconButton, InlineNotice } from './components'

const TAG_SUGGESTION_LIMIT = 12

export interface BuildTagsDraft {
  readonly tags: readonly string[]
  readonly input: string
}

export function buildTagsFromDraft(draft: BuildTagsDraft): readonly string[] {
  const pending = draft.input.trim()
  return normalizeBuildTags(pending ? [...draft.tags, pending] : draft.tags)
}

export function sameBuildTags(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((tag, index) => tag === right[index])
}

export function BuildTagsField({ draft, suggestions, onChange, disabled = false }: { draft: BuildTagsDraft; suggestions: readonly string[]; onChange: (draft: BuildTagsDraft) => void; disabled?: boolean }) {
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string>()
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState<string>()
  const selected = new Set(draft.tags.map(tag => tag.toLowerCase()))
  const matching = suggestions.filter(tag => !selected.has(tag.toLowerCase()) && tag.toLowerCase().includes(draft.input.trim().toLowerCase())).slice(0, TAG_SUGGESTION_LIMIT)
  const expanded = open && !disabled && matching.length > 0
  const index = highlight ? matching.indexOf(highlight) : -1
  const optionId = index >= 0 ? `${listId}-${index}` : undefined
  useEffect(() => {
    if (expanded && optionId) document.getElementById(optionId)?.scrollIntoView({ block: 'nearest' })
  }, [expanded, optionId])
  const dismiss = () => { setOpen(false); setHighlight(undefined) }
  const suggest = (tag: string) => {
    setError(undefined)
    onChange({ ...draft, input: tag })
    dismiss()
  }
  const add = () => {
    try {
      onChange({ tags: buildTagsFromDraft(draft), input: '' })
      setError(undefined)
      inputRef.current?.focus()
      dismiss()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The tag could not be added.') }
  }
  return <div className="build-tags-field">
    {draft.tags.length > 0 && <ul aria-label="Build tags" className="build-tags-field__list">{draft.tags.map((tag, index) => <li key={`${index}:${tag}`}><span>{tag}</span><IconButton disabled={disabled} icon="close" label={`Remove tag ${tag}`} onClick={() => { setError(undefined); onChange({ ...draft, tags: draft.tags.filter((_, tagIndex) => tagIndex !== index) }) }}/></li>)}</ul>}
    <div className="build-tags-field__entry"><Field label="Add tag"><input aria-label="Add tag" aria-autocomplete="list" aria-controls={expanded ? listId : undefined} aria-expanded={expanded} aria-activedescendant={expanded ? optionId : undefined} autoComplete="off" disabled={disabled} maxLength={MAX_SHORT_TEXT_LENGTH} role="combobox"
      onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={dismiss}
      onChange={event => { setError(undefined); setOpen(true); setHighlight(undefined); onChange({ ...draft, input: event.target.value }) }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          setOpen(true)
          const next = event.key === 'ArrowDown' ? Math.min(index + 1, matching.length - 1) : index < 0 ? matching.length - 1 : Math.max(0, index - 1)
          setHighlight(matching[next])
        } else if (event.key === 'Enter') {
          event.preventDefault()
          if (expanded && index >= 0) suggest(matching[index]!)
          else add()
        }
      }} placeholder="e.g. healer, early game" ref={inputRef} value={draft.input}/></Field><Button disabled={disabled || !draft.input.trim()} onClick={add} tone="secondary" type="button">Add tag</Button></div>
    <Dropdown anchorRef={inputRef} className="select-popup" id={listId} initialFocusRef={inputRef} onClose={dismiss} onDismiss={dismiss} open={expanded} role="listbox" size="field" title="Tag suggestions">
      {matching.map((tag, position) => <div aria-selected={position === index} className="select-option" data-active={position === index || undefined} id={`${listId}-${position}`} key={tag} onMouseDown={event => event.preventDefault()} onClick={() => suggest(tag)} role="option">{tag}</div>)}
    </Dropdown>
    {error && <InlineNotice title="Tag not added" tone="danger">{error}</InlineNotice>}
  </div>
}
