import { recordKey } from '../src/ui/navigation/segments'
import { CURRENT_NATIVE_SOURCE_ID, CURRENT_NATIVE_SOURCE_LABEL } from './reference-helpers'
import { createPersonalDefinition } from '../src/domain'
import { DEFAULT_REFERENCE_ROUTE_STATE, formatReferenceRoute } from '../src/ui/route-state'
import { CURRENT_CATALOG } from '../src/catalog/bundled'
import { referenceGuidance } from '../src/catalog/reference-guidance'
import { MOBILE_TEST_TAG } from './test-tags'
import { selectedPlaythrough, createBlankPlaythrough, waitForPlannerReady, readLocalData, replacePlannerFixture } from './local-data-helpers'
import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import type { LocalData } from '../src/domain/types'

const COMPACT_REFERENCE_VIEWPORT_HEIGHT_PX = 480

async function navigate(page: Page, destination: string) {
  await page.getByRole(destination === 'Progress' ? 'button' : 'link', { name: new RegExp(`^${destination}$`) }).filter({ visible: true }).click()
}

async function openData(page: Page) {
  await page.getByRole('link', { name: /^(Data & Settings|Open data and settings)$/ }).filter({ visible: true }).click()
  return page.getByRole('region', { name: 'Data & Settings', exact: true })
}

async function exportLocalData(page: Page): Promise<LocalData> {
  const panel = await openData(page)
  await panel.getByRole('button', { name: 'Import & Backup', exact: true }).click()
  const downloaded = page.waitForEvent('download')
  if (!await panel.getByRole('button', { name: 'Export planner ZIP', exact: true }).isVisible()) await panel.getByText("What's included in a backup?", { exact: true }).click()
  await panel.getByRole('button', { name: 'Export planner ZIP', exact: true }).click()
  const path = await (await downloaded).path()
  if (!path) throw new Error('Expected a completed backup download')
  const entries = unzipSync(await readFile(path))
  const bundle = JSON.parse(strFromU8(entries['bundle.json']!)) as { localData: LocalData }
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  return bundle.localData
}

async function setHash(page: Page, hash: string) {
  await page.evaluate((nextHash) => { window.location.hash = nextHash }, hash)
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(hash)
}

async function expectActiveDialog(page: Page, title: string) {
  await expect.poll(() => page.evaluate(() => {
    const dialog = document.activeElement?.closest('dialog[open], [role="dialog"][popover]')
    if (!dialog) return null
    const labelledBy = dialog.getAttribute('aria-labelledby')
    if (labelledBy) return document.getElementById(labelledBy)?.textContent?.trim() ?? null
    return dialog.getAttribute('aria-label') ?? dialog.querySelector('h1, h2, h3')?.textContent?.trim() ?? null
  })).toBe(title)
}

async function addInventoryItem(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add item', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'Add inventory item', exact: true })
  await form.getByRole('button', { name: 'Enter an unlisted item', exact: true }).click()
  await form.getByRole('textbox', { name: 'Item name', exact: true }).fill(name)
  await form.getByRole('button', { name: 'Add item', exact: true }).click()
  await expect(form).not.toBeVisible()
}

async function addProgressRecord(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add other class', exact: true }).first().click()
  const form = page.getByRole('dialog', { name: 'Add other class progress', exact: true })
  await form.getByRole('textbox', { name: 'Class display name', exact: true }).fill(name)
  await form.getByLabel('Mastery state').selectOption('unlocked')
  await form.getByRole('button', { name: 'Save progress', exact: true }).click()
  await expect(form).not.toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await page.goto('/#/inventory')
  await waitForPlannerReady(page)
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible()
  await createBlankPlaythrough(page)
})

