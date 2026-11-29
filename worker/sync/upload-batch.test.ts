import { createHash, randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { customer, fixture, id, post } from './testing'

const operation = 'sync/upload-batches'
function item(bytes = randomBytes(33)) {
  return {
    start: {
      version: 1,
      uploadId: id(),
      documentId: id(),
      revisionId: id(),
      metadataBytes: 1000,
      chunks: [{ index: 0, cipherBytes: bytes.length, cipherDigest: createHash('sha256').update(bytes).digest('base64url') }],
    },
    ciphertext: bytes.toString('base64url'),
  }
}

it('stages and replays an exact independent batch without changing generations, payload accounting, or heads', async () => {
  const f = await fixture(), signed = await customer(f)
  const items = [item(), item()]
  const input = { version: 1, kind: 'transfer', items }
  const transfer = () => post(f, operation, input, signed.headers)
  const readiness = () => post(f, operation, { version: 1, kind: 'readiness', uploads: items.map(value => value.start.uploadId) }, signed.headers)
  const first = await transfer()
  expect(first.status).toBe(200)
  const response = await first.json()
  expect(response).toMatchObject({ version: 1, kind: 'transfer', uploads: items.map(value => ({ uploadId: value.start.uploadId })) })
  const rows = await f.db.prepare('SELECT * FROM storage_generations ORDER BY upload_id').all()
  const quota = await f.db.prepare('SELECT * FROM quota_counters ORDER BY scope').all()
  expect((await (await transfer()).json())).toEqual(response)
  expect((await f.db.prepare('SELECT * FROM storage_generations ORDER BY upload_id').all()).results).toEqual(rows.results)
  expect((await f.db.prepare('SELECT * FROM quota_counters ORDER BY scope').all()).results).toEqual(quota.results)
  expect(await (await readiness()).json()).toEqual({ version: 1, kind: 'readiness', uploads: items.map(value => ({ uploadId: value.start.uploadId, ready: true })) })
  expect(await f.db.prepare('SELECT COUNT(*) AS total FROM sync_documents').first('total')).toBe(0)
  expect(await f.db.prepare('SELECT COUNT(*) AS total FROM sync_revisions').first('total')).toBe(0)
})

it('retries partial transfer and rejects changed bytes without advancing another revision', async () => {
  const f = await fixture(), signed = await customer(f)
  const items = [item(), item()]
  const transfer = (values = items) => post(f, operation, { version: 1, kind: 'transfer', items: values }, signed.headers)
  f.failNext('sync.body.written')
  expect((await transfer()).status).toBe(503)
  expect((await transfer()).status).toBe(200)
  const changed = { ...items[0], ciphertext: randomBytes(33).toString('base64url') }
  const additional = item()
  expect((await transfer([changed, additional])).status).toBe(409)
  expect(await f.db.prepare('SELECT COUNT(*) AS total FROM storage_generations').first('total')).toBe(items.length)
})

it('bounds batch members, rejects aliases before mutation, and isolates readiness by account', async () => {
  const f = await fixture(), signed = await customer(f), foreign = await customer(f, 'foreign')
  const known = item(), alias = { ...item(), start: { ...item().start, revisionId: known.start.revisionId } }
  const transfer = (items: ReturnType<typeof item>[]) => post(f, operation, { version: 1, kind: 'transfer', items }, signed.headers)
  expect((await transfer([known, alias])).status).toBe(400)
  expect((await transfer(Array.from({ length: 65 }, () => item()))).status).toBe(400)
  expect(await f.db.prepare('SELECT COUNT(*) AS total FROM storage_generations').first('total')).toBe(0)
  expect((await transfer([known])).status).toBe(200)
  const query = await post(f, operation, { version: 1, kind: 'readiness', uploads: [known.start.uploadId] }, foreign.headers)
  expect(await query.json()).toEqual({ version: 1, kind: 'readiness', uploads: [{ uploadId: known.start.uploadId, ready: false }] })
  await f.db.prepare("UPDATE storage_generations SET state = 'closing' WHERE account_id = ?").bind(signed.accountId).run()
  const closed = await post(f, operation, { version: 1, kind: 'readiness', uploads: [known.start.uploadId] }, signed.headers)
  expect(await closed.json()).toEqual({ version: 1, kind: 'readiness', uploads: [{ uploadId: known.start.uploadId, ready: false }] })
})

it('fences an overlapping exact transfer and charges its generation only once', async () => {
  const f = await fixture(), signed = await customer(f), known = item()
  const send = () => post(f, operation, { version: 1, kind: 'transfer', items: [known] }, signed.headers)
  const overlapping = await Promise.all([send(), send()])
  expect(overlapping.some(response => response.status === 200)).toBe(true)
  expect(overlapping.every(response => [200, 409, 422, 503].includes(response.status))).toBe(true)
  expect((await send()).status).toBe(200)
  expect(await f.db.prepare('SELECT COUNT(*) AS total FROM storage_generations WHERE account_id = ?').bind(signed.accountId).first('total')).toBe(1)
  expect(await f.db.prepare('SELECT payload_bytes FROM quota_counters WHERE scope = ?').bind(signed.accountId).first('payload_bytes')).toBe(97)
})

it('rejects an oversized fresh batch before allocating or writing any member', async () => {
  const f = await fixture(), signed = await customer(f)
  const items = [item(randomBytes(16 * 1024)), item(randomBytes(16 * 1024))]
  await f.db.prepare('UPDATE accounts SET capacity_bytes=? WHERE id=?').bind(24 * 1024, signed.accountId).run()
  const send = (members: typeof items) => post(f, operation, { version: 1, kind: 'transfer', items: members }, signed.headers)
  expect(await (await send(items)).json()).toMatchObject({ error: { code: 'QUOTA_EXCEEDED' } })
  expect(await f.db.prepare('SELECT COUNT(*) FROM upload_reservations WHERE account_id=?').bind(signed.accountId).first('COUNT(*)')).toBe(0)
  expect(await f.db.prepare('SELECT COUNT(*) FROM storage_generations WHERE account_id=?').bind(signed.accountId).first('COUNT(*)')).toBe(0)
  expect((await f.objects.list()).objects).toHaveLength(0)
  expect((await send(items.slice(0, 1))).status).toBe(200)
})
