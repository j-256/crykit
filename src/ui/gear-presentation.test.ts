import { describe, expect, it } from 'vitest'
import { testCatalogRef } from '../domain/catalog.test-helpers'
import { addTestBuild, addTestScenario, createTestLocalData, HAND_SLOT, TEST_GAME_SETUP_REVISION_ID, TEST_NOW } from '../domain/test-helpers'
import { activateScenario } from '../domain/scenarios'
import { validateScenario } from '../domain/validation'
import { requirePlaythrough } from '../domain/core'
import type { GearItem, GearStock, InventoryPositionId, SlotId } from '../domain/types'
import { activePartyGear, copyLabel, draftCheckpointChoices, draftGearChoices, gearMembers, gearSupply, gearUsage, needsAttention, usesOtherVersion } from './gear-presentation'

const ref = testCatalogRef('mail')
const positionId = 'inventory-mail' as InventoryPositionId

function item(stock: GearStock): GearItem {
  return { ref, copies: [], required: 3, stock }
}

describe('gear list presentation', () => {
  it('withholds checkpoint stock for unavailable teammates and public copies', () => {
    const data = addTestBuild(createTestLocalData(), 'draft', '', { [HAND_SLOT]: { ref } }, { catalogLock: { [ref.catalogId]: ref.catalogRevisionId } })
    const revision = data.buildRevisions['draft-revision']!
    const slots = data.gameSetups[TEST_GAME_SETUP_REVISION_ID]!.slots
    const team = { slots: [null, revision.id, null, revision.id], member: 1 }
    const choices = draftCheckpointChoices(data, slots, team)!
    expect(choices.assess(revision)).toMatchObject({ required: 2, uncertain: 2 })
    const copy = { ...revision, publicSourceContext: {} as NonNullable<typeof revision.publicSourceContext> }
    expect(choices.assess(copy)).toBeUndefined()
    expect(draftCheckpointChoices({ ...data, buildRevisions: { [revision.id]: copy } }, slots, team)).toBeUndefined()
    expect(draftCheckpointChoices({ ...data, buildRevisions: {} }, slots, team)).toBeUndefined()
    expect(draftCheckpointChoices({ ...data, selectedPlaythroughId: undefined }, slots, team)).toBeUndefined()
  })

  it('does not present partial Team demand as sufficient stock when a teammate is missing', () => {
    const data = addTestBuild(createTestLocalData(), 'draft', '', { [HAND_SLOT]: { ref } }, { catalogLock: { [ref.catalogId]: ref.catalogRevisionId } })
    const id = data.buildRevisions['draft-revision']!.id
    const slots = data.gameSetups[TEST_GAME_SETUP_REVISION_ID]!.slots
    const team = { slots: [id, null, id, null], member: 2 }
    expect(draftGearChoices(data, {}, slots, team)?.assess(HAND_SLOT, ref).required).toBe(2)
    expect(draftGearChoices(data, {}, slots)?.assess(HAND_SLOT, ref).required).toBe(1)
    expect(draftGearChoices({ ...data, buildRevisions: {} }, {}, slots, team)).toBeUndefined()
    expect(draftGearChoices({ ...data, selectedPlaythroughId: undefined }, {}, slots)).toBeUndefined()
  })

  it('uses only the active party check for this Playthrough revision', () => {
    const data = addTestScenario(addTestScenario(createTestLocalData(), {}, 'first'), {}, 'second')
    const playthrough = requirePlaythrough(data)
    const first = validateScenario(data, playthrough.scenarios.first!.id)
    const second = validateScenario(data, playthrough.scenarios.second!.id)
    expect(activePartyGear(data, { first, second })?.scenario.id).toBe('first')
    expect(activePartyGear(data, { second })).toBeUndefined()
    expect(activePartyGear(data, { first: second })).toBeUndefined()
    const changed = activateScenario(data, { scenarioId: second.scenarioId, now: TEST_NOW })
    expect(activePartyGear(changed, { first, second })).toBeUndefined()
    expect(activePartyGear(changed, { second: validateScenario(changed, second.scenarioId) })?.scenario.id).toBe('second')
    expect(activePartyGear(activateScenario(changed, { scenarioId: null, now: TEST_NOW }), { first, second })).toBeUndefined()
  })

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
      { ref, uses: [{ memberId: '1', slotId: left.id, label: 'Member 1 · Left hand + Right hand (shared copy)' }] },
      { ref: newer, uses: [{ memberId: '2', slotId: left.id, label: 'Member 2 · Left hand' }] },
    ])
    const mixed = { ...gear, copies: [{ memberId: '3', slots: [left, { ...right, ref: newer }] }] }
    expect(gearUsage(mixed, () => 'Mira')[1]).toEqual({
      ref: newer, uses: [{ memberId: '3', slotId: right.id, label: 'Mira · Right hand (shared copy)' }],
    })
    expect(gearMembers({ ...gear, copies: [...gear.copies, gear.copies[0]!] }, id => 'Member ' + id)).toBe('Member 1, Member 2')
    expect(usesOtherVersion(gear, ref)).toBe(true)
    expect(usesOtherVersion({ ...gear, copies: [gear.copies[0]!] }, ref)).toBe(false)
  })
})