test('inventory edit routes hydrate exact records and reject missing identities', async ({ page }) => {
  await addInventoryItem(page, 'Synthetic inventory alpha')
  await addInventoryItem(page, 'Synthetic inventory beta')
  const initial = await exportLocalData(page)
  const alpha = Object.values(selectedPlaythrough(initial).inventory).find((entry) => entry.observedName === 'Synthetic inventory alpha')!
  const beta = Object.values(selectedPlaythrough(initial).inventory).find((entry) => entry.observedName === 'Synthetic inventory beta')!

  const alphaHash = `#/inventory/${recordKey(alpha.id, 'inventory')}/edit`
  const betaHash = `#/inventory/${recordKey(beta.id, 'inventory')}/edit`
  await setHash(page, alphaHash)
  const editor = page.getByRole('dialog', { name: 'Edit inventory observation', exact: true })
  await expect(editor.getByRole('button', { name: 'Choose Item definition', exact: true })).toContainText('Synthetic inventory alpha')
  await editor.getByRole('button', { name: 'Customize display name', exact: true }).click()
  await expect(editor.getByRole('textbox', { name: 'Display name', exact: true })).toHaveValue('Synthetic inventory alpha')
  await editor.getByRole('textbox', { name: 'Display name', exact: true }).fill('Unsaved alpha draft')

  await page.evaluate(hash => { window.location.hash = hash }, betaHash)
  await expect(editor.getByText('Unsaved inventory observation', { exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(alphaHash)
  await expect(editor.getByRole('textbox', { name: 'Display name', exact: true })).toHaveValue('Unsaved alpha draft')
  await editor.getByRole('button', { name: 'Discard draft', exact: true }).click()
  await expect(editor).not.toBeVisible()
  await setHash(page, betaHash)
  await expect(editor.getByRole('button', { name: 'Choose Item definition', exact: true })).toContainText('Synthetic inventory beta')
  await expect(editor.getByRole('textbox', { name: 'Display name', exact: true })).not.toBeVisible()
  await editor.getByRole('button', { name: 'Customize display name', exact: true }).click()
  await expect(editor.getByRole('textbox', { name: 'Display name', exact: true })).toHaveValue('Synthetic inventory beta')
  await editor.getByRole('textbox', { name: 'Display name', exact: true }).fill('Synthetic inventory beta updated')
  await editor.getByRole('button', { name: 'Save observation', exact: true }).click()
  await expect(editor).not.toBeVisible()

  const saved = await exportLocalData(page)
  expect(selectedPlaythrough(saved).inventory[alpha.id]?.observedName).toBe('Synthetic inventory alpha')
  expect(selectedPlaythrough(saved).inventory[beta.id]?.observedName).toBe('Synthetic inventory beta updated')

  await setHash(page, '#/inventory/~synthetic-missing-position/edit')
  await expect(page.getByText('Inventory entry unavailable', { exact: true })).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Edit inventory observation', exact: true })).not.toBeVisible()
})

test('progress edit routes hydrate exact records and reject missing identities', async ({ page }) => {
  await navigate(page, 'Progress')
  await page.locator('.rail').getByRole('link', { name: 'Class seals', exact: true }).click()
  await addProgressRecord(page, 'Synthetic progress alpha')
  await addProgressRecord(page, 'Synthetic progress beta')
  const initial = await exportLocalData(page)
  const alpha = Object.values(selectedPlaythrough(initial).progress).find((entry) => entry.displayName === 'Synthetic progress alpha')!
  const beta = Object.values(selectedPlaythrough(initial).progress).find((entry) => entry.displayName === 'Synthetic progress beta')!

  await setHash(page, `#/progress/records/${recordKey(alpha.id, 'progress')}/edit`)
  const editor = page.getByRole('dialog', { name: 'Edit progress record', exact: true })
  await expect(editor.getByRole('textbox', { name: 'Class display name', exact: true })).toHaveValue('Synthetic progress alpha')
  await editor.getByRole('textbox', { name: 'Class display name', exact: true }).fill('Unsaved progress alpha')

  await setHash(page, `#/progress/records/${recordKey(beta.id, 'progress')}/edit`)
  await expect(editor.getByRole('textbox', { name: 'Class display name', exact: true })).toHaveValue('Synthetic progress beta')
  await editor.getByRole('textbox', { name: 'Class display name', exact: true }).fill('Synthetic progress beta updated')
  await editor.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(editor).not.toBeVisible()

  const saved = await exportLocalData(page)
  expect(selectedPlaythrough(saved).progress[alpha.id]?.displayName).toBe('Synthetic progress alpha')
  expect(selectedPlaythrough(saved).progress[beta.id]?.displayName).toBe('Synthetic progress beta updated')

  await setHash(page, '#/progress/records/~synthetic-missing-record/edit')
  await expect(page.getByText('Progress record unavailable', { exact: true })).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Edit progress record', exact: true })).not.toBeVisible()
})

test('direct nested modal routes restore the top layer and close one layer at a time', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/inventory/new/pick/item-definition/definitions/new?q=Synthetic')
  await page.reload()
  const inventoryForm = page.getByRole('dialog', { name: 'Add inventory item', exact: true })
  const definitionPicker = page.getByRole('dialog', { name: 'Choose Item definition', exact: true })
  const definitionEditor = page.getByRole('dialog', { name: 'Create custom definition', exact: true })
  await expect(definitionEditor).toBeVisible()
  await expectActiveDialog(page, 'Create custom definition')

  await page.keyboard.press('Escape')
  await expect(definitionEditor).not.toBeVisible()
  await expect(definitionPicker).toBeVisible()
  await expectActiveDialog(page, 'Choose Item definition')

  await page.keyboard.press('Escape')
  await expect(definitionPicker).not.toBeVisible()
  await expect(inventoryForm).toBeVisible()
  await expectActiveDialog(page, 'Add inventory item')

  await page.goto('/#/settings/data/search?q=blade')
  await page.reload()
  const settings = page.getByRole('region', { name: 'Data & Settings', exact: true })
  const search = page.getByRole('dialog', { name: 'Search CryKit', exact: true })
  await expect(search).toBeVisible()
  await expectActiveDialog(page, 'Search CryKit')

  await page.keyboard.press('Escape')
  await expect(search).not.toBeVisible()
  await expect(settings).toBeVisible()
  await expect(page).toHaveURL(/#\/settings\/data$/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(settings).toBeVisible()
  const searchTrigger = page.getByRole('button', { name: /^(Search|Search CryKit)$/ }).filter({ visible: true })
  await searchTrigger.click()
  await expectActiveDialog(page, 'Search CryKit')
  await page.keyboard.press('Escape')
  await expect(searchTrigger).toBeFocused()
  await expect(settings.getByRole('link', { name: 'Back to previous page', exact: true })).toBeVisible()
})

test('Reference keeps long mod lists readable, bounded and searchable alongside custom definitions', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }, testInfo) => {
  // Exercise a list longer than the rendering limit without relying on the bundled wiki citations
  const modNames = Array.from({ length: 45 }, (_, index) => `Test mod ${String(index).padStart(2, '0')}`)
  let data = await readLocalData(page)
  for (const name of modNames) {
    data = createPersonalDefinition(data, { name: `${name} item`, kind: 'item', fields: { 'Source mod': { state: 'known', value: name } } })
  }
  await replacePlannerFixture(page, data)
  await navigate(page, 'Reference')
  if (isMobile) await page.getByRole('button', { name: /^Filters/ }).click()
  await page.getByRole('button', { name: 'Mod', exact: true }).click()
  const modSearch = page.getByRole('searchbox', { name: 'Search reference mods', exact: true })
  const mods = page.getByRole('group', { name: 'Reference mods filters', exact: true })
  if (!isMobile) {
    const viewport = page.viewportSize()!
    const facetPanel = page.locator('.facet-panel')
    for (const height of [viewport.height, COMPACT_REFERENCE_VIEWPORT_HEIGHT_PX]) {
      await page.setViewportSize({ width: viewport.width, height })
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      const headerBox = (await page.locator('.desktop-brand-header').boundingBox())!
      const panelBox = (await facetPanel.boundingBox())!
      expect(panelBox.height).toBeLessThanOrEqual(height)
      expect(panelBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
      expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(height)
      await modSearch.scrollIntoViewIfNeeded()
      await expect(modSearch).toBeInViewport()
      const searchBox = (await modSearch.boundingBox())!
      expect(searchBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
      expect(searchBox.y + searchBox.height).toBeLessThanOrEqual(height)
      await page.screenshot({ path: testInfo.outputPath('reference-filters-' + height + '.png') })
      await page.evaluate(() => window.scrollTo({ top: window.innerHeight, behavior: 'instant' }))
      const stickyBox = (await facetPanel.boundingBox())!
      expect(stickyBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
      expect(stickyBox.y + stickyBox.height).toBeLessThanOrEqual(height)
    }
    await page.setViewportSize(viewport)
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  }
  await expect(mods.getByRole('button', { name: /^Base game \(\d+\)$/ })).toHaveCount(1)
  const geometry = await mods.evaluate((element) => {
    const rows = [...element.querySelectorAll('button')].map((button) => button.getBoundingClientRect())
    return {
      clientHeight: element.clientHeight,
      clientWidth: element.clientWidth,
      scrollHeight: element.scrollHeight,
      scrollWidth: element.scrollWidth,
      heights: rows.map((row) => row.height),
      widths: rows.map((row) => row.width),
      gaps: rows.slice(1).map((row, index) => row.top - rows[index]!.bottom),
    }
  })
  expect(geometry.clientHeight).toBeLessThanOrEqual(320)
  expect(geometry.scrollHeight).toBeGreaterThan(geometry.clientHeight)
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth)
  expect(Math.min(...geometry.heights)).toBeGreaterThanOrEqual(44)
  expect(Math.min(...geometry.widths)).toBeGreaterThan(180)
  expect(Math.min(...geometry.gaps)).toBeGreaterThanOrEqual(5.5)

  const lastMod = modNames.at(-1)!
  const lastChoice = mods.getByRole('button', { name: `${lastMod} (1)`, exact: true })
  await expect(lastChoice).toHaveCount(0)
  await modSearch.fill(lastMod)
  await expect(lastChoice).toBeVisible()
  await lastChoice.click()
  await expect(page.locator('a.reference-card h3')).toHaveText([`${lastMod} item`])
  await mods.getByRole('button', { name: 'All', exact: true }).click()
  await page.getByRole('button', { name: 'Custom definitions & imports', exact: true }).click()
  const custom = page.getByRole('group', { name: 'Custom definitions and imports' })
  await expect(custom.getByRole('button')).toHaveCount(2)
  await custom.getByRole('button', { name: `Custom definitions (${modNames.length})`, exact: true }).click()
  await expect(page.locator('a.reference-card h3')).toHaveText(modNames.map(name => `${name} item`))
  await page.reload()
  const active = page.getByRole('group', { name: 'Active reference filters' })
  await active.getByRole('button', { name: 'Remove Custom definitions filter', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Acrobat Shoes', exact: true })).toBeVisible()
})

test('Reference hides redundant filters while existing source links remain exact and removable', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }) => {
  await navigate(page, 'Reference')
  if (isMobile) await page.getByRole('button', { name: /^Filters/ }).click()
  const filters = page.locator('.facet-panel')
  await expect(filters.getByRole('button', { name: 'Library details' })).toBeVisible()
  await expect(filters.getByRole('button', { name: /^(Source|Source mod|Mod|Custom definitions & imports)$/ })).toHaveCount(0)
  await expect(filters.getByRole('searchbox', { name: 'Search reference sources' })).toHaveCount(0)
  const active = page.getByRole('group', { name: 'Active reference filters' })
  const sourceRoute = (source: string) => formatReferenceRoute({ ...DEFAULT_REFERENCE_ROUTE_STATE, sources: [source] })
  await setHash(page, sourceRoute(CURRENT_NATIVE_SOURCE_ID))
  await expect(active.getByRole('button', { name: `Remove Source: ${CURRENT_NATIVE_SOURCE_LABEL} filter`, exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Acrobat Shoes', exact: true })).toBeVisible()
  const shard = CURRENT_CATALOG.entities['base:item:22']!
  const source = referenceGuidance(CURRENT_CATALOG, shard, 'destination')[0]!.sources[0]!.sourceId
  await setHash(page, sourceRoute(source))
  await expect(page.locator('a.reference-card h3')).toHaveText([shard.name])
  await page.locator('a.reference-card').click()
  await expect(page.getByRole('heading', { name: 'Arrival location', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Sources for Arrival location', exact: true }).click()
  await expect(page.locator(`a[href="${source}"]`)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: 'Reference results', exact: true }).click()
  await page.reload()
  await expect(page.locator('a.reference-card h3')).toHaveText([shard.name])
  await active.getByRole('button', { name: /^Remove Source: Community wiki/ }).click()
  await expect(active).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Acrobat Shoes', exact: true })).toBeVisible()
})
