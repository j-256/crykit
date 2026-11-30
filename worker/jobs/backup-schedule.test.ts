import { afterEach, expect, it } from 'vitest'
import { createServiceContext, type ServiceEnv, type ServiceRuntime } from '../context'
import { randomId } from '../auth/identity'
import { createServiceFixture, type ServiceFixture } from '../testing/service-fixture'
import { initializeRevocationLedger } from './ledger'
import { runServiceBackupSchedule } from '../service-backup-worker'
import { closeServiceForRecovery, restoreServiceSnapshot } from './service-restore'
import { recoverySecretNames } from './recovery-codec'
import { recoveryTables } from './recovery-projection'

const minute = 60_000
const day = 24 * 60 * minute
const retentionDays = 30
const windowDay = 21_000
const windowStart = windowDay * day
const version2 = { version: 2, expiryStepsPerTick: 1, maxDailyExpirySteps: 1 }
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
  type ScheduleOverrides = Partial<typeof schedule & { expiryStepsPerTick: number; maxDailyExpirySteps: number }>
  async function tick(overrides: ScheduleOverrides = {}, fault?: ServiceRuntime['fail']) {
    return runServiceBackupSchedule({ ...env, SERVICE_BACKUP_SCHEDULE: JSON.stringify({ ...schedule, ...overrides }) }, { ...runtime, fail: fault })
  }
  return {
    f, context, tick, env, runtime,
    advance(ms: number) { now += ms },
    snapshots: () => f.db.prepare('SELECT id,state FROM service_snapshots ORDER BY created_at,rowid').all<{ id: string; state: string }>(),
    scheduler: () => f.db.prepare('SELECT * FROM service_backup_schedule').first<{
      snapshot_id: string | null
      capture_format: number
      work_day: number
      steps: number
      expiry_work_day: number
      expiry_steps: number
    }>(),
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

it('bounds the physical discard work of a high-step V1 rollover', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  await s.tick({ stepsPerTick: 1 })
  const [started] = (await s.snapshots()).results
  // Leave enough frozen rows to detect an invocation spending its entire V1 capture allowance on discard
  await s.f.db.prepare(`WITH RECURSIVE rows(n) AS (VALUES(10_000) UNION ALL SELECT n+1 FROM rows WHERE n<12_500)
    INSERT INTO service_snapshot_rows (snapshot_id,table_name,source_rowid,body)
    SELECT ?, 'service_audit', n,'[]' FROM rows`).bind(started.id).run()
  s.advance(day)
  await s.tick({ stepsPerTick: 32 })
  expect(await s.scheduler()).toMatchObject({ steps: 8, snapshot_id: started.id, expiry_steps: 0 })
  expect((await s.snapshots()).results).toEqual([{ id: started.id, state: 'expiring' }])
  await s.tick({ stepsPerTick: 32 })
  expect((await s.snapshots()).results).toEqual([{ id: started.id, state: 'expired' }])
})

it('requires explicit expiry bounds and preserves a bounded total for the minute invocation', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  for (const config of [{ version: 2 }, { ...version2, stepsPerTick: 32 }, { ...version2, maxDailyExpirySteps: 1_441 }]) {
    await expect(s.tick(config)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  }
  expect((await s.snapshots()).results).toEqual([])
  await s.tick(version2)
  expect((await s.snapshots()).results).toHaveLength(1)
})

it.each([[1, 2], [2, 1]])('freezes an admitted V%s format before the journal write when the config changes to V%s', async (version, nextVersion) => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  const config = (format: number) => format === 2 ? version2 : { version: 1 }
  await expect(s.tick(config(version), stage => {
    if (stage === 'backup.capture.before') throw new Error('fixture lost the admitted attempt before the journal write')
  })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  expect((await s.snapshots()).results).toEqual([])
  const admitted = await s.scheduler()
  expect(admitted).toMatchObject({ capture_format: version, steps: 1, snapshot_id: expect.any(String) })
  await s.tick({ ...config(nextVersion), stepsPerTick: 1 })
  expect((await s.snapshots()).results).toEqual([{ id: admitted?.snapshot_id, state: 'pages' }])
  expect(await s.f.db.prepare('SELECT format FROM service_snapshots WHERE id=?').bind(admitted?.snapshot_id).first('format')).toBe(version)
  expect(await s.scheduler()).toMatchObject({ capture_format: version, steps: 2, snapshot_id: admitted?.snapshot_id })
})

