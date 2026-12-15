import { expect, test, type Locator, type Page } from '@playwright/test'
import { CURRENT_CATALOG } from '../src/catalog/bundled'
import { saveBuildRevision } from '../src/domain/builds'
import { baseGameEntityId } from '../src/domain/entity-identities'
import { observeInventory } from '../src/domain/inventory'
import { saveTeam } from '../src/domain/teams'
import type { BuildRevisionId, CatalogRef } from '../src/domain/types'
import { choosePlaythrough, readLocalData, replacePlannerFixture, selectedPlaythrough, waitForPlannerReady } from './local-data-helpers'
import { CURRENT_GAME_VERSION, referenceUrlPattern } from './reference-helpers'
import { MOBILE_TEST_TAG } from './test-tags'

async function setStock(page: Page, gear: Locator, name: string, count: number) {
  await gear.getByRole('button', { name: 'Edit stock for ' + name }).click()
  const form = page.getByRole('dialog', { name: 'Edit stock' })
  await form.getByLabel('Do you own it?').selectOption(count ? 'owned' : 'notOwned')
  if (count) {
    await form.getByLabel('How many?').selectOption('exact')
    await form.getByLabel('Current count').fill(String(count))
  }
  await form.getByRole('button', { name: 'Save observation' }).click()
  await expect(form).not.toBeVisible()
}

async function missingTeamGear(page: Page) {
  await page.goto('/#/teams')
  await page.getByRole('button', { name: 'Open Team', exact: true }).click()
  await page.getByRole('button', { name: /^Team gear/ }).click()
  const gear = page.getByRole('region', { name: 'Team gear', exact: true })
  for (const name of ['Hemp Robe', 'Short Sword', 'Oak Wand']) await setStock(page, gear, name, 0)
  const before = await readLocalData(page)
  await gear.getByRole('button', { name: 'Find gear' }).click()
  const list = gear.getByRole('region', { name: 'Find missing gear' })
  await expect(list).toBeVisible()
  return { gear, list, before }
}

test('the shopping list counts missing copies once and keeps the chosen seller through the map and Reference', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  const { gear, list, before } = await missingTeamGear(page)
  const total = list.getByRole('status')
  await expect(list).toContainText(`PC ${CURRENT_GAME_VERSION} · Standard`)
  await expect(list).toContainText('Platform or mods unconfirmed')
  await expect(total).toContainText('4 copies at 2 shops')
  await expect(total.getByRole('img', { name: '88 copper' })).toBeVisible()
  const nan = list.getByRole('region', { name: 'Nan in Spawning Meadows' })
  await expect(nan.getByRole('img', { name: '28 copper' })).toBeVisible()
  await expect(nan.getByRole('link', { name: 'Hemp Robe' })).toBeVisible()
  await expect(nan.getByRole('img', { name: '20 copper' })).toBeVisible()
  const name = 'Source for Oak Wand'
  const wand = list.getByRole('combobox', { name })
  await expect(wand).toHaveValue('117')
  await wand.click()
  const menu = page.getByRole('listbox', { name })
  const capital = menu.getByRole('option', { name: 'Capital Sequoia · Weapon Merchant · 60 copper' })
  await expect(capital).toBeVisible()
  await wand.press('c')
  await expect(wand).toHaveAttribute('aria-activedescendant', (await capital.getAttribute('id'))!)
  await wand.press('Enter')
  await expect(wand).toBeFocused()
  await expect(wand).toHaveValue('499')
  await expect(total.getByRole('img', { name: '88 copper' })).toBeVisible()
  await expect(list.getByText('Proving Meadows', { exact: true }).filter({ visible: true })).toHaveCount(0)
  const map = list.getByRole('link', { name: 'Show Weapon Merchant in Capital Sequoia on World Map' })
  await map.click()
  await expect(page.locator('.world-map-sidebar').getByRole('heading', { name: 'Weapon Merchant', exact: true })).toBeVisible()
  await page.goBack()
  await expect(map).toBeFocused()
  await expect(map).toBeInViewport()
  await expect(wand).toHaveValue('499')
  const robe = list.getByRole('link', { name: 'Hemp Robe' })
  await robe.click()
  await expect(page).toHaveURL(referenceUrlPattern('base:equipment:19'))
  await expect(page.getByRole('region', { name: 'How to obtain' }).getByRole('img', { name: '10 copper' })).toBeVisible()
  await page.goBack()
  await expect(robe).toBeFocused()
  await expect(wand).toHaveValue('499')
  await wand.selectOption('elsewhere')
  await expect(wand).toBeFocused()
  await expect(total.getByRole('img', { name: '28 copper' })).toBeVisible()
  await expect(total).toContainText('3 copies at 1 shop')
  await expect(list.getByRole('region', { name: 'Outside the shop estimate' })).toContainText('Oak Wand')
  await gear.getByRole('button', { name: 'All items' }).click()
  const find = gear.getByRole('button', { name: 'Find gear' })
  await find.click()
  await expect(wand).toHaveValue('elsewhere')
  expect(await readLocalData(page)).toEqual(before)
  await setStock(page, list, 'Hemp Robe', 1)
  await expect(total.getByRole('img', { name: '18 copper' })).toBeVisible()
  await setStock(page, list, 'Short Sword', 1)
  await expect(total.getByRole('img', { name: '10 copper' })).toBeVisible()
  await setStock(page, list, 'Hemp Robe', 2)
  await expect(total).toContainText('No purchases estimated')
  await setStock(page, list, 'Oak Wand', 1)
  await expect(find).toBeFocused()
  await expect(gear).toContainText('No confirmed shortages')
  const after = await readLocalData(page)
  expect(after.teamRevisions).toEqual(before.teamRevisions)
  expect(selectedPlaythrough(after).inventoryEvents).toEqual(selectedPlaythrough(before).inventoryEvents)
})

