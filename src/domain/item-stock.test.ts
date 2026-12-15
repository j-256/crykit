import { describe, expect, it } from 'vitest'
import { asId, requirePlaythrough } from './core'
import { addTestDefinition, createTestLocalData, personalRef, TEST_NOW } from './test-helpers'
import { observeInventory } from './inventory'
import { itemStock, recordItemStock, stockTarget } from './item-stock'
import { testCatalogRef } from './catalog.test-helpers'
import type { CatalogRevisionId, CatalogSnapshot } from './types'

const item = personalRef('blade')
const owned = { possession: 'owned', quantity: { kind: 'exact', value: 2 } } as const

describe('item stock shortcuts', () => {
  it('only opens a known item in the selected Playthrough', () => {
    const data = addTestDefinition(addTestDefinition(createTestLocalData(), 'blade'), 'job', { kind: 'class' })
    expect(stockTarget(data, [], personalRef('job'))).toBeUndefined()
    expect(stockTarget(data, [], testCatalogRef('missing'))).toBeUndefined()
    expect(stockTarget({ ...data, selectedPlaythroughId: undefined }, [], item)).toBeUndefined()
    const target = stockTarget(data, [], item)!
    expect(target.position).toBeUndefined()
    const before = requirePlaythrough(data)
    const next = recordItemStock(data, [], target, { ...owned, wishlist: true })
    expect(itemStock(next, item)).toMatchObject({ ...owned, wishlist: true, ref: item })
    expect(requirePlaythrough(next).inventoryEvents).toEqual(before.inventoryEvents)
    expect(before.inventory).toEqual({})
    expect(() => recordItemStock(next, [], target, owned)).toThrow(/stock changed/)
    expect(() => recordItemStock({ ...next, selectedPlaythroughId: undefined }, [], target, owned)).toThrow(/Playthrough/)
  })

  it('edits a matching position without rebinding its revision, overwriting a newer edit or creating a duplicate', () => {
    const ref = testCatalogRef('item')
    const newer = { ...ref, catalogRevisionId: asId<CatalogRevisionId>('newer') }
    const catalogs: CatalogSnapshot[] = [{
      id: ref.catalogId, revisionId: ref.catalogRevisionId, schemaVersion: 'test', checksum: 'test',
      applicability: { state: 'unknown' }, rights: { state: 'unknown' }, claims: [],
      entities: {
        item: { id: ref.entityId, kind: 'item', name: 'Blade', fields: {}, aliases: [], sources: [] },
      },
    }]
    const data = observeInventory(createTestLocalData(), { ref: newer, ...owned, observedName: 'Old reliable', favorite: true, protectedQuantity: 1, note: 'Keep', now: TEST_NOW })
    const target = stockTarget(data, catalogs, ref)!
    expect(target.position?.ref).toEqual(newer)
    const next = recordItemStock(data, catalogs, target, { possession: 'owned', quantity: { kind: 'atLeast', value: 3 } })
    expect(Object.values(requirePlaythrough(next).inventory)).toMatchObject([{
      ref: newer, quantity: { kind: 'atLeast', value: 3 }, observedName: 'Old reliable', favorite: true, protectedQuantity: 1, note: 'Keep',
    }])
    expect(() => recordItemStock(next, catalogs, target, owned)).toThrow(/stock changed/)
    expect(() => recordItemStock(data, [], target, owned)).toThrow(/item/)
  })
})
