import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { command, customer, direct, fixture, id, loginCustomer, post, prepared } from './testing'
import { syncBatch } from './storage'

function reservation(cipherBytes: number) {
  return { version: 1, uploadId: id(), documentId: id(), revisionId: id(), metadataBytes: 500,
    chunks: [{ index: 0, cipherBytes, cipherDigest: randomBytes(32).toString('base64url') }] }
}

const dayMs = 24 * 60 * 60 * 1000

it('honors a smaller individual owner quota when verifying a player under the production deployment ceiling', async () => {
  const f = await fixture(32 * 1024 ** 3), ownerMaximum = 96 * 1024 ** 2
  await f.db.prepare("UPDATE service_settings SET max_account_bytes=? WHERE id='service'").bind(ownerMaximum).run()
  const signed = await customer(f)
  expect(await f.db.prepare('SELECT capacity_bytes,storage_tier FROM accounts WHERE id=?').bind(signed.accountId).first()).toEqual({ capacity_bytes: ownerMaximum, storage_tier: 'starter' })
})

it('admits a returning published player after sign-out even when other starter accounts filled the pool', async () => {
  const f = await fixture(), player = await customer(f), other = await customer(f, 'other')
  const item = await prepared(f, player)
  expect((await post(f, 'sync/commits', command([item.descriptor]), player.headers)).status).toBe(200)
  f.advance(8 * dayMs)
  expect((await f.request('/api/v1/account', { headers: player.headers })).status).toBe(401)
  await f.db.batch([
    f.db.prepare("UPDATE service_settings SET project_capacity_bytes=1000000 WHERE id='service'"),
    f.db.prepare("UPDATE quota_counters SET reserved_metadata=reserved_metadata+500000 WHERE scope IN ('global',?)").bind(other.accountId),
  ])
  const returning = await loginCustomer(f)
  expect(returning.accountId).toBe(player.accountId)
  const tiers = (await f.db.prepare('SELECT storage_tier FROM accounts ORDER BY username').all<{storage_tier: string}>()).results
  expect(tiers.map(row => row.storage_tier)).toEqual(['starter', 'standard'])
  expect((await f.request('/api/v1/sync/changes', { headers: returning.headers })).status).toBe(200)
})

it('qualifies a returning published account inside a fresh scan even when its starter pool filled', async () => {
  const f = await fixture(), owner = await customer(f), other = await customer(f, 'another')
  const item = await prepared(f, owner), commit = command([item.descriptor])
  const publish = () => post(f, 'sync/commits', commit, owner.headers)
  const changes = (cursor = '') => f.request('/api/v1/sync/changes' + (cursor ? '?cursor=' + cursor : ''), { headers: owner.headers })
  const tier = () => f.db.prepare('SELECT storage_tier FROM accounts WHERE id=?').bind(owner.accountId).first('storage_tier')
  const pool = () => f.db.prepare('SELECT used_bytes FROM starter_storage_usage WHERE id=1').first('used_bytes')
  expect((await publish()).status).toBe(200)
  const initial = await (await changes()).json() as { cursor: string }
  await f.db.batch([
    f.db.prepare("UPDATE service_settings SET project_capacity_bytes=1000000 WHERE id='service'"),
    f.db.prepare('UPDATE accounts SET capacity_bytes=110000 WHERE id=?').bind(owner.accountId),
    f.db.prepare('INSERT OR IGNORE INTO quota_counters(scope) VALUES (?)').bind(other.accountId),
    f.db.prepare("UPDATE quota_counters SET reserved_metadata=reserved_metadata+500000 WHERE scope IN ('global',?)").bind(other.accountId),
  ])
  const otherBytes = await f.db.prepare('SELECT accounted_bytes FROM quota_counters WHERE scope=?').bind(other.accountId).first('accounted_bytes')
  f.advance(6 * dayMs)
  expect((await f.request('/api/v1/account', { headers: owner.headers })).status).toBe(200)
  f.advance(dayMs - 1)
  expect((await changes()).status).toBe(413)
  f.advance(1)
  expect((await changes(initial.cursor)).status).toBe(409)
  expect((await publish()).status).toBe(200)
  expect(await tier()).toBe('starter')
  const previousPayload = await f.db.prepare("SELECT payload_bytes FROM quota_counters WHERE scope='global'").first<number>('payload_bytes')
  await f.db.prepare("UPDATE quota_counters SET payload_bytes=750000-reserved_metadata-metadata_bytes WHERE scope='global'").run()
  expect((await changes()).status).toBe(413)
  expect(await tier()).toBe('starter')
  await f.db.prepare("UPDATE quota_counters SET payload_bytes=? WHERE scope='global'").bind(previousPayload).run()
  const returned = await changes()
  expect(returned.status).toBe(200)
  expect(await returned.json()).toMatchObject({ groups: [{ heads: [{ revisionId: item.descriptor.revisionId }] }] })
  expect(await tier()).toBe('standard')
  expect(await f.db.prepare('SELECT capacity_bytes FROM accounts WHERE id=?').bind(owner.accountId).first('capacity_bytes')).toBe(110000)
  expect(await pool()).toBe(otherBytes)
  expect((await post(f, 'sync/uploads', reservation(50_000), owner.headers)).status).toBe(200)
  await f.db.prepare("UPDATE quota_counters SET payload_bytes=750000-reserved_metadata-metadata_bytes WHERE scope='global'").run()
  expect((await post(f, 'sync/uploads', reservation(1000), owner.headers)).status).toBe(413)
  await f.db.prepare("UPDATE accounts SET storage_tier='established' WHERE id=?").bind(owner.accountId).run()
  expect(await pool()).toBe(otherBytes)
  expect((await post(f, 'sync/uploads', reservation(1000), owner.headers)).status).toBe(200)
})

