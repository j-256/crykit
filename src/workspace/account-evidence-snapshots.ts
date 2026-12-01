import { requireCompactCatalogWriters } from './catalog-writer-capability'
import { compactHistoricalIdentity, historicalMemberKey } from '../interchange/workspace-backup-catalog'
import Dexie from 'dexie'
import { z } from 'zod'
import { catalogEvidenceSchemas, validateCatalogEvidenceSources, type CatalogInheritedSnapshotSources } from './catalog-evidence'
import { recheckCiphertextObservations, sameCipherRecord, sameCiphertext, sameObservation, type Observation } from './account-ciphertext-observations'
import { accountCleanupOnlyFailure, accountPreparationFailure, assertAccountCleanupJoinable, hasNewAccountCleanupFailure, readAccountCleanupOnlyFailure, readAccountPreparationFailure, type AccountCleanupGroup, type AccountCleanupJoin, type AccountCleanupResult, type AccountManagedCleanup } from './account-cleanup-attempt'
import { assertActiveProfile, profileSignal, registerProfileCleanup, type ProfileToken } from '../account/profile'
import { maxDependencies, maxDocumentBytes } from '../account/protocol'
import type { AccountDatabase, CipherChunk, CipherRecord, CipherRef } from '../persistence/account-database'
import { CipherRefSchema, cipherRef, stageAccountBytes } from './account-cache'
import { beginPreparedRead, createAccountPreparationOwner, resolveAccountRecord, type AccountPreparationOwner, type AccountPreparationReservation } from './account-prepared-records'
import { openAccountSource, stageAccountSource } from './account-streams'
import { buildIndexPages, INDEX_PAGE_BYTES, INDEX_PAGE_ENTRIES } from './directory'
import { WorkspaceBlobRefSchema } from './file-schemas'
import type { BlobSource, WorkspaceBlobRef } from './documents'
import { blobIdentity, hashBlob, verifiedBlob } from './blobs'
import { NATIVE_BACKUP_JSON_LIMITS, parseBoundedJson } from '../interchange/json'
import { SnapshotHeaderSchema, WORKSPACE_BACKUP_LIMITS } from '../interchange/workspace-backup-schema'
import { attachBackupBodies, capturedBackupEvidence, compareBackupRefs, equalMetadataStreams, historicalMetadataIdentity, readBackupMetadata, type InheritedSnapshotSources, type SnapshotMetadataV1 } from '../interchange/workspace-backup-evidence'
import { inheritedSnapshotSetDigest } from '../interchange/identity'
import { assertOwnedWorkspaceSnapshot, validateWorkspaceSnapshotV1, type WorkspaceSnapshotV2, type InheritedWorkspaceSnapshot } from './snapshot'
import { withImmutableWorkspaceBodyValidation } from './closure'
import { guestEvidenceSources, type CapturedGuestEvidence } from './guest-evidence'
import { MOD_CATALOG_SCHEMA } from '../domain/mod-layers'
import { prepareSourcePayloadValidation } from '../domain/source-fulfillment'
import type { CatalogSnapshot } from '../domain/types'
import { validateWorkspacePrefix } from './validation'

