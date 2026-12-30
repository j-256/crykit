import { describe, expect, it } from 'vitest'
import { NATIVE_SCOPE_UNVERIFIED } from './native-game'

import {
  asId,
  createPersonalDefinition,
  createScenario,
  effectiveScenarioAssignments,
  entityDefinitionKey,
  observeInventory,
  replaceScenarioBuild,
  requirePlaythrough,
  upsertCharacterClassProgress,
  upsertLearnedNode,
  validateScenario,
} from './index'
import {
  HAND_SLOT,
  SECOND_HAND_SLOT,
  TEST_NOW,
  TEST_GAME_SETUP_REVISION_ID,
  addTestBuild,
  addTestCharacter,
  addTestDefinition,
  addTestScenario,
  addTestTeam,
  createTestLocalData,
  known,
  personalRef,
} from './test-helpers'
import type {
  BuildRevisionContent,
  BuildRevisionId,
  CatalogEntity,
  CatalogId,
  CatalogIndex,
  CatalogRevisionId,
  CatalogSnapshot,
  CharacterId,
  EntityId,
  EntityRef,
  InventoryPositionId,
  Knowledge,
  PersonalDefinitionId,
  LocalData,
  ScenarioId,
} from './types'

const scenarioId = asId<ScenarioId>('scenario')

function observe(
  localData: LocalData,
  definition: string,
  quantity: { readonly kind: 'exact' | 'atLeast'; readonly value: number } | { readonly kind: 'unknown' },
  possession: 'owned' | 'notOwned' | 'unknown' = 'owned',
  protectedQuantity = 0,
): LocalData {
  return observeInventory(localData, {
    positionId: asId<InventoryPositionId>(`${definition}-position`),
    ref: personalRef(definition),
    possession,
    quantity,
    protectedQuantity,
    now: TEST_NOW,
  })
}

function assignment(character: string, build: string): Readonly<Record<string, BuildRevisionId>> {
  return { [character]: asId<BuildRevisionId>(`${build}-revision`) }
}

function inHand(item: string) {
  return { [HAND_SLOT]: { ref: personalRef(item) } }
}

function equipCharacter(
  localData: LocalData,
  equipment: BuildRevisionContent['equipment'],
  options?: Partial<Pick<BuildRevisionContent, 'primaryClass' | 'passives'>>,
): LocalData {
  const built = addTestBuild(localData, 'build', 'character', equipment, options)
  return addTestScenario(built, assignment('character', 'build'))
}

function recordedParty(
  localData: LocalData,
  label: string,
  baseline: Readonly<Record<string, BuildRevisionId>>,
  assignments?: Readonly<Record<string, BuildRevisionId>>,
): LocalData {
  const team = addTestTeam(localData, Object.keys(baseline))
  return createScenario(team.localData, {
    id: scenarioId,
    label,
    memberIds: team.memberIds,
    baseline: {
      kind: 'recordedParty',
      playthroughRevision: requirePlaythrough(team.localData).revision,
      assignments: baseline,
    },
    ...(assignments && { assignments }),
    gameSetupRevisionId: TEST_GAME_SETUP_REVISION_ID,
    now: TEST_NOW,
  })
}

function withCatalogLock(localData: LocalData, revision = 'revision-a'): LocalData {
  const gameSetup = localData.gameSetups[TEST_GAME_SETUP_REVISION_ID]!
  return {
    ...localData,
    gameSetups: {
      ...localData.gameSetups,
      [TEST_GAME_SETUP_REVISION_ID]: {
        ...gameSetup,
        catalogLock: { catalog: asId<CatalogRevisionId>(revision) },
      },
    },
  }
}

function catalogSnapshot(revision: string, applicability: CatalogSnapshot['applicability']): CatalogSnapshot {
  return {
    id: asId<CatalogId>('catalog'),
    revisionId: asId<CatalogRevisionId>(revision),
    schemaVersion: 'test',
    checksum: `checksum-${revision}`,
    importedAt: TEST_NOW,
    applicability,
    rights: known('test fixture'),
    entities: {},
    claims: [],
  }
}

