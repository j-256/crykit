import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { maxDependencies, streamOverheadBytes, type RevisionDescriptor } from '../../src/account/protocol'
import { RevisionWindowResponseSchema, maxRevisionWindowChunkBytes, maxRevisionWindowCiphertextBytes, maxRevisionWindowDescriptorBytes, maxRevisionWindowRoots } from '../../src/account/revision-window-protocol'
import { createServiceFixture } from '../testing/service-fixture'
import { revisionWindow } from './revision-window'
import { command, customer, direct, fixture, id, measureFixtureReads, measurement, post, prepared } from './testing'

const endpoint = 'sync/revision-window'
const ref = ({ documentId, revisionId }: RevisionDescriptor) => ({ documentId, revisionId })
const visit = (descriptor: RevisionDescriptor, payload = true) => ({ ...ref(descriptor), payload })

it('serves an exact depth-first window with metadata-only parents and dependency payloads', async () => {
  const f = await fixture(), owner = await customer(f)
  const parent = await prepared(f, owner), dependency = await prepared(f, owner)
  const root = await prepared(f, owner, { documentId: parent.descriptor.documentId, parents: [parent.descriptor.revisionId], dependencies: [ref(dependency.descriptor)] })
  expect((await post(f, 'sync/commits', command([parent.descriptor, dependency.descriptor, root.descriptor], [ref(root.descriptor)], [{ documentId: root.descriptor.documentId, revisionId: null }]), owner.headers)).status).toBe(200)
  const response = await post(f, endpoint, { version: 1, roots: [visit(root.descriptor)], descriptors: 3, chunks: 2 }, owner.headers)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(RevisionWindowResponseSchema.parse(await response.json())).toEqual({ version: 1, entries: [
    { descriptor: root.descriptor, chunks: [{ index: 0, ciphertext: root.bytes.toString('base64url') }] },
    { descriptor: parent.descriptor, chunks: [] },
    { descriptor: dependency.descriptor, chunks: [{ index: 0, ciphertext: dependency.bytes.toString('base64url') }] },
  ] })
})

it('bounds revision window reads as unrelated history grows in the same account', async () => {
  const f = await fixture(), owner = await customer(f)
  const value = await prepared(f, owner)
  expect((await post(f, 'sync/commits', command([value.descriptor]), owner.headers)).status).toBe(200)
  const { principal, context } = await direct(f, owner)
  const measured = measureFixtureReads(f)
  async function readWindow() {
    measured.reset()
    const window = await revisionWindow(principal, { version: 1, roots: [visit(value.descriptor)], descriptors: 1, chunks: 1 },
      { ...context, env: { ...context.env, DB: measured.db } })
    expect(window.entries).toEqual([{ descriptor: value.descriptor, chunks: [{ index: 0, ciphertext: value.bytes.toString('base64url') }] }])
    expect(measured.rowsRead).toBeGreaterThan(0)
    return measured.rowsRead
  }
  // Warm the transfer counters before comparing identical authorized reads
  await readWindow()
  const before = await readWindow()
  const history: RevisionDescriptor[] = []
  for (let index = 0; index < 12; index++) history.push((await prepared(f, owner)).descriptor)
  expect((await post(f, 'sync/commits', command(history, [], []), owner.headers)).status).toBe(200)
  const after = await readWindow()
  await measurement('revision-window-history', { before, after, additionalRevisions: history.length })
  // An exact index range may also inspect the next key as the index grows
  expect(after).toBeLessThanOrEqual(before + 3)
})

