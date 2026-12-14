import { readSelectionPreference } from '../workspace/profile-selection'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EntityRef } from '../domain/types'
import { parseDestination } from './Shell'
import { formatAppRoute, parseAppRoute } from './navigation'
import { encodeReferenceEntityKey } from './search'
import {
  commitInventoryRouteState,
  commitReferenceRouteState,
  DEFAULT_INVENTORY_ROUTE_STATE,
  DEFAULT_REFERENCE_ROUTE_STATE,
  formatInventoryRoute,
  formatReferenceRoute,
  parseReferenceRoute,
  parseInventoryRoute,
  readReferenceRouteState,
  REFERENCE_ROUTE_STORAGE_KEY,
  type ReferenceRouteState,
} from './route-state'

describe('reference route state', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '#/inventory')
    window.sessionStorage.clear()
  })

  it('formats only active search terms and filters and keeps old bookmarks readable', () => {
    const reference = { ...DEFAULT_REFERENCE_ROUTE_STATE, query: 'Astley' }
    const inventory = { ...DEFAULT_INVENTORY_ROUTE_STATE, query: 'Silver Cape', filter: 'Owned' as const }
    expect(formatReferenceRoute(DEFAULT_REFERENCE_ROUTE_STATE)).toBe('#/reference')
    expect(formatInventoryRoute(DEFAULT_INVENTORY_ROUTE_STATE)).toBe('#/inventory')
    expect(formatReferenceRoute(reference)).toBe('#/reference?q=Astley')
    expect(formatInventoryRoute(inventory)).toBe('#/inventory?q=Silver+Cape&filter=Owned')
    expect(parseReferenceRoute('#/reference?v=1&q=Astley')).toEqual(reference)
    expect(parseInventoryRoute('#/inventory?v=1&q=Silver+Cape&filter=Owned')).toEqual(inventory)
    expect(parseReferenceRoute('#/reference?v=1', JSON.stringify(reference))).toEqual(DEFAULT_REFERENCE_ROUTE_STATE)
    expect(parseInventoryRoute('#/inventory?v=1', JSON.stringify(inventory))).toEqual(DEFAULT_INVENTORY_ROUTE_STATE)
    expect(parseInventoryRoute('#/inventory', JSON.stringify(inventory))).toEqual(inventory)
    expect(formatAppRoute(parseAppRoute('#/inventory?v=1'))).toBe('#/inventory')
    expect(formatAppRoute(parseAppRoute('#/reference?v=2&q=Astley'))).toBe('#/reference?v=2&q=Astley')
    expect(formatAppRoute(parseAppRoute('#/builds?v=1'))).toBe('#/builds?v=1')
  })

  it('keeps the page search separate from Cmd-K in legacy overlay links', () => {
    const overlay = parseAppRoute('#/reference/search?page.v=1&page.q=Astley&page.kind=monster&q=Proof')
    expect(overlay.overlays).toEqual([{ kind: 'search', query: 'Proof' }])
    expect(formatAppRoute(overlay)).toBe('#/reference/search?page.q=Astley&page.kind=monster&q=Proof')
    expect(formatAppRoute(parseAppRoute('#/inventory?v=1&filter=Owned'))).toBe('#/inventory?filter=Owned')
  })

  it('serializes equipment category identities independently of their display labels', () => {
    const state = { ...DEFAULT_REFERENCE_ROUTE_STATE, categories: ['equipment:axe', 'equipment:heavy-body'] }
    expect(formatReferenceRoute(state)).toBe('#/reference?category=equipment%3Aaxe&category=equipment%3Aheavy-body')
    expect(parseReferenceRoute(formatReferenceRoute(state)).categories).toEqual(state.categories)
  })

  it('round-trips filters, pagination, and selection through a semantic detail path', () => {
    const selectedKey = encodeReferenceEntityKey({ catalogId: 'pack:alpha', catalogRevisionId: 'r/1', entityId: 'item?2' })
    const state: ReferenceRouteState = {
      query: 'spear & shield',
      weapon: 'Dagger',
      includeUncertainSkills: true,
      kinds: ['item', 'passive'],
      categories: ['Two handed'],
      sources: ['pack:alpha'],
      libraryMod: 'crystal-edit:project & identity',
      audiences: ['technical', 'about'],
      classes: ['Scribe', 'Mage'],
      elements: ['Wind'],
      slots: ['mainHand', 'offHand'],
      mods: ['Test pack'],
      ppMin: -2,
      ppMax: 8,
      selectedKey,
      resultLimit: 300,
    }
    const hash = formatReferenceRoute(state)
    expect(hash).toMatch(/^#\/reference\/local\/catalog\/pack%3Aalpha\/r%2F1\/entries\/item%3F2\/definition\?q=spear\+%26\+shield&library-mod=crystal-edit%3Aproject\+%26\+identity&/)
    expect(hash).not.toMatch(/[?&]v=/)
    expect(hash).not.toContain('selected=')
    expect(parseReferenceRoute(hash)).toEqual(state)
  })

  it('preserves opaque facet and entity identities without Unicode folding or trimming', () => {
    const selectedKey = encodeReferenceEntityKey({ catalogId: 'pack：alpha', catalogRevisionId: ' revision ', entityId: 'item：2' })
    const state: ReferenceRouteState = {
      ...DEFAULT_REFERENCE_ROUTE_STATE,
      categories: [' Type：A '],
      sources: [' source：id '],
      classes: [' Class：A '],
      slots: [' slot:id '],
      elements: [' element:value '],
      mods: [' Mod & Pack '],
      libraryMod: 'name: Mod：Name ',
      selectedKey,
    }
    expect(parseReferenceRoute(formatReferenceRoute(state))).toEqual(state)
  })

  it('restores the last local reference route when navigation returns to a plain reference hash', () => {
    const stored = JSON.stringify({ ...DEFAULT_REFERENCE_ROUTE_STATE, query: 'mantle', kinds: ['passive'] })
    expect(parseReferenceRoute('#/reference', stored)).toMatchObject({ query: 'mantle', kinds: ['passive'] })
    expect(parseReferenceRoute('#/inventory', stored)).toEqual(DEFAULT_REFERENCE_ROUTE_STATE)
  })

  it('does not navigate from retired JSON selection queries', () => {
    const selected = encodeReferenceEntityKey({ catalogId: 'fixture', catalogRevisionId: 'revision-a', entityId: 'base:item:18' })
    const hash = `#/reference?selected=${encodeURIComponent(selected)}`
    expect(parseAppRoute(hash).page).toEqual({ page: 'reference', view: 'list' })
    expect(parseReferenceRoute(hash).selectedKey).toBeUndefined()
  })

  it('bounds malformed route values and rejects invalid selected identities', () => {
    const parsed = parseReferenceRoute('#/reference?v=1&kind=not-a-kind&kind=item&audience=unknown&audience=tooling&limit=999999&ppMin=NaN&selected=bad')
    expect(parsed.kinds).toEqual(['item'])
    expect(parsed.audiences).toEqual(['tooling'])
    expect(parseReferenceRoute('#/reference?weapon=unknown').weapon).toBeUndefined()
    expect(parseReferenceRoute('#/reference?weapon=daggers').weapon).toBe('Dagger')
    expect(parsed.resultLimit).toBe(2_000)
    expect(parsed.ppMin).toBeUndefined()
    expect(parsed.selectedKey).toBeUndefined()
    expect(parseReferenceRoute(`#/reference?library-mod=${'x'.repeat(1_025)}`).libraryMod).toBeUndefined()
    expect(parseReferenceRoute('#/reference?element=Fire+%28code+0%29&element=Fire&element=Custom')).toMatchObject({ elements: ['Fire', 'Custom'] })
    expect(parseReferenceRoute('#/reference?class=&class=Scribe&class=Scribe&slot=offHand&element=Wind&mod=Pack')).toMatchObject({ classes: ['Scribe'], slots: ['offHand'], elements: ['Wind'], mods: ['Pack'] })
  })

  it('persists locally and lets browser history restore prior reference states', () => {
    const first = { ...DEFAULT_REFERENCE_ROUTE_STATE, query: 'first', weapon: 'Dagger' as const }
    const second = { ...DEFAULT_REFERENCE_ROUTE_STATE, query: 'second', weapon: 'Bow' as const }
    commitReferenceRouteState(first, 'replace')
    commitReferenceRouteState(second, 'push')
    expect(readReferenceRouteState()).toEqual(second)
    expect(window.location.hash).toBe(formatReferenceRoute(second))
    expect(JSON.parse(readSelectionPreference(REFERENCE_ROUTE_STORAGE_KEY) ?? '{}')).toMatchObject({ query: 'second' })
    expect(parseReferenceRoute(formatReferenceRoute(first))).toEqual(first)
  })

  it('keeps temporary catalog searches out of the standing reference route', () => {
    const standing = { ...DEFAULT_REFERENCE_ROUTE_STATE, query: 'vanilla search', kinds: ['class' as const] }
    commitReferenceRouteState(standing)
    const stored = readSelectionPreference(REFERENCE_ROUTE_STORAGE_KEY)
    const temporary = { ...DEFAULT_REFERENCE_ROUTE_STATE, libraryMod: 'crystal-edit:synthetic', query: 'temporary search' }
    commitReferenceRouteState(temporary)
    expect(readReferenceRouteState()).toEqual(temporary)
    expect(readSelectionPreference(REFERENCE_ROUTE_STORAGE_KEY)).toBe(stored)
    expect(parseReferenceRoute('#/reference', stored)).toEqual(standing)
    expect(parseReferenceRoute('#/reference', JSON.stringify(temporary))).toEqual(DEFAULT_REFERENCE_ROUTE_STATE)
  })

  it('keeps the app destination readable when the hash carries reference state', () => {
    window.history.replaceState(null, '', '#/reference?v=1&q=ward')
    expect(parseDestination()).toBe('reference')
  })

  it('preserves the semantic detail and overlay while notifying the controller once', () => {
    const ref = { kind: 'catalog' as const, catalogId: 'pack', catalogRevisionId: 'r1', entityId: 'item' } as EntityRef
    window.history.replaceState({ retained: true }, '', formatAppRoute({
      page: { page: 'reference', view: 'detail', ref },
      overlays: [{ kind: 'search', query: 'planner' }],
      query: { kind: ['item'] },
    }))
    const notified = vi.fn()
    window.addEventListener('crykit:navigation', notified)
    commitReferenceRouteState({ ...DEFAULT_REFERENCE_ROUTE_STATE, query: 'sword', categories: ['Weapon'] }, 'replace')
    window.removeEventListener('crykit:navigation', notified)

    const route = parseAppRoute(window.location.hash)
    expect(route.page).toEqual({ page: 'reference', view: 'detail', ref })
    expect(route.overlays).toEqual([{ kind: 'search', query: 'planner' }])
    expect(parseReferenceRoute(window.location.hash)).toMatchObject({ query: 'sword', categories: ['Weapon'] })
    expect(window.history.state).toMatchObject({ retained: true })
    expect(notified).toHaveBeenCalledTimes(1)
  })

  it('updates inventory filters without replacing its edit and picker route', () => {
    window.history.replaceState(null, '', formatAppRoute({
      page: { page: 'inventory', view: 'edit', positionId: 'position-1' as never },
      overlays: [{ kind: 'definition-picker', fieldKey: 'item-definition', query: 'blade', resultLimit: 100 }],
      query: {},
    }))
    commitInventoryRouteState({ ...DEFAULT_INVENTORY_ROUTE_STATE, filter: 'Owned', sources: ['starter'] })

    const route = parseAppRoute(window.location.hash)
    expect(route.page).toEqual({ page: 'inventory', view: 'edit', positionId: 'position-1' })
    expect(route.query).toEqual({ filter: ['Owned'], source: ['starter'] })
    expect(route.overlays).toEqual([{ kind: 'definition-picker', fieldKey: 'item-definition', query: 'blade', resultLimit: 100 }])
    expect(parseInventoryRoute(window.location.hash)).toMatchObject({ filter: 'Owned', sources: ['starter'] })
  })
})