describe('scenario stock semantics', () => {
  it('does not reserve stock for alternative library builds', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'item')
    localData = observe(localData, 'item', { kind: 'exact', value: 1 })
    localData = addTestBuild(localData, 'first-build', 'character', inHand('item'))
    localData = addTestBuild(localData, 'second-build', 'character', inHand('item'))
    localData = addTestScenario(localData, assignment('character', 'first-build'))

    expect(validateScenario(localData, scenarioId).dimensions.inventory.status).toBe('valid')
  })

  for (const { name, quantity, status } of [
    { name: 'reports one confirmed copy assigned to two simultaneous characters', quantity: { kind: 'exact', value: 1 }, status: 'invalid' },
    { name: 'confirms sufficiency when an at-least bound covers demand', quantity: { kind: 'atLeast', value: 2 }, status: 'valid' },
    { name: 'keeps supply undetermined when demand exceeds only the known lower bound', quantity: { kind: 'atLeast', value: 1 }, status: 'undetermined' },
  ] as const) {
    it(name, () => {
      let localData = addTestCharacter(createTestLocalData(), 'first-character')
      localData = addTestCharacter(localData, 'second-character')
      localData = addTestDefinition(localData, 'item')
      localData = observe(localData, 'item', quantity)
      localData = addTestBuild(localData, 'first-build', 'first-character', inHand('item'))
      localData = addTestBuild(localData, 'second-build', 'second-character', inHand('item'))
      localData = addTestScenario(localData, {
        ...assignment('first-character', 'first-build'),
        ...assignment('second-character', 'second-build'),
      })

      const report = validateScenario(localData, scenarioId)
      expect(report.dimensions.inventory.status).toBe(status)
      expect(report.issues.some(issue => issue.code === 'STOCK_SHORTAGE')).toBe(status === 'invalid')
    })
  }

  it('replaces a recorded baseline assignment instead of layering the override', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'item')
    localData = observe(localData, 'item', { kind: 'exact', value: 1 })
    localData = addTestBuild(localData, 'recorded-build', 'character', inHand('item'))
    localData = addTestBuild(localData, 'replacement-build', 'character', inHand('item'))
    localData = recordedParty(localData, 'Replacement', assignment('character', 'recorded-build'), assignment('character', 'replacement-build'))

    expect(effectiveScenarioAssignments(requirePlaythrough(localData).scenarios.scenario!)).toEqual({
      character: { kind: 'build', revisionId: 'replacement-build-revision' },
    })
    expect(validateScenario(localData, scenarioId).dimensions.inventory.status).toBe('valid')
  })

  it('can explicitly remove a baseline character assignment', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'item')
    localData = addTestBuild(localData, 'recorded-build', 'character', inHand('item'))
    localData = recordedParty(localData, 'Removal', assignment('character', 'recorded-build'))
    localData = replaceScenarioBuild(localData, {
      scenarioId,
      characterId: asId<CharacterId>('character'),
      buildRevisionId: null,
      now: TEST_NOW,
    })

    expect(effectiveScenarioAssignments(requirePlaythrough(localData).scenarios.scenario!)).toEqual({})
  })

  it('does not turn unknown current possession into a hard shortage', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'item')
    localData = observe(localData, 'item', { kind: 'unknown' }, 'unknown')
    localData = equipCharacter(localData, inHand('item'))

    const report = validateScenario(localData, scenarioId)
    expect(report.dimensions.inventory.status).toBe('undetermined')
    expect(report.issues.some((issue) => issue.code === 'STOCK_SHORTAGE')).toBe(false)
  })

  it('does not enforce stock when the scenario disables stock checks', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'item')
    localData = addTestBuild(localData, 'build', 'character', inHand('item'))
    const team = addTestTeam(localData, ['character'])
    localData = team.localData
    localData = createScenario(localData, {
      id: scenarioId,
      label: 'Informational scenario',
      memberIds: team.memberIds,
      assignments: assignment('character', 'build'),
      gameSetupRevisionId: TEST_GAME_SETUP_REVISION_ID,
      inventoryPolicy: { enforceStock: false, includeProtected: false },
      now: TEST_NOW,
    })

    const report = validateScenario(localData, scenarioId)
    expect(report.dimensions.inventory.status).toBe('notApplicable')
    expect(report.gear.items).toMatchObject([{ required: 1, stock: { kind: 'unchecked' } }])
    expect(report.issues.some((entry) => entry.code.startsWith('STOCK_'))).toBe(false)
  })

  it('does not manufacture stock from a protected quantity', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'item')
    localData = observe(localData, 'item', { kind: 'atLeast', value: 1 }, 'owned', 2)
    localData = equipCharacter(localData, inHand('item'))

    expect(requirePlaythrough(localData).inventory['item-position']?.quantity).toEqual({ kind: 'atLeast', value: 1 })
    expect(validateScenario(localData, scenarioId).dimensions.inventory.status).toBe('undetermined')
  })

  it('retains unchanged recorded-party members when another assignment is replaced', () => {
    let localData = addTestCharacter(createTestLocalData(), 'first-character')
    localData = addTestCharacter(localData, 'second-character')
    localData = addTestDefinition(localData, 'first-item')
    localData = addTestDefinition(localData, 'second-item')
    localData = addTestBuild(localData, 'first-recorded', 'first-character', inHand('first-item'))
    localData = addTestBuild(localData, 'first-replacement', 'first-character', {})
    localData = addTestBuild(localData, 'second-recorded', 'second-character', inHand('second-item'))
    localData = recordedParty(localData, 'Partial replacement', {
      ...assignment('first-character', 'first-recorded'),
      ...assignment('second-character', 'second-recorded'),
    }, assignment('first-character', 'first-replacement'))

    expect(effectiveScenarioAssignments(requirePlaythrough(localData).scenarios.scenario!)).toEqual({
      'first-character': { kind: 'build', revisionId: 'first-replacement-revision' },
      'second-character': { kind: 'build', revisionId: 'second-recorded-revision' },
    })
  })
})

