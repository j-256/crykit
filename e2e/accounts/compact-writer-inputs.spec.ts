import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, test, type Page } from './compact-writer-test-fixture'

type Gates = { catalog: boolean; comparison: boolean }
type QualificationWindow = Window & {
  accountBootstrapProof?: { compactWriterCapabilities?(): Promise<Gates> }
  catalogReader?: { writer?: boolean; gates?: Gates; packaged?: readonly unknown[] }
}

async function readWriterGates(page: Page, url: string) {
  const response = await page.goto(url)
  expect(response?.ok()).toBe(true)
  await page.waitForFunction(() => !!(window as QualificationWindow).accountBootstrapProof?.compactWriterCapabilities)
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0)
  return page.evaluate(() => (window as QualificationWindow).accountBootstrapProof!.compactWriterCapabilities!())
}

test('boots immutable qualification inputs with explicit writer capabilities', async ({ page, browser }, testInfo) => {
  const receiptPath = resolve(process.env.CRYKIT_COMPACT_ATTEMPT!, 'inputs.json')
  const { gates, baseline } = JSON.parse(await readFile(receiptPath, 'utf8'))
  const candidate = await readWriterGates(page, '/__accounts-proof/account-workspace.html')
  expect(candidate).toEqual(gates.candidate)
  const writerOff = await readWriterGates(page, '/__accounts-proof/writer-off/account-workspace.html')
  expect(writerOff).toEqual({ catalog: false, comparison: false })

  const old = await page.goto('/__accounts-proof/old-account-workspace.html')
  expect(old?.ok()).toBe(true)
  expect(createHash('sha256').update(await old!.body()).digest('hex')).toBe(baseline.workspaceSha256)
  await page.waitForFunction(() => !!(window as QualificationWindow).accountBootstrapProof)

  for (const [path, hash] of [
    [process.env.CRYKIT_OLD_MAPPING_WORKER_PATH!, baseline.mappingWorkerSha256],
    ['/__accounts-proof/old-public/index.html', baseline.publicSha256],
  ]) {
    const response = await page.request.get(path)
    expect(response.ok()).toBe(true)
    expect(createHash('sha256').update(await response.body()).digest('hex')).toBe(hash)
  }

  if (candidate.catalog) {
    await page.goto('/__accounts-proof/catalog-reader/index.html')
    await page.waitForFunction(() => !!(window as QualificationWindow).catalogReader)
    expect(await page.evaluate(() => (window as QualificationWindow).catalogReader!.writer)).toBe(false)
    await page.goto('/__accounts-proof/catalog-fallback-reader/catalog-fallback-reader.html')
    await page.waitForFunction(() => !!(window as QualificationWindow).catalogReader)
    expect(await page.evaluate(() => {
      const reader = (window as QualificationWindow).catalogReader!
      return { gates: reader.gates, packaged: reader.packaged }
    })).toEqual({ gates: { catalog: false, comparison: false }, packaged: [] })
  }

  await testInfo.attach('qualification-build-readback', { body: JSON.stringify({
    candidate, writerOff, browser: browser.browserType().name(), version: browser.version(),
  }), contentType: 'application/json' })
})
