import { describe, expect, it } from 'vitest'
import { testCatalogRef } from '../domain/catalog.test-helpers'
import type { GearItem, GearStock, InventoryPositionId, SlotId } from '../domain/types'
import { copyLabel, gearSupply, gearUsage, needsAttention } from './gear-presentation'

const ref = testCatalogRef('mail')
const positionId = 'inventory-mail' as InventoryPositionId

function item(stock: GearStock): GearItem {
  return { ref, copies: [], required: 3, stock }
}

describe('gear list presentation', () => {
  it('keeps unchecked and unobserved gear separate from a confirmed shortage', () => {
    const unchecked = item({ kind: 'unchecked' })
    expect(gearSupply(unchecked)).toBeUndefined()
    expect(needsAttention(unchecked)).toBe(false)
    expect(gearSupply(item({ kind: 'unknown' }))).toEqual({ label: 'Check stock', available: 'No record' })
    expect(gearSupply(item({ kind: 'unknown', positionId }))).toEqual({ label: 'Check stock', available: 'Ownership unknown' })
    const minimum = item({ kind: 'minimum', available: 0, exact: false, heldBack: 1, positionId })
    expect(gearSupply(minimum)).toEqual({ label: 'Check count', available: 'None confirmed available' })
    expect(needsAttention(minimum)).toBe(true)
    const covered = item({ kind: 'covered', available: 4, exact: false, heldBack: 1, positionId })
    expect(gearSupply(covered)).toEqual({ label: 'Covered', available: 'At least 4 available' })
    expect(needsAttention(covered)).toBe(false)
    expect(copyLabel(1)).toBe('1 copy')
    expect(copyLabel(3)).toBe('3 copies')
  })

  it('counts only unowned copies as missing when an exact total also includes protected copies', () => {
    const short = item({ kind: 'short', available: 1, exact: true, heldBack: 1, positionId })
    expect(gearSupply(short)).toEqual({ label: '1 missing', available: '1 available' })
    const reserved = item({ kind: 'protected', available: 1, exact: true, heldBack: 3, positionId })
    expect(gearSupply(reserved)).toEqual({ label: '2 protected', available: '1 available' })
  })

  it('lists each source pin and retains both labels for one shared copy', () => {
    const newer = { ...ref, catalogRevisionId: 'later' as typeof ref.catalogRevisionId }
    const left = { id: 'left' as SlotId, label: 'Left hand', ref }
    const right = { id: 'right' as SlotId, label: 'Right hand', ref }
    const gear: GearItem = {
      ref, required: 2, stock: { kind: 'unknown' },
      copies: [
        { memberId: '1', slots: [left, right] },
        { memberId: '2', slots: [{ ...left, ref: newer }] },
      ],
    }
    expect(gearUsage(gear, id => 'Member ' + id)).toEqual([
      { ref, uses: ['Member 1 · Left hand + Right hand (shared copy)'] },
      { ref: newer, uses: ['Member 2 · Left hand'] },
    ])
  })
})
