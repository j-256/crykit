import { expect, test, type Page } from '@playwright/test'
import { readLocalData, selectedPlaythrough, waitForPlannerReady } from './local-data-helpers'
import { MOBILE_TEST_TAG } from './test-tags'

async function inventory(page: Page) {
  return selectedPlaythrough(await readLocalData(page))
}

test.beforeEach(async ({ page }) => {
  await page.goto('/#/inventory')
  await waitForPlannerReady(page)
})

test('new stock dismisses when untouched and protects notes and favorite on Escape and Close', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  const before = await inventory(page)
  const add = page.getByRole('button', { name: 'Add item', exact: true })
  const sheet = page.getByRole('dialog', { name: 'Add inventory item', exact: true })
  const close = sheet.getByRole('button', { name: 'Close dialog', exact: true })
  const note = sheet.getByRole('textbox', { name: 'Note', exact: true })
  const favorite = sheet.getByRole('checkbox', { name: /^Favorite/ })
  const warning = sheet.getByRole('region', { name: 'Inventory navigation warning', exact: true })

  await add.click()
  await close.click()
  await expect(sheet).not.toBeVisible()

  await add.click()
  await note.fill('Synthetic unfinished note')
  await favorite.check()
  await page.keyboard.press('Escape')
  await expect(warning).toContainText('Unsaved inventory observation')
  await expect(warning).toBeFocused()
  await expect(warning.getByRole('button', { name: 'Discard draft', exact: true })).toBeInViewport()
  await expect(warning.getByRole('button', { name: 'Add item', exact: true })).toBeInViewport()
  await close.click()
  await expect(warning).toBeFocused()
  await expect(note).toHaveValue('Synthetic unfinished note')
  await expect(favorite).toBeChecked()
  await warning.getByRole('button', { name: 'Discard draft', exact: true }).click()
  await expect(sheet).not.toBeVisible()
  expect(await inventory(page)).toEqual(before)

  await add.click()
  await expect(note).toHaveValue('')
  await expect(favorite).not.toBeChecked()
  await favorite.check()
  await favorite.uncheck()
  await page.keyboard.press('Escape')
  await expect(sheet).not.toBeVisible()

  await add.click()
  await sheet.getByRole('button', { name: 'Enter an unlisted item', exact: true }).click()
  await sheet.getByRole('textbox', { name: 'Item name', exact: true }).fill('Synthetic campsite lantern')
  await note.fill('New stock observation')
  await favorite.check()
  await page.keyboard.press('Escape')
  await warning.getByRole('button', { name: 'Add item', exact: true }).click()
  await expect(sheet).not.toBeVisible()
  const after = await inventory(page)
  expect(Object.values(after.inventory).find(position => position.observedName === 'Synthetic campsite lantern')).toMatchObject({
    favorite: true, note: 'New stock observation', possession: 'unknown', quantity: { kind: 'unknown' },
  })
  expect(after.inventoryEvents).toEqual(before.inventoryEvents)
})

test('backdrop protects a quantity-only edit before saving current stock', async ({ page }) => {
  const before = await inventory(page)
  const sheet = page.getByRole('dialog', { name: 'Edit inventory observation', exact: true })
  await page.getByRole('button', { name: 'Edit Short Sword', exact: true }).click()
  const count = sheet.getByRole('spinbutton', { name: /^Current count/ })
  await count.fill('9')
  await page.mouse.click(2, 2)
  const warning = sheet.getByRole('region', { name: 'Inventory navigation warning', exact: true })
  await expect(warning).toContainText('Unsaved inventory observation')
  await expect(count).toHaveValue('9')
  await warning.getByRole('button', { name: 'Save observation', exact: true }).click()
  await expect(sheet).not.toBeVisible()
  const after = await inventory(page)
  expect(Object.values(after.inventory).filter(position => position.quantity.kind === 'exact' && position.quantity.value === 9)).toHaveLength(1)
  expect(after.inventoryEvents).toEqual(before.inventoryEvents)
})

test('nested Back returns to an event draft and failed history save keeps it available for retry', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  const before = await inventory(page)
  await page.getByRole('button', { name: 'Record event', exact: true }).first().click()
  const sheet = page.getByRole('dialog', { name: 'Record acquisition or loss', exact: true })
  const name = sheet.getByRole('textbox', { name: 'Item display name', exact: true })
  await name.fill('Synthetic historic keepsake')
  const draftUrl = page.url()
  await sheet.getByRole('button', { name: 'Choose Item reference', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Choose Item reference', exact: true })
  await expect(picker).toBeVisible()
  await page.evaluate(() => history.back())
  await expect(picker).not.toBeVisible()
  await expect(name).toHaveValue('Synthetic historic keepsake')

  await page.evaluate(() => history.back())
  await expect(page).toHaveURL(draftUrl)
  const warning = sheet.getByRole('region', { name: 'Inventory navigation warning', exact: true })
  await expect(warning).toContainText('Unsaved inventory event')
  await expect(name).toHaveValue('Synthetic historic keepsake')
  await page.keyboard.press('Escape')
  await expect(warning).toBeFocused()

  const save = warning.getByRole('button', { name: 'Save event', exact: true })
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') {
        IDBObjectStore.prototype.put = put
        throw new DOMException('Synthetic history save failure', 'QuotaExceededError')
      }
      return put.apply(this, args)
    }
  })
  await save.click()
  await expect(sheet.getByText('Event not saved', { exact: true })).toBeVisible()
  await expect(name).toHaveValue('Synthetic historic keepsake')
  expect(await inventory(page)).toEqual(before)
  await warning.getByRole('button', { name: 'Retry save', exact: true }).click()
  await expect(sheet).not.toBeVisible()

  const after = await inventory(page)
  expect(after.inventory).toEqual(before.inventory)
  const added = Object.values(after.inventoryEvents).filter(event => !before.inventoryEvents[event.id])
  expect(added).toHaveLength(1)
  expect(added[0]).toMatchObject({ observedName: 'Synthetic historic keepsake', kind: 'acquired', quantity: { state: 'unknown' } })
})
