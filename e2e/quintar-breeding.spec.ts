import { MOBILE_TEST_TAG } from './test-tags'
import { expectOfflineReady } from './offline-helpers'
import { expect, test, type Page } from '@playwright/test'
import { QUINTAR_BREEDING_STEPS, QUINTAR_GOLD_STEP_ID, QUINTAR_STEP, quintarParentsAfterStep, quintarRaceRequirements } from '../src/catalog/quintar-breeding'
import { createBlankPlaythrough, readLocalData, selectedPlaythrough } from './local-data-helpers'

const RAPID_TOGGLE_COUNT = 23
const pairingStep = (name: string) => QUINTAR_BREEDING_STEPS.find(step => step.parents && step.result?.name === name)!

interface QuintarRenderProbe {
  readonly untouchedTile: HTMLElement
  readonly contextBar: HTMLElement
  readonly completionChanges: (string | null)[]
  readonly statusLabels: (string | null)[]
  readonly frames: { readonly complete: string | null; readonly status: string | null; readonly disabled: boolean }[]
  readonly untouchedMutations: MutationRecord[]
  readonly contextMutations: MutationRecord[]
  readonly observers: MutationObserver[]
  frameId: number
}

async function waitForSaves(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true })
    return !window.dispatchEvent(event) || event.defaultPrevented
  }), { timeout: 30_000 }).toBe(false)
}

async function expectArtLoaded(page: Page, stepId: string) {
  const image = page.locator(`[data-step="${stepId}"] .quintar-tile__art img`)
  await image.scrollIntoViewIfNeeded()
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true)
}

async function expectSummaryArtwork(page: Page, stepId: string) {
  const image = page.locator('.progress-summary__icon img')
  const tileImage = page.locator(`[data-step="${stepId}"] .quintar-tile__art img`)
  await expect(image).toHaveAttribute('src', (await tileImage.getAttribute('src'))!)
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true)
}

async function openData(page: Page) {
  await page.getByRole('button', { name: /^(Data & Settings|Open data and settings)$/ }).filter({ visible: true }).click()
  return page.getByRole('region', { name: 'Data & Settings', exact: true })
}

test.beforeEach(async ({ page }) => {
  await page.goto('/#/progress')
  await expect(page.getByRole('heading', { name: 'Progress', exact: true })).toBeVisible()
  await page.getByRole('navigation', { name: 'Progress guides', exact: true }).getByRole('link', { name: 'Quintar breeding', exact: true }).click()
  await expect(page).toHaveURL(/#\/progress\/quintar$/)
  await createBlankPlaythrough(page)
})

test('step tiles toggle with mouse and keyboard, persist, and keep other records independent', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  const before = await readLocalData(page)
  const tiles = page.locator('.quintar-tile')
  await expect(tiles).toHaveCount(QUINTAR_BREEDING_STEPS.length)
  await expect(tiles.locator('button[aria-pressed="true"]')).toHaveCount(0)
  await expectSummaryArtwork(page, QUINTAR_STEP.babel)
  await expect(page.locator(`[data-step="${QUINTAR_STEP.babel}"] .quintar-tile__instructions`)).toHaveAttribute('open')
  await expect(page.locator(`[data-step="${QUINTAR_GOLD_STEP_ID}"] .quintar-tile__instructions`)).not.toHaveAttribute('open')
  const golden = tiles.filter({ has: page.getByRole('button', { name: /Hatch Golden Quintar/ }) })
  await expect(golden.locator('.quintar-tile__missing')).toBeVisible()
  const button = golden.getByRole('button')
  const art = golden.locator('.quintar-tile__art')
  expect(await art.evaluate(element => getComputedStyle(element).opacity)).toBe('0.78')
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await expect(button).toBeEnabled()
  await expect(tiles.locator('button[aria-pressed="true"]')).toHaveCount(1)
  expect(await art.evaluate(element => getComputedStyle(element).opacity)).toBe('1')
  await expect(golden).toContainText('Prerequisites not marked:')
  await expect(page.locator('.quintar-summary__next')).toContainText('Obtain Babel Quintar')
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  await expect(button).toBeEnabled()
  await page.getByRole('button', { name: /Step 1: Obtain Babel Quintar/ }).click()
  await expect(page.getByRole('button', { name: /Step 1: Obtain Babel Quintar/ })).toBeEnabled()
  await waitForSaves(page)
  await page.reload()
  await expect(page.getByRole('button', { name: /Step 1: Obtain Babel Quintar/ })).toHaveAttribute('aria-pressed', 'true')
  await expectSummaryArtwork(page, QUINTAR_STEP.ocarina)
  await page.getByRole('button', { name: 'Go to next step', exact: true }).click()
  await expect(page.getByRole('button', { name: /Step 2: Buy Quintar Ocarina/ })).toBeFocused()
  const after = await readLocalData(page)
  for (const key of ['inventory', 'inventoryEvents', 'characters', 'progress', 'scenarios', 'goals'] as const) expect(selectedPlaythrough(after)[key]).toEqual(selectedPlaythrough(before)[key])
  expect(Object.keys(selectedPlaythrough(after).quintarBreeding!)).toEqual([QUINTAR_STEP.babel])
  const width = await page.evaluate(() => ({ body: document.documentElement.scrollWidth, viewport: innerWidth }))
  expect(width.body).toBeLessThanOrEqual(width.viewport)
  await page.getByRole('navigation', { name: 'Progress guides', exact: true }).getByRole('link', { name: 'Class seals', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Vanilla class mastery board', exact: true })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Quintar breeding', exact: true })).toBeVisible()
})

