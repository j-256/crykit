import { entityDefinitionKey } from './core'
import { exactGearShortfall, summarizeGear } from './gear'
import type { AcquisitionRoute } from './item-acquisition'
import type { GearItem } from './types'

export const FIND_ELSEWHERE = 'elsewhere'
export type ShopChoice = number | typeof FIND_ELSEWHERE
export type ShopChoices = Readonly<Record<string, ShopChoice>>
export interface GearSources {
  readonly routes: readonly AcquisitionRoute[]
  readonly reason?: string
}

type Offer = AcquisitionRoute & { readonly shopEntityId: number; readonly price: number }
export interface ShoppingItem extends GearSources {
  readonly item: GearItem
  readonly key: string
  readonly count: number
  readonly offers: readonly Offer[]
}

export interface GearOrder extends ShoppingItem {
  readonly offer: Offer
  readonly cost: number
}

function unitOffer(route: AcquisitionRoute, count: number): route is Offer {
  // Only ordinary, single-item shop stock supports multiplication. A paid dialogue
  // reward, a recipe or a recovery can have a coin price without being repeatable
  return route.kind === 'shop' && route.shopEntityId !== undefined && (route.quantity ?? 1) === 1
    && !route.ingredients.length && !route.costs.length && route.price !== undefined && route.price >= 0
    && Number.isSafeInteger(route.price) && Number.isSafeInteger(route.price * count)
}

function priority(left: Offer, right: Offer) {
  const restricted = (offer: Offer) => Number(Boolean(offer.conditions.length || offer.requirements.length))
  return restricted(left) - restricted(right) || left.price - right.price
}

function exactPrice(total: number) {
  return Number.isSafeInteger(total) ? total : undefined
}

function sumCopper(orders: readonly GearOrder[]) {
  return exactPrice(orders.reduce((sum, order) => sum + order.cost, 0))
}

export type GearShop = ReturnType<typeof planGearPurchases>['shops'][number]

export function remainingPurchases(shop: GearShop, totals: ReadonlyMap<string, number>) {
  let copies = 0
  let reserved = 0
  let cost = 0
  const items = new Map<string, { missing: number; cost: number | undefined }>()
  for (const { key, item, offer } of shop.orders) {
    const { stock } = item
    if (stock.kind !== 'short' || !stock.exact) return undefined
    // Totals include equipped and protected copies. Keep the original seller
    // and policy even if fewer items would change the suggested route
    const total = totals.get(key) ?? stock.available + stock.heldBack
    if (!Number.isSafeInteger(total) || total < stock.heldBack) return undefined
    const gap = exactGearShortfall(item.required, total - stock.heldBack, stock.heldBack)
    copies += gap.missing
    reserved += gap.reserved
    const price = gap.missing * offer.price
    cost += price
    items.set(key, { missing: gap.missing, cost: exactPrice(price) })
  }
  return { copies, cost: exactPrice(cost), protected: reserved, items }
}

export function planGearPurchases(items: readonly GearItem[], sources: (item: GearItem) => GearSources, choices: ShopChoices = {}) {
  const elsewhere: ShoppingItem[] = []
  const pending: { entry: ShoppingItem; candidates: readonly Offer[] }[] = []
  const coverage = new Map<number, number>()
  for (const item of items) {
    const { missing: count } = summarizeGear([item])
    if (!count) continue
    const key = entityDefinitionKey(item.ref)
    const result = sources(item)
    const offers = result.routes.filter((route): route is Offer => unitOffer(route, count)).sort(priority)
    const entry = { ...result, item, key, count, offers }
    const choice = choices[key]
    const first = offers[0]
    if (!first || choice === FIND_ELSEWHERE) {
      elsewhere.push(entry)
      continue
    }
    // A selection from browser history can outlive a stock or catalog change
    // Revalidate it against these exact offers and use only their prices
    const selected = offers.find(offer => offer.shopEntityId === choice)
    const candidates = selected ? [selected] : offers.filter(offer => priority(first, offer) === 0)
    for (const id of new Set(candidates.map(offer => offer.shopEntityId))) coverage.set(id, (coverage.get(id) ?? 0) + 1)
    pending.push({ entry, candidates })
  }

  const groups = new Map<number, GearOrder[]>()
  for (const { entry, candidates } of pending) {
    // Break price and access ties by how many distinct items the same marker can supply
    // Source order breaks remaining ties. This groups stops without claiming a shortest route
    const offer = candidates.reduce((best, next) => coverage.get(next.shopEntityId)! > coverage.get(best.shopEntityId)! ? next : best)
    const orders = groups.get(offer.shopEntityId) ?? []
    orders.push({ ...entry, offer, cost: offer.price * entry.count })
    groups.set(offer.shopEntityId, orders)
  }
  const shops = Array.from(groups, ([id, orders]) => ({ id, orders, cost: sumCopper(orders) }))
  const orders = shops.flatMap(shop => shop.orders)
  return { shops, elsewhere, cost: sumCopper(orders), copies: orders.reduce((sum, order) => sum + order.count, 0) }
}
