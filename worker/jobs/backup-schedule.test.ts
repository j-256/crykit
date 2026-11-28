import { afterEach, expect, it } from 'vitest'
import { createServiceContext, type ServiceEnv, type ServiceRuntime } from '../context'
import { createServiceFixture, type ServiceFixture } from '../testing/service-fixture'
import { initializeRevocationLedger } from './ledger'
import { runServiceBackupSchedule } from '../service-backup-worker'
import { closeServiceForRecovery, restoreServiceSnapshot } from './service-restore'
import { recoverySecretNames } from './recovery-codec'
import { recoveryTables } from './recovery-projection'

const day = 24 * 60 * 60 * 1000
const windowStart = 21_000 * day
const recoveryPolicy = JSON.stringify({
  version: 1,
  maxRows: 100,
  maxBytes: 65536,
  maxEdges: 100,
  maxWork: 200,
  maxTemporaryBytes: 524288,
  maxStatements: 100,
  maxRowBytes: 16384,
})
const fixtures: ServiceFixture[] = []
afterEach(async () => { await Promise.all(fixtures.splice(0).map(fixture => fixture.dispose())) })

async function fixture(original?: ServiceFixture) {
  const candidate = await createServiceFixture({
    now: windowStart,
    recoveryPolicy,
    recoverySecrets: original && Object.fromEntries(recoverySecretNames.map(name => [name, original.env[name]])),
  })
  fixtures.push(candidate)
  return candidate
}

async function source() {
  const f = await fixture()
  const env = f.env as unknown as ServiceEnv
  let now = windowStart
  const runtime: ServiceRuntime = { now: () => now, emit() {} }
  const context = createServiceContext(new Request('https://service.invalid'), env, runtime)
  const generation = await f.db.prepare('SELECT generation FROM recovery_control').first<string>('generation')
  const schedule = { version: 1, generation, stepsPerTick: 4, maxDailySteps: 64 }
  async function tick(overrides: Partial<typeof schedule> = {}, fault?: ServiceRuntime['fail']) {
    return runServiceBackupSchedule({ ...env, SERVICE_BACKUP_SCHEDULE: JSON.stringify({ ...schedule, ...overrides }) }, { ...runtime, fail: fault })
  }
  return {
    f, context, tick, env, runtime,
    advance(ms: number) { now += ms },
    snapshots: () => f.db.prepare('SELECT id,state FROM service_snapshots ORDER BY created_at,rowid').all<{ id: string; state: string }>(),
  }
}

it('skips absent configuration, a mismatched generation, a closed source, and an inadmissible daily budget', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  await runServiceBackupSchedule(s.env, s.runtime)
  await s.tick({ generation: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' })
  await s.tick({ maxDailySteps: 1 })
  expect((await s.snapshots()).results).toEqual([])
  await closeServiceForRecovery(s.context)
  await s.tick()
  expect((await s.snapshots()).results).toEqual([])
})

it('resumes one capture across a lost response and duplicate ticks, verifies it, and opens the next UTC day', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  await expect(s.tick({}, stage => {
    if (stage === 'backup.capture.committed') throw new Error('fixture lost response')
  })).rejects.toThrow()
  const [captured] = (await s.snapshots()).results
  expect(captured?.state).toBe('pages')
  for (let tick = 0; tick < 16; tick++) {
    await Promise.all([s.tick(), s.tick()])
    if ((await s.snapshots()).results[0]?.state === 'complete') break
  }
  expect((await s.snapshots()).results).toEqual([{ id: captured.id, state: 'complete' }])
  await s.tick()
  expect((await s.snapshots()).results).toHaveLength(1)

  const target = await fixture(s.f)
  const staging = { ...s.context, env: { ...s.context.env, DB: target.env.DB, OBJECTS: target.env.OBJECTS } as unknown as ServiceEnv }
  await closeServiceForRecovery(staging)
  // Restore visits every table in the projection, even though this fixture has only a few rows
  for (let step = 0; step < recoveryTables.length + 40; step++) {
    await restoreServiceSnapshot(staging, captured.id)
    if (await target.db.prepare('SELECT state FROM recovery_control').first('state') === 'verified') break
  }
  expect(await target.db.prepare('SELECT state FROM recovery_control').first('state')).toBe('verified')
  // Model a completed snapshot whose scheduler failed before clearing its active ID
  await s.f.db.prepare('UPDATE service_backup_schedule SET snapshot_id=? WHERE id=1').bind(captured.id).run()
  s.advance(day)
  await s.tick()
  expect((await s.snapshots()).results).toEqual([{ id: captured.id, state: 'complete' }])
  await s.tick()
  expect((await s.snapshots()).results).toHaveLength(2)
})

it('defers a new snapshot when the source has an in-progress upload', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  const generation = 'AAAAAAAAAAAAAAAAAAAAAA'
  await s.f.db.prepare("INSERT INTO accounts(id,normalized_email,delivery_email,username,verified_at,capacity_bytes,created_at) VALUES (?, 'synthetic@example.org','synthetic@example.org','synthetic',?,?,?)")
    .bind(generation, windowStart, 1_000_000, windowStart).run()
  await s.f.db.prepare("INSERT INTO storage_generations(id,account_id,upload_id,state,expires_at) VALUES (?,?,?,'staging',?)")
    .bind(generation, generation, generation, windowStart + day).run()
  await s.tick()
  expect((await s.snapshots()).results).toEqual([])
})

it('counts spent steps, waits out an abandoned lease, and retires the interrupted point on the next day', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  await s.tick({ stepsPerTick: 1 })
  const [started] = (await s.snapshots()).results
  expect(started.state).toBe('pages')
  await s.tick({ maxDailySteps: 1 })
  expect(await s.f.db.prepare('SELECT steps FROM service_backup_schedule').first('steps')).toBe(1)
  await s.f.db.prepare("UPDATE service_backup_schedule SET lease_token='interrupted',lease_until=?")
    .bind(windowStart + 16 * 60_000).run()
  await s.tick()
  expect(await s.f.db.prepare('SELECT steps FROM service_backup_schedule').first('steps')).toBe(1)
  s.advance(day)
  for (let tick = 0; tick < 8; tick++) {
    await s.tick()
    if ((await s.snapshots()).results[0]?.state === 'expired') break
  }
  expect((await s.snapshots()).results).toEqual([{ id: started.id, state: 'expired' }])
  await s.tick()
  expect((await s.snapshots()).results).toHaveLength(2)
})
