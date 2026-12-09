import type { D1PreparedStatement } from '@cloudflare/workers-types/experimental'
import type { ApiErrorCode } from '../../src/account/protocol'
import { encode } from '../auth/identity'
import { liveSessionSql, type CustomerPrincipal } from '../auth/session'
import type { ServiceContext } from '../context'
import { runGuardedBatch } from '../db/guarded-batch'
import { isStorageQuotaFailure, withStorageAllocationCheck } from '../db/storage-allocation'
import { ApiFailure } from '../http'
import { admitObjectTransfer } from './object-admission'

export const controlBodyBytes = 32
export const controlReservationBytes = controlBodyBytes * 2
export const cleanupPageSize = 32
export const cleanupGenerationScanSize = 32
export const encoder = new TextEncoder()
export function encodedBytes(value: unknown): number { return encoder.encode(JSON.stringify(value)).length }
export async function digest(bytes: Uint8Array): Promise<string> { return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))) }
export function decode(value: string): Uint8Array { return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) }
export function controlBody(kind: 0 | 1): string { const bytes = crypto.getRandomValues(new Uint8Array(controlBodyBytes)); bytes[0] = 1; bytes[1] = kind; return encode(bytes) }
export function authority(principal: CustomerPrincipal, context: ServiceContext, write = true, operation: 'upload' | 'publish' = 'upload') {
  return { sql: `${liveSessionSql}${write ? " AND a.access = 'active' AND a.verified_at IS NOT NULL AND EXISTS (SELECT 1 FROM service_settings WHERE id='service' AND " + (operation === 'publish' ? 'sharing_paused' : 'uploads_paused') + "=0)" : ''}`, bindings: [principal.sessionId, principal.accountId, context.now(), context.now()] }
}
export async function syncBatch(principal: CustomerPrincipal, condition: string, bindings: (string | number | null)[], statements: D1PreparedStatement[], context: ServiceContext, denied: ApiErrorCode = 'INTEGRITY_FAILED', write = true, capacity = true, operation: 'upload' | 'publish' = 'upload') {
  const startedAt = performance.now()
  const db = context.env.DB!, live = authority(principal, context, write, operation)
  const all = capacity ? withStorageAllocationCheck(principal.accountId, statements, context) : statements
  try {
    const results = await runGuardedBatch(db, { sql: `SELECT EXISTS (${live.sql}) AND (${condition})`, bindings: [...live.bindings, ...bindings] }, all)
    context.emit({operation:'sync',stage:'transaction',durationMs:Math.max(0,performance.now()-startedAt),rowsRead:results.reduce((sum,row)=>sum+row.meta.rows_read,0),rowsWritten:results.reduce((sum,row)=>sum+row.meta.rows_written,0)})
    return capacity ? results.slice(1, -1) : results
  } catch (error) {
    if (isStorageQuotaFailure(error)) throw new ApiFailure('QUOTA_EXCEEDED')
    if (String(error).includes('transaction_guard_passed')) {
      if (!await db.prepare(live.sql).bind(...live.bindings).first()) throw new ApiFailure(write ? 'FORBIDDEN' : 'AUTH_REQUIRED')
      throw new ApiFailure(denied)
    }
    context.emit({ operation: 'sync', stage: 'database', code: 'SERVICE_UNAVAILABLE' })
    throw new ApiFailure('SERVICE_UNAVAILABLE')
  }
}
export interface FencedChunk { account_id: string | null; generation: string; chunk_index: number; object_key: string; cipher_bytes: number; cipher_digest: string; seed: string; marker: string; seed_etag: string | null; state: string; released: number }
export async function chunkRow(generation: string, index: number, context: ServiceContext): Promise<FencedChunk> {
  const row = await context.env.DB!.prepare('SELECT * FROM upload_chunks WHERE generation = ? AND chunk_index = ?').bind(generation, index).first<FencedChunk>()
  if (!row) throw new ApiFailure('NOT_FOUND')
  return row
}
async function readReadyObject(row: Pick<FencedChunk, 'object_key' | 'cipher_bytes' | 'cipher_digest'>, context: ServiceContext): Promise<Uint8Array<ArrayBuffer>> {
  const object = await context.env.OBJECTS!.get(row.object_key)
  if (!object) throw new ApiFailure('NOT_FOUND')
  if (object.size !== row.cipher_bytes) throw new ApiFailure('INTEGRITY_FAILED')
  const bytes = new Uint8Array(await object.arrayBuffer())
  if (bytes.length !== row.cipher_bytes || await digest(bytes) !== row.cipher_digest) throw new ApiFailure('INTEGRITY_FAILED')
  return bytes
}
type ReadableChunk = Pick<FencedChunk, 'object_key' | 'cipher_bytes' | 'cipher_digest'>