it('rejects malformed or cross-origin requests and scopes missing and mismatched references to the signed-in account', async () => {
  const f = await fixture(), owner = await customer(f), other = await customer(f, 'windowother')
  const value = await prepared(f, owner)
  expect((await post(f, 'sync/commits', command([value.descriptor]), owner.headers)).status).toBe(200)
  const input = { version: 1, roots: [visit(value.descriptor)], descriptors: 4, chunks: 1 }
  expect((await post(f, endpoint, input)).status).toBe(401)
  expect((await post(f, endpoint, input, { ...owner.headers, origin: 'https://outside.example' })).status).toBe(403)
  expect((await post(f, endpoint, { ...input, roots: Array.from({ length: maxRevisionWindowRoots + 1 }, () => ({ documentId: id(), revisionId: id(), payload: true })) }, owner.headers)).status).toBe(400)
  expect((await post(f, endpoint, { ...input, descriptors: 49 }, owner.headers)).status).toBe(400)
  expect((await post(f, endpoint, { ...input, chunks: 17 }, owner.headers)).status).toBe(400)
  const wrongDocument = { ...input, roots: [{ ...input.roots[0], documentId: id() }] }
  for (const [request, session] of [[input, other.headers], [wrongDocument, owner.headers]] as const) {
    const response = await post(f, endpoint, request, session)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ version: 1, entries: [] })
  }
})

it('omits a corrupt speculative part and leaves the single chunk endpoint authoritative', async () => {
  const f = await fixture(), owner = await customer(f)
  const value = await prepared(f, owner), other = await prepared(f, owner)
  expect((await post(f, 'sync/commits', command([value.descriptor, other.descriptor]), owner.headers)).status).toBe(200)
  const key = await f.db.prepare('SELECT c.object_key FROM upload_chunks c JOIN upload_reservations u ON u.generation=c.generation WHERE u.account_id=? AND u.upload_id=?').bind(owner.accountId, value.descriptor.uploadId).first<string>('object_key')
  await f.objects.put(key!, randomBytes(value.bytes.length))
  const response = await post(f, endpoint, { version: 1, roots: [visit(value.descriptor), visit(other.descriptor)], descriptors: 2, chunks: 2 }, owner.headers)
  expect(response.status).toBe(200)
  expect(RevisionWindowResponseSchema.parse(await response.json()).entries).toEqual([
    { descriptor: value.descriptor, chunks: [] },
    { descriptor: other.descriptor, chunks: [{ index: 0, ciphertext: other.bytes.toString('base64url') }] },
  ])
  const single = await f.request(`/api/v1/sync/revisions/${value.descriptor.revisionId}/chunks/0`, { headers: owner.headers })
  expect((await single.json() as { error: { code: string } }).error.code).toBe('INTEGRITY_FAILED')
})

