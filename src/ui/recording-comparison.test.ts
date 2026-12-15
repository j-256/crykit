import { describe, expect, it } from 'vitest'
import { captureCharacter } from '../domain/characters'
import { requirePlaythrough } from '../domain/core'
import { revisePersonalDefinition } from '../domain/local-data'
import { recordBuildForCharacter } from '../domain/teams'
import { addTestBuild, addTestCharacter, addTestDefinition, createTestLocalData, HAND_SLOT, known, personalRef, SECOND_HAND_SLOT, TEST_NOW } from '../domain/test-helpers'
import type { CatalogRef, CharacterSnapshot, LocalData } from '../domain/types'
import { recordingComparison } from './recording-comparison'

function fixture() {
  const original = addTestCharacter(addTestDefinition(createTestLocalData(), 'Shield'), 'Rowan')
  const data = addTestBuild(original, 'Knight', '', { [HAND_SLOT]: { ref: personalRef('Shield') } })
  return { data, revision: data.buildRevisions['Knight-revision']!, snapshot: current(data) }
}

function current(data: LocalData) {
  const character = requirePlaythrough(data).characters.Rowan!
  return character.snapshots[character.currentSnapshotId!]!
}

describe('recorded loadout comparison', () => {
  it('distinguishes an absent snapshot, an unknown primary class, explicit empty equipment and omitted slots', () => {
    const { data, revision, snapshot } = fixture()
    expect(recordingComparison(data, [], revision).every(row => row.status === 'check' && row.before.label === 'Unrecorded')).toBe(true)
    const characterId = requirePlaythrough(data).characters.Rowan!.id
    const observed = captureCharacter(data, { characterId, equipment: { [SECOND_HAND_SLOT]: null, old: personalRef('Shield') }, now: TEST_NOW })
    const rows = recordingComparison(observed, [], revision, current(observed))
    expect(rows).toMatchObject([
      { label: 'Class', status: 'check', before: { label: 'Unknown' }, after: { label: 'Unknown' } },
      { label: 'Sub-command', status: 'check', after: { label: 'Not applicable' } },
      { label: 'Hand', status: 'check', before: { label: 'Unrecorded' }, after: { label: 'Shield' } },
      { label: 'Second hand', status: 'same', before: { label: 'No selection' }, after: { label: 'No selection' } },
      { label: 'old', status: 'changed', before: { label: 'Shield' }, after: { label: 'Omitted from snapshot' } },
      { label: 'Passives', status: 'check', before: { label: 'Unknown' }, after: { label: 'None' } },
    ])
    const recorded = recordBuildForCharacter(observed, { characterId, buildRevisionId: revision.id, now: TEST_NOW })
    const refreshed = recordingComparison(recorded, [], revision, current(recorded))
    expect(refreshed.map(row => row.status)).toEqual(['check', 'same', 'same', 'same', 'same'])
    expect(current(recorded).equipment).toEqual({ [HAND_SLOT]: personalRef('Shield'), [SECOND_HAND_SLOT]: null })
    expect(requirePlaythrough(recorded).characters.Rowan!.snapshots[snapshot.id]).toEqual(snapshot)
    expect(requirePlaythrough(recorded).characters.Rowan!.snapshots[current(observed).id]).toEqual(current(observed))
  })

  it('shows a change between same-named revisions that share inventory', () => {
    const { data, revision, snapshot } = fixture()
    const updated = revisePersonalDefinition(data, { sourceRef: personalRef('Shield'), rawDescription: 'Updated details', now: TEST_NOW })
    const before = { ...snapshot, equipment: { [HAND_SLOT]: updated.ref } }
    const rows = recordingComparison(updated.localData, [], revision, before)
    expect(rows.find(row => row.label === 'Hand')).toMatchObject({
      status: 'changed', before: { label: 'Shield' }, after: { label: 'Shield', warning: 'Different definition or version' },
    })
  })

  it('keeps conflicts, missing definitions and selections outside the setup visible for review', () => {
    const { data, revision, snapshot } = fixture()
    const missing = { kind: 'catalog', catalogId: 'missing', catalogRevisionId: 'old', entityId: 'other' } as CatalogRef
    const shield = personalRef('Shield')
    const build = { ...revision, content: { ...revision.content, secondaryClass: missing, referenceNames: [{ ref: missing, name: 'Saved class' }], retainedSelections: { refs: [shield], slotIds: [SECOND_HAND_SLOT] } } }
    const before: CharacterSnapshot = {
      ...snapshot,
      primaryClass: { state: 'conflicting', claims: [{ value: shield, sources: [] }, { value: missing, sources: [] }] },
      secondaryClass: known(missing),
      equipment: { [HAND_SLOT]: shield, [SECOND_HAND_SLOT]: null },
    }
    const rows = recordingComparison(data, [], build, before)
    expect(rows.every(row => row.status === 'check')).toBe(true)
    expect(rows[0]!.before.label).toBe('Conflicting claims')
    expect(rows[1]).toMatchObject({ before: { label: 'Unresolved entry' }, after: { label: 'Saved class', warning: 'Definition unavailable' } })
    expect(rows.slice(2, 4).map(row => row.after.warning)).toEqual(['Outside this Game Setup', 'Outside this Game Setup'])
  })

  it('keeps passive order when comparing and never interprets a slot ID as an inherited property', () => {
    const { data, revision, snapshot } = fixture()
    const added = addTestDefinition(addTestDefinition(data, 'Haste', { kind: 'passive' }), 'Flight', { kind: 'passive' })
    const build = { ...revision, content: { ...revision.content, passives: [{ ref: personalRef('Haste') }, { ref: personalRef('Flight') }] } }
    const before = { ...snapshot, passives: known([personalRef('Flight'), personalRef('Haste')]), equipment: { constructor: null } }
    const rows = recordingComparison(added, [], build, before)
    expect(rows.find(row => row.label === 'constructor')!.after.label).toBe('Omitted from snapshot')
    expect(rows.at(-1)).toMatchObject({ status: 'changed', before: { label: 'Flight, Haste' }, after: { label: 'Haste, Flight' } })
  })
})
