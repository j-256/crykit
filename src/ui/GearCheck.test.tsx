import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testCatalogRef } from '../domain/catalog.test-helpers'
import { addTestBuild, addTestScenario, createTestLocalData, HAND_SLOT } from '../domain/test-helpers'
import { requirePlaythrough } from '../domain/core'
import { checkpointGear } from '../domain/gear'
import { observeInventory } from '../domain/inventory'
import { validateScenario } from '../domain/validation'
import type { BuildRevisionId, CatalogRef, CatalogSnapshot, LocalData, TeamId } from '../domain/types'
import { GearCheck } from './GearCheck'
import { gearCountList, reviewGearCount } from './gear-counts'
import { ValidationPanel } from './BuildReadiness'
import { formatAppRoute, NavigationProvider, useNavigationController, type NavigationController } from './navigation'

const older = testCatalogRef('blade')
const newer = { ...older, catalogRevisionId: 'new' as typeof older.catalogRevisionId }
const slots = ['old-revision', 'new-revision'] as BuildRevisionId[]
let container: HTMLDivElement
let root: Root
let controller: NavigationController

function catalog(ref: CatalogRef): CatalogSnapshot {
  return {
    id: ref.catalogId, revisionId: ref.catalogRevisionId, schemaVersion: 'test', checksum: 'test',
    applicability: { state: 'unknown' }, rights: { state: 'unknown' }, claims: [],
    entities: { blade: { id: ref.entityId, kind: 'item', name: 'Blade', fields: {}, aliases: [], sources: [] } },
  }
}

function fixture() {
  const data = addTestBuild(createTestLocalData(), 'old', '', { [HAND_SLOT]: { ref: older } }, { catalogLock: { [older.catalogId]: older.catalogRevisionId } })
  return addTestBuild(data, 'new', '', { [HAND_SLOT]: { ref: newer } }, { catalogLock: { [newer.catalogId]: newer.catalogRevisionId } })
}

function Harness({ data, catalogs, warning = false, showSlot }: { data: LocalData; catalogs: CatalogSnapshot[]; warning?: boolean; showSlot?: (member: string, slot: string) => void }) {
  const navigation = useNavigationController()
  controller = navigation
  if (warning) {
    const scenario = requirePlaythrough(data).scenarios.scenario!
    return <NavigationProvider controller={navigation}><ValidationPanel localData={data} catalogs={catalogs} scenario={scenario} report={validateScenario(data, scenario.id)}/></NavigationProvider>
  }
  return <NavigationProvider controller={navigation}><GearCheck source={{ kind: 'team', id: 'test', slots, label: 'Test Team' }} localData={data} catalogs={catalogs} draft={showSlot && { filter: 'all', select: vi.fn(), showSlot }}/></NavigationProvider>
}

async function open(data: LocalData, catalogs = [catalog(older), catalog(newer)]) {
  await act(async () => root.render(<StrictMode><Harness data={data} catalogs={catalogs}/></StrictMode>))
  await act(async () => container.querySelector<HTMLButtonElement>('.gear-toggle')!.click())
}

async function toggleChecklist() {
  const checklist = container.querySelector<HTMLDetailsElement>('.gear-checklist')!
  await act(async () => {
    checklist.open = !checklist.open
    checklist.dispatchEvent(new Event('toggle'))
  })
}

