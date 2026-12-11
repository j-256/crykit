import { expect, test, type Page } from '@playwright/test'
import { MOBILE_TEST_TAG } from './test-tags'
import { openBuildPickerFilters } from './build-picker-helpers'
import { importSyntheticLibrary } from './mod-library-fixtures'

// Omit EquipmentType to exercise uncertain imported categories independently of installed mods
const UNKNOWN_CATEGORY_MOD = { ID: 'synthetic-picker-audit', Title: 'Synthetic Picker Mod', Version: '1', EditorVersion: 34, Equipment: [{ ID: 9000, Name: 'Synthetic Dagger' }] }

async function choose(page: Page, label: string, name: string) {
  await page.getByRole('combobox', { name: label, exact: true }).fill(name)
  await page.getByRole('listbox', { name: `Choose ${label}`, exact: true }).getByRole('option').filter({ hasText: 'PC 1.7.0.1' }).filter({ has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) }).click()
}

test('equipment searches explain conflicts, search visible facts, and prioritize exact names', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await importSyntheticLibrary(page, false, [UNKNOWN_CATEGORY_MOD])
  await page.goto('/#/builds/library/new')
  await choose(page, 'Class', 'Rogue')
  await choose(page, 'Main hand', 'Silver Dagger')
  const offHand = page.getByRole('combobox', { name: 'Off hand', exact: true })
  await offHand.fill('dagger')
  const list = page.getByRole('listbox', { name: 'Choose Off hand', exact: true })
  const syntheticDagger = list.getByRole('option').filter({ has: page.locator('strong', { hasText: /^Synthetic Dagger$/ }) })
  await expect(syntheticDagger).toContainText('Mod: Synthetic Picker Mod')
  await expect(syntheticDagger).toContainText("Synthetic Dagger's equipment category is unavailable")
  await offHand.fill('Silver Dagger')
  await expect(list).toContainText('1 matching choice is hidden by equipment conflicts')
  await expect(list).toContainText('requires Dual Wield')
  await expect(list).toContainText('Choose a class that grants Dual Wield')
  await expect(list.getByRole('option').filter({ hasText: 'PC 1.7.0.1' }).filter({ has: page.locator('strong', { hasText: /^Silver Dagger$/ }) })).toHaveCount(0)
  await list.getByRole('button', { name: 'Show 1 conflict', exact: true }).click()
  const results = list.getByRole('option').filter({ has: page.locator('.picker-result__heading') })
  await expect(results.first().locator('strong')).toHaveText('Silver Dagger')
  await expect(results.first()).toHaveAttribute('data-permission-state', 'invalid')
  await expect(results.first()).toContainText('requires Dual Wield')
  await offHand.press('Escape')
  await expect(offHand).toHaveValue('')
  const accessory = page.getByRole('combobox', { name: 'Accessory 1', exact: true })
  await accessory.fill('agility')
  const shoes = page.getByRole('listbox', { name: 'Choose Accessory 1', exact: true }).getByRole('option').filter({ hasText: 'PC 1.7.0.1' }).filter({ has: page.locator('strong', { hasText: /^Acrobat Shoes$/ }) })
  await expect(shoes).toContainText('Agility')
  await expect(shoes).toContainText('Matched details:')
  await openBuildPickerFilters(page)
  await page.getByRole('combobox', { name: 'Sort results', exact: true }).click()
  const dexterity = page.getByRole('listbox', { name: 'Sort results', exact: true }).getByRole('option', { name: 'Highest listed Dexterity', exact: true })
  await expect(dexterity.locator('span')).toHaveCSS('color', 'rgb(192, 128, 255)')
  await dexterity.click()
  await expect(shoes).toContainText('Listed Dexterity: 14')
  await shoes.click()
  await expect(accessory).toHaveValue('Acrobat Shoes')
})

