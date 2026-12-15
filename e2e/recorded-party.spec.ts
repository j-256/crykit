import { expect, test, type Page } from '@playwright/test'
import { saveBuildRevision } from '../src/domain/builds'
import { createCharacter } from '../src/domain/characters'
import { addGameSetupRevision } from '../src/domain/local-data'
import { activateScenario } from '../src/domain/scenarios'
import { adoptTeam } from '../src/domain/teams'
import { formatAppRoute } from '../src/ui/navigation'
import { choosePlaythrough, readLocalData, replacePlannerFixture, selectedPlaythrough, waitForPlannerReady } from './local-data-helpers'
import { blockGuestSavePublication } from './save-write-failure'
import { MOBILE_TEST_TAG } from './test-tags'

async function prepareParty(page: Page, differentSetup = false) {
  await page.goto('/#/teams')
  await waitForPlannerReady(page)
  const base = await readLocalData(page)
  const playthrough = selectedPlaythrough(base)
  const roster = Object.values(playthrough.characters)
  const ids = ['Rowan', 'Mira', 'Tavi', 'Sol'].map(name => roster.find(character => character.name === name)!.id)
  const team = Object.values(base.teams)[0]!
  let data = adoptTeam(base, { teamId: team.id, characterIds: ids })
  data = createCharacter(data, { name: 'Rowan', appearanceLabel: 'Blue hair' })
  const party = selectedPlaythrough(data).activeScenarioId!
  const draft = playthrough.activeScenarioId!
  data = activateScenario(data, { scenarioId: draft })
  const mira = Object.values(base.builds).find(build => build.title === 'Mira')!
  if (differentSetup) {
    const original = base.buildRevisions[mira.latestRevisionId!]!
    const setup = base.gameSetups[original.gameSetupRevisionId]!
    data = addGameSetupRevision(data, { ...setup, id: undefined, label: 'Different PP rules', ppLimit: { state: 'known', value: 23 }, activate: false })
    const next = Object.values(data.gameSetups).find(entry => !base.gameSetups[entry.id])!
    data = saveBuildRevision(data, { buildId: mira.id, gameSetupRevisionId: next.id, catalogLock: original.catalogLock, content: original.content })
  }
  const revisionId = data.builds[mira.id]!.latestRevisionId!
  const imported = await replacePlannerFixture(page, data)
  if (!imported.selectedPlaythroughId) await choosePlaythrough(page, playthrough.label)
  const before = await readLocalData(page)
  expect(selectedPlaythrough(before).activeScenarioId).toBe(draft)
  const characterId = ids[0]!
  await page.goto('/' + formatAppRoute({ page: { page: 'builds', view: 'record-current', revisionId }, overlays: [], query: { character: [characterId] } }))
  const dialog = page.getByRole('dialog', { name: 'Compare and record Build', exact: true })
  const impact = dialog.getByRole('region', { name: 'Recorded party after saving' })
  await expect(impact).toBeVisible()
  return { before, characterId, party, draft, team, revisionId, dialog, impact }
}