beforeEach(() => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.history.replaceState(null, '', formatAppRoute({ page: { page: 'teams', view: 'team', teamId: 'test' as TeamId }, overlays: [], query: {} }))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('gear source selection', () => {
  it('keeps a mixed-pin count read-only until a source is chosen and guards incomplete entries', () => {
    const counts = (data: LocalData) => {
      const { items } = checkpointGear(data, slots.map(id => data.buildRevisions[id]!), false)
      return gearCountList(data, [catalog(older), catalog(newer)], items, id => id, 'parent', 'Sample', false).rows
    }
    const data = fixture()
    const unavailable = counts(data)
    expect(unavailable).toHaveLength(1)
    expect(unavailable[0]?.target).toBeUndefined()
    expect(unavailable[0]?.hint).toContain('choose a version')
    expect(reviewGearCount(undefined, '0')).toEqual({})
    const [row] = counts(observeInventory(data, { ref: newer, possession: 'owned', quantity: { kind: 'atLeast', value: 1 } }))
    expect(row?.target?.position?.ref).toEqual(newer)
    expect(row?.hint).toContain('Keeps the version')
    expect(reviewGearCount(row?.target, '')).toEqual({})
    for (const input of [' ', '-1', '+2', '1.0', '1e2', '0x10', '9007199254740992']) {
      expect(reviewGearCount(row?.target, input)).toEqual({ error: expect.any(String) })
    }
    expect(reviewGearCount(row?.target, '0')).toEqual({ change: { target: row?.target, count: 0 } })
    expect(reviewGearCount(row?.target, '01')).toEqual({ change: { target: row?.target, count: 1 } })
  })

  it('keeps unsaved Team review inside the editor when multiple pins would require a stock choice', async () => {
    const showSlot = vi.fn()
    const render = (data: LocalData) => act(async () => root.render(<Harness catalogs={[catalog(older), catalog(newer)]} data={data} showSlot={showSlot}/>))
    const data = fixture()
    await render(data)
    const controls = container.querySelectorAll<HTMLButtonElement>('.gear-row button')
    expect(controls).toHaveLength(2)
    expect(container.querySelector('.gear-row a')).toBeNull()
    await act(async () => controls[1]!.click())
    expect(showSlot).toHaveBeenCalledWith('1', HAND_SLOT)
    expect(controller.route.overlays).toEqual([])
    await render(observeInventory(data, { ref: older, observedName: 'Knife', possession: 'owned', quantity: { kind: 'exact', value: 1 }, protectedQuantity: 1 }))
    expect(container.textContent).toContain('1 protected')
    expect(container.textContent).toContain('1 missing')
    expect(container.querySelector('input, button[aria-label*="stock"]')).toBeNull()
    expect(container.textContent).not.toContain('Find gear')
    await render({ ...data, selectedPlaythroughId: undefined })
    expect(container.querySelector('.gear-totals')).toBeNull()
    expect(container.querySelectorAll('.gear-row button')).toHaveLength(2)
  })

  it('connects the stock warning to every assigned character, the selected source and the saved inventory label', async () => {
    const data = addTestScenario(fixture(), { Ash: slots[0]!, Ren: slots[1]! })
    const render = async (value: LocalData) => act(async () => root.render(<Harness data={value} catalogs={[catalog(older), catalog(newer)]} warning/>))
    await render(data)
    const warning = () => container.querySelector<HTMLElement>('.validation-stock')!
    expect(warning().parentElement?.textContent).toContain('Blade · Assigned to Ash, Ren · 2 required')
    expect(warning().querySelectorAll('.validation-stock__source')).toHaveLength(2)
    await act(async () => warning().querySelector<HTMLButtonElement>('button[aria-label="Record stock for Blade · Source 2"]')!.click())
    expect(controller.route.overlays).toEqual([{ kind: 'stock', ref: newer }])
    await act(async () => { controller.navigate({ ...controller.route, overlays: [] }) })
    await render(observeInventory(data, { ref: newer, observedName: 'Travel knife', possession: 'owned', quantity: { kind: 'exact', value: 1 } }))
    expect(warning().querySelectorAll('button[aria-label="Edit stock for Blade"]')).toHaveLength(1)
    const review = warning().querySelector<HTMLButtonElement>('.button--quiet')!
    expect(review.textContent).toBe('Review stock for Travel knife')
    await act(async () => review.click())
    expect(controller.route.query.q).toEqual(['Travel knife'])
  })

  it('lets a player choose the exact revision for a first observation across multiple pins', async () => {
    await open(fixture())
    const rows = container.querySelectorAll('.gear-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.textContent).toContain('Need 2')
    const actions = container.querySelectorAll<HTMLButtonElement>('button[aria-label^="Record stock for"]')
    expect(actions).toHaveLength(2)
    for (const [index, ref] of [older, newer].entries()) {
      expect(actions[index]?.getAttribute('aria-label')).toBe(`Record stock for Blade · Source ${index + 1}`)
      await act(async () => actions[index]!.click())
      expect(controller.route.overlays).toEqual([{ kind: 'stock', ref }])
      await act(async () => { controller.navigate({ ...controller.route, overlays: [] }) })
    }
  })

  it('offers no action for an unavailable definition and flags missing checkpoints as partial', async () => {
    const data = fixture()
    await open({ ...data, buildRevisions: { 'old-revision': data.buildRevisions['old-revision']! } }, [])
    expect(container.textContent).toContain('Partial list')
    expect(container.textContent).toContain('Item unavailable')
    expect(container.querySelector('.gear-row button, .gear-row a')).toBeNull()
    await toggleChecklist()
    expect(container.querySelector('textarea')?.value).toBe('Partial list · Some selections could not be counted.\nPacking list · All required copies\n- [ ] 1 × Item unavailable')
  })

  it('keeps a previous clipboard response out of a reopened checklist and excludes observation labels', async () => {
    let resolve!: () => void
    const writeText = vi.fn(() => new Promise<void>(done => { resolve = done }))
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await open(observeInventory(fixture(), { ref: newer, observedName: 'Travel knife', possession: 'owned', quantity: { kind: 'exact', value: 1 } }))
    const checklist = container.querySelector<HTMLDetailsElement>('.gear-checklist')!
    await toggleChecklist()
    expect(writeText).not.toHaveBeenCalled()
    const copy = checklist.querySelector('button')!
    await act(async () => copy.click())
    expect(copy.disabled).toBe(true)
    expect(writeText).toHaveBeenCalledWith('Packing list · All required copies\n- [ ] 2 × Blade (multiple versions)')
    await toggleChecklist()
    await toggleChecklist()
    await act(async () => resolve())
    expect(checklist.textContent).not.toContain('Checklist copied')
    expect(checklist.querySelector('button')?.disabled).toBe(false)
  })

  it('lists gear and source links without assuming a Playthrough exists', async () => {
    await open({ ...fixture(), selectedPlaythroughId: undefined })
    expect(container.textContent).toContain('Select a Playthrough to check stock.')
    expect(container.querySelectorAll('.gear-row a')).toHaveLength(2)
    expect(container.querySelector('.gear-row button, .gear-totals')).toBeNull()
  })
})