describe('PP bounds and character readiness', () => {
  it('uses an unlocked class as a character-local permission source', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'class', { kind: 'class', grants: known(['special-use']) })
    localData = addTestDefinition(localData, 'requiring-item', {
      requirements: known([{ kind: 'permission', permission: 'special-use' }]),
    })
    localData = upsertCharacterClassProgress(localData, {
      characterId: asId<CharacterId>('character'),
      classRef: personalRef('class'),
      unlocked: known(true),
      now: TEST_NOW,
    })
    localData = observe(localData, 'requiring-item', { kind: 'exact', value: 1 })
    localData = equipCharacter(localData, inHand('requiring-item'), { primaryClass: personalRef('class') })

    const report = validateScenario(localData, scenarioId)
    expect(report.issues.some((entry) => entry.code.startsWith('REQUIRED_PERMISSION'))).toBe(false)
    expect(report.issues.some((entry) => entry.code === 'UNSUPPORTED_PERMISSION_CYCLE')).toBe(false)
  })

  it('does not bootstrap a permission from a class with unresolved requirements', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'class', {
      kind: 'class',
      requirements: { state: 'unknown' },
      grants: known(['special-use']),
    })
    localData = addTestDefinition(localData, 'invalid-grant', {
      slotKinds: known([SECOND_HAND_SLOT]),
      grants: known(['special-use']),
    })
    localData = addTestDefinition(localData, 'requiring-item', {
      requirements: known([{ kind: 'permission', permission: 'special-use' }]),
    })
    localData = upsertCharacterClassProgress(localData, {
      characterId: asId<CharacterId>('character'),
      classRef: personalRef('class'),
      unlocked: known(true),
      now: TEST_NOW,
    })
    localData = observe(localData, 'invalid-grant', { kind: 'exact', value: 1 })
    localData = observe(localData, 'requiring-item', { kind: 'exact', value: 1 })
    localData = equipCharacter(localData, {
      [HAND_SLOT]: { ref: personalRef('invalid-grant') },
      [SECOND_HAND_SLOT]: { ref: personalRef('requiring-item') },
    }, { primaryClass: personalRef('class') })

    const report = validateScenario(localData, scenarioId)
    expect(report.issues.some((entry) => entry.code === 'PERMISSION_GRANT_UNKNOWN' && entry.status === 'undetermined')).toBe(true)
    expect(report.issues.some((entry) => entry.code === 'REQUIRED_PERMISSION_SOURCE_INVALID')).toBe(false)
  })

  it('rejects a non-class definition used as a class selection', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'item')
    localData = equipCharacter(localData, {}, {
      primaryClass: personalRef('item'),
    })

    const report = validateScenario(localData, scenarioId)
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'CLASS_ENTITY_KIND_INVALID' }))
    expect(report.dimensions.characterReadiness.status).toBe('invalid')
  })

  function passiveReport(knownCost: number, nonnegativeCosts: Knowledge<boolean>) {
    let localData = addTestCharacter(createTestLocalData(nonnegativeCosts, known(5)), 'character')
    localData = addTestDefinition(localData, 'known-passive', { kind: 'passive', ppCost: known(knownCost) })
    localData = addTestDefinition(localData, 'unknown-passive', { kind: 'passive', ppCost: { state: 'unknown' } })
    const passives = ['known-passive', 'unknown-passive'].map(item => ({ ref: personalRef(item) }))
    for (const { ref } of passives) {
      localData = upsertLearnedNode(localData, {
        characterId: asId<CharacterId>('character'),
        ref,
        kind: 'passive',
        learned: known(true),
        now: TEST_NOW,
      })
    }
    return validateScenario(equipCharacter(localData, {}, { passives }), scenarioId)
  }

  it('proves PP invalidity from an over-cap subtotal only under a nonnegative-cost rule', () => {
    const report = passiveReport(6, known(true))
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'PP_LIMIT_EXCEEDED', inputs: { limit: 5, knownSubtotal: 6 } }))
  })

  it('keeps PP unresolved when an unknown cost could exceed the remaining budget', () => {
    const report = passiveReport(4, known(true))
    expect(report.dimensions.passives.status).toBe('undetermined')
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'PP_COST_UNKNOWN' }))
  })

  it('does not prove an over-cap subtotal when unknown costs may be negative', () => {
    const report = passiveReport(6, { state: 'unknown' })
    expect(report.issues).not.toContainEqual(expect.objectContaining({ code: 'PP_LIMIT_EXCEEDED' }))
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'PP_COST_UNKNOWN' }))
  })
})