test('step reference links open exact local details without marking progress', async ({ page }) => {
  const examples = [
    { step: QUINTAR_STEP.babel, name: 'Babel Quintar' },
    { step: QUINTAR_STEP.ocarina, name: 'Quintar Ocarina' },
    { step: QUINTAR_STEP.trustyBlue, name: 'Trusty Quintar (Blue)', heading: 'Trusty Quintar' },
    { step: pairingStep('Fancy Red').id, name: 'Incubator' },
  ]
  for (const example of examples) {
    const tile = page.locator(`[data-step="${example.step}"]`)
    if (!await tile.locator('.quintar-tile__instructions').evaluate((details: HTMLDetailsElement) => details.open)) await tile.locator('.quintar-tile__instructions > summary').click()
    await tile.getByRole('link', { name: example.name, exact: true }).click()
    await expect(page.getByRole('heading', { name: example.heading ?? example.name, exact: true })).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Quintar breeding', exact: true })).toBeVisible()
    await expect(tile.getByRole('button')).toHaveAttribute('aria-pressed', 'false')
  }
})

test('capture steps give encounter locations beside exact native monster links', async ({ page }) => {
  const examples = [
    { step: QUINTAR_STEP.trustyBlue, location: 'east of Yamagawa M.A. or northwest of Dione Shrine', name: 'Trusty Quintar (Blue)' },
    { step: QUINTAR_STEP.trustyRed, location: 'Overpass northwest of Okimoto N.S. or north of Sara Sara Beach', name: 'Trusty Quintar (Red)' },
    { step: QUINTAR_STEP.wokeRiver, location: 'northwest of Triton Shrine', name: 'Woke Quintar (River)' },
    { step: QUINTAR_STEP.brutishDesert, location: 'nests northeast or northwest of Sara Sara Bazaar', name: 'Brutish Quintar (Desert)' },
  ]
  for (const example of examples) {
    const tile = page.locator(`[data-step="${example.step}"]`)
    await tile.locator('.quintar-tile__instructions > summary').click()
    await expect(tile.locator('.quintar-tile__instructions')).toContainText(example.location)
    await expect(tile.getByRole('link', { name: example.name, exact: true })).toBeVisible()
    await expect(tile).not.toContainText('assumes')
  }
})

