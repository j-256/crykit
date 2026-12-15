import { describe, expect, it } from 'vitest'
import { asId } from './core'
import { testCatalogRef } from './catalog.test-helpers'
import { observeInventory, recordInventoryEvent } from './inventory'
import { addTestBuild, addTestDefinition, addTestScenario, createTestLocalData, HAND_SLOT, personalRef, SECOND_HAND_SLOT, TEST_NOW } from './test-helpers'
import type { BuildRevisionId, CatalogRevisionId, LocalData, ScenarioId } from './types'
import { validateScenario } from './validation'
import { checkpointChoiceStock, checkpointGear, gearChoiceStock, summarizeGear } from './gear'

const item = personalRef('item')
const scenarioId = asId<ScenarioId>('scenario')
const buildId = asId<BuildRevisionId>('shared-revision')

function sharedGear() {
  const data = addTestDefinition(addTestDefinition(createTestLocalData(), 'item'), 'skill', { kind: 'passive' })
  const bothHands = { ref: item, allocationId: 'both-hands' }
  return addTestBuild(data, 'shared', '', { [HAND_SLOT]: bothHands, [SECOND_HAND_SLOT]: bothHands }, { passives: [{ ref: personalRef('skill') }] })
}

function twice(data: LocalData, includeProtected = false) {
  const revision = data.buildRevisions[buildId]!
  return checkpointGear(data, [revision, null, revision, null], includeProtected)
}

describe('stock when replacing a Team checkpoint', () => {
  it('releases the replaced member, retains other copies and applies the shared setup', () => {
    const data = observeInventory(sharedGear(), { ref: item, possession: 'owned', quantity: { kind: 'exact', value: 2 }, protectedQuantity: 1, now: TEST_NOW })
    const before = structuredClone(data)
    const revision = data.buildRevisions[buildId]!
    const slots = data.gameSetups[revision.gameSetupRevisionId]!.slots
    const both = revision.content.equipment
    const assess = checkpointChoiceStock(data, [both, null, both, null], slots, 2)!
    expect(assess({})).toMatchObject({ required: 1, confirmed: 1, skipped: 0 })
    expect(assess(both)).toEqual({ ...summarizeGear(twice(data).items), skipped: 0 })
    expect(assess({ [HAND_SLOT]: { ref: item }, [SECOND_HAND_SLOT]: { ref: item } })).toMatchObject({
      required: 3, confirmed: 1, protected: 1, missing: 1, uncertain: 0, skipped: 0,
    })
    expect(assess({ [HAND_SLOT]: { ref: testCatalogRef('unknown') } })).toMatchObject({ required: 2, uncertain: 1, missing: 0 })
    expect(checkpointChoiceStock(data, [both, null], [slots[0]!], 1)!(both)).toMatchObject({ required: 2, confirmed: 1, protected: 1, skipped: 2 })
    expect(checkpointChoiceStock(data, [both, null], [], 0)!(both)).toMatchObject({ required: 0, skipped: 2 })
    expect(checkpointChoiceStock({ ...data, selectedPlaythroughId: undefined }, [null], slots, 0)).toBeUndefined()
    expect(checkpointChoiceStock(data, [null], slots, 1)).toBeUndefined()
    expect(data).toEqual(before)
  })
})

