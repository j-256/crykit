import { afterEach, expect, it } from 'vitest'
import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { unstable_splitSqlQuery as splitSqlQuery } from 'wrangler'
import { createServiceContext, type ServiceEnv } from '../context'
import { measuredDatabase } from '../testing/measured-database'
import { createServiceFixture, type ServiceFixture } from '../testing/service-fixture'
import { readCapacitySample } from './measurement'

const start = 1_800_000_000_000
const minute = 60_000
const fixtures: ServiceFixture[] = []
afterEach(async () => { await Promise.all(fixtures.splice(0).map(f => f.dispose())) })

function accountId(index: number) {
  const bytes = Buffer.alloc(16)
  bytes.writeUInt32BE(index)
  return bytes.toString('base64url')
}

async function fixture(storageCapBytes = 2_000_000) {
  const f = await createServiceFixture({ storageCapBytes, databaseTransport: 'binding' })
  fixtures.push(f)
  const measured = measuredDatabase(f.db)
  function sample(at: number) {
    const env = { ...f.env, DB: measured.db } as unknown as ServiceEnv
    return readCapacitySample(createServiceContext(new Request('http://127.0.0.1'), env, { now: () => at, emit() {} }))
  }
  return { db: f.db, sample, measured }
}

function accountRows(db: D1Database, id: string, bytes: number, at = start - minute) {
  return [
    db.prepare('INSERT INTO accounts(id,normalized_email,delivery_email,username,verified_at,capacity_bytes,created_at) VALUES (?,?,?,?,?,1000000,?)')
      .bind(id, id + '@example.invalid', id + '@example.invalid', id, at, at),
    db.prepare('INSERT INTO quota_counters(scope,payload_bytes) VALUES (?,?)').bind(id, bytes),
  ]
}

it('observes the smaller stored production ceiling until the owner raises it independently of the account maximum', async () => {
  const gib = 1024 ** 3, { db, sample } = await fixture(32 * gib)
  await db.prepare("UPDATE service_settings SET project_capacity_bytes=?,max_account_bytes=? WHERE id='service'").bind(2 * gib, 2 * gib).run()
  expect(await sample(start)).toMatchObject({ capacityBytes: 2 * gib, starterCapacityBytes: gib, publicWriteCapacityBytes: 1.5 * gib })
  await db.prepare("UPDATE service_settings SET project_capacity_bytes=? WHERE id='service'").bind(32 * gib).run()
  expect(await sample(start + 5 * minute)).toMatchObject({ capacityBytes: 32 * gib, starterCapacityBytes: 16 * gib, publicWriteCapacityBytes: 24 * gib })
  expect(await db.prepare("SELECT max_account_bytes FROM service_settings WHERE id='service'").first('max_account_bytes')).toBe(2 * gib)
})

it.each([
  { state: 'open', ownerCap: 512 * 1024 ** 2 },
  { state: 'closed', ownerCap: 2 * 1024 ** 3 },
  { state: 'verified', ownerCap: 2 * 1024 ** 3 },
])('updates shared admission without rewriting $state recovery data or owner ceilings', async ({ state, ownerCap }) => {
  const f = await createServiceFixture({ storageCapBytes: 32 * 1024 ** 3, migrationThrough: '0024-capacity-samples.sql' })
  fixtures.push(f)
  await f.db.batch([
    ...accountRows(f.db, accountId(1), 4096),
    f.db.prepare("UPDATE accounts SET storage_tier='starter',capacity_bytes=?").bind(256 * 1024 ** 2),
    f.db.prepare("UPDATE service_settings SET revision=9,max_account_bytes=?,project_capacity_bytes=? WHERE id='service'").bind(2 * 1024 ** 3, ownerCap),
    f.db.prepare('UPDATE recovery_control SET state=? WHERE id=1').bind(state),
  ])
  const saved = () => f.db.prepare(`SELECT c.state,s.revision,s.max_account_bytes,s.project_capacity_bytes,a.storage_tier,a.capacity_bytes,g.accounted_bytes,t.used_bytes
    FROM recovery_control c,service_settings s,accounts a,quota_counters g,starter_storage_usage t WHERE c.id=1 AND s.id='service' AND a.id=? AND g.scope='global' AND t.id=1`).bind(accountId(1)).first()
  const before = await saved()
  expect(before).toMatchObject({ state, revision: 9, project_capacity_bytes: ownerCap, used_bytes: 4096 })
  const policy = () => f.db.prepare('SELECT starter_pool_percent,minimum_free_percent FROM starter_storage_policy').first()
  expect(await policy()).toEqual({ starter_pool_percent: 25, minimum_free_percent: 25 })
  const migration = await readFile('worker/migrations/0025-launch-storage-policy.sql', 'utf8')
  await f.db.batch(splitSqlQuery(migration).map(sql => f.db.prepare(sql)))
  expect(await policy()).toEqual({ starter_pool_percent: 50, minimum_free_percent: 25 })
  expect(await saved()).toEqual(before)
})

