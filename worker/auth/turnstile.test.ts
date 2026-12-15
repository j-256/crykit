import { afterEach, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { startLogin } from '../../src/account/crypto/opaque'
import { createServiceFixture, type ServiceFixture } from '../testing/service-fixture'
import { customer, id, post } from '../sync/testing'
import widget from '../turnstile-widget'

const origin = 'https://crykit.lasers.app'
const hostname = 'check.crykit.lasers.app'
const secret = 'synthetic-provider-secret'
const header = 'x-crykit-turnstile'
const email = 'person@example.org'
let f: ServiceFixture
let proofs: string[]
async function setup(key = secret, daily = 500_000) {
  proofs = []
  f = await createServiceFixture({ serviceOrigin: origin, cloudRequestBudget: { daily, monthly: 5_000_000 }, turnstile: {
    secret: key,
    async verify(request) {
      const form = new URLSearchParams(await request.text())
      const token = form.get('response')!
      expect([...form.entries()]).toEqual([['secret', secret], ['response', token]])
      proofs.push(token)
      if (token === 'outage') return new Response(null, { status: 503 })
      if (token === 'malformed') return new Response('unavailable')
      if (token === 'expired') return Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] })
      return Response.json({ success: true, hostname: token === 'preview' ? 'check-preview.crykit.lasers.app' : hostname, action: token === 'preview' ? 'resend' : token.split('.')[0] })
    },
  } })
}
afterEach(async () => { await f?.dispose() })

function submit(path: string, body: object, proof?: string, headers?: Record<string, string>) {
  return post(f, path, body, { origin, ...headers, ...(proof ? { [header]: proof } : {}) })
}
async function failure(response: Promise<Response>, code: string) {
  const result = await response
  expect(result.status).toBe(code === 'CHALLENGE_UNAVAILABLE' ? 503 : 403)
  expect(await result.json()).toMatchObject({ error: { code, requestId: expect.any(String) } })
}

it('requires proofs before shared admission and rejects mismatched, oversized and unavailable verifications without storing inputs', async () => {
  await setup()
  const usage = () => f.db.prepare('SELECT count(*) FROM rate_counters').first('count(*)')
  const before = await usage()
  for (const route of ['signup/start', 'resend', 'devices/start']) await failure(submit('auth/' + route, { email }), 'CHALLENGE_REQUIRED')
  const resend = (proof: string) => submit('auth/resend', { email }, proof)
  await failure(resend('x'.repeat(2049)), 'CHALLENGE_FAILED')
  expect(proofs).toEqual([])
  for (const token of ['preview', 'device.wrong-action', 'expired']) await failure(resend(token), 'CHALLENGE_FAILED')
  for (const token of ['outage', 'malformed']) await failure(resend(token), 'CHALLENGE_UNAVAILABLE')
  expect(await usage()).toBe(before)
  expect(await f.emails()).toEqual([])
  const events = await f.events()
  expect(events).toContainEqual(expect.objectContaining({ operation: 'turnstile', stage: 'resend', code: 'PROVIDER_UNAVAILABLE', durationMs: expect.any(Number) }))
  for (const value of [email, secret, 'device.wrong-action']) expect(JSON.stringify(events)).not.toContain(value)
})

it('rejects partial configuration without closing readiness or requiring a challenge on polling', async () => {
  await setup('')
  await failure(submit('auth/resend', { email }), 'CHALLENGE_UNAVAILABLE')
  expect((await f.request('/api/v1/service')).status).toBe(200)
  expect((await submit('auth/devices/status', {})).status).toBe(400)
  expect(proofs).toEqual([])
})

