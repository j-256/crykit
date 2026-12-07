import { afterEach, expect, it } from 'vitest'
import { streamOverheadBytes } from '../../src/account/protocol'
import { randomId } from '../auth/identity'
import { createServiceContext, type ServiceContext } from '../context'
import { digest } from '../sync/storage'
import { command, customer, measuredDatabase, post, prepared } from '../sync/testing'
import { createServiceFixture, type ServiceFixture } from '../testing/service-fixture'
import { initializeRevocationLedger } from './ledger'
import { encodeBytes, jsonBytes, recoverySecretNames, sealRecovery, secretIdentity } from './recovery-codec'
import { recoveryTables } from './recovery-projection'
import { closeServiceForRecovery, promoteServiceRestore, restoreServiceSnapshot } from './service-restore'
import { captureServiceSnapshot, readSnapshotManifest, type SnapshotItem } from './service-backup'

const fixtures: ServiceFixture[] = []
const testRows = 48
const ledgerHead = { version: 1, sequence: 0, digest: null }
const retentionMs = 30 * 24 * 60 * 60 * 1000
const policy = JSON.stringify({ version: 1, maxRows: 10_000, maxBytes: 8 * 1024 * 1024, maxEdges: 10_000,
  maxWork: 20_000, maxTemporaryBytes: 64 * 1024 * 1024, maxStatements: 100, maxRowBytes: 1_900_000 })
afterEach(async () => { await Promise.all(fixtures.splice(0).map((fixture) => fixture.dispose())) })

function fixtureContext(fixture: ServiceFixture, now = Date.now()) {
  return createServiceContext(new Request('http://127.0.0.1'), fixture.env as unknown as ServiceContext['env'], { now: () => now, emit() {} })
}

async function stage(rows: number, phase: 'assemble' | 'install' | 'download', items: number = 0) {
  const fixture = await createServiceFixture()
  fixtures.push(fixture)
  const context = fixtureContext(fixture)
  const snapshotId = randomId(), entries = []
  for (let ordinal = 0; ordinal < items; ordinal++) {
    const bytes = crypto.getRandomValues(new Uint8Array(streamOverheadBytes + ordinal + 1))
    const object = await store(fixture, bytes)
    const item = { kind: 'cipher', sourceKey: `sync/${randomId()}`, accountId: randomId(), object } satisfies SnapshotItem
    entries.push({ item, bytes })
  }
  const last = items ? await store(fixture, await sealRecovery(jsonBytes({ start: 0, items: entries.map(({ item }) => item), previous: null }), `${snapshotId}:index-v2:${items - 1}`, context)) : null
  const ciphertext = await sealRecovery(jsonBytes({ version: 2, snapshotId, sourceGeneration: randomId(), createdAt: context.now(), rows,
    bytes: 32_768, items, last, ledger: ledgerHead, secrets: await secretIdentity(context) }), `${snapshotId}:manifest`, context)
  await fixture.backups.put(`service-snapshots/v1/${snapshotId}`, JSON.stringify(await store(fixture, ciphertext)))
  await closeServiceForRecovery(context)
  const cursor = phase === 'download' ? items - 1 : phase === 'install' ? recoveryTables.indexOf('service_audit') : 0
  const ledger = phase === 'download' ? last : ledgerHead
  await fixture.db.prepare("UPDATE recovery_control SET state='restoring',snapshot_id=?,phase=?,cursor=?,ledger=?,code=? WHERE id=1")
    .bind(snapshotId, phase, cursor, JSON.stringify(ledger), phase === 'download' ? JSON.stringify(ledgerHead) : null).run()
  const meter = measuredDatabase(fixture.db)
  return { fixture, snapshotId, entries, meter, context: { ...context, env: { ...context.env, DB: meter.db } } }
}

async function store(fixture: ServiceFixture, bytes: Uint8Array) {
  const key = `recovery/${randomId()}`
  await fixture.backups.put(key, bytes)
  return { key, size: bytes.length, digest: await digest(bytes) }
}

function sourceRows() {
  return Array.from({ length: testRows }, (_, i) => ({ row: 3 * (i + 1), tuple: [`audit-${i}`, `job-${i}`, 'recovered', null, i] }))
}

