import { maxCommitJsonBytes, wireVersion } from '../../src/account/protocol'
import { UploadBatchRequestSchema } from '../../src/account/upload-batch-protocol'
import { admitCloudWork, cloudWorkCost } from '../admission'
import type { CustomerPrincipal } from '../auth/session'
import type { ServiceContext } from '../context'
import { ApiFailure, jsonResponse, readJson } from '../http'
import { decode, digest, syncBatch, writeFencedChunk } from './storage'
import { finishFreshUploadGroup, finishUpload, putUploadChunk, reserveFreshUploadGroup, startUpload } from './uploads'

export async function handleUploadBatch(request: Request, principal: CustomerPrincipal, context: ServiceContext): Promise<Response> {
  const input = await readJson(request, UploadBatchRequestSchema, maxCommitJsonBytes)
  if (input.kind === 'readiness') {
    await admitCloudWork(principal, cloudWorkCost.finishUpload * input.uploads.length, context)
    // A previous finish is only ready for the current generation. An incomplete or retired
    // generation returns false so the exact existing revival path owns any further writes
    const observation = context.env.DB!.prepare(`
      SELECT j.value AS uploadId,
        EXISTS (
          SELECT 1 FROM upload_reservations u JOIN storage_generations g
            ON g.id = u.generation AND g.account_id = u.account_id
          WHERE u.account_id = ? AND u.upload_id = j.value AND g.state = 'ready'
            AND (SELECT COUNT(*) FROM upload_chunks c WHERE c.generation = g.id AND c.state = 'ready') = json_array_length(u.request_json, '$.chunks')
        ) AS ready
      FROM json_each(?) j ORDER BY j.key
    `).bind(principal.accountId, JSON.stringify(input.uploads))
    const [result] = await syncBatch(principal, '1', [], [observation], context, 'FORBIDDEN', true, false)
    const uploads = (result.results as { uploadId: string; ready: number }[]).map(row => ({ uploadId: row.uploadId, ready: row.ready === 1 }))
    return jsonResponse({ version: wireVersion, kind: input.kind, uploads })
  }

  const workPerItem = cloudWorkCost.uploadReservation + 1 + cloudWorkCost.uploadChunk + cloudWorkCost.finishUpload
  await admitCloudWork(principal, workPerItem * input.items.length, context)
  const items = await Promise.all(input.items.map(async ({ start, ciphertext }) => {
    const bytes = decode(ciphertext)
    if (await digest(bytes) !== start.chunks[0].cipherDigest) throw new ApiFailure('IDEMPOTENCY_MISMATCH')
    return { start, bytes }
  }))
  const fresh = await reserveFreshUploadGroup(principal, items.map(item => item.start), context)
  // Drain every operation before reporting a partial R2 failure; retries keep the exact generations
  if (fresh) {
    const writes = await Promise.allSettled(fresh.map(({ generation }, index) => writeFencedChunk(principal, generation, 0, items[index].bytes, context)))
    for (const write of writes) if (write.status === 'rejected') {
      if (write.reason instanceof ApiFailure && write.reason.code === 'NOT_FOUND') throw new ApiFailure('SERVICE_UNAVAILABLE', 1)
      throw write.reason
    }
    return jsonResponse({ version: wireVersion, kind: input.kind, uploads: await finishFreshUploadGroup(principal, fresh, context) })
  }
  // Existing reservations retain their original idempotency and recovery checks
  const settled = await Promise.allSettled(items.map(async ({ start, bytes }) => {
    await startUpload(principal, start, context)
    const body = new Request(request.url, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) })
    await putUploadChunk(principal, start.uploadId, 0, body, context)
    return finishUpload(principal, start.uploadId, context)
  }))
  const uploads = settled.map(result => {
    if (result.status === 'fulfilled') return result.value
    // The client reserves NOT_FOUND for a server without this additive route
    if (result.reason instanceof ApiFailure && result.reason.code === 'NOT_FOUND') throw new ApiFailure('SERVICE_UNAVAILABLE', 1)
    throw result.reason
  })
  return jsonResponse({ version: wireVersion, kind: input.kind, uploads })
}
