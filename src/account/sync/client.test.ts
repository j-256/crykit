import { afterEach, expect, it, vi } from 'vitest'
import { installProfile, invalidateProfile, setProfileSession, profileAccess } from '../profile'
import { SyncClient, SyncError } from './client'

const accountId = 'AAAAAAAAAAAAAAAAAAAAAA'
const session = { accountId, username: 'synthetic', sessionId: 'BBBBBBBBBBBBBBBBBBBBBA', deviceId: 'CCCCCCCCCCCCCCCCCCCCCA', csrf: 'synthetic', authenticatedAt: 1 }
afterEach(() => { invalidateProfile(); vi.restoreAllMocks() })
it('backsOffAfterAnEdgeRateLimitWithoutTreatingItsHtmlAsCorruptAccountData', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>Too many requests</html>', { status: 429, headers: { 'retry-after': '10' } }))
  await expect(new SyncClient(token, new AbortController().signal).changes(null)).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 10_000 })
  expect(profileAccess(token)).toBe('connected')
})
it('retainsSyncRateLimitReferencesForSupport', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  const requestId = 'd679dff4-91ad-4e87-951a-d5198a772870'
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>Too many requests</html>', { status: 429, headers: { 'retry-after': '60', 'x-crykit-request-id': requestId } }))
  await expect(new SyncClient(token, new AbortController().signal).changes(null)).rejects.toMatchObject({ code: 'RATE_LIMITED', requestId, retryAfterMs: 60_000 })
})
it('reportsABodylessEdgeRateLimitWithoutCallingAccountDataCorrupt', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 429, headers: { 'retry-after': '30', 'x-crykit-request-id': 'synthetic-support' } }))
  await expect(new SyncClient(token, new AbortController().signal).changes(null)).rejects.toMatchObject({ code: 'RATE_LIMITED', requestId: 'synthetic-support', retryAfterMs: 30_000 })
})
it('boundsAndValidatesUntrustedPullResponses', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ version: 2 })))
  await expect(new SyncClient(token, new AbortController().signal).changes(null)).rejects.toMatchObject({ code: 'INTEGRITY_FAILED' })
  expect(fetch).toHaveBeenCalledWith('/api/v1/sync/changes', expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }))
  await expect(new SyncClient(token, new AbortController().signal).changes(null, 101)).rejects.toThrow()
  expect(fetch).toHaveBeenCalledTimes(1)
})
it('retainsRetryAfterAndNeverPublishesAStaleSessionResult', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', requestId: 'synthetic', retryAfterSeconds: 4 } }), { status: 429, headers: { 'retry-after': '7' } }))
  await expect(new SyncClient(token, new AbortController().signal).changes(null)).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 7000 })
  let finish!: (response: Response) => void
  vi.mocked(fetch).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const pending = new SyncClient(token, new AbortController().signal).changes(null)
  setProfileSession(token, { ...session, sessionId: 'DDDDDDDDDDDDDDDDDDDDDA' })
  finish(new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', requestId: 'synthetic' } }), { status: 401 }))
  await expect(pending).rejects.toThrow('PROFILE_SESSION_CHANGED')
  expect(profileAccess(token)).toBe('connected')
})
it('rejectsOversizedStreamBeforeMaterializingIt', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  let cancelled = false
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)) }, cancel() { cancelled = true } })))
  await expect(new SyncClient(token, new AbortController().signal).receipt(accountId)).rejects.toBeInstanceOf(SyncError)
  expect(cancelled).toBe(true)
})
it('strictContinuationIsAcceptedOnlyOnCommitUnavailableResponses', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  const client = new SyncClient(token, new AbortController().signal)
  const continuation = { mutationId: accountId, requestDigest: 'A'.repeat(43), workId: session.sessionId, expiresAt: 10000, processed: 48 }
  const response = (code: string, evidence: unknown) => new Response(JSON.stringify({ error: { code, requestId: 'synthetic', retryAfterSeconds: 1, continuation: evidence } }), { status: 503 })
  const mock = vi.spyOn(globalThis, 'fetch')
  mock.mockResolvedValueOnce(response('SERVICE_UNAVAILABLE', continuation))
  await expect(client.commit({ version: 1, mutationId: accountId, revisions: [], heads: [{ documentId: accountId, revisionId: session.sessionId }], expected: [{ documentId: accountId, revisionId: null }] })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', continuation, retryAfterMs: 1000 })
  for (const [code, evidence] of [['SERVICE_UNAVAILABLE', { ...continuation, extra: true }], ['QUOTA_EXCEEDED', continuation]] as const) {
    mock.mockResolvedValueOnce(response(code, evidence))
    await expect(client.commit({ version: 1, mutationId: accountId, revisions: [], heads: [{ documentId: accountId, revisionId: session.sessionId }], expected: [{ documentId: accountId, revisionId: null }] })).rejects.toThrow('INTEGRITY_FAILED')
  }
  mock.mockResolvedValueOnce(response('SERVICE_UNAVAILABLE', continuation))
  await expect(client.receipt(accountId)).rejects.toThrow('INTEGRITY_FAILED')
})

