import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { requirePlaythrough } from '../domain/core'
import { createScenario } from '../domain/scenarios'
import { addTestBuild, addTestDefinition, addTestTeam, createTestLocalData, HAND_SLOT, personalRef, TEST_GAME_SETUP_REVISION_ID, TEST_NOW } from '../domain/test-helpers'
import { BuildPartyImpact } from './RecordingParty'

function render(enforceStock: boolean) {
  const start = addTestBuild(addTestDefinition(createTestLocalData(), 'Crystal ring'), 'mage', '', { [HAND_SLOT]: { ref: personalRef('Crystal ring') } })
  const { localData, memberIds } = addTestTeam(start)
  const data = createScenario(localData, {
    memberIds, label: 'Roster', kind: 'recordedCurrent', gameSetupRevisionId: TEST_GAME_SETUP_REVISION_ID,
    inventoryPolicy: { enforceStock, includeProtected: false }, now: TEST_NOW,
  })
  const before = structuredClone(data)
  const character = requirePlaythrough(data).characters[memberIds[0]!]!
  const output = renderToStaticMarkup(<BuildPartyImpact localData={data} catalogs={[]} character={character} revision={data.buildRevisions['mage-revision']!}/>)
  expect(data).toEqual(before)
  return output
}

it('includes demand from the proposed Build without turning an unknown into a shortage', () => {
  const markup = render(true)
  expect(markup).toContain('0 of 1 copy confirmed')
  expect(markup).toContain('Crystal ring · Check stock')
  expect(markup).toContain('No record')
  expect(markup).not.toContain('missing')
})

it('does not reveal stock or inventory actions for a recorded party with checks disabled', () => {
  const markup = render(false)
  expect(markup).toContain('Stock checks are off for this party')
  expect(markup).not.toContain('Crystal ring')
  expect(markup).not.toContain('confirmed')
  expect(markup).not.toContain('button')
})
