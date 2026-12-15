import { withEditorCheckpoint, openBuildShare } from './planning-header-helpers'
import { CURRENT_NATIVE_LABEL, CURRENT_GAME_VERSION, referencePath } from './reference-helpers'
import { crystalEditSourceKey } from '../src/interchange/source-identity'
import { formatCatalogSourceId, CATALOG_GAME } from '../src/domain/source-identity'
import { openStatBreakdown } from './calculation-presentation-helpers'
import { MOBILE_TEST_TAG } from './test-tags'
import { expect, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test'
import { NATIVE_DATA } from '../src/domain/calculation-rules'
import type { LocalData } from '../src/domain/types'
import { SYNTHETIC_LIBRARY_SOURCES, SYNTHETIC_LIBRARY_OBSERVATIONS, importSyntheticLibrary, modLibraryTest as test } from './mod-library-fixtures'
const syntheticSources = { mods: SYNTHETIC_LIBRARY_SOURCES }
import { CURRENT_CATALOG, DEFAULT_CATALOG, compileBundledSourceId } from '../src/catalog/bundled'
import { createSampleLocalData } from '../src/domain/sample-data'
import { createPersonalDefinition } from '../src/domain'
import { CRYSTAL_PROJECT_WORKSHOP_URL } from '../src/domain/mod-workshop'
import { expectOfflineReady } from './offline-helpers'
import { openBuildGameSetup, openGameSetupSection, waitForPlannerReady, selectedGuestPlannerName, readLocalData as storedData } from './local-data-helpers'
import { createHash } from 'node:crypto'
import { readManagedGuestWorkspace } from './guest-planner-reader'
import { blobIdentity } from '../src/workspace/blobs'
import { readEditorContent } from '../src/workspace/editor-document'
import type { WorkspaceState } from '../src/workspace/documents'
import { readFile } from 'node:fs/promises'

const MOD_LIBRARY_JOURNEY_TIMEOUT_MS = 90_000
const HISTORICAL_PROFILE_SETUP_TIMEOUT_MS = 60_000

async function includeObservedMod(page: Page, name: string) {
  const card = page.getByRole('region', { name, exact: true })
  await card.getByRole('button', { name: 'Add to Reference', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Remove from Reference', exact: true })).toBeVisible()
  // Membership is optimistic; fault injection and later edits require the confirmed durable save
  await expect(card.getByRole('status').filter({ hasText: 'Added to Reference' })).toBeVisible()
}

const includeObservedDoge = (page: Page) => includeObservedMod(page, 'Synthetic Shield')
const includeObservedBloodmage = (page: Page) => includeObservedMod(page, 'Bloodmage')

function catalogHeading(page: Page, path: string, name: string) {
  const href = path.slice(1)
  return page.locator(`a.reference-card[href^=${JSON.stringify(href)}]`).getByRole('heading', { name, exact: true })
}

function currentBloodmageHeading(page: Page) {
  const path = referencePath('bloodmage', SYNTHETIC_LIBRARY_OBSERVATIONS.id, SYNTHETIC_LIBRARY_OBSERVATIONS.revisionId, 'Bloodmage')
  return catalogHeading(page, path, 'Bloodmage')
}

const MOD_ID = 'synthetic-editor-library'
const SOURCE = JSON.stringify({ ID: MOD_ID, Title: 'Synthetic calculation mod', Version: '1', EditorVersion: 34, System: { BattleConfig: { ...NATIVE_DATA.battleConfig, TwoHandedPAtkFlat: 80, StrWhileUnarmedBonusFlat: 60 } }, Passives: [{ ID: 9000, Name: 'Synthetic unarmed', PP: 1, IsInnate: false, IsLearnable: true, StatMods: [{ Tag: 474, Value1: 0, Value2: 0 }] }] })

test.describe('fresh Mod Library', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('offers optional Workshop projects and restores the list after an unmatched search', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
    await page.goto('/#/mods')
    await waitForPlannerReady(page)
    for (const [name, id] of [['All Maps!!!', '3787126266'], ['Exp/Lxp Limiters', '3359004348']] as const) {
      const card = page.getByRole('region', { name, exact: true })
      await expect(card).toContainText('Bundled JSON')
      await expect(card).toContainText('By GargoyleGuy')
      await expect(card).toContainText('Not in Reference')
      if (name === 'All Maps!!!') {
        await expect(card).toContainText('Preview this mod in World Map')
        await expect(card.getByRole('button', { name: 'View catalog entries' })).toBeDisabled()
      }
      await expect(card.getByRole('link', { name: `View ${name} on Steam Workshop` })).toHaveAttribute('href', `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`)
    }
    await expect(page.getByRole('button', { name: 'Import mod', exact: true })).toBeVisible()
    await expect(page.getByRole('searchbox', { name: 'Search mods', exact: true })).toBeVisible()
    await expect(page.getByText('Enabled mods appear first.', { exact: true })).toBeVisible()

    const input = page.getByLabel('Import mod JSON', { exact: true })
    const file = { name: 'synthetic-first-mod.json', mimeType: 'application/json', buffer: Buffer.from(SOURCE) }
    const addToReference = page.getByRole('checkbox', { name: 'Add this mod to Reference', exact: true })
    await input.setInputFiles(file)
    await expect(addToReference).toBeChecked()
    await addToReference.uncheck()
    await page.getByRole('region', { name: 'Import mod choices' }).getByRole('button', { name: 'Cancel', exact: true }).click()
    await input.setInputFiles(file)
    await expect(addToReference).toBeChecked()
    await expect(page.getByRole('checkbox', { name: 'Enable this version for new Game Setups', exact: true })).not.toBeChecked()
    await page.getByRole('button', { name: 'Add mod JSON', exact: true }).click()

    const mod = page.getByRole('region', { name: 'Synthetic calculation mod', exact: true })
    const search = page.getByRole('searchbox', { name: 'Search mods', exact: true })
    await expect(mod).toBeVisible()
    await expect(mod.getByRole('button', { name: 'Remove from Reference', exact: true })).toBeVisible()
    await search.fill('no such mod')
    await expect(page.getByText('No mods match this search.', { exact: true })).toBeVisible()
    await expect(mod).toHaveCount(0)
    await page.getByRole('button', { name: 'Clear search', exact: true }).click()
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    await expect(mod).toBeVisible()
  })
})

test('mod cards separate Reference browsing from Game Setup state and secondary editing', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/mods')
  const card = page.getByRole('region', { name: 'Synthetic Equipment', exact: true })
  await expect(card.getByRole('button', { name: 'View catalog entries', exact: true })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Add to Reference', exact: true })).toBeVisible()
  await expect(card).toContainText('Not in Reference')
  await expect(card.getByText('Enabled status not recorded', { exact: true })).toHaveClass(/badge--neutral/)
  await expect(card.getByRole('button', { name: 'Edit mod JSON', exact: true })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Add catalog entry', exact: true })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Import updated version', exact: true })).toBeVisible()
  await expect(card.locator('.mod-library__identity').getByText('Imported JSON', { exact: true })).toBeVisible()
  for (const name of ['Import mod', 'Open mod editor', 'Game Setups']) await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
  const manual = page.getByRole('region', { name: 'Additional Boss: Pinga', exact: true })
  await expect(manual.getByText('Mod JSON unavailable', { exact: true })).toBeVisible()
  await expect(manual.getByRole('button', { name: 'Add catalog entry', exact: true })).toBeEnabled()
  expect(await manual.getByRole('button', { name: 'Add catalog entry', exact: true }).evaluate(element => element.closest('details'))).toBeNull()
  await expect(page.getByText("Add to Reference makes a mod browsable.", { exact: false })).toBeVisible()
  await card.locator('.mod-library__versions > summary').click()
  await expect(card).toContainText('Imported JSON')
  await expect(card.getByRole('button', { name: 'Edit this version', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('temporary mod details retain reporting without publishing or editing the catalog', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/mods')
  const card = page.getByRole('region', { name: 'Synthetic Shield', exact: true })
  await expect(card).toBeVisible()
  const before = await storedData(page)
  await card.getByRole('button', { name: 'View catalog entries', exact: true }).click()
  await page.locator('.reference-card').filter({ has: page.getByRole('heading', { name: 'Synthetic Shield', exact: true }) }).click()
  await expect(page.getByRole('link', { name: 'Report a data issue', exact: true })).toHaveAttribute('href', 'https://github.com/j-256/crykit/issues/new')
  await expect(page.getByRole('button', { name: 'Collect into Game Setup revision', exact: true })).toHaveCount(0)
  expect(await storedData(page)).toEqual(before)
})

async function finishModLibraryJourney(context: BrowserContext | undefined, startedAt: number, checksCompleted: boolean, info: TestInfo): Promise<void> {
  let cleanupCompleted = false
  try { await context?.close(); cleanupCompleted = true }
  finally {
    await info.attach('complete-journey-receipt', { contentType: 'application/json', body: JSON.stringify({ elapsedMs: startedAt ? Date.now() - startedAt : undefined, setupStarted: startedAt > 0, checksCompleted, cleanupCompleted, sameContextAcrossCheckpoints: true, setupAndCleanupIncluded: true, qualification: 'One native browser context and database continue across every checkpoint. The editor group uses the separately timed worker-scoped synthetic library seed; full verification includes that preparation too.' }) })
  }
}

// The boundary starts from an empty browser and preserves the prelaunch profile without migrating it
async function openAfterPrelaunchBoundary(page: Page): Promise<LocalData> {
  const before = createSampleLocalData({ ...DEFAULT_CATALOG, revisionId: 'catalog-v1' as typeof DEFAULT_CATALOG.revisionId })
  const canonical = createPersonalDefinition(before, { name: 'Synthetic retained definition', kind: 'item' })
  const legacyIds = ['base:class:warrior', 'base:class:cleric', 'base:class:rogue', 'base:class:wizard', 'base:item:short-sword', 'base:item:buckler', 'base:item:breastplate', 'base:item:short-staff', 'base:item:hemp-robe', 'base:item:dirk', 'base:item:leather-outfit', 'base:item:oak-wand']
  const historical = (data: LocalData): LocalData => {
    let json = JSON.stringify(data)
    for (const id of legacyIds) json = json.replaceAll(compileBundledSourceId(id), id)
    return JSON.parse(json) as LocalData
  }
  await page.goto('/icon.svg')
  await page.evaluate(({ beforeText, afterText }) => new Promise<void>((resolve, reject) => {
    const before = JSON.parse(beforeText) as LocalData
    const after = JSON.parse(afterText) as LocalData
    const HISTORICAL_NATIVE_DATABASE_VERSION = 40
    const request = indexedDB.open('crykit', HISTORICAL_NATIVE_DATABASE_VERSION)
    request.onupgradeneeded = () => {
      const schemas: Record<string, string[]> = { localDatas: ['id', 'revision', 'updatedAt'], catalogs: ['key', 'id', 'revisionId', 'checksum'], evidence: ['id', 'sourceDigest', 'group'], sources: ['id', 'digest', 'format'], history: ['id', 'localDataId', '[localDataId+nextRevision]'], imports: ['id', 'sourceDigest', 'localDataId'], meta: ['key'] }
      for (const [name, [keyPath, ...indexes]] of Object.entries(schemas)) {
        const store = request.result.createObjectStore(name, { keyPath })
        for (const index of indexes) store.createIndex(index, index === '[localDataId+nextRevision]' ? ['localDataId', 'nextRevision'] : index)
      }
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const transaction = database.transaction(['localDatas', 'history'], 'readwrite')
      transaction.objectStore('localDatas').put({ id: 'local-data-record', revision: after.revision, updatedAt: after.updatedAt, localData: after, lineage: { rootLocalDataId: before.id } })
      transaction.objectStore('history').put({ id: 'synthetic-historical-save', localDataId: before.id, command: 'save', previousRevision: before.revision, nextRevision: after.revision, before, after, recordedAt: after.updatedAt })
      transaction.oncomplete = () => { database.close(); resolve() }
      transaction.onabort = () => { database.close(); reject(transaction.error) }
    }
  }), { beforeText: JSON.stringify(historical(before)), afterText: JSON.stringify(historical(canonical)) })
  await page.goto('/#/mods')
  await expect(page.getByRole('heading', { name: 'A new source catalog', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Start new workspace', exact: true }).click()
  await waitForPlannerReady(page)
  await expect(page.getByRole('heading', { name: 'Mods', exact: true })).toBeVisible()
  const retained = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('crykit')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result, read = database.transaction('localDatas').objectStore('localDatas').get('local-data-record')
      read.onsuccess = () => { database.close(); resolve(read.result.localData) }
      read.onerror = () => { database.close(); reject(read.error) }
    }
  }))
  expect(retained).toEqual(historical(canonical))
  const fresh = await storedData(page)
  expect(fresh.id).not.toBe(canonical.id)
  expect(fresh.personalDefinitions).toEqual({})
  return fresh
}

test.describe('starts explicitly after a prelaunch profile, then retains launch records through Reference changes', () => {
  test.describe.configure({ mode: 'serial' })
  // Override the inherited seed before Playwright configures manually owned contexts
  test.use({ storageState: { cookies: [], origins: [] } })
  let context: BrowserContext | undefined, page: Page, canonical: LocalData
  let startedAt = 0, checksCompleted = false
  // These checkpoints share the new launch workspace; a later checkpoint cannot replace its predecessor
  test.beforeAll(async ({ browser, baseURL, viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, colorScheme, serviceWorkers, ignoreHTTPSErrors }, info) => {
    info.setTimeout(HISTORICAL_PROFILE_SETUP_TIMEOUT_MS)
    startedAt = Date.now()
    context = await browser.newContext({ baseURL, viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, colorScheme, serviceWorkers, ignoreHTTPSErrors })
    page = await context.newPage()
    canonical = await openAfterPrelaunchBoundary(page)
  })
  test.afterAll(async ({}, info) => { await finishModLibraryJourney(context, startedAt, checksCompleted, info) })

  test('retains saved launch records and exact imported bytes through Reference changes', { tag: MOBILE_TEST_TAG }, async () => {
    await importSyntheticLibrary(page)
    const archive = await archiveDigests(page)
    for (const title of ['Synthetic Shield', ...['Synthetic Moonlight', 'Synthetic Rules'].map(prefix => syntheticSources.mods.find(mod => mod.title.startsWith(prefix))!.title)]) {
      const card = page.getByRole('region', { name: title, exact: true })
      const toggle = card.getByRole('button', { name: /^(Add to Reference|Remove from Reference)$/ })
      const included = await toggle.getAttribute('aria-pressed') === 'true'
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', String(!included))
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', String(included))
    }
    let afterArchive: Readonly<Record<string, string>> | undefined
    // One head-checked admission supplies the adjacent metadata and exact original-byte proofs
    const afterManaged = await readManagedGuestWorkspace(page, async state => { afterArchive = await archiveDigests(page, state) })
    const afterToggles = afterManaged?.planner.localData ?? await storedData(page)
    expect(afterToggles.buildRevisions).toEqual(canonical.buildRevisions)
    expect(afterToggles.playthroughs).toEqual(canonical.playthroughs)
    expect(afterToggles.gameSetups).toEqual(canonical.gameSetups)
    afterArchive ??= await archiveDigests(page)
    for (const table of ['catalogs', 'sources', 'evidence', 'imports', 'meta']) expect(afterArchive[table]).toBe(archive[table])
  })

  test('saves and reopens the new Build while retaining earlier launch records', { tag: MOBILE_TEST_TAG }, async () => {
    await page.getByRole('button', { name: 'Game Setups', exact: true }).click()
    await page.getByRole('button', { name: 'New Game Setup', exact: true }).click()
    await page.getByRole('textbox', { name: 'Game Setup label', exact: true }).fill('Synthetic fresh setup')
    await page.getByRole('button', { name: 'Create Game Setup', exact: true }).click()
    await expect(page.getByText('Saved revision 1', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Back to saved setups', exact: true }).click()
    const fresh = page.locator('.game-setup-library__item').filter({ has: page.getByRole('heading', { name: 'Synthetic fresh setup', exact: true }) })
    await fresh.getByRole('button', { name: 'Start a Build', exact: true }).click()
    await page.getByRole('combobox', { name: 'Class', exact: true }).fill('Warrior')
    await page.getByRole('listbox', { name: 'Choose Class', exact: true }).getByRole('option').filter({ has: page.getByText('Warrior', { exact: true }) }).filter({ hasText: CURRENT_NATIVE_LABEL }).click()
    await page.getByRole('button', { name: 'Save build', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Save new revision', exact: true })).toBeVisible()
    await page.reload()
    await waitForPlannerReady(page)
    await expect(page.getByRole('combobox', { name: 'Class', exact: true })).toHaveValue('Warrior')
    const saved = await storedData(page)
    for (const [id, revision] of Object.entries(canonical.buildRevisions)) expect(saved.buildRevisions[id]).toEqual(revision)
    expect(saved.playthroughs).toEqual(canonical.playthroughs)
    expect(saved.personalDefinitions).toEqual(canonical.personalDefinitions)
    await expect(page.getByRole('alert').filter({ hasText: 'Change not saved' })).toHaveCount(0)
    checksCompleted = true
  })
})

test('Reference save failures stay visible beside the action and retry without changing other records', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/mods')
  await includeObservedDoge(page)
  const card = page.getByRole('region', { name: 'Synthetic Shield', exact: true })
  const toggle = card.getByRole('button', { name: 'Remove from Reference', exact: true })
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  const before = await storedData(page)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') { IDBObjectStore.prototype.put = put; throw new DOMException('Synthetic Reference save failure', 'QuotaExceededError') }
      return put.apply(this, args)
    }
  })
  await toggle.click()
  const alert = card.getByRole('alert')
  const globalAlert = page.locator('.global-save-alert')
  await expect(alert).toContainText('Reference not changed')
  await expect(alert).toContainText('Browser storage is full')
  await expect(alert).toContainText(/Error code storage-failure; diagnostic [\w-]+/)
  await expect(globalAlert).toContainText('Change not saved')
  expect(await storedData(page)).toEqual(before)
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  const expectUnobscuredFailure = async () => {
    await expect.poll(async () => {
      const local = (await alert.boundingBox())!
      const global = (await globalAlert.boundingBox())!
      const bottom = await page.evaluate(() => {
        const nav = document.querySelector('.bottom-nav')
        return nav?.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight
      })
      return local.y >= global.y + global.height && local.y + local.height <= bottom
    }).toBe(true)
  }
  await expectUnobscuredFailure()
  if (test.info().project.name === 'mobile') {
    const originalViewport = page.viewportSize()!
    await page.setViewportSize({ width: 360, height: 1000 })
    await expectUnobscuredFailure()
    // A shorter viewport can hide Retry without changing either notice's size
    const banner = (await globalAlert.boundingBox())!
    const notice = (await alert.boundingBox())!
    const nav = (await page.locator('.bottom-nav').boundingBox())!
    const clearance = 16
    const height = Math.ceil(banner.y + banner.height + notice.height + nav.height) + clearance
    await page.setViewportSize({ width: 360, height })
    await expectUnobscuredFailure()
    await page.setViewportSize(originalViewport)
    await expectUnobscuredFailure()
  }
  await card.getByRole('button', { name: 'Retry Reference change', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Add to Reference', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await expect(alert).toHaveCount(0)
  await expect(globalAlert).toHaveCount(0)
  const after = await storedData(page)
  expect(after.buildRevisions).toEqual(before.buildRevisions)
  expect(after.gameSetups).toEqual(before.gameSetups)
  expect(after.playthroughs).toEqual(before.playthroughs)
})

test('a rolled-back save alert stays on screen while scrolling and can be dismissed independently', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/mods')
  await includeObservedDoge(page)
  const card = page.getByRole('region', { name: 'Synthetic Shield', exact: true })
  await expect(card.getByRole('button', { name: 'Remove from Reference', exact: true })).toBeVisible()
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') { IDBObjectStore.prototype.put = put; throw new DOMException('Synthetic persistent alert failure', 'QuotaExceededError') }
      return put.apply(this, args)
    }
  })
  await card.getByRole('button', { name: 'Remove from Reference', exact: true }).click()
  const globalAlert = page.locator('.global-save-alert')
  await expect(globalAlert).toContainText('Change not saved')
  await page.getByRole('region', { name: syntheticSources.mods.find(mod => mod.title.startsWith('Synthetic Moonlight'))!.title, exact: true }).evaluate(element => element.scrollIntoView({ block: 'start' }))
  await expect.poll(async () => {
    const box = (await globalAlert.boundingBox())!
    const visible = await page.evaluate(() => {
      const nav = document.querySelector('.bottom-nav')
      return { top: document.querySelector('.context-bar')!.getBoundingClientRect().bottom, bottom: nav?.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight }
    })
    return box.y >= visible.top && box.y + box.height <= visible.bottom
  }).toBe(true)
  await globalAlert.getByRole('button', { name: 'Dismiss save alert', exact: true }).click()
  await expect(globalAlert).toHaveCount(0)
  await expect(card.getByRole('alert')).toContainText('Reference not changed')
  await card.getByRole('button', { name: 'Retry Reference change', exact: true }).click()
  await expect(card.getByRole('alert')).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Add to Reference', exact: true })).toBeVisible()
})

