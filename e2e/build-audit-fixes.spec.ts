import { CURRENT_NATIVE_LABEL } from './reference-helpers'
import { expect, test, type Page } from '@playwright/test'
import { readLocalData, replacePlannerFixture } from './local-data-helpers'
import { MOBILE_TEST_TAG } from './test-tags'

async function choose(page: Page, label: string, name: string) {
  const input = page.getByRole('combobox', { name: label, exact: true }).filter({ visible: true })
  await input.fill(name)
  await page.getByRole('listbox', { name: `Choose ${label}`, exact: true }).getByRole('option').filter({ hasText: CURRENT_NATIVE_LABEL }).filter({ has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) }).click()
}

test('starts fresh with explicit rules and draft feedback while retaining sample Builds', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/settings/data')
  await page.getByRole('button', { name: 'New blank Playthrough', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'New blank Playthrough', exact: true })).toBeVisible()
  await page.getByRole('textbox', { name: 'New blank Playthrough', exact: true }).fill('Fresh audit')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Active Playthrough', exact: true })).toHaveValue(/playthrough/)
  await expect(page.locator('.playthrough-game-summary')).toContainText('Fresh audit settings')
  await page.goto('/#/builds/library/new')
  await expect(page.locator('.build-behavior > summary')).toContainText('Fresh audit settings')
  await expect(page.locator('.build-behavior > summary')).not.toContainText('Sample')
  await expect(page.getByRole('region', { name: 'Build validity', exact: true })).not.toContainText('No known loadout conflicts')
  await expect(page.getByRole('region', { name: 'Build validity', exact: true })).toContainText('Choose a class')
  await expect(page.locator('.build-passive-options')).toHaveCount(0)
  const save = page.getByRole('button', { name: 'Save build', exact: true })
  const title = page.getByRole('textbox', { name: 'Build title', exact: true })
  await expect(save).toBeDisabled()
  await title.fill('Fresh Wizard')
  await expect(save).toBeEnabled()
  await title.fill('')
  await expect(save).toBeDisabled()
  await choose(page, 'Class', 'Wizard')
  await expect(save).toBeEnabled()
  await title.fill('Fresh Wizard')
  await choose(page, 'Accessory 1', 'Earring')
  await choose(page, 'Accessory 2', 'Earring')
  await expect(page.getByRole('combobox', { name: 'Accessory 2: Item copies', exact: true })).toHaveValue('')
  await expect(page.getByRole('combobox', { name: 'Accessory 2: Item copies', exact: true })).toContainText('Use a separate item')
  await page.getByRole('button', { name: 'Save build', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Save new revision', exact: true })).toBeVisible()
  await page.goto('/#/builds/library')
  await expect(page.locator('.build-card').filter({ hasText: 'sample' })).not.toHaveCount(0)
  await page.getByRole('checkbox', { name: 'Show sample builds', exact: true }).uncheck()
  await expect(page.locator('.build-card')).toHaveCount(1)
  await expect(page.locator('.build-card')).toContainText('Fresh Wizard')
  await page.getByRole('checkbox', { name: 'Show sample builds', exact: true }).check()
  await expect(page.locator('.build-card').filter({ hasText: 'sample' })).not.toHaveCount(0)
})

test('Build Library distinguishes search results, active filters, and an empty library', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/builds/library')
  const builds = page.getByRole('region', { name: 'Build Library', exact: true })
  const search = page.getByRole('searchbox', { name: 'Search Build Library', exact: true })
  const clear = page.getByRole('button', { name: 'Clear filters', exact: true })
  const sample = builds.locator('.build-card').filter({ hasText: 'Rowan' })
  await expect(sample).toBeVisible()

  await search.fill('unmatched synthetic Build')
  await expect(page.getByRole('heading', { name: 'No Builds match this search', exact: true })).toBeVisible()
  await expect(page.getByText('Try a different title, tag, or Game Setup, or clear filters.', { exact: true })).toBeVisible()
  await clear.click()
  await expect(search).toHaveValue('')
  await expect(sample).toBeVisible()

  await page.getByRole('checkbox', { name: 'Show sample builds', exact: true }).uncheck()
  await expect(page.getByRole('heading', { name: 'No Builds match these filters', exact: true })).toBeVisible()
  await expect(page.getByText('Sample Builds are hidden. Show them again to see the saved Builds.', { exact: true })).toBeVisible()
  await clear.click()
  await expect(sample).toBeVisible()

  const data = await readLocalData(page)
  const archived = Object.fromEntries(Object.entries(data.builds).map(([id, build]) => [id, { ...build, archived: true }]))
  await replacePlannerFixture(page, { ...data, builds: archived })
  await expect(page.getByRole('heading', { name: 'Plan your next Build', exact: true })).toBeVisible()
  await expect(page.getByText('Choose classes, equipment, and passives.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create a Build', exact: true })).toBeVisible()
  await expect(clear).toHaveCount(0)
})

test('expanded stat breakdowns keep totals inside the phone viewport', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/builds/library')
  await page.getByRole('button', { name: 'Tavi', exact: true }).click()
  await page.getByText('Growth and loadout breakdown', { exact: true }).click()
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 })
    const totals = page.getByRole('table', { name: 'Calculated character stats', exact: true })
    expect(await totals.evaluate(table => table.getBoundingClientRect().right)).toBeLessThanOrEqual(width)
    const breakdown = page.getByRole('table', { name: 'Growth stat differences' }).locator('..')
    expect(await breakdown.evaluate(wrapper => wrapper.scrollWidth > wrapper.clientWidth && wrapper.getBoundingClientRect().right <= innerWidth)).toBe(true)
  }
})
