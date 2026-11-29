import type { Build, Knowledge, PartyProgressRecord, Playthrough, ProgressStage } from '../../domain/types'
import type { AccountDatabase, CipherRef } from '../../persistence/account-database'
import { openAccountJson } from '../../workspace/account-cache'
import { openAccountSource } from '../../workspace/account-streams'
import { verifiedBlob } from '../../workspace/blobs'
import { INDEX_PAGE_BYTES, workspaceControlDocumentId } from '../../workspace/directory'
import { decodeWorkspaceDocument } from '../../workspace/document-codec'
import { privateRecordKey } from '../../workspace/documents'
import { validateArchiveDomainValue } from '../../workspace/domain-closure'
import { assertActiveProfile, withAccountKey, type ProfileToken } from '../profile'
import { SyncError } from './client'
import { PublicationControlSchema, PublicationRecordSchema } from './publication'
import { assertPublicationDependencies, assertPublicationDescendant, readPublicationMembership } from './projection'

export interface InitialWorkspacePreview {
  readonly builds: readonly { readonly id: string; readonly title: string }[]
  readonly progress: readonly { readonly id: string; readonly playthroughId: string; readonly playthrough: string; readonly label: string; readonly stage: Knowledge<ProgressStage>; readonly unlocked: Knowledge<boolean>; readonly partyMastery: Knowledge<boolean>; readonly collection: Knowledge<boolean> }[]
  readonly buildsLimited: boolean
  readonly progressLimited: boolean
}

export type InitialWorkspacePreviewResult = { readonly status: 'ready'; readonly preview: InitialWorkspacePreview } | { readonly status: 'loading'; readonly preview?: InitialWorkspacePreview } | { readonly status: 'unavailable' }

type EnsureExactPublicationRecords = (refs: readonly CipherRef[], kind?: 'body' | 'ancestry', stops?: readonly CipherRef[]) => Promise<boolean>
type PreviewKind = 'build' | 'progress' | 'playthrough'
type PreviewAllocation = { readonly key: string; readonly kind: PreviewKind; readonly ids: readonly string[]; readonly documentId: string }

const MAX_PREVIEW_ROWS = 8
const MAX_BUILD_CANDIDATES = 64
const ROW_BATCH_SIZE = 3
const MAX_PREVIEW_HEADS = 4_096
const MAX_PREVIEW_RECORDS = 512
const MAX_PREVIEW_PLAINTEXT_BYTES = 4 * 1024 * 1024

class PreviewUnavailable extends Error {}
class PreviewLoading extends Error {}


type IncompleteStatus = 'loading' | 'unavailable'
function incompleteStatus(error: unknown): IncompleteStatus {
  if (error instanceof PreviewLoading) return 'loading'
  if (error instanceof PreviewUnavailable) return 'unavailable'
  throw error
}

// Keep a verified prefix if the transport can only stage part of the next batch
async function readRowBatch(rows: readonly PreviewAllocation[], read: (rows: readonly PreviewAllocation[]) => Promise<void>): Promise<{ completed: number; stop?: IncompleteStatus }> {
  try {
    await read(rows)
    return { completed: rows.length }
  } catch (error) {
    const stop = incompleteStatus(error)
    if (rows.length === 1) return { completed: 0, stop }
  }
  let completed = 0
  for (const row of rows) {
    try { await read([row]); completed++ }
    catch (error) { return { completed, stop: incompleteStatus(error) } }
  }
  return { completed }
}

function previewAllocation(key: string, documentId: string): PreviewAllocation | undefined {
  const parts: unknown = JSON.parse(key)
  if (!Array.isArray(parts)) return undefined
  const [kind, ...ids] = parts
  if (kind !== 'build' && kind !== 'progress' && kind !== 'playthrough') return undefined
  if (ids.length !== (kind === 'progress' ? 2 : 1) || ids.some(id => typeof id !== 'string' || !id) || privateRecordKey(kind, ...ids) !== key) throw new SyncError('INTEGRITY_FAILED')
  return { key, kind, ids, documentId }
}