it('assembles multiple byte-exact split V2 rows in a bounded staging step', async () => {
  const { fixture, snapshotId, meter, context } = await stage(testRows, 'assemble')
  const source = sourceRows()
  await fixture.db.batch(source.flatMap(({ row, tuple }) => {
    const bytes = jsonBytes(tuple)
    return [0, 9].map((offset) => fixture.db.prepare("INSERT INTO recovery_fragments(table_name,source_rowid,offset,total,body) VALUES ('service_audit',?,?,?,?)")
      .bind(row, offset, bytes.length, encodeBytes(bytes.subarray(offset, offset === 0 ? 9 : bytes.length))))
  }))

  await restoreServiceSnapshot(context, snapshotId)

  const imported = await fixture.db.prepare('SELECT source_rowid,body FROM recovery_import_rows ORDER BY source_rowid').all<{ source_rowid: number; body: string }>()
  expect(imported.results.length).toBeGreaterThanOrEqual(16)
  expect(imported.results.length).toBeLessThan(testRows)
  expect(imported.results.map(({ source_rowid, body }) => [source_rowid, JSON.parse(body)])).toEqual(source.slice(0, imported.results.length).map(({ row, tuple }) => [row, tuple]))
  expect(await fixture.db.prepare('SELECT cursor FROM recovery_control').first('cursor')).toBe(imported.results.length)
  expect(meter.values.maxBatchStatements).toBeLessThanOrEqual(100)
})

it('keeps the entire V2 assembly batch staged when a later tuple has a gap', async () => {
  const { fixture, snapshotId, context } = await stage(2, 'assemble')
  const valid = jsonBytes(sourceRows()[0].tuple)
  const insert = fixture.db.prepare("INSERT INTO recovery_fragments(table_name,source_rowid,offset,total,body) VALUES ('service_audit',?,?,?,?)")
  await fixture.db.batch([
    insert.bind(1, 0, valid.length, encodeBytes(valid)),
    insert.bind(2, 1, valid.length, encodeBytes(valid.subarray(1))),
  ])

  await expect(restoreServiceSnapshot(context, snapshotId)).rejects.toMatchObject({ code: 'INTEGRITY_FAILED' })
  expect(await fixture.db.prepare('SELECT COUNT(*) n FROM recovery_import_rows').first('n')).toBe(0)
  expect(await fixture.db.prepare('SELECT COUNT(*) n FROM recovery_fragments').first('n')).toBe(2)
  expect(await fixture.db.prepare('SELECT state,cursor FROM recovery_control').first()).toEqual({ state: 'restoring', cursor: 0 })
})

it('installs several V2 rows atomically under the exact source-row cursor', async () => {
  const { fixture, snapshotId, meter, context } = await stage(testRows, 'install')
  const source = sourceRows()
  await fixture.db.batch(source.map(({ row, tuple }) => fixture.db.prepare("INSERT INTO recovery_import_rows(table_name,source_rowid,body) VALUES ('service_audit',?,?)")
    .bind(row, JSON.stringify(tuple))))

  await restoreServiceSnapshot(context, snapshotId)

  const installed = (await fixture.db.prepare('SELECT id,created_at FROM service_audit ORDER BY created_at').all()).results
  expect(installed.length).toBeGreaterThanOrEqual(16)
  expect(installed.length).toBeLessThan(testRows)
  expect(installed).toEqual(source.slice(0, installed.length).map(({ tuple }) => ({ id: tuple[0], created_at: tuple[4] })))
  expect(await fixture.db.prepare('SELECT code FROM recovery_control').first('code')).toBe(String(source[installed.length - 1].row))
  expect(meter.values.maxBatchStatements).toBeLessThanOrEqual(100)
  expect((await fixture.request('/api/v1/service').then((response) => response.json()))).toMatchObject({ accountsAvailable: false })
})

