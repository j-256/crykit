import { afterEach, expect, it, vi } from 'vitest'
import { runScheduled } from './index'
import type { SafeEvent, ServiceEnv } from './context'
import { createServiceFixture, type ServiceFixture } from './testing/service-fixture'

let fixture: ServiceFixture
afterEach(async () => { await fixture?.dispose() })

async function scheduledFixture() {
  fixture = await createServiceFixture()
  const limiter = { limit: async () => ({ success: true }) }
  const observe = vi.fn(async (_sample: unknown) => ({ status: 'grouped' as const }))
  const observeMail = vi.fn(async (_sample: unknown) => ({ status: 'grouped' as const }))
  const env: ServiceEnv = {
    ...fixture.env, OBJECTS: fixture.objects as unknown as R2Bucket,
    LEDGER_BACKUPS: fixture.backups as unknown as R2Bucket, REVOCATION_LEDGER: fixture.revocations as unknown as R2Bucket,
    CLOUD_NETWORK_LIMITER: limiter, CLOUD_ACCOUNT_LIMITER: limiter, CLOUD_AUTH_LIMITER: limiter, CLOUD_LOCATION_LIMITER: limiter,
    CLOUD_DAILY_REQUEST_BUDGET: '100', CAPACITY_ALERTS: { observe, observeMail },
  }
  let now = 1_800_000_000_000
  const events: SafeEvent[] = []
  const runtime = { now: () => now, emit: (event: SafeEvent) => { events.push(event) } }
  return { env, runtime, events, observe, observeMail, tick() { now += 5 * 60_000 } }
}

it('continues operator capacity observations during a maintenance budget pause and skips closed recovery', async () => {
  const s = await scheduledFixture()
  await runScheduled(s.env, s.runtime)
  expect(s.observe).toHaveBeenCalledTimes(1)
  expect(s.observe.mock.calls[0][0]).toMatchObject({ capacityBytes: Number(s.env.STORAGE_CAP_BYTES), sampledAt: s.runtime.now() })
  s.tick()
  await runScheduled(s.env, s.runtime)
  expect(s.events).toContainEqual(expect.objectContaining({ operation: 'admission', code: 'SERVICE_PAUSED' }))
  expect(s.observe).toHaveBeenCalledTimes(2)
  expect(s.observeMail).toHaveBeenCalledTimes(2)
  expect(s.observeMail.mock.calls[1][0]).toMatchObject({ oldestQueuedAgeMs: null, dailyRemaining: 100 })
  await fixture.db.prepare("UPDATE recovery_control SET state='closed' WHERE id=1").run()
  s.tick()
  await expect(runScheduled(s.env, s.runtime)).rejects.toThrow()
  expect(s.observe).toHaveBeenCalledTimes(2)
})

it('reports an unavailable alert helper while ordinary scheduled work still gets its turn', async () => {
  const s = await scheduledFixture()
  s.observe.mockRejectedValueOnce(new Error('synthetic-private'))
  await expect(runScheduled(s.env, s.runtime)).rejects.toThrow('SERVICE_UNAVAILABLE')
  expect(s.events).toContainEqual(expect.objectContaining({ operation: 'capacity', stage: 'notify', code: 'SERVICE_UNAVAILABLE' }))
  expect(JSON.stringify(s.events)).not.toContain('synthetic-private')
  const admitted = () => fixture.db.prepare('SELECT SUM(attempts) AS total FROM rate_counters').first<number>('total')
  expect(await admitted()).toBe(8)
  s.tick()
  await runScheduled(s.env, s.runtime)
  expect(await admitted()).toBe(8)
})
