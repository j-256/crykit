import { SUGGESTED_BUILD_SLOTS } from './build-planning'
import { createBuild, saveBuildRevision } from './builds'
import { captureCharacter, createCharacter, upsertCharacterClassProgress } from './characters'
import { asId, createId, DomainError } from './core'
import { observeInventory } from './inventory'
import { addGameSetupRevision, createBlankLocalData, createPlaythrough, DEFAULT_GAME_DIFFICULTY, DEFAULT_GAME_VERSION, updateGameSetupRevision } from './local-data'
import { createScenario } from './scenarios'
import { saveTeam } from './teams'
import type { BuildId, BuildRevisionId, CatalogEntityKind, CatalogRef, CatalogSnapshot, CharacterId, EntityId, EntityRef, GameSetupRevision, GameSetupRevisionId, LocalData, SourceRef, Timestamp } from './types'

export const LEGACY_STARTER_SETUP_LABEL = 'Sample starter Game Setup'
export const LEGACY_STARTER_VERSION = '1.6.6'
export const STARTER_SETUP_LABEL = 'Starter Game Setup'
const SAMPLE_CHECKPOINT_NAME = 'Starter loadout'
const SAMPLE_NOTE = 'Sample data for exploring CryKit. Replace it with your own observations.'
const SAMPLE_SOURCE: SourceRef = { sourceId: 'sample-starter-team', locator: 'Built-in sample playthrough', applicability: SAMPLE_NOTE }
const SAMPLE_LEVEL = 1
const SAMPLE_MEMBERS = [
  {
    name: 'Rowan',
    classId: 'base:job:0',
    equipment: { 'plan-main-hand': 'base:equipment:0', 'plan-off-hand': 'base:equipment:44', 'plan-body': 'base:equipment:18' },
  },
  {
    name: 'Mira',
    classId: 'base:job:4',
    equipment: { 'plan-main-hand': 'base:equipment:5', 'plan-body': 'base:equipment:19' },
  },
  {
    name: 'Tavi',
    classId: 'base:job:2',
    equipment: { 'plan-main-hand': 'base:equipment:3', 'plan-body': 'base:equipment:17' },
  },
  {
    name: 'Sol',
    classId: 'base:job:3',
    equipment: { 'plan-main-hand': 'base:equipment:16', 'plan-body': 'base:equipment:19' },
  },
] as const

function sampleRef(catalog: CatalogSnapshot, id: string, kind: CatalogEntityKind): CatalogRef {
  if (catalog.entities[id]?.kind !== kind) {
    throw new DomainError('INVALID_INPUT', `The sample team requires the bundled ${kind} definition: ${id}`)
  }
  return { kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: id as EntityId }
}

export function isLegacyStarterSetup(data: LocalData, setup?: GameSetupRevision): boolean {
  if (!setup || setup.revision !== 1 || setup.platform.state !== 'unknown'
    || setup.gameVersion.state !== 'known' || setup.gameVersion.value !== LEGACY_STARTER_VERSION
    || ![STARTER_SETUP_LABEL, LEGACY_STARTER_SETUP_LABEL].includes(setup.label)) return false

  // The built-in sample pins this immutable revision at creation; a similarly named user preset has its own ID
  const sampleCheckpoint = Object.values(data.buildRevisions).some(revision => revision.gameSetupRevisionId === setup.id
    && revision.createdAt === setup.createdAt && revision.revision === 1 && revision.note === SAMPLE_CHECKPOINT_NAME
    && revision.content.contextAssumptions.includes(SAMPLE_NOTE) && data.builds[revision.buildId]?.tags.includes('sample'))
  if (sampleCheckpoint) return true
  return Object.values(data.playthroughs).some(playthrough => Object.values(playthrough.characters).some(character =>
    Object.values(character.snapshots).some(snapshot => snapshot.gameSetupRevisionId === setup.id && snapshot.recordedAt === setup.createdAt
      && snapshot.note === SAMPLE_NOTE && snapshot.sources.some(source => source.sourceId === SAMPLE_SOURCE.sourceId))))
}

export function pendingStarterUpgrades(data: LocalData): GameSetupRevision[] {
  const setups = Object.values(data.gameSetups)
  return setups.filter(starter => isLegacyStarterSetup(data, starter)
    && !setups.some(setup => setup.gameSetupId === starter.gameSetupId && setup.revision > starter.revision))
}

