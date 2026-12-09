import { openCustomDefinition } from './definition-fixtures'
import { referencePath } from './reference-helpers'
import { expectOfflineReady } from './offline-helpers'
import { readLocalData, replacePlannerFixture, waitForPlannerReady } from './local-data-helpers'
import { syntheticCatalog } from '../src/workspace/test-helpers'
import { sourcePayloadValid } from '../src/domain/source-fulfillment'
import type { CatalogEntity } from '../src/domain/types'
import { CURRENT_CATALOG } from '../src/catalog/bundled'
import { expect, test, type Locator, type Page } from '@playwright/test'
import gameArtwork from '../src/catalog/game-artwork.json' with { type: 'json' }

const COIN_ARTWORK = { gold: gameArtwork.uiArtwork.goldCoin.asset, silver: gameArtwork.uiArtwork.silverCoin.asset, copper: gameArtwork.uiArtwork.copperCoin.asset }
const MONEY_SOURCES = [{ sourceId: 'https://money.example.test/synthetic-shop', locator: 'Synthetic shop and crafting notes' }]
const MONEY_SHOP: CatalogEntity = { id: 'synthetic:money-shop' as CatalogEntity['id'], name: 'Synthetic coin shop', kind: 'location', aliases: [], sources: MONEY_SOURCES, fields: { 'Table: Shop': { state: 'known', value: [{ Item: 'Stout Shield', 'Cost (copper)': 30 }], sources: MONEY_SOURCES } } }
const MONEY_DESCRIPTION: CatalogEntity = { id: 'synthetic:money-description' as CatalogEntity['id'], name: 'Synthetic crafting recipe', kind: 'item', aliases: [], sources: MONEY_SOURCES, fields: {}, rawDescription: 'Synthetic crafting fee: 30 silver. Silver Bow x1; Gold Ingot x3.' }
const MONEY_CATALOG = syntheticCatalog('browser-money-evidence', undefined, { [MONEY_SHOP.id]: MONEY_SHOP, [MONEY_DESCRIPTION.id]: MONEY_DESCRIPTION })

function costRow(page: Page) {
  return page.getByRole('region', { name: 'Definition facts', exact: true }).locator('.definition-row').filter({ has: page.locator('dt', { hasText: /^Cost$/ }) })
}

async function loadedCoins(container: Locator, count: number) {
  const images = container.locator('.money-coin img')
  await expect(images).toHaveCount(count)
  await expect.poll(() => images.evaluateAll(nodes => nodes.every(node => {
    const image = node as HTMLImageElement
    return image.complete && image.naturalWidth === 16 && image.naturalHeight === 18 && new URL(image.src).origin === location.origin
  }))).toBe(true)
  await expect(container.locator('.money-coin')).toHaveText(Array.from({ length: count }, () => /^\d+$/))
  for (const [coin, asset] of Object.entries(COIN_ARTWORK)) {
    const image = container.locator(`.money-coin[data-coin="${coin}"] img`)
    if (await image.count()) await expect(image).toHaveAttribute('src', new RegExp(`${asset}-[^/]+\\.png$`))
  }
}

test('whole and mixed coin prices use local icons and remain available offline', async ({ page, context }) => {
  const external: string[] = []
  page.on('request', request => { if (!['127.0.0.1', 'localhost'].includes(new URL(request.url()).hostname)) external.push(request.url()) })
  for (const [entityId, label, coins] of [
    ['base:equipment:336', '10 silver', 1],
    ['base:equipment:320', '3 gold, 50 silver', 2],
    ['base:equipment:107', '7 silver, 10 copper', 2],
    ['base:equipment:337', '25 gold', 1],
  ] as const) {
    await page.goto(referencePath(entityId))
    await expect(costRow(page).getByRole('img', { name: label, exact: true })).toBeVisible()
    await loadedCoins(costRow(page), coins)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }

  await page.getByRole('link', { name: /^(Data & Settings|Open data and settings)$/ }).filter({ visible: true }).click()
  const panel = page.getByRole('region', { name: 'Data & Settings', exact: true })
  await panel.getByRole('button', { name: 'Offline & Storage', exact: true }).click()
  const prepare = panel.getByRole('button', { name: 'Prepare for offline use', exact: true })
  if (await prepare.isVisible()) await prepare.click()
  await expectOfflineReady(panel)
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await context.setOffline(true)
  await page.goto(referencePath('base:equipment:107'))
  await page.reload()
  await expect(costRow(page).getByRole('img', { name: '7 silver, 10 copper', exact: true })).toBeVisible()
  await loadedCoins(costRow(page), 2)
  expect(external).toEqual([])
})

