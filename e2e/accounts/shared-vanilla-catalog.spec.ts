import { finishAccountSignin, waitForAccountSync } from './signin-helpers'
import { expect, test as accountTest, type Page } from './test-fixture'
import { accountConnectivity, prepareAccountProofCache } from './network-fixture'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { readCompleteBackup } from '../workspace-backup'
import vanilla from '../../src/catalog/vanilla-current.json' with { type: 'json' }
import { SHARED_VANILLA_CATALOG_WRITES } from '../../src/catalog/shared-vanilla-archive'

type AccountConnectivity = Awaited<ReturnType<typeof accountConnectivity>>

const test = accountTest.extend<{ network: AccountConnectivity }>({
  network: async ({ accountRuntime }, use) => {
    const network = await accountConnectivity(accountRuntime.origin, accountRuntime.certificate)
    try { await use(network) } finally { await network.dispose() }
  },
  baseURL: async ({ network }, use) => { await use(network.origin) },
})

const sharedVanillaOverride = process.env.CRYKIT_SHARED_VANILLA_CATALOG_WRITES
const qualifySharedVanilla = sharedVanillaOverride === undefined ? SHARED_VANILLA_CATALOG_WRITES : sharedVanillaOverride === '1'
const MAX_CATALOG_REFERENCE_CIPHER_BYTES = 1024
type CatalogStorage = Awaited<ReturnType<typeof import('../../worker/testing/shared-vanilla-catalog-proof').sharedVanillaCatalogStorage>>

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

async function expectOfflineCompleteBackup(page: Page, original: Buffer, network: AccountConnectivity) {
  const settings = page.getByRole('region', { name: 'Data & Settings', exact: true })
  await settings.getByRole('button', { name: 'Import & Backup', exact: true }).click()
  // WebKit's emulated offline switch can block a cold module load despite the installed cache
  // Disconnect the actual listener so the first export must use cached scripts without warming them
  await network.stop()
  await expect(page.request.get('/api/v1/service')).rejects.toThrow('ECONNREFUSED')
  const download = page.waitForEvent('download', { timeout: 90_000 })
  await settings.getByRole('button', { name: 'Export backup', exact: true }).click()
  const exported = await readCompleteBackup(await readFile((await (await download).path())!))
  const catalog = exported.planner.catalogs.find(value => value.id === vanilla.id && value.revisionId === vanilla.revisionId)
  expect(catalog?.checksum).toBe(vanilla.checksum)
  expect(Object.keys(catalog!.entities).length).toBeGreaterThan(0)
  const digest = createHash('sha256').update(original).digest('hex')
  expect(exported.planner.sources).toEqual(expect.arrayContaining([expect.objectContaining({ filename: 'account-owned.json', digest, original: expect.objectContaining({ sha256: digest, byteLength: original.byteLength }) })]))
}

async function downloadOriginal(page: Page): Promise<Buffer> {
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download original', exact: true }).click()
  const stream = await (await downloadPromise).createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

test('account mod source reopens locally and reaches a second device with its choices', async ({ browser, page, baseURL, network, ignoreHTTPSErrors }) => {
  test.setTimeout(240_000)
  const username = `mod_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
  const email = `${username}@example.org`
  const password = 'synthetic account mod browser password'
  const source = Buffer.from('{"ID":"browser-account-owned","Title":"Browser account mod","Version":"1","EditorVersion":34,"Items":[{"ID":9,"Name":"Owned item"}]}\r\n')
  const firstCatalogRequests = qualifySharedVanilla ? observeVanillaCatalogRequests(page) : undefined
  await page.goto('/__accounts-proof/')
  await prepareAccountProofCache(page)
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

  const secondContext = await browser.newContext({ baseURL, ignoreHTTPSErrors })
  try {
    const second = await secondContext.newPage()
    const secondCatalogRequests = qualifySharedVanilla ? observeVanillaCatalogRequests(second) : undefined
    await second.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }) })
    await second.goto('/__accounts-proof/')
    await prepareAccountProofCache(second)
    await expect(second.locator('#status')).toHaveText('Browser worker and offline cache ready')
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
    await expectOfflineCompleteBackup(second, source, network)
    if (secondCatalogRequests) expect(secondCatalogRequests).toEqual([])
  } finally { await secondContext.close() }
})
