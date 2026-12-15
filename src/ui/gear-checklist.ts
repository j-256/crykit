import { summarizeGear } from '../domain/gear'
import type { GearOrder, planGearPurchases, ShoppingItem } from '../domain/gear-shopping'
import type { AcquisitionRoute } from '../domain/item-acquisition'
import { coinAmounts, coinLabel } from '../domain/money'
import type { EntityRef, GearItem } from '../domain/types'
import { gearUsage, needsAttention } from './gear-presentation'

export type ChecklistName = (item: GearItem) => string

export function checklistName(item: GearItem, lookup: (ref: EntityRef) => string | undefined) {
  // A pasted list loses the source links. Keep distinct pins visible and prevent
  // imported names from inserting extra rows or changing the direction of a count
  const names = gearUsage(item, () => undefined).map(({ ref }) => {
    const name = lookup(ref)?.replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]+/gu, ' ').trim()
    return name ? name + (ref.kind === 'personal' ? ' (personal)' : '') : 'Item unavailable'
  })
  return [...new Set(names)].join(' / ') + (names.length > 1 ? ' (multiple versions)' : '')
}

function line(count: number, name: string) {
  return `- [ ] ${count} × ${name}`
}

export function packingList(items: readonly GearItem[], name: ChecklistName, review: boolean) {
  const lines = [review ? 'Gear to review · Required copies' : 'Packing list · All required copies']
  for (const item of items) {
    if (review && !needsAttention(item)) continue
    const row = line(item.required, name(item))
    if (!review) {
      lines.push(row)
      continue
    }
    const counts = summarizeGear([item])
    const reasons = [
      counts.missing && `${counts.missing} missing`,
      counts.protected && `${counts.protected} protected`,
      counts.uncertain && 'Check stock',
    ].filter(Boolean)
    lines.push(row + ' · ' + reasons.join(', '))
  }
  return lines.join('\n')
}

function routeLabel(route: AcquisitionRoute) {
  switch (route.kind) {
    case 'shop': return 'Shop'
    case 'craft': return 'Craft'
    case 'reward': return route.costs.length ? 'Trade' : route.price ? 'Paid reward' : 'Reward'
    case 'chest': return 'Chest'
    case 'drop': return 'Drop'
    case 'steal': return 'Steal'
    case 'start': return 'Starting inventory'
    case 'recovery': return 'Lost & Found'
  }
}

export function otherLeads(entry: ShoppingItem) {
  // A shop explicitly skipped by the player is not an alternative source
  const routes = entry.routes.filter(route => !entry.offers.some(offer => offer === route))
  return routes.map(route => {
    const name = route.station ?? (route.kind === 'chest' ? undefined : route.label)
    return {
      chest: route.chestEntityId, location: route.location,
      caption: [routeLabel(route), name, route.location].filter(Boolean).join(' · '),
      conditional: Boolean(route.conditions.length || route.requirements.length),
    }
  })
}

export function shopName({ label, location }: GearOrder['offer']) {
  return [label, location].filter(Boolean).join(' in ')
}

export function shopConditions(offer: GearOrder['offer']) {
  return offer.conditions.length ? offer.conditions : offer.requirements.map(requirement => `Requires ${requirement.count} × ${requirement.name}`)
}

export function shoppingList(plan: ReturnType<typeof planGearPurchases>, name: ChecklistName, scope: string) {
  const cost = (amount?: number) => amount === undefined ? 'Cost unavailable' : coinLabel(coinAmounts(amount))
  const lines = ['Missing gear', scope]
  if (plan.copies) lines.push('Shop estimate · ' + cost(plan.cost))
  for (const shop of plan.shops) {
    lines.push('', shopName(shop.orders[0]!.offer) + ' · ' + cost(shop.cost))
    for (const { count, item, offer, cost: subtotal } of shop.orders) {
      lines.push([line(count, name(item)), cost(subtotal), ...shopConditions(offer)].join(' · '))
    }
  }
  if (plan.elsewhere.length) {
    lines.push('', 'Outside the shop estimate')
    for (const entry of plan.elsewhere) {
      lines.push(line(entry.count, name(entry.item)))
      for (const { caption, conditional } of otherLeads(entry)) {
        lines.push('  - ' + caption + (conditional ? ' · Conditions apply' : ''))
      }
    }
  }
  return lines.join('\n')
}
