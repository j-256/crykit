import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { testCatalogRef } from '../domain/catalog.test-helpers'
import { addTestBuild, createTestLocalData, HAND_SLOT } from '../domain/test-helpers'
import type { BuildRevisionId, CatalogRef, CatalogSnapshot, LocalData, TeamId } from '../domain/types'
import { GearCheck } from './GearCheck'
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

function Harness({ data, catalogs }: { data: LocalData; catalogs: CatalogSnapshot[] }) {
  const navigation = useNavigationController()
  controller = navigation
  return <NavigationProvider controller={navigation}><GearCheck source={{ kind: 'team', id: 'test', slots, label: 'Test Team' }} localData={data} catalogs={catalogs}/></NavigationProvider>
}

async function open(data: LocalData, catalogs = [catalog(older), catalog(newer)]) {
  await act(async () => root.render(<StrictMode><Harness data={data} catalogs={catalogs}/></StrictMode>))
  await act(async () => container.querySelector<HTMLButtonElement>('.gear-toggle')!.click())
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
})

describe('gear source selection', () => {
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
  })

  it('lists gear and source links without assuming a Playthrough exists', async () => {
    await open({ ...fixture(), selectedPlaythroughId: undefined })
    expect(container.textContent).toContain('Select a Playthrough to check stock.')
    expect(container.querySelectorAll('.gear-row a')).toHaveLength(2)
    expect(container.querySelector('.gear-row button, .gear-totals')).toBeNull()
  })
})
