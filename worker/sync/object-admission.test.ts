import { expect, it } from 'vitest'
import type { SafeEvent } from '../../src/account/protocol'
import { admitObjectTransfer, objectBudgetPolicy } from './object-admission'
import { command, customer, direct, fixture, id, post, prepared } from './testing'

const dailyServiceOps = 'object-operations-service-daily:shared'
const dailyServiceBytes = 'object-bytes-service-daily:shared'
const count = (f: Awaited<ReturnType<typeof fixture>>, key: string) =>
  f.db.prepare('SELECT attempts FROM rate_counters WHERE id=?').bind(key).first<number>('attempts')

it('atomically shares service allowance across accounts and retains spent counters across policy changes', async () => {
  const f = await fixture(), owner = await customer(f), other = await customer(f, 'other')
  const { context, principal } = await direct(f, owner), { principal: second } = await direct(f, other)
  const events: SafeEvent[] = []
  const scoped = { ...context, env: { ...context.env, CLOUD_OBJECT_BUDGETS: JSON.stringify({ accountDailyBytes: 80, serviceMonthlyOperations: 3 }) }, emit: (event: SafeEvent) => events.push(event) }
  const claim = (who = principal, bytes = 32) => admitObjectTransfer(who, 1, bytes, scoped)
  await claim()
  await claim()
  expect(events).toContainEqual(expect.objectContaining({ scope: 'account', counter: 'object-bytes', limit: 80, observedCount: 64, code: 'BUDGET_WARNING' }))
  await expect(claim()).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  const outcomes = await Promise.allSettled([claim(second), claim(second)])
  expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(outcomes).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ code: 'SERVICE_PAUSED' }) })
  expect(await count(f, dailyServiceOps)).toBe(3)
  expect(await count(f, dailyServiceBytes)).toBe(96)
  scoped.env.CLOUD_OBJECT_BUDGETS = JSON.stringify({ serviceMonthlyOperations: 4, accountDailyBytes: 80 })
  await claim(principal, 16)
  await expect(claim(second)).rejects.toMatchObject({ code: 'SERVICE_PAUSED' })
  expect(await count(f, dailyServiceOps)).toBe(4)
  const tomorrow = { ...scoped, now: () => scoped.now() + 86_400_000 }
  await expect(admitObjectTransfer(principal, 1, 1, tomorrow)).rejects.toMatchObject({ code: 'SERVICE_PAUSED' })
  const nextMonth = { ...scoped, now: () => scoped.now() + 32 * 86_400_000 }
  await admitObjectTransfer(principal, 1, 80, nextMonth)
  expect(await count(f, dailyServiceOps)).toBe(1)
  await expect(claim(principal, 1)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  expect(await count(f, dailyServiceBytes)).toBe(80)
  expect(() => objectBudgetPolicy('{"accountDailyBytes":0}')).toThrow('SERVICE_UNAVAILABLE')
})

it('charges exact object bodies for upload, replay and both restore transports, while metadata stays readable', async () => {
  const f = await fixture(), owner = await customer(f), value = await prepared(f, owner)
  const { descriptor, bytes } = value
  expect(await count(f, dailyServiceOps)).toBe(4)
  expect(await count(f, dailyServiceBytes)).toBe(2 * (32 + bytes.length))
  const replay = () => f.request(`/api/v1/sync/uploads/${descriptor.uploadId}/chunks/0`, { method: 'PUT', body: bytes, headers: { ...owner.headers, origin: 'http://127.0.0.1', 'content-type': 'application/octet-stream' } })
  expect((await replay()).status).toBe(200)
  expect((await post(f, 'sync/commits', command([descriptor]), owner.headers)).status).toBe(200)
  const download = () => f.request(`/api/v1/sync/revisions/${descriptor.revisionId}/chunks/0`, { headers: owner.headers })
  const window = (payload: boolean) => post(f, 'sync/revision-window', { version: 1, descriptors: 1, chunks: 1, roots: [{ documentId: descriptor.documentId, revisionId: descriptor.revisionId, payload }] }, owner.headers)
  expect((await download()).status).toBe(200)
  expect((await window(true)).status).toBe(200)
  expect(await count(f, dailyServiceOps)).toBe(7)
  expect(await count(f, dailyServiceBytes)).toBe(64 + 5 * bytes.length)
  await f.db.prepare('UPDATE rate_counters SET attempts=? WHERE id=?').bind(objectBudgetPolicy().serviceDailyBytes, dailyServiceBytes).run()
  for (const call of [download, () => window(true), replay]) {
    const response = await call()
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: { code: 'SERVICE_PAUSED', retryAfterSeconds: expect.any(Number) } })
  }
  expect((await window(false)).status).toBe(200)
  expect(await count(f, dailyServiceOps)).toBe(7)
})

it('refuses an exhausted upload batch before it can claim one-shot initializer rights and accounts for a partial retry', async () => {
  const f = await fixture(), owner = await customer(f), value = await prepared(f, owner)
  const items = Array.from({ length: 2 }, () => ({
    start: { ...value.input, uploadId: id(), revisionId: id(), documentId: id() }, ciphertext: value.bytes.toString('base64url'),
  }))
  const transfer = () => post(f, 'sync/upload-batches', { version: 1, kind: 'transfer', items }, owner.headers)
  await f.db.prepare('UPDATE rate_counters SET attempts=? WHERE id=?').bind(objectBudgetPolicy().serviceDailyOperations, dailyServiceOps).run()
  expect((await transfer()).status).toBe(503)
  expect(await f.db.prepare("SELECT COUNT(*) AS n FROM upload_chunks WHERE state='allocated'").first('n')).toBe(2)
  expect((await f.objects.list()).objects).toHaveLength(1)
  await f.db.prepare('UPDATE rate_counters SET attempts=4 WHERE id=?').bind(dailyServiceOps).run()
  f.failNext('sync.body.written')
  expect((await transfer()).status).toBe(503)
  expect(await count(f, dailyServiceOps)).toBe(12)
  expect((await transfer()).status).toBe(200)
  expect(await count(f, dailyServiceOps)).toBe(15)
})

it('keeps scheduled object reclamation available when customer transfers are exhausted', async () => {
  const f = await fixture(), owner = await customer(f), value = await prepared(f, owner)
  const { context, principal } = await direct(f, owner)
  const { claimGenerationCleanup, cleanupExpiredUploads, fenceGeneration } = await import('./storage')
  const generation = await f.db.prepare('SELECT generation FROM upload_reservations WHERE upload_id=?').bind(value.input.uploadId).first<string>('generation')
  await f.db.prepare('UPDATE storage_generations SET expires_at=0 WHERE id=?').bind(generation).run()
  expect(await claimGenerationCleanup(owner.accountId, generation!, context)).toBe(true)
  const ceiling = objectBudgetPolicy().serviceDailyOperations
  await f.db.prepare('UPDATE rate_counters SET attempts=? WHERE id=?').bind(ceiling, dailyServiceOps).run()
  await expect(fenceGeneration(generation!, context, principal)).rejects.toMatchObject({ code: 'SERVICE_PAUSED' })
  expect(await f.db.prepare('SELECT state FROM upload_chunks WHERE generation=?').bind(generation).first('state')).toBe('closing')
  expect(await cleanupExpiredUploads(context)).toBe(1)
  expect(await count(f, dailyServiceOps)).toBe(ceiling)
  expect(await count(f, dailyServiceBytes)).toBe(2 * (32 + value.bytes.length))
})
