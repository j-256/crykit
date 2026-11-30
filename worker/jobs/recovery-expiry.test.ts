import { afterEach, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { createServiceContext, type ServiceContext } from '../context'
import { controlBody, controlBodyBytes, controlReservationBytes, decode, digest } from '../sync/storage'
import { createServiceFixture, type ServiceFixture } from '../testing/service-fixture'
import { expireServiceSnapshot } from './recovery-expiry'
import { fenceRecoveryObject } from './recovery-storage'
import { closeServiceForRecovery } from './service-restore'

const fixtures: ServiceFixture[] = []
const snapshotReserve = 16_384
const expiryTombstoneReserve = 8192

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(fixture => fixture.dispose()))
})

const id = () => randomBytes(16).toString('base64url')

async function fixture() {
  const now = 1_800_000_000_000
  const f = await createServiceFixture({ now })
  fixtures.push(f)
  const context = createServiceContext(new Request('http://127.0.0.1'), f.env as unknown as ServiceContext['env'], {
    now: () => now, emit() {},
  })
  return { f, context }
}

async function snapshot(f: ServiceFixture, refs: readonly string[] = [], state = 'complete') {
  const snapshotId = id()
  await f.db.batch([
    f.db.prepare(`INSERT INTO service_snapshots(id,source_generation,state,created_at,ledger,secrets,rows,bytes,reserve)
      SELECT ?,generation,?,0,'{}','{}',0,0,? FROM recovery_control WHERE id=1`).bind(snapshotId, state, snapshotReserve),
    f.db.prepare("UPDATE quota_counters SET reserved_metadata=reserved_metadata+? WHERE scope='global'").bind(snapshotReserve),
    ...refs.map((objectId, ordinal) => f.db.prepare("INSERT INTO service_snapshot_objects(snapshot_id,ordinal,object_id,kind) VALUES (?,?,?,'cipher')")
      .bind(snapshotId, ordinal, objectId)),
  ])
  return snapshotId
}

async function seedObjects(f: ServiceFixture, count: number, state = 'ready') {
  const items = await Promise.all(Array.from({ length: count }, async () => {
    const objectId = id()
    const key = 'recovery/' + objectId
    const seed = controlBody(0)
    const marker = controlBody(1)
    const payload = randomBytes(64)
    const hash = await digest(payload)
    const first = await f.backups.put(key, decode(seed))
    if (!first) throw new Error('Synthetic seed PUT did not create an object')
    await f.backups.put(key, payload, { onlyIf: { etagMatches: first.etag } })
    return { objectId, key, seed, marker, payload, hash, seedEtag: first.etag }
  }))
  await f.db.batch([
    ...items.map(item => f.db.prepare(`INSERT INTO service_backup_objects(id,identity,object_key,bucket,size,digest,seed,marker,seed_etag,state)
      VALUES (?,?,?,'backup',?,?,?,?,?,?)`).bind(item.objectId, item.objectId, item.key, item.payload.length, item.hash, item.seed, item.marker, item.seedEtag, state)),
    f.db.prepare("UPDATE quota_counters SET payload_bytes=payload_bytes+? WHERE scope='global'")
      .bind(items.reduce((bytes, item) => bytes + item.payload.length + controlReservationBytes, 0)),
  ])
  return items
}

async function seedSnapshotRowsAndPins(f: ServiceFixture, snapshotId: string, rows: number) {
  const range = 'WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n < ?)'
  await f.db.batch([
    f.db.prepare(range + " INSERT INTO service_snapshot_rows(snapshot_id,table_name,source_rowid,body) SELECT ?,'accounts',n,'[]' FROM numbers").bind(rows, snapshotId),
    f.db.prepare(range + " INSERT INTO service_snapshot_pins(snapshot_id,generation) SELECT ?,printf('generation-%04d',n) FROM numbers").bind(rows, snapshotId),
  ])
}