test('copies only the reviewed shopping list and updates the preview when the seller changes', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  const { list, before } = await missingTeamGear(page)
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async (text: string) => { document.body.dataset.copied = text } },
  }))
  await list.getByText('Preview checklist', { exact: true }).click()
  const preview = list.getByRole('textbox', { name: 'Checklist text' })
  const copy = list.getByRole('button', { name: 'Copy checklist' })
  const saved = page.locator('body')
  const original = await preview.inputValue()
  expect(original).toBe([
    'Missing gear', `Base game · PC ${CURRENT_GAME_VERSION} · Standard. Platform or mods unconfirmed. Check access in game.`,
    'Shop estimate · 88 copper', '', 'Nan in Spawning Meadows · 28 copper',
    '- [ ] 1 × Short Sword · 8 copper', '- [ ] 2 × Hemp Robe · 20 copper', '',
    'Weapons Merchant in Proving Meadows · 60 copper', '- [ ] 1 × Oak Wand · 60 copper',
  ].join('\n'))
  expect(await saved.getAttribute('data-copied')).toBeNull()
  await copy.click()
  await expect(list).toContainText('Checklist copied.')
  await expect(saved).toHaveAttribute('data-copied', original)
  const seller = list.getByRole('combobox', { name: 'Source for Oak Wand' })
  await seller.selectOption('499')
  await expect(preview).toHaveValue(/Weapon Merchant in Capital Sequoia · 60 copper/)
  await expect(list).not.toContainText('Checklist copied.')
  await seller.selectOption('elsewhere')
  await expect(preview).toHaveValue(/Shop estimate · 28 copper/)
  await expect(preview).toHaveValue(/Outside the shop estimate\n- \[ \] 1 × Oak Wand$/)
  await expect(saved).toHaveAttribute('data-copied', original)
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await copy.click()
  await expect(list).toContainText('Clipboard unavailable. Copy the selected text.')
  await expect(preview).toBeFocused()
  expect(await preview.evaluate((field: HTMLTextAreaElement) => field.value.slice(field.selectionStart, field.selectionEnd))).toBe(await preview.inputValue())
  expect(await readLocalData(page)).toEqual(before)
})