test('shop tables and descriptions show coins while custom editing retains copper units', async ({ page }) => {
  // Authored shop and recipe text exercise formatting without claiming removed native acquisition data
  expect(MONEY_CATALOG.id).not.toBe(CURRENT_CATALOG.id)
  expect(sourcePayloadValid(MONEY_CATALOG)).toBe(true)
  await page.goto('/#/reference')
  await waitForPlannerReady(page)
  await replacePlannerFixture(page, await readLocalData(page), [MONEY_CATALOG])
  await page.goto(referencePath(MONEY_SHOP.id, MONEY_CATALOG.id, MONEY_CATALOG.revisionId, MONEY_SHOP.name))
  const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Stout Shield', exact: true }) })
  await expect(row.getByRole('img', { name: '30 copper', exact: true })).toBeVisible()
  await loadedCoins(row, 1)

  await page.goto(referencePath(MONEY_DESCRIPTION.id, MONEY_CATALOG.id, MONEY_CATALOG.revisionId, MONEY_DESCRIPTION.name))
  const description = page.locator('.reference-description')
  await expect(description).toHaveCount(1)
  await expect(description).toContainText('Synthetic crafting fee:')
  await expect(description.getByRole('img', { name: '30 silver', exact: true })).toBeVisible()
  await loadedCoins(description, 1)
  await expect(description).toContainText('Silver Bow x1')
  await expect(description).toContainText('Gold Ingot x3')

  await openCustomDefinition(page)
  await page.getByRole('button', { name: 'Edit custom definition', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Edit custom definition: Synthetic custom sword', exact: true })
  await editor.getByLabel('Fact to edit').selectOption('Cost (copper)')
  await expect(editor.getByRole('spinbutton', { name: 'Value for Cost (copper)', exact: true })).toHaveValue('1000')
})

test('definition picker descriptions use the same coin display', async ({ page }) => {
  await page.goto('/#/inventory')
  await waitForPlannerReady(page)
  const name = 'Synthetic priced item'
  await openCustomDefinition(page, name)
  await page.getByRole('button', { name: 'Edit custom definition', exact: true }).click()
  const editor = page.getByRole('dialog', { name: `Edit custom definition: ${name}`, exact: true })
  await editor.getByRole('textbox', { name: 'Description', exact: true }).fill('Synthetic crafting fee: 30 silver.')
  await editor.getByRole('button', { name: 'Save personal revision', exact: true }).click()
  await expect(editor).not.toBeVisible()
  await page.goto('/#/inventory')
  await waitForPlannerReady(page)
  await page.getByRole('button', { name: 'Add item', exact: true }).click()
  await page.getByRole('button', { name: 'Choose Item definition', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search available definitions', exact: true }).fill(name)
  const choice = page.locator('[data-definition-result]').filter({ has: page.getByText(name, { exact: true }) }).first()
  await expect(choice.getByRole('img', { name: '30 silver', exact: true })).toBeAttached()
  await loadedCoins(choice, 1)
  await expect(choice.locator('.picker-result__description')).toHaveAttribute('title', /30 silver/)
})

test('failed coin images preserve readable denomination labels', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const page = await context.newPage()
  await page.route(url => Object.values(COIN_ARTWORK).some(asset => url.pathname.startsWith(`/assets/${asset}-`)), route => route.abort())
  await page.goto(`${baseURL}${referencePath('base:equipment:320')}`)
  const cost = costRow(page)
  await expect(cost.getByRole('img', { name: '3 gold, 50 silver', exact: true })).toBeVisible()
  await expect(cost.locator('.money-coin img')).toHaveCount(0)
  await expect(cost.locator('.money-coin')).toHaveText(['3 gold', '50 silver'])
  await context.close()
})
