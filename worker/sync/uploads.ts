import { uploadReservationMs, UploadStartSchema, type UploadReady, type UploadStart } from '../../src/account/protocol'
import { randomId } from '../auth/identity'
import { assertCustomerWrite, type CustomerPrincipal } from '../auth/session'
import type { ServiceContext } from '../context'
import { ApiFailure } from '../http'
import { controlBody, controlReservationBytes, digest, encoder, syncBatch, writeFencedChunk } from './storage'

export interface Reservation { account_id: string; upload_id: string; document_id: string; revision_id: string; request_digest: string; request_json: string; generation: string; descriptor_reserve: number; recovery_operation_id: string | null }
export async function reservation(principal: CustomerPrincipal, uploadId: string, context: ServiceContext): Promise<Reservation> {
  const row = await context.env.DB!.prepare('SELECT * FROM upload_reservations WHERE account_id = ? AND upload_id = ?').bind(principal.accountId, uploadId).first<Reservation>()
  if (!row) throw new ApiFailure('NOT_FOUND')
  return row
}
function insertReservation(db: D1Database, accountId: string, input: UploadStart, requestDigest: string, requestJson: string, generation: string, recoveryOperation: string | null = null) {
  return db.prepare('INSERT INTO upload_reservations(account_id,upload_id,document_id,revision_id,request_digest,request_json,generation,descriptor_reserve,recovery_operation_id) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(accountId, input.uploadId, input.documentId, input.revisionId, requestDigest, requestJson, generation, recoveryOperation ? 0 : input.metadataBytes, recoveryOperation)
}

function stageGeneration(db: D1Database, accountId: string, input: UploadStart, generation: string, expiresAt: number) {
  return [
    db.prepare("INSERT INTO storage_generations(account_id,id,upload_id,expires_at,state) VALUES (?,?,?,?,'staging')").bind(accountId, generation, input.uploadId, expiresAt),
    ...input.chunks.map(chunk => db.prepare("INSERT INTO upload_chunks(account_id,generation,chunk_index,object_key,cipher_bytes,cipher_digest,seed,marker,state) VALUES (?,?,?,?,?,?,?,?,'allocated')")
      .bind(accountId, generation, chunk.index, `sync/${randomId()}`, chunk.cipherBytes, chunk.cipherDigest, controlBody(0), controlBody(1))),
  ]
}

interface FreshUpload { uploadId: string; generation: string; expiresAt: number }

// The upload-batch schema admits only unique, single-chunk declarations to this path
export async function reserveFreshUploadGroup(principal: CustomerPrincipal, inputs: readonly UploadStart[], context: ServiceContext): Promise<FreshUpload[] | null> {
  const db = context.env.DB!, accountId = principal.accountId, expiresAt = context.now() + uploadReservationMs
  const prepared = await Promise.all(inputs.map(async input => {
    const requestJson = JSON.stringify(input)
    return { input, requestJson, requestDigest: await digest(encoder.encode(requestJson)), generation: randomId() }
  }))
  const identities = JSON.stringify(inputs.map(({ uploadId, revisionId }) => ({ uploadId, revisionId })))
  const statements = [db.prepare('INSERT OR IGNORE INTO quota_counters(scope) VALUES (?)').bind(accountId), db.prepare('INSERT OR IGNORE INTO account_sequences(account_id) VALUES (?)').bind(accountId)]
  for (const { input, requestDigest, requestJson, generation } of prepared) {
    statements.push(insertReservation(db, accountId, input, requestDigest, requestJson, generation), ...stageGeneration(db, accountId, input, generation, expiresAt))
  }
  const payloadBytes = inputs.reduce((sum, upload) => sum + upload.chunks[0].cipherBytes + controlReservationBytes, 0)
  const metadataBytes = inputs.reduce((sum, upload) => sum + upload.metadataBytes, 0)
  statements.push(db.prepare("UPDATE quota_counters SET payload_bytes=payload_bytes+?,reserved_metadata=reserved_metadata+? WHERE scope IN ('global',?)").bind(payloadBytes, metadataBytes, accountId))
  // Exact replays, recoveries, and revived generations belong to the individual reservation path
  const absent = `NOT EXISTS (SELECT 1 FROM json_each(?) j JOIN upload_reservations u ON u.account_id=?
    AND (u.upload_id=json_extract(j.value,'$.uploadId') OR u.revision_id=json_extract(j.value,'$.revisionId')))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) j JOIN recovery_revisions r ON r.account_id=?
    AND (r.upload_id=json_extract(j.value,'$.uploadId') OR r.revision_id=json_extract(j.value,'$.revisionId')))`
  try {
    await syncBatch(principal, absent, [identities, accountId, identities, accountId], statements, context, 'IDEMPOTENCY_MISMATCH')
  } catch (error) {
    if (error instanceof ApiFailure && error.code === 'IDEMPOTENCY_MISMATCH') return null
    throw error
  }
  context.checkpoint('sync.reservation.created')
  return prepared.map(({ input, generation }) => ({ uploadId: input.uploadId, generation, expiresAt }))
}

export async function finishFreshUploadGroup(principal: CustomerPrincipal, uploads: readonly FreshUpload[], context: ServiceContext): Promise<UploadReady[]> {
  const db = context.env.DB!, accountId = principal.accountId, group = JSON.stringify(uploads)
  // Every ready chunk must still belong to this exact live reservation and generation
  await syncBatch(principal, `(SELECT COUNT(*) FROM json_each(?) j
    JOIN upload_reservations u ON u.account_id=? AND u.upload_id=json_extract(j.value,'$.uploadId') AND u.generation=json_extract(j.value,'$.generation')
    JOIN storage_generations g ON g.id=u.generation AND g.account_id=u.account_id AND g.upload_id=u.upload_id
      AND (g.state='ready' OR (g.state='staging' AND g.expires_at>?)) AND g.expires_at=json_extract(j.value,'$.expiresAt')
    JOIN upload_chunks c ON c.generation=g.id AND c.account_id=u.account_id AND c.chunk_index=0 AND c.state='ready' AND c.released=0
    WHERE json_array_length(u.request_json,'$.chunks')=1)=?`, [group, accountId, context.now(), uploads.length], [
    db.prepare("UPDATE storage_generations SET state='ready' WHERE account_id=? AND id IN (SELECT json_extract(value,'$.generation') FROM json_each(?))").bind(accountId, group),
  ], context)
  context.checkpoint('sync.upload.finished')
  return uploads.map(({ uploadId, expiresAt }) => ({ version: 1, uploadId, expiresAt }))
}

export async function startUpload(principal: CustomerPrincipal, input: UploadStart, context: ServiceContext): Promise<UploadReady> {
  input = UploadStartSchema.parse(input)
  await assertCustomerWrite(principal, 'upload', context)
  const db = context.env.DB!, requestJson = JSON.stringify(input), requestDigest = await digest(encoder.encode(requestJson))
  const prior = await db.prepare('SELECT * FROM upload_reservations WHERE account_id = ? AND (upload_id = ? OR revision_id = ?)').bind(principal.accountId, input.uploadId, input.revisionId).first<Reservation>()
  if (prior && (prior.upload_id !== input.uploadId || prior.request_digest !== requestDigest)) throw new ApiFailure('IDEMPOTENCY_MISMATCH')
  if (prior) {
    const current = await db.prepare('SELECT state,expires_at FROM storage_generations WHERE id = ?').bind(prior.generation).first<{ state: string; expires_at: number }>()
    if (current && (current.state === 'ready' || (current.state === 'staging' && current.expires_at > context.now()))) return { version: 1, uploadId: input.uploadId, expiresAt: current.expires_at }
    if (current?.state !== 'closed') throw new ApiFailure('SERVICE_UNAVAILABLE', 1)
  }
  const recovery = await db.prepare('SELECT r.operation_id,r.descriptor,p.sealed,p.state FROM recovery_revisions r JOIN account_recoveries p ON p.account_id=r.account_id AND p.operation_id=r.operation_id WHERE r.account_id=? AND (r.upload_id=? OR r.revision_id=?)').bind(principal.accountId,input.uploadId,input.revisionId).first<{operation_id:string;descriptor:string;sealed:number;state:string}>()
  if (prior?.recovery_operation_id && !recovery) throw new ApiFailure('NOT_FOUND')
  if (recovery) {
    const descriptor = JSON.parse(recovery.descriptor)
    if (descriptor.uploadId !== input.uploadId || descriptor.revisionId !== input.revisionId || descriptor.documentId !== input.documentId || JSON.stringify(descriptor.chunks) !== JSON.stringify(input.chunks)) throw new ApiFailure('IDEMPOTENCY_MISMATCH')
    if (recovery.sealed || recovery.state !== 'pending') throw new ApiFailure('INTEGRITY_FAILED')
  }
  const generation = randomId(), expiresAt = context.now() + uploadReservationMs
  const statements = [db.prepare('INSERT OR IGNORE INTO quota_counters(scope) VALUES (?)').bind(principal.accountId), db.prepare('INSERT OR IGNORE INTO account_sequences(account_id) VALUES (?)').bind(principal.accountId)]
  if (!prior) statements.push(insertReservation(db, principal.accountId, input, requestDigest, requestJson, generation, recovery?.operation_id ?? null))
  else statements.push(db.prepare('UPDATE upload_reservations SET generation = ? WHERE account_id = ? AND upload_id = ?').bind(generation, principal.accountId, input.uploadId))
  statements.push(...stageGeneration(db, principal.accountId, input, generation, expiresAt))
  if (recovery) statements.push(db.prepare('UPDATE recovery_revisions SET staging_reserve=0 WHERE account_id=? AND upload_id=? AND operation_id=?').bind(principal.accountId,input.uploadId,recovery.operation_id))
  const payloadBytes = input.chunks.reduce((sum, chunk) => sum + chunk.cipherBytes + controlReservationBytes, 0)
  statements.push(db.prepare("UPDATE quota_counters SET payload_bytes = payload_bytes + ?, reserved_metadata = reserved_metadata + ? WHERE scope IN ('global',?)").bind(payloadBytes, prior || recovery ? 0 : input.metadataBytes, principal.accountId))
  const recoveryGuard = recovery ? "EXISTS(SELECT 1 FROM recovery_revisions r JOIN account_recoveries p ON p.account_id=r.account_id AND p.operation_id=r.operation_id WHERE r.account_id=? AND r.upload_id=? AND r.operation_id=? AND p.sealed=0 AND p.state='pending')" : 'NOT EXISTS(SELECT 1 FROM recovery_revisions WHERE account_id=? AND (upload_id=? OR revision_id=?))'
  const recoveryBindings = recovery ? [principal.accountId,input.uploadId,recovery.operation_id] : [principal.accountId,input.uploadId,input.revisionId]
  await syncBatch(principal, `(${recoveryGuard}) AND (` + (prior ? "EXISTS (SELECT 1 FROM upload_reservations u JOIN storage_generations g ON g.id = u.generation WHERE u.account_id = ? AND u.upload_id = ? AND g.id = ? AND g.state = 'closed')" : 'NOT EXISTS (SELECT 1 FROM upload_reservations WHERE account_id = ? AND (upload_id = ? OR revision_id = ?))') + ')', [...recoveryBindings, ...(prior ? [principal.accountId, input.uploadId, prior.generation] : [principal.accountId, input.uploadId, input.revisionId])], statements, context, 'IDEMPOTENCY_MISMATCH')
  context.checkpoint('sync.reservation.created')
  return { version: 1, uploadId: input.uploadId, expiresAt }
}
export async function putUploadChunk(principal: CustomerPrincipal, uploadId: string, index: number, request: Request, context: ServiceContext): Promise<void> {
  await assertCustomerWrite(principal, 'upload', context)
  const row = await reservation(principal, uploadId, context), input = JSON.parse(row.request_json) as UploadStart
  const chunk = input.chunks[index]
  if (!chunk) throw new ApiFailure('NOT_FOUND')
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream' || !request.body) throw new ApiFailure('INVALID_REQUEST')
  const reader = request.body.getReader(), bytes = new Uint8Array(chunk.cipherBytes)
  let size = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      if (size + next.value.length > bytes.length) { await reader.cancel().catch(() => {}); throw new ApiFailure('IDEMPOTENCY_MISMATCH') }
      bytes.set(next.value, size); size += next.value.length
    }
  } finally { reader.releaseLock() }
  if (size !== bytes.length) throw new ApiFailure('INTEGRITY_FAILED')
  await writeFencedChunk(principal, row.generation, index, bytes, context)
}
export async function finishUpload(principal: CustomerPrincipal, uploadId: string, context: ServiceContext): Promise<UploadReady> {
  await assertCustomerWrite(principal, 'upload', context)
  const db = context.env.DB!, row = await reservation(principal, uploadId, context)
  const input = JSON.parse(row.request_json) as UploadStart
  const generation = await db.prepare('SELECT expires_at FROM storage_generations WHERE id = ?').bind(row.generation).first<{ expires_at: number }>()
  await syncBatch(principal, `EXISTS (SELECT 1 FROM upload_reservations u JOIN storage_generations g ON g.id = u.generation WHERE u.account_id = ? AND u.upload_id = ? AND g.id = ? AND g.state IN ('staging','ready') AND (g.expires_at > ? OR g.state = 'ready')) AND (SELECT COUNT(*) FROM upload_chunks WHERE generation = ? AND state = 'ready') = ?`, [principal.accountId, uploadId, row.generation, context.now(), row.generation, input.chunks.length], [db.prepare("UPDATE storage_generations SET state = 'ready' WHERE id = ?").bind(row.generation)], context)
  context.checkpoint('sync.upload.finished')
  return { version: 1, uploadId, expiresAt: generation!.expires_at }
}
