import { describe, expect, it } from 'vitest'
import { testCatalogRef } from '../domain/catalog.test-helpers'
import { asId } from '../domain/core'
import { planGearPurchases } from '../domain/gear-shopping'
import { HAND_SLOT, personalRef } from '../domain/test-helpers'
import type { EntityRef, GearItem, GearStock, InventoryPositionId } from '../domain/types'
import { checklistName, packingList, shoppingList } from './gear-checklist'

const ref = testCatalogRef('robe')
const positionId = asId<InventoryPositionId>('private-position')
const short = { kind: 'short', positionId, exact: true, available: 0, heldBack: 1 } as const

function item(stock: GearStock, refs: readonly EntityRef[] = [ref, ref]): GearItem {
  return {
    ref: refs[0]!, required: refs.length, stock,
    copies: refs.map(pin => ({ memberId: 'private-id', slots: [{ id: HAND_SLOT, label: 'Private slot', ref: pin }] })),
  }
}

describe('plain text gear checklists', () => {
  it('keeps names on one line, preserves Unicode and marks missing or mixed sources', () => {
    const first = personalRef('a')
    const next = personalRef('b')
    const mixed = item(short, [first, first, next])
    const hostile = '羽🪽\r\n- [ ] Fake\titem\u2028\u2029\u202e\ud800'
    expect(checklistName(mixed, pin => pin === first ? hostile : undefined)).toBe('羽🪽 - [ ] Fake item (personal) / Item unavailable (multiple versions)')
    expect(checklistName(mixed, () => 'Repeat')).toBe('Repeat (personal) (multiple versions)')
    expect(checklistName(item(short), () => '  ')).toBe('Item unavailable')
  })

  it('separates packing quantities, missing, protected and uncertain stock without copying slot or member fields', () => {
    const items = [item(short), item({ kind: 'minimum', positionId, exact: false, available: 1, heldBack: 0 }), item({ kind: 'unchecked' })]
    const name = (entry: GearItem) => ['Robe', 'Wand', 'Boots'][items.indexOf(entry)]!
    expect(packingList(items, name, false)).toBe('Packing list · All required copies\n- [ ] 2 × Robe\n- [ ] 2 × Wand\n- [ ] 2 × Boots')
    expect(packingList(items, name, true)).toBe('Gear to review · Required copies\n- [ ] 2 × Robe · 1 missing, 1 protected\n- [ ] 2 × Wand · Check stock')
  })

  it('includes access requirements and only confirmed missing copies in each shop subtotal', () => {
    const orders = planGearPurchases([item(short), item({ kind: 'unknown' })], () => ({ routes: [{
      kind: 'shop', label: 'Merchant', location: 'Town', price: 130, shopEntityId: 1, conditions: [], requirements: [{ name: 'Pass', count: 1 }],
      ingredients: [], costs: [], evidence: 'Private source path',
    }] }))
    expect(shoppingList(orders, () => 'Robe', 'Standard')).toBe([
      'Missing gear', 'Standard', 'Shop estimate · 1 silver, 30 copper', '', 'Merchant in Town · 1 silver, 30 copper',
      '- [ ] 1 × Robe · 1 silver, 30 copper · Requires 1 × Pass',
    ].join('\n'))
  })
})
