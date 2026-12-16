import { afterEach, expect, it, vi } from 'vitest'
import { createServiceFixture, type ServiceFixture } from '../testing/service-fixture'
import { claimLaunchAlert, launchPressure, launchSampleSchema } from '../alerts/launch'
import { monitorLaunch, readLaunch } from './monitor'
import { runScheduled } from '../index'
import { adminLimits } from '../../src/account/admin-protocol'

const now = 1_800_000_000_000
let f: ServiceFixture
afterEach(async () => { await f?.dispose() })
async function setup() {
  f = await createServiceFixture({ now })
  return { DB: f.db, STORAGE_CAP_BYTES: String(2 ** 31), BACKUP_V2_DAILY_STEPS: '16800',
    SERVICE_BACKUP_POLICY: JSON.stringify({ version: 1, maxRows: 75000, maxBytes: 33554432, maxRowBytes: 1900000,
      maxEdges: 100000, maxWork: 175000, maxTemporaryBytes: 268435456, maxStatements: 100 }),
    ALERTS: { observeLaunch: vi.fn() } }
}

it('counts indexed signup windows, excludes future starts, and bounds the exposed counts', async () => {
  const env = await setup()
  await f.db.batch([now, now + 1, now - 15 * 60_000].map((at, i) => f.db.prepare(
    'INSERT INTO pending_registrations(id,account_id,normalized_email,delivery_email,username,expires_at,created_at) VALUES (?1,?1,?1,?1,?1,?2,?3)',
  ).bind('private-' + i, now + 60_000, at)))
  await f.db.prepare(`INSERT INTO accounts(id,normalized_email,delivery_email,username,verified_at,capacity_bytes,created_at)
    SELECT value,value,value,value,?,1024,? FROM json_each(?)`).bind(now, now, JSON.stringify(Array.from({length: 105}, (_, i) => 'private-' + i))).run()
  const { sample } = await readLaunch(env, now)
  expect(sample).toMatchObject({ starts: 1, activations: 100, overdueAudit: false })
  expect(JSON.stringify(sample)).not.toContain('private-')
  expect(launchPressure(sample).signup).toBe(2)
  await f.db.prepare("UPDATE recovery_control SET state='closed'").run()
  await expect(readLaunch(env, now)).rejects.toThrow('LAUNCH_MEASUREMENT_UNAVAILABLE')
})

it('accounts for current reservations only once and forecasts the packed daily scheduler independently of storage', async () => {
  const env = await setup()
  await f.db.prepare("INSERT INTO service_snapshots(id,source_generation,state,created_at,ledger,secrets,rows,bytes,reserve) SELECT 'a',generation,'complete',?,'{}','{}',1,1,9000 FROM recovery_control").bind(now).run()
  await f.db.prepare("UPDATE quota_counters SET reserved_metadata=9000 WHERE scope='global'").run()
  await f.db.prepare("UPDATE recovery_source_stats SET rows=0,bytes=0,max_row_bytes=0").run()
  await f.db.prepare("UPDATE recovery_source_stats SET rows=5161,bytes=5161 WHERE name='upload_chunks'").run()
  await f.db.prepare("UPDATE recovery_source_stats SET rows=59407,bytes=18910152 WHERE name='accounts'").run()
  const { sample, usedBytes } = await readLaunch(env, now)
  expect(sample.capture.temporaryBytes.used).toBe(146558886)
  expect(sample.capture.dailySteps.used).toBe(12544)
  expect(sample.projectedStorage.used).toBe(usedBytes - 9000 + 30 * 146558886)
  expect(launchPressure(sample)).toEqual({ signup: 0, capture: 1, storage: 2, audit: 0 })
  expect(launchSampleSchema.safeParse({ ...sample, private: 'reject' }).success).toBe(false)
  const first = claimLaunchAlert(undefined, sample, now)!
  expect(first.notices).toEqual(['capture warning', 'storage critical'])
  expect(claimLaunchAlert(first.state, sample, now + 1)).toBeNull()
  const surge = claimLaunchAlert(first.state, { ...sample, sampledAt: now + 1, starts: 10 }, now + 1)!
  expect(surge.notices).toEqual(['signup warning'])
  expect(claimLaunchAlert(surge.state, { ...sample, sampledAt: now + 2, starts: 25 }, now + 2)?.notices).toEqual(['signup critical'])
  expect(() => claimLaunchAlert({version: 2}, sample, now)).toThrow()
})

