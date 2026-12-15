// @vitest-environment jsdom
import { act, useState, type PropsWithChildren } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBlankLocalData } from '../domain'
import { entityDefinitionKey } from '../domain/core'
import { TEST_NOW } from '../domain/test-helpers'
import { SUGGESTED_BUILD_SLOTS } from '../domain/build-planning'
import { buildEquipmentPermissions } from '../domain/build-mechanics'
import { CRYSTAL_EDIT_FIELDS } from '../domain/crystal-edit'
const LEARNABLE_INNATE_FIELD = 'Learnable through Learnable Innate Skill'
import { modModelEntity } from '../domain/mod-layers'
import { previewImport } from '../interchange/import'
import type { CatalogSnapshot, EntityRef, PersonalDefinition, PersonalDefinitionId } from '../domain/types'
import type { DefinitionOption } from './definitions'
import { DefinitionLibraryContext } from './definition-library-context'
import { BuildDefinitionField } from './BuildDefinitionField'

vi.mock('./Dropdown', () => ({ Dropdown: ({ open, children }: PropsWithChildren<{ open: boolean }>) => open ? <div>{children}</div> : null }))
vi.mock('./GameIcon', async importOriginal => ({ ...await importOriginal<typeof import('./GameIcon')>(), DefinitionArtwork: () => null, GameIcon: () => null }))

function passive(name: string, pp: number, requiredMod?: string): DefinitionOption {
  const record: PersonalDefinition = { id: name as PersonalDefinitionId, kind: 'passive', name, aliases: [], revision: 1, createdAt: TEST_NOW, updatedAt: TEST_NOW, fields: { Description: { state: 'known', value: `${name} effect summary` }, ...(requiredMod ? { 'Source mod': { state: 'known' as const, value: requiredMod } } : {}) }, sources: [], ppCost: { state: 'known', value: pp } }
  const ref: EntityRef = { kind: 'personal', definitionId: record.id }
  return { key: entityDefinitionKey(ref), ref, kind: record.kind, name, aliases: [], record, ppCost: record.ppCost, sourceLabel: 'Synthetic source', stockLabel: 'Unknown', preferred: true }
}
const first = passive('First passive', 2)
const second = passive('Second passive', 7)
const unavailable = passive('Unconfirmed mod passive', 3, 'Synthetic mod')
const options = [first, second, unavailable]
const localData = { ...createBlankLocalData(), personalDefinitions: Object.fromEntries(options.map(option => [option.record.id, option.record])) as Record<string, PersonalDefinition> }
const library = { localData, catalogs: [], options, planningOptions: options, availableOptions: options, availablePlanningOptions: options, onSaveDefinition: async () => first.ref, onRequestBundledSearch: () => undefined, bundledSearchPending: false }
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  HTMLElement.prototype.scrollIntoView = vi.fn()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function render(overrides: Partial<Parameters<typeof BuildDefinitionField>[0]> = {}, choiceOptions = options, catalogs: readonly CatalogSnapshot[] = []) {
  const props = { allowedKinds: ['passive'] as const, label: 'Equipped passive 1', value: null, open: true, query: '', resultLimit: 100, onOpen: vi.fn(), onClose: vi.fn(), onDismiss: vi.fn(), onQueryChange: vi.fn(), onResultLimitChange: vi.fn(), onChange: vi.fn(), onInspect: vi.fn(), ...overrides }
  const providedLibrary = { ...library, catalogs, options: choiceOptions, planningOptions: choiceOptions, availableOptions: choiceOptions, availablePlanningOptions: choiceOptions, localData: { ...localData, personalDefinitions: Object.fromEntries(choiceOptions.filter(option => option.ref.kind === 'personal').map(option => [option.record.id, option.record])) as Record<string, PersonalDefinition> } }
  await act(async () => root.render(<DefinitionLibraryContext.Provider value={providedLibrary}><BuildDefinitionField {...props}/></DefinitionLibraryContext.Provider>))
  return props
}
const results = () => [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].filter(button => button.id && !button.matches('.picker-result--empty'))
function checkbox(label: string) {
  return [...container.querySelectorAll('label')].find(element => element.textContent?.includes(label))!.querySelector<HTMLInputElement>('input')!
}