const documentId = session.deviceId
const transition = { version: 1, kind: 'mutation-transition', accountId, mutationId: accountId, requestDigest: 'A'.repeat(43), receipt: { version: 1, mutationId: accountId, sequence: 1, publicationEpoch: 1, heads: [] }, previousPublicationEpoch: 0, documents: [{ documentId, before: null, after: null }, { documentId: accountId, before: null, after: null }] }
it('associates transition account, mutation and ordered complete coverage', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  const client = new SyncClient(token, new AbortController().signal)
  const mock = vi.spyOn(globalThis, 'fetch')
  for (const patch of [{ accountId: documentId }, { mutationId: documentId, receipt: { ...transition.receipt, mutationId: documentId } }, { documents: [...transition.documents].reverse() }, { documents: transition.documents.slice(1) }, { documents: [...transition.documents, transition.documents[0]] }, { extra: true }, { version: 2 }]) {
    mock.mockResolvedValueOnce(new Response(JSON.stringify({ ...transition, ...patch })))
    await expect(client.mutationTransition(accountId, [documentId, accountId])).rejects.toThrow('INTEGRITY_FAILED')
  }
  mock.mockResolvedValueOnce(new Response(JSON.stringify(transition)))
  await expect(client.mutationTransition(accountId, [documentId, accountId])).resolves.toEqual(transition)
  expect(mock).toHaveBeenLastCalledWith(`/api/v1/sync/mutations/${accountId}/transition?document=${documentId}&document=${accountId}`, expect.objectContaining({ cache: 'no-store', credentials: 'same-origin' }))
  for (const reason of ['unknown-mutation', 'history-unavailable']) {
    const response = { version: 1, kind: 'mutation-transition-unavailable', mutationId: accountId, reason }
    mock.mockResolvedValueOnce(new Response(JSON.stringify(response)))
    await expect(client.mutationTransition(accountId, [documentId])).resolves.toEqual(response)
    mock.mockResolvedValueOnce(new Response(JSON.stringify({ ...response, mutationId: documentId })))
    await expect(client.mutationTransition(accountId, [documentId])).rejects.toThrow('INTEGRITY_FAILED')
  }
  const count = mock.mock.calls.length
  for (const ids of [[], [documentId, documentId], ['bad'], Array(33).fill(documentId)]) await expect(client.mutationTransition(accountId, ids)).rejects.toThrow()
  await expect(client.mutationTransition('bad', [documentId])).rejects.toThrow()
  expect(mock).toHaveBeenCalledTimes(count)
})
it('bounds transition streaming, permits exact byte budget and rejects cold offline', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  const client = new SyncClient(token, new AbortController().signal)
  const mock = vi.spyOn(globalThis, 'fetch')
  const body = JSON.stringify(transition)
  mock.mockResolvedValueOnce(new Response(body.padEnd(8192)))
  await expect(client.mutationTransition(accountId, [documentId, accountId])).resolves.toEqual(transition)
  let cancelled = false
  mock.mockResolvedValueOnce(new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(8193)) }, cancel() { cancelled = true } })))
  await expect(client.mutationTransition(accountId, [documentId])).rejects.toThrow('INTEGRITY_FAILED')
  expect(cancelled).toBe(true)
  mock.mockRejectedValueOnce(new TypeError('offline'))
  await expect(client.mutationTransition(accountId, [documentId])).rejects.toThrow('offline')
})
it.each(['renew', 'switch', 'abort'] as const)('fences %s during transition streaming and after transport parsing', async mode => {
  for (const phase of ['stream', 'parse']) {
    const token = installProfile(accountId, new Uint8Array(32), session)
    const controller = new AbortController()
    const change = () => { if (mode === 'renew') setProfileSession(token, { ...session }); else if (mode === 'switch') invalidateProfile(); else controller.abort(new Error('caller aborted')) }
    const body = JSON.stringify(transition)
    const mock = vi.spyOn(globalThis, 'fetch')
    if (phase === 'stream') mock.mockResolvedValueOnce(new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode(body)) }, pull(stream) { change(); stream.close() } })))
    else {
      mock.mockResolvedValueOnce(new Response(body))
      const parse = JSON.parse
      vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => { const result = parse(text, reviver); if (text === body) change(); return result })
    }
    await expect(new SyncClient(token, controller.signal).mutationTransition(accountId, [documentId, accountId])).rejects.toThrow(mode === 'renew' ? 'PROFILE_SESSION_CHANGED' : mode === 'switch' ? 'PROFILE_CHANGED' : 'caller aborted')
    vi.restoreAllMocks()
    invalidateProfile()
  }
})
it('rejects renewal in the final return continuation after the outer session check', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  const body = JSON.stringify(transition), parse = JSON.parse
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(body))
  vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
    const result = parse(text, reviver)
    if (text === body) queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => setProfileSession(token, { ...session })))))
    return result
  })
  await expect(new SyncClient(token, new AbortController().signal).mutationTransition(accountId, [documentId, accountId])).rejects.toThrow('PROFILE_SESSION_CHANGED')
})
it('distinguishes structured remote upload failure from malformed local response evidence', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session), client = new SyncClient(token, new AbortController().signal)
  const mock = vi.spyOn(globalThis, 'fetch')
  mock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'INTEGRITY_FAILED', requestId: 'synthetic' } }), { status: 409 }))
  await expect(client.finishUpload(accountId)).rejects.toMatchObject({ code: 'INTEGRITY_FAILED', remoteResponse: true })
  for (const response of [new Response('{', { status: 409 }), new Response(JSON.stringify({ error: { code: 'INTEGRITY_FAILED' } }), { status: 409 }), new Response(JSON.stringify({ version: 2 }))]) {
    mock.mockResolvedValueOnce(response)
    await expect(client.finishUpload(accountId)).rejects.toMatchObject({ code: 'INTEGRITY_FAILED', remoteResponse: false })
  }
})

