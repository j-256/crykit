import { UploadBatchTransferResponseSchema, UploadBatchReadinessResponseSchema, UploadBatchRequestSchema, uploadBatchPath } from '../upload-batch-protocol'
import { RecoveryOperationStatusSchema, RecoverySupersessionSchema, RecoverySupersessionReceiptSchema, type RecoverySupersession, MAX_RECOVERY_RESPONSE_BYTES, RECOVERY_CONTROL_BYTES, RecoveryBindingSchema, RecoveryListSchema, RecoveryPointSchema, RecoveryRemovalSchema, RecoveryReserveSchema, type RecoveryBinding, type RecoveryPoint, type RecoveryReserve } from '../recovery-protocol'
import { CleanupPreviewSchema, CleanupResultSchema, type CleanupRequest } from '../storage-protocol'
import { z } from 'zod'
import { serviceNoticeRequest } from '../service-notice'
import { onProfileSessionChange, ProfileSessionChangedError, profileSignal, withProfileSession, type ProfileToken } from '../profile'
import { MutationTransitionDocumentsSchema, MutationTransitionResponseSchema, maxMutationTransitionResponseBytes, type MutationTransitionResponse, ApiErrorSchema, ChangePageSchema, CommitReceiptSchema, CommitRequestSchema, OpaqueIdSchema, RevisionDescriptorSchema, UploadReadySchema, UploadStartSchema, maxChangePageRevisions, maxChunks, maxCommitJsonBytes, maxCursorBytes, plainChunkBytes, streamOverheadBytes, type ChangePage, type CommitReceipt, type CommitRequest, type RevisionDescriptor, type UploadReady, type UploadStart } from '../protocol'
import { legacyRevisionWindowRoots, maxRevisionWindowResponseBytes, revisionWindowPath, RevisionWindowRequestSchema, RevisionWindowResponseSchema, type RevisionWindowRequest } from '../revision-window-protocol'
import { decodeRevisionWindow, type RevisionWindowEntry } from './decode-revision-window'

export const SYNC_REQUEST_TIMEOUT_MS = 30_000
const MAX_CHANGE_RESPONSE_BYTES = maxChangePageRevisions * maxCommitJsonBytes
const MAX_CHUNK_BYTES = plainChunkBytes + streamOverheadBytes
const utf8 = new TextEncoder()
const EDGE_RATE_LIMIT_RETRY_MS = 10_000
const legacyUploadBatchProfiles = new WeakSet<ProfileToken>()
const legacyExactWindowProfiles = new WeakSet<ProfileToken>()
const narrowWindowProfiles = new WeakSet<ProfileToken>()
const noPayloadHintProfiles = new WeakSet<ProfileToken>()
export class SyncError extends Error {
  constructor(readonly code: string, readonly retryAfterMs = 0, readonly continuation?: import('../protocol').CommitContinuation, readonly remoteResponse = false, readonly requestId?: string) { super(code) }
}
async function boundedBody(response: Response, maximum: number): Promise<Uint8Array> {
  if (!response.body) throw new SyncError('INTEGRITY_FAILED')
  const reader = response.body.getReader(), parts: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      length += next.value.byteLength
      if (length > maximum) throw new SyncError('INTEGRITY_FAILED')
      parts.push(next.value)
    }
    const result = new Uint8Array(length)
    let offset = 0
    for (const part of parts) { result.set(part, offset); offset += part.length }
    return result
  } finally { await reader.cancel(); reader.releaseLock() }
}
function indexPath(index: number): number { return z.number().int().min(0).max(maxChunks - 1).parse(index) }
function retryAfter(response: Response): number {
  const value = response.headers.get('retry-after')
  if (!value) return 0
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0
}