it('enforces requested descriptors and counts only bounded parts when prefetching large ciphertext', async () => {
  const f = await fixture(), owner = await customer(f)
  const parts = []
  for (const size of [maxRevisionWindowChunkBytes + 1, ...Array<number>(6).fill(maxRevisionWindowChunkBytes)]) {
    parts.push(await prepared(f, owner, { plainBytes: size - streamOverheadBytes }, randomBytes(size)))
  }
  const root = await prepared(f, owner, { dependencies: parts.map(({ descriptor: { documentId, revisionId } }) => ({ documentId, revisionId })) })
  expect((await post(f, 'sync/commits', command([...parts.map(x => x.descriptor), root.descriptor]), owner.headers)).status).toBe(200)
  const input = { version: 1, roots: [visit(root.descriptor)], descriptors: 1, chunks: 0 }
  const minimal = await post(f, endpoint, input, owner.headers)
  expect(await minimal.json()).toEqual({ version: 1, entries: [{ descriptor: root.descriptor, chunks: [] }] })
  const response = await post(f, endpoint, { ...input, descriptors: 8, chunks: 16 }, owner.headers)
  const result = RevisionWindowResponseSchema.parse(await response.json())
  expect(result.entries).toHaveLength(8)
  const bytes = result.entries.flatMap(entry => entry.chunks.map(part => Buffer.from(part.ciphertext, 'base64url').byteLength))
  expect(bytes).toEqual([root.bytes.length, ...Array<number>(5).fill(maxRevisionWindowChunkBytes)])
  expect(bytes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(maxRevisionWindowCiphertextBytes)
})

it('ends a filled positive window at the next payload while allowing metadata-only traversal without chunk allowance', async () => {
  const f = await fixture(), owner = await customer(f)
  const first = await prepared(f, owner), next = await prepared(f, owner), last = await prepared(f, owner)
  const root = await prepared(f, owner, { dependencies: [ref(first.descriptor), ref(next.descriptor)] })
  expect((await post(f, 'sync/commits', command([first.descriptor, next.descriptor, root.descriptor, last.descriptor]), owner.headers)).status).toBe(200)
  const input = { version: 1, roots: [visit(root.descriptor), visit(last.descriptor)], descriptors: 4, chunks: 2 }
  const bounded = RevisionWindowResponseSchema.parse(await (await post(f, endpoint, input, owner.headers)).json())
  expect(bounded.entries.map(entry => [entry.descriptor.revisionId, entry.chunks.length])).toEqual([[root.descriptor.revisionId, 1], [next.descriptor.revisionId, 1]])
  const metadata = RevisionWindowResponseSchema.parse(await (await post(f, endpoint, { ...input, chunks: 0 }, owner.headers)).json())
  expect(metadata.entries.map(entry => [entry.descriptor.revisionId, entry.chunks.length])).toEqual([
    [root.descriptor.revisionId, 0], [next.descriptor.revisionId, 0], [first.descriptor.revisionId, 0], [last.descriptor.revisionId, 0],
  ])
})

it('supports read-only account access with the normal authenticated read authority', async () => {
  const f = await fixture(), owner = await customer(f)
  const value = await prepared(f, owner)
  expect((await post(f, 'sync/commits', command([value.descriptor]), owner.headers)).status).toBe(200)
  await f.db.prepare("UPDATE accounts SET access='read-only' WHERE id=?").bind(owner.accountId).run()
  const response = await post(f, endpoint, { version: 1, roots: [visit(value.descriptor)], descriptors: 1, chunks: 1 }, owner.headers)
  expect(response.status).toBe(200)
  expect(RevisionWindowResponseSchema.parse(await response.json()).entries).toEqual([
    { descriptor: value.descriptor, chunks: [{ index: 0, ciphertext: value.bytes.toString('base64url') }] },
  ])
})

it.each(['session', 'publication epoch', 'storage generation'])('discards an in-flight window when %s changes before response', async boundary => {
  const f = await fixture(), owner = await customer(f)
  const value = await prepared(f, owner)
  expect((await post(f, 'sync/commits', command([value.descriptor], [], []), owner.headers)).status).toBe(200)
  const { principal, context } = await direct(f, owner)
  const get = async (key: string) => {
    const object = await f.objects.get(key)
    if (boundary === 'session') await f.db.prepare('UPDATE customer_sessions SET revoked_at=? WHERE id=?').bind(context.now(), principal.sessionId).run()
    if (boundary === 'publication epoch') await f.db.prepare('UPDATE account_sequences SET publication_epoch=publication_epoch+1 WHERE account_id=?').bind(owner.accountId).run()
    if (boundary === 'storage generation') await f.db.prepare("UPDATE storage_generations SET state='closing' WHERE upload_id=? AND account_id=?").bind(value.descriptor.uploadId, owner.accountId).run()
    return object
  }
  const env = { ...context.env, OBJECTS: { get } as R2Bucket }
  await expect(revisionWindow(principal, { version: 1, roots: [visit(value.descriptor)], descriptors: 1, chunks: 1 }, { ...context, env }))
    .rejects.toMatchObject({ code: boundary === 'session' ? 'AUTH_REQUIRED' : 'HEAD_CONFLICT' })
})

it('bounds the aggregate descriptor JSON across a deep metadata-only chain', async () => {
  const f = await fixture(), owner = await customer(f)
  const template = await prepared(f, owner)
  // Metadata may outlive its upload, so seed already archived rows without creating payloads
  const revisions = Array.from({ length: 22 }, id)
  const dependencies = Array.from({ length: maxDependencies }, () => ({ documentId: id(), revisionId: id() }))
  const descriptors = revisions.map((revisionId, index): RevisionDescriptor => ({
    ...template.descriptor, revisionId, uploadId: id(), dependencies,
    parents: index + 1 < revisions.length ? [revisions[index + 1]] : [],
  }))
  await f.db.batch(descriptors.map(descriptor => f.db.prepare(
    'INSERT INTO sync_revisions(account_id,revision_id,document_id,upload_id,descriptor,protected) VALUES (?,?,?,?,?,0)',
  ).bind(owner.accountId, descriptor.revisionId, descriptor.documentId, descriptor.uploadId, JSON.stringify(descriptor))))
  const response = await post(f, endpoint, { version: 1, roots: [visit(descriptors[0], false)], descriptors: 48, chunks: 16 }, owner.headers)
  const window = RevisionWindowResponseSchema.parse(await response.json())
  const bytes = window.entries.reduce((size, entry) => size + Buffer.byteLength(JSON.stringify(entry.descriptor)), 0)
  expect(window.entries.length).toBeGreaterThan(1)
  expect(window.entries.every(entry => entry.chunks.length === 0)).toBe(true)
  expect(window.entries.map(entry => entry.descriptor.revisionId)).toEqual(revisions.slice(0, window.entries.length))
  expect(bytes).toBeLessThanOrEqual(maxRevisionWindowDescriptorBytes)
  expect(bytes + Buffer.byteLength(JSON.stringify(descriptors[window.entries.length]))).toBeGreaterThan(maxRevisionWindowDescriptorBytes)
})

it('charges declared lookup and chunk work before opening an otherwise empty window', async () => {
  const f = await createServiceFixture({ now: 1_800_000_000_000, cloudWorkBudget: { daily: 40, monthly: 100 } })
  try {
    const owner = await customer(f)
    const input = { version: 1, roots: [{ documentId: id(), revisionId: id(), payload: true }], descriptors: 1, chunks: 0 }
    const denied = await post(f, endpoint, { ...input, descriptors: 48, chunks: 16 }, owner.headers)
    expect(denied.status).toBe(503)
    expect(await denied.json()).toMatchObject({ error: { code: 'SERVICE_PAUSED' } })
    const allowed = await post(f, endpoint, input, owner.headers)
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toEqual({ version: 1, entries: [] })
  } finally { await f.dispose() }
})

it('groups twelve exact roots without expanding linked history or returning unrequested parts', async () => {
  const f = await fixture(), owner = await customer(f)
  const parent = await prepared(f, owner), dependency = await prepared(f, owner)
  const root = await prepared(f, owner, {
    documentId: parent.descriptor.documentId,
    parents: [parent.descriptor.revisionId],
    dependencies: [ref(dependency.descriptor)],
  })
  const requested = [root]
  for (let index = 1; index < maxRevisionWindowRoots; index++) requested.push(await prepared(f, owner))
  const revisions = [parent, dependency, ...requested].map(value => value.descriptor)
  expect((await post(f, 'sync/commits', command(revisions, [], []), owner.headers)).status).toBe(200)
  const roots = requested.map(({ descriptor }, index) => index === 1
    ? visit(descriptor, false)
    : { ...visit(descriptor), missingChunks: [index === 2 ? 1 : 0] })
  const response = await post(f, endpoint, { version: 1, kind: 'exact', roots, descriptors: 12, chunks: 2 }, owner.headers)
  expect(response.status).toBe(200)
  expect(RevisionWindowResponseSchema.parse(await response.json()).entries).toEqual(requested.map((value, index) => ({
    descriptor: value.descriptor,
    chunks: index === 0 || index === 3 ? [{ index: 0, ciphertext: value.bytes.toString('base64url') }] : [],
  })))
})

it('keeps exact speculative misses and authorization separate from canonical fallback', async () => {
  const f = await fixture(), owner = await customer(f), other = await customer(f, 'exactother')
  const value = await prepared(f, owner), good = await prepared(f, owner)
  expect((await post(f, 'sync/commits', command([value.descriptor, good.descriptor]), owner.headers)).status).toBe(200)
  const roots = [value, good].map(({ descriptor }) => ({ ...visit(descriptor), missingChunks: [0] }))
  const input = { version: 1, kind: 'exact', roots, descriptors: 2, chunks: 2 }
  expect((await post(f, endpoint, input)).status).toBe(401)
  expect((await post(f, endpoint, input, { ...owner.headers, origin: 'https://outside.example' })).status).toBe(403)
  expect(await (await post(f, endpoint, input, other.headers)).json()).toEqual({ version: 1, entries: [] })
  expect(await (await post(f, endpoint, { ...input, roots: [{ ...roots[0], documentId: id() }] }, owner.headers)).json()).toEqual({ version: 1, entries: [] })
  const key = await f.db.prepare('SELECT c.object_key FROM upload_chunks c JOIN upload_reservations u ON u.generation=c.generation WHERE u.account_id=? AND u.upload_id=?').bind(owner.accountId, value.descriptor.uploadId).first<string>('object_key')
  await f.objects.put(key!, randomBytes(value.bytes.length))
  const response = await post(f, endpoint, input, owner.headers)
  expect(response.status).toBe(200)
  expect(RevisionWindowResponseSchema.parse(await response.json()).entries).toEqual([
    { descriptor: value.descriptor, chunks: [] },
    { descriptor: good.descriptor, chunks: [{ index: 0, ciphertext: good.bytes.toString('base64url') }] },
  ])
  const single = await f.request(`/api/v1/sync/revisions/${value.descriptor.revisionId}/chunks/0`, { headers: owner.headers })
  expect(await single.json()).toMatchObject({ error: { code: 'INTEGRITY_FAILED' } })
})

it('rejects missing, repeated, invalid or non-exact part selectors', async () => {
  const f = await fixture(), owner = await customer(f)
  const ref = { documentId: id(), revisionId: id(), payload: true }
  const input = { version: 1, kind: 'exact', descriptors: 1, chunks: 1 }
  const malformed = [
    { ...input, roots: [ref] },
    { ...input, roots: [{ ...ref, missingChunks: [] }] },
    { ...input, roots: [{ ...ref, missingChunks: [0, 0] }] },
    { ...input, roots: [{ ...ref, missingChunks: [-1] }] },
    { ...input, roots: [{ ...ref, missingChunks: [128] }] },
    { ...input, roots: [{ ...ref, payload: false, missingChunks: [0] }] },
    { version: 1, descriptors: 1, chunks: 1, roots: [{ ...ref, missingChunks: [0] }] },
  ]
  for (const body of malformed) expect((await post(f, endpoint, body, owner.headers)).status).toBe(400)
})

it('omits locally present ciphertext while still discovering through its exact metadata', async () => {
  const f = await fixture(), owner = await customer(f)
  const child = await prepared(f, owner)
  const shared = await prepared(f, owner, { dependencies: [ref(child.descriptor)] })
  const root = await prepared(f, owner, { dependencies: [ref(shared.descriptor)] })
  const revisions = [child, shared, root].map(value => value.descriptor)
  expect((await post(f, 'sync/commits', command(revisions, [ref(root.descriptor)], [{ documentId: root.descriptor.documentId, revisionId: null }]), owner.headers)).status).toBe(200)
  const response = await post(f, endpoint, {
    version: 1, roots: [visit(root.descriptor)], descriptors: 3, chunks: 2, presentPayloads: [shared.descriptor.revisionId],
  }, owner.headers)
  expect(response.status).toBe(200)
  expect(RevisionWindowResponseSchema.parse(await response.json()).entries).toEqual([
    { descriptor: root.descriptor, chunks: [{ index: 0, ciphertext: root.bytes.toString('base64url') }] },
    { descriptor: shared.descriptor, chunks: [] },
    { descriptor: child.descriptor, chunks: [{ index: 0, ciphertext: child.bytes.toString('base64url') }] },
  ])
})
