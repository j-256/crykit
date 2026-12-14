import { MOBILE_TEST_TAG } from './test-tags'
import { referencePath } from './reference-helpers'
import { expect, test } from '@playwright/test'

test('native class facts use plain labels and leave provenance out of routine details', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto(referencePath('base:job:0'))
  const facts = page.getByRole('region', { name: 'Definition facts', exact: true })
  const ratings = facts.locator('.definition-row').filter({ has: page.locator('dt', { hasText: /^Growth ratings$/ }) })
  await expect(ratings).toHaveCount(1)
  await expect(ratings.locator('.stat-rating').filter({ has: page.locator('abbr', { hasText: /^HP$/ }) }).getByRole('img', { name: '4 of 5 stars', exact: true })).toBeVisible()
  await expect(ratings.locator('summary')).toHaveCount(0)
  await expect(ratings.locator('.badge')).toHaveCount(0)
  await expect(facts.locator('dt', { hasText: /^Stat growth$|^Crystal Edit/ })).toHaveCount(0)
  await expect(facts.getByText('Equipment permissions', { exact: true })).toBeVisible()
  await expect(page.getByText('Artwork source', { exact: true })).toHaveCount(0)
  await expect(page.getByText(/fingerprint|copied job ID|job\.dat SHA|Crystal Edit vanilla class export/)).toHaveCount(0)
  const sources = page.getByRole('dialog', { name: 'Sources for Warrior', exact: true })
  await expect(sources).toHaveCount(0)
  await page.getByRole('button', { name: 'Sources for Warrior', exact: true }).click()
  await expect(sources).toContainText('Database/job.dat/0')
  await page.keyboard.press('Escape')
  await expect(sources).toHaveCount(0)
  await page.getByText('Growth calculator', { exact: true }).click()
  await page.getByRole('button', { name: 'Use Warrior for all growth levels', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Native base stats', exact: true })).toContainText('1,244')
  await expect(page.getByRole('button', { name: 'Sources for growth calculations', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Rogue shows the exact class overview and keeps its links within the requested revision', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  for (const revision of [undefined, 'v3']) {
    const path = (id: string, label: string) => referencePath(id, undefined, revision, label)
    const rogue = path('base:job:2', 'Rogue')
    await page.goto(rogue)
    const facts = page.getByRole('region', { name: 'Definition facts', exact: true })
    await expect(facts).toContainText('Crit. Chance: +20%')
    await expect(facts.getByText('24 LP', { exact: true })).toBeVisible()
    await expect(facts.getByText('Starting equipment', { exact: true })).toBeVisible()
    await expect(page.getByText('Class master', { exact: true })).toBeVisible()
    for (const [id, name] of [['base:passive:17', 'Pinpoint'], ['base:equipment:3', 'Dirk'], ['base:equipment:17', 'Leather Outfit']] as const) {
      const link = page.getByRole('link', { name, exact: true })
      await expect(link).toHaveAttribute('href', path(id, name).slice(1))
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await facts.getByRole('link', { name: 'Dirk', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Dirk', exact: true })).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Rogue', exact: true })).toBeVisible()
  }
})

test('classes outside the standard start have a preview and a linked crystal location', async ({ page }) => {
  await page.goto(referencePath('base:job:1'))
  const facts = page.getByRole('region', { name: 'Definition facts', exact: true })
  await expect(facts.getByText('Starting equipment', { exact: true })).toHaveCount(0)
  await expect(facts.getByText('Level 3 gear preview', { exact: true })).toBeVisible()
  await facts.getByRole('link', { name: 'The Pale Grotto' }).click()
  await expect(page.getByRole('heading', { name: 'The Pale Grotto', exact: true })).toBeVisible()
})
