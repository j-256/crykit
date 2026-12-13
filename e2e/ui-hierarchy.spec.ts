import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import type { LocalData } from '../src/domain/types'
import { createSaveEditorFixture } from '../src/domain/save-editor.fixture'
import { decodeCrystalSave, encodeCrystalSave } from '../src/interchange/crystal-save'
import { createBlankPlaythrough, selectedPlaythrough, skipInitialModSetup, waitForPlannerReady } from './local-data-helpers'
import { blockGuestSavePublication } from './save-write-failure'
import { MOBILE_TEST_TAG } from './test-tags'
import { BUNDLED_MOD_LIBRARY } from '../src/catalog/mod-library-metadata'

for (const { width, textSize } of [{ width: 320, textSize: '100%' }, { width: 390, textSize: '100%' }, { width: 390, textSize: '200%' }]) {
  test(`tracking controls fit at ${width}px with ${textSize} text`, { tag: MOBILE_TEST_TAG }, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    for (const { path, heading, action } of [
      { path: '/#/characters', heading: 'Characters', action: 'Add character' },
      { path: '/#/inventory', heading: 'Inventory', action: 'Record event' },
    ]) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
      await page.evaluate(async size => {
        document.documentElement.style.fontSize = size
        await document.fonts.ready
      }, textSize)

      const main = page.getByRole('main')
      const primary = main.getByRole('button', { name: action, exact: true }).first()
      await expect(primary).toBeInViewport({ ratio: 1 })
      await expect(page.locator('.bottom-nav [aria-current="page"] > span')).toBeInViewport({ ratio: 1 })
      await expect.poll(() => main.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
      const bounds = await page.evaluate(() => {
        const header = document.querySelector<HTMLElement>('.mobile-header')!
        const navigation = document.querySelector<HTMLElement>('.bottom-nav')!
        const headerBounds = header.getBoundingClientRect()
        const brand = header.querySelector('.brand__name')!.getBoundingClientRect()
        const clippedLabels = [...navigation.querySelectorAll(':is(a, button) > span')].filter(label => {
          const labelBounds = label.getBoundingClientRect()
          const buttonBounds = label.parentElement!.getBoundingClientRect()
          return labelBounds.left < buttonBounds.left - 1 || labelBounds.right > buttonBounds.right + 1 ||
            labelBounds.top < buttonBounds.top - 1 || labelBounds.bottom > buttonBounds.bottom + 1
        })
        return {
          documentOverflow: document.documentElement.scrollWidth - innerWidth,
          headerOverflow: header.scrollHeight - header.clientHeight,
          brandOverflow: Math.max(headerBounds.top - brand.top, brand.bottom - headerBounds.bottom),
          navigationOverflow: navigation.scrollWidth - navigation.clientWidth,
          clippedLabels: clippedLabels.map(label => label.textContent),
        }
      })
      expect(bounds.documentOverflow).toBeLessThanOrEqual(1)
      expect(bounds.headerOverflow).toBeLessThanOrEqual(1)
      expect(bounds.brandOverflow).toBeLessThanOrEqual(1)
      expect(bounds.navigationOverflow).toBeLessThanOrEqual(1)
      expect(bounds.clippedLabels).toEqual([])

      await page.keyboard.press('Tab')
      await primary.focus()
      await expect(primary).toBeFocused()
      await expect(primary).toBeInViewport({ ratio: 1 })
      expect(await primary.evaluate(element => element.matches(':focus-visible'))).toBe(true)
    }
  })
}
test('base-game onboarding and mobile navigation reach the primary planning controls', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }) => {
  await page.goto('/')
  const onboarding = page.getByRole('dialog', { name: 'Choose your mods', exact: true })
  // The chooser requires an available library; planning and navigation must also work without one
  if (BUNDLED_MOD_LIBRARY.length > 0) {
    await expect(onboarding).toBeVisible()
    await expect(onboarding.getByRole('searchbox', { name: 'Search mods', exact: true })).not.toBeVisible()
    await onboarding.getByRole('button', { name: 'Choose mods', exact: true }).press('Enter')
    await expect(onboarding.getByRole('searchbox', { name: 'Search mods', exact: true })).toBeFocused()
    await onboarding.getByRole('button', { name: 'Choose mods', exact: true }).click()
    await onboarding.getByRole('button', { name: 'Continue without mods', exact: true }).click()
    await expect(onboarding).not.toBeVisible()
  }
  if (isMobile) {
    const more = page.getByRole('button', { name: 'More destinations', exact: true })
    await more.click()
    const menu = page.getByRole('dialog', { name: 'Navigate CryKit', exact: true })
    await menu.getByRole('link', { name: 'Inventory', exact: true }).click()
    await expect(menu).not.toBeVisible()
    await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible()
    await more.click()
    await menu.getByRole('link', { name: 'Builds', exact: true }).click()
  }
  await page.getByRole('button', { name: 'New Build', exact: true }).click()
  const classPicker = page.getByRole('combobox', { name: 'Class', exact: true })
  await expect(classPicker).toBeVisible()
  if (isMobile) {
    const pickerBounds = await classPicker.boundingBox()
    const navigationBounds = await page.locator('.bottom-nav').boundingBox()
    expect(pickerBounds).not.toBeNull()
    expect(navigationBounds).not.toBeNull()
    expect(pickerBounds!.y + pickerBounds!.height).toBeLessThan(navigationBounds!.y)
  }
})

