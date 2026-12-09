import { afterEach, expect, it } from 'vitest'
import * as opaque from '../../src/account/crypto/opaque'
import { previewAccountOrigin, previewSignupAccessPath } from '../../src/account/preview-signup'
import { adminFixture, adminTestNow } from '../testing/admin-fixture'
import { createServiceFixture, type ServiceFixture } from '../testing/service-fixture'

const audience = 'preview-enrollment'
let fixture: ServiceFixture
afterEach(async () => { await fixture?.dispose() })

it('requires a tester assertion for the requested mailbox before reserving preview signup state', async () => {
  const setup = await adminFixture({ previewSignupAudience: audience })
  fixture = setup.f
  const { request } = await opaque.startRegistration('synthetic preview registration')
  const start = (email: string, assertion?: string) => fixture.request('/api/v1/auth/signup/start', {
    method: 'POST', headers: { origin: 'http://127.0.0.1', 'content-type': 'application/json', ...(assertion && { 'cf-access-jwt-assertion': assertion }) },
    body: JSON.stringify({ email, username: 'preview_tester', registrationRequest: request }),
  })
  const tester = setup.issuer.token(adminTestNow, { aud: audience, email: 'invited@example.org' })
  expect((await start('invited@example.org')).status).toBe(401)
  expect((await start('invited@example.org', setup.issuer.token(adminTestNow))).ok).toBe(false)
  expect((await start('other@example.org', tester)).ok).toBe(false)
  expect(await fixture.db.prepare('SELECT COUNT(*) AS n FROM pending_registrations').first('n')).toBe(0)
  expect((await start('invited@example.org', tester)).status).toBe(200)
  const welcome = await fixture.request(previewSignupAccessPath, { redirect: 'manual', headers: { 'cf-access-jwt-assertion': tester } })
  expect(welcome.status).toBe(303)
  expect(welcome.headers.get('location')).toBe('/#/settings/account')
})

it('keeps the preview signup origin restricted when deployment omits the tester audience', async () => {
  fixture = await createServiceFixture({ serviceOrigin: previewAccountOrigin })
  expect((await fixture.request(previewSignupAccessPath)).ok).toBe(false)
  expect(await (await fixture.request('/api/v1/service')).json()).toMatchObject({ accountsAvailable: true, signupAvailable: false })
  expect(await fixture.db.prepare('SELECT COUNT(*) AS n FROM pending_registrations').first('n')).toBe(0)
})
