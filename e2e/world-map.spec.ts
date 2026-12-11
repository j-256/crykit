import { skipInitialModSetup, readLocalData as storedData } from './local-data-helpers'
import { expect, test, type Page } from '@playwright/test'
import { MOBILE_TEST_TAG } from './test-tags'
import { expectOfflineReady } from './offline-helpers'
import { importSyntheticLibrary } from './mod-library-fixtures'

const SYNTHETIC_MAP = { ID: 'synthetic-map-overlay', Title: 'Synthetic Map', Version: '1', EditorVersion: 34, Equipment: [{ ID: 9000, Name: 'Synthetic map blade', EquipmentType: 0, StatMods: [] }], Entities: [{ ID: 900000, EntityType: 5, BiomeID: 1, Coord: { X: -12, Y: 99, Z: 4 }, TreasureData: { LootType: 2, LootValue: 9000 } }] }
async function previewSyntheticMap(page: Page) {
  await page.locator('.world-map-mods > summary').click()
  await page.getByRole('button', { name: 'Preview vanilla only', exact: true }).click()
  await page.locator('.world-map-mod-choices').getByRole('checkbox', { name: /^Synthetic Map.*1/ }).first().check()
}
async function prepareSyntheticMap(page: Page) {
  await importSyntheticLibrary(page, false, [SYNTHETIC_MAP])
  await page.goto('/#/map'); await expectTerrain(page); await previewSyntheticMap(page)
}

async function expectTerrain(page: Page) {
  await expect(page.getByRole('heading', { name: 'World Map', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sources for World Map', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Interactive world map', exact: true })).toBeVisible()
  await expect.poll(() => page.locator('.world-map-terrain img').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
}

test('world map navigation supports clustered zoom, keyboard exploration, and underground layers', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }, testInfo) => {
  await page.goto('/')
  await skipInitialModSetup(page)
  const navigation = page.getByRole('link', { name: 'World Map', exact: true }).filter({ visible: true })
  await navigation.click()
  await expectTerrain(page)
  await expect(navigation).toHaveAttribute('aria-current', 'page')
  const viewport = page.getByRole('region', { name: 'Interactive world map', exact: true })
  const scale = viewport.locator('.world-map-scale strong')
  await expect(scale).toHaveText('1.0×')
  const clusters = viewport.getByRole('button', { name: /locations near .+\. Zoom in$/ })
  expect(await clusters.count()).toBeGreaterThan(0)
  await clusters.first().click()
  await expect(scale).toHaveText('2.0×')
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect(scale).toHaveText('3.2×')
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
  await expect(scale).toHaveText('2.0×')
  if (!isMobile) {
    await viewport.focus()
    await page.keyboard.press('+')
    await expect(scale).toHaveText('3.2×')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Home')
  } else await page.getByRole('button', { name: 'Fit map', exact: true }).tap()
  await expect(scale).toHaveText('1.0×')
  const overworldImage = await page.locator('.world-map-terrain img').getAttribute('src')
  await page.getByLabel('Map layer', { exact: true }).selectOption('1')
  await expectTerrain(page)
  await expect(page.locator('.world-map-terrain img')).not.toHaveAttribute('src', overworldImage!)
  await page.reload()
  await expectTerrain(page)
  await expect(page.getByLabel('Map layer', { exact: true })).toHaveValue('1')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('world-map-caves.png'), fullPage: true })
})

test('wheel zoom keeps the terrain point under the cursor through a reversal', async ({ page }) => {
  await page.goto('/#/map')
  await expectTerrain(page)
  const viewport = page.getByRole('region', { name: 'Interactive world map', exact: true })
  await viewport.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await viewport.scrollIntoViewIfNeeded()
  const box = (await viewport.boundingBox())!
  const x = Math.round(box.x + box.width * 0.6)
  const y = Math.round(box.y + box.height * 0.52)
  const image = viewport.locator('.world-map-terrain img')
  const initial = (await image.boundingBox())!
  const u = (x - initial.x) / initial.width
  const v = (y - initial.y) / initial.height
  await page.mouse.move(x, y)
  for (const delta of [-140, -140, -140, 140, 140, 140]) {
    const before = (await image.boundingBox())!.width
    await page.mouse.wheel(0, delta)
    await expect.poll(async () => Math.sign((await image.boundingBox())!.width - before)).toBe(-Math.sign(delta))
    const current = (await image.boundingBox())!
    expect(current.x + u * current.width).toBeCloseTo(x, 0)
    expect(current.y + v * current.height).toBeCloseTo(y, 0)
  }
})

