import { afterEach, expect, it } from 'vitest'
import { createServiceFixture, type ServiceFixture } from './testing/service-fixture'

const now = 1_800_000_000_000
const minuteMs = 60_000
const routes = { backup: '/api/v1/health/backup', capacity: '/api/v1/health/capacity' }
let fixture: ServiceFixture
afterEach(async () => { await fixture?.dispose() })

async function read(signal: keyof typeof routes) {
  const response = await fixture.request(routes[signal])
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  return response.json()
}

async function snapshot(id: string, state: string, age: number, current: boolean) {
  await fixture.db.prepare(`INSERT INTO service_snapshots(id,source_generation,state,created_at,ledger,secrets,rows,bytes,reserve)
    SELECT ?,CASE WHEN ? THEN generation ELSE 'previous' END,?,?,'{}','{}',0,0,0 FROM recovery_control WHERE id=1`)
    .bind(id, current ? 1 : 0, state, now - age).run()
}

async function sample(slot: number, age: number, current: boolean) {
  await fixture.db.prepare(`INSERT INTO capacity_samples(slot,sampled_at,generation,used_bytes,complete,sweep_end,next_row,counters)
    SELECT ?,?,CASE WHEN ? THEN generation ELSE 'previous' END,0,0,0,NULL,'[]' FROM recovery_control WHERE id=1`)
    .bind(slot, now - age, current ? 1 : 0).run()
}

it('exposes only freshness at the two deadlines and ages retained evidence on the next request', async () => {
  fixture = await createServiceFixture({ now })
  await snapshot('verified', 'reverifying', 30 * 60 * minuteMs, true)
  await snapshot('in-progress', 'pages', 0, true)
  await snapshot('old-generation', 'complete', 0, false)
  await sample(0, 15 * minuteMs, true)
  await sample(1, 0, false)
  expect(await read('backup')).toEqual({ signal: 'backup', state: 'fresh' })
  expect(await read('capacity')).toEqual({ signal: 'capacity', state: 'fresh' })
  fixture.advance(1)
  expect(await read('backup')).toEqual({ signal: 'backup', state: 'stale' })
  expect(await read('capacity')).toEqual({ signal: 'capacity', state: 'stale' })
})

it('keeps missing, future, and closed recovery evidence from passing either check', async () => {
  fixture = await createServiceFixture({ now })
  expect(await read('backup')).toEqual({ signal: 'backup', state: 'unknown' })
  expect(await read('capacity')).toEqual({ signal: 'capacity', state: 'unknown' })
  await snapshot('future', 'complete', -2 * minuteMs, true)
  await sample(0, -2 * minuteMs, true)
  fixture.advance(minuteMs)
  expect(await read('backup')).toEqual({ signal: 'backup', state: 'unknown' })
  expect(await read('capacity')).toEqual({ signal: 'capacity', state: 'unknown' })
  await fixture.db.prepare("UPDATE recovery_control SET state='closed' WHERE id=1").run()
  fixture.advance(minuteMs)
  for (const path of Object.values(routes)) expect((await fixture.request(path)).ok).toBe(false)
})

it('bounds health database reads across both routes and refreshes after the cache expires', async () => {
  fixture = await createServiceFixture({ now })
  await read('backup')
  const requests = () => fixture.db.prepare('SELECT SUM(attempts) AS total FROM rate_counters').first<number>('total')
  const firstCharge = await requests()
  expect(firstCharge).toBeGreaterThan(0)
  await sample(0, 0, true)
  expect(await read('capacity')).toEqual({ signal: 'capacity', state: 'unknown' })
  expect(await requests()).toBe(firstCharge)
  fixture.advance(minuteMs)
  expect(await read('capacity')).toEqual({ signal: 'capacity', state: 'fresh' })
  expect(await requests()).toBeGreaterThan(firstCharge!)
})