describe('stock in a draft equipment picker', () => {
  it('counts every other member including repeated checkpoints and releases only a genuinely replaced copy', () => {
    const original = sharedGear()
    const revision = original.buildRevisions[buildId]!
    const slots = original.gameSetups[revision.gameSetupRevisionId]!.slots
    const both = revision.content.equipment
    const data = observeInventory(original, { ref: item, possession: 'owned', quantity: { kind: 'exact', value: 2 }, now: TEST_NOW })
    const before = structuredClone(data)
    const choice = gearChoiceStock(data, [both, null, both, {}], slots, 2)!
    expect(choice(HAND_SLOT, item)).toMatchObject({ required: 2, stock: { kind: 'covered', available: 2 } })
    expect(choice(HAND_SLOT, testCatalogRef('other'))).toEqual({ required: 1, stock: { kind: 'unknown', positionId: undefined } })
    expect(gearChoiceStock(data, [both, null, both, {}], slots, 3)!(HAND_SLOT, item)).toMatchObject({ required: 3, stock: { kind: 'short' } })
    expect(gearChoiceStock(data, [both, null], slots, 1)).toBeUndefined()
    expect(gearChoiceStock({ ...data, selectedPlaythroughId: undefined }, [both], slots, 0)).toBeUndefined()
    expect(data).toEqual(before)
  })

  it('treats another pin as a separate selection only when a peer retains the old copy', () => {
    const first = testCatalogRef('blade')
    const next = { ...first, catalogRevisionId: asId<CatalogRevisionId>('next') }
    const data = observeInventory(sharedGear(), { ref: next, possession: 'owned', quantity: { kind: 'atLeast', value: 2 }, protectedQuantity: 1, now: TEST_NOW })
    const base = data.buildRevisions[buildId]!
    const slots = data.gameSetups[base.gameSetupRevisionId]!.slots
    const left = { ref: first, allocationId: 'pair' }
    const shared = { [HAND_SLOT]: left, [SECOND_HAND_SLOT]: left }
    const choice = gearChoiceStock(data, [shared], slots, 0)!
    expect(choice(HAND_SLOT, first)).toMatchObject({ required: 1, stock: { kind: 'covered', available: 1, exact: false } })
    const replacement = { [HAND_SLOT]: { ref: next }, [SECOND_HAND_SLOT]: { ref: first } }
    const saved = checkpointGear(data, [{ ...base, content: { ...base.content, equipment: replacement } }], false).items[0]!
    expect(choice(HAND_SLOT, next)).toEqual({ required: saved.required, stock: saved.stock })
    expect(choice(HAND_SLOT, next)).toMatchObject({ required: 2, stock: { kind: 'minimum' } })
    expect(gearChoiceStock(data, [shared], slots.filter(slot => slot.id === HAND_SLOT), 0)!(HAND_SLOT, next)).toMatchObject({ required: 1 })
    const protectedData = observeInventory(data, { ref: first, possession: 'owned', quantity: { kind: 'exact', value: 2 }, protectedQuantity: 1, now: TEST_NOW })
    expect(gearChoiceStock(protectedData, [replacement], slots, 0)!(HAND_SLOT, first).stock.kind).toBe('protected')
  })
})

