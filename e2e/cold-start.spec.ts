import { expect, test } from '@playwright/test'
import { formatAppRoute } from '../src/ui/navigation/routes'
import { MOBILE_TEST_TAG } from './test-tags'

const UNLOCKS = formatAppRoute({ page: { page: 'progress', view: 'unlocks' }, overlays: [], query: {} })
const NETWORK = { offline: false, latency: 60, downloadThroughput: 1_250_000, uploadThroughput: 625_000 }
const BUDGET = { usableMs: 8_000, encodedBytes: 2_350_000, decodedBytes: 10_200_000, scripts: 8 }

test('cold Unlocks fits the first-load budget through an actionable tile', { tag: MOBILE_TEST_TAG }, async ({ page }, testInfo) => {
  const session = await page.context().newCDPSession(page)
  await session.send('Network.enable')
  await session.send('Network.emulateNetworkConditions', NETWORK)
  await page.goto(`/${UNLOCKS}`, { waitUntil: 'commit' })
  // A committed planner and a painted loading screen can both precede usable controls
  // Trial actionability includes hit testing without changing the sample playthrough
  const tile = page.getByRole('checkbox', { name: 'Ibek Bell: acquired', exact: true })
  await tile.click({ trial: true })
  const receipt = await page.evaluate(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const usableMs = performance.now()
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
    const scripts = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter(entry => new URL(entry.name).pathname.endsWith('.js'))
      .map(entry => ({
        file: new URL(entry.name).pathname.split('/').pop(), startMs: entry.startTime, endMs: entry.responseEnd,
        encodedBytes: entry.encodedBodySize, decodedBytes: entry.decodedBodySize,
      }))
    return {
      usableMs, loadMs: navigation.loadEventEnd, scripts,
      encodedBytes: scripts.reduce((sum, entry) => sum + entry.encodedBytes, 0),
      decodedBytes: scripts.reduce((sum, entry) => sum + entry.decodedBytes, 0),
    }
  })
  await testInfo.attach('cold-unlocks', { contentType: 'application/json', body: JSON.stringify({ network: NETWORK, budget: BUDGET, ...receipt }) })
  expect(receipt.scripts.some(entry => entry.file?.startsWith('index-'))).toBe(true)
  expect(receipt.scripts.some(entry => entry.file?.startsWith('guest-managed-monitor-worker-'))).toBe(true)
  expect(receipt.scripts.every(entry => entry.encodedBytes > 0 && entry.decodedBytes > 0)).toBe(true)
  expect(receipt.scripts.length).toBeLessThanOrEqual(BUDGET.scripts)
  expect(receipt.encodedBytes).toBeLessThanOrEqual(BUDGET.encodedBytes)
  expect(receipt.decodedBytes).toBeLessThanOrEqual(BUDGET.decodedBytes)
  expect(receipt.usableMs).toBeLessThanOrEqual(BUDGET.usableMs)
})
