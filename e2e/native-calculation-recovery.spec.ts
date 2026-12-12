import { withEditorCheckpoint } from './planning-header-helpers'
import { createSampleLocalData } from '../src/domain/sample-data'
import { CURRENT_CATALOG } from '../src/catalog/bundled'
import { readLocalData as storedData, replacePlannerFixture } from './local-data-helpers'
import { openStatBreakdown } from './calculation-presentation-helpers'
import { expect, test, type Page } from '@playwright/test'
import { MOBILE_TEST_TAG } from './test-tags'

const SAMPLE_BUILD = 'Rowan'

async function openSample(page: Page) {
  await page.goto('/#/builds/library')
  await page.getByRole('button', { name: SAMPLE_BUILD, exact: true }).click()
}

test('existing 1.6.6 Builds open with numeric level-60 drafts without rewriting the saved checkpoint', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/builds/library')
  await expect(page.getByRole('heading', { name: 'Builds', exact: true })).toBeVisible()
  const legacy = createSampleLocalData(CURRENT_CATALOG, undefined, 'legacy-version')
  await replacePlannerFixture(page, legacy)
  await page.reload()
  await expect(page.locator('.build-card').first()).toBeVisible()
  const before = await storedData(page)
  expect(before.buildRevisions).toEqual(legacy.buildRevisions)
  expect(before.gameSetups[legacy.planningGameSetupRevisionId!]).toEqual(legacy.gameSetups[legacy.planningGameSetupRevisionId!])
  const build = Object.values(before.builds).find(build => build.title === SAMPLE_BUILD)!
  const original = before.buildRevisions[build.latestRevisionId!]!
  expect(original.content.calculation).toBeUndefined()
  await page.getByRole('button', { name: SAMPLE_BUILD, exact: true }).click()
  await openStatBreakdown(page)
  await expect(page.getByRole('heading', { name: 'Level 60 stats', exact: true })).toBeVisible()
  await openStatBreakdown(page)
  const overview = page.getByRole('table', { name: 'Planned build stats', exact: true })
  const totals = page.getByRole('table', { name: 'Calculated character stats', exact: true })
  await expect(overview).not.toContainText('Unknown')
  await expect(totals).not.toContainText('Unknown')
  await expect(totals.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Max HP', exact: true }) }).getByRole('cell').first()).toHaveText('1,244')
  expect(await storedData(page)).toEqual(before)
  await page.reload()
  await expect(page.getByLabel('Calculation level', { exact: true })).toHaveValue('60')
  expect(await storedData(page)).toEqual(before)
  await expect(page.getByRole('button', { name: 'Save new revision', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Checks & Notes', exact: true }).click()
  await page.getByLabel('Checkpoint name', { exact: true }).fill('Level 60 plan')
  await page.getByRole('button', { name: 'Save new revision', exact: true }).click()
  await withEditorCheckpoint(page, checkpoint => expect(checkpoint.locator('option:checked')).toContainText('r2'))
  const after = await storedData(page)
  expect(after.buildRevisions[original.id]).toEqual(original)
  expect(after.gameSetups).toEqual(before.gameSetups)
  const saved = after.buildRevisions[after.builds[build.id]!.latestRevisionId!]!
  expect(saved.content.calculation?.level).toBe(60)
  expect(saved.content.calculation?.growth).toEqual([{ classRef: original.content.primaryClass, levels: 60 }])
  await page.reload()
  await expect(totals).not.toContainText('Unknown')
})

test('unsupported setup recovery explains the blocker and opens the existing setup controls', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await openSample(page)
  const before = await storedData(page)
  await page.locator('.build-behavior > summary').click()
  await page.getByRole('button', { name: 'Enter exact version', exact: true }).click()
  await page.getByLabel('Exact game version', { exact: true }).fill('1.7.0')
  await page.locator('.build-behavior > summary').click()
  await openStatBreakdown(page)
  const overview = page.getByRole('region', { name: 'Class stats', exact: true })
  await expect(overview).toContainText('Native calculations do not support game version 1.7.0.')
  await openStatBreakdown(page)
  await expect(page.getByRole('table', { name: 'Planned build stats', exact: true })).toHaveCount(0)
  await expect(page.getByRole('table', { name: 'Calculated character stats', exact: true })).toHaveCount(0)
  await expect(page.getByRole('table', { name: 'Damage benchmarks', exact: true })).toHaveCount(0)
  await overview.getByRole('button', { name: 'Review Game Setup', exact: true }).click()
  await expect(page.locator('.build-behavior')).toHaveAttribute('open')
  await expect(page.getByRole('combobox', { name: 'Copy Game Setup', exact: true })).toBeFocused()
  await page.getByLabel('Exact game version', { exact: true }).fill('1.6.6')
  await expect(page.getByRole('table', { name: 'Calculated character stats', exact: true })).not.toContainText('Unknown')
  expect(await storedData(page)).toEqual(before)
})

test('incomplete growth retains known components and recovers after correcting the allocation', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await openSample(page)
  await page.getByText(/^Level-up growth/).click()
  await page.getByLabel('Growth levels 1', { exact: true }).fill('55')
  await openStatBreakdown(page)
  const overview = page.getByRole('table', { name: 'Planned build stats', exact: true })
  await expect(overview.getByRole('columnheader')).toHaveText(['Stat', 'Base'])
  await expect(overview).not.toContainText('Unknown')
  await expect(overview.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Max HP', exact: true }) }).getByRole('cell')).toHaveText('149')
  await expect(page.getByRole('region', { name: 'Calculated stats', exact: true })).toContainText('Growth allocates 55 of 60 levels.')
  await expect(page.getByRole('table', { name: 'Calculated character stats', exact: true })).toHaveCount(0)
  await page.getByLabel('Growth levels 1', { exact: true }).fill('60')
  await expect(overview.getByRole('columnheader')).toHaveText(['Stat', 'Base', 'Equipment', 'Level', 'Gender', 'Total'])
  await expect(page.getByRole('table', { name: 'Calculated character stats', exact: true })).not.toContainText('Unknown')
})

test('an explicitly saved unknown level remains unknown when the Build is reopened', async ({ page }) => {
  await openSample(page)
  await page.getByLabel('Calculation level', { exact: true }).fill('')
  await page.getByRole('button', { name: 'Save new revision', exact: true }).click()
  await withEditorCheckpoint(page, checkpoint => expect(checkpoint.locator('option:checked')).toContainText('r2'))
  await page.reload()
  await expect(page.getByLabel('Calculation level', { exact: true })).toHaveValue('')
  await openStatBreakdown(page)
  await expect(page.getByRole('heading', { name: 'Level unknown stats', exact: true })).toBeVisible()
  await expect(page.getByRole('table', { name: 'Calculated character stats', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Calculated stats', exact: true })).toContainText('Choose a supported native calculation level.')
})
