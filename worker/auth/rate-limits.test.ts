import { expect, it } from 'vitest'
import { createServiceFixture } from '../testing/service-fixture'
import { createServiceContext, type SafeEvent } from '../context'
import { keyedHash } from './identity'
import { customer, loginCustomer } from '../sync/testing'
import { expiredRateCounterBatchSize } from '../jobs/cleanup'
import { limitAuth } from './rate-limits'

it('returnsTheActualBlockingWindowWithoutChangingDeniedCounters', async () => {
  const f = await createServiceFixture()
  try {
    let now = Date.UTC(2026, 9, 20)
    const request = new Request('http://127.0.0.1/api/v1/auth/login/start', { headers: { 'cf-connecting-ip': '192.0.2.20' } })
    const id = await keyedHash(f.env.SESSION_SECRET, 'rate-counter', 'target:synthetic')
    await f.db.prepare('INSERT INTO rate_counters(id,attempts,expires_at) VALUES (?,?,?)').bind(id, 10, now + 420_000).run()
    const events: SafeEvent[] = []
    const context = () => createServiceContext(request, { DB: f.db, SESSION_SECRET: f.env.SESSION_SECRET }, { now: () => now, emit: event => { events.push(event) } })
    await expect(limitAuth(request, 'synthetic', context(), 'start')).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 420 })
    expect(events).toEqual([expect.objectContaining({ operation: 'limiter', stage: 'route', code: 'RATE_LIMITED', limiter: 'auth-start-target', scope: 'target', limit: 10, windowMs: 600_000, observedCount: 10, counter: 'admitted', retryAfterSeconds: 420, route: '/api/v1/auth/login/start', method: 'GET' })])
    expect(JSON.stringify(events)).not.toContain('192.0.2.20')
    expect(JSON.stringify(events)).not.toContain(id)
    expect(await f.db.prepare('SELECT attempts FROM rate_counters WHERE id=?').bind(id).first('attempts')).toBe(10)
    now += 420_000
    await expect(limitAuth(request, 'synthetic', context(), 'start')).resolves.toBeUndefined()
    expect(await f.db.prepare('SELECT attempts FROM rate_counters WHERE id=?').bind(id).first('attempts')).toBe(1)
  } finally { await f.dispose() }
})

it('leaves unrelated expired counters for one bounded indexed maintenance pass', async () => {
  const now = Date.UTC(2026, 10, 2), f = await createServiceFixture({ now })
  try {
    await customer(f)
    const count = expiredRateCounterBatchSize + 11
    await f.db.prepare(`WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<?)
      INSERT INTO rate_counters(id,attempts,expires_at) SELECT 'expired-test-' || n,1,? FROM ids`).bind(count, now - 1).run()
    const countExpired = () => f.db.prepare("SELECT COUNT(*) n FROM rate_counters WHERE expires_at<=? AND id LIKE 'expired-test-%'").bind(now).first('n')
    const account = await loginCustomer(f)
    expect((await f.request('/api/v1/account', { headers: account.headers })).status).toBe(200)
    const missing = 'AAAAAAAAAAAAAAAAAAAAAA'
    expect((await f.request(`/api/public/v1/shares/${missing}`)).status).toBe(404)
    expect(await countExpired()).toBe(count)
    expect((await f.request('/__accounts/scheduled', { method: 'POST' })).status).toBe(200)
    expect(await countExpired()).toBe(11)
    expect((await f.request('/__accounts/scheduled', { method: 'POST' })).status).toBe(200)
    expect(await countExpired()).toBe(0)
  } finally { await f.dispose() }
})

it('preserves a newer target window and every companion counter on a delayed request', async () => {
  const now = Date.UTC(2026, 10, 2), f = await createServiceFixture({ now })
  try {
    const request = new Request('http://127.0.0.1/api/v1/auth/login/start')
    const contextAt = (time: number) => createServiceContext(request, { DB: f.db, SESSION_SECRET: f.env.SESSION_SECRET }, { now: () => time, emit() {} })
    await limitAuth(request, 'synthetic', contextAt(now), 'start')
    const read = async () => (await f.db.prepare('SELECT id,attempts,expires_at FROM rate_counters ORDER BY id').all()).results
    const before = await read()
    await expect(limitAuth(request, 'synthetic', contextAt(now - 1), 'start')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect(await read()).toEqual(before)
    await limitAuth(request, 'synthetic', contextAt(now + 1), 'start')
    expect(await read()).toEqual(before.map(row => ({ ...row, attempts: 2 })))
  } finally { await f.dispose() }
})
