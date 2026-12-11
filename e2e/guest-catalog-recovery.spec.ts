import { expect, test } from '@playwright/test'
import { readLocalData, waitForPlannerReady } from './local-data-helpers'
import { referencePath } from './reference-helpers'
import { MOBILE_TEST_TAG } from './test-tags'

test.use({ serviceWorkers: 'block' })

test('a guest can browse a bundled item and its map until the saved workspace reopens', { tag: MOBILE_TEST_TAG }, async ({ page, context, isMobile }) => {
  await page.goto(referencePath('base:equipment:184'))
  await waitForPlannerReady(page)
  const before = await readLocalData(page)
  const workerScript = /guest-managed-monitor-worker[^/]*\.(?:js|ts)(?:\?|$)/
  await context.route(workerScript, route => route.abort('connectionrefused'))
  await page.reload()
  const retry = page.getByRole('button', { name: 'Retry', exact: true })
  await expect(page.getByText('Playthrough data unavailable', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Ambush Knife', exact: true })).toBeVisible()
  if (isMobile) {
    const main = page.getByRole('main')
    expect(await main.evaluate(element => {
      element.scrollTo(0, element.scrollHeight)
      return element.scrollTop > 0 && element.scrollWidth <= element.clientWidth
    })).toBe(true)
  }
  await page.getByRole('link', { name: 'Show chest in Greenshire Reprise on World Map' }).click()
  const chest = page.getByRole('region', { name: 'Map location details' })
  await expect(chest).toContainText('Treasure chest containing Ambush Knife')
  await expect(page.getByRole('combobox', { name: 'Game Setup' })).toHaveCount(0)
  const location = page.url()
  const opened = await page.evaluate(() => performance.timeOrigin)
  const failedRequest = page.waitForEvent('requestfailed', request => workerScript.test(request.url()))
  await retry.click()
  await failedRequest
  await expect(retry).toBeEnabled()
  await expect(chest).toBeVisible()
  await context.unroute(workerScript)
  await retry.click()
  await waitForPlannerReady(page)
  await expect(chest).toContainText('Treasure chest containing Ambush Knife')
  await expect(retry).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Game Setup' })).toBeVisible()
  expect(page.url()).toBe(location)
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(opened)
  expect(await readLocalData(page)).toEqual(before)
})