test('failed saves expose diagnostics on demand and export the retained transaction directly', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/')
  await skipInitialModSetup(page)
  await page.goto('/#/inventory')
  await createBlankPlaythrough(page)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function(...args: Parameters<typeof put>) {
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') throw new DOMException('Synthetic recovery test', 'QuotaExceededError')
      return put.apply(this, args)
    }
  })
  await page.getByRole('button', { name: 'Add item', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'Add inventory item', exact: true })
  await form.getByRole('button', { name: 'Enter an unlisted item', exact: true }).click()
  await form.getByRole('textbox', { name: 'Item name', exact: true }).fill('Synthetic direct recovery item')
  await form.getByRole('button', { name: 'Add item', exact: true }).click()
  await expect(page.getByText('Local save failed', { exact: true })).toBeAttached()
  await expect(form.getByRole('textbox', { name: 'Item name', exact: true })).toHaveValue('Synthetic direct recovery item')
  await form.getByRole('button', { name: 'Close form', exact: true }).click()
  const alert = page.locator('.global-save-alert')
  const diagnostics = alert.locator('.error-details')
  await expect(diagnostics.locator('code')).not.toBeVisible()
  await diagnostics.locator('summary').click()
  await expect(diagnostics.locator('code')).toContainText(/Error code storage-failure; diagnostic [\w-]+/)
  const download = page.waitForEvent('download')
  await alert.getByRole('button', { name: 'Export recovery backup', exact: true }).click()
  const file = await download
  const path = await file.path()
  if (!path) throw new Error('The recovery backup did not finish downloading')
  const entries = unzipSync(await readFile(path))
  const backup = JSON.parse(strFromU8(entries['bundle.json']!)) as { localData: LocalData }
  expect(Object.values(selectedPlaythrough(backup.localData).inventory)).toEqual([expect.objectContaining({ observedName: 'Synthetic direct recovery item', possession: 'unknown', quantity: { kind: 'unknown' } })])
  await expect(alert.getByRole('button', { name: 'Retry save', exact: true })).toBeEnabled()
  await page.reload()
  await expect(page.getByText('Synthetic direct recovery item', { exact: true })).not.toBeVisible()
})

test('backup help remains reachable in the page keyboard order', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/')
  await skipInitialModSetup(page)
  await page.goto('/#/inventory')
  await page.getByRole('link', { name: /^(Data & Settings|Open data and settings)$/ }).filter({ visible: true }).click()
  const panel = page.getByRole('region', { name: 'Data & Settings', exact: true })
  await panel.getByRole('button', { name: 'Export backup', exact: true }).focus()
  await page.keyboard.press('Tab')
  const help = panel.getByText("What's included in a backup?", { exact: true })
  await expect(help).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(panel.getByText('Includes saved planner records, exact source files, Editor and Save documents, unfinished drafts, file history and conflict alternatives. Authentication and recovery keys are excluded. Open forms must be saved first.', { exact: true })).toBeVisible()
  const plannerExport = panel.getByRole('button', { name: 'Export planner ZIP', exact: true })
  const restore = panel.getByRole('button', { name: /^Choose complete workspace backup Preview/ })
  const restoreFile = panel.getByLabel('Choose complete workspace backup', { exact: true })
  await page.keyboard.press('Tab')
  await expect(plannerExport).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(restore).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(restoreFile).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(restore).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(plannerExport).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(help).toBeFocused()
})