it('expires all four audit streams on a scheduled tick and preserves the exact retention boundary', async () => {
  const env = await setup()
  const cutoff = now - adminLimits.retentionMs
  const fields = [
    ['admin_audit', "INSERT INTO admin_audit(id,actor_id,action,target_kind,target_id,outcome,request_id,created_at) VALUES (?1,'actor','session.login','operator','actor','complete',?1,?2)"],
    ['admin_security_audit', "INSERT INTO admin_security_audit(id,actor_id,action,target_id,request_id,created_at) VALUES (?1,'actor','action-confirmation','actor',?1,?2)"],
    ['service_audit', "INSERT INTO service_audit(id,job_id,stage,created_at) VALUES (?1,'job','cleanup',?2)"],
    ['email_audit', "INSERT INTO email_audit(id,job_id,stage,attempt,created_at) VALUES (?1,'job','queued',0,?2)"],
  ]
  await f.db.prepare("INSERT INTO email_jobs(id,request_digest,request_id,state,delivery,next_attempt_at,expires_at,created_at,updated_at) VALUES ('job','digest','request','complete','accepted',0,0,?,?)").bind(now, now).run()
  await f.db.batch(fields.flatMap(([, sql]) => [cutoff, cutoff - 1, cutoff - 3600000].map(at => f.db.prepare(sql).bind(String(at), at))))
  const day = Math.floor(now / 86400000)
  await f.db.prepare('INSERT INTO email_attempt_days(day,attempts) VALUES (?,4),(?,3)').bind(day - 31, day - 30).run()
  expect((await readLaunch(env, now)).sample.overdueSummary).toBe(true)
  expect((await readLaunch(env, now)).sample.overdueAudit).toBe(true)
  const limiter = { limit: async () => ({ success: true }) }
  await runScheduled({ ...f.env, OBJECTS: f.objects as unknown as R2Bucket,
    LEDGER_BACKUPS: f.backups as unknown as R2Bucket, REVOCATION_LEDGER: f.revocations as unknown as R2Bucket,
    CLOUD_NETWORK_LIMITER: limiter, CLOUD_ACCOUNT_LIMITER: limiter, CLOUD_LOCATION_LIMITER: limiter, CLOUD_AUTH_LIMITER: limiter }, { now: () => now, emit() {} })
  for (const [table] of fields) {
    expect((await f.db.prepare('SELECT created_at FROM ' + table + ' WHERE created_at<=?').bind(cutoff).all()).results, table).toEqual([{ created_at: cutoff }])
  }
  expect((await f.db.prepare('SELECT day,attempts FROM email_attempt_days').all()).results).toEqual([{ day: day - 30, attempts: 3 }])
  expect((await readLaunch(env, now)).sample).toMatchObject({ overdueAudit: false, overdueSummary: false })
})

it('requires a dispatch receipt and drops provider error details', async () => {
  const env = await setup()
  const failure = vi.spyOn(console, 'error').mockImplementation(() => {})
  const success = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    env.ALERTS.observeLaunch.mockResolvedValueOnce({ status: 'grouped' }).mockResolvedValueOnce({ status: 'disabled' })
      .mockRejectedValueOnce(new Error('private-provider-detail'))
    await monitorLaunch(env)
    expect(JSON.parse(success.mock.calls[0][0])).toMatchObject({ status: 'grouped', elapsedMs: expect.any(Number) })
    await expect(monitorLaunch(env)).rejects.toThrow('LAUNCH_CHECK_FAILED')
    await expect(monitorLaunch(env)).rejects.toThrow('LAUNCH_CHECK_FAILED')
    expect(JSON.parse(failure.mock.calls[0][0])).toMatchObject({ stage: 'owner-alert', requestId: expect.any(String) })
    expect(JSON.stringify(failure.mock.calls)).not.toContain('private-provider-detail')
  } finally {
    failure.mockRestore()
    success.mockRestore()
  }
})
