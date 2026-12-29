import { expect, type Page } from '@playwright/test'
import type * as auth from '../../src/account/auth-client'
import { prepareAccountProofCache } from './network-fixture'

export async function openAccountProof(page: Page) {
  await page.goto('/__accounts-proof/')
  await prepareAccountProofCache(page)
  await expect(page.locator('#status')).toHaveText('Browser worker and offline cache ready')
}

// Keep the real browser registration and verification on the caller's origin, including offline proxies
export async function registerVerifiedAccount(page: Page, input: Omit<Parameters<typeof auth.registerAccount>[0], 'email'>) {
  await openAccountProof(page)
  const email = `${input.username}@example.org`
  await page.evaluate(data => (window as unknown as { accountAuth: typeof auth }).accountAuth.registerAccount(data), { ...input, email })
  expect((await page.request.post('/__accounts/jobs')).ok()).toBe(true)
  const inbox = await page.request.get('/__accounts/emails')
  expect(inbox.ok()).toBe(true)
  const messages = await inbox.json() as { recipient: string; capability: string }[]
  const message = messages.find(row => row.recipient === email)
  if (!message?.capability) throw new Error('Missing verification email for the new synthetic account')
  const status = await page.evaluate(async capability => {
    const response = await fetch('/api/v1/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capability }) })
    return response.status
  }, message.capability)
  expect(status).toBe(200)
  return email
}
