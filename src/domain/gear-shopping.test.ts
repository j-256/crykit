import { describe, expect, it } from 'vitest'
import { entityDefinitionKey, asId } from './core'
import { planGearPurchases } from './gear-shopping'
import type { AcquisitionRoute } from './item-acquisition'
import { personalRef } from './test-helpers'
import type { GearItem, GearStock, InventoryPositionId } from './types'

const positionId = asId<InventoryPositionId>('position')
const short = { kind: 'short', positionId, available: 0, exact: true, heldBack: 0 } as const
function item(id: string, required = 1, stock: GearStock = short): GearItem {
  return { ref: personalRef(id), required, stock, copies: [] }
}

function seller(shopEntityId: number, price: number, changes: Partial<AcquisitionRoute> = {}): AcquisitionRoute {
  return {
    kind: 'shop', shopEntityId, label: 'Merchant', price, evidence: 'Synthetic',
    ingredients: [], costs: [], conditions: [], requirements: [], ...changes,
  }
}
const robes = item('robe', 3)
const ring = item('ring')
const robeKey = entityDefinitionKey(robes.ref)

describe('purchases for missing gear', () => {
  it('excludes unverified, covered and reserved copies before looking up prices', () => {
    const gear = [
      item('unrecorded', 2, { kind: 'unknown' }),
      item('unchecked', 3, { kind: 'unchecked' }),
      item('minimum', 4, { ...short, kind: 'minimum', exact: false, available: 1 }),
      item('enough', 1, { ...short, kind: 'covered', available: 1 }),
      item('protected', 1, { ...short, kind: 'protected', heldBack: 1 }),
      item('needed', 5, { ...short, available: 1, heldBack: 2 }),
    ]
    const lookedUp: GearItem[] = []
    const plan = planGearPurchases(gear, entry => {
      lookedUp.push(entry)
      return { routes: [seller(0, 123)] }
    })
    expect(lookedUp).toEqual([gear[5]])
    expect(plan).toMatchObject({ cost: 246, copies: 2, elsewhere: [], shops: [{ id: 0, cost: 246, orders: [{ count: 2, cost: 246 }] }] })
  })

  it('groups equally priced options at the same marker without counting an alternative twice', () => {
    const offers = (entry: GearItem) => ({ routes: entry === robes ? [seller(1, 10), seller(2, 10)] : [seller(2, 50)] })
    const plan = planGearPurchases([robes, ring], offers)
    expect(plan.cost).toBe(80)
    expect(plan.shops).toMatchObject([{ id: 2, orders: [{ count: 3 }, { count: 1 }] }])
    expect(planGearPurchases([robes, ring], offers, { [robeKey]: 1 }).shops).toMatchObject([{ id: 1, cost: 30 }, { id: 2, cost: 50 }])
    expect(planGearPurchases([robes, ring], offers, { [robeKey]: 99 })).toEqual(plan)
    const skipped = planGearPurchases([robes, ring], offers, { [robeKey]: 'elsewhere' })
    expect(skipped).toMatchObject({ cost: 50, copies: 1, elsewhere: [{ count: 3, item: robes }] })
    expect(skipped.elsewhere[0]!.offers).toHaveLength(2)
  })

  it('prefers listings without access checks, then price, while preserving conditions on explicit choices', () => {
    const pass = { name: 'Pass', count: 1 }
    const conditional = seller(0, 2, { conditions: ['Finish trial'] })
    const resolve = () => ({ routes: [conditional, seller(1, 1, { requirements: [pass] }), seller(2, 30), seller(3, 20)] })
    const result = planGearPurchases([robes], resolve)
    expect(result.shops).toMatchObject([{ id: 3, cost: 60 }])
    const choice = planGearPurchases([robes], resolve, { [robeKey]: 0 })
    expect(choice.shops).toMatchObject([{ id: 0, orders: [{ offer: conditional, cost: 6 }] }])
    expect(planGearPurchases([robes], () => ({ routes: [conditional] })).cost).toBe(6)
  })

  it('keeps bundles, grants, recovery, trades and incomplete or unsafe prices out of coin estimates', () => {
    const herb = { name: 'Herb', count: 2 }
    const routes = [
      seller(1, 2, { quantity: 4 }), seller(2, 3, { kind: 'reward' }), seller(3, 1, { kind: 'recovery' }),
      seller(4, 5, { costs: [herb] }), seller(5, 4, { ingredients: [herb] }), seller(6, 7, { price: undefined }),
      seller(7, -1), seller(8, 1.5), seller(9, Number.MAX_SAFE_INTEGER), seller(10, 5, { shopEntityId: undefined }),
    ]
    const result = planGearPurchases([robes], () => ({ routes }))
    expect(result).toMatchObject({ cost: 0, copies: 0, shops: [], elsewhere: [{ item: robes, count: 3, routes, offers: [] }] })
    expect(planGearPurchases([robes], () => ({ routes: [seller(1, 0)] }))).toMatchObject({ cost: 0, copies: 3 })
    const large = planGearPurchases([ring, item('second')], () => ({ routes: [seller(1, Number.MAX_SAFE_INTEGER)] }))
    expect(large.shops[0]!.cost).toBeUndefined()
    expect(large.cost).toBeUndefined()
  })
})