test('blocked navigation reveals recovery choices and retains deep editor fields', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }) => {
  await page.goto('/')
  await waitForPlannerReady(page)
  await skipInitialModSetup(page)
  await page.getByRole('link', { name: 'Save Editor', exact: true }).filter({ visible: true }).click()
  await page.getByLabel('Open Crystal Project save', { exact: true }).setInputFiles({ name: 'synthetic-navigation.sav', mimeType: 'application/octet-stream', buffer: Buffer.from(encodeCrystalSave(createSaveEditorFixture())) })
  const copper = page.getByLabel('Copper', { exact: true })
  await expect(copper).toBeEnabled()
  const restoreWrites = await blockGuestSavePublication(page)
  const warning = page.getByRole('region', { name: 'Resolve unsaved edits', exact: true })
  for (const value of ['456', '789']) {
    await copper.fill(value)
    if (isMobile) {
      await page.getByRole('button', { name: 'More destinations', exact: true }).click()
      await page.getByRole('dialog', { name: 'Navigate CryKit', exact: true }).getByRole('link', { name: 'Inventory', exact: true }).click()
    } else await page.getByRole('navigation', { name: 'Primary navigation', exact: true }).filter({ visible: true }).getByRole('link', { name: 'Inventory', exact: true }).click()
    await expect(copper).toHaveValue(value)
    await expect(warning).toBeFocused()
    const bounds = await warning.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.y + bounds!.height).toBeLessThan(page.viewportSize()!.height)
    await expect(warning.getByRole('button', { name: 'Save and continue', exact: true })).toBeVisible()
  }
  await expect(page.getByRole('button', { name: 'Export edited save', exact: true })).toBeDisabled()
  await expect(page.getByRole('heading', { name: 'Save Editor', exact: true })).toBeVisible()
  await expect(copper).toHaveValue('789')
  const downloads: string[] = []
  page.on('download', download => downloads.push(download.suggestedFilename()))
  await restoreWrites()
  await warning.getByRole('button', { name: 'Save and continue', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible()
  expect(downloads).toEqual([])
  await page.getByRole('link', { name: 'Save Editor', exact: true }).filter({ visible: true }).click()
  await expect(copper).toHaveValue('789')
  await expect(page.getByRole('region', { name: 'Draft and export', exact: true })).toContainText('The draft matches the original save')
  await page.getByRole('button', { name: 'Export edited save', exact: true }).click()
  await expect(page.getByText('Apply or discard pending fields and loadout choices before exporting. Unreviewed input has not been included in the draft.', { exact: true })).toBeVisible()
  await expect(copper).toHaveValue('789')
  await page.getByRole('button', { name: 'Apply currency', exact: true }).click()
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export edited save', exact: true }).click()
  const download = await downloading
  const path = await download.path()
  if (!path) throw new Error('The retained editor changes did not finish downloading')
  expect(decodeCrystalSave(await readFile(path)).header.currencyAmount).toBe(789)
  await expect(page.getByRole('heading', { name: 'Save Editor', exact: true })).toBeVisible()
})

test('skipping setup retires the old workspace before exposing controls for the next action', async ({ page }) => {
  await page.goto('/')
  const chooser = page.getByRole('dialog', { name: 'Choose your mods', exact: true })
  // Observe the first DOM update without the chooser. Retrying a locator would miss a transient stale workspace
  const closed = await chooser.evaluateHandle(dialog => {
    const original = document.querySelector('main')!
    const state = { closed: false, stale: false }
    const observer = new MutationObserver(() => {
      if (dialog.isConnected && dialog.hasAttribute('open')) return
      state.stale = original.isConnected
      state.closed = true
      observer.disconnect()
    })
    observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['open'] })
    return state
  })
  await chooser.getByRole('button', { name: 'Skip for now', exact: true }).click()
  await expect(chooser).not.toBeVisible()
  expect(await closed.jsonValue()).toEqual({ closed: true, stale: false })
  await waitForPlannerReady(page)
  await expect(page.getByRole('button', { name: 'New Build', exact: true })).toBeEnabled()
})

test('choosing both Workshop projects persists their order in a fresh Game Setup', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/')
  const chooser = page.getByRole('dialog', { name: 'Choose your mods', exact: true })
  await chooser.getByRole('button', { name: 'Choose mods', exact: true }).click()
  for (const name of ['Exp/Lxp Limiters', 'All Maps!!!']) {
    const input = chooser.getByRole('checkbox', { name, exact: true })
    await expect(input).not.toBeChecked()
    await input.check()
  }
  await chooser.getByRole('button', { name: 'Use selected mods' }).click()
  await chooser.getByRole('button', { name: 'Saving choices...', exact: true }).waitFor({ state: 'hidden' })
  await expect(chooser).not.toBeVisible()
  await page.goto('/#/map')
  await page.reload()
  const setup = page.getByRole('combobox', { name: 'Game Setup', exact: true })
  await expect(setup.getByRole('option', { name: 'Starter Game Setup', exact: true })).toBeAttached()
  await setup.selectOption({ label: 'Selected mods' })
  await expect(page.locator('.world-map-mods > summary')).toContainText('2 enabled')
  const order = page.locator('.world-map-enabled-mod')
  await expect(order.first()).toContainText('Exp/Lxp Limiters')
  await expect(order.last()).toContainText('All Maps!!!')
  await page.locator('.world-map-mods > summary').click()
  await expect(page.locator('.world-map-mod-choice')).toHaveCount(BUNDLED_MOD_LIBRARY.length)
  await expect(page.locator('.world-map-mod-choice').filter({ hasText: 'Bundled source' })).toHaveCount(BUNDLED_MOD_LIBRARY.length)
  await page.getByRole('searchbox', { name: 'Search map', exact: true }).fill('Masa')
  await page.getByRole('button', { name: 'Show Masa on map', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Map location details' })).toContainText('Exp/Lxp Limiters')
})
