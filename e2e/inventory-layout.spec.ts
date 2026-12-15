import { MOBILE_TEST_TAG } from './test-tags'
import { createBlankPlaythrough, waitForPlannerReady } from './local-data-helpers'
import { expect, test, type Page } from '@playwright/test'
import { EQUIPMENT_CATEGORIES } from '../src/ui/reference-categories'

async function revealInventoryFilters(page: Page, active = 0) {
  const disclosure = page.getByRole('button', { name: `Filters ${active} active`, exact: true })
  if (await disclosure.isVisible()) await disclosure.click()
}

test('mobile Inventory shows the first edit action and preserves filters across an edit', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/inventory')
  await waitForPlannerReady(page)
  const actions = page.locator('.inventory-row').first().getByRole('button', { name: /^Edit / })
  const filters = page.getByRole('button', { name: 'Filters 0 active', exact: true })
  await expect(filters).toBeVisible()
  await expect(filters).toHaveAttribute('aria-expanded', 'false')
  await expect(actions).toBeInViewport({ ratio: 1 })
  const actionBounds = await actions.boundingBox()
  const navigationBounds = await page.locator('.bottom-nav').boundingBox()
  expect(actionBounds!.y + actionBounds!.height).toBeLessThanOrEqual(navigationBounds!.y)

  await filters.click()
  await page.getByRole('button', { name: 'Owned', exact: true }).click()
  const active = page.getByRole('button', { name: 'Filters 1 active', exact: true })
  await expect(active).toHaveAttribute('aria-expanded', 'true')
  await page.goBack()
  await expect(filters).toBeVisible()
  await page.goForward()
  await expect(active).toHaveAttribute('aria-expanded', 'true')
  await active.click()
  await actions.click()
  const editor = page.getByRole('dialog', { name: 'Edit inventory observation', exact: true })
  await expect(editor).toBeVisible()
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(active).toHaveAttribute('aria-expanded', 'false')
  await active.click()
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await expect(filters).toBeVisible()

  await createBlankPlaythrough(page)
  await expect(page.getByRole('heading', { name: 'Record your first item', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add an item', exact: true })).toBeVisible()
  await expect(filters).toHaveCount(0)
})

test('inventory category filters use equipment identities while keeping readable labels', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/inventory')
  await waitForPlannerReady(page)
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible()
  await revealInventoryFilters(page)
  await page.getByRole('button', { name: 'Linked category: All categories', exact: true }).click()
  await page.getByRole('dialog', { name: 'Filter by linked category', exact: true }).getByRole('button', { name: 'Shields (1)', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Linked category: Shields', exact: true })).toBeVisible()
  await expect(page.locator('.inventory-item-label__name')).toHaveText(['Buckler'])
  expect(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('category')).toBe(EQUIPMENT_CATEGORIES.Shield.key)
  await page.reload()
  await waitForPlannerReady(page)
  await revealInventoryFilters(page, 1)
  await expect(page.getByRole('button', { name: 'Linked category: Shields', exact: true })).toBeVisible()
  await expect(page.locator('.inventory-item-label__name')).toHaveText(['Buckler'])
  await page.getByRole('button', { name: 'Linked category: Shields', exact: true }).click()
  await page.getByRole('dialog', { name: 'Filter by linked category', exact: true }).getByRole('button', { name: 'Swords (1)', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.inventory-item-label__name')).toHaveText(['Short Sword', 'Buckler'])
  await expect(page.getByRole('button', { name: 'Linked category: 2 selected', exact: true })).toBeVisible()
})

test('inventory filters stay compact and item artwork aligns with its label', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/inventory')
  await waitForPlannerReady(page)
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible()
  await revealInventoryFilters(page)

  const stateFilters = page.getByRole('group', { name: 'Inventory state', exact: true })
  expect(await stateFilters.evaluate((group) => {
    const bounds = group.getBoundingClientRect()
    return [...group.querySelectorAll('button')].every((button) => {
      const buttonBounds = button.getBoundingClientRect()
      return buttonBounds.left >= bounds.left - 1 && buttonBounds.right <= bounds.right + 1
    })
  })).toBe(true)

  await expect(page.getByRole('group', { name: 'Inventory category filters', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Linked category: All categories', exact: true }).click()
  const categoryDropdown = page.getByRole('dialog', { name: 'Filter by linked category', exact: true })
  await expect(categoryDropdown).toBeVisible()
  await expect(categoryDropdown.getByRole('button', { name: 'Heavy armor (1)', exact: true })).toBeVisible()
  await expect(categoryDropdown.getByRole('button', { name: 'Heavy Armor (1)', exact: true })).toHaveCount(0)
  await expect(categoryDropdown.getByRole('button', { name: 'Shields (1)', exact: true })).toBeVisible()
  await expect(categoryDropdown.getByRole('button', { name: 'Shield (1)', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')

  const sourceTrigger = page.getByRole('button', { name: 'Linked source: All sources', exact: true })
  await sourceTrigger.click()
  const sourceDropdown = page.getByRole('dialog', { name: 'Filter by linked source', exact: true })
  await expect(sourceDropdown).toBeVisible()
  await expect(sourceDropdown).not.toContainText('https://')
  const sourceBounds = await sourceDropdown.boundingBox()
  expect(sourceBounds).not.toBeNull()
  expect(sourceBounds!.x).toBeGreaterThanOrEqual(0)
  expect(sourceBounds!.x + sourceBounds!.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth))
  await page.keyboard.press('Escape')
  await expect(sourceTrigger).toBeFocused()

  const alignment = await page.locator('.inventory-item-label').first().evaluate((label) => {
    const artwork = label.querySelector<HTMLElement>('.game-icon, .wiki-sprite')
    const name = label.querySelector<HTMLElement>('.inventory-item-label__name')
    if (!artwork || !name) return null
    const artworkBounds = artwork.getBoundingClientRect()
    const nameBounds = name.getBoundingClientRect()
    return {
      centerDifference: Math.abs(artworkBounds.top + artworkBounds.height / 2 - (nameBounds.top + nameBounds.height / 2)),
      gap: nameBounds.left - artworkBounds.right,
      paddingTop: Number.parseFloat(getComputedStyle(artwork).paddingTop),
    }
  })
  expect(alignment).not.toBeNull()
  expect(alignment!.centerDifference).toBeLessThanOrEqual(3)
  expect(alignment!.gap).toBeGreaterThanOrEqual(8)
  expect(alignment!.paddingTop).toBeGreaterThanOrEqual(3)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('party demand and inventory controls remain readable at double text size on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto('/#/inventory')
  await waitForPlannerReady(page)
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = '200%'
    await document.fonts.ready
  })
  const row = page.locator('.inventory-row').filter({ has: page.getByRole('link', { name: 'Hemp Robe', exact: true }) })
  await expect(row).toContainText('Party needs 2 · Mira, Sol')
  const edit = row.getByRole('button', { name: 'Edit Hemp Robe' })
  await edit.scrollIntoViewIfNeeded()
  await expect(edit).toBeInViewport({ ratio: 1 })
  expect(await page.locator('.context-bar, .inventory-heading, .inventory-row, .inventory-toolbar, .gear-toggle').evaluateAll(elements =>
    elements.filter(element => element.scrollWidth > element.clientWidth + 1).map(element => element.className)
  )).toEqual([])
  await edit.click()
  await expect(page.getByRole('dialog', { name: 'Edit inventory observation' })).toBeVisible()
})
