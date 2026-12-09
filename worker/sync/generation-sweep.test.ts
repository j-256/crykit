import { expect, it } from 'vitest'
import { claimGenerationCleanup, cleanupExpiredUploads, cleanupGenerationScanSize } from './storage'
import { customer, direct, fixture, id, measureFixtureReads, measurement, prepared } from './testing'

it('finishes an interrupted fence, pages past pins with tied expiries and revisits a released pin on wrap', async () => {
  const f = await fixture(), owner = await customer(f)
  const { context } = await direct(f, owner)
  let now = context.now()
  const tick = () => cleanupExpiredUploads({ ...context, now: () => now })
  const generations: string[] = []
  for (let index = 0; index < cleanupGenerationScanSize + 4; index++) {
    const { input } = await prepared(f, owner)
    generations.push((await f.db.prepare('SELECT generation FROM upload_reservations WHERE account_id=? AND upload_id=?')
      .bind(owner.accountId, input.uploadId).first<string>('generation'))!)
  }
  generations.sort()
  const pinned = generations.slice(0, cleanupGenerationScanSize)
  const [firstDue, nextDue, closing, future] = generations.slice(cleanupGenerationScanSize)
  const snapshot = id()
  // A capture in progress pins its exact ancestors independently of their upload expiry
  await f.db.batch([
    f.db.prepare('UPDATE storage_generations SET expires_at=?').bind(now),
    f.db.prepare('UPDATE storage_generations SET expires_at=? WHERE id=?').bind(now + 1, future),
    f.db.prepare(`INSERT INTO service_snapshots(id,source_generation,state,created_at,ledger,secrets,rows,bytes,reserve)
      SELECT ?,generation,'pages',?,'{}','{}',0,0,0 FROM recovery_control WHERE id=1`).bind(snapshot, now),
    f.db.prepare('INSERT INTO service_snapshot_pins(snapshot_id,generation) SELECT ?,value FROM json_each(?)')
      .bind(snapshot, JSON.stringify(pinned)),
  ])
  const closed = async () => (await f.db.prepare("SELECT id FROM storage_generations WHERE state='closed' ORDER BY id")
    .all<{ id: string }>()).results.map(row => row.id)
  expect(await claimGenerationCleanup(owner.accountId, closing, context)).toBe(true)
  expect(await tick()).toBe(1)
  expect(await closed()).toEqual([closing])
  expect(await tick()).toBe(0)
  expect(await closed()).toEqual([closing])

  // Release an already visited generation and age another past the original sweep horizon
  await f.db.prepare('DELETE FROM service_snapshot_pins WHERE snapshot_id=? AND generation=?').bind(snapshot, pinned[0]).run()
  now++
  expect(await tick()).toBe(1)
  expect(await closed()).toEqual([firstDue, closing])
  expect(await tick()).toBe(1)
  expect(await closed()).toEqual([firstDue, nextDue, closing])
  expect(await tick()).toBe(1)
  expect(await closed()).toEqual([pinned[0], firstDue, nextDue, closing])
  expect(await f.db.prepare('SELECT state FROM storage_generations WHERE id=?').bind(future).first('state')).toBe('ready')
})

it('keeps each idle generation sweep bounded at every page of a protected equal-expiry backlog', async () => {
  const f = await fixture(), owner = await customer(f)
  const { context } = await direct(f, owner)
  const now = context.now(), pages = 16, backlog = pages * cleanupGenerationScanSize
  // Scan leases protect the due generations; closed markers and future uploads must cost no extra search per page
  await f.db.batch([
    f.db.prepare('INSERT INTO scan_leases(account_id,id,watermark,publication_epoch,expires_at) VALUES (?,?,0,0,?)')
      .bind(owner.accountId, id(), now + 1),
    f.db.prepare(`WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<?)
      INSERT INTO storage_generations(account_id,id,upload_id,expires_at,state)
      SELECT ?,printf('%022d',n),printf('%022d',n),CASE WHEN n>2*? THEN ? ELSE ? END,
        CASE WHEN n>? AND n<=2*? THEN 'closed' WHEN n%2=0 THEN 'staging' ELSE 'ready' END FROM sequence`)
      .bind(backlog * 3, owner.accountId, backlog, now + 1, now, backlog, backlog),
  ])
  const measured = measureFixtureReads(f)
  const tick = () => cleanupExpiredUploads({ ...context, env: { ...context.env, DB: measured.db } })
  const counts: number[] = []
  for (let page = 1; page <= pages; page++) {
    measured.reset()
    expect(await tick()).toBe(0)
    counts.push(measured.rowsRead)
    expect(await f.db.prepare('SELECT generation_id FROM generation_cleanup_cursor WHERE singleton=1').first('generation_id'))
      .toBe(String(page * cleanupGenerationScanSize).padStart(22, '0'))
  }
  measured.reset()
  expect(await tick()).toBe(0)
  expect(await f.db.prepare('SELECT generation_id FROM generation_cleanup_cursor WHERE singleton=1').first('generation_id')).toBeNull()
  expect(measured.rowsRead).toBeLessThan(10)
  expect(Math.min(...counts)).toBeGreaterThanOrEqual(cleanupGenerationScanSize)
  expect(Math.max(...counts)).toBeLessThanOrEqual(cleanupGenerationScanSize * 5 + 8)
  const wrapRowsRead = measured.rowsRead
  await f.db.prepare("UPDATE storage_generations SET expires_at=? WHERE state IN ('ready','staging') AND expires_at<=?").bind(now + 1, now).run()
  measured.reset()
  expect(await tick()).toBe(0)
  expect(measured.rowsRead).toBeLessThan(10)
  await measurement('pinned-generation-sweep', { backlog, pageSize: cleanupGenerationScanSize, rowsRead: counts, wrapRowsRead, noDueRowsRead: measured.rowsRead })
})