it('rejects stale same-table V2 install attempts even when all rows are revoked', async () => {
  const { fixture, snapshotId, context } = await stage(1, 'install')
  const accountId = randomId()
  await fixture.db.batch([
    fixture.db.prepare('UPDATE recovery_control SET cursor=? WHERE id=1').bind(recoveryTables.indexOf('accounts')),
    fixture.db.prepare("INSERT INTO recovery_import_rows(table_name,source_rowid,body) VALUES ('accounts',1,?)")
      .bind(JSON.stringify([accountId, 'revoked@example.org', 'revoked@example.org', 'revoked', 0, 'active', 0, 1024, 0, 0, 0])),
    fixture.db.prepare('INSERT INTO recovery_ledger_events(intent_id,event) VALUES (?,?)')
      .bind(randomId(), JSON.stringify({ kind: 'account-deleted', accountId })),
  ])

  let release!: () => void, entered!: () => void
  const paused = new Promise<void>((resolve) => { entered = resolve })
  const proceed = new Promise<void>((resolve) => { release = resolve })
  const database = context.env.DB!
  const delay = new Proxy(database, { get(target, key) {
    if (key === 'batch') return async (...args: Parameters<typeof database.batch>) => {
      entered()
      await proceed
      return target.batch(...args)
    }
    return Reflect.get(target, key)
  } })
  const previous = restoreServiceSnapshot({ ...context, env: { ...context.env, DB: delay } }, snapshotId)
  try {
    await Promise.race([previous, paused])
    await restoreServiceSnapshot(context, snapshotId)
    expect(await fixture.db.prepare('SELECT cursor,code FROM recovery_control').first()).toEqual({ cursor: recoveryTables.indexOf('accounts'), code: '1' })
  } finally { release() }
  await expect(previous).rejects.toThrow()
  expect(await fixture.db.prepare('SELECT COUNT(*) n FROM accounts').first('n')).toBe(0)
})

it('restores a staged legacy account as established and retains explicit standard and starter authority', async () => {
  const { fixture, snapshotId, context } = await stage(5, 'install')
  const legacy = ['legacy', 'legacy@example.org', 'legacy@example.org', 'legacy', 0, 'read-only', 4, 10_000, 0, 1, 0]
  const starter = ['starter', 'starter@example.org', 'starter@example.org', 'starter', 0, 'active', 2, 900_000, 0, 1, 0, 'starter']
  const standard = ['standard', 'standard@example.org', 'standard@example.org', 'standard', 0, 'active', 3, 10_000, 0, 1, 0, 'standard', 12345]
  const stageAccount = fixture.db.prepare("INSERT INTO recovery_import_rows(table_name,source_rowid,body) VALUES ('accounts',?,?)")
  const stageSequence = fixture.db.prepare("INSERT INTO recovery_import_rows(table_name,source_rowid,body) VALUES ('account_sequences',?,?)")
  await fixture.db.batch([
    fixture.db.prepare('UPDATE recovery_control SET cursor=? WHERE id=1').bind(recoveryTables.indexOf('accounts')),
    stageAccount.bind(1, JSON.stringify(legacy)),
    stageAccount.bind(2, JSON.stringify(starter)),
    stageAccount.bind(3, JSON.stringify(standard)),
    stageSequence.bind(1, JSON.stringify(['starter', 1, 1])),
    stageSequence.bind(2, JSON.stringify(['standard', 9, 4])),
  ])
  await restoreServiceSnapshot(context, snapshotId)
  expect((await fixture.db.prepare('SELECT id,storage_tier,first_published_at,capacity_bytes,access,revision FROM accounts ORDER BY id').all()).results).toEqual([
    { id: 'legacy', storage_tier: 'established', first_published_at: null, capacity_bytes: 10_000, access: 'read-only', revision: 4 },
    { id: 'standard', storage_tier: 'standard', first_published_at: 12345, capacity_bytes: 10_000, access: 'active', revision: 3 },
    { id: 'starter', storage_tier: 'starter', first_published_at: null, capacity_bytes: 900_000, access: 'active', revision: 2 },
  ])
  await fixture.db.prepare('UPDATE recovery_control SET cursor=?,code=NULL WHERE id=1').bind(recoveryTables.indexOf('account_sequences')).run()
  await restoreServiceSnapshot(context, snapshotId)
  const used = (accountId: string) => fixture.db.prepare('SELECT accounted_bytes FROM quota_counters WHERE scope=?').bind(accountId).first<number>('accounted_bytes')
  const pool = () => fixture.db.prepare('SELECT used_bytes FROM starter_storage_usage WHERE id=1').first<number>('used_bytes')
  const starterBytes = await used('starter')
  expect(starterBytes).toBeGreaterThan(0)
  expect(await used('standard')).toBeGreaterThan(0)
  expect(await pool()).toBe(starterBytes)
  await fixture.db.prepare("UPDATE accounts SET storage_tier='established' WHERE id='standard'").run()
  expect(await pool()).toBe(starterBytes)
})