test('conditional shops, alternate chests, crafting and drops remain distinct on a saved Team', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/teams')
  await waitForPlannerReady(page)
  let data = await readLocalData(page)
  const playthrough = selectedPlaythrough(data)
  const build = Object.values(data.builds).find(entry => entry.title === 'Rowan')!
  const base = data.buildRevisions[build.latestRevisionId!]!
  const slots: BuildRevisionId[] = []
  for (const id of [157, 2, 37, 104]) {
    const ref: CatalogRef = { kind: 'catalog', catalogId: CURRENT_CATALOG.id, catalogRevisionId: CURRENT_CATALOG.revisionId, entityId: baseGameEntityId('equipment', id) }
    data = observeInventory(data, { ref, possession: 'notOwned', quantity: { kind: 'exact', value: 0 } })
    data = saveBuildRevision(data, {
      buildId: build.id, gameSetupRevisionId: base.gameSetupRevisionId, catalogLock: base.catalogLock,
      content: { ...base.content, equipment: { 'plan-main-hand': { ref } } },
    })
    slots.push(data.builds[build.id]!.latestRevisionId!)
  }
  data = saveTeam(data, { title: 'Supply routes', slots })
  const restored = await replacePlannerFixture(page, data)
  if (!restored.selectedPlaythroughId) await choosePlaythrough(page, playthrough.label)
  const before = await readLocalData(page)
  await page.locator('.team-list-card').filter({ hasText: 'Supply routes' }).getByRole('button', { name: 'Open Team' }).click()
  await page.getByRole('button', { name: /^Team gear/ }).click()
  await page.getByRole('button', { name: 'Find gear' }).click()
  const list = page.getByRole('region', { name: 'Find missing gear' })
  await expect(list.getByRole('status').getByRole('img', { name: '25 silver, 30 copper' })).toBeVisible()
  const merchant = list.getByRole('region', { name: 'Artisan Merchant in Capital Sequoia' })
  await expect(merchant).toContainText('Have at least 1 Luxury Pass')
  await list.getByText('Preview checklist', { exact: true }).click()
  const checklist = list.getByRole('textbox', { name: 'Checklist text' })
  await expect(checklist).toHaveValue(/Shop estimate · 25 silver, 30 copper/)
  await expect(checklist).toHaveValue(/Artisan Merchant in Capital Sequoia · 25 silver\n- \[ \] 1 × Artisan Sword · 25 silver · Have at least 1 Luxury Pass/)
  await expect(checklist).toHaveValue(/Weapon Merchant in Delende · 30 copper\n- \[ \] 1 × Cleaver · 30 copper/)
  await expect(checklist).toHaveValue(/Outside the shop estimate\n- \[ \] 1 × Bone Trophy\n  - Drop · Iguanadin \(level 40\) · Beaurior Rock\n- \[ \] 1 × Silver Axe\n  - Craft · Weaponsmith · Capital Sequoia$/)
  const other = list.getByRole('region', { name: 'Outside the shop estimate' })
  await expect(other).toContainText('Drop · Iguanadin (level 40) · Beaurior Rock')
  await expect(other).toContainText('Craft · Weaponsmith · Capital Sequoia')
  await expect(other.getByRole('img', { name: '3 silver' })).toHaveCount(0)
  const chest = list.getByRole('link', { name: 'Show chest in Spawning Meadows on World Map' })
  await chest.click()
  await expect(page.locator('.world-map-sidebar')).toContainText('Cleaver')
  await page.goBack()
  await expect(chest).toBeFocused()
  const source = list.getByRole('combobox', { name: 'Source for Cleaver' })
  await source.selectOption('elsewhere')
  await expect(other.getByRole('link', { name: 'Cleaver' })).toBeVisible()
  await expect(chest).toBeVisible()
  await expect(list.getByRole('status').getByRole('img', { name: '25 silver', exact: true })).toBeVisible()
  expect(await readLocalData(page)).toEqual(before)
})

test('the shopping list stays readable when enlarged text leaves little room below the page controls', async ({ page }) => {
  const { list } = await missingTeamGear(page)
  const main = page.getByRole('main')
  const context = page.locator('.context-bar')
  const brand = page.locator('.mobile-header')
  const target = list.getByRole('combobox', { name: 'Source for Oak Wand' })
  await page.setViewportSize({ width: 320, height: 480 })
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = '200%'
    await document.fonts.ready
  })
  await expect.poll(() => main.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await target.focus()
  await target.evaluate(element => element.scrollIntoView({ block: 'center' }))
  await expect.poll(() => context.evaluate(element => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(0)
  await expect(brand).toBeInViewport({ ratio: 1 })
  await expect(target).toBeFocused()
  const visibleFocus = () => page.evaluate(() => {
    const control = document.activeElement!
    const rect = control.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    const top = Math.max(0, ...Array.from(document.querySelectorAll('.mobile-header, .context-bar'), element => element.getBoundingClientRect().bottom))
    const outline = getComputedStyle(control)
    const ring = parseFloat(outline.outlineWidth) + parseFloat(outline.outlineOffset)
    return control.contains(hit) && rect.top - ring >= top && rect.bottom + ring <= document.querySelector('.bottom-nav')!.getBoundingClientRect().top
  })
  await expect.poll(visibleFocus).toBe(true)
  await page.keyboard.press('Tab')
  await expect(list.getByRole('button', { name: 'Edit stock for Oak Wand' })).toBeFocused()
  await expect.poll(visibleFocus).toBe(true)
  await page.keyboard.press('Shift+Tab')
  await expect(target).toBeFocused()
  await expect.poll(visibleFocus).toBe(true)
  await page.setViewportSize({ width: 390, height: 900 })
  await expect.poll(async () => context.evaluate(element => element.getBoundingClientRect().top)).toBe((await brand.boundingBox())!.height)
  await expect(context).toBeInViewport({ ratio: 1 })
  await expect(target).toBeFocused()
  await expect.poll(visibleFocus).toBe(true)
  await page.setViewportSize({ width: 660, height: 228 })
  await expect(brand).not.toBeInViewport()
  await expect(context).not.toBeInViewport()
  await expect(target).toBeFocused()
  await expect.poll(visibleFocus).toBe(true)
  await page.setViewportSize({ width: 320, height: 480 })
  await expect(brand).toBeInViewport({ ratio: 1 })
  await expect.poll(visibleFocus).toBe(true)
})