describe('Build picker interaction', () => {
  it('shows exact learnable innates without a named mod toggle and leaves unknown learning unclaimed', async () => {
    const innate = (name: string, isLearnable?: boolean, historical = false): DefinitionOption => {
      const option = passive(name, 1)
      return { ...option, kind: 'innate', record: { ...option.record, kind: 'innate', fields: { ...option.record.fields, ...(isLearnable === undefined ? {} : { 'Crystal Edit source record': { state: 'known', value: { IsInnate: true, IsLearnable: isLearnable } } }), ...(historical ? { [LEARNABLE_INNATE_FIELD]: { state: 'known', value: true } } : {}) } } }
    }
    const choices = [innate('Ordinary project innate', true), innate('Unknown source innate'), innate('Historical named annotation', undefined, true), innate('Not learnable', false)]
    await render({ allowedKinds: ['innate'] }, choices)
    expect(results().map(result => result.querySelector('strong')?.textContent)).toEqual(['Ordinary project innate'])
    await render({ allowedKinds: ['innate'], value: choices[1]!.ref }, choices)
    expect(results().map(result => result.querySelector('strong')?.textContent)).toContain('Unknown source innate')
    expect(container.querySelector('.build-field__evidence')?.textContent).toContain('Unknown source innate')
  })

  it('hides a source-proven unlearnable passive while retaining a historical equipped selection', async () => {
    const option = passive('Unlearnable ordinary passive', 1)
    const unlearnable: DefinitionOption = { ...option, record: { ...option.record, fields: { ...option.record.fields, 'Crystal Edit source record': { state: 'known', value: { IsInnate: false, IsLearnable: false } } } } }
    await render({}, [unlearnable])
    expect(results()).toHaveLength(0)
    await render({ value: unlearnable.ref }, [unlearnable])
    expect(results().map(result => result.querySelector('strong')?.textContent)).toEqual(['Unlearnable ordinary passive'])
  })

  it('lists an imported differently named project innate as an ordinary learnable choice', async () => {
    const preview = await previewImport(new TextEncoder().encode(JSON.stringify({ ID: 'unrelated-learning-source', Title: 'A Different Project', EditorVersion: 34, Passives: [{ ID: 41, Name: 'A Different Innate', IsInnate: true, IsLearnable: true, PP: 1, StatMods: [] }] })), 'different-project.json')
    const catalog = preview.proposed.catalogs[0]!
    const record = modModelEntity(catalog, 'crystal-edit:Passives:41')!
    const ref: EntityRef = { kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: record.id }
    const option: DefinitionOption = { key: entityDefinitionKey(ref), ref, kind: record.kind, name: record.name, aliases: [], record, ppCost: record.ppCost, sourceLabel: 'Imported project', stockLabel: 'Unknown', preferred: true }
    const props = await render({ allowedKinds: ['innate'] }, [option], [catalog])
    expect(results().map(result => result.querySelector('strong')?.textContent)).toEqual(['A Different Innate'])
    await act(async () => results()[0]!.click())
    expect(props.onChange).toHaveBeenCalledWith(ref)
  })

  it('places class groups before other results and preserves keyboard selection across pagination', async () => {
    const priorityGroups = [
      { key: 'class', label: 'Class: Hunter', refs: [second.ref] },
      { key: 'subclass', label: 'Subclass: Wizard', refs: [second.ref, first.ref] },
    ]
    const props = await render({ priorityGroups, otherGroupLabel: 'Other abilities', resultLimit: 1 })
    const input = container.querySelector('[role="combobox"]')!
    expect([...container.querySelectorAll('[role="group"]')].map(group => group.textContent)).toEqual([expect.stringContaining('Class: Hunter')])
    expect(results()[0]!.textContent).toContain(second.name)
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(props.onChange).toHaveBeenCalledWith(second.ref)
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })))
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(props.onResultLimitChange).toHaveBeenCalledWith(101)

    await render({ ...props, resultLimit: 100 })
    expect([...container.querySelectorAll('.build-picker-group-heading')].map(heading => heading.textContent)).toEqual(['Class: Hunter', 'Subclass: Wizard', 'Other abilities'])
    expect(results().map(result => result.querySelector('strong')?.textContent)).toEqual([second.name, first.name, unavailable.name])
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)?.textContent).toContain(second.name)
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })))
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)?.textContent).toBe('Leave empty')
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(props.onChange).toHaveBeenLastCalledWith(null)
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(props.onChange).toHaveBeenLastCalledWith(first.ref)
  })

  it('filters every priority group without hiding other matches or duplicating shared choices', async () => {
    const priorityGroups = [{ key: 'class', label: 'Class: Hunter', refs: [second.ref] }]
    await render({ priorityGroups, query: first.name, otherGroupLabel: 'Other abilities' })
    expect(results().map(result => result.querySelector('strong')?.textContent)).toEqual([first.name])
    expect(container.querySelector('.build-picker-group-heading')?.textContent).toBe('Other abilities')
    await render({ priorityGroups, query: 'No matching ability' })
    expect(container.querySelector('[role="group"]')).toBeNull()
    expect(container.textContent).toContain("No matches. Try another name, stat, or effect, or change Search filters.")
    await render()
    expect(container.querySelector('[role="group"]')).toBeNull()
    expect(results()[0]!.textContent).toContain(first.name)
  })

  it('can hide duplicate selected details while retaining search result facts', async () => {
    await render({ value: first.ref })
    expect(container.querySelector('.build-field__evidence')).not.toBeNull()
    await render({ value: first.ref, showSelectionDetails: false })
    expect(container.querySelector('.build-field__evidence')).toBeNull()
    expect(results().find(result => result.textContent?.includes(first.name))?.textContent).toContain('First passive effect summary')
  })

  it('keeps advanced controls collapsed and selects a sole search result with Enter', async () => {
    const props = await render({ query: first.name })
    expect(container.querySelector('.build-picker-filter-toggle')?.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).toContain('1 result · Enter to select')
    await act(async () => container.querySelector('[role="combobox"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(props.onChange).toHaveBeenCalledWith(first.ref)
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('does not choose an ambiguous result until keyboard or pointer navigation selects it', async () => {
    const props = await render()
    await act(async () => container.querySelector('[role="combobox"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('explains hidden off-hand prerequisites and reveals conflicts without changing the build', async () => {
    const job = passive('Synthetic class', 0)
    const dagger = passive('Synthetic dagger', 0)
    const classOption: DefinitionOption = { ...job, kind: 'class', record: { ...job.record, kind: 'class', fields: { [CRYSTAL_EDIT_FIELDS.equipment]: { state: 'known', value: ['Dagger'] }, 'Innate passive(s)': { state: 'known', value: 'Max HP +20%' } } } }
    const daggerOption: DefinitionOption = { ...dagger, kind: 'item', record: { ...dagger.record, kind: 'item', fields: { Category: { state: 'known', value: ['Daggers'] }, Hands: { state: 'known', value: 1 } } } }
    const choiceOptions = [classOption, daggerOption]
    const resolve = (ref: EntityRef) => choiceOptions.find(option => entityDefinitionKey(ref) === option.key)?.record
    const buildContent = { primaryClass: classOption.ref, secondaryClass: null, equipment: { 'plan-main-hand': { ref: daggerOption.ref } }, passives: [], contextAssumptions: [] }
    const props = await render({ allowedKinds: ['item'], label: 'Off hand', query: 'dagger', buildContent, equipmentPermissions: buildEquipmentPermissions(buildContent, resolve), equipmentSlot: SUGGESTED_BUILD_SLOTS.find(slot => slot.equipmentRole === 'offHand')!, equipmentSlots: SUGGESTED_BUILD_SLOTS }, choiceOptions)
    expect(results()).toHaveLength(0)
    expect(container.textContent).toContain('1 matching choice is hidden by equipment conflicts')
    expect(container.textContent).toContain('requires Dual Wield')
    expect(container.textContent).toContain('Choose a class that grants Dual Wield')
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Show 1 conflict')!.click())
    expect(results()).toHaveLength(1)
    expect(results()[0]!.getAttribute('data-permission-state')).toBe('invalid')
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('shows effect summaries before selection and provides identical pointer and keyboard previews', async () => {
    const props = await render()
    expect(results().map(result => result.textContent)).toEqual([expect.stringContaining('First passive effect summary'), expect.stringContaining('Second passive effect summary'), expect.stringContaining('Unconfirmed mod passive effect summary')])
    await act(async () => results()[1]!.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
    expect(props.onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ key: second.key }))
    await act(async () => container.querySelector('input[role="combobox"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })))
    expect(props.onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ key: first.key }))
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('keeps an accepted selection in the inspector when closing moves the pointer over another result', async () => {
    const props = await render()
    await act(async () => results()[0]!.click())
    await act(async () => results()[1]!.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
    expect(props.onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ key: first.key }))
    expect(props.onChange).toHaveBeenCalledWith(first.ref)
    await render({ ...props, open: false })
    await render(props)
    await act(async () => results()[1]!.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
    expect(props.onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ key: second.key }))
  })

  it('does not treat a touch entering a result as a hover preview', async () => {
    const props = await render()
    const event = new MouseEvent('pointerover', { bubbles: true })
    Object.defineProperty(event, 'pointerType', { value: 'touch' })
    await act(async () => results()[1]!.dispatchEvent(event))
    expect(props.onInspect).not.toHaveBeenCalled()
    await act(async () => results()[1]!.click())
    expect(props.onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ key: second.key }))
  })

  it('shows unconfirmed mods by default and retains a selected choice when they are hidden', async () => {
    const props = await render()
    expect(checkbox('Include disabled or unconfirmed mods').checked).toBe(true)
    expect(container.querySelector('.build-picker-filter-toggle')?.textContent).toBe('Search filters')
    expect(results().some(result => result.textContent?.includes(unavailable.name))).toBe(true)
    expect(results().find(result => result.textContent?.includes(unavailable.name))?.getAttribute('data-mod-state')).toBe('unknown')
    await act(async () => checkbox('Include disabled or unconfirmed mods').click())
    expect(results().some(result => result.textContent?.includes(unavailable.name))).toBe(false)
    expect(container.querySelector('.build-picker-filter-toggle')?.textContent).toContain('1 active')
    await render({ value: unavailable.ref })
    expect(results().some(result => result.textContent?.includes(unavailable.name))).toBe(true)
    expect(container.textContent).toContain("Your selection is kept.")
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('filters by the remaining replacement budget without changing the build', async () => {
    const props = await render({ passiveIndex: 1, buildContent: { primaryClass: null, secondaryClass: null, equipment: {}, passives: [{ ref: second.ref }], contextAssumptions: [] } })
    expect(container.textContent).toContain('3 PP available')
    expect(checkbox('Fits budget').closest('[hidden]')).toBeNull()
    await act(async () => checkbox('Fits budget').click())
    expect(results().map(result => result.textContent)).toEqual([expect.stringContaining(first.name), expect.stringContaining(unavailable.name)])
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('excludes passives selected in other slots while retaining the current selection', async () => {
    const buildContent = { primaryClass: null, secondaryClass: null, equipment: {}, passives: [{ ref: first.ref }], contextAssumptions: [] }
    const props = await render({ passiveIndex: 1, buildContent, query: first.name })
    expect(results()).toHaveLength(0)
    expect(container.textContent).toContain("That passive is already equipped. Clear its other slot or choose another.")
    expect(props.onChange).not.toHaveBeenCalled()

    await render({ passiveIndex: 0, buildContent, query: first.name, value: first.ref })
    expect(results().map(result => result.textContent)).toEqual([expect.stringContaining(first.name)])
  })

  it('returns focus from a filter before closing a selected result', async () => {
    const onOpen = vi.fn()
    function Picker() {
      const [open, setOpen] = useState(true)
      const [value, setValue] = useState<EntityRef | null>(null)
      return <DefinitionLibraryContext.Provider value={library}><BuildDefinitionField allowedKinds={['passive']} label="Passive" onChange={setValue} onClose={() => setOpen(false)} onDismiss={() => setOpen(false)} onInspect={() => undefined} onOpen={() => { onOpen(); setOpen(true) }} onQueryChange={() => undefined} onResultLimitChange={() => undefined} open={open} query="" resultLimit={100} value={value}/></DefinitionLibraryContext.Provider>
    }
    await act(async () => root.render(<Picker/>))
    await act(async () => checkbox('Include disabled or unconfirmed mods').focus())
    expect(document.activeElement).not.toBe(container.querySelector('[role="combobox"]'))
    await act(async () => results()[0]!.click())
    const input = container.querySelector<HTMLInputElement>('[role="combobox"]')!
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe(first.name)
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(onOpen).not.toHaveBeenCalled()
  })
})