const counts = (f: ServiceFixture, snapshotId: string) => f.db.prepare(`SELECT
  (SELECT COUNT(*) FROM service_snapshot_objects WHERE snapshot_id=?1) AS refs,
  (SELECT COUNT(*) FROM service_snapshot_rows WHERE snapshot_id=?1) AS rows,
  (SELECT COUNT(*) FROM service_snapshot_pins WHERE snapshot_id=?1) AS pins`).bind(snapshotId).first<{ refs: number; rows: number; pins: number }>()
const objectState = (f: ServiceFixture, objectId: string) => f.db.prepare(
  'SELECT state,released FROM service_backup_objects WHERE id=?',
).bind(objectId).first<{ state: string; released: number }>()
const quota = (f: ServiceFixture) => f.db.prepare(
  "SELECT payload_bytes,reserved_metadata FROM quota_counters WHERE scope='global'",
).first<{ payload_bytes: number; reserved_metadata: number }>()

it('processes multiple references in a bounded advance and keeps pins until the cleanup batches drain', async () => {
  const { f, context } = await fixture()
  const objects = await seedObjects(f, 26)
  const [shared, exclusive] = objects
  const due = await snapshot(f, objects.map(object => object.objectId))
  const next = await snapshot(f, [shared.objectId])
  await seedSnapshotRowsAndPins(f, due, 600)

  const before = await quota(f)
  expect(await expireServiceSnapshot(context, due)).toBe(false)
  const partial = (await counts(f, due))!
  expect(partial.refs).toBeGreaterThan(0)
  expect(partial.refs).toBeLessThan(objects.length - 1)
  expect(partial).toMatchObject({ rows: 600, pins: 600 })
  expect(await counts(f, next)).toEqual({ refs: 1, rows: 0, pins: 0 })
  expect(await objectState(f, shared.objectId)).toEqual({ state: 'ready', released: 0 })
  expect(await objectState(f, exclusive.objectId)).toEqual({ state: 'closed', released: 1 })
  expect(await quota(f)).toMatchObject({ reserved_metadata: before!.reserved_metadata })

  for (let advance = 0; advance < 3 && (await counts(f, due))!.refs; advance++) await expireServiceSnapshot(context, due)
  expect(await counts(f, due)).toEqual({ refs: 0, rows: 600, pins: 600 })
  expect(await expireServiceSnapshot(context, due)).toBe(false)
  const partialRows = (await counts(f, due))!
  expect(partialRows.rows).toBeGreaterThan(0)
  expect(partialRows.rows).toBeLessThan(568)
  expect(partialRows.pins).toBe(600)
  for (let advance = 0; advance < 3 && (await counts(f, due))!.rows; advance++) await expireServiceSnapshot(context, due)
  expect(await counts(f, due)).toEqual({ refs: 0, rows: 0, pins: 600 })
  expect(await expireServiceSnapshot(context, due)).toBe(false)
  const partialPins = (await counts(f, due))!
  expect(partialPins.pins).toBeGreaterThan(0)
  expect(partialPins.pins).toBeLessThan(600)

  let complete = false
  for (let advance = 0; advance < 4 && !complete; advance++) complete = await expireServiceSnapshot(context, due)
  expect(complete).toBe(true)
  expect(await counts(f, due)).toEqual({ refs: 0, rows: 0, pins: 0 })
  expect(await quota(f)).toMatchObject({ reserved_metadata: before!.reserved_metadata - (snapshotReserve - expiryTombstoneReserve) })
  expect(await f.db.prepare('SELECT state FROM service_snapshots WHERE id=?').bind(next).first('state')).toBe('complete')
  expect(await digest(new Uint8Array(await (await f.backups.get(shared.key))!.arrayBuffer()))).toBe(shared.hash)
  expect(await expireServiceSnapshot(context, due)).toBe(true)
})