test('every Reference toggle confirms the saved result on its own card, including archived sources', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  await page.goto('/#/mods')
  await expect(page.getByRole('heading', { name: 'Mods', exact: true })).toBeVisible()
  const before = await storedData(page)
  for (const title of ['Synthetic Shield', ...['Synthetic Moonlight', 'Synthetic Rules'].map(prefix => syntheticSources.mods.find(mod => mod.title.startsWith(prefix))!.title)]) {
    const card = page.getByRole('region', { name: title, exact: true })
    const toggle = card.getByRole('button', { name: /^(Add to Reference|Remove from Reference)$/ })
    for (let change = 0; change < 3; change += 1) {
      const included = await toggle.getAttribute('aria-pressed') === 'true'
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', String(!included))
      const confirmation = card.getByRole('status').filter({ hasText: included ? 'Removed from Reference' : 'Added to Reference' })
      await expect(confirmation).toBeVisible()
      await expect.poll(async () => {
        const box = (await confirmation.boundingBox())!
        const visible = await page.evaluate(() => {
          const nav = document.querySelector('.bottom-nav')
          return { top: document.querySelector('.context-bar')!.getBoundingClientRect().bottom, bottom: nav?.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight }
        })
        return box.y >= visible.top && box.y + box.height <= visible.bottom
      }).toBe(true)
    }
  }
  const after = await storedData(page)
  expect(after.buildRevisions).toEqual(before.buildRevisions)
  expect(after.gameSetups).toEqual(before.gameSetups)
  expect(after.playthroughs).toEqual(before.playthroughs)
  await expect(page.getByText('Mod revision saved to CryKit', { exact: true })).toHaveCount(0)
})