test('a drag starting on a map marker pans through release and leaves marker clicks available', async ({ page }) => {
  await page.goto('/#/map')
  await expectTerrain(page)
  const viewport = page.getByRole('region', { name: 'Interactive world map', exact: true })
  const scale = viewport.locator('.world-map-scale strong')
  await viewport.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect(scale).toHaveText('1.6×')
  const cluster = viewport.getByRole('button', { name: /locations near .+\. Zoom in$/ }).first()
  await cluster.hover()
  const box = (await cluster.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const terrain = viewport.locator('.world-map-terrain')
  const transform = () => terrain.evaluate(element => element.style.transform)
  const initial = await transform()
  await page.mouse.down()
  await page.mouse.move(x + 30, y + 15, { steps: 4 })
  await expect.poll(transform).not.toBe(initial)
  const firstMove = await transform()
  await page.mouse.move(x + 70, y + 35, { steps: 4 })
  await expect.poll(transform).not.toBe(firstMove)
  await page.mouse.up()
  await expect(scale).toHaveText('1.6×')
  const released = await transform()
  await page.mouse.move(x, y)
  expect(await transform()).toBe(released)
  expect(await page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(true)
  expect(await terrain.evaluate(element => element.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true })))).toBe(false)
  await cluster.click()
  await expect(scale).toHaveText('3.2×')
})

test('a location icon stays anchored to its terrain point while panning and zooming', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/map?mods=none')
  await expectTerrain(page)
  await page.getByRole('searchbox', { name: 'Search map', exact: true }).fill('Knockout Stick Sara Sara Bazaar')
  await page.getByRole('button', { name: 'Show Knockout Stick on map', exact: true }).click()
  const viewport = page.getByRole('region', { name: 'Interactive world map', exact: true })
  await viewport.scrollIntoViewIfNeeded()
  const marker = viewport.getByRole('button', { name: 'Selected location: Knockout Stick', exact: true })
  const measure = () => marker.evaluate((element: HTMLButtonElement) => {
    const icon = element.getBoundingClientRect()
    const terrain = element.closest('.world-map-viewport')!.querySelector('.world-map-terrain img')!.getBoundingClientRect()
    return { x: icon.x + icon.width / 2, y: icon.y + icon.height / 2, width: icon.width,
      terrainX: terrain.x, terrainY: terrain.y, terrainWidth: terrain.width, terrainHeight: terrain.height,
      layoutOrigin: [element.offsetLeft, element.offsetTop] }
  })
  const initial = await measure()
  const u = (initial.x - initial.terrainX) / initial.terrainWidth
  const v = (initial.y - initial.terrainY) / initial.terrainHeight
  const expectAnchored = async () => {
    const current = await measure()
    expect(current.x).toBeCloseTo(current.terrainX + u * current.terrainWidth, 0)
    expect(current.y).toBeCloseTo(current.terrainY + v * current.terrainHeight, 0)
    expect(current.width).toBeCloseTo(initial.width, 1)
    // A moving layout origin rounds independently from the terrain transform and makes a stationary pin wobble
    expect(current.layoutOrigin).toEqual(initial.layoutOrigin)
  }
  await page.mouse.move(initial.x, initial.y)
  await page.mouse.down()
  for (const offset of [30, 70, 40]) {
    await page.mouse.move(initial.x + offset, initial.y - offset / 2, { steps: 3 })
    await expectAnchored()
  }
  expect((await measure()).terrainX).not.toBe(initial.terrainX)
  await page.mouse.up()
  await viewport.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect.poll(async () => (await measure()).terrainWidth).toBeGreaterThan(initial.terrainWidth)
  await expectAnchored()
})