test('equipment choices reserve the first screen for results and support sole-result Enter', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/#/builds/library/new')
  await choose(page, 'Class', 'Warrior')
  const command = page.getByRole('combobox', { name: 'Sub-command', exact: true })
  await command.fill('Hunter PC 1.7.0.1')
  await expect(page.getByRole('listbox', { name: 'Choose Sub-command', exact: true })).toContainText('1 result · Enter to select')
  await command.press('Enter')
  await expect(command).toHaveValue('Hunt (Hunter)')
  await page.getByRole('combobox', { name: 'Head', exact: true }).click()
  const list = page.getByRole('listbox', { name: 'Choose Head', exact: true })
  await expect(list.getByRole('button', { name: /^Search filters/ })).toHaveAttribute('aria-expanded', 'false')
  const rows = list.getByRole('option').filter({ has: page.locator('.picker-result__heading') })
  await expect(rows.nth(2)).toBeVisible()
  await expect.poll(() => list.evaluate(popup => {
    const third = popup.querySelectorAll('.picker-result__heading')[2]?.closest('.picker-result')
    if (!third) return false
    const bounds = popup.getBoundingClientRect()
    const itemBounds = third.getBoundingClientRect()
    return itemBounds.top >= bounds.top && itemBounds.bottom <= bounds.bottom
  })).toBe(true)
})

test('class filters open in one step and keep the picker toolbar in place', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/builds/library/new')
  const field = page.getByRole('combobox', { name: 'Class', exact: true })
  await field.click()
  const picker = page.getByRole('listbox', { name: 'Choose Class' })
  const filters = picker.getByRole('button', { name: 'Search filters' })
  const upload = picker.getByRole('button', { name: 'Add files' })
  const offset = async () => {
    const button = (await upload.boundingBox())!
    const toggle = (await filters.boundingBox())!
    return [button.x - toggle.x, button.y - toggle.y]
  }
  const before = await offset()
  await filters.click()
  await expect(filters).toHaveAttribute('aria-expanded', 'true')
  await expect(picker.getByRole('checkbox', { name: 'Include disabled or unconfirmed mods' })).toBeInViewport()
  const alternatives = picker.getByRole('checkbox', { name: 'Include other sources and mode variants' })
  await expect(alternatives).toBeInViewport()
  expect(await offset()).toEqual(before)
  await alternatives.check()
  await expect(filters).toContainText('1 active')
  await filters.click()
  await expect(alternatives).toBeHidden()
  const aegis = picker.getByRole('option').filter({ has: page.getByText('Aegis', { exact: true }) }).filter({ hasText: 'PC 1.7.0.1' }).first()
  await expect(aegis).toContainText('Command: Chivalry')
  await expect(aegis.getByRole('img', { name: 'Off hand: Shields' })).toBeVisible()
  await expect(aegis).not.toContainText('Accessories')
  await expect(aegis).not.toContainText('job 10')
  await expect(aegis.getByTitle(/job 10$/)).toBeVisible()
  await expect(field).toHaveValue('')
})

test('compares a two-handed weapon before choosing it and resolves the occupied hand', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/builds/library')
  await page.getByRole('button', { name: 'Rowan', exact: true }).click()
  const mainHand = page.getByRole('combobox', { name: 'Main hand', exact: true })
  const previous = await mainHand.inputValue()
  const compare = page.getByRole('button', { name: 'Compare Longsword', exact: true })
  await mainHand.fill('Longsword')
  await page.getByRole('button', { name: 'Show 1 conflict', exact: true }).click()
  await compare.click()
  await expect(page.getByRole('region', { name: 'Compare Longsword' })).toContainText(previous)
  await page.getByRole('button', { name: 'Back to results' }).click()
  await expect(compare).toBeFocused()
  await compare.click()
  await page.getByRole('button', { name: 'Choose Longsword' }).click()
  await expect(mainHand).toHaveValue('Longsword')
  const validity = page.getByRole('region', { name: 'Build validity' })
  await expect(validity).toContainText('Off hand contains Buckler')
  await validity.getByRole('button', { name: 'Clear Buckler' }).click()
  await expect(validity).toContainText('No known loadout conflicts')
})

test('clearing a previously empty equipment slot restores a clean checkpoint', async ({ page }) => {
  await page.goto('/#/builds/library/new')
  await choose(page, 'Class', 'Warrior')
  await page.getByRole('button', { name: 'Save build', exact: true }).click()
  const save = page.getByRole('button', { name: 'Save new revision', exact: true })
  await expect(save).toBeDisabled()
  await choose(page, 'Accessory 2', 'Crit Fang')
  await expect(save).toBeEnabled()
  await page.getByRole('combobox', { name: 'Accessory 2', exact: true }).click()
  await page.getByRole('option', { name: 'Leave empty', exact: true }).click()
  await expect(save).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Discard edits' })).toBeDisabled()
})