it('leaves expiry budget for a later exact cutoff and capture budget for a new point', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  s.advance(minute)
  for (let tick = 0; tick < 16; tick++) {
    await s.tick()
    if ((await s.snapshots()).results[0]?.state === 'complete') break
  }
  const [old] = (await s.snapshots()).results
  expect(old?.state).toBe('complete')

  s.advance(retentionDays * day - minute)
  const expiryOnly = { ...version2, maxDailySteps: 1 }
  await s.tick(expiryOnly)
  expect(await s.scheduler()).toMatchObject({ expiry_work_day: -1, expiry_steps: 0 })
  expect((await s.snapshots()).results).toEqual([old])
  s.advance(minute)
  await Promise.all([s.tick(expiryOnly), s.tick(expiryOnly)])
  expect(await s.scheduler()).toMatchObject({ expiry_work_day: windowDay + retentionDays, expiry_steps: 1 })
  const [expired] = (await s.snapshots()).results
  expect(expired?.state).toMatch(/^(expiring|expired)$/)

  await s.tick({ ...version2, stepsPerTick: 1 })
  expect((await s.snapshots()).results).toEqual([expired, { id: expect.any(String), state: 'pages' }])
  expect(await s.scheduler()).toMatchObject({ capture_format: 2, steps: 1, expiry_steps: 1 })
})

it.each([{ version: 1 }, version2])('skips acquisition of a new capture that cannot finish before UTC rollover with schedule V$version', async (config) => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  s.advance(day - minute + 1)
  await s.tick(config)
  expect((await s.snapshots()).results).toEqual([])
  expect(await s.scheduler()).toMatchObject({ steps: 0, snapshot_id: null })
  s.advance(minute)
  await s.tick({ ...config, stepsPerTick: 1 })
  expect((await s.snapshots()).results).toEqual([{ id: expect.any(String), state: 'pages' }])
})

it('spends the discard step solely from capture allotment when an old active ID is also due', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  await s.tick({ stepsPerTick: 1 })
  const [abandoned] = (await s.snapshots()).results
  expect(abandoned?.state).toBe('pages')
  s.advance(retentionDays * day)
  await s.tick({ ...version2, stepsPerTick: 1 })
  expect(await s.scheduler()).toMatchObject({ steps: 1, expiry_steps: 0 })
  expect((await s.snapshots()).results).toEqual([{ id: abandoned.id, state: expect.stringMatching(/^(expiring|expired)$/) }])
})

it('charges a failed physical attempt once, defers it, and keeps advancing capture', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  for (let tick = 0; tick < 16; tick++) {
    await s.tick()
    if ((await s.snapshots()).results[0]?.state === 'complete') break
  }
  const [due] = (await s.snapshots()).results
  expect(due?.state).toBe('complete')
  await s.f.db.prepare(`CREATE TRIGGER fixture_fail_expiry BEFORE UPDATE OF state ON service_snapshots
    WHEN NEW.state='expiring' BEGIN SELECT RAISE(ABORT,'fixture expiry write failed'); END`).run()
  s.advance(retentionDays * day)
  const config = { ...version2, stepsPerTick: 2, expiryStepsPerTick: 2, maxDailyExpirySteps: 2 }
  await expect(s.tick(config)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  expect(await s.scheduler()).toMatchObject({ steps: 2, expiry_steps: 1 })
  expect(await s.f.db.prepare('SELECT expiry_retry_at FROM service_snapshots WHERE id=?').bind(due.id).first('expiry_retry_at'))
    .toBeGreaterThan(s.context.now())
  await s.tick(config)
  expect(await s.scheduler()).toMatchObject({ steps: 4, expiry_steps: 1 })
})

it('admits a packed capture under a measured budget that cannot fit per-row work', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  const accountRows = 24
  await s.f.db.batch(Array.from({ length: accountRows }, (_, index) => {
    const username = `scheduled${index}`
    const email = `${username}@example.org`
    return s.f.db.prepare(`INSERT INTO accounts
      (id,normalized_email,delivery_email,username,verified_at,capacity_bytes,created_at)
      VALUES (?,?,?,?,?,1000000,?)`).bind(randomId(), email, email, username, windowStart, windowStart)
  }))
  const maxDailySteps = 32
  await s.tick({ maxDailySteps })
  expect((await s.snapshots()).results).toEqual([])
  await s.tick({ ...version2, maxDailySteps })
  expect((await s.snapshots()).results).toEqual([{ id: expect.any(String), state: expect.any(String) }])
  const snapshot = await s.f.db.prepare('SELECT format, rows FROM service_snapshots').first<{ format: number; rows: number }>()
  expect(snapshot?.format).toBe(2)
  expect(snapshot?.rows).toBeGreaterThanOrEqual(accountRows)
})

it('admits a V2 mix at its D1 statement ceiling and rejects heavier expiry at the same total steps', async () => {
  const s = await source()
  await initializeRevocationLedger(s.context)
  await expect(s.tick({ ...version2, stepsPerTick: 9, expiryStepsPerTick: 6 }))
    .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  expect((await s.snapshots()).results).toEqual([])
  await s.tick({ ...version2, stepsPerTick: 10, expiryStepsPerTick: 5 })
  expect((await s.snapshots()).results).toHaveLength(1)
})