describe('equipment for a single plan', () => {
  it('counts each member, keeps the slots for one shared copy together and skips passives', () => {
    const data = sharedGear()
    const before = structuredClone(data)
    const gear = twice(data)
    expect(gear.items).toHaveLength(1)
    expect(gear.items[0]).toMatchObject({ ref: item, required: 2, stock: { kind: 'unknown' } })
    expect(gear.items[0]!.copies.map(copy => [copy.memberId, copy.slots.map(slot => slot.label)])).toEqual([
      ['0', ['Hand', 'Second hand']], ['2', ['Hand', 'Second hand']],
    ])
    expect(data).toEqual(before)
    expect(summarizeGear(gear.items)).toEqual({ required: 2, confirmed: 0, uncertain: 2, missing: 0, protected: 0, unchecked: 0 })
  })

  it('preserves the exact source per use when inventory spans catalog revisions', () => {
    const old = testCatalogRef('blade')
    const newer = { ...old, catalogRevisionId: asId<CatalogRevisionId>('new') }
    let data = observeInventory(createTestLocalData(), { ref: newer, possession: 'owned', quantity: { kind: 'exact', value: 1 }, now: TEST_NOW })
    data = addTestBuild(data, 'old', '', { [HAND_SLOT]: { ref: old } }, { catalogLock: { [old.catalogId]: old.catalogRevisionId } })
    data = addTestBuild(data, 'new', '', { [HAND_SLOT]: { ref: newer } }, { catalogLock: { [newer.catalogId]: newer.catalogRevisionId } })
    const gear = checkpointGear(data, [data.buildRevisions['old-revision']!, data.buildRevisions['new-revision']!], false)
    expect(gear.items).toHaveLength(1)
    expect(gear.items[0]!.copies.flatMap(copy => copy.slots.map(slot => slot.ref))).toEqual([old, newer])
    expect(gear.items[0]!.stock).toMatchObject({ kind: 'short', available: 1, exact: true })
  })

  it('keeps a lower bound uncertain and does not turn an acquisition or a protected quantity into possession', () => {
    const event = recordInventoryEvent(sharedGear(), { ref: item, kind: 'acquired', quantity: { state: 'known', value: 3 }, now: TEST_NOW })
    expect(twice(event).items[0]!.stock.kind).toBe('unknown')
    const unknown = observeInventory(event, { ref: item, possession: 'unknown', quantity: { kind: 'unknown' }, protectedQuantity: 3, now: TEST_NOW })
    expect(twice(unknown, true).items[0]!.stock.kind).toBe('unknown')
    const minimum = observeInventory(unknown, { ref: item, possession: 'owned', quantity: { kind: 'atLeast', value: 2 }, protectedQuantity: 1, now: TEST_NOW })
    expect(twice(minimum).items[0]!.stock).toMatchObject({ kind: 'minimum', available: 1, exact: false })
    expect(summarizeGear(twice(minimum).items)).toMatchObject({ confirmed: 1, uncertain: 1, missing: 0, protected: 0 })
    expect(twice(minimum, true).items[0]!.stock).toMatchObject({ kind: 'covered', available: 2, exact: false })
  })

  it('separates missing copies from those held back and agrees with party validation', () => {
    const party = addTestScenario(sharedGear(), { one: buildId, two: buildId })
    const enough = observeInventory(party, { ref: item, possession: 'owned', quantity: { kind: 'exact', value: 2 }, protectedQuantity: 1, now: TEST_NOW })
    const report = validateScenario(enough, scenarioId)
    expect(report.gear.items[0]!.copies.map(copy => copy.memberId)).toEqual(['one', 'two'])
    expect(report.gear.items[0]!.stock).toMatchObject({ kind: 'protected', available: 1 })
    expect(report.dimensions.inventory.issues).toMatchObject([{ code: 'PROTECTED_STOCK_CONFLICT', inputs: { demand: 2, available: 1 } }])
    expect(summarizeGear(twice(enough).items)).toMatchObject({ confirmed: 1, protected: 1, missing: 0 })
    expect(summarizeGear(twice(enough, true).items)).toMatchObject({ confirmed: 2, protected: 0, missing: 0 })
    const short = observeInventory(enough, { ref: item, possession: 'owned', quantity: { kind: 'exact', value: 1 }, now: TEST_NOW })
    expect(summarizeGear(twice(short).items)).toMatchObject({ confirmed: 0, protected: 1, missing: 1 })
    expect(validateScenario(short, scenarioId).dimensions.inventory.issues).toMatchObject([{ code: 'STOCK_SHORTAGE', inputs: { demand: 2, available: 0 } }])
  })

  it('keeps the list available without a selected Playthrough and flags unrecognized slots', () => {
    const data = sharedGear()
    const revision = data.buildRevisions[buildId]!
    const content = { ...revision.content, equipment: { ...revision.content.equipment, removed: { ref: item } } }
    const gear = checkpointGear({ ...data, selectedPlaythroughId: undefined }, [{ ...revision, content }], true)
    expect(gear.skipped).toBe(1)
    expect(gear.items[0]!.stock.kind).toBe('unchecked')
    expect(summarizeGear(gear.items)).toMatchObject({ required: 1, confirmed: 0, unchecked: 1 })
  })

  it.each([SECOND_HAND_SLOT, `slot:${SECOND_HAND_SLOT}`])('does not treat an allocation named %s as sharing an ungrouped slot', allocationId => {
    const data = addTestBuild(addTestDefinition(createTestLocalData(), 'item'), 'shared', '', {
      [HAND_SLOT]: { ref: item, allocationId }, [SECOND_HAND_SLOT]: { ref: item },
    })
    const party = addTestScenario(data, { one: buildId })
    expect(validateScenario(party, scenarioId).gear.items[0]!.required).toBe(2)
    expect(twice(data).items[0]!.required).toBe(4)
  })
})