export function upgradeStarterSetup(data: LocalData): LocalData {
  let result = data
  for (const starter of pendingStarterUpgrades(data)) {
    // The constructor UUID identifies the same successor on every device, including after a backup restore
    const id = asId<GameSetupRevisionId>(starter.id.replace(/^gameSetupRevision_/, 'starterRules_'))
    if (result.gameSetups[id]) continue
    result = updateGameSetupRevision(result, { sourceRevisionId: starter.id, id, gameVersion: { state: 'known', value: DEFAULT_GAME_VERSION }, activate: data.planningGameSetupRevisionId === starter.id })
  }
  return result
}

export function createSampleLocalData(catalog: CatalogSnapshot, timestamp?: Timestamp | string, format: 'legacy' | 'legacy-version' | 'current' = 'current'): LocalData {
  let localData = createBlankLocalData({ now: timestamp })
  const now = localData.createdAt
  const catalogLock = { [catalog.id]: catalog.revisionId }
  localData = addGameSetupRevision(localData, { label: format === 'legacy' ? LEGACY_STARTER_SETUP_LABEL : STARTER_SETUP_LABEL, gameVersion: { state: 'known', value: format === 'current' ? DEFAULT_GAME_VERSION : LEGACY_STARTER_VERSION }, difficulty: DEFAULT_GAME_DIFFICULTY, slots: SUGGESTED_BUILD_SLOTS, catalogLock, now })
  const gameSetupRevisionId = localData.planningGameSetupRevisionId!
  const gameSetupId = localData.gameSetups[gameSetupRevisionId]!.gameSetupId
  localData = createPlaythrough(localData, { label: 'Sample playthrough', currentGameSetupRevisionId: gameSetupRevisionId, now })
  const assignments: Record<string, BuildRevisionId> = {}
  const teamSlots: BuildRevisionId[] = []
  const memberIds: CharacterId[] = []
  const stock = new Map<string, { ref: CatalogRef; quantity: number }>()

  for (const member of SAMPLE_MEMBERS) {
    const characterId = createId<CharacterId>('character')
    const buildId = createId<BuildId>('build')
    const revisionId = createId<BuildRevisionId>('buildRevision')
    const primaryClass = sampleRef(catalog, member.classId, 'class')
    const equipment: Record<string, EntityRef | null> = Object.fromEntries(SUGGESTED_BUILD_SLOTS.map(slot => [slot.id, null]))
    for (const [slotId, entityId] of Object.entries(member.equipment)) {
      const ref = sampleRef(catalog, entityId, 'item')
      equipment[slotId] = ref
      stock.set(entityId, { ref, quantity: (stock.get(entityId)?.quantity ?? 0) + 1 })
    }
    localData = createCharacter(localData, { id: characterId, name: member.name, appearanceLabel: 'Sample character', now })
    localData = upsertCharacterClassProgress(localData, { characterId, classRef: primaryClass, unlocked: { state: 'known', value: true }, sources: [SAMPLE_SOURCE], now })
    localData = captureCharacter(localData, {
      characterId, gameSetupRevisionId, level: { state: 'known', value: SAMPLE_LEVEL },
      primaryClass: { state: 'known', value: primaryClass },
      secondaryClass: { state: 'notApplicable', reason: 'No secondary class in this sample build' },
      equipment, passives: { state: 'known', value: [] }, sources: [SAMPLE_SOURCE], note: SAMPLE_NOTE, now,
    })
    localData = createBuild(localData, {
      id: buildId, gameSetupId, title: format === 'legacy' ? `${member.name}: sample ${catalog.entities[member.classId]!.name}` : member.name,
      tags: ['sample'], now,
    })
    localData = saveBuildRevision(localData, {
      buildId, id: revisionId, gameSetupRevisionId, catalogLock, note: SAMPLE_CHECKPOINT_NAME, now,
      content: {
        primaryClass, secondaryClass: null,
        equipment: Object.fromEntries(Object.entries(equipment).map(([slotId, ref]) => [slotId, ref ? { ref } : null])),
        passives: [],
        contextAssumptions: [SAMPLE_NOTE],
      },
    })
    assignments[characterId] = revisionId
    teamSlots.push(revisionId)
    memberIds.push(characterId)
  }

  for (const { ref, quantity } of stock.values()) {
    localData = observeInventory(localData, { ref, possession: 'owned', quantity: { kind: 'exact', value: quantity }, sources: [SAMPLE_SOURCE], note: SAMPLE_NOTE, now })
  }
  // The saved Team pins the starter checkpoints without coupling later edits to the party plan
  localData = saveTeam(localData, { title: 'Sample starter Team', slots: teamSlots, now })
  localData = createScenario(localData, { label: 'Sample starter team', memberIds, assignments, gameSetupRevisionId, activate: true, now })
  return { ...localData, revision: 0, changes: [] }
}