// Each request captures current session authority through body settlement; renewal alone changes that fence
export class SyncClient {
  private revisionWindowUnavailable = false
  constructor(private readonly token: ProfileToken, private readonly signal: AbortSignal) {}
  private async request(path: string, method = 'GET', body?: string | Uint8Array, maximum = maxCommitJsonBytes, timeoutMs = SYNC_REQUEST_TIMEOUT_MS): Promise<Uint8Array> {
    const signal = AbortSignal.any([this.signal, profileSignal(this.token), AbortSignal.timeout(timeoutMs)])
    const notice = serviceNoticeRequest(`sync:${method}:${path}`, signal)
    signal.throwIfAborted()
    return withProfileSession(this.token, async session => {
      const response = await fetch(`/api/v1/sync/${path}`, { method, signal, credentials: 'same-origin', cache: 'no-store', headers: { ...(body === undefined ? {} : { 'content-type': typeof body === 'string' ? 'application/json' : 'application/octet-stream' }), ...(method === 'GET' ? {} : { 'x-csrf-token': session.csrf }) }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : new Uint8Array(body) }) })
      signal.throwIfAborted()
      // A proxy can reject without a body; the HTTP status still establishes rate limiting
      const bytes = response.status === 429 && !response.body ? new Uint8Array() : await boundedBody(response, response.ok ? maximum : maxCommitJsonBytes)
      signal.throwIfAborted()
      if (!response.ok) {
        let value: z.infer<typeof ApiErrorSchema>
        try { value = ApiErrorSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))) }
        catch {
          // Edge rejection happens before CryKit and can return HTML or a different JSON body
          // Keep its retry floor without treating private stored content as corrupt
          if (response.status === 429) {
            const error = notice.failure(response, 'RATE_LIMITED')
            throw new SyncError('RATE_LIMITED', retryAfter(response) || EDGE_RATE_LIMIT_RETRY_MS, undefined, true, error.requestId)
          }
          throw new SyncError('INTEGRITY_FAILED')
        }
        if (value.error.continuation && (path !== 'commits' || method !== 'POST')) throw new SyncError('INTEGRITY_FAILED')
        const error = notice.failure(response, value.error.code, value.error.requestId, value.error.retryAfterSeconds)
        throw new SyncError(value.error.code, Math.max(retryAfter(response), (value.error.retryAfterSeconds ?? 0) * 1000), value.error.continuation, true, error.requestId)
      }
      notice.succeeded()
      return bytes
    })
  }
  private async json<T>(path: string, schema: z.ZodType<T>, method = 'GET', input?: unknown, maximum = maxCommitJsonBytes, timeoutMs = SYNC_REQUEST_TIMEOUT_MS): Promise<T> {
    const body = input === undefined ? undefined : JSON.stringify(input)
    if (body && utf8.encode(body).length > maxCommitJsonBytes) throw new SyncError('PAYLOAD_TOO_LARGE')
    const bytes = await this.request(path, method, body, maximum, timeoutMs)
    try { return schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))) }
    catch { throw new SyncError('INTEGRITY_FAILED') }
  }
  private async recoveryPointRequest(path: string, operationId: string, input: unknown): Promise<RecoveryPoint> {
    return withProfileSession(this.token, async () => {
      const result = await this.json(path, RecoveryPointSchema, 'POST', input, maxCommitJsonBytes + RECOVERY_CONTROL_BYTES)
      if (result.operationId !== operationId || result.revisions.some(r => r.accountId !== this.token.accountId)) throw new SyncError('INTEGRITY_FAILED')
      this.signal.throwIfAborted()
      return result
    })
  }
  reserveRecovery(input: RecoveryReserve): Promise<RecoveryPoint> {
    RecoveryReserveSchema.parse(input)
    return this.recoveryPointRequest('recoveries', input.operationId, input)
  }
  sealRecovery(operationId: string): Promise<RecoveryPoint> { return this.recoveryPointRequest(`recoveries/${OpaqueIdSchema.parse(operationId)}/seal`, operationId, { version: 1 }) }
  bindRecoveryPublication(input: RecoveryBinding): Promise<RecoveryPoint> {
    RecoveryBindingSchema.parse(input)
    return this.recoveryPointRequest(`recoveries/${input.operationId}/bind`, input.operationId, input)
  }
  completeRecovery(operationId: string): Promise<RecoveryPoint> { return this.recoveryPointRequest(`recoveries/${OpaqueIdSchema.parse(operationId)}/complete`, operationId, { version: 1 }) }
  async listRecoveries() {
    return withProfileSession(this.token, async () => {
      const result = await this.json('recoveries', RecoveryListSchema, 'GET', undefined, MAX_RECOVERY_RESPONSE_BYTES)
      if (result.points.some(point => point.revisions.some(r => r.accountId !== this.token.accountId))) throw new SyncError('INTEGRITY_FAILED')
      this.signal.throwIfAborted()
      return result
    })
  }
  async recoveryOperationStatus(operationId: string) {
    return withProfileSession(this.token, async () => {
      const result = await this.json(`recoveries/${OpaqueIdSchema.parse(operationId)}/status`, RecoveryOperationStatusSchema)
      if (result.operationId !== operationId) throw new SyncError('INTEGRITY_FAILED')
      this.signal.throwIfAborted()
      return result
    })
  }
  recoveryChunk(operationId: string, revisionId: string, index: number): Promise<Uint8Array> {
    return this.request(`recoveries/${OpaqueIdSchema.parse(operationId)}/revisions/${OpaqueIdSchema.parse(revisionId)}/chunks/${indexPath(index)}`, 'GET', undefined, MAX_CHUNK_BYTES)
  }
  async supersedeRecoveryPublication(input: RecoverySupersession) {
    RecoverySupersessionSchema.parse(input)
    return withProfileSession(this.token, async () => {
      const result = await this.json(`recoveries/${input.operationId}/supersede`, RecoverySupersessionReceiptSchema, 'POST', input)
      if (result.operationId !== input.operationId || result.successorOperationId !== input.successorOperationId || result.successorMutationId !== input.successorMutationId) throw new SyncError('INTEGRITY_FAILED')
      this.signal.throwIfAborted()
      return result
    })
  }
  private recoveryRemovalRequest(operationId: string, action: 'remove' | 'cancel') {
    return withProfileSession(this.token, async () => {
      const result = await this.json(`recoveries/${OpaqueIdSchema.parse(operationId)}/${action}`, RecoveryRemovalSchema, 'POST', { version: 1 })
      this.signal.throwIfAborted()
      return result
    })
  }
  removeRecovery(operationId: string) { return this.recoveryRemovalRequest(operationId, 'remove') }
  cancelRecoveryPreparation(operationId: string) { return this.recoveryRemovalRequest(operationId, 'cancel') }
  previewCleanup(ref: import('../../persistence/account-database').CipherRef) { return this.json('cleanup/preview', CleanupPreviewSchema, 'POST', { version: 1, ref }) }
  cleanup(input: CleanupRequest) { return this.json('cleanup', CleanupResultSchema, 'POST', input) }
  supportsUploadBatch(): boolean { return !legacyUploadBatchProfiles.has(this.token) }
  private async requestUploadBatch<T extends { uploads: readonly { uploadId: string }[] }>(input: z.infer<typeof UploadBatchRequestSchema>, schema: z.ZodType<T>, expected: readonly string[]): Promise<T | undefined> {
    const request = UploadBatchRequestSchema.parse(input)
    try {
      const result = await this.json(uploadBatchPath, schema, 'POST', request)
      if (result.uploads.length !== expected.length || result.uploads.some((upload, index) => upload.uploadId !== expected[index])) throw new SyncError('INTEGRITY_FAILED')
      return result
    } catch (error) {
      // This route distinguishes old-server absence from missing members and interrupted writes
      if (!(error instanceof SyncError && error.remoteResponse && error.code === 'NOT_FOUND')) throw error
      legacyUploadBatchProfiles.add(this.token)
    }
  }
  async transferUploadBatch(members: readonly { start: UploadStart; bytes: Uint8Array }[]): Promise<boolean> {
    const { getSodium, encodeBytes } = await import('../crypto/sodium')
    const sodium = await getSodium()
    const items = members.map(({ start, bytes }) => ({ start, ciphertext: encodeBytes(sodium, bytes) }))
    return !!await this.requestUploadBatch({ version: 1, kind: 'transfer', items }, UploadBatchTransferResponseSchema, members.map(({ start }) => start.uploadId))
  }
  async verifyUploadBatch(uploads: string[]): Promise<boolean | undefined> {
    const response = await this.requestUploadBatch({ version: 1, kind: 'readiness', uploads }, UploadBatchReadinessResponseSchema, uploads)
    return response?.uploads.every(upload => upload.ready)
  }
  startUpload(input: UploadStart): Promise<UploadReady> { UploadStartSchema.parse(input); return this.json('uploads', UploadReadySchema, 'POST', input) }
  async putChunk(uploadId: string, index: number, bytes: Uint8Array): Promise<void> {
    OpaqueIdSchema.parse(uploadId); indexPath(index)
    if (bytes.length < streamOverheadBytes || bytes.length > MAX_CHUNK_BYTES) throw new SyncError('PAYLOAD_TOO_LARGE')
    const response = await this.request(`uploads/${uploadId}/chunks/${index}`, 'PUT', bytes)
    try { z.strictObject({ version: z.literal(1), uploadId: z.literal(uploadId), index: z.literal(index) }).parse(JSON.parse(new TextDecoder().decode(response))) }
    catch { throw new SyncError('INTEGRITY_FAILED') }
  }
  finishUpload(uploadId: string): Promise<UploadReady> { return this.json(`uploads/${OpaqueIdSchema.parse(uploadId)}/finish`, UploadReadySchema, 'POST', { version: 1 }) }
  commit(input: CommitRequest): Promise<CommitReceipt> { CommitRequestSchema.parse(input); return this.json('commits', CommitReceiptSchema, 'POST', input) }
  async receipt(mutationId: string): Promise<CommitReceipt | null> {
    const value = await this.json(`mutations/${OpaqueIdSchema.parse(mutationId)}`, z.union([CommitReceiptSchema, z.strictObject({ unknown: z.literal(true) })]))
    return 'unknown' in value ? null : value
  }
  async mutationTransition(mutationId: string, documentIds: readonly string[]): Promise<MutationTransitionResponse> {
    OpaqueIdSchema.parse(mutationId)
    const documents = MutationTransitionDocumentsSchema.parse(documentIds)
    const query = new URLSearchParams(documents.map(id => ['document', id]))
    const signal = AbortSignal.any([this.signal, profileSignal(this.token)])
    // Renewal keeps the profile token, and can also occur between the outer fence and final return
    let sessionChanged = false
    const stop = onProfileSessionChange(this.token, () => { sessionChanged = true })
    try {
      // The transport fence ends before JSON parsing; retain exact session identity through association
      const result = await withProfileSession(this.token, async () => {
        const value = await this.json(`mutations/${mutationId}/transition?${query}`, MutationTransitionResponseSchema, 'GET', undefined, maxMutationTransitionResponseBytes)
        if (value.mutationId !== mutationId || (value.kind === 'mutation-transition' && (value.accountId !== this.token.accountId
          || value.documents.length !== documents.length || value.documents.some((row, index) => row.documentId !== documents[index])))) throw new SyncError('INTEGRITY_FAILED')
        signal.throwIfAborted()
        return value
      })
      signal.throwIfAborted()
      if (sessionChanged) throw new ProfileSessionChangedError()
      return result
    } finally { stop() }
  }
  async changes(cursor: string | null, limit?: number): Promise<ChangePage> {
    const query = new URLSearchParams()
    if (cursor !== null) { if (utf8.encode(cursor).length > maxCursorBytes) return Promise.reject(new SyncError('INVALID_REQUEST')); query.set('cursor', cursor) }
    if (limit !== undefined) query.set('limit', String(z.number().int().min(1).max(maxChangePageRevisions).parse(limit)))
    return this.json(`changes${query.size ? `?${query}` : ''}`, ChangePageSchema, 'GET', undefined, MAX_CHANGE_RESPONSE_BYTES)
  }
  async revisionWindow(input: RevisionWindowRequest, timeoutMs = SYNC_REQUEST_TIMEOUT_MS): Promise<ReadonlyMap<string, RevisionWindowEntry> | null> {
    if (this.revisionWindowUnavailable || input.kind === 'exact' && legacyExactWindowProfiles.has(this.token)) return null
    const discovery = input.kind === undefined
    const request = RevisionWindowRequestSchema.parse({
      ...input,
      ...(discovery && narrowWindowProfiles.has(this.token) ? { roots: input.roots.slice(0, legacyRevisionWindowRoots) } : {}),
      ...(noPayloadHintProfiles.has(this.token) ? { presentPayloads: undefined } : {}),
    })
    return withProfileSession(this.token, async () => {
      let result
      try { result = await this.json(revisionWindowPath, RevisionWindowResponseSchema, 'POST', request, maxRevisionWindowResponseBytes, timeoutMs) }
      catch (error) {
        if (!(error instanceof SyncError && error.remoteResponse)) throw error
        // A change during an optional prefetch does not establish a local publication conflict
        if (error.code === 'HEAD_CONFLICT') return null
        // An older window route can reject a valid exact request while still serving discovery
        if (error.code === 'INVALID_REQUEST') {
          if (!discovery) { legacyExactWindowProfiles.add(this.token); return null }
          if (request.presentPayloads) {
            noPayloadHintProfiles.add(this.token)
            return this.revisionWindow(request, timeoutMs)
          }
          if (request.roots.length > legacyRevisionWindowRoots) {
            narrowWindowProfiles.add(this.token)
            return this.revisionWindow(request, timeoutMs)
          }
        }
        // An older service has no window route; preserve the exact single-item transport
        if (error.code !== 'NOT_FOUND') throw error
        this.revisionWindowUnavailable = true
        return null
      }
      try { return decodeRevisionWindow(this.token.accountId, request, result) }
      catch { throw new SyncError('INTEGRITY_FAILED') }
    })
  }
  revision(revisionId: string): Promise<RevisionDescriptor> { return this.json(`revisions/${OpaqueIdSchema.parse(revisionId)}`, RevisionDescriptorSchema) }
  chunk(revisionId: string, index: number): Promise<Uint8Array> { return this.request(`revisions/${OpaqueIdSchema.parse(revisionId)}/chunks/${indexPath(index)}`, 'GET', undefined, MAX_CHUNK_BYTES) }
}