it('uses every authoritative charge, the lesser capacity and actual elapsed time before reporting project growth', async () => {
  const { db, sample } = await fixture()
  await db.batch([
    db.prepare("UPDATE service_settings SET project_capacity_bytes=3000000 WHERE id='service'"),
    db.prepare("UPDATE quota_counters SET payload_bytes=101,reserved_metadata=31,metadata_bytes=17 WHERE scope='global'"),
  ])
  const firstAt = start + 2 * minute
  expect(await sample(firstAt)).toEqual({
    sampledAt: firstAt, capacityBytes: 2_000_000, usedBytes: 149, reservedBytes: 31,
    starterCapacityBytes: 1_000_000, starterUsedBytes: 0, publicWriteCapacityBytes: 1_500_000,
    windowStart: null, growthBytes: null, contributors: [], comparedAccounts: 0, contributorsComplete: false,
  })
  await db.batch([
    db.prepare("UPDATE service_settings SET project_capacity_bytes=1000000 WHERE id='service'"),
    db.prepare("UPDATE quota_counters SET payload_bytes=81,reserved_metadata=39,metadata_bytes=18 WHERE scope='global'"),
  ])
  const early = await sample(start + 5 * minute)
  expect(early).toMatchObject({ capacityBytes: 1_000_000, usedBytes: 138, windowStart: null, growthBytes: null })
  expect(await sample(start + 11 * minute)).toMatchObject({
    sampledAt: start + 11 * minute, usedBytes: 138, reservedBytes: 39, growthBytes: -11, windowStart: firstAt,
    contributorsComplete: true, comparedAccounts: 0, contributors: [],
  })
})