// A preview binds to the complete initial head observation supplied by the caller
// It cannot confer a selected local root, a write base, or evidence for full workspace operations
export async function readInitialWorkspacePreview(database: AccountDatabase, token: ProfileToken, heads: ReadonlyMap<string, string>, ensure: EnsureExactPublicationRecords): Promise<InitialWorkspacePreviewResult> {
  if (!heads.size || heads.size > MAX_PREVIEW_HEADS) return { status: 'unavailable' }
  const requested = new Set<string>()
  const complete = { body: new Set<string>(), ancestry: new Set<string>() }
  let plaintextBytes = 0
  const hydrate = async (refs: readonly CipherRef[], kind: 'body' | 'ancestry' = 'body', stops?: readonly CipherRef[]) => {
    assertActiveProfile(token)
    const boundaries = new Map(stops?.map(ref => [ref.documentId, ref]))
    const needed = new Map<string, CipherRef>()
    const newRequests = new Set<string>()
    for (const ref of refs) {
      const identity = JSON.stringify([ref.documentId, ref.revisionId])
      const key = kind === 'ancestry' ? JSON.stringify([identity, boundaries.get(ref.documentId)?.revisionId]) : identity
      if (!requested.has(identity)) newRequests.add(identity)
      if (!complete[kind].has(key)) needed.set(key, ref)
    }
    if (requested.size + newRequests.size > MAX_PREVIEW_RECORDS) throw new PreviewUnavailable()
    for (const identity of newRequests) requested.add(identity)
    if (!needed.size) return
    const selected = [...needed.values()]
    if (!await ensure(selected, kind, stops)) throw new PreviewLoading()
    assertActiveProfile(token)
    if (kind === 'body') {
      const records = await database.encryptedRevisions.bulkGet(selected.map(ref => ref.revisionId))
      let bytes = plaintextBytes
      for (const [index, record] of records.entries()) {
        if (!record || record.descriptor.accountId !== token.accountId || record.descriptor.documentId !== selected[index].documentId || record.descriptor.revisionId !== selected[index].revisionId) throw new SyncError('INTEGRITY_FAILED')
        const length = record.descriptor.plainBytes
        if (!Number.isSafeInteger(length) || length < 0) throw new SyncError('INTEGRITY_FAILED')
        // A partial display must yield to normal streaming admission for large records or many pages
        if (length > INDEX_PAGE_BYTES || length > MAX_PREVIEW_PLAINTEXT_BYTES - bytes) throw new PreviewUnavailable()
        bytes += length
      }
      plaintextBytes = bytes
    }
    assertActiveProfile(token)
    for (const key of needed.keys()) complete[kind].add(key)
  }
  try {
    const documentId = await withAccountKey(token, key => workspaceControlDocumentId(key, token.accountId))
    const revisionId = heads.get(documentId)
    if (!revisionId) return { status: 'unavailable' }
    const control = { documentId, revisionId }
    await hydrate([control])
    const root = await openAccountJson(database, token, control, PublicationControlSchema)
    await assertPublicationDependencies(database, token, control, [root.baseline, ...(root.recovery ? [root.recovery] : []), ...(root.version === 2 ? [root.inheritedEvidence] : [])])
    const { unitSeeds, allocation } = await readPublicationMembership(database, token, heads, root, hydrate)
    const selected = new Map<string, PreviewAllocation>()
    for (const [key, id] of allocation) {
      const parsed = previewAllocation(key, id)
      if (parsed) selected.set(key, parsed)
    }
    const buildRows = [...selected.values()].filter(value => value.kind === 'build')
    const progressRows = [...selected.values()].filter(value => value.kind === 'progress')
    // Alternate ends of the allocation list, which can have long consecutive runs of archived Builds
    const buildCandidates = Array.from({ length: Math.min(MAX_BUILD_CANDIDATES, buildRows.length) }, (_, index) => {
      const offset = Math.floor(index / 2)
      return buildRows[index % 2 ? buildRows.length - 1 - offset : offset]
    })
    const progressCandidates = progressRows.slice(0, MAX_PREVIEW_ROWS)
    const readRows = async (entries: readonly PreviewAllocation[]) => {
      const bindings = entries.map(entry => {
        const seed = unitSeeds.get(entry.key), physical = heads.get(entry.documentId) ?? null
        if (seed?.kind === 'lineage') throw new SyncError('INTEGRITY_FAILED')
        const selected = seed && (seed.kind === 'immutable' || physical === seed.replacedHead) ? seed.seed : physical ? { documentId: entry.documentId, revisionId: physical } : undefined
        if (!selected) throw new SyncError('INTEGRITY_FAILED')
        return { entry, selected, seed }
      })
      await hydrate(bindings.map(value => value.selected))
      const advanced = bindings.flatMap(binding => binding.seed && binding.selected.revisionId !== binding.seed.seed.revisionId
        ? [{ head: binding.selected, seed: binding.seed.seed }] : [])
      await hydrate(advanced.map(value => value.head), 'ancestry', advanced.map(value => value.seed))
      const frames = await Promise.all(bindings.map(async ({ entry, selected, seed }) => {
        if (seed?.kind === 'immutable') {
          if (seed.valueKind !== entry.kind) throw new SyncError('INTEGRITY_FAILED')
          return { entry, body: seed.seed, valueKind: seed.valueKind, digest: seed.digest }
        }
        const value = await openAccountJson(database, token, selected, PublicationRecordSchema)
        if (value.privateKey !== entry.key || value.lineageId !== root.lineageId || value.body.documentId !== entry.documentId || value.body.revisionId === selected.revisionId
          || value.valueKind !== entry.kind && value.valueKind !== 'tombstone' || value.sourceBookkeeping || value.conflictAuthority) throw new SyncError('INTEGRITY_FAILED')
        await assertPublicationDependencies(database, token, selected, [value.body])
        if (seed && selected.revisionId !== seed.seed.revisionId) await assertPublicationDescendant(database, token, selected, seed.seed)
        return { entry, body: value.body, valueKind: value.valueKind, digest: value.digest }
      }))
      await hydrate(frames.map(frame => frame.body))
      return Promise.all(frames.map(async ({ entry, body, valueKind, digest }) => {
        const source = await openAccountSource(database, token, body)
        const document = await decodeWorkspaceDocument(verifiedBlob(source, digest))
        if (document.key !== entry.key || document.kind !== valueKind) throw new SyncError('INTEGRITY_FAILED')
        validateArchiveDomainValue(valueKind, document.value)
        const value = document.value as unknown as { id: string; metadata?: Playthrough; privateKey?: string }
        const valid = valueKind === 'tombstone' ? value.privateKey === entry.key
          : (valueKind === 'playthrough' ? value.metadata?.id : value.id) === entry.ids[valueKind === 'progress' ? 1 : 0]
        if (!valid) throw new SyncError('INTEGRITY_FAILED')
        return { entry, document }
      }))
    }
    const builds: InitialWorkspacePreview['builds'][number][] = []
    const progress: InitialWorkspacePreview['progress'][number][] = []
    const playthroughs = new Map<string, string>()
    const readBuilds = async (rows: readonly PreviewAllocation[]) => {
      for (const { document } of await readRows(rows)) {
        if (document.kind === 'tombstone') continue
        const build = document.value as unknown as Build
        if (!build.archived) builds.push({ id: build.id, title: build.title })
      }
    }
    const readProgress = async (rows: readonly PreviewAllocation[]) => {
      const owners = new Map<string, PreviewAllocation>()
      for (const { ids: [playthroughId] } of rows) {
        if (playthroughs.has(playthroughId)) continue
        const key = privateRecordKey('playthrough', playthroughId), owner = selected.get(key)
        if (owner) owners.set(key, owner)
      }
      const verified = await readRows([...owners.values(), ...rows])
      for (const { entry, document } of verified) {
        if (document.kind === 'playthrough') {
          const { metadata } = document.value as unknown as { metadata: Playthrough }
          playthroughs.set(metadata.id, metadata.label)
        } else if (document.kind === 'progress') {
          const playthroughId = entry.ids[0], playthrough = playthroughs.get(playthroughId)
          if (playthrough === undefined) throw new SyncError('INTEGRITY_FAILED')
          const { id, displayName: label, stage, unlocked, partyMastery, collection } = document.value as unknown as PartyProgressRecord
          progress.push({ id, playthroughId, playthrough, label, stage, unlocked, partyMastery, collection })
        }
      }
    }
    let buildOffset = 0, progressOffset = 0, buildStop: IncompleteStatus | undefined, progressStop: IncompleteStatus | undefined
    while (true) {
      const buildBatch = buildStop ? [] : buildCandidates.slice(buildOffset, buildOffset + Math.min(ROW_BATCH_SIZE, MAX_PREVIEW_ROWS - builds.length))
      const progressBatch = progressStop ? [] : progressCandidates.slice(progressOffset, progressOffset + ROW_BATCH_SIZE)
      if (!buildBatch.length && !progressBatch.length) break
      // Both tabs can get useful rows before a long sequence of archived Builds consumes the allowance
      if (buildBatch.length) {
        const result = await readRowBatch(buildBatch, readBuilds)
        buildOffset += result.completed; buildStop = result.stop
      }
      if (progressBatch.length) {
        const result = await readRowBatch(progressBatch, readProgress)
        progressOffset += result.completed; progressStop = result.stop
      }
    }
    assertActiveProfile(token)
    if (!builds.length && !progress.length) return { status: buildStop === 'loading' || progressStop === 'loading' ? 'loading' : 'unavailable' }
    // A visible prefix in one destination must not end bounded priority for the other
    const pending = (!builds.length && buildStop === 'loading') || (!progress.length && progressStop === 'loading')
    return { status: pending ? 'loading' : 'ready', preview: { builds, progress, buildsLimited: buildOffset < buildRows.length, progressLimited: progressOffset < progressRows.length } }
  } catch (error) {
    return { status: incompleteStatus(error) }
  }
}