test('a single Build previews the recorded party even with a separate active draft', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  const { before, characterId, party, draft, team, revisionId, dialog, impact } = await prepareParty(page)
  await expect(impact).toContainText('6 of 8 copies confirmed')
  await expect(impact.getByRole('listitem')).toHaveCount(2)
  const robe = impact.getByRole('listitem').filter({ hasText: 'Hemp Robe' })
  await expect(robe).toContainText('1 missing')
  await expect(robe).toContainText('Need 3 for Rowan, Mira, Sol')
  await expect(impact.getByRole('listitem').filter({ hasText: 'Short Staff' })).toContainText('1 missing')
  expect(await readLocalData(page)).toEqual(before)
  const recipient = dialog.getByRole('combobox', { name: 'Character', exact: true })
  const confirm = dialog.getByRole('checkbox', { name: 'I made these changes in game' })
  await confirm.check()
  await recipient.selectOption({ label: 'Rowan · 2 of 2 · Blue hair' })
  await expect(impact).not.toBeVisible()
  await expect(confirm).not.toBeChecked()
  await expect(dialog.getByRole('button', { name: 'Record on Rowan · 2 of 2 · Blue hair' })).toBeDisabled()
  await recipient.selectOption(characterId)
  await expect(impact).toBeVisible()
  await confirm.check()
  const record = dialog.getByRole('button', { name: 'Record on Rowan · 1 of 2 · Sample character' })
  const allowSave = await blockGuestSavePublication(page)
  try {
    await record.click()
    await expect(dialog.getByText('Current Build not recorded', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('region', { name: 'Build recording error' })).toBeFocused()
    expect(await readLocalData(page)).toEqual(before)
    await expect(record).toBeEnabled()
  } finally { await allowSave() }
  await record.click()
  await expect(dialog).not.toBeVisible()
  const saved = selectedPlaythrough(await readLocalData(page))
  expect(saved.scenarios[party]!.kind).toBe('recordedCurrent')
  expect(saved.scenarios[party]!.assignments[characterId]).toEqual({ kind: 'build', revisionId })
  expect(saved.inventory).toEqual(selectedPlaythrough(before).inventory)
  expect(saved.scenarios[draft]).toEqual(selectedPlaythrough(before).scenarios[draft])
  expect(saved.activeScenarioId).toBe(draft)
  await page.goto('/' + formatAppRoute({ page: { page: 'teams', view: 'adopt', teamId: team.id }, overlays: [], query: {} }))
  await expect(page.getByRole('region', { name: 'Recorded party after saving' })).toContainText('will remain available as a draft')
})

test('a different Game Setup explains the draft transition and preserves the old assignments', async ({ page }) => {
  const { before, party, draft, characterId, dialog, impact } = await prepareParty(page, true)
  await expect(impact).toContainText('will move to drafts')
  await expect(impact).toContainText('different Game Setup')
  await expect(impact.getByRole('list')).toHaveCount(0)
  expect(await readLocalData(page)).toEqual(before)
  await dialog.getByRole('checkbox', { name: 'I made these changes in game' }).check()
  await dialog.getByRole('button', { name: 'Record on Rowan · 1 of 2 · Sample character' }).click()
  await expect(dialog).not.toBeVisible()
  const after = selectedPlaythrough(await readLocalData(page))
  const original = selectedPlaythrough(before)
  expect(after.scenarios[party]!.kind).toBe('draft')
  expect(after.scenarios[party]!.assignments).toEqual(original.scenarios[party]!.assignments)
  expect(after.scenarios[draft]).toEqual(original.scenarios[draft])
  expect(after.characters[characterId]!.currentSnapshotId).not.toEqual(original.characters[characterId]!.currentSnapshotId)
  expect(after.inventory).toEqual(original.inventory)
})

test('a short phone with enlarged text can reach the comparison and record controls by keyboard', async ({ page }) => {
  await page.goto('/#/characters')
  await waitForPlannerReady(page)
  const before = await readLocalData(page)
  const character = Object.values(selectedPlaythrough(before).characters).find(member => member.name === 'Rowan')!
  const revisionId = Object.values(before.builds).find(build => build.title === 'Mira')!.latestRevisionId!
  await page.setViewportSize({ width: 320, height: 480 })
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
  await page.goto('/' + formatAppRoute({ page: { page: 'builds', view: 'record-current', revisionId }, overlays: [], query: { character: [character.id] } }))
  const dialog = page.getByRole('dialog', { name: 'Compare and record Build' })
  const recipient = dialog.getByRole('combobox', { name: 'Character' })
  await recipient.focus()
  await expect(recipient).toBeInViewport()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('checkbox', { name: 'Hide unchanged' })).toBeFocused()
  await page.keyboard.press('Tab')
  const confirm = dialog.getByRole('checkbox', { name: 'I made these changes in game' })
  await expect(confirm).toBeFocused()
  await expect(confirm).toBeInViewport()
  await page.keyboard.press('Space')
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Close comparison' })).toBeFocused()
  await page.keyboard.press('Tab')
  const record = dialog.getByRole('button', { name: 'Record on Rowan' })
  await expect(record).toBeFocused()
  await expect(record).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  expect(await readLocalData(page)).toEqual(before)
})
