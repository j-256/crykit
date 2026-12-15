import type { BuildSelection, SlotId } from './types'

// Imported allocation labels can themselves be slot IDs, so implicit single-slot copies need a separate namespace
export function equipmentAllocationKey(slotId: SlotId, selection: BuildSelection): string {
  return selection.allocationId === undefined ? `slot:${slotId}` : `allocation:${selection.allocationId}`
}