test('overlapping chest choices stay reachable and map controls resist native scrolling', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  const MAX_NEARBY_CLUSTER_ATTEMPTS = 6
  await page.goto('/#/map?mods=none')
  await expectTerrain(page)
  await page.getByRole('searchbox', { name: 'Search map', exact: true }).fill('Knockout Stick Sara Sara Bazaar')
  await page.getByRole('button', { name: 'Show Knockout Stick on map', exact: true }).click()
  const viewport = page.getByRole('region', { name: 'Interactive world map', exact: true })
  const zoomIn = viewport.getByRole('button', { name: 'Zoom in', exact: true })
  while (await zoomIn.isEnabled()) await zoomIn.click()
  await expect(viewport.locator('.world-map-scale strong')).toHaveText('32.0×')
  await page.getByRole('button', { name: 'Close location details', exact: true }).click()
  await viewport.scrollIntoViewIfNeeded()
  const controls = viewport.locator('.world-map-zoom')
  const controlsBefore = await controls.boundingBox()
  await viewport.evaluate(element => {
    element.scrollTo({ left: 212, top: 96 })
    element.scrollLeft = 212
    element.scrollTop = 96
  })
  await expect.poll(() => viewport.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop }))).toEqual({ left: 0, top: 0 })
  const controlsAfter = await controls.boundingBox()
  expect(controlsAfter!.x).toBeCloseTo(controlsBefore!.x, 1)
  expect(controlsAfter!.y).toBeCloseTo(controlsBefore!.y, 1)
  const clusters = viewport.getByRole('button', { name: /locations near .+\. Choose a location$/ })
  // A scaled layer can magnify rasterized digits even when the button has the correct final size
  const scales = await clusters.first().locator('.world-map-marker-count').evaluate(count => {
    const result = []
    const viewport = count.closest('.world-map-viewport')
    for (let node: Element | null = count; node && node !== viewport; node = node.parentElement) {
      const transform = getComputedStyle(node).transform
      if (transform !== 'none') {
        const matrix = new DOMMatrixReadOnly(transform)
        result.push([matrix.a, matrix.d])
      }
    }
    return result
  })
  for (const scale of scales) expect(scale).toEqual([1, 1])
  const chooser = viewport.getByRole('region', { name: 'Nearby map locations', exact: true })
  const knockoutChoice = chooser.getByRole('button', { name: /^Knockout Stick Vanilla/ })
  const attempts = Math.min(await clusters.count(), MAX_NEARBY_CLUSTER_ATTEMPTS)
  for (let index = 0; index < attempts; index += 1) {
    await clusters.nth(index).click()
    await expect(chooser).toBeVisible()
    if (await knockoutChoice.count()) break
    await chooser.getByRole('button', { name: 'Close nearby locations', exact: true }).click()
  }
  await expect(knockoutChoice).toBeVisible()
  await expect(knockoutChoice).toContainText('Height 101')
  await expect(chooser.getByRole('button', { name: /^Potion Vanilla/ })).toContainText('Height 106')
  const mapBounds = (await viewport.boundingBox())!
  for (const target of [chooser, controls, knockoutChoice, chooser.getByRole('button', { name: 'Close nearby locations', exact: true })]) {
    const bounds = (await target.boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(mapBounds.x)
    expect(bounds.y).toBeGreaterThanOrEqual(mapBounds.y)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(mapBounds.x + mapBounds.width)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(mapBounds.y + mapBounds.height)
  }
  await knockoutChoice.click()
  await expect(chooser).toHaveCount(0)
  const details = page.getByRole('region', { name: 'Map location details', exact: true })
  await expect(details.getByRole('heading', { name: 'Knockout Stick', exact: true })).toBeVisible()
  await expect(details).toContainText('Height 101')
  await expect(details.getByRole('link', { name: 'Knockout Stick', exact: true })).toBeVisible()
})

