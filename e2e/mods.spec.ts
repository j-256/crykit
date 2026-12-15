import { CURRENT_GAME_VERSION } from './reference-helpers'
import { syntheticCatalog } from '../src/workspace/test-helpers'
import { LAUNCH_DATA_GENERATION } from '../src/domain/data-generation'
import { buildPickerPanel, openBuildPickerFilters } from './build-picker-helpers'
import { MOBILE_TEST_TAG } from './test-tags'
import { skipInitialModSetup, applySavedGameSetup, saveAndApplyGameSetup, openCurrentGameSetup, selectedPlaythrough, openGameSetupSection, openSwitchModPacks, replacePlannerData, choosePlaythrough, waitForPlannerReady } from './local-data-helpers'
import { expectOfflineReady } from './offline-helpers'
import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync, zipSync } from 'fflate'
import { DEFAULT_CATALOG, BUNDLED_CATALOGS } from '../src/catalog/bundled'
import { MOONLIGHT_PROJECT_MOD, CONFIRMED_SWITCH_MOD_SETUP, SWITCH_MOD_PACKS } from '../src/catalog/mods'
import { asId, captureCharacter, createCharacter, setPlaythroughGameSetup, updateGameSetupRevision } from '../src/domain'
import { addTestBuild, createTestLocalData, HAND_SLOT, known, TEST_NOW, TEST_GAME_SETUP_REVISION_ID } from '../src/domain/test-helpers'
import type { CatalogRef, CharacterId, EntityId, LocalData } from '../src/domain/types'

const CHARACTER = asId<CharacterId>('synthetic-mod-rowan')
const NATIVE_BACKUP_PREVIEW_TIMEOUT_MS = 15_000
// Synthetic observations exercise mod labels without depending on packaged mod definitions
const OBSERVATIONS = syntheticCatalog('browser-mod-observations', undefined, Object.fromEntries([
  ['shield', 'Doge Shield', 'item', 'Doge Shield'],
  ['blade', 'Heavy Edge', 'item', 'Equipment Expansion'],
  ['bloodmage', 'Bloodmage', 'class', 'Bloodmage'],
  ['barbarian', 'Barbarian', 'class', 'Barbarian'],
].map(([id, name, kind, mod]) => [id, { id: asId<EntityId>(id), kind: kind as 'item' | 'class', name, aliases: [], fields: { 'Source mod': known(mod) }, sources: [] }])))
const SHIELD: CatalogRef = { kind: 'catalog', catalogId: OBSERVATIONS.id, catalogRevisionId: OBSERVATIONS.revisionId, entityId: asId<EntityId>('shield') }
const BACKBREAKER: CatalogRef = { kind: 'catalog', catalogId: OBSERVATIONS.id, catalogRevisionId: OBSERVATIONS.revisionId, entityId: asId<EntityId>('blade') }

function backup(localData: LocalData): Uint8Array {
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
  return zipSync({ 'manifest.json': encode({ format: 'crykit-backup', formatVersion: '3.0.0', dataGeneration: LAUNCH_DATA_GENERATION, exportedAt: TEST_NOW, payload: 'bundle.json', sources: [] }), 'bundle.json': encode({ localData: { ...localData, changes: [] }, lineage: { rootLocalDataId: localData.id }, catalogs: [...BUNDLED_CATALOGS, OBSERVATIONS], evidence: [], history: [] }) })
}

async function dataPanel(page: Page) {
  await page.getByRole('link', { name: /^(Data & Settings|Open data and settings)$/ }).filter({ visible: true }).click()
  return page.getByRole('region', { name: 'Data & Settings', exact: true })
}