test('Reference retry retains the requested membership after another tab completes the change', async ({ page, context }) => {
  await page.goto('/#/mods')
  await includeObservedDoge(page)
  const card = page.getByRole('region', { name: 'Synthetic Shield', exact: true })
  await expect(card.getByRole('button', { name: 'Remove from Reference', exact: true })).toBeVisible()
  const other = await context.newPage()
  await other.goto('/#/mods')
  await expect(other.getByRole('region', { name: 'Synthetic Shield', exact: true }).getByRole('button', { name: 'Remove from Reference', exact: true })).toBeVisible()
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') { IDBObjectStore.prototype.put = put; throw new DOMException('Synthetic Reference retry failure', 'QuotaExceededError') }
      return put.apply(this, args)
    }
  })
  await card.getByRole('button', { name: 'Remove from Reference', exact: true }).click()
  await expect(card.getByRole('alert')).toContainText('Reference not changed')
  await other.getByRole('region', { name: 'Synthetic Shield', exact: true }).getByRole('button', { name: 'Remove from Reference', exact: true }).click()
  await expect(other.getByRole('region', { name: 'Synthetic Shield', exact: true }).getByRole('button', { name: 'Add to Reference', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss save alert', exact: true }).click()
  await page.getByRole('button', { name: "Load updated data", exact: true }).click()
  await expect(card.getByRole('button', { name: 'Add to Reference', exact: true })).toBeVisible()
  const loaded = await storedData(page)
  await card.getByRole('button', { name: 'Retry Reference change', exact: true }).click()
  await expect(card.getByRole('status')).toContainText('Removed from Reference')
  await expect(card.getByRole('button', { name: 'Add to Reference', exact: true })).toHaveAttribute('aria-pressed', 'false')
  expect(await storedData(page)).toEqual(loaded)
})

async function archiveDigests(page: Page, captured?: WorkspaceState): Promise<Readonly<Record<string, string>>> {
  const managed = captured ?? await readManagedGuestWorkspace(page)
  if (managed) {
    // Compare the selected logical archive, including actual original bytes, rather than retained ancestor tables
    const sources = []
    for (const source of managed.planner.sources) {
      const blob = managed.blobs.find(blob => blobIdentity(blob.ref) === blobIdentity(source.original))
      if (!blob) throw new Error('Selected source original is unavailable')
      const digest = createHash('sha256')
      for await (const chunk of blob.content.open()) digest.update(chunk)
      sources.push({ ...source, actualSha256: digest.digest('hex') })
    }
    const records = { catalogs: managed.planner.catalogs, sources, evidence: managed.planner.evidence, imports: managed.planner.localData.importReceipts, meta: { lineage: managed.planner.lineage, libraryDefaults: managed.libraryDefaults }, localDatas: managed.planner.localData, history: managed.planner.history }
    return Object.fromEntries(Object.entries(records).map(([name, value]) => [name, createHash('sha256').update(JSON.stringify(value)).digest('hex')]))
  }
  const name = await selectedGuestPlannerName(page)
  return page.evaluate(async name => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve(request.result)
    })
    try {
      const entries = await Promise.all(Array.from(database.objectStoreNames).map(async name => {
        const records = await new Promise<unknown[]>((resolve, reject) => {
          const request = database.transaction(name, 'readonly').objectStore(name).getAll()
          request.onerror = () => reject(request.error)
          request.onsuccess = () => resolve(request.result)
        })
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(records)))
        return [name, Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')] as const
      }))
      return Object.fromEntries(entries)
    } finally { database.close() }
  }, name)
}