test('native race minimums, shop price, and care facts are actionable in the guide', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  const highland = page.locator(`[data-step="${pairingStep('Fancy Highland').id}"]`)
  const desert = page.locator(`[data-step="${pairingStep('Fancy Desert').id}"]`)
  for (const [tile, step] of [[highland, pairingStep('Fancy Highland')], [desert, pairingStep('Fancy Desert')]] as const) {
    await expect(tile.locator('.quintar-tile__instructions')).toHaveJSProperty('open', false)
    await expect(tile.locator('.quintar-tile__pair')).toBeVisible()
    await expect(tile.locator('.quintar-tile__missing')).toBeVisible()
    await expect(tile.locator('.quintar-tile__races')).toBeVisible()
    await expect(tile.locator('.quintar-tile__races')).toContainText('First-place wins before breeding')
    for (const parent of quintarRaceRequirements(step)) {
      await expect(tile.locator('.quintar-tile__races p').filter({ hasText: parent.name })).toHaveText(`${parent.name}${parent.wins === 0 ? 'No wins required' : `${parent.wins} different ${parent.wins === 1 ? 'track' : 'tracks'} total`}`)
    }
    const advice = quintarParentsAfterStep(step)
    if (advice.keep.length) await expect(tile.locator('.quintar-tile__keep')).toHaveText(`Keep: ${advice.keep.join(' and ')} for this plan.`)
    if (advice.release.length) await expect(tile.locator('.quintar-tile__release')).toHaveText(`After hatching: ${advice.release.join(' and ')} can be released for this route.`)
  }
  await highland.locator('.quintar-tile__instructions > summary').click()
  await page.locator(`[data-step="${QUINTAR_STEP.ocarina}"] .quintar-tile__instructions > summary`).click()
  await expect(page.locator(`[data-step="${QUINTAR_STEP.ocarina}"]`).getByRole('img', { name: '12 gold', exact: true })).toBeVisible()
  await expect(highland.getByRole('link', { name: 'Incubator', exact: true })).toBeVisible()
  await expect(highland.getByRole('link', { name: 'Quintar Egg', exact: true })).toHaveCount(0)
  await page.getByText('Breeding tips', { exact: true }).click()
  const tips = page.locator('.quintar-tips')
  await expect(tips).toContainText('Each hatch consumes 1 Incubator')
  await expect(tips).toContainText('Quintar Cookie: feed below 60 fullness. Adds 100 happiness')
  await expect(tips).toContainText('still needs food or rest to reach the Happy! status')
  await expect(tips).not.toContainText('recommends two')
  await expect(tips).not.toContainText('assumptions')
  await expect(tips.getByRole('button', { name: 'Quintar guide sources', exact: true })).toHaveCount(1)
  await tips.getByRole('button', { name: 'Quintar guide sources', exact: true }).click()
  const sources = page.getByRole('dialog', { name: 'Quintar guide sources', exact: true })
  await expect(sources).toContainText('Location tips and route order')
  await expect(sources.getByRole('link', { name: 'Quintar Breeding, Method 2', exact: true })).toHaveAttribute('href', 'https://crystal-project.fandom.com/wiki/Quintar_Breeding?oldid=13333')
  await page.keyboard.press('Escape')
  await expect(sources).toHaveCount(0)

})