type InstalledMappingProof = NonNullable<ReturnType<typeof import('./account-local-store').claimInstalledMappingProof>>
const integer = z.number().int().nonnegative().safe()
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const rootSchema = z.strictObject({ version: z.literal(1), kind: z.literal('inherited-snapshot-evidence'), setDigest: digest, members: CipherRefSchema, blobs: CipherRefSchema })
const streamSchema = z.strictObject({ version: z.literal(1), kind: z.literal('evidence-metadata-stream'), codec: z.literal('backup-json-tokens-v1'), digest, byteLength: integer, pages: CipherRefSchema })
const memberSchema = z.strictObject({ id: digest, metadata: CipherRefSchema, blobSubset: CipherRefSchema })
const bodySchema = z.strictObject({ source: WorkspaceBlobRefSchema, content: CipherRefSchema })
const segmentSchema = z.strictObject({ ordinal: integer, byteLength: integer.positive().max(WORKSPACE_BACKUP_LIMITS.payload), sha256: digest, content: CipherRefSchema })
function pageSchema<K extends string, T>(kind: K, entry: z.ZodType<T>) {
  return z.strictObject({ version: z.literal(1), kind: z.literal(kind), entries: z.array(entry).max(INDEX_PAGE_ENTRIES), children: z.array(CipherRefSchema).max(INDEX_PAGE_ENTRIES) })
    .refine(page => !(page.entries.length && page.children.length), 'Mixed evidence page')
}
const memberPage = pageSchema('evidence-member-page', memberSchema)
const blobPage = pageSchema('evidence-blob-page', bodySchema)
const subsetPage = pageSchema('evidence-subset-page', bodySchema)
const metadataPage = pageSchema('evidence-metadata-page', segmentSchema)
type Body = z.infer<typeof bodySchema>
type Segment = z.infer<typeof segmentSchema>
type Member = z.infer<typeof memberSchema>
type MemberStream = Member & { readonly segments: readonly Segment[]; readonly byteLength: number; readonly subset: readonly WorkspaceBlobRef[]; readonly subsetBodies: readonly Body[] }
const refKey = (ref: CipherRef) => JSON.stringify([ref.documentId, ref.revisionId])
const sameRef = (a: WorkspaceBlobRef, b: WorkspaceBlobRef) => compareBackupRefs(a, b) === 0 && a.encoding === b.encoding && a.byteLength === b.byteLength && a.sha256 === b.sha256
const uniqueRefs = (refs: readonly CipherRef[]) => [...new Map(refs.map(ref => [refKey(ref), ref])).values()]
const hashBytes = (bytes: Uint8Array) => hashBlob({ byteLength: bytes.length, async *open() { yield bytes } })
// Only index objects use order-independent lookup; original metadata streams retain exact bytes
function indexKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(indexKey).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => `${JSON.stringify(key)}:${indexKey(child)}`).join(',')}}`
  return JSON.stringify(value)
}
const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { for (const child of Object.values(value)) freeze(child); Object.freeze(value) }
  return value
}
function checked(current: number, increment: number, limit: number): number {
  if (!Number.isSafeInteger(current) || current < 0 || !Number.isSafeInteger(increment) || increment < 0 || increment > limit - current) throw new Error('Account evidence resource limit')
  return current + increment
}

// One pass owns these counters, including rereads made by identity and frozen v1 validators
// Scheduling reserves visits before queues grow; shared native bodies are the only reusable role
class Budget {
  readonly visits = new Map<string, string>()
  declared = 0
  read = 0
  segments = 0
  private readonly originals = new Set<string>()
  private originalKey(id: string, ordinal: number): string { return JSON.stringify(['original', id, ordinal]) }
  original(id: string, ordinal: number): void {
    const key = this.originalKey(id, ordinal)
    if (this.originals.has(key)) return
    this.room(1); this.segment()
    this.originals.add(key); this.visits.set(key, 'original')
  }
  stagedOriginal(id: string, ordinal: number): void {
    // Transfer the reserved visit to its encrypted record; rereads retain the original identity
    const key = this.originalKey(id, ordinal)
    if (!this.visits.delete(key)) throw new Error('Missing account metadata segment reservation')
  }
  reserve(ref: CipherRef, role: string): void {
    const key = refKey(ref), previous = this.visits.get(key)
    if (previous !== undefined) {
      if (role !== 'body' || previous !== role) throw new Error('Repeated or cyclic account evidence record')
      return
    }
    checked(this.visits.size, 1, WORKSPACE_BACKUP_LIMITS.frames)
    this.visits.set(key, role)
  }
  room(count: number): void { checked(this.visits.size, count, WORKSPACE_BACKUP_LIMITS.frames) }
  depth(depth: number): void { checked(0, depth, WORKSPACE_BACKUP_LIMITS.depth) }
  segment(): void { this.segments = checked(this.segments, 1, WORKSPACE_BACKUP_LIMITS.frames) }
  declare(bytes: number): void { this.declared = checked(this.declared, bytes, WORKSPACE_BACKUP_LIMITS.bytes) }
  consume(bytes: number): void { this.read = checked(this.read, bytes, WORKSPACE_BACKUP_LIMITS.bytes) }
  potential(bytes: number): void { checked(this.declared, bytes, WORKSPACE_BACKUP_LIMITS.bytes) }
  stream(bytes: number): void {
    this.potential(bytes)
    checked(0, bytes, (WORKSPACE_BACKUP_LIMITS.frames - this.segments) * WORKSPACE_BACKUP_LIMITS.payload)
  }
}

// A handle owns only its iterators and copied plaintext, never an owner's entire reader set
class ReadLifetime {
  private closed = false
  private metadataActive = false
  private readonly readers = new Set<() => Promise<void>>()
  constructor(private readonly fresh: () => Promise<void>, private readonly owner?: AccountPreparationOwner, private readonly onDispose?: () => void) {}
  assertOpen(): void { if (this.closed) throw new Error('Account evidence handle was released') }
  async check(): Promise<void> { this.assertOpen(); await this.fresh(); this.assertOpen() }
  source(source: BlobSource, serial = false, fresh: () => Promise<void> = async () => {}, consume: (bytes: Uint8Array) => void = () => {}): BlobSource {
    const lifetime = this
    return { byteLength: source.byteLength, open() {
      if (lifetime.closed) throw new Error('Account evidence handle was released')
      if (serial && lifetime.metadataActive) throw new Error('Release the account historical reader before opening another')
      const lease = beginPreparedRead(lifetime.owner)
      if (serial) lifetime.metadataActive = true
      const buffers = new Set<Uint8Array>()
      let input: AsyncIterator<Uint8Array> | undefined, released = false, cancellation: Promise<void> | undefined
      const finish = () => { if (released) return; released = true; for (const buffer of buffers) buffer.fill(0); buffers.clear(); lifetime.readers.delete(cancel); if (serial) lifetime.metadataActive = false; lease?.finish() }
      const iterator = (async function* () {
        let length = 0
        try {
          await lifetime.check(); await fresh(); lease?.check()
          input = source.open()[Symbol.asyncIterator]()
          while (true) {
            const next = await input.next()
            await lifetime.check(); await fresh(); lease?.check()
            if (next.done) { if (length !== source.byteLength) throw new Error('Account evidence source length mismatch'); break }
            length = checked(length, next.value.length, source.byteLength)
            consume(next.value)
            const bytes = next.value.slice(); buffers.add(bytes)
            try { yield bytes; await lifetime.check(); await fresh() } finally { bytes.fill(0); buffers.delete(bytes) }
          }
        } finally { try { await input?.return?.() } finally { finish() } }
      })()
      const cancel = () => {
        for (const bytes of buffers) bytes.fill(0)
        return cancellation ??= (async () => {
          // A custom source can unblock a pending next through return; asking only the outer
          // generator to return queues behind that next and would deadlock abandonment
          try { await input?.return?.() } finally { try { await iterator.return(undefined) } finally { finish() } }
        })()
      }
      lifetime.readers.add(cancel); lease?.setCancel(cancel)
      const wrapped: AsyncIterableIterator<Uint8Array> = {
        async next() { await lifetime.check(); return iterator.next() },
        async return() { await cancel(); return { done: true as const, value: undefined } },
        async throw(error?: unknown) { await cancel(); throw error },
        [Symbol.asyncIterator]() { return this },
      }
      return wrapped
    } }
  }
  // Authentication has no public stream wrapper yet: own its physical iterator without
  // another consumer or byte accounting pass, and never wait on the consuming generator
  track(input: AsyncIterator<Uint8Array>): () => void {
    let cancellation: Promise<void> | undefined
    const cancel = () => cancellation ??= (async () => { await input.return?.() })()
    this.readers.add(cancel)
    return () => { this.readers.delete(cancel) }
  }
  async dispose(): Promise<void> {
    this.closed = true
    try {
      const results = await Promise.allSettled([...this.readers].map(cancel => cancel()))
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length) throw new AggregateError(errors, 'Account evidence reader cleanup failed')
    } finally { this.onDispose?.() }
  }
}

export interface AccountInheritedEvidence {
  readonly origin: 'evidence-v1' | 'evidence-v2'
  readonly root: CipherRef
  readonly setDigest: string
  readonly members: readonly { readonly id: string; readonly format?: 'legacy-v1' | 'compact-v2' }[]
  check(): Promise<void>
  dispose(): Promise<void>
}
export interface PrepareAccountInheritedEvidenceInput { readonly base?: AccountInheritedEvidence; readonly merge?: AccountInheritedEvidence; readonly additions?: readonly InheritedWorkspaceSnapshot[]; readonly sourceEvidence?: CapturedGuestEvidence; readonly signal?: AbortSignal }
export interface PreparedAccountInheritedEvidence { readonly root: CipherRef; readonly records: readonly CipherRecord[]; readonly handle: AccountInheritedEvidence; readonly owner: AccountPreparationOwner; dispose(): Promise<void> }
export interface AccountInheritedEvidencePreparation { prepare(input: PrepareAccountInheritedEvidenceInput): Promise<PreparedAccountInheritedEvidence>; abandon(): Promise<void> }
export interface ManagedAccountInheritedEvidencePreparation extends AccountInheritedEvidencePreparation { readonly cleanup: AccountCleanupJoin }
interface Registration {
  readonly database: AccountDatabase
  readonly token: ProfileToken
  readonly lifetime: ReadLifetime
  readonly reader: GraphReader
  readonly owner?: AccountPreparationOwner
  readonly catalogBindings?: { readonly bodies: readonly Body[]; readonly streams: readonly { readonly member: z.infer<ReturnType<typeof catalogEvidenceSchemas<CipherRef>>['member']>; readonly segments: readonly Segment[] }[] }
  readonly streams: readonly MemberStream[]
  readonly bodies: readonly Body[]
  readonly assertLive: () => void
  readonly sources: (budget: Budget) => InheritedSnapshotSources
}
const registered = new WeakMap<AccountInheritedEvidence, Registration>()
const admittedLegacySourceSets = new WeakMap<InheritedSnapshotSources, Registration>()
function registration(handle: AccountInheritedEvidence): Registration {
  const value = registered.get(handle)
  if (!value) throw new Error('A registered account evidence handle is required')
  return value
}
export async function assertAccountInheritedEvidenceOwner(handle: AccountInheritedEvidence, database: AccountDatabase, token: ProfileToken): Promise<void> {
  const value = registration(handle)
  if (value.database !== database || value.token.accountId !== token.accountId || value.token.generation !== token.generation) throw new Error('Foreign account evidence handle')
  await handle.check()
}

class GraphReader {
  readonly records = new Map<string, CipherRecord>()
  readonly indexes = new Map<string, CipherRef>()
  readonly observations = new Map<string, { readonly record: CipherRecord; readonly chunks: readonly CipherChunk[] }>()
  constructor(readonly database: AccountDatabase, readonly token: ProfileToken, readonly budget: Budget, readonly check: () => Promise<void>, readonly owner?: AccountPreparationOwner, private readonly authenticationLifetime?: ReadLifetime, private readonly collectObservations = false) {}
  async record(ref: CipherRef, limit: number): Promise<CipherRecord> {
    await this.check()
    const record = await resolveAccountRecord(this.database, this.token, ref, this.owner)
    await this.check()
    if (!record.descriptor.protected || record.descriptor.plainBytes > limit) throw new Error('Invalid protected account evidence record size')
    const key = refKey(ref), previous = this.records.get(key)
    if (previous && JSON.stringify(previous) !== JSON.stringify(record)) throw new Error('Account evidence descriptor changed')
    if (!previous) { this.budget.declare(record.descriptor.plainBytes); this.records.set(key, freeze(structuredClone(record))) }
    return record
  }
  edges(record: CipherRecord, refs: readonly CipherRef[]): void {
    const expected = new Set(uniqueRefs(refs).map(refKey)), actual = record.descriptor.dependencies
    if (actual.length !== expected.size || actual.some(ref => !expected.has(refKey(ref)))) throw new Error('Account evidence descriptor edge mismatch')
  }
  source(ref: CipherRef, limit: number): BlobSource {
    const captured = this.records.get(refKey(ref))
    if (!captured) throw new Error('Unresolved account evidence record')
    const reader = this
    return { byteLength: captured.descriptor.plainBytes, async *open() {
      await reader.record(ref, limit)
      checked(reader.budget.read, captured.descriptor.plainBytes, WORKSPACE_BACKUP_LIMITS.bytes)
      // Only registered admission owns transaction observations; lazy and temporary reads
      // authenticate completely without retaining ciphertext no later check can consume
      const observe = reader.collectObservations ? (record: CipherRecord, chunks: readonly CipherChunk[]) => { reader.observations.set(refKey(ref), { record, chunks }) } : undefined
      const source = await openAccountSource(reader.database, reader.token, ref, reader.owner, captured, observe)
      await reader.check()
      let length = 0
      // Retirement can run after the awaited check passes; admission, allocation and
      // registration must share a turn so completed cleanup cannot miss a late iterator
      reader.authenticationLifetime?.assertOpen()
      const input = source.open()[Symbol.asyncIterator]()
      const finish = reader.authenticationLifetime?.track(input)
      try {
        // Keep for-await's primary-error precedence when natural iterator return also fails
        // This iterable exposes the already owned input without a second consumer
        for await (const bytes of { [Symbol.asyncIterator]: () => input }) {
          reader.budget.consume(bytes.length)
          length = checked(length, bytes.length, captured.descriptor.plainBytes)
          await reader.check()
          yield bytes
          await reader.check()
        }
      } finally { finish?.() }
      if (length !== captured.descriptor.plainBytes) throw new Error('Account evidence plaintext length mismatch')
      await reader.check()
    } }
  }
  async bytes(ref: CipherRef, limit: number): Promise<Uint8Array> {
    const record = await this.record(ref, limit)
    checked(this.budget.read, record.descriptor.plainBytes, WORKSPACE_BACKUP_LIMITS.bytes)
    const result = new Uint8Array(record.descriptor.plainBytes)
    let offset = 0
    try { for await (const bytes of this.source(ref, limit).open()) { result.set(bytes, offset); offset += bytes.length } return result }
    catch (error) { result.fill(0); throw error }
  }
  async json<T>(ref: CipherRef, schema: z.ZodType<T>, edges: (value: T) => readonly CipherRef[]): Promise<T> {
    const bytes = await this.bytes(ref, INDEX_PAGE_BYTES)
    try {
      const value = schema.parse(parseBoundedJson(bytes, 'account evidence page', NATIVE_BACKUP_JSON_LIMITS))
      this.edges(this.records.get(refKey(ref))!, edges(value))
      // Subset pages belong to one member even when their contents equal another member's
      if ((value as { kind?: string }).kind !== 'evidence-subset-page') this.indexes.set(indexKey(value), ref)
      return value
    } finally { bytes.fill(0) }
  }
  async pages<T>(ref: CipherRef, schema: z.ZodType<{ version: 1; kind: string; entries: T[]; children: CipherRef[] }>, role: string, edges: (entry: T) => readonly CipherRef[]): Promise<T[]> {
    const pending = [{ ref, depth: 1 }], result: T[] = []
    this.budget.reserve(ref, role)
    while (pending.length) {
      const next = pending.pop()!
      this.budget.depth(next.depth)
      const page = await this.json(next.ref, schema, value => [...value.children, ...value.entries.flatMap(edges)])
      this.budget.room(page.children.length + page.entries.length)
      if (page.children.length) this.budget.depth(next.depth + 1)
      for (const child of page.children) this.budget.reserve(child, role)
      for (let index = page.children.length - 1; index >= 0; index--) pending.push({ ref: page.children[index], depth: next.depth + 1 })
      checked(result.length, page.entries.length, WORKSPACE_BACKUP_LIMITS.frames)
      result.push(...page.entries)
    }
    return result
  }
  // Account chunk boundaries are transport details; each yielded value must reconstruct exactly
  // one original token page because the frozen backup decoder parses each page independently
  metadata(segments: readonly Segment[], byteLength: number, installed?: InstalledMappingProof): BlobSource {
    const reader = this
    return { byteLength, async *open() {
      for (const segment of segments) {
        const bytes = await reader.bytes(segment.content, WORKSPACE_BACKUP_LIMITS.payload)
        try {
          if (bytes.length !== segment.byteLength || await hashBytes(bytes) !== segment.sha256) throw new Error('Account metadata segment digest or length mismatch')
          installed?.checkObservation(segment.content, reader.observations.get(refKey(segment.content)))
          await reader.check()
          yield bytes
        } finally { bytes.fill(0) }
      }
    } }
  }
}

async function prepareLegacySourceChecks(catalogs: readonly CatalogSnapshot[], lifetime: ReadLifetime, assertCurrent: () => void): Promise<void> {
  let guardFailure: { error: unknown } | undefined
  // The checksum helper calls this synchronously between tasks, including immediately before caching
  const check = () => {
    try { lifetime.assertOpen(); assertCurrent() }
    catch (error) { guardFailure = { error }; throw error }
  }
  for (const catalog of catalogs) {
    if (catalog.schemaVersion === MOD_CATALOG_SCHEMA) continue
    try {
      if (!await prepareSourcePayloadValidation(catalog, check)) break
    } catch {
      // Keep the first authority error even if a subsequent check would report something else
      if (guardFailure) throw guardFailure.error
      break
    }
  }
}

export async function openAccountInheritedEvidence(database: AccountDatabase, token: ProfileToken, root: CipherRef, owner?: AccountPreparationOwner, cleanup?: AccountManagedCleanup): Promise<AccountInheritedEvidence> {
  return openEvidence(database, token, root, owner, cleanup)
}

async function openEvidence(database: AccountDatabase, token: ProfileToken, root: CipherRef, owner?: AccountPreparationOwner, cleanup?: AccountManagedCleanup, installed?: InstalledMappingProof): Promise<AccountInheritedEvidence> {
  // A transaction-scoped caller must keep synchronous source checks even if Dexie's scope changes during decryption
  const transactionAtEntry = !!Dexie.currentTransaction
  root = freeze(CipherRefSchema.parse(root)); token = Object.freeze({ ...token })
  let unregister = () => {}
  let releaseObservations = () => {}
  const assertCurrent = () => { assertActiveProfile(token); if (database.accountId !== token.accountId) throw new Error('Foreign account evidence database'); owner?.check() }
  const lifetime = new ReadLifetime(async () => { assertCurrent() }, owner, () => { unregister(); releaseObservations() })
  const join = cleanup?.reader(lifetime)
  const dispose = async () => {
    if (!join) return lifetime.dispose()
    const result = await join.request()
    if (result.status === 'failed') throw accountCleanupOnlyFailure(join, result)
  }
  // Managed requests always resolve a recorded result; the callback cannot discard a failed
  // attempt or restart it after natural stream completion removes the iterator
  unregister = registerProfileCleanup(token, () => { if (join) void join.request(); else void dispose().catch(() => {}) })
  if (join && join.observe().status !== 'not-started') unregister()
  const budget = new Budget(), reader = new GraphReader(database, token, budget, () => lifetime.check(), owner, lifetime, true)
  releaseObservations = () => reader.observations.clear()
  try {
    budget.reserve(root, 'root')
    const catalogSchemas = catalogEvidenceSchemas(CipherRefSchema)
    const header = await reader.json(root, z.union([rootSchema, catalogSchemas.root]), value => [value.members, value.blobs, ...(value.version === 2 ? [value.catalogBodies] : [])])
    if (header.version === 2) return await openCatalogAccountEvidence(database, token, root, header, reader, lifetime, dispose, owner)
    const members = await reader.pages(header.members, memberPage, 'member-page', entry => [entry.metadata, entry.blobSubset])
    if (members.some((member, index) => index > 0 && members[index - 1].id >= member.id)) throw new Error('Unsorted or duplicate account historical member')
    if (await inheritedSnapshotSetDigest(members.map(member => member.id)) !== header.setDigest) throw new Error('Account evidence set digest mismatch')
    const shared = await reader.pages(header.blobs, blobPage, 'blob-page', entry => [entry.content])
    const bodies: InheritedSnapshotSources['bodies'][number][] = [], registry = new Map<string, Body>(), contentRefs = new Set<string>()
    for (const [index, body] of shared.entries()) {
      if (index && compareBackupRefs(shared[index - 1].source, body.source) >= 0 || contentRefs.has(refKey(body.content))) throw new Error('Unsorted, duplicate or aliased account native body')
      contentRefs.add(refKey(body.content)); registry.set(blobIdentity(body.source), body)
      budget.reserve(body.content, 'body')
      const record = await reader.record(body.content, maxDocumentBytes)
      reader.edges(record, [])
      if (record.descriptor.plainBytes !== body.source.byteLength) throw new Error('Account native body length mismatch')
      bodies.push({ ref: body.source, content: reader.source(body.content, maxDocumentBytes) })
    }
    const streams: MemberStream[] = [], union = new Set<string>()
    await withImmutableWorkspaceBodyValidation(bodies, async bodyValidation => {
      for (const member of members) {
        const subset = await reader.pages(member.blobSubset, subsetPage, 'subset-page', entry => [entry.content])
        budget.reserve(member.metadata, 'stream')
        const stream = await reader.json(member.metadata, streamSchema, value => [value.pages])
        budget.stream(stream.byteLength)
        const segments = await reader.pages(stream.pages, metadataPage, 'metadata-page', entry => [entry.content])
        let length = 0
        for (const [index, segment] of segments.entries()) {
          budget.segment()
          if (segment.ordinal !== index) throw new Error('Account metadata segment ordinal mismatch')
          budget.reserve(segment.content, 'segment')
          const record = await reader.record(segment.content, WORKSPACE_BACKUP_LIMITS.payload)
          reader.edges(record, [])
          if (record.descriptor.plainBytes !== segment.byteLength) throw new Error('Account metadata segment length mismatch')
          length = checked(length, segment.byteLength, stream.byteLength)
        }
        if (length !== stream.byteLength) throw new Error('Account metadata stream length mismatch')
        const accepted = installed?.member(member.id)
        if (accepted && (subset.length || accepted.digest !== stream.digest || accepted.byteLength !== length || accepted.segments.length !== segments.length
          || segments.some((segment, index) => {
            const original = accepted.segments[index]
            return segment.ordinal !== original.ordinal || segment.byteLength !== original.byteLength || segment.sha256 !== original.sha256 || refKey(segment.content) !== refKey(original.content)
          }))) throw new Error('Native historical stream differs from installed source')
        const metadata = reader.metadata(segments, length, accepted ? installed : undefined), identity = await historicalMetadataIdentity(metadata)
        if (identity.id !== member.id || identity.metadataStreamDigest !== stream.digest) throw new Error('Account historical metadata identity mismatch')
        if (accepted) {
          // The strict local v1 validator accepted these exact bytes with no external body inputs
          // Reauthenticate every segment to EOF and charge its physical reread before reusing that result
          for await (const bytes of metadata.open()) void bytes
        } else {
          const raw = await readBackupMetadata(metadata) as SnapshotMetadataV1
          if (raw.version !== 1 || !raw.state || !Array.isArray(raw.state.blobs) || raw.state.blobs.length !== subset.length) throw new Error('Account historical subset mismatch')
          // Metadata refs are inert originals, not account dependencies; only these typed edges
          // bind their complete native identities to the shared encrypted registry in source order
          for (const [index, body] of subset.entries()) {
            const stored = registry.get(blobIdentity(body.source))
            if (!stored || !sameRef(stored.source, body.source) || !sameRef(raw.state.blobs[index], body.source) || refKey(body.content) !== refKey(stored.content)) throw new Error('Account historical subset association mismatch')
            union.add(blobIdentity(body.source))
          }
          const snapshot = attachBackupBodies(raw, new Map(bodies.map(body => [blobIdentity(body.ref), body])))
          const candidates = snapshot.state.planner?.catalogs
          if (!transactionAtEntry && !Dexie.currentTransaction && Array.isArray(candidates) && candidates.some(catalog => catalog?.schemaVersion !== MOD_CATALOG_SCHEMA)) {
            // Check the same header and complete shape prefix before introducing any scheduled source work
            const { state, ...header } = snapshot
            SnapshotHeaderSchema.parse(header)
            const catalogs = validateWorkspacePrefix(state)
            await lifetime.check()
            if (!Dexie.currentTransaction) await prepareLegacySourceChecks(catalogs, lifetime, assertCurrent)
            await lifetime.check()
          }
          // The original decoded catalogs retain their key order for the source annex
          // False or failed preparation leaves the original validator in charge of the result and error order
          await validateWorkspaceSnapshotV1(snapshot, bodyValidation)
        }
        streams.push(freeze({ ...member, segments, byteLength: length, subset: subset.map(body => body.source), subsetBodies: subset }))
      }
    })
    if (union.size !== registry.size) throw new Error('Orphan account historical native body')
    await lifetime.check()
    const sources = (pass: Budget): InheritedSnapshotSources => {
      const lazy = new GraphReader(database, token, pass, () => lifetime.check(), owner)
      // Pin authenticated identities; lazy readers still resolve and authenticate every physical read
      for (const [key, record] of reader.records) { pass.reserve(cipherRef(record), 'body'); pass.declare(record.descriptor.plainBytes); lazy.records.set(key, record) }
      return freeze({ members: streams.map(member => ({ id: member.id, metadata: lifetime.source(lazy.metadata(member.segments, member.byteLength), true), subset: member.subset })), bodies: shared.map(body => ({ ref: body.source, content: lifetime.source(lazy.source(body.content, maxDocumentBytes)) })) })
    }
    const handle: AccountInheritedEvidence = Object.freeze({ origin: 'evidence-v1', root, setDigest: header.setDigest, members: freeze(members.map(({ id }) => ({ id }))), check: () => lifetime.check(), dispose })
    registered.set(handle, { database, token, lifetime, sources, reader, owner, streams, bodies: freeze(shared), assertLive() { lifetime.assertOpen(); assertActiveProfile(token); owner?.check() } })
    return handle
  } catch (error) {
    if (join) {
      const inner = readAccountPreparationFailure(error)
      const cleanupOnly = readAccountCleanupOnlyFailure(error)
      const primary = inner ? inner.primary : error
      const local = await join.request()
      if (cleanupOnly) {
        assertAccountCleanupJoinable(join, cleanupOnly.cleanup)
        if (local.status === 'succeeded') throw error
      }
      const target = inner || cleanupOnly ? cleanup!.group([join, (inner ?? cleanupOnly)!.cleanup]) : join
      const result = target === join ? local : await target.request()
      if (result.status === 'failed') {
        if (cleanupOnly) throw accountCleanupOnlyFailure(target, result, error as Error)
        throw accountPreparationFailure(primary, target)
      }
      if (cleanupOnly) throw error
      throw primary
    }
    try { await dispose() } catch (cleanup) { throw new AggregateError([error, cleanup], 'Account evidence opening and cleanup failed') }
    throw error
  }
}

// The returned closure carries only private, completely authenticated physical observations
// Recheck inside the publishing transaction so same-length ciphertext edits cannot race admission
export function accountInheritedEvidenceCheck(handle: AccountInheritedEvidence, database: AccountDatabase, token: ProfileToken): { recheckInTransaction(source?: Iterable<Observation>): Promise<void>; observations(): readonly CipherRecord[] } {
  const owned = registration(handle)
  if (owned.database !== database || owned.token.accountId !== token.accountId || owned.token.generation !== token.generation) throw new Error('Foreign account evidence handle')
  owned.assertLive()
  const observations = owned.reader.observations
  if (observations.size !== owned.reader.records.size) throw new Error('Incomplete account evidence authentication')
  return { observations() {
    owned.assertLive()
    if (observations.size !== owned.reader.records.size) throw new Error('Incomplete account evidence authentication')
    return structuredClone([...observations.values()].map(value => value.record))
  }, async recheckInTransaction(source) {
    owned.assertLive()
    for (const { record, chunks } of observations.values()) {
      const actual = await database.encryptedRevisions.get(record.revisionId)
      if (!actual || !sameCipherRecord(actual, record)) throw new Error('Account evidence descriptor changed')
      for (const chunk of chunks) {
        const actual = await database.stagedCipherChunks.get([chunk.payloadId, chunk.index])
        if (!actual || !sameCiphertext(actual.bytes, chunk.bytes)) throw new Error('Account evidence ciphertext changed')
      }
    }
    if (source) {
      const remaining: Observation[] = []
      for (const observed of source) {
        // Identical installed leaves were just rechecked above in this same transaction
        // Both exact captures must agree before that physical read can satisfy both graphs
        const native = observations.get(refKey(cipherRef(observed.record)))
        if (!native) remaining.push(observed)
        else if (!sameObservation(native, observed)) throw new Error('Consumed encrypted observation changed')
      }
      await recheckCiphertextObservations(database, remaining)
    }
    owned.assertLive()
  } }
}

export async function accountInheritedSources(handle: AccountInheritedEvidence): Promise<InheritedSnapshotSources> {
  const owned = registration(handle)
  await owned.lifetime.check()
  const sources = owned.sources(new Budget())
  await owned.lifetime.check()
  if (handle.origin === 'evidence-v1') admittedLegacySourceSets.set(sources, owned)
  return sources
}

// A member ID hashes the exact framed bytes whose workspace and ordered body subset were validated
// Only the frozen source set issued by the live account reader can reuse that conclusion
export async function admittedLegacyAccountMembers(sources: InheritedSnapshotSources): Promise<ReadonlySet<string> | undefined> {
  const owned = admittedLegacySourceSets.get(sources)
  if (!owned) return undefined
  await owned.lifetime.check()
  return new Set(owned.streams.map(member => member.id))
}

interface CapturedAddition {
  readonly snapshot: WorkspaceSnapshotV2
  readonly ids: readonly string[]
  readonly historical: ReadonlyMap<string, BlobSource>
  readonly blobs: InheritedSnapshotSources['bodies']
}
// Capture source references before the first await; public captured-backup views cannot retarget
// an in-flight operation even though only the original owned snapshot supplies authority
function captureAdditions(additions: readonly WorkspaceSnapshotV2[]): readonly CapturedAddition[] {
  checked(0, additions.length, WORKSPACE_BACKUP_LIMITS.frames)
  let capturedEntries = 0
  return additions.map(snapshot => {
    if (snapshot.version !== 2) throw new Error('Owned captured V2 evidence is required')
    const captured = capturedBackupEvidence(snapshot)
    checked(0, captured.blobs.length, WORKSPACE_BACKUP_LIMITS.frames)
    checked(0, captured.historical.size, WORKSPACE_BACKUP_LIMITS.frames)
    checked(0, snapshot.historicalEvidence.snapshots.length, WORKSPACE_BACKUP_LIMITS.frames)
    capturedEntries = checked(capturedEntries, captured.blobs.length, WORKSPACE_BACKUP_LIMITS.frames)
    capturedEntries = checked(capturedEntries, captured.historical.size, WORKSPACE_BACKUP_LIMITS.frames)
    const ids = snapshot.historicalEvidence.snapshots.map(({ id }) => digest.parse(id))
    if (captured.historical.size !== ids.length || ids.some((id, index) => index > 0 && ids[index - 1] >= id)) throw new Error('Captured historical membership mismatch')
    return { snapshot, ids, historical: new Map(captured.historical), blobs: captured.blobs.map(body => ({ ref: freeze(WorkspaceBlobRefSchema.parse(body.ref)), content: body.content })) }
  })
}

async function prepareGraph(database: AccountDatabase, token: ProfileToken, owner: AccountPreparationOwner, input: PrepareAccountInheritedEvidenceInput, additions: readonly CapturedAddition[], lifetime: ReadLifetime, check: () => Promise<void>, sidecar?: InheritedSnapshotSources, installed?: InstalledMappingProof): Promise<{ root: CipherRef; records: readonly CipherRecord[] }> {
  const budget = new Budget(), inputs: InheritedSnapshotSources[] = [], sources = additions.map(value => value.snapshot)
  const base = input.base
  const reusableRoots: AccountInheritedEvidence[] = []
  const reusableMembers = new Map<string, MemberStream>(), reusableBodies = new Map<string, Body>(), reusableIndexes = new Map<string, CipherRef>()
  const reusableRecords = new Map<string, CipherRecord>()
  for (const handle of [base, input.merge]) {
    if (!handle) continue
    await assertAccountInheritedEvidenceOwner(handle, database, token)
    const owned = registration(handle)
    let installed = 0
    for (const record of owned.reader.records.values()) {
      const actual = await database.encryptedRevisions.get(record.revisionId)
      if (actual) {
        if (!sameCipherRecord(actual, record)) throw new Error('Account evidence descriptor changed')
        installed++
      }
    }
    // Another preparation still owns uninstalled payloads and can abandon them independently
    if (!installed && owned.owner) continue
    if (installed !== owned.reader.records.size) throw new Error('Incomplete installed account evidence')
    const reader = new GraphReader(database, token, budget, async () => { await check(); await owned.lifetime.check() }, undefined, lifetime)
    for (const [key, record] of owned.reader.records) {
      if (!budget.visits.has(key)) { budget.reserve(cipherRef(record), 'body'); budget.declare(record.descriptor.plainBytes) }
      reader.records.set(key, record)
      reusableRecords.set(key, record)
    }
    // Reauthenticate every physical record, including index pages whose immutable parsed facts
    // are reused below; a live handle alone proves neither descriptors nor chunks are unchanged
    for (const record of owned.reader.records.values()) for await (const bytes of reader.source(cipherRef(record), maxDocumentBytes).open()) void bytes
    for (const stream of owned.streams) if (!reusableMembers.has(stream.id)) { reusableMembers.set(stream.id, stream); for (const _segment of stream.segments) budget.segment() }
    for (const body of owned.bodies) if (!reusableBodies.has(blobIdentity(body.source))) reusableBodies.set(blobIdentity(body.source), body)
    for (const [key, ref] of owned.reader.indexes) if (!reusableIndexes.has(key)) reusableIndexes.set(key, ref)
    reusableRoots.push(handle)
  }
  if (input.sourceEvidence) {
    // This registered sidecar already supplies exact member subsets; an intermediate complete
    // backup would decode and restage the same metadata without adding validation authority
    if (!sidecar) throw new Error('Missing captured sidecar sources')
    inputs.push(sidecar)
  }
  if (base) {
    const owned = registration(base)
    if (owned.database !== database || owned.token.accountId !== token.accountId || owned.token.generation !== token.generation) throw new Error('Foreign account evidence base')
    inputs.push(await accountInheritedSources(base))
  }
  if (input.merge) {
    const owned = registration(input.merge)
    if (owned.database !== database || owned.token.accountId !== token.accountId || owned.token.generation !== token.generation) throw new Error('Foreign account evidence merge')
    inputs.push(await accountInheritedSources(input.merge))
  }
  const sourceCheck = async () => { await check(); await input.sourceEvidence?.check(); if (base) await registration(base).lifetime.check(); if (input.merge) await registration(input.merge).lifetime.check(); for (const source of sources) await assertOwnedWorkspaceSnapshot(source); await check() }
  const guarded = (source: BlobSource, memberId?: string): BlobSource => ({ byteLength: source.byteLength, open() {
    let ordinal = 0
    return lifetime.source(source, false, sourceCheck, bytes => {
      if (memberId !== undefined) {
        if (!bytes.length || bytes.length > WORKSPACE_BACKUP_LIMITS.payload) throw new Error('Account metadata token page limit')
        // Admit original identities before copying or decoder delivery, including the initial
        // subset decode; physical rereads still consume bytes but never reserve a second visit
        if (!reusableMembers.has(memberId)) budget.original(memberId, ordinal)
        ordinal++
      }
      budget.consume(bytes.length)
    }).open()
  } })
  // Reserve the base before additions so their first decode shares the same admission budget
  for (const source of inputs) for (const member of source.members) {
    for await (const bytes of guarded(member.metadata, member.id).open()) void bytes
  }
  for (const { snapshot, ids, historical, blobs } of additions) {
    await assertOwnedWorkspaceSnapshot(snapshot)
    const members: InheritedSnapshotSources['members'][number][] = [], used = new Set<string>()
    for (const id of ids) {
      const metadata = historical.get(id)
      if (!metadata) throw new Error('Missing captured historical metadata')
      budget.potential(metadata.byteLength)
      const raw = await readBackupMetadata(guarded(metadata, id)) as SnapshotMetadataV1
      await sourceCheck()
      if (raw.version !== 1 || !raw.state || !Array.isArray(raw.state.blobs)) throw new Error('Invalid captured historical metadata')
      checked(0, raw.state.blobs.length, WORKSPACE_BACKUP_LIMITS.frames)
      const subset = raw.state.blobs.map(ref => freeze(WorkspaceBlobRefSchema.parse(ref)))
      for (const ref of subset) used.add(blobIdentity(ref))
      members.push({ id: digest.parse(id), metadata, subset })
    }
    inputs.push({ members, bodies: blobs.filter(body => used.has(blobIdentity(body.ref))) })
  }
  await sourceCheck()
  const members = new Map<string, InheritedSnapshotSources['members'][number]>(), bodies = new Map<string, InheritedSnapshotSources['bodies'][number]>()
  for (const source of inputs) {
    checked(members.size, source.members.length, WORKSPACE_BACKUP_LIMITS.frames)
    checked(bodies.size, source.bodies.length, WORKSPACE_BACKUP_LIMITS.frames)
    for (const member of source.members) {
      const previous = members.get(member.id)
      if (previous && (previous.subset.length !== member.subset.length || previous.subset.some((ref, index) => !sameRef(ref, member.subset[index])) || !await equalMetadataStreams(guarded(previous.metadata, member.id), guarded(member.metadata, member.id)))) throw new Error('Contradictory account historical member')
      if (!previous) members.set(member.id, { id: member.id, metadata: member.metadata, subset: freeze(member.subset.map(ref => WorkspaceBlobRefSchema.parse(ref))) })
    }
    for (const body of source.bodies) {
      const key = blobIdentity(body.ref), previous = bodies.get(key)
      if (previous && (!sameRef(previous.ref, body.ref) || !await equalMetadataStreams(guarded(previous.content), guarded(body.content)))) throw new Error('Contradictory account historical native body')
      if (!previous) bodies.set(key, { ref: freeze(WorkspaceBlobRefSchema.parse(body.ref)), content: body.content })
    }
  }
  // Valid older page groupings need not match the current builder's packing choices
  // Every candidate contributed its exact originals to the comparisons above and every
  // physical record was reauthenticated, so equal complete membership retains its root
  for (const handle of reusableRoots) {
    const owned = registration(handle)
    if (owned.streams.length === members.size && owned.streams.every(member => members.has(member.id))
      && owned.bodies.length === bodies.size && owned.bodies.every(body => { const candidate = bodies.get(blobIdentity(body.source)); return candidate && sameRef(body.source, candidate.ref) })) {
      await sourceCheck()
      return { root: handle.root, records: Object.freeze([]) }
    }
  }
  const records: CipherRecord[] = []
  const outputNodes = new Set<string>(), bodyNodes = new Set<string>()
  // Each input may validly own a node also owned by another input, but the frozen result
  // permits sharing only native bodies. Claim the entire authenticated graft, including
  // nested pages and raw token segments, before retaining any of it
  const retainClosure = (ref: CipherRef, bodyBindings: readonly Body[] = []): boolean => {
    // Roles belong to this authenticated source: a subset page here may legally be
    // arbitrary native body bytes in another root, so global body membership is not proof
    const bodyEdges = new Set(bodyBindings.map(body => refKey(body.content)))
    const pending = [ref], closure = new Set<string>()
    while (pending.length) {
      const next = pending.pop()!, key = refKey(next)
      if (bodyEdges.has(key)) continue
      if (outputNodes.has(key)) return false
      if (closure.has(key)) continue
      const record = reusableRecords.get(key)
      if (!record) throw new Error('Missing authenticated account evidence dependency')
      closure.add(key)
      pending.push(...record.descriptor.dependencies)
    }
    for (const key of closure) outputNodes.add(key)
    return true
  }
  const retain = async (job: Promise<CipherRecord>) => { const record = await job; records.push(freeze(structuredClone(record))); await sourceCheck(); return cipherRef(record) }
  const stageBytes = async (bytes: Uint8Array, dependencies: readonly CipherRef[]) => {
    budget.room(1); budget.declare(bytes.length)
    await sourceCheck()
    const ref = await retain(stageAccountBytes(database, token, bytes, uniqueRefs(dependencies), undefined, owner))
    budget.reserve(ref, 'staged')
    outputNodes.add(refKey(ref))
    return ref
  }
  const stageJson = async (value: unknown, dependencies: readonly CipherRef[], reuse = true) => {
    const reused = reuse ? reusableIndexes.get(indexKey(value)) : undefined
    if (reused && !outputNodes.has(refKey(reused))) {
      // The builder already claimed every child closure; only this parent remains
      // If a child had to be copied, its changed ref prevents this index from matching
      outputNodes.add(refKey(reused))
      await sourceCheck(); return reused
    }
    const bytes = jsonBytes(value)
    try { if (bytes.length > INDEX_PAGE_BYTES || uniqueRefs(dependencies).length > maxDependencies) throw new Error('Account evidence page limit'); return await stageBytes(bytes, dependencies) } finally { bytes.fill(0) }
  }
  const page = <T>(kind: string, entries: readonly T[], edges: (entry: T) => readonly CipherRef[], reuse = true) => buildIndexPages(entries, value => stageJson({ ...value, kind }, [...value.children, ...value.entries.flatMap(edges)], reuse), value => jsonBytes({ ...value, kind }).length)
  const shared: Body[] = [], stored = new Map<string, Body>()
  for (const body of [...bodies.values()].sort((a, b) => compareBackupRefs(a.ref, b.ref))) {
    if (body.ref.byteLength > maxDocumentBytes || body.ref.byteLength !== body.content.byteLength) throw new Error('Account historical native body exceeds document limit or has wrong length')
    const reused = reusableBodies.get(blobIdentity(body.ref))
    if (reused && !sameRef(reused.source, body.ref)) throw new Error('Account historical native body identity changed')
    // Subsets may share a registry binding, but distinct logical bodies must each have
    // their own physical record even when separate input registries used the same one
    if (reused && !bodyNodes.has(refKey(reused.content))) {
      bodyNodes.add(refKey(reused.content)); outputNodes.add(refKey(reused.content))
      shared.push(reused); stored.set(blobIdentity(body.ref), reused); continue
    }
    budget.room(1); budget.declare(body.ref.byteLength)
    await sourceCheck()
    const content = await retain(stageAccountSource(database, token, guarded(body.content), [], undefined, undefined, owner))
    budget.reserve(content, 'body')
    bodyNodes.add(refKey(content)); outputNodes.add(refKey(content))
    const entry = { source: body.ref, content }; shared.push(entry); stored.set(blobIdentity(body.ref), entry)
  }
  const written: Member[] = []
  for (const member of [...members.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    const reused = reusableMembers.get(member.id)
    const writeSubset = async () => {
      const subset = member.subset.map(ref => { const body = stored.get(blobIdentity(ref)); if (!body || !sameRef(ref, body.source)) throw new Error('Account historical subset body mismatch'); return body })
      const unchanged = reused && subset.length === reused.subsetBodies.length && subset.every((body, index) => refKey(body.content) === refKey(reused.subsetBodies[index].content))
      return unchanged && retainClosure(reused.blobSubset, reused.subsetBodies) ? reused.blobSubset : page('evidence-subset-page', subset, entry => [entry.content], false)
    }
    if (reused && retainClosure(reused.metadata)) {
      written.push({ id: member.id, metadata: reused.metadata, blobSubset: await writeSubset() })
      continue
    }
    budget.potential(member.metadata.byteLength)
    const accepted = installed?.member(member.id)
    const segments: Segment[] = []
    let length = 0, streamDigest: string
    if (accepted) {
      if (member.subset.length || accepted.byteLength !== member.metadata.byteLength) throw new Error('Installed historical stream differs from source')
      // The private mapping proof binds the locally authenticated identity and segment index to
      // exact installed ciphertext. The guarded pass above already read those original pages
      // Keep the legacy byte budget for writing and verifying the member even when reusing its index
      for (const [ordinal, segment] of accepted.segments.entries()) {
        if (segment.ordinal !== ordinal || !segment.byteLength || segment.byteLength > WORKSPACE_BACKUP_LIMITS.payload || outputNodes.has(refKey(segment.content))) throw new Error('Installed historical page differs from source')
        budget.consume(segment.byteLength)
        budget.stagedOriginal(member.id, ordinal)
        length = checked(length, segment.byteLength, member.metadata.byteLength)
        // The local archive keeps ownership of the retained payload through native admission and CAS
        budget.room(1); budget.declare(segment.byteLength); budget.reserve(segment.content, 'segment')
        outputNodes.add(refKey(segment.content))
        segments.push(segment)
        await sourceCheck()
      }
      if (length !== member.metadata.byteLength) throw new Error('Installed historical stream differs from source')
      budget.consume(length)
      streamDigest = accepted.digest
    } else {
      for await (const bytes of guarded(member.metadata, member.id).open()) {
        // Only new originals transfer a logical reservation into a staged segment
        if (!reused) budget.stagedOriginal(member.id, segments.length)
        if (!bytes.length || bytes.length > WORKSPACE_BACKUP_LIMITS.payload) throw new Error('Account metadata token page limit')
        length = checked(length, bytes.length, member.metadata.byteLength)
        const existing = reused?.segments[segments.length]?.content
        const sha256 = await hashBytes(bytes)
        const content = existing && retainClosure(existing) ? existing : await stageBytes(bytes, [])
        segments.push({ ordinal: segments.length, byteLength: bytes.length, sha256, content })
        await sourceCheck()
      }
      if (length !== member.metadata.byteLength) throw new Error('Account historical metadata length mismatch')
      const identity = await historicalMetadataIdentity(guarded(member.metadata, member.id))
      if (identity.id !== member.id) throw new Error('Account historical metadata identity mismatch')
      streamDigest = identity.metadataStreamDigest
    }
    const pages = await page('evidence-metadata-page', segments, entry => [entry.content])
    const metadata = await stageJson({ version: 1, kind: 'evidence-metadata-stream', codec: 'backup-json-tokens-v1', digest: streamDigest, byteLength: length, pages }, [pages])
    const blobSubset = await writeSubset()
    written.push({ id: member.id, metadata, blobSubset })
  }
  const memberRoot = await page('evidence-member-page', written, entry => [entry.metadata, entry.blobSubset])
  const blobs = await page('evidence-blob-page', shared, entry => [entry.content])
  const root = await stageJson({ version: 1, kind: 'inherited-snapshot-evidence', setDigest: await inheritedSnapshotSetDigest(written.map(member => member.id)), members: memberRoot, blobs }, [memberRoot, blobs])
  await sourceCheck()
  return { root: freeze(root), records: Object.freeze(records) }
}

// Retain this operation and its database until abandonment succeeds, including failed prepare
// Cleanup attempts are distinct from preparation settlement to avoid waiting on ourselves
export function createAccountInheritedEvidencePreparation(database: AccountDatabase, token: ProfileToken, cleanup: AccountManagedCleanup): ManagedAccountInheritedEvidencePreparation
export function createAccountInheritedEvidencePreparation(database: AccountDatabase, token: ProfileToken, cleanup?: undefined, reservation?: AccountPreparationReservation): AccountInheritedEvidencePreparation
export function createAccountInheritedEvidencePreparation(database: AccountDatabase, token: ProfileToken, cleanup?: AccountManagedCleanup, reservation?: AccountPreparationReservation): AccountInheritedEvidencePreparation & { readonly cleanup?: AccountCleanupJoin } {
  token = Object.freeze({ ...token })
  const owner = createAccountPreparationOwner(database, token, reservation)
  let started = false, closed = false, primary: unknown, preparation: Promise<PreparedAccountInheritedEvidence> | undefined
  let standaloneCleanup: Promise<void> | undefined, cleaned = false, handle: AccountInheritedEvidence | undefined
  const check = async () => { if (closed) throw new Error('Account evidence preparation was abandoned'); owner.check() }
  const lifetime = new ReadLifetime(check)
  const ownerJoin = cleanup?.owner(owner)
  const readers = cleanup?.group([])
  const lifetimeJoin = cleanup?.reader(lifetime)
  if (lifetimeJoin) readers!.include(lifetimeJoin)
  // Only the exact opener reader joins this child; its returned facade is not another
  // raw cleanup resource, and the owner remains first in the outer request order
  const openerCleanup: AccountManagedCleanup | undefined = cleanup && readers && {
    owner() { throw new Error('Account evidence opener cannot enroll another owner') },
    reader(raw) { const join = cleanup.reader(raw); readers.include(join); return join },
    group(parts) { const join = cleanup.group(parts); readers.include(join); return join },
  }
  const group: AccountCleanupGroup | undefined = cleanup && ownerJoin && readers && cleanup.group([ownerJoin, readers])
  let firstCleanupFailure: Error | undefined
  const remember = (error: Error) => {
    const known = readAccountCleanupOnlyFailure(error)
    if (!known) throw new Error('Unregistered account cleanup-only history')
    if (firstCleanupFailure) return
    firstCleanupFailure = error
  }
  const failed = (result: AccountCleanupResult, preceding?: Error): Error => {
    if (result.status !== 'failed' || !group) throw new Error('Account evidence cleanup did not fail')
    const previous = firstCleanupFailure ?? preceding
    if (!previous) { const created = accountCleanupOnlyFailure(group, result); remember(created); return created }
    if (!firstCleanupFailure) remember(previous)
    const priorResult = readAccountCleanupOnlyFailure(previous)?.result
    if (!priorResult) throw new Error('Unregistered account cleanup-only history')
    // Compare the exact failed physical attempts recorded by P2, not group observations
    // or diagnostic values that a retry or late include can make indistinguishable
    return hasNewAccountCleanupFailure(result, priorResult)
      ? accountCleanupOnlyFailure(group, result, previous) : previous
  }
  const clean = (): Promise<void> => {
    if (cleaned) return Promise.resolve()
    if (standaloneCleanup) return standaloneCleanup
    // Start raw owner retirement and reader cancellation before awaiting any one disposer
    standaloneCleanup = (async () => {
      const outcomes = await Promise.allSettled([owner.abandon(), owner.releaseReaders(), lifetime.dispose(), handle?.dispose()])
      const errors = outcomes.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length) throw new AggregateError(primary === undefined ? errors : [primary, ...errors], 'Account evidence preparation cleanup failed', { cause: primary })
      cleaned = true
    })()
    void standaloneCleanup.catch(() => { standaloneCleanup = undefined })
    return standaloneCleanup
  }
  const abandonStandalone = async () => {
    closed = true
    // Start owner settlement before awaiting preparation so blocked staging can observe closure
    let cleanupError: unknown
    try { await clean() } catch (error) { cleanupError = error }
    await preparation?.catch(() => {})
    if (cleanupError !== undefined) throw cleanupError
  }
  const abandonManaged = async () => {
    closed = true
    // Request synchronously before the first await; the producer can be blocked on a
    // private iterator or stage and must observe revoked admission to settle
    const first = group!.request()
    const initial = await first
    const initialFailure = initial.status === 'failed' ? failed(initial) : undefined
    if (preparation) await Promise.allSettled([preparation])
    const final = await group!.request()
    if (final.status === 'failed') throw failed(final, initialFailure)
    if (initialFailure) throw initialFailure
  }
  const abandon = group ? abandonManaged : abandonStandalone
  const operation = {
    prepare(input: PrepareAccountInheritedEvidenceInput) {
      if (started || closed) return Promise.reject(new Error('Account evidence preparation is single-use'))
      started = true
      preparation = (async () => {
        let stopListening = () => {}
        try {
          const compact = input.additions?.some(snapshot => snapshot.version === 3) || input.base?.origin === 'evidence-v2' || input.merge?.origin === 'evidence-v2' || input.sourceEvidence && guestEvidenceSources(input.sourceEvidence).version === 2
          if (compact) requireCompactCatalogWriters()
          const catalogAdditions = compact ? captureCatalogAdditions(input.additions ?? []) : []
          const additions = compact ? [] : captureAdditions((input.additions ?? []) as readonly WorkspaceSnapshotV2[])
          // Resolve registered sidecar authority before yielding; structural copies cannot become inputs
          const source = input.sourceEvidence && guestEvidenceSources(input.sourceEvidence)
          const captureBody = (body: InheritedSnapshotSources['bodies'][number]) => ({ ref: freeze(WorkspaceBlobRefSchema.parse(body.ref)), content: { byteLength: body.content.byteLength, open: body.content.open.bind(body.content) } })
          const sidecar = source && { version: source.version, members: source.members.map(member => ({ ...member, metadata: { byteLength: member.metadata.byteLength, open: member.metadata.open.bind(member.metadata) }, subset: member.subset.map(ref => freeze(WorkspaceBlobRefSchema.parse(ref))), catalogSubset: member.catalogSubset?.map(ref => freeze(WorkspaceBlobRefSchema.parse(ref))) })), bodies: source.bodies.map(captureBody), catalogBodies: source.catalogBodies?.map(captureBody) }
          const captured = { base: input.base, merge: input.merge, sourceEvidence: input.sourceEvidence, signal: input.signal, additions: [...input.additions ?? []] }
          const profile = profileSignal(token)
          const onAbort = () => { void abandon().catch(() => {}) }
          captured.signal?.addEventListener('abort', onAbort, { once: true })
          profile.addEventListener('abort', onAbort, { once: true })
          stopListening = () => { captured.signal?.removeEventListener('abort', onAbort); profile.removeEventListener('abort', onAbort) }
          const fresh = async () => { await check(); captured.signal?.throwIfAborted(); await captured.sourceEvidence?.check(); if (captured.base) await registration(captured.base).lifetime.check(); if (captured.merge) await registration(captured.merge).lifetime.check(); for (const snapshot of captured.additions) await assertOwnedWorkspaceSnapshot(snapshot); await check(); captured.signal?.throwIfAborted() }
          await fresh()
          const installed = !compact && !captured.base && !captured.merge && !additions.length && captured.sourceEvidence
            ? (await import('./account-local-store')).claimInstalledMappingProof(operation, database, token, captured.sourceEvidence) : undefined
          const graph = compact ? await prepareCatalogAccountGraph(database, token, owner, captured, catalogAdditions, lifetime, fresh, sidecar) : await prepareGraph(database, token, owner, captured, additions, lifetime, fresh, sidecar, installed)
          await fresh()
          handle = await openEvidence(database, token, graph.root, owner, openerCleanup, installed)
          await fresh()
          return Object.freeze({ ...graph, handle, owner, dispose: abandon })
        } catch (error) {
          primary = error; closed = true
          if (group) {
            const inner = readAccountPreparationFailure(error)
            const cleanupOnly = readAccountCleanupOnlyFailure(error)
            // Start local retirement even when a nested failure has a foreign join; validation
            // must reject its authority, but it must not strand this factory's own ciphertext
            const local = group.request()
            if (inner || cleanupOnly) {
              const joined = (inner ?? cleanupOnly)!.cleanup
              try { assertAccountCleanupJoinable(group, joined) }
              catch (invalid) { await local; throw invalid }
              if (cleanupOnly) remember(error as Error)
              group.include(joined)
            }
            const result = await group.request()
            if (cleanupOnly) {
              if (result.status === 'failed') throw failed(result, error as Error)
              throw error
            }
            const cause = inner ? inner.primary : error
            if (result.status === 'failed') throw accountPreparationFailure(cause, group)
            throw cause
          }
          await clean()
          throw error
        } finally { stopListening() }
      })()
      void preparation.catch(() => {})
      return preparation
    }, abandon,
  }
  return Object.freeze(group ? { ...operation, cleanup: group } : operation)
}

// The new root route shares physical authentication and observation ownership, never the v1 wire schemas
async function openCatalogAccountEvidence(database: AccountDatabase, token: ProfileToken, root: CipherRef, header: z.infer<ReturnType<typeof catalogEvidenceSchemas<CipherRef>>['root']>, reader: GraphReader, lifetime: ReadLifetime, dispose: () => Promise<void>, owner?: AccountPreparationOwner): Promise<AccountInheritedEvidence> {
  const schemas = catalogEvidenceSchemas(CipherRefSchema), budget = reader.budget
  const members = await reader.pages(header.members, pageSchema('evidence-catalog-member-page', schemas.member), 'catalog-member-page', entry => [entry.metadata, entry.blobSubset, entry.catalogSubset])
  const physicalBodies = new Set<string>()
  const load = async (ref: CipherRef, catalog: boolean) => {
    const entries = await reader.pages(ref, pageSchema(catalog ? 'evidence-catalog-body-page' : 'evidence-blob-page', bodySchema), catalog ? 'catalog-body-page' : 'blob-page', entry => [entry.content])
    for (const [index, body] of entries.entries()) {
      if (index && compareBackupRefs(entries[index - 1].source, body.source) >= 0 || physicalBodies.has(refKey(body.content))) throw new Error('Unsorted, duplicate, or aliased account catalog body')
      physicalBodies.add(refKey(body.content))
      // A physical record cannot serve two roles; subset pages only refer to its authenticated owning registry
      budget.reserve(body.content, catalog ? 'catalog-body' : 'body')
      const record = await reader.record(body.content, maxDocumentBytes)
      reader.edges(record, [])
      if (record.descriptor.plainBytes !== body.source.byteLength) throw new Error('Account catalog body length mismatch')
    }
    return entries
  }
  const native = await load(header.blobs, false), catalog = await load(header.catalogBodies, true)
  const registry = new Map(native.map(body => [blobIdentity(body.source), body])), catalogRegistry = new Map(catalog.map(body => [blobIdentity(body.source), body]))
  const streams: { member: typeof members[number]; segments: readonly Segment[]; byteLength: number; digest: string; subset: readonly WorkspaceBlobRef[]; catalogSubset: readonly WorkspaceBlobRef[] }[] = []
  for (const member of members) {
    const subset = await reader.pages(member.blobSubset, subsetPage, 'subset-page', entry => [entry.content])
    const catalogSubset = await reader.pages(member.catalogSubset, pageSchema('evidence-catalog-subset-page', bodySchema), 'catalog-subset-page', entry => [entry.content])
    for (const [entries, lookup] of [[subset, registry], [catalogSubset, catalogRegistry]] as const) for (const entry of entries) {
      const body = lookup.get(blobIdentity(entry.source))
      if (!body || !sameRef(body.source, entry.source) || refKey(body.content) !== refKey(entry.content)) throw new Error('Account catalog subset association mismatch')
    }
    budget.reserve(member.metadata, 'stream')
    const stream = member.format === 'compact-v2'
      ? await reader.json(member.metadata, schemas.stream, value => [value.pages])
      : await reader.json(member.metadata, streamSchema, value => [value.pages])
    budget.stream(stream.byteLength)
    const segments = await reader.pages(stream.pages, metadataPage, 'metadata-page', entry => [entry.content])
    let length = 0
    for (const [index, segment] of segments.entries()) {
      budget.segment(); budget.reserve(segment.content, 'segment')
      if (segment.ordinal !== index) throw new Error('Account catalog segment ordinal mismatch')
      const record = await reader.record(segment.content, WORKSPACE_BACKUP_LIMITS.payload)
      reader.edges(record, [])
      if (record.descriptor.plainBytes !== segment.byteLength) throw new Error('Account catalog segment length mismatch')
      length = checked(length, segment.byteLength, stream.byteLength)
    }
    if (length !== stream.byteLength) throw new Error('Account catalog stream length mismatch')
    streams.push({ member, segments, byteLength: length, digest: stream.digest, subset: subset.map(body => body.source), catalogSubset: catalogSubset.map(body => body.source) })
  }
  const sourcesFor = (source: GraphReader, guarded: boolean): CatalogInheritedSnapshotSources => {
    const guard = (content: BlobSource, serial = false) => guarded ? lifetime.source(content, serial) : content
    return freeze({ version: 2, members: streams.map(stream => ({ format: stream.member.format, id: stream.member.id, metadata: guard(verifiedBlob(source.metadata(stream.segments, stream.byteLength), stream.digest), true), subset: stream.subset, catalogSubset: stream.catalogSubset })), bodies: native.map(body => ({ ref: body.source, content: guard(source.source(body.content, maxDocumentBytes)) })), catalogBodies: catalog.map(body => ({ ref: body.source, content: guard(source.source(body.content, maxDocumentBytes)) })) })
  }
  if (await validateCatalogEvidenceSources(sourcesFor(reader, false), () => lifetime.check()) !== header.setDigest) throw new Error('Account catalog set digest mismatch')
  const sources = (pass: Budget): CatalogInheritedSnapshotSources => {
    const lazy = new GraphReader(database, token, pass, () => lifetime.check(), owner)
    for (const [key, record] of reader.records) { pass.reserve(cipherRef(record), 'body'); pass.declare(record.descriptor.plainBytes); lazy.records.set(key, record) }
    return sourcesFor(lazy, true)
  }
  await lifetime.check()
  const handle: AccountInheritedEvidence = Object.freeze({ origin: 'evidence-v2', root, setDigest: header.setDigest, members: freeze(members.map(({ id, format }) => ({ id, format }))), check: () => lifetime.check(), dispose })
  // V2 bindings remain role-specific so writer reuse cannot erase catalog retention edges
  registered.set(handle, { database, token, lifetime, reader, owner, streams: [], bodies: native, catalogBindings: { bodies: catalog, streams }, sources, assertLive() { lifetime.assertOpen(); assertActiveProfile(token); owner?.check() } })
  return handle
}


function captureCatalogAdditions(additions: readonly InheritedWorkspaceSnapshot[]) {
  checked(0, additions.length, WORKSPACE_BACKUP_LIMITS.frames)
  return additions.map(snapshot => {
    const evidence = capturedBackupEvidence(snapshot)
    const bodies = (values: InheritedSnapshotSources['bodies']) => values.map(body => ({ ref: freeze(WorkspaceBlobRefSchema.parse(body.ref)), content: { byteLength: body.content.byteLength, open: body.content.open.bind(body.content) } }))
    const members = snapshot.historicalEvidence.snapshots.map(member => ({ id: member.id, format: 'format' in member ? member.format as 'legacy-v1' | 'compact-v2' : 'legacy-v1' as const }))
    checked(0, members.length + evidence.blobs.length + (evidence.catalogBodies?.length ?? 0), WORKSPACE_BACKUP_LIMITS.frames)
    return { snapshot, members, historical: new Map(evidence.historical), bodies: bodies(evidence.blobs), catalogBodies: bodies(evidence.catalogBodies ?? []) }
  })
}

// V2 has a distinct producer: the frozen v1 reuse rules and token identity remain unchanged
async function prepareCatalogAccountGraph(database: AccountDatabase, token: ProfileToken, owner: AccountPreparationOwner, input: PrepareAccountInheritedEvidenceInput, additions: ReturnType<typeof captureCatalogAdditions>, lifetime: ReadLifetime, check: () => Promise<void>, sidecar?: InheritedSnapshotSources) {
  const budget = new Budget(), inputs: InheritedSnapshotSources[] = []
  const guardedSources = new WeakMap<BlobSource, BlobSource>()
  const counted = (source: BlobSource): BlobSource => {
    const previous = guardedSources.get(source)
    if (previous) return previous
    checked(0, source.byteLength, WORKSPACE_BACKUP_LIMITS.bytes)
    const result = lifetime.source(source, false, () => fresh(), bytes => budget.consume(bytes.length))
    guardedSources.set(source, result); guardedSources.set(result, result); return result
  }
  const reusableBodies = [new Map<string, Body>(), new Map<string, Body>()] as const
  const reusableStreams = new Map<string, CipherRef>(), reusableIndexes = new Map<string, CipherRef>(), reusableRecords = new Map<string, CipherRecord>()
  const installedRoots: AccountInheritedEvidence[] = []
  const fresh = async () => {
    await check(); input.signal?.throwIfAborted(); await input.sourceEvidence?.check()
    for (const handle of [input.base, input.merge]) if (handle) await assertAccountInheritedEvidenceOwner(handle, database, token)
    for (const addition of input.additions ?? []) await assertOwnedWorkspaceSnapshot(addition)
  }
  for (const handle of [input.base, input.merge]) {
    if (!handle) continue
    await assertAccountInheritedEvidenceOwner(handle, database, token)
    const owned = registration(handle)
    inputs.push(await accountInheritedSources(handle))
    let installed = 0
    for (const record of owned.reader.records.values()) {
      const actual = await database.encryptedRevisions.get(record.revisionId)
      if (actual) { if (!sameCipherRecord(actual, record)) throw new Error('Account evidence descriptor changed'); installed++ }
    }
    if (!installed && owned.owner) continue
    if (installed !== owned.reader.records.size) throw new Error('Incomplete installed account evidence')
    // Reusing physical bindings still requires complete current ciphertext authentication
    const reader = new GraphReader(database, token, budget, fresh)
    for (const [key, record] of owned.reader.records) {
      if (!budget.visits.has(key)) { budget.reserve(cipherRef(record), 'body'); budget.declare(record.descriptor.plainBytes) }
      reader.records.set(key, record); reusableRecords.set(key, record)
    }
    for (const record of owned.reader.records.values()) for await (const _bytes of reader.source(cipherRef(record), maxDocumentBytes).open()) {}
    for (const body of owned.bodies) reusableBodies[0].set(blobIdentity(body.source), body)
    for (const body of owned.catalogBindings?.bodies ?? []) reusableBodies[1].set(blobIdentity(body.source), body)
    for (const stream of owned.streams) reusableStreams.set(`legacy-v1:${stream.id}`, stream.metadata)
    for (const stream of owned.catalogBindings?.streams ?? []) reusableStreams.set(historicalMemberKey(stream.member), stream.member.metadata)
    for (const [key, ref] of owned.reader.indexes) if (!reusableIndexes.has(key)) reusableIndexes.set(key, ref)
    installedRoots.push(handle)
  }
  if (sidecar) inputs.push(sidecar)
  for (const addition of additions) {
    const usedNative = new Set<string>(), usedCatalog = new Set<string>()
    const members: CatalogInheritedSnapshotSources['members'][number][] = []
    for (const member of addition.members) {
      const metadata = addition.historical.get(member.id)
      if (!metadata) throw new Error('Missing captured catalog metadata')
      const raw = await readBackupMetadata(counted(metadata)) as SnapshotMetadataV1 | import('./snapshot').SnapshotMetadataV3
      const subset = raw.state.blobs.map(ref => freeze(WorkspaceBlobRefSchema.parse(ref)))
      const catalogSubset = raw.version === 3 ? raw.catalogBodies.map(ref => freeze(WorkspaceBlobRefSchema.parse(ref))) : []
      for (const ref of subset) usedNative.add(blobIdentity(ref))
      for (const ref of catalogSubset) usedCatalog.add(blobIdentity(ref))
      members.push({ ...member, metadata, subset, catalogSubset })
      await fresh()
    }
    inputs.push({ version: 2, members, bodies: addition.bodies.filter(body => usedNative.has(blobIdentity(body.ref))), catalogBodies: addition.catalogBodies.filter(body => usedCatalog.has(blobIdentity(body.ref))) })
  }
  const members = new Map<string, CatalogInheritedSnapshotSources['members'][number]>()
  const registries = [new Map<string, InheritedSnapshotSources['bodies'][number]>(), new Map<string, InheritedSnapshotSources['bodies'][number]>()] as const
  for (const source of inputs) {
    checked(members.size, source.members.length, WORKSPACE_BACKUP_LIMITS.frames)
    for (const value of source.members) {
      const member = { ...value, format: value.format ?? 'legacy-v1', catalogSubset: value.catalogSubset ?? [] }, key = historicalMemberKey(member), previous = members.get(key)
      if (previous && (previous.subset.length !== member.subset.length || previous.subset.some((ref, index) => !sameRef(ref, member.subset[index])) || previous.catalogSubset.length !== member.catalogSubset.length || previous.catalogSubset.some((ref, index) => !sameRef(ref, member.catalogSubset[index])) || !await equalMetadataStreams(counted(previous.metadata), counted(member.metadata)))) throw new Error('Contradictory account catalog member')
      if (!previous) members.set(key, member)
    }
    for (const [role, bodies] of [source.bodies, source.catalogBodies ?? []].entries()) for (const body of bodies) {
      const registry = registries[role], key = blobIdentity(body.ref), previous = registry.get(key)
      if (previous && (!sameRef(previous.ref, body.ref) || !await equalMetadataStreams(counted(previous.content), counted(body.content)))) throw new Error('Contradictory account catalog body')
      if (!previous) registry.set(key, body)
      checked(0, registry.size, WORKSPACE_BACKUP_LIMITS.frames)
    }
    await fresh()
  }
  const ordered = [...members].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, member]) => member)
  // One operation charges every source traversal, including identity and semantic rereads
  const sources: CatalogInheritedSnapshotSources = { version: 2, members: ordered.map(member => ({ ...member, metadata: counted(member.metadata) })), bodies: [...registries[0].values()].map(body => ({ ...body, content: counted(body.content) })), catalogBodies: [...registries[1].values()].map(body => ({ ...body, content: counted(body.content) })) }
  let declared = 0
  for (const source of [...sources.members.map(member => member.metadata), ...sources.bodies.map(body => body.content), ...sources.catalogBodies.map(body => body.content)]) declared = checked(declared, source.byteLength, WORKSPACE_BACKUP_LIMITS.bytes)
  const setDigest = await validateCatalogEvidenceSources(sources, fresh)
  for (const handle of installedRoots) if (handle.origin === 'evidence-v2' && handle.setDigest === setDigest) {
    await fresh(); return { root: handle.root, records: Object.freeze([]) as readonly CipherRecord[] }
  }
  const records: CipherRecord[] = [], used = new Set<string>()
  const retainClosure = (ref: CipherRef): boolean => {
    const pending = [ref], closure = new Set<string>()
    while (pending.length) {
      const next = pending.pop()!, key = refKey(next)
      if (used.has(key)) return false
      if (closure.has(key)) continue
      const record = reusableRecords.get(key)
      if (!record) throw new Error('Missing authenticated catalog dependency')
      closure.add(key); pending.push(...record.descriptor.dependencies)
    }
    for (const key of closure) used.add(key)
    return true
  }
  const stage = async (content: BlobSource, dependencies: readonly CipherRef[]) => {
    budget.room(1); budget.declare(content.byteLength); await fresh()
    const record = await stageAccountSource(database, token, content, uniqueRefs(dependencies), undefined, undefined, owner)
    records.push(freeze(structuredClone(record))); const ref = cipherRef(record)
    budget.reserve(ref, 'staged'); used.add(refKey(ref)); await fresh(); return ref
  }
  const json = async (value: unknown, dependencies: readonly CipherRef[]) => {
    const known = reusableIndexes.get(indexKey(value))
    if (known && !used.has(refKey(known))) { used.add(refKey(known)); await fresh(); return known }
    const bytes = jsonBytes(value)
    try { if (bytes.length > INDEX_PAGE_BYTES || uniqueRefs(dependencies).length > maxDependencies) throw new Error('Account catalog page limit'); return await stage({ byteLength: bytes.length, async *open() { yield bytes } }, dependencies) } finally { bytes.fill(0) }
  }
  const page = <T>(kind: string, entries: readonly T[], edges: (entry: T) => readonly CipherRef[]) => buildIndexPages(entries, value => json({ ...value, kind }, [...value.children, ...value.entries.flatMap(edges)]), value => jsonBytes({ ...value, kind }).length)
  const stored = [new Map<string, Body>(), new Map<string, Body>()] as const
  for (const [role, registry] of registries.entries()) for (const body of [...registry.values()].sort((a, b) => compareBackupRefs(a.ref, b.ref))) {
    const key = blobIdentity(body.ref), previous = reusableBodies[role].get(key)
    const content = previous && sameRef(previous.source, body.ref) && retainClosure(previous.content) ? previous.content : await stage(counted(body.content), [])
    stored[role].set(key, { source: body.ref, content })
  }
  const written: z.infer<ReturnType<typeof catalogEvidenceSchemas<CipherRef>>['member']>[] = []
  for (const member of ordered) {
    const previous = reusableStreams.get(historicalMemberKey(member))
    let metadata: CipherRef
    if (previous && retainClosure(previous)) metadata = previous
    else {
      const segments: Segment[] = []
      let length = 0
      for await (const bytes of counted(member.metadata).open()) {
        if (!bytes.length || bytes.length > WORKSPACE_BACKUP_LIMITS.payload) throw new Error('Account catalog token page limit')
        budget.segment(); length = checked(length, bytes.length, member.metadata.byteLength)
        segments.push({ ordinal: segments.length, byteLength: bytes.length, sha256: await hashBytes(bytes), content: await stage({ byteLength: bytes.length, async *open() { yield bytes } }, []) })
      }
      if (length !== member.metadata.byteLength) throw new Error('Account catalog metadata length mismatch')
      const pages = await page('evidence-metadata-page', segments, segment => [segment.content])
      const compact = member.format === 'compact-v2'
      const id = compact ? await compactHistoricalIdentity(counted(member.metadata)) : (await historicalMetadataIdentity(counted(member.metadata))).id
      if (id !== member.id) throw new Error('Account catalog metadata identity changed')
      metadata = await json({ version: compact ? 2 : 1, kind: 'evidence-metadata-stream', codec: compact ? 'backup-json-tokens-v2' : 'backup-json-tokens-v1', digest: await hashBlob(counted(member.metadata)), byteLength: length, pages }, [pages])
    }
    const subset = (refs: readonly WorkspaceBlobRef[], role: number) => page(role ? 'evidence-catalog-subset-page' : 'evidence-subset-page', refs.map(ref => {
      const body = stored[role].get(blobIdentity(ref))
      if (!body || !sameRef(body.source, ref)) throw new Error('Account catalog subset mismatch')
      return body
    }), body => [body.content])
    written.push({ format: member.format, id: member.id, metadata, blobSubset: await subset(member.subset, 0), catalogSubset: await subset(member.catalogSubset, 1) })
  }
  const memberRoot = await page('evidence-catalog-member-page', written, entry => [entry.metadata, entry.blobSubset, entry.catalogSubset])
  const blobs = await page('evidence-blob-page', [...stored[0].values()], body => [body.content]), catalogBodies = await page('evidence-catalog-body-page', [...stored[1].values()], body => [body.content])
  const root = await json({ version: 2, kind: 'inherited-snapshot-evidence', setDigest, members: memberRoot, blobs, catalogBodies }, [memberRoot, blobs, catalogBodies])
  await fresh(); return { root: freeze(root), records: Object.freeze(records) }
}