const recoveryDescriptor = { format: 1 as const, accountId, documentId, revisionId: documentId, parents: [], dependencies: [], protected: false, plainBytes: 16, keyEnvelope: { version: 1 as const, algorithm: 'xchacha20poly1305-ietf' as const, nonce: 'A'.repeat(32), ciphertext: 'A'.repeat(64) }, streamHeader: 'A'.repeat(32), uploadId: documentId, chunks: [{ index: 0, cipherBytes: 33, cipherDigest: 'A'.repeat(43) }] }
const recoveryPoint = { version: 1, operationId: accountId, state: 'pending', sealed: false, reservedBytes: 33, admittedBytes: 18000, revisions: [recoveryDescriptor], createdAt: 1, completedAt: null, expiresAt: null, mutationId: null, acceptedAt: null }
it('decodes a bounded window rooted at the exact requested account revision', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  const client = new SyncClient(token, new AbortController().signal)
  const roots = [{ documentId, revisionId: documentId, payload: true }]
  const input = { version: 1 as const, roots, descriptors: 1, chunks: 1 }
  const part = { index: 0, ciphertext: 'A'.repeat(44) }
  const reply = (descriptor = recoveryDescriptor, chunks = [part]) => Response.json({ version: 1, entries: [{ descriptor, chunks }] })
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(reply())
  await expect(client.revisionWindow(input)).resolves.toEqual(new Map([[documentId, { descriptor: recoveryDescriptor, chunks: new Map([[0, new Uint8Array(33)]]) }]]))
  expect(fetch).toHaveBeenCalledWith('/api/v1/sync/revision-window', expect.objectContaining({ method: 'POST', cache: 'no-store', headers: expect.objectContaining({ 'x-csrf-token': session.csrf }) }))
  for (const response of [reply({ ...recoveryDescriptor, accountId: documentId }), reply({ ...recoveryDescriptor, revisionId: accountId }), reply(recoveryDescriptor, [{ ...part, ciphertext: 'A'.repeat(43) }]), reply(recoveryDescriptor, [part, part])]) {
    fetch.mockResolvedValueOnce(response)
    await expect(client.revisionWindow(input)).rejects.toMatchObject({ code: 'INTEGRITY_FAILED' })
  }
  fetch.mockResolvedValueOnce(reply())
  await expect(client.revisionWindow({ ...input, roots: [{ ...roots[0], payload: false }] })).rejects.toMatchObject({ code: 'INTEGRITY_FAILED' })
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'HEAD_CONFLICT', requestId: 'epoch-moved' } }, { status: 409 }))
  await expect(client.revisionWindow(input)).resolves.toBeNull()
  fetch.mockResolvedValueOnce(reply())
  await expect(client.revisionWindow(input)).resolves.toBeInstanceOf(Map)
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'NOT_FOUND', requestId: 'old-service' } }, { status: 404 }))
  await expect(client.revisionWindow(input)).resolves.toBeNull()
  await expect(client.revisionWindow(input)).resolves.toBeNull()
  expect(fetch).toHaveBeenCalledTimes(9)
})