async function openDraft(page: Page, source = SOURCE) {
  await page.goto('/#/mods/editor')
  await page.getByLabel('Open mod JSON file', { exact: true }).setInputFiles({ name: 'synthetic-library.json', mimeType: 'application/json', buffer: Buffer.from(source) })
  await expect(page.getByRole('status').filter({ hasText: /^Saved in this browser$/ })).toBeVisible()
}

test.describe('saves editor revisions into Mods, derives rules, and preserves pinned build settings', () => {
  test.describe.configure({ mode: 'serial' })
  let context: BrowserContext | undefined, page: Page, baseURL: string | undefined
  let mod: Locator, buildMod: Locator, strength: Locator, detailedStrength: Locator
  let total: string, pinned: LocalData, after: LocalData
  let startedAt = 0, checksCompleted = false
  // The seed is copied once into this journey; no checkpoint receives a fresh writable context
  test.beforeAll(async ({ browser, importedLibraryState, baseURL: configuredBaseURL, viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, colorScheme, serviceWorkers, ignoreHTTPSErrors }) => {
    startedAt = Date.now()
    baseURL = configuredBaseURL
    context = await browser.newContext({ baseURL, viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, colorScheme, serviceWorkers, ignoreHTTPSErrors, storageState: importedLibraryState })
    page = await context.newPage()
  })
  test.afterAll(async ({}, info) => { await finishModLibraryJourney(context, startedAt, checksCompleted, info) })

  test('saves the first mod revision and its pinned Build with the original calculations', async () => {
    await openDraft(page)
    const before = await storedData(page)
    await page.getByRole('button', { name: 'Save to CryKit', exact: true }).click()
    await expect(page.getByText('Mod revision saved to CryKit', { exact: true })).toBeVisible()
    const first = await storedData(page)
    expect(first.gameSetups).toEqual(before.gameSetups)
    expect(first.playthroughs).toEqual(before.playthroughs)
    await page.getByRole('button', { name: 'Save to CryKit', exact: true }).click()
    await expect(page.getByText('This mod revision is already saved', { exact: true })).toBeVisible()
    expect((await storedData(page)).revision).toBe(first.revision)
    await page.getByRole('tab', { name: 'Mod Library', exact: true }).click()
    mod = page.getByRole('region', { name: 'Synthetic calculation mod', exact: true })
    await expect(mod).toContainText('Version 1')
    await page.goto('/#/builds/library/new')
    await openBuildGameSetup(page)
    await page.getByRole('combobox', { name: 'Game version', exact: true }).selectOption(CURRENT_GAME_VERSION)
    await page.getByRole('combobox', { name: 'Difficulty', exact: true }).selectOption('0')
    await page.locator('.game-setup-base-details > summary').click()
    await page.getByRole('combobox', { name: 'Game mode', exact: true }).selectOption('Vanilla')
    await page.locator('.game-setup-mods > summary').click()
    await page.getByText('Add another mod', { exact: true }).click()
    await page.getByRole('searchbox', { name: 'Search available mods', exact: true }).fill('Synthetic calculation mod')
    buildMod = page.getByRole('region', { name: 'Mod Synthetic calculation mod', exact: true })
    await expect(buildMod.getByRole('combobox', { name: 'Version of Synthetic calculation mod', exact: true }).locator('option:checked')).toHaveText('1 · saved · format 34')
    await buildMod.getByRole('button', { name: 'Enable Synthetic calculation mod for this build', exact: true }).click()
    await page.locator('.game-setup-derived > summary').click()
    await expect(page.locator('.game-setup-derived')).toContainText('TwoHandedPAtkFlat')
    await expect(page.locator('.game-setup-derived')).toContainText('80')
    await page.getByRole('combobox', { name: 'Class', exact: true }).fill('Warrior')
    await page.getByRole('listbox', { name: 'Choose Class', exact: true }).getByRole('option').filter({ hasText: CURRENT_NATIVE_LABEL }).filter({ has: page.locator('strong', { hasText: /^Warrior$/ }) }).click()
    await expect(page.getByText('Balance mode: vanilla · from Game Setup', { exact: true })).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'PC balance mode', exact: true })).toHaveCount(0)
    await page.getByRole('combobox', { name: 'Equipped passive 1', exact: true }).fill('Synthetic unarmed')
    await page.getByRole('listbox', { name: 'Choose Equipped passive 1', exact: true }).getByRole('option').filter({ has: page.locator('strong', { hasText: /^Synthetic unarmed$/ }) }).click()
    await page.getByRole('combobox', { name: 'Calculation gender', exact: true }).selectOption('male')
    await openStatBreakdown(page)
    strength = page.getByRole('table', { name: 'Planned build stats', exact: true }).getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Strength', exact: true }) })
    await expect(strength.getByRole('cell').nth(1)).toHaveText('+60')
    total = await strength.getByRole('cell').last().innerText()
    detailedStrength = page.getByRole('table', { name: 'Calculated character stats', exact: true }).getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Strength', exact: true }) })
    await expect(detailedStrength.getByRole('cell').first()).toHaveText(total)
    await page.getByLabel('Build title').fill('Synthetic pinned rules')
    await page.getByRole('button', { name: 'Save build', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Save new revision', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Synthetic pinned rules', exact: true })).toBeVisible()
    pinned = await storedData(page)
  })

  test('retains the exact original while saving the next mod revision and reopening Mods', async () => {
    await page.goto('/#/mods')
    await mod.getByRole('button', { name: 'Edit mod JSON', exact: true }).click()
    await expect(page.getByRole('tab', { name: 'JSON Editor', exact: true })).toHaveAttribute('aria-selected', 'true')
    // Admission can show the previous selection while the control is disabled, then clear it before installing the opened file
    const editorFiles = page.getByRole('combobox', { name: 'Files opened in this tool', exact: true }).and(page.locator('select:enabled'))
    await expect(editorFiles).toHaveValue(/.+/)
    const openedEditorId = await editorFiles.inputValue()
    expect(openedEditorId).not.toBe('')
    const openedWorkspace = (await readManagedGuestWorkspace(page))!
    const openedEditor = openedWorkspace.editorDocuments.find(file => file.id === openedEditorId)!
    expect(openedEditor.filename).toBe('synthetic-library.json')
    expect(await readEditorContent(openedWorkspace, openedEditor)).toMatchObject({ originalText: SOURCE, lastAppliedText: SOURCE, unfinishedText: SOURCE })
    await expect(page.getByRole('region', { name: 'Current file', exact: true })).toContainText('Original file')
    await page.getByRole('button', { name: 'Edit whole document JSON', exact: true }).click()
    await page.getByRole('textbox', { name: /^Exact JSON value/ }).fill(SOURCE.replace('"Version":"1"', '"Version":"2"').replace('"TwoHandedPAtkFlat":80', '"TwoHandedPAtkFlat":90').replace('"StrWhileUnarmedBonusFlat":60', '"StrWhileUnarmedBonusFlat":90'))
    await expect(page.getByRole('button', { name: 'Save to CryKit', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: 'Apply JSON edit', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Saved in this browser$/ })).toBeVisible()
    await page.getByRole('button', { name: 'Save to CryKit', exact: true }).click()
    await expect(page.getByText('Mod revision saved to CryKit', { exact: true })).toBeVisible()
    after = await storedData(page)
    expect(after.gameSetups).toEqual(pinned.gameSetups)
    expect(after.buildRevisions).toEqual(pinned.buildRevisions)
    expect(after.playthroughs).toEqual(pinned.playthroughs)
    await page.getByRole('tab', { name: 'Mod Library', exact: true }).click()
    await expect(mod).toContainText('Version 2')
    await mod.getByText('Versions', { exact: true }).click()
    await expect(mod).toContainText('Version 1')
    await page.reload()
    await expect(mod).toContainText('Version 2')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })

  test('shares the original rules and reopens both explicitly selected Build checkpoints', async () => {
    const build = Object.values(pinned.builds).find(build => build.title === 'Synthetic pinned rules')!
    await page.goto(`/#/builds/library/${build.id}`)
    await openBuildShare(page)
    const shareUrl = await page.getByRole('dialog', { name: 'Share build', exact: true }).getByLabel('Portable URL', { exact: true }).inputValue()
    await page.goto(shareUrl)
    await expect(page.getByRole('heading', { name: 'Synthetic pinned rules', exact: true }).first()).toBeVisible()
    await openStatBreakdown(page)
    await expect(strength.getByRole('cell').nth(1)).toHaveText('+60')
    await expect(strength.getByRole('cell').last()).toHaveText(total)
    await expect(detailedStrength.getByRole('cell').first()).toHaveText(total)
    await expect(page.getByText('Gender: Male', { exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Shared build loadout', exact: true }).locator('input, select, textarea')).toHaveCount(0)
    await page.goto(`/#/builds/library/${build.id}`)
    await openStatBreakdown(page)
    await expect(strength.getByRole('cell').nth(1)).toHaveText('+60')
    await page.locator('.build-behavior > summary').click()
    await openGameSetupSection(page.locator('.build-behavior'), 'Mods')
    const version = buildMod.getByRole('combobox', { name: 'Version of Synthetic calculation mod', exact: true })
    await expect(version.locator('option:checked')).toHaveText('1 · saved · format 34')
    await version.selectOption({ label: '2 · saved · format 34' })
    await buildMod.getByRole('button', { name: 'Use selected version of Synthetic calculation mod', exact: true }).click()
    await expect(strength.getByRole('cell').nth(1)).toHaveText('+90')
    expect((await storedData(page)).gameSetups).toEqual(after.gameSetups)
    await page.getByRole('button', { name: 'Save new revision', exact: true }).click()
    await withEditorCheckpoint(page, checkpoint => expect(checkpoint.locator('option:checked')).toContainText('r2'))
    const revised = await storedData(page)
    expect(revised.playthroughs).toEqual(pinned.playthroughs)
    for (const [id, revision] of Object.entries(pinned.buildRevisions)) expect(revised.buildRevisions[id]).toEqual(revision)
    for (const [id, setup] of Object.entries(pinned.gameSetups)) expect(revised.gameSetups[id]).toEqual(setup)
    await page.reload()
    await openStatBreakdown(page)
    await expect(strength.getByRole('cell').nth(1)).toHaveText('+90')
    await withEditorCheckpoint(page, checkpoint => checkpoint.selectOption(build.latestRevisionId!))
    await openStatBreakdown(page)
    await expect(strength.getByRole('cell').nth(1)).toHaveText('+60')
    await expect(strength.getByRole('cell').last()).toHaveText(total)
    checksCompleted = true
  })
})

test('keeps drafts after rejected planning imports and rolls back a failed save before retry', async ({ page }) => {
  const original = '{"Title":"Synthetic inspection only","EditorVersion":34}'
  await openDraft(page, original)
  const before = await storedData(page)
  await page.getByRole('button', { name: 'Save to CryKit', exact: true }).click()
  await expect(page.getByText('Mod not saved to CryKit', { exact: true })).toBeVisible()
  expect(await storedData(page)).toEqual(before)
  await page.getByRole('button', { name: 'Edit whole document JSON', exact: true }).click()
  await page.getByRole('textbox', { name: /^Exact JSON value/ }).fill(SOURCE)
  await page.getByRole('button', { name: 'Apply JSON edit', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Saved in this browser$/ })).toBeVisible()
  // Library rollback starts after the independently saved Editor commands, preserving their complete journal
  const beforeLibrarySave = await storedData(page)
  const editorChanges = beforeLibrarySave.changes.slice(before.changes.length)
  expect(editorChanges.map(change => change.command)).toEqual(['saveUnfinished', 'apply'])
  for (const [index, change] of editorChanges.entries()) expect(change).toMatchObject({ previousRevision: before.revision + index, nextRevision: before.revision + index + 1, changedPaths: ['$'] })
  expect(beforeLibrarySave.updatedAt).toBe(editorChanges.at(-1)!.recordedAt)
  expect(beforeLibrarySave).toEqual({ ...before, revision: before.revision + editorChanges.length, updatedAt: beforeLibrarySave.updatedAt, changes: [...before.changes, ...editorChanges] })
  await page.evaluate(() => {
    const state = window as unknown as { __crykitModSaveFaultHits: number }
    state.__crykitModSaveFaultHits = 0
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') { state.__crykitModSaveFaultHits++; IDBObjectStore.prototype.put = put; throw new DOMException('Synthetic mod save failure', 'QuotaExceededError') }
      return put.apply(this, args)
    }
  })
  await page.getByRole('button', { name: 'Save to CryKit', exact: true }).click()
  await expect(page.getByText('Mod not saved to CryKit', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { __crykitModSaveFaultHits: number }).__crykitModSaveFaultHits)).toBe(1)
  expect(await storedData(page)).toEqual(beforeLibrarySave)
  await expect(page.getByRole('textbox', { name: /^Exact JSON value/ })).toHaveValue(SOURCE)
  const selectedEditorId = await page.getByRole('combobox', { name: 'Files opened in this tool', exact: true }).inputValue()
  const workspace = (await readManagedGuestWorkspace(page))!
  const selectedEditor = workspace.editorDocuments.find(file => file.id === selectedEditorId)!
  expect(await readEditorContent(workspace, selectedEditor)).toMatchObject({ originalText: original, lastAppliedText: SOURCE, unfinishedText: SOURCE })
  await page.getByRole('button', { name: 'Save to CryKit', exact: true }).click()
  await expect(page.getByText('Mod revision saved to CryKit', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Mod Library', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Synthetic calculation mod', exact: true })).toBeVisible()
})