it('observes actual starter ownership and the integer policy ceiling when existing usage exceeds a lowered pool', async () => {
  const { db, sample } = await fixture(1007)
  const starter = accountId(1), established = accountId(2)
  await db.batch([
    ...accountRows(db, starter, 100), ...accountRows(db, established, 50_000),
    db.prepare('UPDATE quota_counters SET metadata_bytes=11,reserved_metadata=6 WHERE scope=?').bind(starter),
    db.prepare("UPDATE accounts SET storage_tier='starter' WHERE id=?").bind(starter),
  ])
  expect(await sample(start)).toMatchObject({ capacityBytes: 1007, starterCapacityBytes: 503, starterUsedBytes: 117, publicWriteCapacityBytes: 755 })
  await db.prepare("UPDATE service_settings SET project_capacity_bytes=1003 WHERE id='service'").run()
  expect(await sample(start + 5 * minute)).toMatchObject({ capacityBytes: 1003, starterCapacityBytes: 501, starterUsedBytes: 117, publicWriteCapacityBytes: 752 })
  await db.prepare("UPDATE service_settings SET project_capacity_bytes=1 WHERE id='service'").run()
  expect(await sample(start + 10 * minute)).toMatchObject({ capacityBytes: 1, starterCapacityBytes: 0, starterUsedBytes: 117, publicWriteCapacityBytes: 0 })
  await db.prepare("UPDATE accounts SET storage_tier='established' WHERE id=?").bind(starter).run()
  expect(await sample(start + 15 * minute)).toMatchObject({ starterCapacityBytes: 0, starterUsedBytes: 0 })
  await db.batch([
    db.prepare('DROP VIEW starter_storage_policy'),
    db.prepare('CREATE VIEW starter_storage_policy AS SELECT 25 starter_pool_percent,40 minimum_free_percent'),
    db.prepare("UPDATE service_settings SET project_capacity_bytes=1003 WHERE id='service'"),
  ])
  expect(await sample(start + 20 * minute)).toMatchObject({ capacityBytes: 1003, starterCapacityBytes: 250, publicWriteCapacityBytes: 601 })
  await db.prepare('DELETE FROM starter_storage_usage WHERE id=1').run()
  await expect(sample(start + 25 * minute)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
})

it('ranks live accounts by their net charge change, including new scopes with proven zero baselines', async () => {
  const { db, sample } = await fixture()
  const [large, smaller, shrinking, metadata, newcomer, deleting, gone] = Array.from({ length: 7 }, (_, i) => accountId(i + 1))
  await db.batch([
    ...accountRows(db, large, 10_000), ...accountRows(db, smaller, 20), ...accountRows(db, shrinking, 100),
    ...accountRows(db, metadata, 10), ...accountRows(db, deleting, 0), ...accountRows(db, gone, 0),
  ])
  await sample(start)
  await db.batch([
    db.prepare('UPDATE quota_counters SET payload_bytes=payload_bytes+1 WHERE scope=?').bind(large),
    db.prepare('UPDATE quota_counters SET payload_bytes=payload_bytes+80 WHERE scope=?').bind(smaller),
    db.prepare('UPDATE quota_counters SET payload_bytes=0,reserved_metadata=85 WHERE scope=?').bind(shrinking),
    db.prepare('UPDATE quota_counters SET reserved_metadata=41,metadata_bytes=35 WHERE scope=?').bind(metadata),
    ...accountRows(db, newcomer, 90, start + minute),
    db.prepare('UPDATE quota_counters SET payload_bytes=1000 WHERE scope IN (?,?)').bind(deleting, gone),
    db.prepare("UPDATE accounts SET access='deleting' WHERE id=?").bind(deleting),
    db.prepare('DELETE FROM accounts WHERE id=?').bind(gone),
  ])
  expect(await sample(start + 5 * minute)).toMatchObject({
    windowStart: start, comparedAccounts: 5, contributorsComplete: true, contributors: [
      { accountId: newcomer, growthBytes: 90 }, { accountId: smaller, growthBytes: 80 }, { accountId: metadata, growthBytes: 76 },
    ],
  })
})

it('rotates bounded pages past a busy prefix and never attributes unobserved prior bytes to new growth', async () => {
  const { db, sample } = await fixture()
  const ids = Array.from({ length: 260 }, (_, i) => accountId(i + 1)).sort()
  for (let offset = 0; offset < ids.length; offset += 40) {
    await db.batch(ids.slice(offset, offset + 40).flatMap(id => accountRows(db, id, 100)))
  }
  await sample(start)
  const tick = start + 5 * minute
  const contested = await Promise.all([sample(tick), sample(tick)])
  expect(contested.filter(value => value !== null)).toHaveLength(1)
  expect(contested.find(value => value !== null)).toMatchObject({ comparedAccounts: 128, contributorsComplete: false, contributors: [] })
  // Appending accounts during a sweep must not move its end or delay the next pass
  await db.batch(accountRows(db, Buffer.alloc(16, 255).toString('base64url'), 50, tick))
  await sample(start + 10 * minute)
  await db.batch([0, 128, 256].map((index, i) =>
    db.prepare('UPDATE quota_counters SET payload_bytes=payload_bytes+? WHERE scope=?').bind(i + 1, ids[index])))
  for (const [minutes, index, count] of [[60, 0, 128], [65, 128, 128], [70, 256, 4]]) {
    expect(await sample(start + minutes * minute)).toMatchObject({
      windowStart: start + (minutes - 60) * minute, comparedAccounts: count, contributorsComplete: false,
      contributors: [{ accountId: ids[index], growthBytes: index / 128 + 1 }],
    })
  }
})

it('keeps scheduled D1 reads, writes and retained history bounded across a larger account population', async () => {
  const { db, sample, measured } = await fixture()
  const accounts = 4096
  await db.batch([
    db.prepare(`WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<?),
      identities AS (SELECT printf('%021dA',n) AS id FROM sequence)
      INSERT INTO accounts(id,normalized_email,delivery_email,username,verified_at,capacity_bytes,created_at)
      SELECT id,id||'@example.invalid',id||'@example.invalid',id,0,1000000,0 FROM identities`).bind(accounts),
    db.prepare('INSERT INTO quota_counters(scope,payload_bytes) SELECT id,10 FROM accounts'),
  ])
  const peak = { rowsRead: 0, rowsWritten: 0 }
  for (let tick = 0; tick < 16; tick++) {
    measured.reset()
    const result = await sample(start + tick * 5 * minute)
    expect(result?.contributorsComplete).toBe(false)
    expect(measured.values.queries).toBe(3)
    peak.rowsRead = Math.max(peak.rowsRead, measured.values.rowsRead)
    peak.rowsWritten = Math.max(peak.rowsWritten, measured.values.rowsWritten)
  }
  expect(peak.rowsRead).toBeLessThan(1600)
  expect(peak.rowsWritten).toBeLessThanOrEqual(2)
  expect(await db.prepare('SELECT COUNT(*) FROM capacity_samples').first('COUNT(*)')).toBe(13)
  if (process.env.CRYKIT_CAPACITY_MEASUREMENTS === '1') console.info({ accounts, ...peak })
})

it('withholds attribution across an account replacement and rejects corrupt accounting', async () => {
  const { db, sample } = await fixture()
  const id = accountId(12)
  await db.batch(accountRows(db, id, 10))
  await sample(start)
  await db.batch([
    db.prepare('UPDATE accounts SET created_at=? WHERE id=?').bind(start + minute, id),
    db.prepare('UPDATE quota_counters SET payload_bytes=500 WHERE scope=?').bind(id),
  ])
  expect(await sample(start + 5 * minute)).toMatchObject({ comparedAccounts: 0, contributorsComplete: false, contributors: [] })
  await db.prepare("UPDATE quota_counters SET payload_bytes=0.25 WHERE scope='global'").run()
  await expect(sample(start + 10 * minute)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  expect(await db.prepare('SELECT MAX(sampled_at) AS latest FROM capacity_samples').first('latest')).toBe(start + 5 * minute)
  await db.prepare("DELETE FROM quota_counters WHERE scope='global'").run()
  await expect(sample(start + 15 * minute)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
})

it('discards obsolete observations after restore or long gaps and suppresses closed or out-of-order delivery', async () => {
  const { db, sample } = await fixture()
  const id = accountId(1)
  await db.batch(accountRows(db, id, 1))
  await sample(start)
  await db.prepare("UPDATE recovery_control SET state='closed' WHERE id=1").run()
  expect(await sample(start + 5 * minute)).toBeNull()
  await db.prepare("UPDATE recovery_control SET state='restoring',generation='replacement' WHERE id=1").run()
  expect(await sample(start + 10 * minute)).toBeNull()
  await db.prepare("UPDATE recovery_control SET state='verified' WHERE id=1").run()
  expect(await sample(start + 15 * minute)).toBeNull()
  await db.prepare("UPDATE recovery_control SET state='open' WHERE id=1").run()
  expect(await sample(start + 20 * minute)).toMatchObject({ windowStart: null, growthBytes: null, contributors: [] })
  expect(await sample(start + 10 * minute)).toBeNull()
  await db.prepare('UPDATE quota_counters SET payload_bytes=51 WHERE scope=?').bind(id).run()
  expect(await sample(start + 25 * minute)).toMatchObject({ windowStart: start + 20 * minute, contributors: [{ accountId: id, growthBytes: 50 }] })

  const afterOutage = start + 90 * minute
  expect(await sample(afterOutage)).toMatchObject({ sampledAt: afterOutage, windowStart: null, growthBytes: null, contributors: [] })
  expect(await db.prepare('SELECT COUNT(*) AS count FROM capacity_samples').first('count')).toBe(1)
})