test('rapid toggles hold the final requested state without flashing or changing unrelated tiles and controls', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  const target = page.locator(`[data-step="${QUINTAR_STEP.babel}"]`)
  const queuedState = await page.evaluate(({ targetId, untouchedId, clicks }) => {
    const tile = document.querySelector<HTMLElement>(`[data-step="${targetId}"]`)!
    const button = tile.querySelector<HTMLButtonElement>('button')!
    const status = tile.querySelector<HTMLElement>('.quintar-tile__status')!
    const untouchedTile = document.querySelector<HTMLElement>(`[data-step="${untouchedId}"]`)!
    const contextBar = document.querySelector<HTMLElement>('.context-bar')!
    const probe: QuintarRenderProbe = { untouchedTile, contextBar, completionChanges: [], statusLabels: [], frames: [], untouchedMutations: [], contextMutations: [], observers: [], frameId: 0 }
    const completionObserver = new MutationObserver(records => probe.completionChanges.push(...records.map(record => record.oldValue)))
    const statusObserver = new MutationObserver(() => probe.statusLabels.push(status.textContent))
    const untouchedObserver = new MutationObserver(records => probe.untouchedMutations.push(...records))
    const contextObserver = new MutationObserver(records => probe.contextMutations.push(...records))
    completionObserver.observe(tile, { attributes: true, attributeFilter: ['data-complete'], attributeOldValue: true })
    statusObserver.observe(status, { childList: true, characterData: true, subtree: true })
    untouchedObserver.observe(untouchedTile, { attributes: true, childList: true, characterData: true, subtree: true })
    contextObserver.observe(contextBar, { attributes: true, childList: true, characterData: true, subtree: true })
    probe.observers.push(completionObserver, statusObserver, untouchedObserver, contextObserver)
    const sample = () => {
      probe.frames.push({ complete: tile.getAttribute('data-complete'), status: status.textContent, disabled: button.disabled })
      probe.frameId = requestAnimationFrame(sample)
    }
    ;(window as unknown as { quintarRenderProbe: QuintarRenderProbe }).quintarRenderProbe = probe
    for (let index = 0; index < clicks; index += 1) button.click()
    probe.frameId = requestAnimationFrame(sample)
    const event = new Event('beforeunload', { cancelable: true })
    return { protected: !window.dispatchEvent(event) || event.defaultPrevented, disabled: button.disabled }
  }, { targetId: QUINTAR_STEP.babel, untouchedId: QUINTAR_GOLD_STEP_ID, clicks: RAPID_TOGGLE_COUNT })
  expect(queuedState).toEqual({ protected: true, disabled: false })
  await expect(target).toHaveAttribute('data-complete', 'true')
  await expect(target.getByRole('button')).toBeEnabled()
  await waitForSaves(page)
  await expect(target.locator('.quintar-tile__instructions')).not.toHaveAttribute('open')
  await expect(page.locator(`[data-step="${QUINTAR_STEP.ocarina}"] .quintar-tile__instructions`)).toHaveAttribute('open')
  await target.evaluate(tile => {
    const button = tile.querySelector<HTMLButtonElement>('button')!
    button.click()
    button.click()
  })
  await expect(target.getByRole('button')).toBeEnabled()
  await waitForSaves(page)
  await expect(target).not.toHaveAttribute('aria-busy', 'true')
  const observation = await page.evaluate((untouchedId) => {
    const probe = (window as unknown as { quintarRenderProbe: QuintarRenderProbe }).quintarRenderProbe
    cancelAnimationFrame(probe.frameId)
    probe.observers.forEach(observer => observer.disconnect())
    return {
      completionChanges: probe.completionChanges,
      statusLabels: probe.statusLabels,
      frames: probe.frames,
      sameTile: probe.untouchedTile === document.querySelector(`[data-step="${untouchedId}"]`),
      sameContext: probe.contextBar === document.querySelector('.context-bar'),
      untouchedMutations: probe.untouchedMutations.length,
      contextMutations: probe.contextMutations.length,
    }
  }, QUINTAR_GOLD_STEP_ID)
  expect(observation.completionChanges).toEqual(['false'])
  expect(observation.statusLabels).toEqual(['Complete'])
  expect(observation.frames.length).toBeGreaterThan(0)
  expect(observation.frames.every(frame => frame.complete === 'true' && frame.status === 'Complete' && !frame.disabled)).toBe(true)
  expect(observation).toMatchObject({ sameTile: true, sameContext: true, untouchedMutations: 0, contextMutations: 0 })
  expect(Object.keys(selectedPlaythrough(await readLocalData(page)).quintarBreeding!)).toEqual([QUINTAR_STEP.babel])
  await page.reload()
  await expect(target).toHaveAttribute('data-complete', 'true')
})