async function exportLocalData(page: Page): Promise<LocalData> {
  const panel = await dataPanel(page)
  await panel.getByRole('button', { name: 'Import & Backup', exact: true }).click()
  const downloaded = page.waitForEvent('download')
  if (!await panel.getByRole('button', { name: 'Export planner ZIP', exact: true }).isVisible()) await panel.getByText("What's included in a backup?", { exact: true }).click()
  await panel.getByRole('button', { name: 'Export planner ZIP', exact: true }).click()
  const bytes = await readFile((await (await downloaded).path())!)
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  return (JSON.parse(strFromU8(unzipSync(bytes)['bundle.json'])) as { localData: LocalData }).localData
}

async function importBackup(page: Page, bytes: Uint8Array, playthroughLabel: string) {
  const panel = await dataPanel(page)
  await panel.getByRole('button', { name: 'Import & Backup', exact: true }).click()
  await panel.getByLabel('Choose import file', { exact: true }).setInputFiles({ name: 'synthetic-mods.zip', mimeType: 'application/zip', buffer: Buffer.from(bytes) })
  const manifest = JSON.parse(strFromU8(unzipSync(bytes)['manifest.json']!)) as { formatVersion: string }
  await panel.getByText('File details and source notices', { exact: true }).click()
  await expect(panel.getByText(`native-backup-${manifest.formatVersion}`, { exact: true })).toBeVisible({ timeout: NATIVE_BACKUP_PREVIEW_TIMEOUT_MS })
  await replacePlannerData(panel)
  await expect(panel).not.toBeVisible()
  await choosePlaythrough(page, playthroughLabel)
}

async function search(page: Page, query: string) {
  await page.getByRole('button', { name: /^(Search|Search CryKit)$/ }).filter({ visible: true }).click()
  const palette = page.getByRole('dialog', { name: 'Search CryKit', exact: true })
  await palette.getByRole('searchbox').fill(query)
  return palette
}

