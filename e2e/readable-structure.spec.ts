import { openClassGrowth } from './calculation-presentation-helpers'
import { expect, test } from '@playwright/test'
import { formatAppRoute } from '../src/ui/navigation/routes'
import type { PageRoute } from '../src/ui/navigation/types'
import { createBlankPlaythrough, waitForPlannerReady } from './local-data-helpers'
import { MOBILE_TEST_TAG } from './test-tags'

const route = (page: PageRoute) => '/' + formatAppRoute({ page, overlays: [], query: {} })

const outlinedPages: ReadonlyArray<{ page: PageRoute; title: string; section: string }> = [
  { page: { page: 'builds', view: 'build-new' }, title: 'New Build', section: 'Class & command' },
  { page: { page: 'inventory', view: 'list' }, title: 'Inventory', section: 'Acquisition & loss history' },
  { page: { page: 'settings', section: 'data' }, title: 'Data & Settings', section: 'Import or restore' },
  { page: { page: 'settings', section: 'history' }, title: 'Data & Settings', section: 'Undo latest saved change' },
  { page: { page: 'settings', section: 'storage' }, title: 'Data & Settings', section: 'Portable backup' },
  { page: { page: 'settings', section: 'credits' }, title: 'Data & Settings', section: 'Crystal Kit' },
  { page: { page: 'reference', view: 'list' }, title: 'Reference', section: 'Reference results' },
  { page: { page: 'map' }, title: 'World Map', section: 'In this view' },
]

test('primary sections and complementary landmarks have a meaningful outline', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }) => {
  await page.setViewportSize({ width: isMobile ? 390 : 1440, height: isMobile ? 844 : 900 })
  for (const fixture of outlinedPages) {
    await test.step(fixture.section, async () => {
      await page.goto(route(fixture.page))
      await expect(page.getByRole('heading', { level: 1, name: fixture.title, exact: true })).toBeVisible()
      await expect(page.getByRole('heading', { level: 2, name: fixture.section, exact: true })).toBeAttached()
      const levels = await page.getByRole('heading').evaluateAll(headings => headings.map(heading => Number(heading.tagName.slice(1))))
      expect(levels[0]).toBe(1)
      for (const [index, level] of levels.entries()) {
        if (index > 0) expect(level).toBeLessThanOrEqual(levels[index - 1]! + 1)
      }
      if (fixture.page.page === 'inventory') {
        const states = page.getByRole('group', { name: 'Inventory state', exact: true })
        const filters = page.getByRole('button', { name: /^Filters \d+ active$/ })
        if (await filters.isVisible()) await filters.click()
        await expect(states.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true')
      }
      if (fixture.page.page === 'reference' || fixture.page.page === 'map') {
        const label = fixture.page.page === 'reference' ? 'Reference filters' : 'Map details and filters'
        await expect(page.getByRole('complementary', { name: label, exact: true })).toBeVisible()
        await expect(page.getByRole('complementary')).toHaveCount(isMobile ? 1 : 2)
        if (!isMobile) await expect(page.getByRole('complementary', { name: 'CryKit sidebar', exact: true })).toBeVisible()
      }
      if (fixture.page.page === 'map') {
        await expect(page.getByRole('group', { name: 'Show sources', exact: true }).getByRole('checkbox', { name: 'Vanilla', exact: true })).toBeChecked()
      }
    })
  }

  await page.goto(route({ page: 'builds', view: 'build-new' }))
  await page.getByRole('combobox', { name: 'Class', exact: true }).fill('Rogue')
  const classes = page.getByRole('listbox', { name: 'Choose Class', exact: true })
  await classes.getByRole('option').filter({ has: page.getByText('Rogue', { exact: true }) }).filter({ hasText: 'base database' }).click({ timeout: 5_000 })
  await openClassGrowth(page)
  await expect(page.getByRole('heading', { level: 3, name: 'Rogue growth', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Checks & Notes', exact: true }).click()
  await expect(page.getByRole('heading', { level: 2, name: 'Checks & Notes', exact: true })).toBeAttached()
  await expect(page.getByRole('heading', { level: 3, name: 'Equipment checks', exact: true })).toBeVisible()
})

test('Reference facet values use readable type at the desktop viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(route({ page: 'reference', view: 'list' }))
  const definitionType = page.getByRole('button', { name: 'Definition type', exact: true })
  await expect(definitionType).toHaveCSS('font-size', '12px')
  await definitionType.click()
  const all = page.getByRole('button', { name: 'All types', exact: true })
  await expect(all).toHaveCSS('font-size', '12px')
  await expect(all).toHaveAttribute('aria-pressed', 'true')
})

test('scope, stock and navigation labels reflow on a narrow phone', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto(route({ page: 'inventory', view: 'list' }))
  await waitForPlannerReady(page)
  const scope = page.locator('.context-item__label').filter({ hasText: /^Playthrough$/i })
  const plan = page.locator('.context-item__label').filter({ hasText: /^Party Plan$/i })
  const owned = page.locator('.inventory-row .badge').filter({ hasText: /^Owned$/ }).first()
  const more = page.getByRole('button', { name: 'More destinations', exact: true })
  const selected = page.getByRole('navigation', { name: 'Primary navigation', exact: true }).getByRole('link', { name: 'Inventory', exact: true })
  for (const percent of [100, 200]) {
    await page.evaluate(value => { document.documentElement.style.fontSize = `${value}%` }, percent)
    const expectedSize = `${12 * percent / 100}px`
    for (const label of [scope, plan, owned, more.locator('span'), selected.locator('span')]) {
      await expect(label).toHaveCSS('font-size', expectedSize)
    }
    await expect(selected).toHaveAttribute('aria-current', 'page')
    await expect.poll(() => selected.evaluate(button => {
      const menu = button.closest('.bottom-nav__scroll')!.getBoundingClientRect()
      const label = button.querySelector('span')!.getBoundingClientRect()
      return label.left >= menu.left - 1 && label.right <= menu.right + 1
    })).toBe(true)
    await expect.poll(() => page.locator('main').evaluate(main => main.scrollWidth)).toBe(320)
  }

  await page.evaluate(() => { document.documentElement.style.fontSize = '' })
  await createBlankPlaythrough(page)
  await expect(page.getByRole('heading', { name: 'Record your first item', exact: true })).toBeVisible()
  await expect(owned).toHaveCount(0)
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
  await expect(scope).toHaveCSS('font-size', '24px')
  await expect.poll(() => page.locator('main').evaluate(main => main.scrollWidth)).toBe(320)
})
