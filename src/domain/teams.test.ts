import { describe, expect, it } from 'vitest'
import { teamSlots, resolveCheckpoint } from './team-checkpoints'
import { adoptTeam, deleteTeam, matchedTeamParty, recordBuildForCharacter, saveTeam } from './teams'
import { addTestBuild, addTestCharacter, addTestTeam, createTestLocalData, TEST_NOW, TEST_PLAYTHROUGH_ID } from './test-helpers'
import { asId, requirePlaythrough } from './core'
import { captureCharacter } from './characters'
import { saveBuildRevision, updateBuild } from './builds'
import type { BuildRevisionId, CharacterId } from './types'
import { validateNativeLocalDataGraph } from '../interchange/native'

const revisionId = asId<BuildRevisionId>('build-revision')
const teamFrom = (data = addTestBuild(createTestLocalData(), 'build', '', {})) => {
  const saved = saveTeam(data, { title: 'Synthetic Team', slots: [revisionId, revisionId, revisionId, revisionId], now: TEST_NOW })
  return { data: saved, team: Object.values(saved.teams)[0]! }
}

describe('independent Teams and optional tracking', () => {
  it('deletes only the saved Team while retaining checkpoints and adopted records', () => {
    const roster = addTestTeam(addTestBuild(createTestLocalData(), 'build', '', {}))
    const { data, team } = teamFrom(roster.localData)
    const adopted = adoptTeam(data, { teamId: team.id, characterIds: roster.memberIds, now: TEST_NOW })
    const removed = deleteTeam(adopted, { teamId: team.id, expectedRevision: adopted.revision, now: TEST_NOW })
    expect(removed.teams[team.id]).toBeUndefined()
    expect(removed.builds).toBe(adopted.builds)
    expect(removed.buildRevisions).toBe(adopted.buildRevisions)
    expect(removed.playthroughs).toBe(adopted.playthroughs)
    expect(removed.revision).toBe(adopted.revision + 1)
    expect(removed.changes.at(-1)).toMatchObject({ command: 'team.delete', changedPaths: [`teams.${team.id}`] })
    expect(() => deleteTeam(adopted, { teamId: team.id, expectedRevision: adopted.revision - 1 })).toThrow('revision')
    expect(() => deleteTeam(removed, { teamId: team.id })).toThrow('unavailable')
    validateNativeLocalDataGraph(removed, [])
  })

  it('creates and edits four build slots without any Playthrough or characters', () => {
    const builds = addTestBuild(createTestLocalData(), 'build', '', {})
    const original = { ...builds, selectedPlaythroughId: undefined, planningGameSetupRevisionId: undefined, playthroughs: {} }
    const { data, team } = teamFrom(original)
    expect(data.playthroughs).toBe(original.playthroughs)
    expect(teamSlots(data, team)).toHaveLength(4)
    expect(data.buildRevisions).toEqual(original.buildRevisions)
    if (team.kind !== 'shared') throw new Error('Expected shared Team')
    expect(data.teamRevisions[team.latestRevisionId]!.slots.map(slot => slot?.sourceBuildRevisionId)).toEqual([revisionId, revisionId, revisionId, revisionId])
    expect(saveTeam(data, { ...team, slots: [revisionId, null, null, null] }).teams[team.id]?.revision).toBe(team.revision + 1)
    expect(() => saveTeam(data, { title: 'Bad shape', slots: [revisionId] })).toThrow('four')
    expect(() => saveTeam(data, { title: 'Missing build', slots: [asId<BuildRevisionId>('missing'), null, null, null] })).toThrow('unavailable')
    validateNativeLocalDataGraph(data, [])
  })

  it('keeps pinned Team checkpoints when a build gains another revision', () => {
    const { data, team } = teamFrom()
    const revision = data.buildRevisions[revisionId]!
    const next = saveBuildRevision(data, { buildId: revision.buildId, gameSetupRevisionId: revision.gameSetupRevisionId, content: revision.content, now: TEST_NOW })
    expect(next.teams[team.id]).toBe(team)
    expect(next.builds[revision.buildId]?.latestRevisionId).not.toBe(revisionId)
  })

  it('records one build on one character without a party, preserving history, learning, level, and inventory', () => {
    const characterId = asId<CharacterId>('solo')
    const original = captureCharacter(addTestCharacter(addTestBuild(createTestLocalData(), 'build', '', {}), 'solo'), { characterId, level: { state: 'known', value: 32 }, displayedStats: { HP: { value: { state: 'known', value: 999 }, unit: 'HP' } }, now: TEST_NOW })
    const before = requirePlaythrough(original)
    const result = recordBuildForCharacter(original, { characterId, buildRevisionId: revisionId, now: TEST_NOW })
    const after = requirePlaythrough(result)
    const character = after.characters[characterId]!
    const snapshot = character.snapshots[character.currentSnapshotId!]!
    expect(snapshot.note).toBe('Recorded build checkpoint: build r1. Displayed stats need recapture.')
    expect(snapshot.level).toEqual({ state: 'known', value: 32 })
    expect(snapshot.displayedStats).toEqual({})
    expect(character.snapshots[before.characters[characterId]!.currentSnapshotId!]).toEqual(before.characters[characterId]!.snapshots[before.characters[characterId]!.currentSnapshotId!])
    expect(character.learnedNodes).toBe(before.characters[characterId]!.learnedNodes)
    expect(character.classProgress).toBe(before.characters[characterId]!.classProgress)
    expect(after.inventory).toBe(before.inventory)
    expect(after.scenarios).toEqual({})
    expect(result.teams).toBe(original.teams)
  })

  it('records the Team revision and saved member even if the source Build has a new name', () => {
    const roster = addTestTeam(addTestBuild(createTestLocalData(), 'build', '', {}))
    const { data, team } = teamFrom(roster.localData)
    const renamed = updateBuild(data, { buildId: data.buildRevisions[revisionId]!.buildId, title: 'Another purpose', now: TEST_NOW })
    expect(() => adoptTeam(renamed, { teamId: team.id, characterIds: roster.memberIds, expectedRevision: data.revision })).toThrow('revision')
    const adopted = adoptTeam(renamed, { teamId: team.id, characterIds: roster.memberIds, now: TEST_NOW })
    const after = requirePlaythrough(adopted)
    for (const [index, id] of roster.memberIds.entries()) {
      const member = after.characters[id]!
      expect(member.snapshots[member.currentSnapshotId!]!.note).toBe(`Recorded Team checkpoint: Synthetic Team r0, slot ${index + 1} (build). Displayed stats need recapture.`)
    }
    validateNativeLocalDataGraph(adopted, [])
  })

  it('adopts a complete Team into an explicitly matched party while preserving its reusable definition', () => {
    const roster = addTestTeam(addTestBuild(createTestLocalData(), 'build', '', {}))
    const { data, team } = teamFrom(roster.localData)
    const before = requirePlaythrough(data)
    const adopted = adoptTeam(data, { teamId: team.id, characterIds: roster.memberIds, now: TEST_NOW })
    const after = requirePlaythrough(adopted)
    expect(adopted.teams).toBe(data.teams)
    expect(after.inventory).toBe(before.inventory)
    expect(after.progress).toBe(before.progress)
    for (const id of roster.memberIds) {
      expect(after.characters[id]?.currentSnapshotId).toBeDefined()
      expect(after.characters[id]?.learnedNodes).toBe(before.characters[id]?.learnedNodes)
    }
    const party = Object.values(after.scenarios).find(scenario => scenario.kind === 'recordedCurrent')!
    const review = matchedTeamParty(data, { teamId: team.id, characterIds: roster.memberIds })
    expect(review.playthroughId).toBe(before.id)
    expect(review.inventoryPolicy).toEqual({ enforceStock: true, includeProtected: true })
    expect(party).toMatchObject({ assignments: review.assignments, gameSetupRevisionId: review.gameSetupRevisionId, catalogLock: review.catalogLock, inventoryPolicy: review.inventoryPolicy })
    expect(party.memberIds).toEqual(roster.memberIds)
    if (team.kind !== 'shared') throw new Error('Expected shared Team')
    expect(Object.values(party.assignments)).toEqual(roster.memberIds.map((_, slot) => ({ kind: 'team-slot', teamRevisionId: team.latestRevisionId, slot })))
    for (const ref of Object.values(party.assignments)) if (ref) expect(resolveCheckpoint(adopted, ref).content).toEqual(data.buildRevisions[revisionId]!.content)
    expect(() => adoptTeam(data, { teamId: team.id, characterIds: [...roster.memberIds.slice(1), roster.memberIds[1]!] })).toThrow('different')
    expect(() => matchedTeamParty(data, { teamId: team.id, characterIds: [...roster.memberIds.slice(1), asId<CharacterId>('constructor')] })).toThrow('different')
    expect(data.playthroughs[TEST_PLAYTHROUGH_ID]).toBe(before)
    validateNativeLocalDataGraph(adopted, [])
  })
})