test('a build draft survives a map research detour without allowing an unrelated navigation', async ({ page }) => {
  await page.goto('/#/builds/library/new')
  const equipment = page.getByRole('combobox', { name: 'Main hand', exact: true })
  await equipment.fill('Iron Sword')
  await page.getByRole('listbox', { name: 'Choose Main hand', exact: true }).getByRole('option').filter({ hasText: 'PC 1.7.0.1' }).filter({ has: page.locator('strong', { hasText: /^Iron Sword$/ }) }).click()
  await expect(equipment).toHaveValue('Iron Sword')
  await page.getByRole('link', { name: 'World Map', exact: true }).filter({ visible: true }).click()
  await expectTerrain(page)
  await expect(page.getByText('Your build draft is kept in this tab', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Return to build draft', exact: true }).click()
  await expect(equipment).toHaveValue('Iron Sword')
  await page.getByRole('link', { name: 'Inventory', exact: true }).filter({ visible: true }).click()
  await expect(page.getByText('Unsaved edits are still open', { exact: true })).toBeVisible()
  await expect(equipment).toHaveValue('Iron Sword')
})

test('native shops, underground bosses, and named regions reveal their exact locations', async ({ page }) => {
  await page.goto('/#/map')
  await expectTerrain(page)
  const before = await storedData(page)
  const search = page.getByRole('searchbox', { name: 'Search map', exact: true })
  await search.fill('Weapon Merchant Delende')
  await page.getByRole('button', { name: 'Show Weapon Merchant on map', exact: true }).first().click()
  const details = page.getByRole('region', { name: 'Map location details', exact: true })
  await expect(details.getByRole('heading', { name: 'Weapon Merchant', exact: true })).toBeVisible()
  await expect(details.getByRole('button', { name: 'Sources for Weapon Merchant location', exact: true })).toHaveCount(0)
  await expect(details).toContainText('Delende')
  await expect(details).toContainText('Shop stock')
  expect(await details.getByRole('link').count()).toBeGreaterThan(0)
  await search.fill('Canal Beast')
  await page.getByRole('button', { name: 'Show Canal Beast on map', exact: true }).click()
  await expect(details.getByRole('heading', { name: 'Canal Beast', exact: true })).toBeVisible()
  await expect(details.locator('.eyebrow')).toHaveText('Bosses')
  await expect(page.getByLabel('Map layer', { exact: true })).toHaveValue('1')
  await expect(page.getByRole('button', { name: 'Selected location: Canal Beast', exact: true })).toBeVisible()
  await expect(details.getByRole('link', { name: 'Canal Beast', exact: true })).toBeVisible()
  await search.fill('Spawning Meadows')
  await page.getByRole('button', { name: 'Show Spawning Meadows on map', exact: true }).click()
  await expect(details.getByRole('heading', { name: 'Spawning Meadows', exact: true })).toBeVisible()
  await expect(details.locator('.eyebrow')).toHaveText('Region')
  await expect(page.getByLabel('Map layer', { exact: true })).toHaveValue('0')
  expect(await storedData(page)).toEqual(before)
})

test('a temporary map source download failure can be retried without replacing local records', async ({ page }) => {
  let failures = 0
  await page.route(/\/assets\/world-map-[^/]+\.json$/, async route => {
    if (failures === 0) {
      failures += 1
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Temporarily unavailable' }) })
    } else await route.continue()
  })
  await page.goto('/#/map')
  await expect(page.getByText('Map unavailable', { exact: true })).toBeVisible()
  const before = await storedData(page)
  await page.getByRole('button', { name: 'Retry world map', exact: true }).click()
  await expectTerrain(page)
  expect(failures).toBe(1)
  expect(await storedData(page)).toEqual(before)
})

test('Silver Ore mining points have resource filters and item references independent of NPCs', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/map')
  await expectTerrain(page)
  const before = await storedData(page)
  await page.getByRole('searchbox', { name: 'Search map', exact: true }).fill('Silver Ore Rolling Quintar Fields')
  const result = page.getByRole('button', { name: 'Show Silver Ore node on map', exact: true })
  await result.click()
  const details = page.getByRole('region', { name: 'Map location details', exact: true })
  await expect(details.getByRole('heading', { name: 'Silver Ore node', exact: true })).toBeVisible()
  await expect(details.locator('.eyebrow')).toHaveText('Resources')
  await expect(details).toContainText('Mining point')
  await expect(details).toContainText('Rolling Quintar Fields')
  await expect(details.getByRole('link', { name: 'Silver Ore', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Selected location: Silver Ore node', exact: true })).toHaveClass(/world-map-marker--resource/)
  await page.getByRole('button', { name: 'NPCs', exact: true }).click()
  await expect(result).toBeVisible()
  await expect(details.locator('.eyebrow')).toHaveText('Resources')
  await page.getByRole('button', { name: 'Close location details', exact: true }).click()
  await page.getByRole('button', { name: 'Resources', exact: true }).click()
  await expect(result).toHaveCount(0)
  await expect(page.locator('.world-map-marker--resource')).toHaveCount(0)
  await page.getByRole('button', { name: 'Resources', exact: true }).click()
  await result.click()
  await expect(details.getByRole('heading', { name: 'Silver Ore node', exact: true })).toBeVisible()
  expect(await storedData(page)).toEqual(before)
})

test('Synthetic Map locations retain source badges, filters, reference links, and offline layers', { tag: MOBILE_TEST_TAG }, async ({ page, context, baseURL }, testInfo) => {
  const externalRequests: string[] = []
  page.on('request', request => { if (!request.url().startsWith(`${baseURL}/`)) externalRequests.push(request.url()) })
  await prepareSyntheticMap(page)
  await expectTerrain(page)
  const before = await storedData(page)
  const search = page.getByRole('searchbox', { name: 'Search map', exact: true })
  await search.fill('Synthetic map blade')
  const result = page.getByRole('button', { name: 'Show Synthetic map blade on map', exact: true })
  await expect(result).toBeVisible()
  await result.click()
  const details = page.getByRole('region', { name: 'Map location details', exact: true })
  await expect(details.getByRole('heading', { name: 'Synthetic map blade', exact: true })).toBeVisible()
  await expect(details.locator('.world-map-source-badge--mod')).toContainText('Synthetic Map')
  await details.getByRole('button', { name: 'Sources for Synthetic map blade location', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Sources for Synthetic map blade location', exact: true })).toContainText('Synthetic Map')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Selected location: Synthetic map blade', exact: true })).toHaveClass(/world-map-marker--mod/)
  const locationUrl = page.url()
  await page.getByRole('button', { name: 'Close location details', exact: true }).click()
  const sources = page.locator('.world-map-source-filters')
  await sources.getByRole('checkbox', { name: 'Synthetic Map', exact: true }).uncheck()
  await expect(result).toHaveCount(0)
  await sources.getByRole('checkbox', { name: 'Synthetic Map', exact: true }).check()
  await expect(result).toBeVisible()
  await page.getByRole('button', { name: 'Chests', exact: true }).click()
  await expect(result).toHaveCount(0)
  await page.getByRole('button', { name: 'Chests', exact: true }).click()
  await result.click()
  await details.getByRole('link', { name: 'Synthetic map blade', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Synthetic map blade', exact: true })).toBeVisible()
  await page.goto(locationUrl)
  await expectTerrain(page)
  await expect(details).toContainText('Synthetic Map')
  expect(await storedData(page)).toEqual(before)
  await page.getByRole('link', { name: /^(Data & Settings|Open data and settings)$/ }).filter({ visible: true }).click()
  const settings = page.getByRole('region', { name: 'Data & Settings', exact: true })
  await settings.getByRole('button', { name: 'Offline & Storage', exact: true }).click()
  await settings.getByRole('checkbox', { name: 'Maps', exact: true }).check()
  const prepare = settings.getByRole('button', { name: 'Prepare for offline use', exact: true })
  if (await prepare.isVisible()) await prepare.click()
  await expectOfflineReady(settings)
  await settings.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await context.setOffline(true)
  await page.reload()
  await expectTerrain(page)
  await expect(details.getByRole('heading', { name: 'Synthetic map blade', exact: true })).toBeVisible()
  await page.getByLabel('Map layer', { exact: true }).selectOption('9')
  await expectTerrain(page)
  await expect(page.getByLabel('Map layer', { exact: true })).toHaveValue('9')
  await page.screenshot({ path: testInfo.outputPath('world-map-offline-dungeon.png'), fullPage: true })
  expect(externalRequests).toEqual([])
})

test('imported map links retain their exact source when a different project revision is loaded', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await prepareSyntheticMap(page)
  const source = JSON.stringify({ ID: 'synthetic-map-overlay', Title: 'Synthetic Synthetic Map update', Version: 'synthetic', EditorVersion: 34, Equipment: [{ ID: 9000, Name: 'Synthetic replacement blade' }] })
  await page.goto('/#/mods/editor')
  await page.getByLabel('Open mod JSON file', { exact: true }).setInputFiles({ name: 'synthetic-expansion-update.json', mimeType: 'application/json', buffer: Buffer.from(source) })
  await expect(page.getByRole('status').filter({ hasText: /^Saved in this browser$/ })).toBeVisible()
  await page.getByRole('button', { name: 'Save to CryKit', exact: true }).click()
  await expect(page.getByText('Mod revision saved to CryKit', { exact: true })).toBeVisible()
  const before = await storedData(page)
  await page.goto('/#/map')
  await expectTerrain(page)
  await previewSyntheticMap(page)
  await page.getByRole('searchbox', { name: 'Search map', exact: true }).fill('Synthetic map blade')
  await page.getByRole('button', { name: 'Show Synthetic map blade on map', exact: true }).click()
  const link = page.getByRole('region', { name: 'Map location details', exact: true }).getByRole('link', { name: 'Synthetic map blade', exact: true })
  await link.click()
  await expect(page.getByRole('heading', { name: 'Synthetic map blade', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Synthetic replacement blade', exact: true })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Synthetic map blade', exact: true })).toBeVisible()
  expect(await storedData(page)).toEqual(before)
})

test('an arbitrary placement-only mod previews native loot without changing saved Game Setups', async ({ page }) => {
  const source = JSON.stringify({ ID: 'synthetic-map-placements', Title: 'Synthetic placements', Version: '1', EditorVersion: 34, Entities: [{ ID: 900001, EntityType: 5, BiomeID: 1, Coord: { X: -12, Y: 99, Z: 4 }, TreasureData: { LootType: 1, LootValue: 18, Style: 1 } }] })
  await page.goto('/#/mods/editor')
  await page.getByLabel('Open mod JSON file', { exact: true }).setInputFiles({ name: 'synthetic-placements.json', mimeType: 'application/json', buffer: Buffer.from(source) })
  await expect(page.getByRole('status').filter({ hasText: /^Saved in this browser$/ })).toBeVisible()
  await page.getByRole('button', { name: 'Save to CryKit', exact: true }).click()
  await expect(page.getByText('Mod revision saved to CryKit', { exact: true })).toBeVisible()
  const before = await storedData(page)
  await page.getByRole('link', { name: 'World Map', exact: true }).filter({ visible: true }).click()
  await expectTerrain(page)
  const savedSetup = before.planningGameSetupRevisionId!
  await page.getByLabel('Game Setup', { exact: true }).selectOption(savedSetup)
  await expect(page.getByLabel('Game Setup', { exact: true })).toHaveValue(savedSetup)
  await expect(page.locator('.world-map-mods [role="status"]')).toHaveCount(0)
  await expect(page.locator('.world-map-source-filters')).not.toContainText('Equipment Expansion')
  await page.locator('.world-map-mods > summary').click()
  await page.getByRole('button', { name: 'Preview vanilla only', exact: true }).click()
  const choice = page.locator('.world-map-mod-choices').getByRole('checkbox', { name: /^Synthetic placements/ })
  await choice.check()
  await page.getByRole('searchbox', { name: 'Search map', exact: true }).fill('Synthetic placements')
  await page.getByRole('button', { name: 'Show Tonic on map', exact: true }).click()
  const details = page.getByRole('region', { name: 'Map location details', exact: true })
  await expect(details.getByRole('heading', { name: 'Tonic', exact: true })).toBeVisible()
  await expect(details.locator('.world-map-source-badge--mod')).toContainText('Synthetic placements')
  await expect(details).toContainText('Spawning Meadows')
  await expect(details.getByRole('link', { name: 'Tonic', exact: true })).toBeVisible()
  await page.reload()
  await expectTerrain(page)
  await expect(details).toContainText('Synthetic placements')
  expect(await storedData(page)).toEqual(before)
  await page.locator('.world-map-mods > summary').click()
  await page.getByRole('button', { name: 'Preview vanilla only', exact: true }).click()
  await expect(page.locator('.world-map-mods [role="status"]')).toHaveCount(0)
  await expect(page.locator('.world-map-source-filters')).not.toContainText('Synthetic placements')
  await expect(page.locator('.world-map-source-filters')).not.toContainText('Equipment Expansion')
  await page.reload()
  await expectTerrain(page)
  await expect(page.locator('.world-map-mods [role="status"]')).toHaveCount(0)
  await expect(page.locator('.world-map-source-filters')).not.toContainText('Synthetic placements')
  await expect(page.locator('.world-map-source-filters')).not.toContainText('Equipment Expansion')
  expect(await storedData(page)).toEqual(before)
})
