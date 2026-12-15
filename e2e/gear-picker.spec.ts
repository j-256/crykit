import { expect, test, type Page } from '@playwright/test'
import { BUILDS_ROUTE, formatAppRoute } from '../src/ui/navigation'
import { openBuildPickerFilters } from './build-picker-helpers'
import { readLocalData, selectedPlaythrough } from './local-data-helpers'
import { referenceUrlPattern } from './reference-helpers'
import { chooseTeamCheckpoint, openStarterTeam } from './team-helpers'
import { MOBILE_TEST_TAG } from './test-tags'

test('a member picker accounts for unsaved Team changes without reserving stock', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await openStarterTeam(page)
  const before = await readLocalData(page)
  const rowan = Object.values(before.builds).find(build => build.title === 'Rowan')!
  await page.getByRole('button', { name: 'Edit Team', exact: true }).click()
  await chooseTeamCheckpoint(page, 3, rowan.latestRevisionId)
  const member = page.getByRole('region', { name: 'Team slot 1 loadout' })
  await member.getByRole('button', { name: 'Open Main hand: Short Sword' }).click()
  await page.getByRole('button', { name: 'Edit this slot' }).click()
  const hand = page.getByRole('combobox', { name: 'Main hand', exact: true })
  await expect(hand).toHaveValue('Short Sword')
  await hand.fill('Short Sword')
  const list = page.getByRole('listbox', { name: 'Choose Main hand' })
  const choice = list.getByRole('option').filter({ has: page.getByText('Short Sword', { exact: true }) })
  await expect(choice).toContainText('Team needs 2 · 1 missing')
  const enough = list.getByRole('checkbox', { name: 'Enough in stock' })
  await enough.check()
  await expect(choice).toHaveCount(0)
  await expect(list).toContainText(selectedPlaythrough(before).label)
  await expect(list).toContainText('No matching item has enough confirmed copies.')
  await enough.focus()
  await enough.press('Space')
  await expect(choice).toBeVisible()
  await hand.focus()
  await hand.press('ArrowDown')
  await expect(hand).toHaveAttribute('aria-activedescendant', (await choice.getAttribute('id'))!)
  await hand.press('Enter')
  await expect(hand).toHaveValue('Short Sword')
  await page.getByRole('button', { name: 'Cancel and return to Team' }).click()
  await expect(page.getByRole('region', { name: 'Team slot 3 loadout' })).toContainText('Rowan')
  expect(await readLocalData(page)).toEqual(before)
})

async function openMira(page: Page) {
  await page.goto(`/${formatAppRoute(BUILDS_ROUTE)}`)
  await page.getByRole('button', { name: 'Mira', exact: true }).click()
  const before = await readLocalData(page)
  const body = page.getByRole('combobox', { name: 'Body', exact: true })
  await body.fill('Hemp Robe')
  const list = page.getByRole('listbox', { name: 'Choose Body' })
  await expect(list).toBeVisible()
  return { before, body, list }
}

test('equipment filters leave usable results on a short screen with enlarged text', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 })
  const { body, list } = await openMira(page)
  await openBuildPickerFilters(page)
  const enough = list.getByRole('checkbox', { name: 'Enough in stock' })
  const sort = list.getByRole('combobox', { name: 'Sort results' })
  for (const size of ['100%', '200%']) {
    await body.evaluate((input, fontSize) => {
      document.documentElement.style.fontSize = fontSize
      input.scrollIntoView({ block: 'center' })
    }, size)
    await expect.poll(() => list.evaluate(menu => {
      const panels = Array.from(menu.querySelectorAll('.build-picker-toolbar, .picker-results'))
      return panels.length === 2 && panels.every(panel =>
        panel.clientHeight >= 44 && panel.scrollWidth <= panel.clientWidth + 1
      ) && menu.scrollHeight <= menu.clientHeight + 1
    })).toBe(true)
    await sort.click()
    await page.getByRole('listbox', { name: 'Sort results', exact: true }).getByRole('option', { name: 'Highest listed Defense', exact: true }).click()
    await enough.check()
    await expect(list).toContainText('Listed Defense: 10')
    const compare = list.getByRole('button', { name: 'Compare Hemp Robe' })
    await compare.click()
    const comparison = page.getByRole('region', { name: 'Compare Hemp Robe' })
    await expect(comparison).toContainText('Build needs 1 · 2 available')
    await comparison.getByRole('button', { name: 'Back to results' }).click()
    await expect(compare).toBeFocused()
    await expect(compare).toBeInViewport()
    await enough.uncheck()
  }
  await body.focus()
  await body.press('ArrowDown')
  const choice = list.getByRole('option').filter({ has: page.getByText('Hemp Robe', { exact: true }) })
  await expect(choice).toBeInViewport()
  await expect(body).toHaveAttribute('aria-activedescendant', (await choice.getAttribute('id'))!)
  await body.press('Enter')
  await expect(body).toHaveValue('Hemp Robe')
  await expect(list).toBeHidden()
})

test('a Build picker counts just the edited Build and restores a filter when stock changes in Reference', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { before, list } = await openMira(page)
  const enough = list.getByRole('checkbox', { name: 'Enough in stock' })
  await enough.check()
  const choice = list.getByRole('option').filter({ has: page.getByText('Hemp Robe', { exact: true }) })
  await expect(choice).toContainText('2 available')
  await list.getByRole('button', { name: 'Compare Hemp Robe' }).click()
  const comparison = page.getByRole('region', { name: 'Compare Hemp Robe' })
  await expect(comparison).toContainText('Build needs 1 · 2 available')
  const reference = comparison.getByRole('link', { name: 'View in Reference' })
  await reference.click()
  await expect(page).toHaveURL(referenceUrlPattern('base:equipment:19'))
  await page.getByRole('button', { name: 'Edit stock for Hemp Robe' }).click()
  const form = page.getByRole('dialog', { name: 'Edit stock' })
  await form.getByLabel('Copies to keep').fill('2')
  await form.getByRole('button', { name: 'Save observation' }).click()
  await expect(form).not.toBeVisible()
  await page.goBack()
  await expect(reference).toBeFocused()
  await expect(comparison).toContainText('Build needs 1 · 0 available · 1 protected')
  await comparison.getByRole('button', { name: 'Back to results' }).click()
  await expect(enough).toBeChecked()
  await expect(choice).toHaveCount(0)
  await expect(enough).toBeFocused()
  await expect(enough).toBeInViewport()
  await enough.press('Space')
  await expect(choice).toContainText('1 protected')
  await choice.click()
  await expect(page.getByRole('button', { name: 'Save new revision' })).toBeDisabled()
  const after = await readLocalData(page)
  expect(after.buildRevisions).toEqual(before.buildRevisions)
  expect(after.teamRevisions).toEqual(before.teamRevisions)
})
