import { importSyntheticLibrary, SYNTHETIC_INNATE_ROOT, SYNTHETIC_LIBRARY_ROOTS, syntheticReferencePath } from './mod-library-fixtures'
import { MOBILE_TEST_TAG } from './test-tags'
import { referencePath as detail } from './reference-helpers'
import { expectOfflineReady } from './offline-helpers'
import { expect, test, type Page } from '@playwright/test'
import { waitForPlannerReady } from './local-data-helpers'

const WARRIOR = detail('base:job:0')

async function expectArtwork(page: Page, name: string) {
  const image = page.getByRole('img', { name: `${name} game artwork`, exact: true })
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  expect(await image.evaluate(element => new URL((element as HTMLImageElement).src).origin === location.origin)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

test('native class artwork and permission icons remain available offline', { tag: MOBILE_TEST_TAG }, async ({ page, context }) => {
  const external: string[] = []
  page.on('request', request => { if (!new URL(request.url()).hostname.match(/^(127\.0\.0\.1|localhost)$/)) external.push(request.url()) })
  await page.goto(WARRIOR)
  await expectArtwork(page, 'Warrior')
  await expect(page.getByText('Artwork source', { exact: true })).toHaveCount(0)
  await expect(page.getByText(/fingerprint|job\.dat record/)).toHaveCount(0)

  await page.getByRole('link', { name: /^(Data & Settings|Open data and settings)$/ }).filter({ visible: true }).click()
  const panel = page.getByRole('region', { name: 'Data & Settings', exact: true })
  await panel.getByRole('button', { name: 'Offline & Storage', exact: true }).click()
  await panel.getByRole('checkbox', { name: 'Artwork', exact: true }).check()
  const prepare = panel.getByRole('button', { name: 'Prepare for offline use', exact: true })
  if (await prepare.isVisible()) await prepare.click()
  await expectOfflineReady(panel)
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await context.setOffline(true)
  await page.reload()
  await expectArtwork(page, 'Warrior')
  const permissions = page.getByRole('region', { name: 'Definition facts', exact: true }).locator('.definition-row').filter({ has: page.locator('dt', { hasText: /^Equipment permissions$/ }) })
  await expect(permissions).toContainText('Sword')
  await expect(permissions).not.toContainText('Accessory')
  const icons = permissions.locator('img')
  await expect(icons).toHaveCount(7)
  await expect.poll(() => icons.evaluateAll(elements => elements.every(element => (element as HTMLImageElement).naturalWidth > 0))).toBe(true)
  expect(await icons.evaluateAll(elements => elements.every(element => new URL((element as HTMLImageElement).src).origin === location.origin))).toBe(true)
  await page.getByRole('button', { name: 'Sources for Warrior', exact: true }).click()
  const sources = page.getByRole('dialog', { name: 'Sources for Warrior', exact: true })
  await expect(sources).toContainText('Database/job.dat/0')
  await expect(sources.getByRole('heading', { name: 'Sources for menu icons' })).toHaveCount(0)
  await sources.getByRole('button', { name: 'Close sources', exact: true }).click()
  for (const [id, name] of [['base:equipment:0', 'Short Sword'], ['base:monster:2', 'Slime']] as const) {
    await page.goto(detail(id))
    await expectArtwork(page, name)
    await expect(page.getByText('Artwork source', { exact: true })).toHaveCount(0)
  }
  expect(external).toEqual([])
})

test('reference results retain names and unmatched definitions use placeholders without inventing images', async ({ page }) => {
  await page.goto('/#/reference?v=1&kind=class')
  await waitForPlannerReady(page)
  const card = page.locator('.reference-card').filter({ has: page.getByRole('heading', { name: 'Aegis', exact: true }) })
  await expect(card).toHaveCount(1)
  await expect(card).toBeVisible()
  await expect(card.locator('img')).toHaveAttribute('alt', '')
  await card.click()
  await expectArtwork(page, 'Aegis')
  await importSyntheticLibrary(page, false, [SYNTHETIC_LIBRARY_ROOTS[1]!])
  await page.goto(syntheticReferencePath(1, 'Jobs', 26, 'Synthetic Class'))
  await expect(page.getByRole('heading', { name: 'Synthetic Class', exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Synthetic Class artwork placeholder', exact: true })).toBeVisible()
  const permissions = page.getByRole('region', { name: 'Definition facts', exact: true }).locator('.definition-row').filter({ hasText: 'Equipment permissions' })
  await expect(permissions).toContainText('No accessory proficiency')
  await expect(permissions.locator('[data-game-icon="equipment:accessories"] img')).toBeVisible()
  await page.getByRole('button', { name: 'Sources for Synthetic Class', exact: true }).click()
  const sources = page.getByRole('dialog', { name: 'Sources for Synthetic Class', exact: true })
  await expect(sources).toBeVisible()
  await expect(sources).not.toContainText('No exact artwork linked.')
  await expect(page.locator('.wiki-sprite img')).toHaveCount(0)
})

test('imported innate unlock evidence retains the exact source record', async ({ page }) => {
  await importSyntheticLibrary(page, false, [SYNTHETIC_INNATE_ROOT])
  await page.goto('/#/reference?q=Synthetic+Learnable+Innate')
  await page.getByRole('heading', { name: 'Synthetic Learnable Innate', exact: true }).click()
  await page.getByRole('button', { name: 'Sources for Synthetic Learnable Innate', exact: true }).click()
  await page.getByText('Complete mod source record', { exact: true }).click()
  const source = page.getByRole('dialog', { name: 'Sources for Synthetic Learnable Innate', exact: true })
  await expect(source).toContainText('"JP": 200')
  await expect(source).toContainText('"IsLearnable": true')
})

test('failed sprite loading preserves the definition and an explicit fallback', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const page = await context.newPage()
  await page.route(/\.(?:gif|png|webp)(?:\?|$)/, route => route.abort())
  await page.goto(`${baseURL}${WARRIOR}`)
  await expect(page.getByRole('heading', { name: 'Warrior', exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Warrior artwork placeholder', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Definition facts', exact: true })).toBeVisible()
  await context.close()
})
