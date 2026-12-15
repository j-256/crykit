import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import widget from '../worker/turnstile-widget'
import { formatAppRoute } from '../src/ui/navigation/routes'
import { MOBILE_TEST_TAG } from './test-tags'

test.use({ serviceWorkers: 'block' })

test(`account challenges isolate the widget, cancel cleanly and retry a protected request once ${MOBILE_TEST_TAG}`, async ({ page, baseURL, request, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 })
  const origin = 'https://crykit.lasers.app'
  const frameOrigin = 'https://check.crykit.lasers.app'
  const route = formatAppRoute({ page: { page: 'settings', section: 'account' }, overlays: [], query: {} })
  const csp = (await readFile('dist/_headers', 'utf8')).match(/Content-Security-Policy: (.+)/)![1]
  const attempts: { body: string | null; proof?: string }[] = []
  const frames: string[] = []
  const unexpected: string[] = []
  // Reproduce both pinned origins from local assets, including the actual widget shell
  // Only the provider script and account API are synthetic. No external request is sent
  await page.context().route('**/*', async interception => {
    const req = interception.request()
    const url = new URL(req.url())
    if (url.origin === frameOrigin) {
      frames.push(url.pathname + url.search)
      const response = widget.fetch(new Request(url), { ACCOUNT_ORIGIN: origin, TURNSTILE_SITE_KEY: 'public-test-key' })
      return interception.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() })
    }
    if (url.origin === 'https://challenges.cloudflare.com' && url.pathname === '/turnstile/v0/api.js') {
      return interception.fulfill({ contentType: 'text/javascript', body: `
        window.turnstile = { render(selector, options) {
          const button = document.createElement('button')
          button.textContent = 'Finish synthetic check'
          button.onclick = () => options.callback('synthetic.' + options.action)
          document.querySelector(selector).append(button)
        } }
        ready()
      ` })
    }
    if (url.origin === origin) {
      if (url.pathname === '/api/v1/service') return interception.fulfill({ json: { version: 1, supportedWireVersions: [1], accountsAvailable: true, signupAvailable: true } })
      if (url.pathname === '/api/v1/auth/signup/start') {
        attempts.push({ body: req.postData(), proof: req.headers()['x-crykit-turnstile'] })
        return interception.fulfill({ status: 403, json: { error: { code: 'CHALLENGE_REQUIRED', requestId: 'synthetic' } } })
      }
      if (req.method() === 'GET' && !url.pathname.startsWith('/api/')) {
        const response = await request.get(baseURL + url.pathname, { maxRedirects: 0 })
        return interception.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': csp } })
      }
    }
    unexpected.push(url.origin + url.pathname)
    await interception.abort()
  })
  await page.goto(origin + '/' + route)
  const signup = page.getByRole('form', { name: 'Create account', exact: true })
  await signup.getByLabel('Email for new account').fill('synthetic@example.org')
  await signup.getByLabel('Public screen name').fill('synthetic')
  const submit = async () => {
    await signup.getByLabel('Create password').fill('a synthetic account password')
    await signup.getByRole('button', { name: 'Create account and send email' }).click()
  }
  expect(frames).toEqual([])
  await submit()
  const dialog = page.getByRole('dialog', { name: 'Security check' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  expect(attempts).toHaveLength(1)
  await submit()
  const frame = page.frameLocator('iframe[title="Cloudflare Turnstile"]')
  await expect(frame.getByRole('button')).toBeVisible()
  const bounds = await frame.getByRole('button').evaluate(button => ({ width: button.ownerDocument.documentElement.clientWidth, height: button.ownerDocument.documentElement.clientHeight }))
  expect(bounds.height).toBeGreaterThanOrEqual(bounds.width < 300 ? 140 : 65)
  await page.evaluate(() => window.postMessage({ action: 'signup', token: 'wrong-origin' }, location.origin))
  await frame.getByRole('button').click()
  await expect(page.getByText('Complete the security check and try again.')).toBeVisible()
  expect(frames).toEqual(['/signup', '/signup'])
  expect(attempts.map(a => a.proof)).toEqual([undefined, undefined, 'synthetic.signup'])
  expect(attempts[2].body).toBe(attempts[1].body)
  expect(unexpected).toEqual([])
})