describe('slot, allocation, and permission checks', () => {
  it('treats missing slot and permission fields as unknown rather than unrestricted', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = createPersonalDefinition(localData, {
      id: asId<PersonalDefinitionId>('item'),
      kind: 'item',
      name: 'Incomplete item',
      now: TEST_NOW,
    })
    localData = observe(localData, 'item', { kind: 'exact', value: 1 })
    localData = equipCharacter(localData, inHand('item'))

    const report = validateScenario(localData, scenarioId)
    expect(report.dimensions.equipment.status).toBe('undetermined')
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'ENTITY_SLOT_UNKNOWN' }))
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'PERMISSION_REQUIREMENTS_UNKNOWN' }))
  })

  it('keeps conflicting handedness unresolved', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'item', {
      slotKinds: {
        state: 'conflicting',
        claims: [
          { value: [HAND_SLOT], sources: [{ sourceId: 'one' }] },
          { value: [SECOND_HAND_SLOT], sources: [{ sourceId: 'two' }] },
        ],
      },
    })
    localData = observe(localData, 'item', { kind: 'exact', value: 1 })
    localData = equipCharacter(localData, inHand('item'))

    expect(validateScenario(localData, scenarioId).issues).toContainEqual(expect.objectContaining({ code: 'ENTITY_SLOT_UNKNOWN' }))
  })

  it('uses one copy for a shared allocation group', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'shared-item')
    localData = observe(localData, 'shared-item', { kind: 'exact', value: 1 })
    localData = equipCharacter(localData, {
      [HAND_SLOT]: { ref: personalRef('shared-item'), allocationId: 'same-copy' },
      [SECOND_HAND_SLOT]: { ref: personalRef('shared-item'), allocationId: 'same-copy' },
    })

    expect(validateScenario(localData, scenarioId).dimensions.inventory.status).toBe('valid')
  })

  it('rejects an allocation ID reused for different definitions', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'first-item')
    localData = addTestDefinition(localData, 'second-item')
    localData = observe(localData, 'first-item', { kind: 'exact', value: 1 })
    localData = observe(localData, 'second-item', { kind: 'exact', value: 1 })
    localData = equipCharacter(localData, {
      [HAND_SLOT]: { ref: personalRef('first-item'), allocationId: 'reused' },
      [SECOND_HAND_SLOT]: { ref: personalRef('second-item'), allocationId: 'reused' },
    })

    expect(validateScenario(localData, scenarioId).issues).toContainEqual(expect.objectContaining({ code: 'ALLOCATION_GROUP_MIXED_REFERENCES' }))
  })

  it('does not let a selection grant its own required permission', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'self-enabling-item', {
      requirements: known([{ kind: 'permission', permission: 'special-use' }]),
      grants: known(['special-use']),
    })
    localData = observe(localData, 'self-enabling-item', { kind: 'exact', value: 1 })
    localData = equipCharacter(localData, inHand('self-enabling-item'))

    expect(validateScenario(localData, scenarioId).issues).toContainEqual(expect.objectContaining({ code: 'UNSUPPORTED_PERMISSION_CYCLE' }))
  })

  it('does not share equipment permissions across characters', () => {
    let localData = addTestCharacter(createTestLocalData(), 'granting-character')
    localData = addTestCharacter(localData, 'requiring-character')
    localData = addTestDefinition(localData, 'granting-item', { grants: known(['special-use']) })
    localData = addTestDefinition(localData, 'requiring-item', {
      requirements: known([{ kind: 'permission', permission: 'special-use' }]),
    })
    localData = observe(localData, 'granting-item', { kind: 'exact', value: 1 })
    localData = observe(localData, 'requiring-item', { kind: 'exact', value: 1 })
    localData = addTestBuild(localData, 'granting-build', 'granting-character', inHand('granting-item'))
    localData = addTestBuild(localData, 'requiring-build', 'requiring-character', inHand('requiring-item'))
    localData = addTestScenario(localData, {
      ...assignment('granting-character', 'granting-build'),
      ...assignment('requiring-character', 'requiring-build'),
    })

    expect(validateScenario(localData, scenarioId).issues).toContainEqual(expect.objectContaining({ code: 'REQUIRED_PERMISSION_MISSING' }))
  })

  it('does not use a mechanically invalid selection as a permission source', () => {
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestDefinition(localData, 'invalid-grant', {
      slotKinds: known([SECOND_HAND_SLOT]),
      grants: known(['special-use']),
    })
    localData = addTestDefinition(localData, 'requiring-item', {
      requirements: known([{ kind: 'permission', permission: 'special-use' }]),
    })
    localData = observe(localData, 'invalid-grant', { kind: 'exact', value: 1 })
    localData = observe(localData, 'requiring-item', { kind: 'exact', value: 1 })
    localData = equipCharacter(localData, {
      [HAND_SLOT]: { ref: personalRef('invalid-grant') },
      [SECOND_HAND_SLOT]: { ref: personalRef('requiring-item') },
    })

    expect(validateScenario(localData, scenarioId).issues).toContainEqual(expect.objectContaining({ code: 'REQUIRED_PERMISSION_SOURCE_INVALID' }))
  })

  for (const { name, missing, code } of [
    { name: 'does not let two selected requirements validate each other circularly', missing: false, code: 'REQUIRED_SELECTION_CYCLE' },
    { name: 'keeps a definitely missing requirement invalid beside an unresolved cycle', missing: true, code: 'REQUIRED_SELECTION_MISSING' },
  ]) {
    it(name, () => {
      let localData = addTestCharacter(createTestLocalData(), 'character')
      localData = addTestDefinition(localData, 'first-item')
      localData = addTestDefinition(localData, 'second-item')
      const selected = (item: string) => ({ kind: 'selected' as const, ref: personalRef(item) })
      const requirements = [selected('second-item')]
      if (missing) requirements.unshift(selected('missing-item'))
      // Install the circular references only after both definitions exist
      localData = {
        ...localData,
        personalDefinitions: {
          ...localData.personalDefinitions,
          'first-item': { ...localData.personalDefinitions['first-item']!, requirements: known(requirements) },
          'second-item': { ...localData.personalDefinitions['second-item']!, requirements: known([selected('first-item')]) },
        },
      }
      localData = observe(localData, 'first-item', { kind: 'exact', value: 1 })
      localData = observe(localData, 'second-item', { kind: 'exact', value: 1 })
      localData = equipCharacter(localData, {
        [HAND_SLOT]: { ref: personalRef('first-item') },
        [SECOND_HAND_SLOT]: { ref: personalRef('second-item') },
      })

      const report = validateScenario(localData, scenarioId)
      expect(report.issues).toContainEqual(expect.objectContaining({ code }))
      if (missing) expect(report.dimensions.equipment.status).toBe('invalid')
    })
  }
})