test('shows imported synthetic projects and opens exact full originals offline with Workshop links', { tag: MOBILE_TEST_TAG }, async ({ page, context }) => {
  await page.goto('/#/mods')
  await waitForPlannerReady(page)
  await expect.poll(() => page.locator('.mod-library > .mod-library__card').count()).toBeGreaterThanOrEqual(new Set(syntheticSources.mods.map(mod => mod.projectId)).size)
  await expect(page.getByRole('region', { name: 'Synthetic Equipment', exact: true })).toHaveCount(1)
  const equipment = page.getByRole('region', { name: 'Synthetic Equipment', exact: true })
  await expect(equipment.getByRole('link', { name: 'View Synthetic Equipment on Steam Workshop', exact: true })).toHaveAttribute('href', 'https://steamcommunity.com/sharedfiles/filedetails/?id=123456')
  await expect(page.getByRole('link', { name: "Browse Crystal Project's Steam Workshop", exact: true })).toHaveAttribute('href', CRYSTAL_PROJECT_WORKSHOP_URL)
  await page.getByRole('link', { name: /^(Data & Settings|Open data and settings)$/ }).filter({ visible: true }).click()
  const settings = page.getByRole('region', { name: 'Data & Settings', exact: true })
  await settings.getByRole('button', { name: 'Offline & Storage', exact: true }).click()
  await settings.getByRole('button', { name: 'Prepare for offline use', exact: true }).click()
  await expectOfflineReady(settings)
  await settings.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await context.setOffline(true)
  await page.reload()
  await page.getByRole('searchbox', { name: 'Search mods', exact: true }).fill('Synthetic Rules')
  const mod = page.getByRole('region', { name: 'Synthetic Rules', exact: true })
  await mod.getByRole('button', { name: 'Edit mod JSON', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Current file', exact: true })).toContainText('Original file')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download original', exact: true }).click()
  const bytes = await readFile((await (await download).path())!)
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(syntheticSources.mods.find(mod => mod.title === 'Synthetic Rules')!.sha256)
  await page.getByRole('button', { name: 'Edit whole document JSON', exact: true }).click()
  const root = JSON.parse(await page.getByRole('textbox', { name: /^Exact JSON value/ }).inputValue()) as Record<string, unknown>
  root.Version = 'Synthetic revised version'
  root.FutureSetting = { state: null }
  await page.getByRole('textbox', { name: /^Exact JSON value/ }).fill(JSON.stringify(root))
  await page.getByRole('button', { name: 'Apply JSON edit', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Saved in this browser$/ })).toBeVisible()
  const before = await storedData(page)
  await page.getByRole('button', { name: 'Save to CryKit', exact: true }).click()
  await expect(page.getByText('Mod revision saved to CryKit', { exact: true })).toBeVisible()
  const after = await storedData(page)
  expect(after.gameSetups).toEqual(before.gameSetups)
  expect(after.buildRevisions).toEqual(before.buildRevisions)
  await page.getByRole('tab', { name: 'Mod Library', exact: true }).click()
  await expect(mod).toContainText('Synthetic revised version')
  await mod.getByText('Versions', { exact: true }).click()
  await expect(mod).toContainText('Saved version')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('validates project identity for updates and links exact records when selecting a setup layer', async ({ page }) => {
  await page.goto('/#/mods')
  const mod = page.getByRole('region', { name: 'Synthetic Equipment', exact: true })
  await expect(mod).toBeVisible()
  const before = await storedData(page)
  const input = mod.getByLabel('Updated JSON for Synthetic Equipment', { exact: true })
  await input.setInputFiles({ name: 'wrong-project.json', mimeType: 'application/json', buffer: Buffer.from(SOURCE) })
  await expect(page.getByRole('region', { name: 'Import mod choices', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Add mod JSON', exact: true }).click()
  await page.getByRole('button', { name: 'Adding...', exact: true }).waitFor({ state: 'hidden' })
  await expect(page.getByRole('alert')).toContainText("different project ID")
  expect(await storedData(page)).toEqual(before)
  const source = syntheticSources.mods.find(mod => mod.title === 'Synthetic Equipment')!
  const target = Object.values(CURRENT_CATALOG.entities).find(entity => entity.id === 'base:equipment:0')!
  const identity = { modelId: 0 }
  const update = JSON.stringify({ ID: source.projectId, Title: source.title, Version: 'Synthetic update', EditorVersion: 34, Equipment: [{ ID: identity.modelId, Name: 'Synthetic revised equipment', EquipmentType: 0 }], FutureSetting: { value: null } })
  await input.setInputFiles({ name: 'synthetic-update.json', mimeType: 'application/json', buffer: Buffer.from(update) })
  await expect(page.getByRole('region', { name: 'Import mod choices', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Add mod JSON', exact: true }).click()
  await page.getByRole('button', { name: 'Adding...', exact: true }).waitFor({ state: 'hidden' })
  await expect(page.getByText('Mod revision saved to CryKit', { exact: true })).toBeVisible()
  await expect(mod).toContainText('Synthetic update')
  await mod.getByText('Versions', { exact: true }).click()
  await expect(mod.getByText('Version 1', { exact: true })).toBeVisible()
  expect((await storedData(page)).gameSetups).toEqual(before.gameSetups)
  await page.goto('/#/builds/library/new')
  await openBuildGameSetup(page)
  await page.locator('.game-setup-mods > summary').click()
  await page.getByText('Add another mod', { exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search available mods', exact: true }).fill('Synthetic Equipment')
  const buildMod = page.getByRole('region', { name: 'Mod Synthetic Equipment', exact: true })
  await buildMod.getByRole('combobox', { name: 'Version of Synthetic Equipment', exact: true }).selectOption({ label: 'Synthetic update · saved · format 34' })
  await buildMod.getByRole('button', { name: 'Enable Synthetic Equipment for this build', exact: true }).click()
  await page.getByText('Mod priority and replacement links', { exact: true }).click()
  await expect(page.getByLabel('Effective mod summary', { exact: true })).toContainText('1 with replacements')
  await page.getByText('Review effective records and replacement links', { exact: true }).click()
  await expect(page.getByRole('button', { name: 'Bundled target for Synthetic revised equipment', exact: true })).toHaveText(`Replaces ${target.name}`)
})

test('keeps source-less named mods and their catalog entries and supports manual observed definitions', async ({ page }) => {
  await page.goto('/#/mods')
  await page.getByRole('searchbox', { name: 'Search mods', exact: true }).fill('Bloodmage')
  const mod = page.getByRole('region', { name: 'Bloodmage', exact: true })
  await expect(mod).toContainText('Mod JSON unavailable')
  await mod.getByRole('button', { name: 'View catalog entries', exact: true }).click()
  await expect(currentBloodmageHeading(page)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Remove Mod: Bloodmage filter', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Adventurer', exact: true })).toHaveCount(0)
  await page.goto(`${referencePath('base:job:0')}?library-mod=name%3Abloodmage`)
  await expect(page.getByText('Source record unavailable', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Warrior', exact: true })).toHaveCount(0)
  await page.goto('/#/mods')
  await page.getByRole('searchbox', { name: 'Search mods', exact: true }).fill('Bloodmage')
  await mod.getByRole('button', { name: 'Add catalog entry', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Create custom definition', exact: true })
  await editor.getByRole('textbox', { name: 'Definition name', exact: true }).fill('Synthetic observed class')
  await editor.getByRole('button', { name: 'Create definition', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Synthetic observed class', exact: true }).first()).toBeVisible()
  const observed = Object.values((await storedData(page)).personalDefinitions).find(definition => definition.name === 'Synthetic observed class')!
  expect(observed.fields['Source mod']).toMatchObject({ state: 'known', value: 'Bloodmage' })
  expect(observed.fields.Cost).toBeUndefined()
  expect(observed.fields.PP?.state ?? 'unknown').toBe('unknown')
  await page.goto('/#/mods')
  await page.getByRole('searchbox', { name: 'Search mods', exact: true }).fill('Bloodmage')
  await mod.getByRole('button', { name: 'View catalog entries', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Synthetic observed class', exact: true })).toBeVisible()
  await expect(currentBloodmageHeading(page)).toBeVisible()
})

test('keeps same-name projects distinct and binds manual additions to the chosen card', async ({ page }) => {
  await page.goto('/#/mods')
  await page.getByLabel('Import mod JSON', { exact: true }).setInputFiles({ name: 'synthetic-same-name.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ID: 'synthetic-unrelated-bloodmage', Title: 'Bloodmage', Version: 'synthetic', EditorVersion: 34, Equipment: [{ ID: 9001, Name: 'Synthetic foreign equipment' }] })) })
  await expect(page.getByRole('region', { name: 'Import mod choices', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Add mod JSON', exact: true }).click()
  await page.getByRole('button', { name: 'Adding...', exact: true }).waitFor({ state: 'hidden' })
  await expect(page.getByText('Mod revision saved to CryKit', { exact: true })).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search mods', exact: true }).fill('Bloodmage')
  const cards = page.getByRole('region', { name: 'Bloodmage', exact: true })
  await expect(cards).toHaveCount(2)
  const project = cards.filter({ hasText: 'Imported JSON' })
  const manual = cards.filter({ hasText: 'Mod JSON unavailable' })
  await project.getByRole('button', { name: 'Add catalog entry', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Create custom definition', exact: true })
  await editor.getByRole('textbox', { name: 'Definition name', exact: true }).fill('Synthetic project observation')
  await editor.getByRole('button', { name: 'Create definition', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Synthetic project observation', exact: true }).first()).toBeVisible()
  const observed = Object.values((await storedData(page)).personalDefinitions).find(definition => definition.name === 'Synthetic project observation')!
  expect(observed.fields['Source mod project ID']).toEqual({ state: 'known', value: formatCatalogSourceId({ game: CATALOG_GAME, origin: 'imported', key: await crystalEditSourceKey('synthetic-unrelated-bloodmage') }) })
  await page.goto('/#/mods')
  await page.getByRole('searchbox', { name: 'Search mods', exact: true }).fill('Bloodmage')
  await project.getByRole('button', { name: 'View catalog entries', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Synthetic foreign equipment', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Synthetic project observation', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Bloodmage', exact: true })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Synthetic project observation', exact: true })).toBeVisible()
  await page.goto('/#/mods')
  await page.getByRole('searchbox', { name: 'Search mods', exact: true }).fill('Bloodmage')
  await manual.getByRole('button', { name: 'View catalog entries', exact: true }).click()
  await expect(currentBloodmageHeading(page)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Synthetic foreign equipment', exact: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Synthetic project observation', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Remove Mod: Bloodmage filter', exact: true }).click()
  await expect(page).not.toHaveURL(/library-mod=/)
})

test('keeps an unavailable mod scope empty until the filter is cleared', async ({ page }) => {
  await page.goto('/#/reference?library-mod=crystal-edit:synthetic-missing')
  await waitForPlannerReady(page)
  // The unknown mod scope resolves before its removable filter appears
  await page.getByRole('status').filter({ hasText: 'Opening mod catalog...' }).waitFor({ state: 'hidden' })
  await expect(page.getByRole('button', { name: 'Remove Mod: Unavailable mod filter', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Synthetic Shield', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Clear all filters', exact: true }).click()
  await expect(page).not.toHaveURL(/library-mod=/)
})

test('browses one temporary catalog without saving it, then explicitly adds it to Reference', { tag: MOBILE_TEST_TAG }, async ({ page }) => {
  // Preserve full rollback and source-byte checks across temporary and saved library states
  test.setTimeout(MOD_LIBRARY_JOURNEY_TIMEOUT_MS)
  const source = syntheticSources.mods.find(mod => mod.title.startsWith('Synthetic Rules'))!
  const count = Object.values(source.models).reduce((sum, ids) => sum + ids.length, 0)
  await page.goto('/#/mods')
  await includeObservedDoge(page)
  await page.goto('/#/reference')
  const referenceSearch = page.getByRole('searchbox', { name: 'Search reference', exact: true })
  await referenceSearch.fill('Synthetic Shield')
  await expect(page.getByRole('heading', { name: 'Synthetic Shield', exact: true })).toBeVisible()
  await referenceSearch.fill('Raging Crash')
  await expect(page.getByRole('heading', { name: 'Raging Crash', exact: true })).toHaveCount(0)
  const standingRoute = await page.evaluate(() => sessionStorage.getItem('crykit:reference-route:v1'))
  await page.goto('/#/mods')
  const mod = page.getByRole('region', { name: source.title, exact: true })
  await expect(mod).toContainText(`${count} catalog entries`)
  const before = await storedData(page)
  const archive = await archiveDigests(page)
  const requestedSources: string[] = []
  page.on('request', request => {
    if (syntheticSources.mods.some(mod => request.url().includes(mod.sha256))) requestedSources.push(request.url())
  })
  await mod.getByRole('button', { name: 'View catalog entries', exact: true }).click()
  await expect(page.getByText('Temporary mod catalog', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: `Remove Mod: ${source.title} filter`, exact: true })).toBeVisible()
  await expect(page.locator('.facet-panel').getByRole('button', { name: 'Mod', exact: true, includeHidden: true })).toHaveCount(0)
  await expect(page.locator('.reference-result-count')).toContainText(`${count} matches`)
  for (const [kind, name] of [['Class', 'Warrior'], ['Ability', 'Raging Crash'], ['Passive', 'Counter'], ['Status', 'Focus Chakra']]) {
    await referenceSearch.fill(name!)
    await expect(page.locator('.reference-card').filter({ has: page.getByRole('heading', { name, exact: true }) }).filter({ has: page.locator('.badge', { hasText: new RegExp(`^${kind}$`) }) })).toBeVisible()
  }
  await referenceSearch.fill('Warrior')
  const warrior = page.locator('.reference-card').filter({ has: page.getByRole('heading', { name: 'Warrior', exact: true }) })
  await expect(warrior).toHaveAttribute('href', /library-mod=/)
  await expect(warrior).toHaveAttribute('href', /\/warrior\?/)
  await warrior.click()
  await expect(page).toHaveURL(/\/warrior\?/)
  await expect(page.getByRole('heading', { name: 'Warrior', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Quick edit', exact: true })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Warrior', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/warrior\?/)
  await expect(page.getByText('Temporary mod catalog', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Reference results', exact: true }).click()
  await page.getByRole('button', { name: 'Clear all filters and search', exact: true }).click()
  await expect(referenceSearch).toHaveValue('')
  await expect(page).toHaveURL(/library-mod=/)
  await expect(page.locator('.reference-result-count')).toContainText(`${count} matches`)
  expect(await archiveDigests(page)).toEqual(archive)
  expect(await storedData(page)).toEqual(before)
  expect(await page.evaluate(() => sessionStorage.getItem('crykit:reference-route:v1'))).toBe(standingRoute)
  expect(requestedSources).toEqual([])
  expect(requestedSources.every(url => url.includes(source.sha256))).toBe(true)
  await page.getByRole('button', { name: 'Return to Reference', exact: true }).click()
  await expect(referenceSearch).toHaveValue('Raging Crash')
  await expect(page.getByRole('heading', { name: 'Raging Crash', exact: true })).toHaveCount(0)
  await page.goto('/#/mods')
  await expect(mod).toContainText(`${count} catalog entries`)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') { IDBObjectStore.prototype.put = put; throw new DOMException('Synthetic reference opt-in failure', 'QuotaExceededError') }
      return put.apply(this, args)
    }
  })
  await mod.getByRole('button', { name: 'Add to Reference', exact: true }).click()
  await expect(mod.getByRole('alert')).toContainText('Reference not changed')
  await expect(mod.getByRole('alert')).toContainText('Your previous Reference membership is unchanged')
  expect(await archiveDigests(page)).toEqual(archive)
  await mod.getByRole('button', { name: 'Add to Reference', exact: true }).click()
  await expect(mod).toContainText(`${count} catalog entries`)
  const added = await storedData(page)
  expect(added.gameSetups).toEqual(before.gameSetups)
  expect(added.buildRevisions).toEqual(before.buildRevisions)
  expect(added.playthroughs).toEqual(before.playthroughs)
  await page.goto('/#/reference')
  await expect(page.getByRole('heading', { name: 'Raging Crash', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Raging Crash', exact: true })).toBeVisible()
  await page.goto('/#/mods')
  const retained = await archiveDigests(page)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') { IDBObjectStore.prototype.put = put; throw new DOMException('Synthetic reference removal failure', 'QuotaExceededError') }
      return put.apply(this, args)
    }
  })
  await mod.getByRole('button', { name: 'Remove from Reference', exact: true }).click()
  await expect(mod.getByRole('alert')).toContainText('Reference not changed')
  expect(await archiveDigests(page)).toEqual(retained)
  await expect(mod.getByRole('button', { name: 'Remove from Reference', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await mod.getByRole('button', { name: 'Remove from Reference', exact: true }).click()
  await expect(mod.getByRole('button', { name: 'Add to Reference', exact: true })).toHaveAttribute('aria-pressed', 'false')
  const removed = await storedData(page)
  expect(removed.gameSetups).toEqual(added.gameSetups)
  expect(removed.buildRevisions).toEqual(added.buildRevisions)
  expect(removed.playthroughs).toEqual(added.playthroughs)
  await page.reload()
  await expect(mod.getByRole('button', { name: 'Add to Reference', exact: true })).toBeVisible()
  await page.goto('/#/reference')
  await expect(page.getByRole('heading', { name: 'Raging Crash', exact: true })).toHaveCount(0)
  await page.keyboard.press('Control+k')
  const globalSearch = page.getByRole('dialog', { name: 'Search CryKit', exact: true })
  await globalSearch.getByRole('searchbox').fill('Raging Crash')
  await expect(globalSearch.locator('[data-universal-result="true"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.goto('/#/mods')
  await mod.getByRole('button', { name: 'View catalog entries', exact: true }).click()
  await referenceSearch.fill('Raging Crash')
  await expect(page.getByRole('heading', { name: 'Raging Crash', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Add to Reference', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Raging Crash', exact: true })).toBeVisible()
  const restored = await archiveDigests(page)
  for (const table of ['catalogs', 'sources', 'evidence', 'imports']) expect(restored[table]).toBe(retained[table])
  await page.goto('/#/mods')
  await mod.getByLabel(`Updated JSON for ${source.title}`, { exact: true }).setInputFiles({ name: 'synthetic-apotheosis-update.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ID: source.projectId, Title: source.title, Version: 'Synthetic updated Apotheosis', EditorVersion: 34, Jobs: [{ ID: 0, Name: 'Synthetic updated class' }] })) })
  await expect(page.getByRole('region', { name: 'Import mod choices', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Add mod JSON', exact: true }).click()
  await page.getByRole('button', { name: 'Adding...', exact: true }).waitFor({ state: 'hidden' })
  await expect(mod).toContainText('Synthetic updated Apotheosis')
  const updatedArchive = await archiveDigests(page)
  await mod.getByRole('button', { name: 'View catalog entries', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Synthetic updated class', exact: true })).toBeVisible()
  await referenceSearch.fill('Warrior')
  await expect(page.getByRole('heading', { name: 'Warrior', exact: true })).toBeVisible()
  expect(await archiveDigests(page)).toEqual(updatedArchive)
})

test('toggles imported and source-less catalogs while retaining game enablement, sources, and saved selections', async ({ page }) => {
  test.setTimeout(MOD_LIBRARY_JOURNEY_TIMEOUT_MS)
  await page.goto('/#/mods')
  await expect(page.getByRole('region', { name: 'Synthetic Equipment', exact: true })).toBeVisible()
  for (const name of ['Synthetic Equipment', 'Bloodmage']) {
    const card = page.getByRole('region', { name, exact: true })
    await card.getByRole('button', { name: 'Add to Reference', exact: true }).click()
    await expect(card.getByRole('button', { name: 'Remove from Reference', exact: true })).toBeVisible()
  }
  const before = await storedData(page)
  const archive = await archiveDigests(page)
  for (const [name, entry] of [['Synthetic Equipment', 'Synthetic Charm'], ['Bloodmage', 'Bloodmage']]) {
    const mod = page.getByRole('region', { name, exact: true })
    const heading = entry === 'Bloodmage' ? currentBloodmageHeading(page) : page.getByRole('heading', { name: entry, exact: true })
    await expect(mod.getByText(`Mod: ${name}`, { exact: true })).toHaveCount(0)
    await expect(mod.getByText('Enabled status not recorded', { exact: true })).toBeVisible()
    await mod.getByRole('button', { name: 'Remove from Reference', exact: true }).click()
    await expect(mod.getByRole('button', { name: 'Add to Reference', exact: true })).toHaveAttribute('aria-pressed', 'false')
    await page.goto(`/#/reference?v=1&q=${encodeURIComponent(entry!)}`)
    await expect(page.getByRole('heading', { name: entry, exact: true })).toHaveCount(0)
    await page.goto('/#/mods')
    await mod.getByRole('button', { name: 'Add to Reference', exact: true }).click()
    await expect(mod.getByRole('button', { name: 'Remove from Reference', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.goto(`/#/reference?v=1&q=${encodeURIComponent(entry!)}`)
    await expect(heading).toBeVisible()
    await page.goto('/#/mods')
    await mod.getByRole('button', { name: 'View catalog entries', exact: true }).click()
    await page.getByRole('searchbox', { name: 'Search reference', exact: true }).fill(entry!)
    await expect(heading).toBeVisible()
    await page.getByRole('button', { name: 'Remove from Reference', exact: true }).click()
    await expect(page).not.toHaveURL(/library-mod=/)
    await page.getByRole('searchbox', { name: 'Search reference', exact: true }).fill(entry!)
    await expect(page.getByRole('heading', { name: entry, exact: true })).toHaveCount(0)
    await page.goto('/#/mods')
    await mod.getByRole('button', { name: 'Add to Reference', exact: true }).click()
    await expect(mod.getByRole('button', { name: 'Remove from Reference', exact: true })).toHaveAttribute('aria-pressed', 'true')
  }
  const after = await storedData(page)
  expect(after.gameSetups).toEqual(before.gameSetups)
  expect(after.buildRevisions).toEqual(before.buildRevisions)
  expect(after.playthroughs).toEqual(before.playthroughs)
  const retained = await archiveDigests(page)
  for (const table of ['catalogs', 'sources', 'evidence', 'imports']) expect(retained[table]).toBe(archive[table])
})

test('keeps failed source reads separate from the standing Reference library', async ({ page }) => {
  await page.goto('/#/mods')
  await includeObservedDoge(page)
  await page.getByRole('region', { name: 'Synthetic Rules', exact: true }).getByRole('button', { name: 'Edit mod JSON', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Current file', exact: true })).toContainText('Original file')
  await page.goto('/#/mods')
  const before = await storedData(page)
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (...args) {
      if (this.name === 'managedChunks' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator') { IDBObjectStore.prototype.get = original; throw new DOMException('Synthetic source read failure', 'UnknownError') }
      return original.apply(this, args)
    }
  })
  await page.getByRole('region', { name: 'Synthetic Rules', exact: true }).getByRole('button', { name: 'Edit mod JSON', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  expect(await storedData(page)).toEqual(before)
  await page.goto('/#/reference')
  await page.getByRole('searchbox', { name: 'Search reference', exact: true }).fill('Synthetic Shield')
  await expect(page.getByRole('heading', { name: 'Synthetic Shield', exact: true })).toBeVisible()
})
