import { recordKey } from '../src/ui/navigation/segments'
import { CURRENT_NATIVE_SOURCE_ID, CURRENT_NATIVE_SOURCE_LABEL } from './reference-helpers'
import { importSyntheticLibrary, SYNTHETIC_LIBRARY_ROOTS } from './mod-library-fixtures'
import { MOBILE_TEST_TAG } from './test-tags'
import { modContentFingerprint } from '../src/interchange/mod-content'
import { selectedPlaythrough, createBlankPlaythrough, waitForPlannerReady } from './local-data-helpers'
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

test('reference source options remain readable, bounded, and exact', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }, testInfo) => {
  await importSyntheticLibrary(page, false)
  await navigate(page, 'Reference')
  if (isMobile) await page.getByRole('button', { name: /^Filters/ }).click()
  await page.getByRole('button', { name: 'Source', exact: true }).click()
  const sourceSearch = page.getByRole('searchbox', { name: 'Search reference sources', exact: true })
  const sources = page.getByRole('group', { name: 'Reference source filters', exact: true })
  const escapedNativeSource = `${CURRENT_NATIVE_SOURCE_LABEL}. Full source: ${CURRENT_NATIVE_SOURCE_ID}. `.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const nativeSource = sources.getByRole('button', { name: new RegExp(`^${escapedNativeSource}\\d+ matches$`) })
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
      await sourceSearch.scrollIntoViewIfNeeded()
      await expect(sourceSearch).toBeInViewport()
      const searchBox = (await sourceSearch.boundingBox())!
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
  await expect(nativeSource).toBeVisible()
  const geometry = await sources.evaluate((element) => {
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

  // Definition facets use normalized content identity; raw file hashes belong to archive receipts
  const sourceId = `source:${await modContentFingerprint(new TextEncoder().encode(JSON.stringify(SYNTHETIC_LIBRARY_ROOTS[0]!)))}`
  await sourceSearch.fill(sourceId)
  await expect(sources.getByRole('button', { name: new RegExp(`^${sourceId} \\(\\d+\\)$`) })).toBeVisible()
  // This facet searches extraction provenance rather than projected gameplay labels
  await sourceSearch.fill(CURRENT_NATIVE_SOURCE_LABEL)
  await expect(nativeSource).toBeVisible()
})