test('recorded mod help opens settings and preserves the snapshot after a mod choice changes', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }) => {
  const original = createTestLocalData()
  let localData = updateGameSetupRevision(original, { sourceRevisionId: TEST_GAME_SETUP_REVISION_ID, catalogLock: { [DEFAULT_CATALOG.id]: DEFAULT_CATALOG.revisionId, [OBSERVATIONS.id]: OBSERVATIONS.revisionId }, slots: original.gameSetups[TEST_GAME_SETUP_REVISION_ID].slots.map(slot => ({ ...slot, label: slot.id === HAND_SLOT ? 'Accessory 1' : slot.label })) })
  localData = createCharacter(localData, { id: CHARACTER, name: 'Synthetic Rowan', now: TEST_NOW })
  localData = captureCharacter(localData, { characterId: CHARACTER, level: known(12), displayedStats: {}, equipment: { [HAND_SLOT]: BACKBREAKER }, now: TEST_NOW })
  localData = { ...localData, changes: [] }
  await page.goto('/')
  await skipInitialModSetup(page)
  await importBackup(page, backup(localData), selectedPlaythrough(localData).label)
  await page.goto(`/#/characters/${CHARACTER}/current`)
  const help = page.getByRole('region', { name: 'Equipment', exact: true }).locator('.recorded-mod').filter({ has: page.locator('[data-mod-badge="Equipment Expansion"]') })
  const summary = help.locator('summary')
  await expect(summary.locator('[data-mod-badge="Equipment Expansion"] .badge')).toHaveText('Mod: Equipment Expansion')
  await expect(summary.locator('.mod-badge__state')).toHaveText('Enabled status not recorded')
  if (isMobile) await summary.tap()
  else {
    await summary.focus()
    await page.keyboard.press('Enter')
  }
  await expect(help).toHaveAttribute('open', '')
  await expect(help).toContainText('This entry comes from the Equipment Expansion mod.')
  await expect(help).toContainText("This snapshot does not record whether the mod was enabled.")
  await expect(help).toContainText("This label does not check slot compatibility.")
  await expect(help).toContainText('then capture a new character snapshot')
  expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await help.getByRole('link', { name: 'Playthrough game settings', exact: true }).click()
  const settings = page.getByRole('region', { name: 'Data & Settings', exact: true })
  await expect(settings.getByRole('combobox', { name: 'Game version', exact: true })).toHaveCount(0)
  await openCurrentGameSetup(settings)
  await openSwitchModPacks(settings)
  await expect(settings.getByRole('combobox', { name: 'Equipment Expansion', exact: true })).toHaveValue('unknown')
  await settings.getByRole('combobox', { name: 'Equipment Expansion', exact: true }).selectOption('enabled')
  await saveAndApplyGameSetup(settings)
  await expect(page.getByText('Saved locally', { exact: true })).toBeAttached()
  await settings.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/characters/id/~${CHARACTER}$`))
  await expect(summary.locator('[data-mod-badge="Equipment Expansion"] .badge')).toHaveText('Mod: Equipment Expansion')
  await expect(summary.locator('.mod-badge__state')).toHaveText('Enabled status not recorded')
  await expect(page.getByText('Slot context has changed', { exact: true })).toBeVisible()
  expect(selectedPlaythrough(await exportLocalData(page)).characters).toEqual(selectedPlaythrough(localData).characters)
})

test('Reference and pickers retain non-enabled mods at the bottom while recorded sheets keep their pinned context', async ({ page }) => {
  let localData = updateGameSetupRevision(createTestLocalData(), { sourceRevisionId: TEST_GAME_SETUP_REVISION_ID, mods: known(['Doge Shield']), disabledMods: known(['Equipment Expansion']), catalogLock: { [DEFAULT_CATALOG.id]: DEFAULT_CATALOG.revisionId, [OBSERVATIONS.id]: OBSERVATIONS.revisionId } })
  localData = setPlaythroughGameSetup(localData, { gameSetupRevisionId: localData.planningGameSetupRevisionId!, now: TEST_NOW })
  localData = createCharacter(localData, { id: CHARACTER, name: 'Synthetic Rowan', now: TEST_NOW })
  localData = captureCharacter(localData, { characterId: CHARACTER, level: known(12), displayedStats: {}, equipment: { [HAND_SLOT]: SHIELD }, note: 'Synthetic mod observation', now: TEST_NOW })
  localData = captureCharacter(localData, { characterId: CHARACTER, level: known(14), displayedStats: {}, equipment: { [HAND_SLOT]: SHIELD }, note: 'Synthetic later mod observation', now: '2026-01-03T00:00:00.000Z' })
  localData = { ...localData, changes: [] }
  await page.goto('/')
  await skipInitialModSetup(page)
  await importBackup(page, backup(localData), selectedPlaythrough(localData).label)
  let palette = await search(page, 'Doge Shield')
  await expect(palette.locator('.universal-search__result')).toHaveCount(1)
  await page.keyboard.press('Escape')
  palette = await search(page, 'Heavy Edge')
  await expect(palette.locator('.universal-search__result')).toHaveCount(1)
  await page.keyboard.press('Escape')
  const settings = await dataPanel(page)
  await openCurrentGameSetup(settings)
  await openSwitchModPacks(settings)
  await expect(settings.getByRole('combobox', { name: 'Doge Shield', exact: true })).toHaveValue('enabled')
  await settings.getByRole('combobox', { name: 'Doge Shield', exact: true }).selectOption('disabled')
  await settings.getByRole('combobox', { name: 'Bloodmage', exact: true }).selectOption('enabled')
  await settings.getByRole('combobox', { name: 'Equipment Expansion', exact: true }).selectOption('unknown')
  await saveAndApplyGameSetup(settings)
  await expect(page.getByText('Saved locally', { exact: true })).toBeAttached()
  await settings.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await page.goto(`/#/characters/${CHARACTER}/current`)
  await expect(page.locator('.member-slot-warning [data-mod-badge="Doge Shield"][data-mod-state="enabled"]')).toBeVisible()
  await page.locator('.member-record > summary').filter({ hasText: 'Observation details' }).click()
  await expect(page.locator('.recorded-sheet')).toContainText('Equipment Expansion')
  await page.getByRole('link', { name: 'Doge Shield', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Doge Shield', exact: true })).toBeVisible()
  await expect(page.getByText('Mod: Doge Shield', { exact: true })).toBeVisible()
  await expect(page.locator('[data-mod-badge="Doge Shield"][data-mod-state="disabled"]')).toContainText('Disabled')
  await page.goto('/#/reference')
  await waitForPlannerReady(page)
  const referenceSearch = page.getByRole('searchbox', { name: 'Search reference', exact: true })
  if (!await referenceSearch.isVisible()) await page.getByRole('button', { name: /Refine|Filters/ }).click()
  await referenceSearch.fill('Doge Shield')
  await expect(page.locator('a.reference-card')).toHaveCount(1)
  await expect(page.locator('a.reference-card')).toHaveAttribute('data-mod-state', 'disabled')
  await referenceSearch.fill('Heavy Edge')
  await expect(page.locator('a.reference-card')).toHaveCount(1)
  await expect(page.locator('a.reference-card').getByText('Mod: Equipment Expansion', { exact: true })).toBeVisible()
  await expect(page.locator('a.reference-card')).toContainText('Enabled status not recorded')
  palette = await search(page, 'Doge Shield')
  await expect(palette.locator('.universal-search__result')).toHaveCount(1)
  await page.keyboard.press('Escape')
  palette = await search(page, 'Bloodmage')
  const bloodmageResult = palette.locator('.universal-search__result').filter({ hasText: 'Bloodmage' })
  await expect(bloodmageResult).toHaveCount(1)
  await expect(bloodmageResult.locator('[data-mod-badge="Bloodmage"][data-mod-state="enabled"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.goto(`/#/characters/${CHARACTER}/current`)
  await page.getByRole('button', { name: 'Capture snapshot', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'Capture character snapshot', exact: true })
  await form.getByRole('button', { name: 'Choose Hand', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Choose Hand', exact: true })
  await picker.getByRole('button', { name: /^Unknown/ }).click()
  await form.getByRole('button', { name: 'Choose Hand', exact: true }).click()
  await picker.getByRole('searchbox').fill('Doge Shield')
  const shieldResults = picker.locator('[data-definition-result="true"]').filter({ hasText: 'Doge Shield' })
  await expect(shieldResults).toHaveCount(1)
  const observationSource = `${OBSERVATIONS.id} · revision ${OBSERVATIONS.revisionId}`
  // An imported observation must never masquerade as a packaged vanilla definition
  await expect(shieldResults.getByTitle(`${DEFAULT_CATALOG.id} · revision ${DEFAULT_CATALOG.revisionId}`)).toHaveCount(0)
  const shieldSource = shieldResults.getByTitle(observationSource, { exact: true })
  await expect(shieldSource).toHaveCount(1)
  await expect(shieldSource).toHaveText('Imported catalog')
  await expect(shieldResults).not.toContainText(OBSERVATIONS.id)
  await expect(shieldResults).toHaveAttribute('data-mod-state', 'disabled')
  await expect(shieldResults).toBeEnabled()
  await picker.getByRole('searchbox').fill('Heavy Edge')
  const bladeSource = picker.locator('[data-definition-result="true"]').filter({ hasText: 'Heavy Edge' }).getByTitle(observationSource, { exact: true })
  await expect(bladeSource).toHaveCount(1)
  await expect(bladeSource).toHaveText('Imported catalog')
  await page.keyboard.press('Escape')
  await form.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await page.getByRole('button', { name: 'Compare snapshots', exact: true }).click()
  await page.getByLabel('Show unchanged fields', { exact: true }).check()
  await expect(page.getByRole('region', { name: 'Hand', exact: true }).locator('[data-mod-badge="Doge Shield"][data-mod-state="enabled"]')).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const panel = await dataPanel(page)
  await panel.getByRole('button', { name: 'Import & Backup', exact: true }).click()
  const downloaded = page.waitForEvent('download')
  if (!await panel.getByRole('button', { name: 'Export planner ZIP', exact: true }).isVisible()) await panel.getByText("What's included in a backup?", { exact: true }).click()
  await panel.getByRole('button', { name: 'Export planner ZIP', exact: true }).click()
  const bytes = await readFile((await (await downloaded).path())!)
  const saved = (JSON.parse(strFromU8(unzipSync(bytes)['bundle.json'])) as { localData: LocalData }).localData
  expect(selectedPlaythrough(saved).characters).toEqual(selectedPlaythrough(localData).characters)
  expect(saved.gameSetups[saved.planningGameSetupRevisionId!].disabledMods).toEqual(known(['Doge Shield']))
  expect(saved.gameSetups[localData.planningGameSetupRevisionId!].mods).toEqual(known(['Doge Shield']))
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await importBackup(page, bytes, selectedPlaythrough(saved).label)
  await page.reload()
  await waitForPlannerReady(page)
  palette = await search(page, 'Doge Shield')
  await expect(palette.locator('.universal-search__result')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.goto(`/#/characters/${CHARACTER}/current`)
  await expect(page.locator('.member-slot-warning [data-mod-badge="Doge Shield"][data-mod-state="enabled"]')).toBeVisible()
  await page.goto('/#/reference?kind=class')
  await expect(page.getByRole('heading', { name: 'Barbarian', exact: true })).toBeVisible()
  const referenceStates = await page.locator('a.reference-card').evaluateAll(elements => elements.map(element => element.getAttribute('data-mod-state')))
  const firstInactiveReference = referenceStates.findIndex(value => value !== null && value !== 'enabled')
  expect(firstInactiveReference).toBeGreaterThan(0)
  expect(referenceStates.slice(firstInactiveReference).every(value => value !== null && value !== 'enabled')).toBe(true)
  palette = await search(page, 'shield')
  await expect(palette.locator('.universal-search__result').first()).toBeVisible()
  const searchStates = await palette.locator('.universal-search__result').evaluateAll(elements => elements.map(element => element.getAttribute('data-mod-state')))
  const firstInactiveSearch = searchStates.findIndex(value => value !== null && value !== 'enabled')
  expect(firstInactiveSearch).toBeGreaterThan(0)
  expect(searchStates.slice(firstInactiveSearch).every(value => value !== null && value !== 'enabled')).toBe(true)
  await page.keyboard.press('Escape')
})

test('fixed Switch choices start unknown, apply the confirmed setup, and recover an offline save failure', { tag: MOBILE_TEST_TAG }, async ({ page, context }, testInfo) => {
  const externalRequests: string[] = []
  const appOrigin = new URL(test.info().project.use.baseURL!).origin
  page.on('request', request => { if (new URL(request.url()).origin !== appOrigin) externalRequests.push(request.url()) })
  await page.goto('/')
  await skipInitialModSetup(page)
  let panel = await dataPanel(page)
  await panel.getByRole('button', { name: 'Offline & Storage', exact: true }).click()
  const prepare = panel.getByRole('button', { name: 'Prepare for offline use', exact: true })
  if (await prepare.isVisible()) await prepare.click()
  await expectOfflineReady(panel)
  await openCurrentGameSetup(panel)
  await openSwitchModPacks(panel)
  await expect(panel.locator('textarea')).toHaveCount(0)
  await expect(panel.locator('.game-setup-mods > summary')).toContainText('0 imported versions enabled')
  await openGameSetupSection(panel, 'Game context')
  const platform = panel.getByRole('combobox', { name: 'Platform', exact: true })
  const version = panel.getByRole('combobox', { name: /^Game version/ })
  const mode = panel.getByRole('combobox', { name: 'Game mode', exact: true })
  await expect(platform.locator('option')).toHaveText(['Unknown', 'Nintendo Switch', 'Windows', 'macOS', 'Linux', 'PC (platform unspecified)'])
  await expect(version.locator('option')).toHaveText(['Unknown', CURRENT_GAME_VERSION, '1.6.6.0'])
  await expect(version).toHaveValue(CURRENT_GAME_VERSION)
  await expect(mode.locator('option')).toHaveText(['Unknown', 'Standard', 'Vanilla', 'Chaos'])
  await expect(panel.getByLabel('Exact game version', { exact: true })).toHaveCount(0)
  await platform.selectOption('Nintendo Switch')
  await expect(version.locator('option')).toHaveText(['Unknown', CURRENT_GAME_VERSION, '1.6.6.0'])
  await platform.selectOption('Windows')
  await version.selectOption(CURRENT_GAME_VERSION)
  await expect(version).toHaveValue(CURRENT_GAME_VERSION)
  await platform.selectOption('PC')
  await expect(version.locator('option')).toHaveText(['Unknown', CURRENT_GAME_VERSION, '1.6.6.0'])
  for (const pack of SWITCH_MOD_PACKS) {
    const group = panel.locator('.game-setup-mod-pack').filter({ hasText: pack.name })
    await expect(group.locator(':scope > summary small')).toHaveText(`0 of ${pack.mods.length} enabled · ${pack.mods.length} need review`)
    await expect(group.getByRole('combobox')).toHaveCount(pack.mods.length)
    for (const name of pack.mods) await expect(group.getByRole('combobox', { name: name, exact: true })).toHaveValue('unknown')
  }
  await panel.getByLabel('Game Setup label', { exact: false }).fill('Synthetic Switch choices')
  await panel.getByText('Nintendo preset', { exact: true }).click()
  await panel.getByRole('button', { name: 'Apply Nintendo mod preset', exact: true }).click()
  for (const name of CONFIRMED_SWITCH_MOD_SETUP.enabledMods) await expect(panel.getByRole('combobox', { name: name, exact: true })).toHaveValue('enabled')
  for (const name of CONFIRMED_SWITCH_MOD_SETUP.disabledMods) await expect(panel.getByRole('combobox', { name: name, exact: true })).toHaveValue('disabled')
  await expect(platform).toHaveValue('PC')
  await expect(version).toHaveValue(CURRENT_GAME_VERSION)
  const shield = panel.getByRole('combobox', { name: 'Doge Shield', exact: true })
  await shield.focus()
  await shield.press('d')
  await shield.press('Tab')
  await expect(shield).toHaveValue('disabled')
  await panel.getByRole('combobox', { name: 'Pointier Hat', exact: true }).selectOption('unknown')
  await expect(panel.getByRole('combobox', { name: 'Bloodmage', exact: true })).toHaveValue('enabled')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(await panel.locator('.game-setup-mod-choice select').evaluateAll(controls => controls.every(control => {
    const bounds = control.getBoundingClientRect()
    return bounds.height >= 44 && bounds.x >= 0 && bounds.right <= innerWidth
  }))).toBe(true)
  await context.setOffline(true)
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') { IDBObjectStore.prototype.put = original; throw new DOMException('Synthetic storage failure', 'QuotaExceededError') }
      return original.apply(this, args)
    }
  })
  await panel.getByRole('button', { name: /^(Create Game Setup|Save Game Setup)$/ }).click()
  await expect(panel.getByText('Game Setup not saved', { exact: true })).toBeVisible()
  await openSwitchModPacks(panel)
  await expect(shield).toHaveValue('disabled')
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('settings-save-failure.png') })
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await page.getByRole('button', { name: 'Retry save', exact: true }).click()
  await expect(page.getByText('Saved locally', { exact: true })).toBeAttached()
  panel = await dataPanel(page)
  await panel.getByRole('button', { name: 'Saved Setups', exact: true }).click()
  await panel.locator('.game-setup-library__item').filter({ has: page.getByRole('heading', { name: 'Synthetic Switch choices', exact: true }) }).getByRole('button', { name: 'Edit setup', exact: true }).click()
  await applySavedGameSetup(panel)
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await page.reload()
  await waitForPlannerReady(page)
  panel = await dataPanel(page)
  await openCurrentGameSetup(panel)
  await openSwitchModPacks(panel)
  await expect(panel.getByRole('combobox', { name: 'Doge Shield', exact: true })).toHaveValue('disabled')
  await expect(panel.getByRole('combobox', { name: 'Pointier Hat', exact: true })).toHaveValue('unknown')
  await expect(panel.getByRole('combobox', { name: 'Bloodmage', exact: true })).toHaveValue('enabled')
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  const saved = await exportLocalData(page)
  expect(saved.gameSetups[saved.planningGameSetupRevisionId!].mods).toEqual(known(CONFIRMED_SWITCH_MOD_SETUP.enabledMods.filter(name => name !== 'Doge Shield' && name !== 'Pointier Hat')))
  expect(saved.gameSetups[saved.planningGameSetupRevisionId!].disabledMods).toEqual(known([...CONFIRMED_SWITCH_MOD_SETUP.disabledMods, 'Doge Shield']))
  expect(externalRequests).toEqual([])
  await context.setOffline(false)
})

test('Switch selections retain other imported names and unrelated conflicting claims', async ({ page }) => {
  let localData = updateGameSetupRevision(createTestLocalData(), {
    sourceRevisionId: TEST_GAME_SETUP_REVISION_ID,
    mods: { state: 'conflicting', claims: [{ value: ['Doge Shield', 'Synthetic imported mod'], sources: [] }, { value: ['Tempest'], sources: [] }] },
    disabledMods: known(['Synthetic disabled mod']),
  })
  localData = setPlaythroughGameSetup(localData, { gameSetupRevisionId: localData.planningGameSetupRevisionId!, now: TEST_NOW })
  await page.goto('/')
  await skipInitialModSetup(page)
  await importBackup(page, backup(localData), selectedPlaythrough(localData).label)
  const panel = await dataPanel(page)
  await openCurrentGameSetup(panel)
  await openSwitchModPacks(panel)
  await expect(panel.getByRole('combobox', { name: 'Doge Shield', exact: true })).toHaveValue('conflicting')
  await expect(panel.getByRole('region', { name: 'Custom mod choices' })).toBeVisible()
  await expect(panel).toContainText('Synthetic imported mod')
  await expect(panel).toContainText('Synthetic disabled mod')
  await panel.getByRole('combobox', { name: 'Doge Shield', exact: true }).selectOption('disabled')
  await panel.getByRole('combobox', { name: 'Bloodmage', exact: true }).selectOption('enabled')
  await expect(panel.getByRole('combobox', { name: 'Tempest', exact: true })).toHaveValue('conflicting')
  await saveAndApplyGameSetup(panel)
  await expect(page.getByText('Saved locally', { exact: true })).toBeAttached()
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await page.reload()
  await waitForPlannerReady(page)
  const saved = await exportLocalData(page)
  expect(saved.gameSetups[saved.planningGameSetupRevisionId!].mods).toEqual({ state: 'conflicting', claims: [{ value: ['Synthetic imported mod', 'Bloodmage'], sources: [] }, { value: ['Tempest', 'Bloodmage'], sources: [] }] })
  expect(saved.gameSetups[saved.planningGameSetupRevisionId!].disabledMods).toEqual(known(['Synthetic disabled mod', 'Doge Shield']))
  expect(saved.gameSetups[localData.planningGameSetupRevisionId!]).toEqual(localData.gameSetups[localData.planningGameSetupRevisionId!])
})

for (const state of ['enabled', 'disabled', 'unknown', 'conflicting'] as const) {
  test(`build mod choices remain selectable with ${state} state from the pinned Game Setup`, async ({ page }) => {
    const original = createTestLocalData()
    const setup = original.gameSetups[TEST_GAME_SETUP_REVISION_ID]
    const mods = state === 'enabled' ? known(['Bloodmage']) : state === 'conflicting' ? { state: 'conflicting' as const, claims: [{ value: ['Bloodmage'], sources: [] }, { value: [], sources: [] }] } : { state: 'unknown' as const }
    const disabledMods = state === 'disabled' ? known(['Bloodmage']) : { state: 'unknown' as const }
    let localData = addTestBuild({ ...original, gameSetups: { ...original.gameSetups, [setup.id]: { ...setup, mods, disabledMods, catalogLock: { [DEFAULT_CATALOG.id]: DEFAULT_CATALOG.revisionId, [OBSERVATIONS.id]: OBSERVATIONS.revisionId } } } }, 'synthetic-pinned-mod-build', '', {})
    localData = updateGameSetupRevision(localData, { sourceRevisionId: setup.id, mods: state === 'enabled' ? known([]) : known(['Bloodmage']), disabledMods: state === 'enabled' ? known(['Bloodmage']) : known([]) })
    await page.goto('/')
    await skipInitialModSetup(page)
    await importBackup(page, backup(localData), selectedPlaythrough(localData).label)
    await page.goto('/#/builds/library')
    await page.getByRole('button', { name: 'synthetic-pinned-mod-build', exact: true }).click()
    const picker = page.getByRole('combobox', { name: 'Class', exact: true })
    await picker.click()
    const list = page.getByRole('listbox', { name: 'Choose Class', exact: true })
    await expect(list.getByRole('option').filter({ hasText: 'Warrior' }).first()).toBeVisible()
    await picker.fill('Bloodmage')
    const choice = list.getByRole('option').filter({ has: page.locator('strong', { hasText: /^Bloodmage$/ }) }).filter({ has: page.locator('[data-mod-badge="Bloodmage"]') })
    await expect(choice).toBeVisible()
    await picker.fill('')
    await openBuildPickerFilters(page)
    const includeUnavailable = buildPickerPanel(page, 'Class').getByRole('checkbox', { name: 'Include disabled or unconfirmed mods', exact: true })
    await expect(includeUnavailable).toBeChecked()
    const states = await list.getByRole('option').filter({ has: page.locator('.picker-result__heading') }).evaluateAll(elements => elements.map(element => element.getAttribute('data-mod-state')))
    const firstInactive = states.findIndex(value => value !== null && value !== 'enabled')
    expect(firstInactive).toBeGreaterThan(0)
    expect(states.slice(firstInactive).every(value => value !== null && value !== 'enabled')).toBe(true)
    await includeUnavailable.uncheck()
    const scopedStates = await list.getByRole('option').filter({ has: page.locator('.picker-result__heading') }).evaluateAll(elements => elements.map(element => element.getAttribute('data-mod-state')))
    expect(scopedStates.every(value => value === null || value === 'enabled')).toBe(true)
    await picker.fill('Bloodmage')
    await expect(choice).toHaveCount(state === 'enabled' ? 1 : 0)
    await includeUnavailable.check()
    await expect(choice).toHaveAttribute('data-mod-state', state)
    await expect(choice).not.toContainText('Enabled status not recorded')
    await expect(choice.locator('.mod-badge__state')).toHaveCount(0)
    await expect(choice).toBeEnabled()
    if (state === 'enabled') {
      await expect(choice.locator('.picker-result__mod-reason')).toHaveCount(0)
    } else {
      await expect(choice).toContainText("Build's Game Setup")
      await expect(choice).toContainText('You can still select it')
      expect(await choice.locator(':scope > :first-child').evaluate(element => getComputedStyle(element).filter)).toBe('grayscale(1)')
    }
    await choice.click()
    if (state === 'enabled') { await expect(picker).toHaveValue('Bloodmage'); return }
    const confirmation = page.getByRole('dialog', { name: 'Enable Bloodmage?', exact: true })
    await expect(confirmation).toBeVisible()
    await expect(picker).toHaveValue('')
    await confirmation.getByRole('button', { name: 'Enable and select Bloodmage', exact: true }).click()
    await expect(picker).toHaveValue('Bloodmage')
  })
}
