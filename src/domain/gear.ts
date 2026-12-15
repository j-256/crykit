import { selectedPlaythrough } from './core'
import { logicalEntityKey } from './definitions'
import { equipmentAllocationKey } from './equipment-allocation'
import { quantityBounds } from './inventory'
import type { BuildRevision, EntityRef, GearItem, GearList, GearSlot, GearStock, InventoryPolicy, InventoryPosition, LocalData } from './types'

export interface GearUse extends GearSlot {
  readonly memberId: string
  readonly allocationKey: string
}

function assessStock(required: number, position: InventoryPosition | undefined, includeProtected: boolean): GearStock {
  if (!position || position.possession === 'unknown') return { kind: 'unknown', positionId: position?.id }
  const bounds = quantityBounds(position.quantity)
  // Possession alone proves one copy. Neither a reservation nor an acquisition event increases this bound
  const total = position.possession === 'notOwned' ? 0 : Math.max(1, bounds.lower)
  const exact = position.possession === 'notOwned' || bounds.upper !== undefined
  const heldBack = includeProtected ? 0 : Math.min(total, position.protectedQuantity)
  const available = total - heldBack
  // A low minimum never proves a shortage, including when some of the minimum is protected
  const kind = available >= required ? 'covered' : !exact ? 'minimum' : total >= required ? 'protected' : 'short'
  return { kind, positionId: position.id, available, exact, heldBack }
}

export function gearRequirements(localData: LocalData, uses: readonly GearUse[], policy: InventoryPolicy): readonly GearItem[] {
  if (!uses.length) return []
  const playthrough = policy.enforceStock ? selectedPlaythrough(localData) : undefined
  const positions = new Map(Object.values(playthrough?.inventory ?? {}).map(position => [logicalEntityKey(localData, position.ref), position]))
  const items = new Map<string, { ref: EntityRef; copies: Map<string, { memberId: string; slots: GearSlot[] }> }>()
  for (const { memberId, allocationKey, ...slot } of uses) {
    // Inventory follows the logical item across revisions. Each occupied slot still links to its exact definition
    const key = logicalEntityKey(localData, slot.ref)
    let item = items.get(key)
    if (!item) {
      item = { ref: slot.ref, copies: new Map() }
      items.set(key, item)
    }
    // A checkpoint can appear on multiple members, each of whom needs their own physical copy
    const copyKey = JSON.stringify([memberId, allocationKey])
    const copy = item.copies.get(copyKey) ?? { memberId, slots: [] }
    copy.slots.push(slot)
    item.copies.set(copyKey, copy)
  }
  return [...items].map(([key, { ref, copies }]) => ({
    ref,
    copies: [...copies.values()],
    required: copies.size,
    stock: playthrough ? assessStock(copies.size, positions.get(key), policy.includeProtected) : { kind: 'unchecked' },
  }))
}

// Team slots are indexed by their original position even when earlier slots are empty
export function checkpointGear(localData: LocalData, revisions: readonly (BuildRevision | null)[], includeProtected: boolean): GearList {
  const uses: GearUse[] = []
  let skipped = 0
  revisions.forEach((revision, index) => {
    if (!revision) return
    const setup = localData.gameSetups[revision.gameSetupRevisionId]
    for (const [slotId, selection] of Object.entries(revision.content.equipment)) {
      if (!selection) continue
      const slot = setup?.slots.find(candidate => candidate.id === slotId)
      if (!slot) {
        skipped += 1
        continue
      }
      uses.push({ memberId: String(index), id: slot.id, label: slot.label, ref: selection.ref, allocationKey: equipmentAllocationKey(slot.id, selection) })
    }
  })
  return { items: gearRequirements(localData, uses, { enforceStock: true, includeProtected }), skipped }
}

export function summarizeGear(items: readonly GearItem[]) {
  const counts = { required: 0, confirmed: 0, uncertain: 0, missing: 0, protected: 0, unchecked: 0 }
  for (const { required, stock } of items) {
    counts.required += required
    if (stock.kind === 'unchecked') counts.unchecked += required
    else if (stock.kind === 'unknown') counts.uncertain += required
    else {
      const confirmed = Math.min(required, stock.available)
      counts.confirmed += confirmed
      const remainder = required - confirmed
      if (!stock.exact) counts.uncertain += remainder
      else {
        const reserved = Math.min(remainder, stock.heldBack)
        counts.protected += reserved
        counts.missing += remainder - reserved
      }
    }
  }
  return counts
}