it('admits one simultaneous redemption even if Siteverify passes both and accepts a fresh device proof', async () => {
  await setup()
  const send = () => submit('auth/resend', { email }, 'resend.shared')
  const responses = await Promise.all([send(), send()])
  expect(responses.map(r => r.status).sort()).toEqual([200, 403])
  expect(proofs).toEqual(['resend.shared', 'resend.shared'])
  expect(await (responses.find(r => r.status === 403)!).json()).toMatchObject({ error: { code: 'CHALLENGE_FAILED' } })
  const body = { email, requestId: id(), requestPublicKey: randomBytes(32).toString('base64url'), requestCapabilityHash: randomBytes(32).toString('base64url') }
  expect((await submit('auth/devices/start', body, 'device.fresh')).status).toBe(200)
  expect(await f.db.prepare('SELECT count(*) AS n FROM device_approvals').first('n')).toBe(1)
})

it('rolls back the replay record when the public allowance is exhausted', async () => {
  await setup(secret, 1)
  expect((await submit('auth/resend', { email }, 'resend.first')).status).toBe(200)
  const count = () => f.db.prepare('SELECT count(*) AS n FROM rate_counters').first('n')
  const before = await count()
  const denied = await submit('auth/resend', { email }, 'resend.denied')
  expect(await denied.json()).toMatchObject({ error: { code: 'SERVICE_PAUSED' } })
  expect(await count()).toBe(before)
})

it('shares adaptive pressure across password and recovery without spending an attempt on the challenge', async () => {
  await setup()
  const login = await startLogin('synthetic missing account password')
  const attempt = (role: string, proof?: string, address = email) => submit('auth/login/start', { email: address, role, startLoginRequest: login.request }, proof)
  const burst = await Promise.all(['password', 'recovery', 'password', 'recovery'].map(role => attempt(role)))
  expect(burst.map(r => r.status).sort()).toEqual([200, 200, 200, 403])
  await failure(attempt('password'), 'CHALLENGE_REQUIRED')
  expect(proofs).toEqual([])
  expect((await attempt('recovery', 'login.recovery')).status).toBe(200)
  await failure(attempt('password', 'login.recovery'), 'CHALLENGE_FAILED')
  for (let n = 4; n < 10; n++) expect((await attempt('password', 'login.' + n)).status).toBe(200)
  expect((await attempt('password', 'login.capped')).status).toBe(429)
  expect(proofs).not.toContain('login.capped')
  await failure(attempt('password', undefined, 'another@example.org'), 'CHALLENGE_REQUIRED')
  f.advance(10 * 60_000)
  expect((await attempt('password')).status).toBe(200)
})

it('preserves email change receipts, cooldown and recent authentication across a challenge', async () => {
  await setup()
  const signed = await customer({ ...f, request: (path, init) => f.request(path, { ...init, headers: { ...init?.headers, origin, ...(path.endsWith('/signup/start') ? { [header]: 'signup.first' } : {}) } }) })
  const change = (revision: number) => ({ transactionId: id(), expectedRevision: revision, email: 'test' + revision + '@example.org' })
  const start = (input: object, proof?: string) => submit('account/email/start', input, proof, signed.headers)
  expect((await start(change(1))).status).toBe(200)
  expect((await start(change(2))).status).toBe(429)
  f.advance(60_000)
  expect((await start(change(2))).status).toBe(200)
  f.advance(60_000)
  const third = change(3)
  await failure(start(third), 'CHALLENGE_REQUIRED')
  expect((await start(third, 'email.third')).status).toBe(200)
  expect((await start(third)).status).toBe(200)
  expect(proofs).toEqual(['signup.first', 'email.third'])
  f.advance(11 * 60_000)
  expect((await start(change(4))).status).toBe(401)
})

it('confines the widget to the configured parent and an authored action', async () => {
  const env = { TURNSTILE_SITE_KEY: 'public-key', ACCOUNT_ORIGIN: origin }
  const render = (path: string, host = hostname) => widget.fetch(new Request('https://' + host + path), env)
  expect(render('/signup', 'check-preview.crykit.lasers.app').status).toBe(404)
  expect(render('/unknown').status).toBe(404)
  const response = render('/signup')
  expect(response.headers.get('content-security-policy')).toContain('frame-ancestors ' + origin + ';')
  expect(await response.text()).toContain("parent.postMessage({action:'signup', token}, 'https://crykit.lasers.app')")
})