export async function readReadyChunk(principal: CustomerPrincipal, row: ReadableChunk, context: ServiceContext) {
  await admitObjectTransfer(principal, 1, row.cipher_bytes, context)
  return readReadyObject(row, context)
}

// Reserve the entire selected window before starting any optional reads so admission failures
// propagate to the client and cannot be mistaken for missing parts eligible for fallback
export async function readReadyWindow(principal: CustomerPrincipal, rows: ReadableChunk[], context: ServiceContext) {
  const reads: PromiseSettledResult<Uint8Array<ArrayBuffer>>[] = []
  if (rows.length) {
    await admitObjectTransfer(principal, rows.length, rows.reduce((sum, row) => sum + row.cipher_bytes, 0), context)
    const concurrentPartReads = 4
    for (let offset = 0; offset < rows.length; offset += concurrentPartReads) {
      reads.push(...await Promise.allSettled(rows.slice(offset, offset + concurrentPartReads).map(row => readReadyObject(row, context))))
    }
  }
  return reads
}

const writableGeneration = `EXISTS (SELECT 1 FROM storage_generations g JOIN upload_reservations u ON u.generation = g.id AND u.account_id = g.account_id WHERE g.id = ? AND g.account_id = ? AND g.state IN ('staging','ready') AND (g.expires_at > ? OR g.state = 'ready'))`
export async function writeFencedChunk(principal: CustomerPrincipal, generation: string, index: number, bytes: Uint8Array, context: ServiceContext): Promise<void> {
  const db = context.env.DB!, objects = context.env.OBJECTS!
  let row = await chunkRow(generation, index, context)
  if (row.account_id !== principal.accountId) throw new ApiFailure('NOT_FOUND')
  if (bytes.length !== row.cipher_bytes || await digest(bytes) !== row.cipher_digest) throw new ApiFailure('IDEMPOTENCY_MISMATCH')
  const guard = `${writableGeneration} AND EXISTS (SELECT 1 FROM upload_chunks WHERE generation = ? AND chunk_index = ? AND state = ?)`
  const bindings = (state: string) => [generation, principal.accountId, context.now(), generation, index, state]
  // Reserve the maximum remaining R2 work for the observed monotone state before taking
  // the one-shot initializer right. A denial must leave a fresh generation retryable
  if (row.state === 'allocated') await admitObjectTransfer(principal, 4, 2 * (controlBodyBytes + bytes.length), context)
  else if (row.state === 'initializing') await admitObjectTransfer(principal, 3, controlBodyBytes + 2 * bytes.length, context)
  else if (row.state === 'seeded' || row.state === 'writing') await admitObjectTransfer(principal, 2, 2 * bytes.length, context)
  else if (row.state === 'ready') await admitObjectTransfer(principal, 1, bytes.length, context)
  else throw new ApiFailure('INTEGRITY_FAILED')
  if (row.state === 'allocated') {
    await syncBatch(principal, guard, bindings('allocated'), [db.prepare("UPDATE upload_chunks SET state = 'initializing' WHERE generation = ? AND chunk_index = ?").bind(generation, index)], context)
    context.checkpoint('sync.seed.claimed')
    // This right is one-shot even after an uncertain external response
    await objects.put(row.object_key, decode(row.seed), { onlyIf: { etagDoesNotMatch: '*' } })
    context.checkpoint('sync.seed.written')
    row = await chunkRow(generation, index, context)
  }
  if (row.state === 'initializing') {
    const object = await objects.get(row.object_key)
    if (!object || object.size !== controlBodyBytes || await digest(new Uint8Array(await object.arrayBuffer())) !== await digest(decode(row.seed))) throw new ApiFailure('SERVICE_UNAVAILABLE', 1)
    await syncBatch(principal, guard, bindings('initializing'), [db.prepare("UPDATE upload_chunks SET state = 'seeded', seed_etag = ? WHERE generation = ? AND chunk_index = ?").bind(object.etag, generation, index)], context)
    row = await chunkRow(generation, index, context)
  }
  if (row.state === 'seeded' || row.state === 'writing') {
    await syncBatch(principal, guard, bindings(row.state), [db.prepare("UPDATE upload_chunks SET state = 'writing' WHERE generation = ? AND chunk_index = ?").bind(generation, index)], context)
    context.checkpoint('sync.body.authorized')
    // Never adopt an observed payload/marker ETag as a new write predicate
    await objects.put(row.object_key, bytes, { onlyIf: { etagMatches: row.seed_etag! } })
    context.checkpoint('sync.body.written')
  } else if (row.state !== 'ready') throw new ApiFailure('INTEGRITY_FAILED')
  const object = await objects.get(row.object_key)
  if (!object || object.size !== row.cipher_bytes || await digest(new Uint8Array(await object.arrayBuffer())) !== row.cipher_digest) throw new ApiFailure('INTEGRITY_FAILED')
  await syncBatch(principal, `${writableGeneration} AND EXISTS (SELECT 1 FROM upload_chunks WHERE generation = ? AND chunk_index = ? AND state IN ('writing','ready'))`, [generation, principal.accountId, context.now(), generation, index], [db.prepare("UPDATE upload_chunks SET state = 'ready' WHERE generation = ? AND chunk_index = ?").bind(generation, index)], context)
  context.checkpoint('sync.chunk.ready')
}

