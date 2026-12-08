import { expect, type Page } from '@playwright/test'

export interface UiProof {
  inspect(): Promise<{ token?: { accountId: string; generation: number }; principal?: string; session?: string; digest?: string; access?: string }>
  cached(): Promise<{ accountId: string; revocationPending: boolean }[]>
}
export const uiPath = '/__accounts-proof/account-ui'

export const uiPassword = 'synthetic account UI password'
export async function uiSignup(page: Page, path = uiPath) {
  const username = `ui_${crypto.randomUUID().replaceAll('-', '').slice(0, 15)}`
  const email = `${username}@example.org`
  await page.goto(path)
  const signup = page.getByRole('form', { name: 'Create account', exact: true })
  await signup.getByLabel('Email for new account', { exact: true }).fill(email)
  await signup.getByLabel('Public screen name', { exact: true }).fill(username)
  await signup.getByLabel('Create password', { exact: true }).fill(uiPassword)
  await expect(signup.getByLabel('Remember this device')).not.toBeChecked()
  await signup.getByRole('button', { name: 'Create account and send email' }).click()
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
  await page.request.post('/__accounts/jobs')
  const emails = await (await page.request.get('/__accounts/emails')).json() as { recipient: string; capability: string }[]
  const capability = emails.find(message => message.recipient === email)!.capability
  let verifies = 0
  page.on('request', request => { if (request.url().endsWith('/auth/verify')) verifies++ })
  await page.goto(`${path.split('#')[0]}#/account/verify/${capability}`)
  await expect(page.getByRole('heading', { name: 'Confirm email' })).toBeVisible()
  expect(new URL(page.url()).hash).toBe('#/settings/account')
  expect(verifies).toBe(0)
  await page.getByRole('button', { name: 'Confirm email', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('Email confirmed. You can sign in.')
  return { email, username }
}
export async function uiSignin(page: Page, email: string, username: string) {
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(uiPassword)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: `Signed in as ${username}` })).toBeVisible()
  return page.evaluate(() => (window as unknown as { accountUiProof: UiProof }).accountUiProof.inspect())
}