it('replays an interrupted V2 index group, retaining only the exact verified ciphertext copies', async () => {
  const { fixture, snapshotId, entries, context } = await stage(0, 'download', 2)
  const interrupted = { ...context, checkpoint(name: string) { if (name === 'restore.item.verified') throw new Error('before group commit') } }

  await expect(restoreServiceSnapshot(interrupted, snapshotId)).rejects.toThrow('before group commit')
  expect(await fixture.db.prepare('SELECT cursor FROM recovery_control').first('cursor')).toBe(1)
  await restoreServiceSnapshot(context, snapshotId)

  const mapped = await fixture.db.prepare('SELECT m.original,o.object_key FROM recovery_object_map m JOIN service_backup_objects o ON m.object_id=o.id WHERE o.state=\'ready\'').all<{ original: string; object_key: string }>()
  expect(mapped.results).toHaveLength(entries.length)
  for (const { item, bytes } of entries) {
    const target = mapped.results.find(({ original }) => original === item.sourceKey)!
    expect(new Uint8Array(await (await fixture.objects.get(target.object_key))!.arrayBuffer())).toEqual(bytes)
  }
  expect(await fixture.db.prepare('SELECT cursor,ledger FROM recovery_control').first()).toEqual({ cursor: -1, ledger: 'null' })
  await restoreServiceSnapshot(context, snapshotId)
  expect(await fixture.db.prepare('SELECT phase,cursor,code FROM recovery_control').first()).toEqual({ phase: 'assemble', cursor: 0, code: null })
})

it('rejects a damaged V2 cipher for a revoked account before advancing the group', async () => {
  const { fixture, snapshotId, entries, context } = await stage(0, 'download', 2)
  expect(await readSnapshotManifest(context, snapshotId)).toMatchObject({ version: 2 })
  const { item, bytes } = entries[0]
  const damaged = bytes.slice()
  damaged[0] ^= 1
  await fixture.backups.put(item.object.key, damaged)
  await fixture.db.prepare('INSERT INTO recovery_ledger_events(intent_id,event) VALUES (?,?)').bind(randomId(), JSON.stringify({ kind: 'account-deleted', accountId: item.accountId })).run()

  await expect(restoreServiceSnapshot(context, snapshotId)).rejects.toMatchObject({ code: 'INTEGRITY_FAILED' })
  expect(await fixture.db.prepare('SELECT cursor,state FROM recovery_control').first()).toEqual({ cursor: 1, state: 'restoring' })
  expect(await fixture.db.prepare('SELECT COUNT(*) n FROM recovery_object_map').first('n')).toBe(0)
})

