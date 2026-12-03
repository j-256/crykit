import { finishAccountSignin } from './signin-helpers'
import { SYNTHETIC_LIBRARY_ROOTS } from '../mod-library-fixtures'
import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { readCompleteBackup } from '../workspace-backup'
import vanilla from '../../src/catalog/vanilla-current.json' with { type: 'json' }
import { SHARED_VANILLA_CATALOG_WRITES } from '../../src/catalog/shared-vanilla-archive'

const sharedVanillaOverride = process.env.CRYKIT_SHARED_VANILLA_CATALOG_WRITES
const qualifySharedVanilla = sharedVanillaOverride === undefined ? SHARED_VANILLA_CATALOG_WRITES : sharedVanillaOverride === '1'
const MAX_CATALOG_REFERENCE_CIPHER_BYTES = 1024
type CatalogStorage = Awaited<ReturnType<typeof import('../../worker/testing/shared-vanilla-catalog-proof').sharedVanillaCatalogStorage>>

async function waitForAccountSync(page: Page) {
  await expect(page.getByRole('complementary', { name: 'Account sync' }).getByRole('status')).toHaveText('Synced', { timeout: 90_000 })
}

async function readCatalogStorage(page: Page): Promise<CatalogStorage> {
  return page.evaluate(() => (window as unknown as { accountBootstrapProof: { sharedVanillaCatalogStorage(): Promise<CatalogStorage> } }).accountBootstrapProof.sharedVanillaCatalogStorage())
}

function expectCatalogReference(record: CatalogStorage['local'] | null) {
  expect(record).toMatchObject({ dependencies: 0, chunks: 1 })
  expect(record?.value).toEqual({ kind: 'shared-vanilla-catalog-reference', version: 1, catalogId: vanilla.id, catalogRevisionId: vanilla.revisionId, checksum: vanilla.checksum })
  expect(record!.cipherBytes).toBeLessThan(MAX_CATALOG_REFERENCE_CIPHER_BYTES)
}

function observeVanillaCatalogRequests(page: Page) {
  const requests: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/catalogs/vanilla/')) requests.push(path)
  })
  return requests
}

async function expectOfflineCompleteBackup(page: Page, original: Buffer) {
  const settings = page.getByRole('region', { name: 'Data & Settings', exact: true })
  await settings.getByRole('button', { name: 'Import & Backup', exact: true }).click()
  await page.context().setOffline(true)
  try {
    const download = page.waitForEvent('download', { timeout: 90_000 })
    await settings.getByRole('button', { name: 'Export backup', exact: true }).click()
    const exported = await readCompleteBackup(await readFile((await (await download).path())!))
    const catalog = exported.planner.catalogs.find(value => value.id === vanilla.id && value.revisionId === vanilla.revisionId)
    expect(catalog?.checksum).toBe(vanilla.checksum)
    expect(Object.keys(catalog!.entities).length).toBeGreaterThan(0)
    const digest = createHash('sha256').update(original).digest('hex')
    expect(exported.planner.sources).toEqual(expect.arrayContaining([expect.objectContaining({ filename: 'account-owned.json', digest, original: expect.objectContaining({ sha256: digest, byteLength: original.byteLength }) })]))
  } finally { await page.context().setOffline(false) }
}

