import { readFile } from 'node:fs/promises'
import { uiSignin, uiSignup, type UiProof } from './account-ui-helpers'
import { expect, test } from './test-fixture'

// This journey displays and enters disposable recovery codes, so exclude it from recorded browser artifacts
test.use({ trace: 'off', screenshot: 'off', video: 'off', actionTimeout: 8_000 })
test.beforeEach(async ({ request }) => {
  expect((await request.post('/__accounts/control/reset-rate-counters', { data: {} })).ok()).toBe(true)
})
test('accountScreensVerifySignInRecoverAndContinueLocally', async ({ page }) => {
  try {
    const account = await uiSignup(page)
    const signed = await uiSignin(page, account.email, account.username)
    expect(signed.token?.accountId).toBe(signed.principal)
    await page.getByRole('button', { name: 'Skip for now', exact: true }).click()
    await expect(page.getByText('Recovery setup skipped. You still need a recovery code.')).toBeVisible()
    let downloads = 0
    let registrations = 0
    page.on('download', () => { downloads++ })
    page.on('request', request => { if (request.url().endsWith('/account/credentials/start')) registrations++ })
    const downloadButton = page.getByRole('button', { name: 'Download recovery code', exact: true })
    const replace = page.getByRole('button', { name: 'Replace recovery code', exact: true })
    const code = page.locator('.account-code').first()
    await expect(downloadButton).toHaveCount(0)
    const create = page.getByRole('button', { name: 'Create recovery code', exact: true })
    await page.route('**/api/v1/account', async route => {
      const response = await route.fetch()
      const metadata = await response.json()
      // Model a recovery revision becoming active after the empty state was rendered
      metadata.credentials.recoveryRevision = 1
      await route.fulfill({ response, json: metadata })
    }, { times: 1 })
    await create.click()
    await expect(page.getByText('The recovery code changed. Review its status before trying again.')).toBeVisible()
    expect(registrations).toBe(0)
    expect(downloads).toBe(0)
    await create.click()
    await expect.poll(() => downloadButton.isEnabled({ timeout: 500 }).catch(() => false)).toBe(true)
    expect(downloads).toBe(0)
    const original = await code.textContent()
    const downloaded = page.waitForEvent('download', { timeout: 8_000 })
    await downloadButton.click()
    const file = await downloaded
    try {
      expect(file.suggestedFilename()).toBe('crykit-recovery-code.txt')
      expect((await readFile(await file.path(), 'utf8')).trim() === original).toBe(true)
    } finally {
      await file.delete()
    }
    expect(downloads).toBe(1)
    expect((await code.textContent()) === original).toBe(true)

    await page.getByRole('button', { name: 'Hide recovery code', exact: true }).click()
    await expect(downloadButton).toHaveCount(0)
    await page.setViewportSize({ width: 375, height: 812 })
    await replace.click()
    await expect(page.getByText('Your previous recovery code stops working when you replace it.')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    const cancel = page.getByRole('button', { name: 'Cancel replacement', exact: true })
    await expect(cancel).toBeFocused()
    await cancel.click()
    await expect(replace).toBeFocused()
    expect(downloads).toBe(1)
    expect(registrations).toBe(1)

    await page.getByRole('combobox', { name: 'Confirm with', exact: true }).selectOption('recovery')
    await page.getByLabel('Current password or recovery code', { exact: true }).fill(original!)
    await page.getByRole('button', { name: 'Confirm identity', exact: true }).click()
    await expect(page.getByText('Identity confirmed for 10 minutes.')).toBeVisible()
    await replace.click()
    await page.getByRole('button', { name: 'Confirm replacement', exact: true }).click()
    await expect.poll(() => downloadButton.isEnabled({ timeout: 500 }).catch(() => false)).toBe(true)
    expect(downloads).toBe(1)
    expect(registrations).toBe(2)
    const replacement = await code.textContent()
    expect(Boolean(replacement && replacement !== original)).toBe(true)

    await page.getByRole('button', { name: 'Lock', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await page.getByLabel('Recovery email').fill(account.email)
    await page.getByLabel('Recovery code', { exact: true }).fill(replacement!)
    await page.getByRole('button', { name: 'Use recovery code' }).click()
    await expect(page.getByRole('heading', { name: `Signed in as ${account.username}` })).toBeVisible()
    const recovered = await page.evaluate(() => (window as unknown as { accountUiProof: UiProof }).accountUiProof.inspect())
    expect(recovered.digest).toBe(signed.digest)
    await page.getByRole('button', { name: 'Refresh devices and approvals' }).click()
    await expect(page.getByText('Removing a device stops its online access.', { exact: false })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Remove this device', exact: true })).toHaveCount(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.getByRole('button', { name: 'Continue using this device' }).click()
    await expect(page.getByText('Local continuation selected')).toBeVisible()
  } finally {
    // Close before Playwright can collect an automatic page snapshot on failure
    await page.close()
  }
})