it('keeps the durable final reference through a lost marker-write response and reconciles it exactly once', async () => {
  const { f, context } = await fixture()
  const [object] = await seedObjects(f, 1)
  const due = await snapshot(f, [object.objectId])
  await seedSnapshotRowsAndPins(f, due, 1)
  const before = await quota(f)
  const interrupted = createServiceContext(new Request('http://127.0.0.1'), context.env, {
    now: context.now, emit() {}, fail(stage) {
      if (stage === 'backup.marker.verified') throw new Error('Synthetic lost marker response')
    },
  })

  await expect(expireServiceSnapshot(interrupted, due)).rejects.toThrow('Synthetic lost marker response')
  expect(await counts(f, due)).toEqual({ refs: 1, rows: 1, pins: 1 })
  expect(await objectState(f, object.objectId)).toEqual({ state: 'closing', released: 0 })
  expect(await quota(f)).toEqual(before)
  expect(await digest(new Uint8Array(await (await f.backups.get(object.key))!.arrayBuffer()))).toBe(await digest(decode(object.marker)))
  const stale = await f.backups.put(object.key, object.payload, { onlyIf: { etagMatches: object.seedEtag } })
  expect(stale).toBeNull()

  await expireServiceSnapshot(context, due)
  expect(await objectState(f, object.objectId)).toEqual({ state: 'closed', released: 1 })
  expect(await quota(f)).toMatchObject({ payload_bytes: before!.payload_bytes - (object.payload.length + controlBodyBytes) })
})

it('keeps an unsafe final reference and quota charged while advancing other references in the same batch', async () => {
  const { f, context } = await fixture()
  const [unsafe, healthy] = await seedObjects(f, 2)
  const due = await snapshot(f, [unsafe.objectId, healthy.objectId])
  await seedSnapshotRowsAndPins(f, due, 1)
  await f.db.prepare("UPDATE service_backup_objects SET state='unsafe' WHERE id=?").bind(unsafe.objectId).run()
  const before = await quota(f)

  await expect(expireServiceSnapshot(context, due)).rejects.toMatchObject({ code: 'INTEGRITY_FAILED' })
  expect(await counts(f, due)).toEqual({ refs: 1, rows: 1, pins: 1 })
  expect(await objectState(f, unsafe.objectId)).toEqual({ state: 'unsafe', released: 0 })
  expect(await objectState(f, healthy.objectId)).toEqual({ state: 'closed', released: 1 })
  expect(await quota(f)).toMatchObject({
    payload_bytes: before!.payload_bytes - (healthy.payload.length + controlBodyBytes),
    reserved_metadata: before!.reserved_metadata,
  })
})

it('leaves one durable owner when two snapshots concurrently drop the last shared ciphertext', async () => {
  const { f, context } = await fixture()
  const [object] = await seedObjects(f, 1)
  const first = await snapshot(f, [object.objectId])
  const second = await snapshot(f, [object.objectId])
  const before = await quota(f)
  const interrupted = createServiceContext(new Request('http://127.0.0.1'), context.env, {
    now: context.now, emit() {}, fail(stage) {
      if (stage === 'backup.marker.before') throw new Error('Synthetic interruption before the marker PUT')
    },
  })
  const attempts = await Promise.allSettled([first, second].map(snapshotId => expireServiceSnapshot(interrupted, snapshotId)))

  expect(attempts.filter(attempt => attempt.status === 'rejected')).toHaveLength(1)
  expect((await counts(f, first))!.refs + (await counts(f, second))!.refs).toBe(1)
  expect(await objectState(f, object.objectId)).toEqual({ state: 'closing', released: 0 })
  expect(await quota(f)).toEqual(before)

  for (const snapshotId of [first, second]) {
    for (let advance = 0; advance < 6; advance++)
      if (await expireServiceSnapshot(context, snapshotId)) break
    expect(await f.db.prepare('SELECT state FROM service_snapshots WHERE id=?').bind(snapshotId).first('state')).toBe('expired')
  }
  expect(await objectState(f, object.objectId)).toEqual({ state: 'closed', released: 1 })
  expect(await quota(f)).toMatchObject({ payload_bytes: before!.payload_bytes - (object.payload.length + controlBodyBytes) })
})

it('resumes an unreferenced closing backup object left by the old expiry path before dropping pins', async () => {
  const { f, context } = await fixture()
  const [orphan] = await seedObjects(f, 1, 'closing')
  const due = await snapshot(f, [], 'expiring')
  await seedSnapshotRowsAndPins(f, due, 1)

  expect(await expireServiceSnapshot(context, due)).toBe(false)
  expect(await counts(f, due)).toEqual({ refs: 0, rows: 1, pins: 1 })
  expect(await objectState(f, orphan.objectId)).toEqual({ state: 'closed', released: 1 })
})