it('validates exact window parts and keeps discovery available on an older Worker', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  const client = new SyncClient(token, new AbortController().signal)
  const root = { documentId, revisionId: documentId, payload: true }
  const request = { version: 1 as const, descriptors: 1, chunks: 1 }
  const input = { ...request, kind: 'exact' as const, roots: [{ ...root, missingChunks: [0] }] }
  const reply = (descriptor = recoveryDescriptor) => Response.json({ version: 1, entries: [{ descriptor, chunks: [{ index: 0, ciphertext: 'A'.repeat(44) }] }] })
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(reply())
  await expect(client.revisionWindow(input)).resolves.toBeInstanceOf(Map)
  fetch.mockResolvedValueOnce(reply())
  await expect(client.revisionWindow({ ...input, roots: [{ ...root, missingChunks: [1] }] })).rejects.toMatchObject({ code: 'INTEGRITY_FAILED' })
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'INVALID_REQUEST', requestId: 'old-window-route' } }, { status: 400 }))
  await expect(client.revisionWindow(input)).resolves.toBeNull()
  await expect(client.revisionWindow(input)).resolves.toBeNull()
  fetch.mockResolvedValueOnce(reply())
  await expect(client.revisionWindow({ ...request, roots: [root] })).resolves.toBeInstanceOf(Map)
  expect(fetch).toHaveBeenCalledTimes(4)
})

it('narrows wide discovery when an older Worker rejects its root count', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  const client = new SyncClient(token, new AbortController().signal)
  const roots = Array.from({ length: 6 }, (_, index) => ({
    documentId, revisionId: String.fromCharCode(65 + index).repeat(21) + 'A', payload: true,
  }))
  const request = { version: 1 as const, roots, descriptors: 8, chunks: 8 }
  const empty = () => Response.json({ version: 1, entries: [] })
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ error: { code: 'INVALID_REQUEST', requestId: 'old-root-bound' } }, { status: 400 }))
    .mockResolvedValueOnce(empty()).mockResolvedValueOnce(empty())
  await expect(client.revisionWindow(request)).resolves.toEqual(new Map())
  await expect(client.revisionWindow(request)).resolves.toEqual(new Map())
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).roots)).toEqual([roots, roots.slice(0, 4), roots.slice(0, 4)])
})

