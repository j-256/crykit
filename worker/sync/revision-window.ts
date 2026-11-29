import { RevisionDescriptorSchema, type RevisionDescriptor } from '../../src/account/protocol'
import {
  maxRevisionWindowChunkBytes, maxRevisionWindowCiphertextBytes, maxRevisionWindowDescriptorBytes,
  maxRevisionWindowResponseBytes, type RevisionWindowRequest, type RevisionWindowResponse,
} from '../../src/account/revision-window-protocol'
import { encode } from '../auth/identity'
import type { CustomerPrincipal } from '../auth/session'
import type { ServiceContext } from '../context'
import { ApiFailure } from '../http'
import { encodedBytes, readReadyChunk, syncBatch } from './storage'

type Visit = RevisionWindowRequest['roots'][number]
type WindowEntry = RevisionWindowResponse['entries'][number]
type PartRequest = RevisionDescriptor['chunks'][number] & Pick<RevisionDescriptor, 'documentId' | 'revisionId' | 'uploadId'>
interface ReadyPart extends PartRequest { generation: string; objectKey: string }
type RevisionRow = Pick<Visit, 'documentId' | 'revisionId'> & { stored: string; uploadId: string }
interface SelectedEntry { wire: WindowEntry; stored: string }

// Serial chains reveal only one next identity per query; bound database subrequests independently of result size
const maxDiscoveryQueries = 24
const discoveryBatchSize = 8
// The shared base64 helper spreads bytes onto the stack; aligned blocks preserve canonical unpadded output
const encodingBlockBytes = 24 * 1024
const concurrentPartReads = 4
const identity = ({ documentId, revisionId }: Pick<Visit, 'documentId' | 'revisionId'>) => `${documentId}:${revisionId}`

function encodePart(bytes: Uint8Array): string {
  let result = ''
  for (let offset = 0; offset < bytes.length; offset += encodingBlockBytes) {
    result += encode(bytes.subarray(offset, offset + encodingBlockBytes))
  }
  return result
}

async function readDescriptors(principal: CustomerPrincipal, visits: readonly Visit[], context: ServiceContext) {
  return (await context.env.DB!.prepare(`SELECT r.document_id AS documentId,r.revision_id AS revisionId,r.upload_id AS uploadId,r.descriptor AS stored
    FROM json_each(?) v JOIN sync_revisions r ON r.account_id=? AND r.revision_id=json_extract(v.value,'$.revisionId')
    AND r.document_id=json_extract(v.value,'$.documentId') WHERE length(CAST(r.descriptor AS BLOB)) <= ?`)
    .bind(JSON.stringify(visits), principal.accountId, maxRevisionWindowDescriptorBytes).all<RevisionRow>()).results
}

async function discover(principal: CustomerPrincipal, input: RevisionWindowRequest, context: ServiceContext) {
  const exact = input.kind === 'exact'
  const presentPayloads = new Set(input.presentPayloads)
  const pending = [...input.roots].reverse()
  const selected = new Map<string, SelectedEntry>()
  const cache = new Map<string, RevisionRow | null>()
  const visited = new Map<string, boolean>()
  const parts: PartRequest[] = []
  // Lookahead may inspect siblings that a newly discovered descendant displaces
  const candidateLimit = Math.max(input.roots.length, input.descriptors * 2)
  let descriptorBytes = 0, partBytes = 0, discoveryQueries = 0
  if (exact) {
    // Exact roots already have local metadata; no history edge may displace a requested sibling
    for (const visit of input.roots) cache.set(identity(visit), null)
    for (const row of await readDescriptors(principal, input.roots, context)) cache.set(identity(row), row)
  }
  while (pending.length) {
    const visit = pending.pop()!, key = identity(visit)
    const prior = visited.get(key)
    if (prior === true || (prior === false && !visit.payload)) continue
    // Once the positive chunk allowance is full, only finish earlier metadata-only demand
    if (!exact && visit.payload && !presentPayloads.has(visit.revisionId) && input.chunks > 0 && parts.length === input.chunks) break
    visited.set(key, visit.payload)
    let entry = selected.get(key)
    if (!entry) {
      if (selected.size === input.descriptors) continue
      if (!cache.has(key)) {
        if (discoveryQueries === maxDiscoveryQueries || cache.size === candidateLimit) break
        discoveryQueries++
        const batch = new Map([[key, visit]])
        const lookahead = Math.min(discoveryBatchSize, input.descriptors - selected.size, candidateLimit - cache.size)
        for (let i = pending.length - 1; i >= 0 && batch.size < lookahead; i--) {
          const next = pending[i], nextKey = identity(next)
          if (!cache.has(nextKey) && !visited.has(nextKey)) batch.set(nextKey, next)
        }
        for (const nextKey of batch.keys()) cache.set(nextKey, null)
        for (const row of await readDescriptors(principal, [...batch.values()], context)) cache.set(identity(row), row)
      }
      const row = cache.get(key)
      if (!row) continue
      let descriptor: RevisionDescriptor
      try { descriptor = RevisionDescriptorSchema.parse(JSON.parse(row.stored)) }
      catch { continue }
      if (descriptor.accountId !== principal.accountId || identity(descriptor) !== key || descriptor.uploadId !== row.uploadId) continue
      const bytes = encodedBytes(descriptor)
      if (descriptorBytes + bytes > maxRevisionWindowDescriptorBytes) continue
      descriptorBytes += bytes
      entry = { stored: row.stored, wire: { descriptor, chunks: [] } }
      selected.set(key, entry)
    }

    const { descriptor } = entry.wire
    if (visit.payload) {
      // The hint can omit only ciphertext; exact metadata still expands the local walk's dependencies
      for (const chunk of presentPayloads.has(visit.revisionId) ? [] : descriptor.chunks) {
        if (parts.length === input.chunks) break
        if (exact && !visit.missingChunks?.includes(chunk.index)) continue
        if (chunk.cipherBytes > maxRevisionWindowChunkBytes || partBytes + chunk.cipherBytes > maxRevisionWindowCiphertextBytes) continue
        parts.push({ revisionId: descriptor.revisionId, documentId: descriptor.documentId, uploadId: descriptor.uploadId, ...chunk })
        partBytes += chunk.cipherBytes
      }
      if (!exact) pending.push(...descriptor.dependencies.map(ref => ({ ...ref, payload: true })))
    }
    if (exact) continue
    // Match the canonical stack order: parents are encountered first, and do not request ciphertext
    pending.push(...descriptor.parents.map(revisionId => ({ documentId: descriptor.documentId, revisionId, payload: false })))
  }
  return { selected, parts }
}

