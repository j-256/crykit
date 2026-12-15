import { asTimestamp, assertExpectedRevision, DomainError, nowTimestamp, requirePlaythrough, updateLocalData } from './core'
import { equivalentTeamSetup, saveSharedTeam, teamSlotForViewId, teamSlotViewId, checkpointBuildView } from './team-checkpoints'
import { captureCharacter } from './characters'
import { saveBuildBehavior, sameBuildBehavior, type BuildBehavior } from './build-behavior'
import { createScenario, replaceScenarioBuild, TEAM_SIZE, updateScenario } from './scenarios'
import { MAX_SHORT_TEXT_LENGTH } from './limits'
import type { BuildRevision, BuildRevisionId, CharacterId, CharacterSnapshot, GameSetupRevision, LocalData, Playthrough, PlaythroughId, TeamId, Timestamp, GameSetupRevisionId, CheckpointRef } from './types'

export interface SaveTeamInput {
  readonly id?: TeamId
  readonly title: string
  readonly gameSetupRevisionId?: GameSetupRevisionId
  readonly behavior?: BuildBehavior
  readonly slots: readonly (BuildRevisionId | null)[]
  readonly now?: Timestamp | string
  readonly expectedRevision?: number
}

export function saveTeam(localData: LocalData, input: SaveTeamInput): LocalData {
  assertExpectedRevision(localData, input.expectedRevision)
  const title = input.title.trim()
  if (!title || title.length > MAX_SHORT_TEXT_LENGTH) throw new DomainError('INVALID_INPUT', 'A Team needs a bounded, nonempty name')
  if (input.slots.length !== TEAM_SIZE) throw new DomainError('INVALID_INPUT', 'A Team has exactly four build slots')
  for (const id of input.slots) if (id && !localData.buildRevisions[id] && !teamSlotForViewId(localData, id)) throw new DomainError('MISSING_BUILD_REVISION', 'The source Build checkpoint is unavailable')
  const requested = input.gameSetupRevisionId ? localData.gameSetups[input.gameSetupRevisionId] : undefined
  const configured = input.behavior ? requested && sameBuildBehavior(requested, input.behavior) ? { localData, setup: requested } : saveBuildBehavior(localData, input.behavior, input.now) : undefined
  const base = configured?.localData ?? localData
  const previous = input.id ? localData.teams[input.id] : undefined
  if (previous?.kind === 'legacy-mixed' && !input.gameSetupRevisionId) throw new DomainError('INVALID_INPUT', 'Choose a shared Game Setup before editing this historical Team')
  const previousRevision = previous?.kind === 'shared' ? localData.teamRevisions[previous.latestRevisionId] : undefined
  const equivalent = equivalentTeamSetup(localData, input.slots)
  const setupId = configured?.setup.id ?? input.gameSetupRevisionId ?? previousRevision?.gameSetupRevisionId ?? equivalent?.gameSetupRevisionId
  if (!setupId) throw new DomainError('INVALID_INPUT', 'Choose a shared Game Setup before saving this Team')
  const slots = input.slots.map(id => id ? teamSlotForViewId(localData, id) ?? id : null)
  return saveSharedTeam(base, { ...input, expectedRevision: base.revision, gameSetupRevisionId: setupId, catalogLock: (previousRevision?.gameSetupRevisionId === setupId ? previousRevision.catalogLock : undefined) ?? (equivalent?.gameSetupRevisionId === setupId ? equivalent.catalogLock : undefined), slots })
}

export function deleteTeam(localData: LocalData, input: { readonly teamId: TeamId; readonly expectedRevision?: number; readonly now?: Timestamp | string }): LocalData {
  assertExpectedRevision(localData, input.expectedRevision)
  if (!localData.teams[input.teamId]) throw new DomainError('INVALID_INPUT', 'The Team is unavailable')
  const teams = { ...localData.teams }
  delete teams[input.teamId]
  const at = input.now === undefined ? nowTimestamp() : asTimestamp(input.now)
  // Team pins are independent of saved Builds and Playthrough records
  return updateLocalData(localData, { teams }, 'team.delete', [`teams.${input.teamId}`], at)
}

export interface RecordBuildInput {
  readonly playthroughId?: PlaythroughId
  readonly characterId: CharacterId
  readonly buildRevisionId: BuildRevisionId
  readonly checkpoint?: CheckpointRef
  readonly now?: Timestamp | string
  readonly expectedRevision?: number
}

function recordedCheckpointLabel(localData: LocalData, revision: BuildRevision, checkpoint?: CheckpointRef) {
  // A Team view can borrow the source Build ID, but its revision number and member belong to the Team
  if (checkpoint?.kind === 'team-slot') {
    const teamRevision = localData.teamRevisions[checkpoint.teamRevisionId]!
    const title = localData.teams[teamRevision.teamId]?.title ?? 'Team'
    const member = teamRevision.slots[checkpoint.slot]?.name
    return `Team checkpoint: ${title} r${teamRevision.revision}, slot ${checkpoint.slot + 1}${member ? ` (${member})` : ''}`
  }
  return `build checkpoint: ${localData.builds[revision.buildId]?.title ?? 'Build'} r${revision.revision}`
}

// Comparison and recording must agree on absent slots and unselected classes. Snapshots store exact refs without Build allocation IDs
export function recordedLoadout(revision: BuildRevision, setup: Pick<GameSetupRevision, 'slots'>): Pick<CharacterSnapshot, 'primaryClass' | 'secondaryClass' | 'equipment' | 'passives'> {
  const { primaryClass, secondaryClass, equipment, passives } = revision.content
  return {
    primaryClass: primaryClass ? { state: 'known', value: primaryClass } : { state: 'unknown' },
    secondaryClass: secondaryClass ? { state: 'known', value: secondaryClass } : { state: 'notApplicable' },
    equipment: Object.fromEntries([...setup.slots.map(slot => [slot.id, null] as const), ...Object.entries(equipment).map(([id, selection]) => [id, selection?.ref ?? null] as const)]),
    passives: { state: 'known', value: passives.map(selection => selection.ref) },
  }
}