async function downloadOriginal(page: Page): Promise<Buffer> {
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download original', exact: true }).click()
  const stream = await (await downloadPromise).createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

test('account mod source reopens locally and reaches a second device with its choices', async ({ browser, baseURL, page }) => {
  test.setTimeout(240_000)
  const username = `mod_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
  const email = `${username}@example.org`
  const password = 'synthetic account mod browser password'
  const source = Buffer.from('{"ID":"browser-account-owned","Title":"Browser account mod","Version":"1","EditorVersion":34,"Items":[{"ID":9,"Name":"Owned item"}]}\r\n')
  const firstCatalogRequests = qualifySharedVanilla ? observeVanillaCatalogRequests(page) : undefined
  await page.goto('/__accounts-proof/')
  await expect(page.locator('#status')).toHaveText('Browser worker and offline cache ready')
  await page.evaluate(input => (window as unknown as { accountAuth: typeof import('../../src/account/auth-client') }).accountAuth.registerAccount(input), { email, username, password, remember: false })
  await page.request.post('/__accounts/jobs')
  const emails = await (await page.request.get('/__accounts/emails')).json() as { recipient: string; capability: string }[]
  await page.evaluate(capability => fetch('/api/v1/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capability }) }), emails.find(message => message.recipient === email)!.capability)

  await page.goto('/__accounts-proof/account-workspace.html#/settings/account')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.locator('form').filter({ has: page.getByRole('button', { name: 'Sign in', exact: true }) }).getByLabel('Remember this device', { exact: true }).check()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await finishAccountSignin(page)
  await expect(page.getByRole('heading', { name: 'Builds', exact: true })).toBeVisible()
  await waitForAccountSync(page)
  if (qualifySharedVanilla) {
    const baseline = await readCatalogStorage(page)
    expectCatalogReference(baseline.local)
    if (baseline.remote) expectCatalogReference(baseline.remote)
    else expect(baseline.publicationEpoch).toBe(0)
  }
  await page.evaluate(() => { window.location.hash = '#/mods' })
  await expect(page.getByRole('heading', { name: 'Mods', exact: true })).toBeVisible()
  const previewStarted = Date.now()
  await page.getByLabel('Import mod JSON', { exact: true }).setInputFiles({ name: 'account-owned.json', mimeType: 'application/json', buffer: source })
  await expect(page.getByRole('region', { name: 'Import mod choices' })).toBeVisible()
  const previewMs = Date.now() - previewStarted
  await page.getByLabel('Add this mod to Reference').check()
  await page.getByLabel('Enable this version for new Game Setups').check()
  const publication = page.waitForResponse(response => response.url().endsWith('/sync/commits') && response.ok() && response.request().postDataJSON().heads.length > 0, { timeout: 90_000 })
  const saveStarted = Date.now()
  await page.getByRole('button', { name: 'Add mod JSON' }).click()
  await expect(page.getByRole('region', { name: 'Browser account mod' })).toContainText('In Reference', { timeout: 60_000 })
  const saveMs = Date.now() - saveStarted
  console.log(`Account mod browser import: preview ${previewMs}ms, save to visible card ${saveMs}ms`)
  await expect(page.getByText('New Game Setups will use this version.')).toBeVisible()
  await publication
  await waitForAccountSync(page)
  const published = qualifySharedVanilla ? await readCatalogStorage(page) : undefined
  if (published) {
    expectCatalogReference(published.local)
    expectCatalogReference(published.remote)
    console.log(`Account vanilla reference ciphertext: ${published.local.cipherBytes} bytes on device, ${published.remote!.cipherBytes} bytes in sync`)
    expect(firstCatalogRequests).toEqual([])
  }

  await page.reload()
  await expect(page.getByRole('heading', { name: 'Mods', exact: true })).toBeVisible({ timeout: 60_000 })
  const card = page.getByRole('region', { name: 'Browser account mod' })
  await expect(card).toContainText('In Reference', { timeout: 60_000 })
  await expect(page.getByRole('complementary', { name: 'Account sync' }).getByRole('status')).toHaveText('Needs sign-in')
  await card.getByRole('button', { name: 'Edit mod JSON' }).click()
  await expect(page.getByRole('button', { name: 'Download original', exact: true })).toBeVisible({ timeout: 60_000 })
  expect(await downloadOriginal(page)).toEqual(source)

  const secondContext = await browser.newContext({ baseURL })
  try {
    const second = await secondContext.newPage()
    const secondCatalogRequests = qualifySharedVanilla ? observeVanillaCatalogRequests(second) : undefined
    if (qualifySharedVanilla) {
      await second.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }) })
      await second.goto('/__accounts-proof/')
      await expect(second.locator('#status')).toHaveText('Browser worker and offline cache ready')
    }
    await second.goto('/__accounts-proof/account-workspace.html#/settings/account')
    await second.getByLabel('Email', { exact: true }).fill(email)
    await second.getByLabel('Password', { exact: true }).fill(password)
    await second.locator('form').filter({ has: second.getByRole('button', { name: 'Sign in', exact: true }) }).getByLabel('Remember this device', { exact: true }).check()
    await second.getByRole('button', { name: 'Sign in', exact: true }).click()
    await finishAccountSignin(second)
    await expect(second.getByRole('heading', { name: 'Builds', exact: true })).toBeVisible()
    await second.evaluate(() => { window.location.hash = '#/mods' })
    await waitForAccountSync(second)
    await expect(second.getByText('Updated data is ready')).toHaveCount(0)
    const secondCard = second.getByRole('region', { name: 'Browser account mod' })
    await expect(secondCard).toContainText('In Reference', { timeout: 90_000 })
    await expect(second.getByText('Updated data is ready')).toHaveCount(0)
    if (published) {
      const received = await readCatalogStorage(second)
      expectCatalogReference(received.local)
      expect(received.remote).toEqual(published.remote)
    }
    await secondCard.getByRole('button', { name: 'Edit mod JSON' }).click()
    await expect(second.getByRole('button', { name: 'Download original', exact: true })).toBeVisible({ timeout: 60_000 })
    expect(await downloadOriginal(second)).toEqual(source)
    await second.getByRole('button', { name: 'Data & Settings' }).click()
    await second.getByRole('button', { name: 'New blank Playthrough' }).click()
    await second.getByRole('textbox', { name: 'New blank Playthrough' }).fill('Second device defaults')
    await second.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(second.getByText('Enabled: Browser account mod')).toBeVisible()
    if (qualifySharedVanilla) {
      await expectOfflineCompleteBackup(second, source)
      expect(secondCatalogRequests).toEqual([])
    }
  } finally { await secondContext.close() }
})

async function continueBuildImport(page: Page, cancel: boolean) {
  await page.evaluate(() => { window.location.hash = '#/builds/library/new' })
  const title = page.getByRole('textbox', { name: 'Build title', exact: true })
  await expect(title).toBeVisible()
  await title.fill(cancel ? 'Cancelled library draft' : 'Unfinished library draft')
  await page.getByRole('button', { name: 'Checks & Notes', exact: true }).click()
  const notes = page.getByRole('textbox', { name: 'Rotation or use notes', exact: true })
  await notes.fill('Exact unsaved notes  ')
  await page.getByLabel('Context assumptions').fill('First assumption\n\nSecond assumption  ')
  await page.getByLabel('Checkpoint name', { exact: true }).fill('Unfinished checkpoint')
  await page.getByRole('button', { name: 'Loadout', exact: true }).click()
  await page.getByRole('combobox', { name: 'Class', exact: true }).click()
  const project = cancel ? 'cancel-source' : 'continued-source'
  await page.getByLabel('Import Build mod JSON', { exact: true }).setInputFiles({ name: `${project}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...SYNTHETIC_LIBRARY_ROOTS[1], ID: project, Title: project })) })
  await expect(page.getByRole('region', { name: 'Import Build mod choices' })).toBeVisible()
  await page.getByRole('button', { name: 'Add mod JSON', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Import Build mod choices' })).toHaveCount(0, { timeout: 60_000 })
  await expect(title).toHaveValue(cancel ? 'Cancelled library draft' : 'Unfinished library draft')
  await expect(page.getByRole('listbox', { name: 'Choose Class', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Choose from library', exact: true }).click()
  await expect(page.getByRole('listbox', { name: 'Choose Class', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Checks & Notes', exact: true }).click()
  await expect(notes).toHaveValue('Exact unsaved notes  ')
  await expect(page.getByLabel('Context assumptions')).toHaveValue('First assumption\n\nSecond assumption  ')
  await expect(page.getByLabel('Checkpoint name', { exact: true })).toHaveValue('Unfinished checkpoint')
  await expect(page.getByTitle('Unsaved changes', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  if (cancel) {
    await page.getByRole('button', { name: 'Cancel and discard', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Build title', exact: true })).toHaveCount(0)
    await page.evaluate(() => { window.location.hash = '#/mods' })
    await expect(page.getByRole('region', { name: project, exact: true })).toBeVisible()
  } else {
    await page.getByText('Add another mod', { exact: true }).click()
    await page.getByRole('button', { name: `Enable ${project} for this build`, exact: true }).click()
    await page.getByRole('button', { name: 'Loadout', exact: true }).click()
    await page.getByRole('combobox', { name: 'Class', exact: true }).fill('Synthetic Class')
    await page.getByRole('listbox', { name: 'Choose Class', exact: true }).getByRole('option').filter({ hasText: project }).filter({ has: page.locator('strong', { hasText: /^Synthetic Class$/ }) }).click()
    await expect(page.getByRole('combobox', { name: 'Class', exact: true })).toHaveValue('Synthetic Class')
    await page.getByRole('button', { name: 'Checks & Notes', exact: true }).click()
    await title.fill('Continued library build')
    await notes.fill('Continued after import')
    await page.getByRole('button', { name: 'Save build', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Save new revision', exact: true })).toBeVisible({ timeout: 60_000 })
    await page.getByRole('button', { name: 'Checks & Notes', exact: true }).click()
    await expect(notes).toHaveValue('Continued after import')
    await page.reload()
    await expect(page.getByRole('button', { name: 'Save new revision', exact: true })).toBeVisible({ timeout: 60_000 })
    await page.getByRole('button', { name: 'Checks & Notes', exact: true }).click()
    await expect(notes).toHaveValue('Continued after import')
  }
}
test('guest picker import preserves the unsaved Build through Save and cancel', async ({ page }) => {
  test.setTimeout(180_000)
  await page.goto('/__accounts-proof/account-workspace.html#/builds')
  await expect(page.getByRole('heading', { name: 'Builds', exact: true })).toBeVisible()
  await continueBuildImport(page, false)
  await continueBuildImport(page, true)
})

test('account picker import preserves the unsaved Build through Save and cancel', async ({ page }) => {
  test.setTimeout(240_000)
  const username = `picker_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
  const email = `${username}@example.org`, password = 'synthetic account picker browser password'
  await page.goto('/__accounts-proof/')
  await expect(page.locator('#status')).toHaveText('Browser worker and offline cache ready')
  await page.evaluate(input => (window as unknown as { accountAuth: typeof import('../../src/account/auth-client') }).accountAuth.registerAccount(input), { email, username, password, remember: false })
  await page.request.post('/__accounts/jobs')
  const emails = await (await page.request.get('/__accounts/emails')).json() as { recipient: string; capability: string }[]
  await page.evaluate(capability => fetch('/api/v1/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capability }) }), emails.find(message => message.recipient === email)!.capability)
  await page.goto('/__accounts-proof/account-workspace.html#/settings/account')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.locator('form').filter({ has: page.getByRole('button', { name: 'Sign in', exact: true }) }).getByLabel('Remember this device', { exact: true }).check()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await finishAccountSignin(page)
  await expect(page.getByRole('heading', { name: 'Builds', exact: true })).toBeVisible()
  await waitForAccountSync(page)
  await continueBuildImport(page, true)
  await continueBuildImport(page, false)
})

test('saved picker import keeps keyboard recovery available after the picker closes', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/__accounts-proof/account-workspace.html#/builds/library/new')
  const title = page.getByRole('textbox', { name: 'Build title', exact: true })
  await title.fill('Captured recovery title')
  await page.getByRole('combobox', { name: 'Class', exact: true }).click()
  await page.getByLabel('Import Build mod JSON', { exact: true }).setInputFiles({ name: 'recovery.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...SYNTHETIC_LIBRARY_ROOTS[1], ID: 'recovery-source', Title: 'Recovery source' })) })
  await expect(page.getByRole('region', { name: 'Import Build mod choices' })).toBeVisible()
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    const restore = () => { IDBObjectStore.prototype.put = put }
    Object.assign(window, { restoreBuildRecoveryPublication: restore })
    // Observe durable publication, not optional hints, before the captured form acknowledges its successor
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
      const value = args[0] as { manifest?: { version?: number } }
      if (this.name === 'active' && this.transaction.db.name === 'crykit-catalog-sources-1-coordinator' && value?.manifest?.version === 3) {
        restore()
        this.transaction.addEventListener('complete', () => {
          const input = document.querySelector<HTMLInputElement>('input[aria-label="Build title"]')!
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Later recovery title  ')
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }, { once: true })
      }
      return put.apply(this, args)
    }
  })
  try {
    await page.getByRole('button', { name: 'Add mod JSON', exact: true }).click()
    await expect(title).toHaveValue('Later recovery title  ')
    const notice = page.getByRole('region', { name: 'Build import recovery', exact: true })
    await expect(notice).toContainText('The mod is saved in your library.')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox', { name: 'Choose Class', exact: true })).toHaveCount(0)
    await expect(notice).toBeVisible()
    await expect(title).toHaveValue('Later recovery title  ')
    await expect(page.getByRole('button', { name: 'Save build', exact: true })).toBeDisabled()
    const downloadButton = notice.getByRole('button', { name: 'Download Build input', exact: true })
    await expect(downloadButton).toBeEnabled()
    await downloadButton.focus()
    await page.keyboard.press('Tab')
    const retry = notice.getByRole('button', { name: 'Retry reopening', exact: true })
    await expect(retry).toBeFocused()
    await expect(retry).toBeEnabled()
    await page.keyboard.press('Enter')
    await expect(notice).toContainText('The Build changed during import')
    await expect(title).toHaveValue('Later recovery title  ')
    await page.keyboard.press('Shift+Tab')
    await expect(downloadButton).toBeFocused()
    const downloading = page.waitForEvent('download')
    await page.keyboard.press('Enter')
    const downloaded = await downloading, stream = await downloaded.createReadStream()
    const chunks: Buffer[] = []
    for await (const chunk of stream!) chunks.push(Buffer.from(chunk))
    const recovery = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    expect(recovery).toMatchObject({ format: 'crykit-build-input-recovery', version: 1, values: { title: 'Later recovery title  ' } })
    expect(Object.keys(recovery).sort()).toEqual(['format', 'values', 'version'])
    await expect(notice).toBeVisible()
  } finally {
    await page.evaluate(() => {
      const state = window as unknown as { restoreBuildRecoveryPublication?: () => void }
      state.restoreBuildRecoveryPublication?.()
      delete state.restoreBuildRecoveryPublication
    })
  }
})