describe('catalog revision identity', () => {
  function catalogRef(revision: string): EntityRef {
    return {
      kind: 'catalog',
      catalogId: asId<CatalogId>('catalog'),
      catalogRevisionId: asId<CatalogRevisionId>(revision),
      entityId: asId<EntityId>('stable-item'),
    }
  }

  function catalogEntity(name: string): CatalogEntity {
    return {
      id: asId<EntityId>('stable-item'),
      kind: 'item',
      name,
      aliases: [],
      fields: {},
      slotKinds: known([HAND_SLOT]),
      requirements: known([]),
      grants: known([]),
      sources: [],
    }
  }

  function pinnedInventory() {
    const oldRef = catalogRef('old')
    const newRef = catalogRef('new')
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = observeInventory(localData, {
      positionId: asId<InventoryPositionId>('position'),
      ref: newRef,
      possession: 'owned',
      quantity: { kind: 'exact', value: 1 },
      now: TEST_NOW,
    })
    localData = addTestBuild(localData, 'build', 'character', {
      [HAND_SLOT]: { ref: oldRef },
    }, { catalogLock: { catalog: asId<CatalogRevisionId>('old') } })
    return { localData, oldRef, newRef }
  }

  it('matches current stock to an old pinned build by stable catalog entity identity', () => {
    const { localData, oldRef } = pinnedInventory()
    const team = addTestTeam(localData, ['character'])
    const pinned = createScenario(team.localData, {
      id: scenarioId,
      label: 'Pinned',
      memberIds: team.memberIds,
      assignments: assignment('character', 'build'),
      gameSetupRevisionId: TEST_GAME_SETUP_REVISION_ID,
      now: TEST_NOW,
    })
    const catalogs: CatalogIndex = {
      snapshots: {},
      entitiesByRef: { [entityDefinitionKey(oldRef)]: catalogEntity('Old definition') },
    }

    expect(validateScenario(pinned, scenarioId, catalogs).dimensions.inventory.status).toBe('valid')
  })

  it('does not substitute a same-identity newer definition for a missing pinned revision', () => {
    const { localData, newRef } = pinnedInventory()
    const pinned = addTestScenario(localData, assignment('character', 'build'))
    const catalogs: CatalogIndex = {
      snapshots: {},
      entitiesByRef: { [entityDefinitionKey(newRef)]: catalogEntity('Replacement with same name') },
    }
    const report = validateScenario(pinned, scenarioId, catalogs)

    expect(report.issues.some((issue) => issue.code === 'DEFINITION_UNAVAILABLE')).toBe(true)
    expect(report.dimensions.inventory.status).toBe('valid')
  })

  it('rejects a catalog selection outside its build revision lock', () => {
    const lockedRef = catalogRef('revision-a')
    const selectedRef = catalogRef('revision-b')
    let localData = withCatalogLock(createTestLocalData())
    localData = addTestCharacter(localData, 'character')
    localData = observeInventory(localData, {
      positionId: asId<InventoryPositionId>('position'),
      ref: selectedRef,
      possession: 'owned',
      quantity: { kind: 'exact', value: 1 },
      now: TEST_NOW,
    })
    localData = equipCharacter(localData, {
      [HAND_SLOT]: { ref: lockedRef },
    })
    const revision = localData.buildRevisions['build-revision']!
    localData = {
      ...localData,
      buildRevisions: {
        ...localData.buildRevisions,
        'build-revision': {
          ...revision,
          content: { ...revision.content, equipment: { [HAND_SLOT]: { ref: selectedRef } } },
        },
      },
    }
    const catalogs: CatalogIndex = {
      snapshots: { locked: catalogSnapshot('revision-a', known('test')) },
      entitiesByRef: { [entityDefinitionKey(selectedRef)]: catalogEntity('Wrong revision') },
    }

    const report = validateScenario(localData, scenarioId, catalogs)
    expect(report.issues.some((entry) => entry.code === 'CATALOG_REFERENCE_REVISION_MISMATCH')).toBe(true)
    expect(report.dimensions.gameSetupCertainty.status).toBe('invalid')
  })
})

