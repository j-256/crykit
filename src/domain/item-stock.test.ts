import { describe, expect, it } from 'vitest'
import { asId, requirePlaythrough } from './core'
import { addTestDefinition, createTestLocalData, personalRef, TEST_NOW } from './test-helpers'
import { observeInventory } from './inventory'
import { itemStock, recordItemCounts, recordItemStock, stockTarget } from './item-stock'
import { testCatalogRef } from './catalog.test-helpers'
import type { CatalogRevisionId, CatalogSnapshot } from './types'

const item = personalRef('blade')
const owned = { possession: 'owned', quantity: { kind: 'exact', value: 2 } } as const

describe('count gear', () => {
  const shield = personalRef('shield')
  const base = addTestDefinition(addTestDefinition(createTestLocalData(), 'blade'), 'shield')
  const data = observeInventory(base, {
    ref: item, ...owned, observedName: 'Trusted blade', favorite: true, wishlist: true, note: 'Keep',
    observedAt: TEST_NOW, protectedQuantity: 1, now: TEST_NOW,
  })
  const before = requirePlaythrough(data)
  const blade = stockTarget(data, [], item)!
  const missing = stockTarget(data, [], shield)!

  it('publishes new and changed exact counts together without replacing observation details or history', () => {
    const next = recordItemCounts(data, [], [{ target: blade, count: 3 }, { target: missing, count: 0 }])
    const saved = requirePlaythrough(next)
    expect(next.revision).toBe(data.revision + 1)
    expect(saved.revision).toBe(before.revision + 1)
    expect(itemStock(next, item)).toEqual({
      ...blade.position, quantity: { kind: 'exact', value: 3 }, revision: blade.position!.revision + 1, updatedAt: next.updatedAt,
    })
    const none = itemStock(next, shield)!
    expect(none).toMatchObject({ possession: 'notOwned', quantity: { kind: 'exact', value: 0 }, updatedAt: next.updatedAt })
    expect(next.changes.at(-1)).toMatchObject({
      command: 'inventory.count', changedPaths: [blade.position!.id, none.id].map(id => `playthroughs.${before.id}.inventory.${id}`),
    })
    expect(saved.inventoryEvents).toBe(before.inventoryEvents)
    expect(saved.characters).toBe(before.characters)
    expect(saved.scenarios).toBe(before.scenarios)
    expect(data.playthroughs[before.id]).toBe(before)
    expect(itemStock(data, shield)).toBeUndefined()
  })

  it('skips unchanged exact counts but confirms a matching minimum', () => {
    expect(recordItemCounts(data, [], [])).toBe(data)
    expect(recordItemCounts(data, [], [{ target: blade, count: 2 }])).toBe(data)
    const minimum = observeInventory(data, { ref: item, possession: 'owned', quantity: { kind: 'atLeast', value: 2 } })
    const next = recordItemCounts(minimum, [], [{ target: stockTarget(minimum, [], item)!, count: 2 }])
    expect(itemStock(next, item)?.quantity).toEqual(owned.quantity)
  })

  it('rejects stale, repeated, unsafe or below-reserve counts without publishing earlier rows', () => {
    const edited = recordItemStock(data, [], blade, { ...owned, note: 'New note' })
    const first = { target: missing, count: 1 }
    expect(() => recordItemCounts(edited, [], [first, { target: blade, count: 3 }])).toThrow(/stock changed/)
    expect(() => recordItemCounts(data, [], [first, first])).toThrow(/once/)
    for (const count of [0, -1, 2.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => recordItemCounts(data, [], [first, { target: blade, count }])).toThrow(
        count === 0 ? /cannot protect copies/ : /nonnegative integer/,
      )
    }
    expect(() => recordItemCounts({ ...data, selectedPlaythroughId: undefined }, [], [first])).toThrow(/Select a playthrough before changing tracked records/)
    expect(itemStock(edited, shield)).toBeUndefined()
    expect(itemStock(data, shield)).toBeUndefined()
    expect(itemStock(data, item)).toEqual(blade.position)
  })
})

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
    const counted = recordItemCounts(data, catalogs, [{ target, count: 4 }])
    expect(itemStock(counted, ref)).toMatchObject({ ref: newer, observedName: 'Old reliable', quantity: { kind: 'exact', value: 4 } })
    expect(() => recordItemCounts(data, [], [{ target, count: 4 }])).toThrow(/stock changed/)
    const next = recordItemStock(data, catalogs, target, { possession: 'owned', quantity: { kind: 'atLeast', value: 3 } })
    expect(Object.values(requirePlaythrough(next).inventory)).toMatchObject([{
      ref: newer, quantity: { kind: 'atLeast', value: 3 }, observedName: 'Old reliable', favorite: true, protectedQuantity: 1, note: 'Keep',
    }])
    expect(() => recordItemStock(next, catalogs, target, owned)).toThrow(/stock changed/)
    expect(() => recordItemStock(data, [], target, owned)).toThrow(/item/)
  })
})
