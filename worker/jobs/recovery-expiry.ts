import type { ServiceContext } from '../context'
import { runGuardedBatch } from '../db/guarded-batch'
import { ApiFailure } from '../http'
import { activeRecoveryService, fenceRecoveryObject } from './recovery-storage'

const referencesPerAdvance = 16
const rowsPerAdvance = 256
const pinsPerAdvance = 256
const concurrentFences = 4
const snapshotTombstoneReserve = 8192

const selectedReferences = 'snapshot_id=? AND ordinal IN (SELECT value FROM json_each(?))'

interface ClosingObject {
  id: string
  state: string
  shared: number
}

async function fenceObjects(context: ServiceContext, ids: readonly string[]) {
  let failure: PromiseRejectedResult | undefined
  for (let index = 0; index < ids.length; index += concurrentFences) {
    const results = await Promise.allSettled(ids.slice(index, index + concurrentFences).map(async id => {
      if (!await fenceRecoveryObject(id, context)) throw new ApiFailure('INTEGRITY_FAILED')
    }))
    failure ??= results.find(result => result.status === 'rejected')
  }
  return failure
}

// Unlink only in the same transaction that establishes whether another reference will survive
// Keep final references attached to closing objects so a crash cannot lose their durable owner
async function expireReferences(context: ServiceContext, snapshotId: string, ordinals: readonly number[]) {
  const db = context.env.DB!
  const selected = [snapshotId, JSON.stringify(ordinals)]
  const [, , closing] = await runGuardedBatch(db, {
    sql: `SELECT ${activeRecoveryService} AND EXISTS(SELECT 1 FROM service_snapshots WHERE id=? AND state IN ('expiring','expired'))`,
    bindings: [snapshotId],
  }, [
    db.prepare(`UPDATE service_backup_objects SET state='closing'
      WHERE id IN (SELECT object_id FROM service_snapshot_objects WHERE ${selectedReferences})
      AND state NOT IN ('closing','closed','unsafe')
      AND NOT EXISTS (SELECT 1 FROM service_snapshot_objects WHERE object_id=service_backup_objects.id AND NOT (${selectedReferences}))`)
      .bind(...selected, ...selected),
    db.prepare(`DELETE FROM service_snapshot_objects WHERE ${selectedReferences} AND EXISTS (
      SELECT 1 FROM service_backup_objects WHERE id=service_snapshot_objects.object_id
      AND (state NOT IN ('closing','closed','unsafe') OR (state='closed' AND released=1)))`).bind(...selected),
    db.prepare(`SELECT DISTINCT o.id,o.state,
      EXISTS(SELECT 1 FROM service_snapshot_objects WHERE object_id=o.id AND NOT (${selectedReferences})) AS shared
      FROM service_snapshot_objects r JOIN service_backup_objects o ON o.id=r.object_id WHERE ${selectedReferences}
      ORDER BY o.id`).bind(...selected, ...selected),
  ])
  const objects = closing.results as unknown as ClosingObject[]
  const claimed = objects.filter(object => object.state === 'closing' && !object.shared)
  const failure = await fenceObjects(context, claimed.map(object => object.id))

  // Closure or a lost response can leave a verified object linked until the next admitted pass
  await db.prepare(`DELETE FROM service_snapshot_objects WHERE ${selectedReferences} AND ${activeRecoveryService}
    AND EXISTS (SELECT 1 FROM service_snapshots WHERE id=? AND state='expiring')
    AND EXISTS (SELECT 1 FROM service_backup_objects WHERE id=service_snapshot_objects.object_id AND state='closed' AND released=1)`)
    .bind(...selected, snapshotId).run()
  if (failure) throw failure.reason
  if (claimed.length !== objects.length) throw new ApiFailure('INTEGRITY_FAILED')
}