describe('scenario revision locks', () => {
  it('rejects a scenario lock that differs from its gameSetup even when its build agrees', () => {
    const lock = { catalog: asId<CatalogRevisionId>('arbitrary') }
    let localData = addTestCharacter(createTestLocalData(), 'character')
    localData = addTestBuild(localData, 'build', 'character', {}, { catalogLock: lock })
    const team = addTestTeam(localData, ['character'])
    localData = team.localData
    localData = createScenario(localData, {
      id: scenarioId,
      label: 'Mismatched lock',
      memberIds: team.memberIds,
      assignments: assignment('character', 'build'),
      gameSetupRevisionId: TEST_GAME_SETUP_REVISION_ID,
      catalogLock: lock,
      now: TEST_NOW,
    })

    expect(validateScenario(localData, scenarioId).issues).toContainEqual(expect.objectContaining({ code: 'SCENARIO_CATALOG_LOCK_MISMATCH' }))
  })

  it('reports a missing pinned catalog snapshot even for an all-personal build', () => {
    let localData = withCatalogLock(createTestLocalData())
    localData = addTestCharacter(localData, 'character')
    localData = equipCharacter(localData, {})

    expect(validateScenario(localData, scenarioId).issues).toContainEqual(expect.objectContaining({ code: 'CATALOG_SNAPSHOT_UNAVAILABLE' }))
  })

  it.each([
    [{ state: 'unknown' } as const, 'CATALOG_APPLICABILITY_UNKNOWN', 'undetermined'],
    [{ state: 'notApplicable', reason: 'different platform' } as const, 'CATALOG_NOT_APPLICABLE', 'invalid'],
  ])('uses pinned catalog applicability in gameSetup certainty', (applicability, code, status) => {
    let localData = withCatalogLock(createTestLocalData())
    const team = addTestTeam(localData)
    localData = team.localData
    localData = createScenario(localData, {
      id: scenarioId,
      label: 'Catalog applicability',
      memberIds: team.memberIds,
      gameSetupRevisionId: TEST_GAME_SETUP_REVISION_ID,
      now: TEST_NOW,
    })
    const catalogs: CatalogIndex = {
      snapshots: { snapshot: catalogSnapshot('revision-a', applicability) },
      entitiesByRef: {},
    }

    const report = validateScenario(localData, scenarioId, catalogs)
    expect(report.issues.some((entry) => entry.code === code)).toBe(true)
    expect(report.dimensions.gameSetupCertainty.status).toBe(status)
  })

  it.each([
    ['Windows', '1.6.9', false],
    ['Windows', '1.6.6', false],
    ['Nintendo Switch', '1.6.6', false],
    ['Nintendo Switch', '1.6.9', true],
    ['PC', '1.6.9', false],
    ['Nintendo Switch', '1.7.0.1', true],
    ['Linux', '1.7.0.1', false],
  ])('retains native version scope uncertainty for %s %s', (platform, gameVersion, uncertain) => {
    let localData = withCatalogLock(createTestLocalData())
    const setup = localData.gameSetups[TEST_GAME_SETUP_REVISION_ID]!
    localData = { ...localData, gameSetups: { ...localData.gameSetups, [setup.id]: { ...setup, platform: known(platform), gameVersion: known(gameVersion) } } }
    const team = addTestTeam(localData)
    localData = createScenario(team.localData, { id: asId<ScenarioId>('native-scope'), label: 'Native scope', memberIds: team.memberIds, gameSetupRevisionId: setup.id, now: TEST_NOW })
    const catalog = { ...catalogSnapshot('revision-a', known('Windows native data')), legacy: { nativeSource: { platform: 'Windows', gameVersion: '1.6.9' } } }
    const report = validateScenario(localData, asId<ScenarioId>('native-scope'), { snapshots: { snapshot: catalog }, entitiesByRef: {} })
    expect(report.issues.some(issue => issue.code === NATIVE_SCOPE_UNVERIFIED)).toBe(uncertain)
    if (uncertain) {
      expect(report.dimensions.gameSetupCertainty.status).toBe('undetermined')
      expect(report.issues.find(issue => issue.code === NATIVE_SCOPE_UNVERIFIED)?.message).toContain(`${platform} ${gameVersion}`)
    }
  })

  it('rejects future baseline revisions in commands and validation', () => {
    let localData = createTestLocalData()
    const team = addTestTeam(localData)
    localData = team.localData
    expect(() => createScenario(localData, {
      id: asId<ScenarioId>('future'),
      label: 'Future baseline',
      memberIds: team.memberIds,
      baseline: { kind: 'recordedParty', playthroughRevision: requirePlaythrough(localData).revision + 1, assignments: {} },
      gameSetupRevisionId: TEST_GAME_SETUP_REVISION_ID,
      now: TEST_NOW,
    })).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }))

    localData = createScenario(localData, {
      id: scenarioId,
      label: 'Valid baseline',
      memberIds: team.memberIds,
      baseline: { kind: 'recordedParty', playthroughRevision: requirePlaythrough(localData).revision, assignments: {} },
      gameSetupRevisionId: TEST_GAME_SETUP_REVISION_ID,
      now: TEST_NOW,
    })
    const scenario = requirePlaythrough(localData).scenarios.scenario!
    const playthrough = requirePlaythrough(localData)
    localData = {
      ...localData,
      playthroughs: {
        ...localData.playthroughs,
        [playthrough.id]: {
          ...playthrough,
          scenarios: {
            ...playthrough.scenarios,
            scenario: {
              ...scenario,
              baseline: { kind: 'recordedParty', playthroughRevision: playthrough.revision + 1, assignments: {} },
            },
          },
        },
      },
    }

    expect(validateScenario(localData, scenarioId).issues).toContainEqual(expect.objectContaining({ code: 'SCENARIO_BASELINE_REVISION_INVALID' }))
  })
})
