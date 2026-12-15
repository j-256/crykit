import { describe, expect, it } from 'vitest'
import { BUNDLED_CATALOGS, CURRENT_CATALOG } from '../catalog/bundled'
import { asId } from '../domain/core'
import { baseGameEntityId } from '../domain/entity-identities'
import { CURRENT_PC_GAME_VERSION } from '../domain/gameplay-compatibility'
import { nativeCatalogTarget } from '../domain/native-game'
import { createSampleLocalData } from '../domain/sample-data'
import { HAND_SLOT, TEST_NOW, known, personalRef } from '../domain/test-helpers'
import type { CatalogRef, CatalogRevisionId, EntityRef, GameSetupRevision, GameSetupRevisionId, GearItem, InventoryPositionId } from '../domain/types'
import { gearAcquisitionScope, gearSources, shoppingScope } from './gear-acquisition'

const data = createSampleLocalData(CURRENT_CATALOG, TEST_NOW)
const starter = data.gameSetups[data.planningGameSetupRevisionId!]!
const standard = gearAcquisitionScope([starter])
const ref = (id: number): CatalogRef => ({
  kind: 'catalog', catalogId: CURRENT_CATALOG.id, catalogRevisionId: CURRENT_CATALOG.revisionId,
  entityId: baseGameEntityId('equipment', id),
})
const robe = ref(19)
function gear(first: EntityRef, second?: EntityRef): GearItem {
  const refs = second ? [first, second] : [first]
  return {
    ref: first, required: refs.length,
    copies: refs.map((value, index) => ({ memberId: String(index), slots: [{ id: HAND_SLOT, label: 'Hand', ref: value }] })),
    stock: { kind: 'short', positionId: asId<InventoryPositionId>('position'), exact: true, available: 0, heldBack: 0 },
  }
}

describe('base game acquisition for missing gear', () => {
  it('uses the exact native definition and labels the bundled estimate when platform or mods were never recorded', () => {
    expect(standard).toMatchObject({ mode: { value: 'standard' }, baselineOnly: true })
    const pc = gearAcquisitionScope([{ ...starter, platform: known('macOS'), mods: known([]) }])
    expect(pc).toMatchObject({ mode: { value: 'standard' }, baselineOnly: false })
    expect(gearSources(BUNDLED_CATALOGS, gear(robe), standard).routes).toMatchObject([
      { kind: 'shop', label: 'Nan', location: 'Spawning Meadows', shopEntityId: 13, price: 10 },
    ])
    expect(gearSources(BUNDLED_CATALOGS, gear(ref(157)), pc).routes[0]?.conditions).toContain('Have at least 1 Luxury Pass')
    expect(gearSources(BUNDLED_CATALOGS, gear(ref(2)), pc).routes.map(route => route.kind)).toContain('chest')
    expect(gearSources(BUNDLED_CATALOGS, gear(ref(37)), pc).routes.map(route => route.kind)).toEqual(['drop'])
  })

  it('does not borrow a price from a personal, changed, unavailable or mixed-revision definition', () => {
    const other = { ...robe, catalogRevisionId: asId<CatalogRevisionId>('old') }
    for (const entry of [gear(other), gear(personalRef('robe')), gear(robe, other), gear(robe, personalRef('override'))]) {
      expect(gearSources(BUNDLED_CATALOGS, entry, standard)).toMatchObject({ routes: [], reason: expect.any(String) })
    }
    const altered = { ...CURRENT_CATALOG, entities: { [robe.entityId]: { ...CURRENT_CATALOG.entities[robe.entityId]!, name: 'Different robe' } } }
    expect(gearSources([altered], gear(robe), standard).routes).toEqual([])
    expect(gearSources([], gear(robe), standard).routes).toEqual([])
  })

  it('checks every contributing slot in a mixed Team and ignores an unrelated setup', () => {
    const [first, second] = Object.values(data.buildRevisions)
    const other = { ...starter, id: asId<GameSetupRevisionId>('chaos'), mode: known('Chaos') }
    const mixed = {
      ...data, gameSetups: { ...data.gameSetups, [other.id]: other }, planningGameSetupRevisionId: other.id,
      buildRevisions: { ...data.buildRevisions, [second!.id]: { ...second!, gameSetupRevisionId: other.id } },
    }
    const source = { kind: 'team', id: 'mixed', slots: [first!.id, second!.id], label: 'Mixed Team' } as const
    const covered = { ...gear(robe, robe), stock: { kind: 'unchecked' as const } }
    expect(shoppingScope(mixed, source, [gear(robe), covered]).mode?.value).toBe('standard')
    expect(shoppingScope(mixed, source, [gear(robe, robe)]).mode).toBeUndefined()
  })

  it('keeps a mode-specific identity separate from another item with its name', () => {
    const vanilla = gearAcquisitionScope([{ ...starter, mode: known('Vanilla') }])
    const base = ref(281)
    const target = nativeCatalogTarget(CURRENT_CATALOG, 'equipment', 281, 'Vanilla')!
    expect(target.name).not.toBe(CURRENT_CATALOG.entities[base.entityId]!.name)
    const variant = gear({ ...base, entityId: target.id })
    expect(gearSources(BUNDLED_CATALOGS, variant, standard).routes).toEqual([])
    expect(gearSources(BUNDLED_CATALOGS, gear(base), vanilla).routes).toEqual([])
    expect(gearSources(BUNDLED_CATALOGS, variant, vanilla).routes.length).toBeGreaterThan(0)
    expect(gearSources(BUNDLED_CATALOGS, gear(robe), vanilla).routes[0]?.price).toBe(10)
  })

  it('does not assign base game prices for a different version, enabled mods, unresolved or incompatible modes', () => {
    const cases: Partial<GameSetupRevision>[] = [
      { mode: { state: 'unknown' } }, { mode: known('Randomized') }, { mods: known(['New shops']) },
      { gameVersion: known('1.6.6.0') }, { gameVersion: { state: 'unknown' } },
      { platform: known('Nintendo Switch'), gameVersion: known(CURRENT_PC_GAME_VERSION) },
      { platform: { state: 'conflicting', claims: [] } },
    ]
    for (const setup of [...cases.map(change => [{ ...starter, ...change }]), [starter, { ...starter, mode: known('Chaos') }], [], [undefined]]) {
      const scope = gearAcquisitionScope(setup)
      expect(scope.mode).toBeUndefined()
      expect(scope.reason).toBeTruthy()
      expect(gearSources(BUNDLED_CATALOGS, gear(robe), scope).routes).toEqual([])
    }
  })
})