// Later deletion/snapshot owners compose their own service authority with these predicates
// Accepted journal pins stay effective without a deadline until explicit safe retention removal
const otherGenerationPinsAbsentSql = `NOT EXISTS (SELECT 1 FROM service_snapshot_pins sp JOIN service_snapshots ss ON ss.id=sp.snapshot_id WHERE sp.generation=g.id AND ss.state NOT IN ('expired','paused')) AND NOT EXISTS (SELECT 1 FROM publication_pins p JOIN publication_work w ON w.account_id = p.account_id AND w.mutation_id = p.mutation_id WHERE p.generation = g.id AND (w.state IN ('complete','validating') OR (w.state = 'accepted' AND p.retained = 1))) AND NOT EXISTS (SELECT 1 FROM publication_work w WHERE w.account_id = g.account_id AND w.state IN ('validating','complete')) AND NOT EXISTS (SELECT 1 FROM scan_leases l WHERE l.account_id = g.account_id AND l.expires_at > ?)`
// A seal pins only complete generations; incomplete transport still expires and can revive
export const generationUnpinnedSql = `${otherGenerationPinsAbsentSql} AND NOT EXISTS(SELECT 1 FROM recovery_revisions r JOIN account_recoveries p ON p.account_id=r.account_id AND p.operation_id=r.operation_id WHERE r.generation=g.id AND p.sealed=1 AND p.state IN ('pending','completed'))`
export async function claimGenerationCleanup(accountId: string, generation: string, context: ServiceContext): Promise<boolean> {
  const db = context.env.DB!
  try {
    await runGuardedBatch(db, { sql: `SELECT 1 FROM storage_generations g WHERE g.id = ? AND g.account_id = ? AND g.state IN ('staging','ready') AND g.expires_at <= ? AND ${generationUnpinnedSql}`, bindings: [generation, accountId, context.now(), context.now()] }, [db.prepare("UPDATE storage_generations SET state = 'closing' WHERE id = ?").bind(generation), db.prepare("UPDATE upload_chunks SET state = 'closing' WHERE generation = ?").bind(generation)])
    return true
  } catch (error) { if (String(error).includes('transaction_guard_passed')) return false; throw error }
}
export async function fenceGeneration(generation: string, context: ServiceContext, principal?: CustomerPrincipal): Promise<boolean> {
  const db = context.env.DB!, objects = context.env.OBJECTS!
  if (await db.prepare("SELECT 1 FROM storage_generations WHERE id = ? AND state = 'unsafe'").bind(generation).first()) return false
  const rows = await db.prepare("SELECT * FROM upload_chunks WHERE generation = ? AND state = 'closing' ORDER BY chunk_index LIMIT ?").bind(generation, cleanupPageSize).all<FencedChunk>()
  // Customer-initiated reclamation spends its own allowance. Scheduled maintenance
  // and deletion must still be able to finish closing a generation after exhaustion
  if (principal && rows.results.length) await admitObjectTransfer(principal, 2 * rows.results.length, 2 * controlBodyBytes * rows.results.length, context)
  for (const row of rows.results) {
    context.checkpoint('sync.marker.before')
    await objects.put(row.object_key, decode(row.marker))
    context.checkpoint('sync.marker.written')
    const object = await objects.get(row.object_key)
    const verified = object && object.size === controlBodyBytes && await digest(new Uint8Array(await object.arrayBuffer())) === await digest(decode(row.marker)) && (row.seed_etag === null || object.etag !== row.seed_etag)
    if (!verified) {
      await db.batch([db.prepare("UPDATE upload_chunks SET state = 'unsafe' WHERE generation = ? AND chunk_index = ?").bind(generation, row.chunk_index), db.prepare("UPDATE storage_generations SET state = 'unsafe' WHERE id = ?").bind(generation)])
      context.emit({ operation: 'sync', stage: 'unsafe-fence', code: 'INTEGRITY_FAILED', jobId: generation })
      return false
    }
    context.checkpoint('sync.marker.verified')
    // Release only displaced payload plus seed; permanent marker and opaque metadata remain charged
    await runGuardedBatch(db, { sql: "SELECT state IN ('closing','closed') AND NOT EXISTS (SELECT 1 FROM storage_generations WHERE id = ? AND state = 'unsafe') FROM upload_chunks WHERE generation = ? AND chunk_index = ?", bindings: [generation, generation, row.chunk_index] }, [
      db.prepare("UPDATE quota_counters SET payload_bytes = payload_bytes - ? WHERE (scope = 'global' OR scope = ?) AND EXISTS (SELECT 1 FROM upload_chunks WHERE generation = ? AND chunk_index = ? AND released = 0)").bind(row.cipher_bytes + controlBodyBytes, row.account_id, generation, row.chunk_index),
      // An unsealed recovery still owes retryable ciphertext; move displaced bytes into its reservation
      // Keep old markers charged, and let revival separately admit the new generation's marker overhead
      db.prepare(`UPDATE recovery_revisions SET staging_reserve=staging_reserve+? WHERE account_id=?
        AND upload_id IN (SELECT g.upload_id FROM storage_generations g JOIN upload_reservations u ON u.account_id=g.account_id AND u.upload_id=g.upload_id AND u.generation=g.id WHERE g.id=?)
        AND EXISTS(SELECT 1 FROM account_recoveries p WHERE p.account_id=recovery_revisions.account_id AND p.operation_id=recovery_revisions.operation_id AND p.sealed=0 AND p.state='pending')
        AND EXISTS(SELECT 1 FROM upload_chunks WHERE generation=? AND chunk_index=? AND released=0)`).bind(row.cipher_bytes + controlBodyBytes, row.account_id, generation, generation, row.chunk_index),
      db.prepare("UPDATE upload_chunks SET state = 'closed', released = 1 WHERE generation = ? AND chunk_index = ?").bind(generation, row.chunk_index),
    ])
    context.checkpoint('sync.marker.accounted')
  }
  const pending = await db.prepare("SELECT 1 FROM upload_chunks WHERE generation = ? AND state <> 'closed' LIMIT 1").bind(generation).first()
  if (!pending) await db.prepare("UPDATE storage_generations SET state = 'closed' WHERE id = ? AND state IN ('closing','closed')").bind(generation).run()
  return !pending
}
export async function cleanupExpiredUploads(context: ServiceContext): Promise<number> {
  const db = context.env.DB!
  // Finish an interrupted fence before starting another generation; each call still fences at most one chunk page
  const closing = await db.prepare("SELECT id FROM storage_generations WHERE state='closing' ORDER BY expires_at,id LIMIT 1").first<string>('id')
  if (closing !== null) return Number(await fenceGeneration(closing, context))

  const cursor = await db.prepare('SELECT sweep_until,expires_at,generation_id FROM generation_cleanup_cursor WHERE singleton=1')
    .first<{ sweep_until: number | null; expires_at: number | null; generation_id: string | null }>()
  if (!cursor) throw new ApiFailure('SERVICE_UNAVAILABLE')
  const now = context.now()
  // Freeze the horizon so later expirations cannot postpone revisiting earlier pins forever
  const until = cursor.sweep_until ?? now
  const resume = cursor.sweep_until !== null
  // Limit *examined* generations before testing pins; a LIMIT on the first unpinned result can scan the entire expired backlog
  const page = await db.prepare(`WITH candidates AS MATERIALIZED (
    SELECT id,account_id,expires_at FROM storage_generations INDEXED BY generations_due_by_expiry
    WHERE state IN ('staging','ready') AND expires_at<=? ${resume ? 'AND (expires_at,id)>(?,?)' : ''}
    ORDER BY expires_at,id LIMIT ?
  ) SELECT g.*, (${generationUnpinnedSql}) AS eligible FROM candidates g ORDER BY g.expires_at,g.id`)
    .bind(until, ...(resume ? [cursor.expires_at, cursor.generation_id] : []), cleanupGenerationScanSize, now)
    .all<{ id: string; account_id: string; expires_at: number; eligible: number }>()
  const candidate = page.results.find(row => row.eligible)
  const last = page.results.at(-1)
  // Advance only through the first eligible generation so later candidates remain reachable on the next tick
  const visited = candidate ?? last
  const more = visited && (visited !== last || page.results.length === cleanupGenerationScanSize)
  let completed = false
  if (candidate && await claimGenerationCleanup(candidate.account_id, candidate.id, context)) {
    completed = await fenceGeneration(candidate.id, context)
  }
  if (more || resume) {
    // A delayed tick may only advance the pass it read. An idle scan of a short protected page needs no cursor write
    await db.prepare(`UPDATE generation_cleanup_cursor SET sweep_until=?,expires_at=?,generation_id=?
      WHERE singleton=1 AND sweep_until IS ? AND expires_at IS ? AND generation_id IS ?`)
      .bind(more ? until : null, more ? visited.expires_at : null, more ? visited.id : null,
        cursor.sweep_until, cursor.expires_at, cursor.generation_id).run()
  }
  return Number(completed)
}