it('qualifies only newly accepted changed heads a week apart and leaves blank scans and immutable staging alone', async () => {
  const f = await fixture(), owner = await customer(f)
  const tier = () => f.db.prepare('SELECT storage_tier FROM accounts WHERE id=?').bind(owner.accountId).first('storage_tier')
  const send = (input: ReturnType<typeof command>) => post(f, 'sync/commits', input, owner.headers)
  const first = await prepared(f, owner)
  expect((await send(command([first.descriptor], [], []))).status).toBe(200)
  f.advance(6 * dayMs)
  expect((await f.request('/api/v1/account', { headers: owner.headers })).status).toBe(200)
  f.advance(dayMs)
  expect((await f.request('/api/v1/sync/changes', { headers: owner.headers })).status).toBe(200)
  expect(await tier()).toBe('starter')
  const head = { documentId: first.descriptor.documentId, revisionId: first.descriptor.revisionId }
  const firstPublish = command([], [head], [{ ...head, revisionId: null }])
  expect((await send(firstPublish)).status).toBe(200)
  const next = await prepared(f, owner)
  f.advance(6 * dayMs)
  expect((await f.request('/api/v1/account', { headers: owner.headers })).status).toBe(200)
  f.advance(dayMs)
  expect((await send(firstPublish)).status).toBe(200)
  expect((await send(command([], [head], [head]))).status).toBe(200)
  expect(await tier()).toBe('starter')
  const secondPublish = command([next.descriptor])
  expect((await send({ ...secondPublish, mutationId: id(), expected: [{ documentId: next.descriptor.documentId, revisionId: id() }] })).status).toBe(409)
  expect(await tier()).toBe('starter')
  expect((await send(secondPublish)).status).toBe(200)
  expect(await tier()).toBe('standard')
})

