import { entityDefinitionKey } from '../domain/core'
import { summarizeGear } from '../domain/gear'
import type { EntityRef, GearItem } from '../domain/types'

export function copyLabel(count: number) {
  return `${count} ${count === 1 ? 'copy' : 'copies'}`
}

export function needsAttention({ stock }: GearItem) {
  return stock.kind !== 'covered' && stock.kind !== 'unchecked'
}

export function gearSupply(item: GearItem) {
  const { stock } = item
  if (stock.kind === 'unchecked') return undefined
  if (stock.kind === 'unknown') return {
    label: 'Check stock',
    available: stock.positionId ? 'Ownership unknown' : 'No record',
  }
  const available = stock.exact ? `${stock.available} available`
    : stock.available ? `At least ${stock.available} available` : 'None confirmed available'
  if (stock.kind === 'covered') return { label: 'Covered', available }
  if (stock.kind === 'minimum') return { label: 'Check count', available }

  // One exact shortfall can contain both missing and reserved copies. Only the missing ones need to be found
  const { missing, protected: reserved } = summarizeGear([item])
  return { label: missing ? `${missing} missing` : `${reserved} protected`, available }
}

export function gearUsage(item: GearItem, memberName: (memberId: string) => string | undefined) {
  const groups = new Map<string, { ref: EntityRef; uses: string[] }>()
  for (const { memberId, slots } of item.copies) {
    // A shared copy may join slots from different pins. Each exact source needs its own Reference link
    const sources = new Map(slots.map(slot => [entityDefinitionKey(slot.ref), slot.ref]))
    for (const [key, ref] of sources) {
      const group = groups.get(key) ?? { ref, uses: [] }
      const positions = slots.filter(slot => entityDefinitionKey(slot.ref) === key).map(slot => slot.label)
      const use = [memberName(memberId), positions.join(' + ')].filter(Boolean).join(' · ')
      group.uses.push(slots.length > 1 ? use + ' (shared copy)' : use)
      groups.set(key, group)
    }
  }
  return [...groups.values()]
}