export function generationCleanupStatements(generation: string, context: ServiceContext): D1PreparedStatement[] {
  return [context.env.DB!.prepare("UPDATE storage_generations SET state = 'closing' WHERE id = ?").bind(generation), context.env.DB!.prepare("UPDATE upload_chunks SET state = 'closing' WHERE generation = ? AND state <> 'closed'").bind(generation)]
}
export function prepareClosedLiabilityTransfer(accountId: string, context: ServiceContext) {
  const db=context.env.DB!
  // The deletion owner must compose independent ledger acknowledgment into this same guard
  // Null ownership preserves globally counted fences after customer authority rows are removed
  return {
    guard: {sql:"SELECT EXISTS (SELECT 1 FROM accounts WHERE id = ? AND access = 'deleting') AND NOT EXISTS (SELECT 1 FROM upload_chunks WHERE account_id = ? AND (state <> 'closed' OR released <> 1)) AND NOT EXISTS (SELECT 1 FROM storage_generations WHERE account_id = ? AND state <> 'closed')",bindings:[accountId,accountId,accountId]},
    statements:[
      db.prepare('UPDATE quota_counters SET payload_bytes = payload_bytes - (SELECT COUNT(*) * ? FROM upload_chunks WHERE account_id = ?) WHERE scope = ?').bind(controlBodyBytes,accountId,accountId),
      db.prepare("UPDATE upload_chunks SET account_id = NULL,cipher_bytes = 0,cipher_digest = '',seed = '' WHERE account_id = ? AND state = 'closed'").bind(accountId),
    ],
  }
}
