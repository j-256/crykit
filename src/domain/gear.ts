import { entityDefinitionKey, selectedPlaythrough } from './core'
import { logicalEntityKey } from './definitions'
import { equipmentAllocationKey } from './equipment-allocation'
import { quantityBounds } from './inventory'
import type { BuildRevision, BuildRevisionContent, EntityRef, GearItem, GearList, GearSlot, GearStock, InventoryPolicy, InventoryPosition, LocalData, SlotDefinition, SlotId } from './types'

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

function stockIndex(localData: LocalData) {
  const playthrough = selectedPlaythrough(localData)
  return playthrough && new Map(Object.values(playthrough.inventory).map(position => [logicalEntityKey(localData, position.ref), position]))
}

function gearCopies(localData: LocalData, uses: readonly GearUse[]) {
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
  return items
}

export function gearRequirements(localData: LocalData, uses: readonly GearUse[], policy: InventoryPolicy): readonly GearItem[] {
  if (!uses.length) return []
  const positions = policy.enforceStock ? stockIndex(localData) : undefined
  return assessUses(localData, uses, positions, policy.includeProtected)
}

function assessUses(localData: LocalData, uses: readonly GearUse[], positions: ReturnType<typeof stockIndex>, includeProtected: boolean): readonly GearItem[] {
  return [...gearCopies(localData, uses)].map(([key, { ref, copies }]) => ({
    ref,
    copies: [...copies.values()],
    required: copies.size,
    stock: positions ? assessStock(copies.size, positions.get(key), includeProtected) : { kind: 'unchecked' },
  }))
}

interface Loadout {
  readonly equipment: BuildRevisionContent['equipment']
  readonly slots: readonly SlotDefinition[]
}

function gearUses(loadouts: readonly (Loadout | null)[]) {
  const uses: GearUse[] = []
  let skipped = 0
  // Preserve original member positions even when earlier Team slots are empty
  loadouts.forEach((loadout, index) => {
    if (!loadout) return
    for (const [slotId, selection] of Object.entries(loadout.equipment)) {
      if (!selection) continue
      const slot = loadout.slots.find(candidate => candidate.id === slotId)
      if (!slot) {
        skipped += 1
        continue
      }
      uses.push({ memberId: String(index), id: slot.id, label: slot.label, ref: selection.ref, allocationKey: equipmentAllocationKey(slot.id, selection) })
    }
  })
  return { uses, skipped }
}

export function checkpointGear(localData: LocalData, revisions: readonly (BuildRevision | null)[], includeProtected: boolean): GearList {
  const { uses, skipped } = gearUses(revisions.map(revision => revision && {
    equipment: revision.content.equipment, slots: localData.gameSetups[revision.gameSetupRevisionId]?.slots ?? [],
  }))
  return { items: gearRequirements(localData, uses, { enforceStock: true, includeProtected }), skipped }
}

export type GearDemand = Pick<GearItem, 'required' | 'stock'>
export type CheckpointStock = ReturnType<typeof summarizeGear> & { readonly skipped: number }

export function checkpointChoiceStock(localData: LocalData, equipment: readonly (Loadout['equipment'] | null)[], slots: readonly SlotDefinition[], member: number) {
  const positions = stockIndex(localData)
  if (!positions || equipment[member] === undefined) return undefined
  // A Team applies its own shared slots to every checkpoint, even if the
  // source Build uses another setup. Only this occurrence is being replaced
  const peers = equipment.map(content => content && { equipment: content, slots })
  return (candidate: Loadout['equipment']): CheckpointStock => {
    const { uses, skipped } = gearUses(peers.map((peer, index) => index === member ? { equipment: candidate, slots } : peer))
    return { ...summarizeGear(assessUses(localData, uses, positions, false)), skipped }
  }
}

// Index this draft once per loadout change. Search and sorting can check every
// candidate without rebuilding the party or walking inventory for each result
export function gearChoiceStock(localData: LocalData, equipment: readonly (Loadout['equipment'] | null)[], slots: readonly SlotDefinition[], member: number) {
  const positions = stockIndex(localData)
  if (!positions || !equipment[member]) return undefined
  const { uses } = gearUses(equipment.map(content => content && { equipment: content, slots }))
  const items = gearCopies(localData, uses)
  const current = new Map<SlotId, { key: string; ref: EntityRef; shared: boolean }>()
  for (const [key, { copies }] of items) {
    for (const copy of copies.values()) {
      if (copy.memberId !== String(member)) continue
      for (const slot of copy.slots) current.set(slot.id, { key, ref: slot.ref, shared: copy.slots.length > 1 })
    }
  }
  return (slot: SlotId, ref: EntityRef): GearDemand => {
    const key = logicalEntityKey(localData, ref)
    const previous = current.get(slot)
    // Picking the same pin is a no-op. A replacement detaches the edited slot,
    // so a shared peer still needs its copy even for another pin of the same item
    const keepsCopy = previous?.key === key && (!previous.shared || entityDefinitionKey(previous.ref) === entityDefinitionKey(ref))
    const required = (items.get(key)?.copies.size ?? 0) + (keepsCopy ? 0 : 1)
    return { required, stock: assessStock(required, positions.get(key), false) }
  }
}

// Reserved copies can still be used by changing policy. Only the rest
// of an exact shortfall belongs on a shopping list
export function exactGearShortfall(required: number, available: number, heldBack: number) {
  const remainder = Math.max(0, required - available)
  const reserved = Math.min(remainder, heldBack)
  return { reserved, missing: remainder - reserved }
}

export function summarizeGear(items: readonly GearDemand[]) {
  const counts = { required: 0, confirmed: 0, uncertain: 0, missing: 0, protected: 0, unchecked: 0 }
  for (const { required, stock } of items) {
    counts.required += required
    if (stock.kind === 'unchecked') counts.unchecked += required
    else if (stock.kind === 'unknown') counts.uncertain += required
    else {
      const confirmed = Math.min(required, stock.available)
      counts.confirmed += confirmed
      if (!stock.exact) counts.uncertain += required - confirmed
      else {
        const { reserved, missing } = exactGearShortfall(required, stock.available, stock.heldBack)
        counts.protected += reserved
        counts.missing += missing
      }
    }
  }
  return counts
}