// Updating one member affects their recorded party even if a different draft is active. An incompatible setup preserves the old assignments as a draft
export function partyAfterRecording(localData: LocalData, playthrough: Playthrough, characterId: CharacterId, revision: BuildRevision, now?: Timestamp | string) {
  const recorded = Object.values(playthrough.scenarios).find(scenario => scenario.kind === 'recordedCurrent' && scenario.memberIds.includes(characterId))
  if (!recorded) return undefined
  const target = { playthroughId: playthrough.id, scenarioId: recorded.id, now, expectedRevision: localData.revision }
  const data = sameBuildBehavior(localData.gameSetups[recorded.gameSetupRevisionId], localData.gameSetups[revision.gameSetupRevisionId])
    ? replaceScenarioBuild(localData, { ...target, characterId, buildRevisionId: revision.id })
    : updateScenario(localData, { ...target, kind: 'draft' })
  return { data, scenario: requirePlaythrough(data, playthrough.id).scenarios[recorded.id]! }
}

export function recordBuildForCharacter(localData: LocalData, input: RecordBuildInput): LocalData {
  assertExpectedRevision(localData, input.expectedRevision)
  const playthrough = requirePlaythrough(localData, input.playthroughId)
  const character = Object.hasOwn(playthrough.characters, input.characterId) ? playthrough.characters[input.characterId] : undefined
  const revision = input.checkpoint ? checkpointBuildView(localData, input.checkpoint) : localData.buildRevisions[input.buildRevisionId]
  if (!character) throw new DomainError('MISSING_CHARACTER', 'Choose a tracked character from this Playthrough')
  if (!revision) throw new DomainError('MISSING_BUILD_REVISION', 'The build checkpoint is unavailable')
  const setup = localData.gameSetups[revision.gameSetupRevisionId]
  if (!setup) throw new DomainError('MISSING_GAME_SETUP', 'The build Game Setup is unavailable')
  const next = input.checkpoint ? localData : partyAfterRecording(localData, playthrough, character.id, revision, input.now)?.data ?? localData
  const snapshot = character.currentSnapshotId ? character.snapshots[character.currentSnapshotId] : undefined
  return captureCharacter(next, {
    ...recordedLoadout(revision, setup),
    playthroughId: playthrough.id, characterId: character.id, gameSetupRevisionId: setup.id,
    level: snapshot?.level ?? { state: 'unknown' }, calculation: revision.content.calculation,
    note: `Recorded ${recordedCheckpointLabel(localData, revision, input.checkpoint)}. Displayed stats need recapture.`,
    now: input.now, expectedRevision: next.revision,
  })
}

// The review and the recorded party must use the same Team pins, character order and protected stock policy
export function matchedTeamParty(localData: LocalData, input: { readonly teamId: TeamId; readonly playthroughId?: PlaythroughId; readonly characterIds: readonly CharacterId[] }) {
  const team = localData.teams[input.teamId]
  const playthrough = requirePlaythrough(localData, input.playthroughId)
  if (!team || team.kind !== 'shared') throw new DomainError('INVALID_INPUT', 'Choose a shared Game Setup before adopting this historical Team')
  const revision = localData.teamRevisions[team.latestRevisionId]
  if (!revision || revision.slots.some(slot => !slot)) throw new DomainError('INVALID_INPUT', 'Choose a saved build for every Team slot before adopting it')
  if (input.characterIds.length !== TEAM_SIZE || new Set(input.characterIds).size !== TEAM_SIZE || input.characterIds.some(id => !Object.hasOwn(playthrough.characters, id))) throw new DomainError('INVALID_INPUT', 'Match each Team slot to a different tracked character')
  const assignments = Object.fromEntries(input.characterIds.map((id, index) => [id, { kind: 'team-slot' as const, teamRevisionId: revision.id, slot: index as 0 | 1 | 2 | 3 }]))
  return {
    playthroughId: playthrough.id, label: team.title, memberIds: input.characterIds, assignments,
    gameSetupRevisionId: revision.gameSetupRevisionId, catalogLock: revision.catalogLock,
    inventoryPolicy: { enforceStock: true, includeProtected: true },
  }
}

export function adoptTeam(localData: LocalData, input: { readonly teamId: TeamId; readonly playthroughId?: PlaythroughId; readonly characterIds: readonly CharacterId[]; readonly expectedRevision?: number; readonly now?: Timestamp | string }): LocalData {
  assertExpectedRevision(localData, input.expectedRevision)
  const party = matchedTeamParty(localData, input)
  const playthrough = requirePlaythrough(localData, party.playthroughId)
  let next = localData
  for (const previous of Object.values(playthrough.scenarios).filter(scenario => scenario.kind === 'recordedCurrent')) next = updateScenario(next, { playthroughId: playthrough.id, scenarioId: previous.id, kind: 'draft', now: input.now, expectedRevision: next.revision })
  for (const characterId of party.memberIds) {
    const checkpoint = party.assignments[characterId]!
    next = recordBuildForCharacter(next, { playthroughId: playthrough.id, characterId, buildRevisionId: teamSlotViewId(checkpoint.teamRevisionId, checkpoint.slot), checkpoint, now: input.now, expectedRevision: next.revision })
  }
  return createScenario(next, { ...party, kind: 'recordedCurrent', activate: true, now: input.now, expectedRevision: next.revision })
}