it('restores an exact V2 capture with spanning UTF-8 tuples and a mixed index chain while closed', async () => {
  const now = Date.now(), source = await createServiceFixture({ now, recoveryPolicy: policy })
  fixtures.push(source)
  const original = fixtureContext(source, now), owner = await customer(source), upload = await prepared(source, owner)
  expect((await post(source, 'sync/commits', command([upload.descriptor]), owner.headers)).status).toBe(200)
  const audit = sourceRows().map(({ tuple }, i) => ({ id: String(tuple[0]), code: `row ${i} ${'\u00e9'.repeat(6_500)}` }))
  await source.db.batch(audit.map(({ id, code }) => source.db.prepare("INSERT INTO service_audit(id,job_id,stage,code,created_at) VALUES (?,'restore-fixture','captured',?,0)").bind(id, code)))
  await initializeRevocationLedger(original)
  const snapshotId = randomId()
  for (let call = 0; call < 100; call++) {
    const receipt = await captureServiceSnapshot(original, snapshotId, 2)
    expect(receipt.state).not.toBe('waiting')
    if (receipt.state === 'complete') break
  }
  expect(await source.db.prepare('SELECT state FROM service_snapshots WHERE id=?').bind(snapshotId).first('state')).toBe('complete')
  const manifest = await readSnapshotManifest(original, snapshotId)
  expect(manifest.version).toBe(2)
  expect(manifest.items).toBeGreaterThan(16)

  const target = await createServiceFixture({ now, recoverySecrets: Object.fromEntries(recoverySecretNames.map((name) => [name, source.env[name]])) })
  fixtures.push(target)
  const meter = measuredDatabase(target.db), base = fixtureContext(target, now)
  const staged = { ...base, env: { ...base.env, DB: meter.db, LEDGER_BACKUPS: source.env.LEDGER_BACKUPS, REVOCATION_LEDGER: source.env.REVOCATION_LEDGER } } as ServiceContext
  await closeServiceForRecovery(staged)
  const downloads = []
  for (let call = 0; call < 100; call++) {
    const state = (await target.db.prepare('SELECT state,phase,cursor FROM recovery_control').first<{ state: string; phase: string; cursor: number }>())!
    if (state.state === 'verified') break
    if (state.phase === 'download' && state.cursor >= 0) downloads.push(state.cursor)
    await restoreServiceSnapshot(staged, snapshotId)
  }
  expect(await target.db.prepare('SELECT state FROM recovery_control').first('state')).toBe('verified')
  expect(await target.db.prepare('SELECT storage_tier,first_published_at FROM accounts WHERE id=?').bind(owner.accountId).first()).toEqual({ storage_tier: 'starter', first_published_at: now })
  expect(await target.db.prepare('SELECT used_bytes FROM starter_storage_usage WHERE id=1').first('used_bytes')).toBe(
    await target.db.prepare('SELECT payload_bytes+reserved_metadata+metadata_bytes bytes FROM quota_counters WHERE scope=?').bind(owner.accountId).first('bytes'),
  )
  expect(downloads).toHaveLength(Math.ceil(manifest.items / 16))
  expect(downloads[0]).toBe(manifest.items - 1)
  const restored = await target.db.prepare("SELECT id,code FROM service_audit WHERE job_id='restore-fixture' ORDER BY id").all()
  expect(restored.results).toEqual(audit.toSorted((a, b) => a.id < b.id ? -1 : 1))
  const key = (await target.db.prepare("SELECT object_key FROM upload_chunks WHERE state='ready'").first<string>('object_key'))!
  expect(new Uint8Array(await (await target.objects.get(key))!.arrayBuffer())).toEqual(new Uint8Array(upload.bytes))
  expect(meter.values.maxBatchStatements).toBeLessThanOrEqual(100)
  expect((await target.request('/api/v1/service').then((response) => response.json()))).toMatchObject({ accountsAvailable: false })
  await expect(restoreServiceSnapshot({ ...staged, now: () => now + retentionMs }, snapshotId)).rejects.toMatchObject({ code: 'NOT_FOUND' })

  await closeServiceForRecovery(original)
  const cutoff = now + retentionMs
  let clockChecks = 0
  await expect(promoteServiceRestore({ ...staged, now: () => (++clockChecks === 1 ? cutoff - 1 : cutoff) }, original))
    .rejects.toMatchObject({ code: 'NOT_FOUND' })
  const quotaBefore = await target.db.prepare("SELECT reserved_metadata FROM quota_counters WHERE scope='global'")
    .first('reserved_metadata')
  const delayed = new Proxy(meter.db, {
    get(db, method) {
      if (method === 'batch') return async (statements: Parameters<typeof db.batch>[0]) => {
        await new Promise(resolve => setTimeout(resolve, 350))
        return db.batch(statements)
      }
      const value = Reflect.get(db, method)
      return typeof value === 'function' ? value.bind(db) : value
    },
  })
  await expect(promoteServiceRestore({
    ...staged, now: () => cutoff - 250, env: { ...staged.env, DB: delayed },
  }, original)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await target.db.prepare("SELECT reserved_metadata FROM quota_counters WHERE scope='global'")
    .first('reserved_metadata')).toBe(quotaBefore)
  expect(await target.db.prepare('SELECT state FROM recovery_control').first('state')).toBe('verified')
  await promoteServiceRestore(staged, original)
  expect((await target.request('/api/v1/service').then((response) => response.json()))).toMatchObject({ accountsAvailable: true })
}, 60_000)