// Every candidate is tied to the descriptor's upload and to the currently owned ready generation
const readyPartJoins = `FROM json_each(?) p
  JOIN upload_reservations u ON u.account_id=? AND u.upload_id=json_extract(p.value,'$.uploadId')
    AND u.document_id=json_extract(p.value,'$.documentId') AND u.revision_id=json_extract(p.value,'$.revisionId')
  JOIN storage_generations g ON g.id=u.generation AND g.account_id=u.account_id AND g.upload_id=u.upload_id AND g.state='ready'
  JOIN upload_chunks c ON c.generation=g.id AND c.account_id=u.account_id
    AND c.chunk_index=json_extract(p.value,'$.index') AND c.cipher_bytes=json_extract(p.value,'$.cipherBytes')
    AND c.cipher_digest=json_extract(p.value,'$.cipherDigest') AND c.state='ready' AND c.released=0`

async function readyParts(principal: CustomerPrincipal, parts: PartRequest[], context: ServiceContext): Promise<ReadyPart[]> {
  if (!parts.length) return []
  const result = await context.env.DB!.prepare(`SELECT json_extract(p.value,'$.revisionId') AS revisionId,u.upload_id AS uploadId,
    u.document_id AS documentId,c.chunk_index AS 'index',c.cipher_bytes AS cipherBytes,c.cipher_digest AS cipherDigest,
    g.id AS generation,c.object_key AS objectKey ${readyPartJoins} ORDER BY CAST(p.key AS INTEGER)`)
    .bind(JSON.stringify(parts), principal.accountId).all<ReadyPart>()
  return result.results
}

export async function revisionWindow(principal: CustomerPrincipal, input: RevisionWindowRequest, context: ServiceContext): Promise<RevisionWindowResponse> {
  const db = context.env.DB!, { accountId } = principal
  const epoch = (await db.prepare('SELECT publication_epoch FROM account_sequences WHERE account_id=?')
    .bind(accountId).first<number>('publication_epoch')) ?? 0
  const { selected, parts } = await discover(principal, input, context)
  const ready = await readyParts(principal, parts, context)
  const delivered: ReadyPart[] = []
  let omittedParts = parts.length - ready.length
  for (let offset = 0; offset < ready.length; offset += concurrentPartReads) {
    const batch = ready.slice(offset, offset + concurrentPartReads)
    const reads = await Promise.allSettled(batch.map(part =>
      readReadyChunk({ object_key: part.objectKey, cipher_bytes: part.cipherBytes, cipher_digest: part.cipherDigest }, context)))
    for (const [index, read] of reads.entries()) {
      if (read.status === 'rejected') {
        // An optional failed read leaves the canonical single request to reproduce its own outcome
        omittedParts++
        continue
      }
      const part = batch[index]
      selected.get(identity(part))!.wire.chunks.push({ index: part.index, ciphertext: encodePart(read.value) })
      delivered.push(part)
    }
  }

  const response: RevisionWindowResponse = { version: 1, entries: [...selected.values()].map(({ wire }) => wire) }
  const responseBytes = encodedBytes(response)
  if (responseBytes > maxRevisionWindowResponseBytes) throw new ApiFailure('SERVICE_UNAVAILABLE')
  if (omittedParts) context.emit({ operation: 'sync', stage: 'revision-window-omitted', attempt: omittedParts, bytes: responseBytes })
  const descriptors = [...selected.values()].map(({ stored, wire: { descriptor: { documentId, revisionId, uploadId } } }) => ({ documentId, revisionId, uploadId, stored }))
  // Metadata-only ancestors can outlive their ciphertext. Recheck exact rows and every delivered generation
  // together with live session and epoch after R2 work; JSON table inputs keep the binding count constant
  await syncBatch(principal, `COALESCE((SELECT publication_epoch FROM account_sequences WHERE account_id=?),0)=?
    AND NOT EXISTS (SELECT 1 FROM json_each(?) v LEFT JOIN sync_revisions r
      ON r.account_id=? AND r.revision_id=json_extract(v.value,'$.revisionId')
      WHERE r.document_id IS NOT json_extract(v.value,'$.documentId') OR r.upload_id IS NOT json_extract(v.value,'$.uploadId')
        OR r.descriptor IS NOT json_extract(v.value,'$.stored'))
    AND (SELECT COUNT(*) ${readyPartJoins}
      WHERE g.id=json_extract(p.value,'$.generation') AND c.object_key=json_extract(p.value,'$.objectKey'))=?`,
  [accountId, epoch, JSON.stringify(descriptors), accountId, JSON.stringify(delivered), accountId, delivered.length], [], context, 'HEAD_CONFLICT', false, false)
  return response
}