test('a failed tile save rolls back and can be retried in place', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  const before = await readLocalData(page)
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function(value: unknown, key?: IDBValidKey) {
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') {
        IDBObjectStore.prototype.put = original
        throw new DOMException('Synthetic quota failure', 'QuotaExceededError')
      }
      return key === undefined ? original.call(this, value) : original.call(this, value, key)
    }
  })
  const button = page.getByRole('button', { name: /Step 1: Obtain Babel Quintar/ })
  await button.click()
  await expect(page.getByText('Step not saved', { exact: true })).toBeVisible()
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  expect(await readLocalData(page)).toEqual(before)
  await page.getByRole('button', { name: 'Retry step', exact: true }).click()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Step not saved', { exact: true })).not.toBeVisible()
  await expect(button).toBeEnabled()
  await waitForSaves(page)
  await page.reload()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
})

test('the whole guide completes offline and keeps progress separate between playthroughs', async ({ page, context }) => {
  const originalId = selectedPlaythrough(await readLocalData(page)).id
  let panel = await openData(page)
  await panel.getByRole('button', { name: 'Offline & Storage', exact: true }).click()
  const prepare = panel.getByRole('button', { name: 'Prepare for offline use', exact: true })
  if (await prepare.isVisible()) await prepare.click()
  await expectOfflineReady(panel)
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Quintar breeding', exact: true })).toBeVisible()
  await expectArtLoaded(page, QUINTAR_STEP.babel)
  await expectArtLoaded(page, QUINTAR_STEP.ocarina)
  await expectArtLoaded(page, QUINTAR_STEP.trustyBlue)
  await expectArtLoaded(page, pairingStep('Fancy Red').id)
  await expectArtLoaded(page, QUINTAR_GOLD_STEP_ID)
  for (const step of QUINTAR_BREEDING_STEPS) {
    await expectSummaryArtwork(page, step.id)
    const button = page.locator(`[data-step="${step.id}"]`).getByRole('button')
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await expect(button).toBeEnabled()
  }
  await expect(page.locator('.quintar-summary__next')).toContainText('Guide complete')
  await expectSummaryArtwork(page, QUINTAR_GOLD_STEP_ID)
  await expect(page.locator('.quintar-tile__missing')).toHaveCount(0)
  await waitForSaves(page)
  await page.reload()
  await expect(page.locator('.quintar-tile[data-complete="true"]')).toHaveCount(QUINTAR_BREEDING_STEPS.length)
  await createBlankPlaythrough(page)
  await expect(page.locator('.quintar-tile[data-complete="true"]')).toHaveCount(0)
  panel = await openData(page)
  await panel.getByRole('button', { name: 'Playthrough', exact: true }).click()
  await panel.getByRole('combobox', { name: 'Active Playthrough', exact: true }).selectOption(originalId)
  await expect(panel).toBeVisible()
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await expect(panel).not.toBeVisible()
  const progress = page.locator('.rail').getByRole('button', { name: 'Progress', exact: true })
  if (await progress.getAttribute('aria-expanded') === 'false') await progress.click()
  await page.locator('.rail').getByRole('link', { name: 'Quintar breeding', exact: true }).click()
  await expect(page.locator('.quintar-tile[data-complete="true"]')).toHaveCount(QUINTAR_BREEDING_STEPS.length)
  await page.locator(`[data-step="${QUINTAR_STEP.babel}"]`).getByRole('button').click()
  await expect(page.locator(`[data-step="${QUINTAR_STEP.babel}"]`).getByRole('button')).toBeEnabled()
  await expectSummaryArtwork(page, QUINTAR_STEP.babel)
  await expect(page.locator(`[data-step="${QUINTAR_GOLD_STEP_ID}"]`)).toHaveAttribute('data-complete', 'true')
  await waitForSaves(page)
  await context.setOffline(false)
})