it('does not overwrite a verified close when an overlapping fence sees a failed marker read', async () => {
  const { f, context } = await fixture()
  const [object] = await seedObjects(f, 1, 'closing')
  const before = await quota(f)
  let entered!: () => void
  let resume!: () => void
  const waitingForMarker = new Promise<void>(resolve => { entered = resolve })
  const held = new Promise<void>(resolve => { resume = resolve })
  const delayed = new Proxy(context.env.LEDGER_BACKUPS!, {
    get(bucket, key) {
      if (key === 'get') return async () => {
        entered()
        await held
        return null
      }
      const value = Reflect.get(bucket, key)
      return typeof value === 'function' ? value.bind(bucket) : value
    },
  })
  const staleFence = fenceRecoveryObject(object.objectId, { ...context, env: { ...context.env, LEDGER_BACKUPS: delayed } })
  await waitingForMarker
  try { expect(await fenceRecoveryObject(object.objectId, context)).toBe(true) }
  finally { resume() }

  expect(await staleFence).toBe(true)
  expect(await objectState(f, object.objectId)).toEqual({ state: 'closed', released: 1 })
  expect(await quota(f)).toMatchObject({ payload_bytes: before!.payload_bytes - (object.payload.length + controlBodyBytes) })
})


it('retains the closed reference when service closure races marker verification', async () => {
  const { f, context } = await fixture()
  const [object] = await seedObjects(f, 1)
  const due = await snapshot(f, [object.objectId])
  await seedSnapshotRowsAndPins(f, due, 1)
  let entered!: () => void
  let resume!: () => void
  const waitingForMarker = new Promise<void>(resolve => { entered = resolve })
  const held = new Promise<void>(resolve => { resume = resolve })
  const delayed = new Proxy(context.env.DB!, {
    get(db, key) {
      if (key === 'batch') return async (...args: Parameters<typeof db.batch>) => {
        const result = await db.batch(...args)
        if ((await objectState(f, object.objectId))?.state === 'closed') {
          entered()
          await held
        }
        return result
      }
      const value = Reflect.get(db, key)
      return typeof value === 'function' ? value.bind(db) : value
    },
  })
  const expiring = expireServiceSnapshot({ ...context, env: { ...context.env, DB: delayed } }, due)
  await waitingForMarker
  try { await closeServiceForRecovery(context) }
  finally { resume() }

  expect(await expiring).toBe(false)
  expect(await counts(f, due)).toEqual({ refs: 1, rows: 1, pins: 1 })
  expect(await objectState(f, object.objectId)).toEqual({ state: 'closed', released: 1 })
})


it('reconciles both exact marker successes when only one concurrent caller can release the charge', async () => {
  const { f, context } = await fixture()
  const [object] = await seedObjects(f, 1, 'closing')
  const before = await quota(f)
  let verified = 0
  let resume!: () => void
  const held = new Promise<void>(resolve => { resume = resolve })
  const delayed = new Proxy(context.env.LEDGER_BACKUPS!, {
    get(bucket, key) {
      if (key === 'get') return async (objectKey: string) => {
        const marker = await bucket.get(objectKey)
        if (++verified === 2) resume()
        await held
        return marker
      }
      const value = Reflect.get(bucket, key)
      return typeof value === 'function' ? value.bind(bucket) : value
    },
  })
  const contenders = { ...context, env: { ...context.env, LEDGER_BACKUPS: delayed } }

  expect(await Promise.all([fenceRecoveryObject(object.objectId, contenders), fenceRecoveryObject(object.objectId, contenders)])).toEqual([true, true])
  expect(await objectState(f, object.objectId)).toEqual({ state: 'closed', released: 1 })
  expect(await quota(f)).toMatchObject({ payload_bytes: before!.payload_bytes - (object.payload.length + controlBodyBytes) })
})