it('serializes concurrent reservations against one starter pool and releases it on promotion', async () => {
  const f = await fixture(32 * 1024 ** 3)
  const first = await customer(f), second = await customer(f, 'second')
  await f.db.prepare("UPDATE service_settings SET project_capacity_bytes=1000003 WHERE id='service'").run()
  const signed = [first, second], uploads = [reservation(300_000), reservation(300_000)]
  const submit = (index: number) => post(f, 'sync/uploads', uploads[index], signed[index].headers)
  const results = await Promise.all([submit(0), submit(1)])
  expect(results.map(result => result.status).sort()).toEqual([200, 413])
  const accepted = results.findIndex(result => result.status === 200)
  const refused = 1 - accepted
  expect(await results[refused].json()).toMatchObject({ error: { code: 'QUOTA_EXCEEDED' } })
  expect(await f.db.prepare('SELECT COUNT(*) n FROM upload_reservations').first('n')).toBe(1)
  const pool = () => f.db.prepare('SELECT used_bytes FROM starter_storage_usage WHERE id=1').first<number>('used_bytes')
  const accountBytes = (accountId: string) => f.db.prepare('SELECT payload_bytes+reserved_metadata+metadata_bytes bytes FROM quota_counters WHERE scope=?').bind(accountId).first<number>('bytes')
  const retained = (await accountBytes(signed[accepted].accountId))!, refusedBaseline = (await accountBytes(signed[refused].accountId)) ?? 0
  expect(retained).toBeGreaterThan(300_500)
  expect(await pool()).toBe(retained + refusedBaseline)
  await f.db.prepare("UPDATE service_settings SET project_capacity_bytes=600000 WHERE id='service'").run()
  expect((await submit(accepted)).status).toBe(200)
  expect((await submit(refused)).status).toBe(413)
  expect(await pool()).toBe(retained + refusedBaseline)
  await f.db.prepare("UPDATE accounts SET storage_tier='established' WHERE id=?").bind(signed[accepted].accountId).run()
  expect(await pool()).toBe(refusedBaseline)
  expect(await accountBytes(signed[accepted].accountId)).toBe(retained)
  await f.db.prepare("UPDATE service_settings SET project_capacity_bytes=1000003 WHERE id='service'").run()
  expect((await submit(refused)).status).toBe(200)
  expect(await pool()).toBe(await accountBytes(signed[refused].accountId))
})

it('preserves the final quarter for established accounts and permits zero-growth and shrinking starter writes after a ceiling decrease', async () => {
  const f = await fixture(), signed = await customer(f), { principal, context } = await direct(f, signed)
  await f.db.batch([
    f.db.prepare('INSERT OR IGNORE INTO quota_counters(scope) VALUES (?)').bind(signed.accountId),
    f.db.prepare("UPDATE service_settings SET project_capacity_bytes=1000003 WHERE id='service'"),
    f.db.prepare("UPDATE quota_counters SET payload_bytes=750001-metadata_bytes-reserved_metadata WHERE scope='global'"),
  ])
  const charge = (bytes: number) => syncBatch(principal, '1', [], [
    f.db.prepare("UPDATE quota_counters SET payload_bytes=payload_bytes+? WHERE scope IN ('global',?)").bind(bytes, signed.accountId),
  ], context)
  await charge(1)
  await expect(charge(1)).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' })
  await f.db.prepare("UPDATE service_settings SET project_capacity_bytes=1000001 WHERE id='service'").run()
  await charge(0)
  await charge(-1)
  expect(await f.db.prepare('SELECT payload_bytes FROM quota_counters WHERE scope=?').bind(signed.accountId).first('payload_bytes')).toBe(0)
  await f.db.prepare("UPDATE accounts SET storage_tier='established' WHERE id=?").bind(signed.accountId).run()
  await charge(10)
  expect(await f.db.prepare('SELECT used_bytes FROM starter_storage_usage WHERE id=1').first('used_bytes')).toBe(0)
})

it('permits neutral and shrinking account writes when lowered hard caps fall below retained bytes', async () => {
  const f = await fixture(), signed = await customer(f), { principal, context } = await direct(f, signed)
  const charge = (bytes: number) => syncBatch(principal, '1', [], [
    f.db.prepare("UPDATE quota_counters SET payload_bytes=payload_bytes+? WHERE scope IN ('global',?)").bind(bytes, signed.accountId),
  ], context)
  await charge(100)
  await f.db.prepare('UPDATE accounts SET capacity_bytes=1 WHERE id=?').bind(signed.accountId).run()
  await charge(0)
  await charge(-1)
  await expect(charge(1)).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' })
  await f.db.batch([
    f.db.prepare('UPDATE accounts SET capacity_bytes=100000 WHERE id=?').bind(signed.accountId),
    f.db.prepare("UPDATE service_settings SET project_capacity_bytes=1 WHERE id='service'"),
  ])
  await charge(0)
  await charge(-1)
  await expect(charge(1)).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' })
  expect(await f.db.prepare('SELECT payload_bytes FROM quota_counters WHERE scope=?').bind(signed.accountId).first('payload_bytes')).toBe(98)
})