export async function expireServiceSnapshot(context: ServiceContext, snapshotId: string): Promise<boolean> {
  const db = context.env.DB!
  const snapshot = await db.prepare(`SELECT state,${activeRecoveryService} AS active FROM service_snapshots WHERE id=?`)
    .bind(snapshotId).first<{ state: string; active: number }>()
  if (!snapshot) throw new ApiFailure('NOT_FOUND')
  if (snapshot.state === 'expired') return true
  if (!snapshot.active) throw new ApiFailure('SERVICE_UNAVAILABLE')
  if (snapshot.state !== 'expiring') {
    await db.prepare(`UPDATE service_snapshots SET state='expiring'
      WHERE id=? AND state NOT IN ('expiring','expired') AND ${activeRecoveryService}`).bind(snapshotId).run()
  }

  const refs = await db.prepare('SELECT ordinal FROM service_snapshot_objects WHERE snapshot_id=? ORDER BY ordinal LIMIT ?')
    .bind(snapshotId, referencesPerAdvance).all<{ ordinal: number }>()
  if (refs.results.length) {
    await expireReferences(context, snapshotId, refs.results.map(ref => ref.ordinal))
    return false
  }

  // Older expiry could leave a backup object closing after unlinking the final reference
  // Recover that orphan without taking over attached work owned by another snapshot
  const orphans = await db.prepare(`SELECT id FROM service_backup_objects o WHERE state='closing' AND bucket='backup'
    AND NOT EXISTS (SELECT 1 FROM service_snapshot_objects WHERE object_id=o.id) ORDER BY id LIMIT ?`)
    .bind(referencesPerAdvance).all<{ id: string }>()
  if (orphans.results.length) {
    const failure = await fenceObjects(context, orphans.results.map(orphan => orphan.id))
    if (failure) throw failure.reason
    return false
  }

  const rows = await db.prepare(`DELETE FROM service_snapshot_rows WHERE id IN (
    SELECT id FROM service_snapshot_rows WHERE snapshot_id=? ORDER BY id LIMIT ?) AND ${activeRecoveryService}`)
    .bind(snapshotId, rowsPerAdvance).run()
  if (rows.meta.changes) return false

  const noPins = 'NOT EXISTS(SELECT 1 FROM service_snapshot_pins WHERE snapshot_id=service_snapshots.id)'
  // Keep pins beyond the last payload and finish with the last pin so account deletion cannot outrun the tombstone
  const [, , retired] = await runGuardedBatch(db, {
    sql: `SELECT ${activeRecoveryService} AND EXISTS(SELECT 1 FROM service_snapshots WHERE id=? AND state IN ('expiring','expired'))
      AND NOT EXISTS(SELECT 1 FROM service_snapshot_objects WHERE snapshot_id=?)
      AND NOT EXISTS(SELECT 1 FROM service_snapshot_rows WHERE snapshot_id=?)`,
    bindings: [snapshotId, snapshotId, snapshotId],
  }, [
    db.prepare(`DELETE FROM service_snapshot_pins WHERE snapshot_id=? AND generation IN (
      SELECT generation FROM service_snapshot_pins WHERE snapshot_id=? ORDER BY generation LIMIT ?)`)
      .bind(snapshotId, snapshotId, pinsPerAdvance),
    db.prepare(`UPDATE quota_counters SET reserved_metadata=reserved_metadata-COALESCE(
      (SELECT MAX(0,reserve-?) FROM service_snapshots WHERE id=? AND state='expiring'),0) WHERE scope='global'
      AND EXISTS (SELECT 1 FROM service_snapshots WHERE id=? AND state='expiring' AND ${noPins})`)
      .bind(snapshotTombstoneReserve, snapshotId, snapshotId),
    db.prepare(`UPDATE service_snapshots SET state='expired',reserve=MIN(reserve,?) WHERE id=? AND state='expiring' AND ${noPins}`)
      .bind(snapshotTombstoneReserve, snapshotId),
  ])
  return retired.meta.changes > 0
}