it('retries discovery on an older Worker that rejects payload presence hints', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session)
  const client = new SyncClient(token, new AbortController().signal)
  const input = { version: 1 as const, roots: [{ documentId, revisionId: documentId, payload: true }], descriptors: 1, chunks: 1, presentPayloads: [documentId] }
  const reply = () => Response.json({ version: 1, entries: [{ descriptor: recoveryDescriptor, chunks: [] }] })
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ error: { code: 'INVALID_REQUEST', requestId: 'old-hint' } }, { status: 400 }))
    .mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply())
  await expect(client.revisionWindow(input)).resolves.toBeInstanceOf(Map)
  await expect(client.revisionWindow(input)).resolves.toBeInstanceOf(Map)
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).presentPayloads)).toEqual([[documentId], undefined, undefined])
})

it('associatesRecoveryResponsesWithTheRequestedOperationAndAccount', async () => {
  const token = installProfile(accountId,new Uint8Array(32),session), client = new SyncClient(token,new AbortController().signal)
  const mock = vi.spyOn(globalThis,'fetch')
  mock.mockResolvedValueOnce(Response.json({...recoveryPoint,operationId:documentId}))
  await expect(client.sealRecovery(accountId)).rejects.toThrow('INTEGRITY_FAILED')
  mock.mockResolvedValueOnce(Response.json({version:1,points:[{...recoveryPoint,revisions:[{...recoveryDescriptor,accountId:documentId}]}]}))
  await expect(client.listRecoveries()).rejects.toThrow('INTEGRITY_FAILED')
  mock.mockResolvedValueOnce(Response.json(recoveryPoint))
  await expect(client.reserveRecovery({version:1,operationId:accountId,revisions:[recoveryDescriptor],reservedBytes:33})).resolves.toEqual(recoveryPoint)
  expect(mock).toHaveBeenLastCalledWith('/api/v1/sync/recoveries',expect.objectContaining({method:'POST',headers:expect.objectContaining({'x-csrf-token':'synthetic'})}))
})
it('rejectsRecoveryResultsWhenTheSessionChangesDuringParsing', async () => {
  const token = installProfile(accountId,new Uint8Array(32),session), client = new SyncClient(token,new AbortController().signal)
  vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(Response.json(recoveryPoint))
  const parse = JSON.parse
  vi.spyOn(JSON,'parse').mockImplementation((text,...rest)=>{
    const result = parse(text,...rest)
    if(result?.operationId===accountId) setProfileSession(token,{...session})
    return result
  })
  await expect(client.sealRecovery(accountId)).rejects.toThrow('PROFILE_SESSION_CHANGED')
})

it('acceptsTerminalRecoveryProofOnlyForTheRequestedOperationAndKnownProtocolState', async () => {
  const token = installProfile(accountId, new Uint8Array(32), session), client = new SyncClient(token, new AbortController().signal)
  const request = vi.spyOn(globalThis, 'fetch')
  for (const value of [{ version: 1, operationId: documentId, status: 'retired' }, { version: 1, operationId: accountId, status: 'missing' }, { version: 2, operationId: accountId, status: 'retired' }]) {
    request.mockResolvedValueOnce(Response.json(value))
    await expect(client.recoveryOperationStatus(accountId)).rejects.toThrow('INTEGRITY_FAILED')
  }
  request.mockResolvedValueOnce(Response.json({ version: 1, operationId: accountId, status: 'retired' }))
  await expect(client.recoveryOperationStatus(accountId)).resolves.toEqual({ version: 1, operationId: accountId, status: 'retired' })
  expect(request).toHaveBeenLastCalledWith(`/api/v1/sync/recoveries/${accountId}/status`, expect.objectContaining({ method: 'GET' }))
})
