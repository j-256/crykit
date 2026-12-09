import { LAUNCH_DATA_GENERATION } from '../domain/data-generation'
import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import { installProfile, invalidateProfile } from '../account/profile'
import { AccountDatabase, activateLocalAccountCommit } from '../persistence/account-database'
import { accountLocalId, openAccountJson } from './account-cache'
import { editorClosureFixture } from './test-helpers'
import { createAccountLocalStore } from './account-local-store'
import { LocalWorkspaceRootV3Schema, prepareLocalWorkspace } from './local-root'
import { openAccountManagedRepository } from './account-managed-repository'
import { authenticateAccountWorkspaceSubtree, openAccountWorkspace, validateAccountWorkspace, prepareAccountWorkspace, prepareAccountWorkspaceWithEvidence } from './account-graph'
import { prepareManagedAccountProjection } from './account-managed-projection'
import { captureAccountSyncWorkspace } from './account-sync-capture'
import { activateIncrementalMapping, prepareIncrementalMapping, readIncrementalAccountEvidence, readIncrementalMappedRoot, prepareIncrementalBaseline, activateIncrementalBaseline } from './account-local-mapping'
import { stagePull, activatePulledState } from '../account/sync/pull'
import { transferBudget } from '../account/sync/outbox'
import type { SyncClient } from '../account/sync/client'
import { createPersonalDefinition } from '../domain'
import { ownWorkspaceSnapshot, disposeWorkspaceSnapshot, captureWorkspaceSnapshot, openHistoricalSnapshot, readCompactSnapshot, snapshotMetadata, type WorkspaceSnapshot } from './snapshot'
import { guestEvidenceFromFrozenCurrent } from './guest-evidence'
import { prepareLocalEvidence } from './local-evidence'
import { previewAccountWorkspaceRestore, stageAccountWorkspaceRestore, activateAccountWorkspaceRestore, releaseAccountWorkspaceRestoreStage } from './account-restore'
import { blobIdentity, hashBlob, memoryBlob, readBlob } from './blobs'
import { compactCatalogEvidenceFixture } from './catalog-evidence.test-helpers'
import { createAccountInheritedEvidencePreparation } from './account-evidence-snapshots'
import { capturedBackupEvidence, inheritWorkspaceSnapshot, registerCatalogBackupEvidence } from '../interchange/workspace-backup-evidence'

it('selects a managed pull successor and its exact mapped base in the existing remote-state transaction', async () => {
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  const fixture = await editorClosureFixture(), store = createAccountLocalStore(database, token), operation = accountLocalId()
  let projection: Awaited<ReturnType<typeof prepareManagedAccountProjection>> | undefined
  try {
    const initial = await prepareLocalWorkspace(store.adapter, operation, fixture.state, store.lifetime)
    const before = await activateLocalAccountCommit(database, token, await store.prepareActivation(operation, initial, undefined)); store.committed(operation)
    const client = { changes: async () => ({ version: 1, mode: 'initial', watermark: 0, publicationEpoch: 0, groups: [], hasMore: false, cursor: 'synthetic-pull' }) } as unknown as SyncClient
    const candidate = (await stagePull(database, token, client, async () => {}, transferBudget()))!
    const state = { ...fixture.state, planner: { ...fixture.state.planner, localData: createPersonalDefinition(fixture.state.planner.localData, { kind: 'item', name: 'Pulled exact record' }) } }
    const native = await prepareAccountWorkspace(database, token, state)
    projection = await prepareManagedAccountProjection(database, token, before, native)
    await expect(activatePulledState(database, token, candidate, before, native, undefined, undefined, () => { throw new Error('New dirty draft') }, [], undefined, projection.prepared)).rejects.toThrow('New dirty draft')
    expect(await database.profileMeta.get('active')).toEqual(before)
    expect(await database.syncState.get('remote')).toBeUndefined()
    expect(await readIncrementalMappedRoot(database, token, { ...before, headRevision: 1, head: projection.prepared.head })).toBeUndefined()
    await activatePulledState(database, token, candidate, before, native, undefined, undefined, () => {}, [], undefined, projection.prepared)
    const after = (await database.profileMeta.get('active'))!
    expect(after.head).toEqual(projection.prepared.head)
    expect(after.head).not.toEqual(native.head)
    expect(await readIncrementalMappedRoot(database, token, after)).toEqual(native.head)
    expect(await database.syncState.get('remote')).toBeDefined()
    expect(await database.syncState.get('scan')).toBeUndefined()
    const reopened = await openAccountManagedRepository(database, token, after)
    expect((await reopened.readWorkspace()).planner).toEqual(state.planner)
    expect((await reopened.readWorkspace()).editorDocuments).toEqual(fixture.state.editorDocuments)
    expect(await database.encryptedRevisions.get(before.head.revisionId)).toBeDefined()
  } finally { await projection?.dispose(); await store.dispose(); database.close(); invalidateProfile() }
}, 30_000)

it.each(['immediate sync', 'save before sync'] as const)('opens and syncs previously published compact account evidence with the writer disabled: %s', async mode => {
  const fixture = await compactCatalogEvidenceFixture(true)
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  const store = createAccountLocalStore(database, token), operationId = accountLocalId()
  const evidence = createAccountInheritedEvidencePreparation(database, token)
  const catalogBodies = [{ ref: fixture.ref, content: fixture.content }]
  const compact = await readCompactSnapshot(fixture.raw, catalogBodies, catalogBodies, { async check() {}, async dispose() {} })
  registerCatalogBackupEvidence(compact, { current: fixture.metadata, historical: new Map(), blobs: catalogBodies, catalogBodies })
  const archive = await inheritWorkspaceSnapshot(compact, [compact])
  let projection: Awaited<ReturnType<typeof prepareManagedAccountProjection>> | undefined
  let backup: Awaited<ReturnType<typeof captureWorkspaceSnapshot>> | undefined
  try {
    const initial = await prepareLocalWorkspace(store.adapter, operationId, { ...compact.state, planner: { ...compact.state.planner, catalogs: [] } }, store.lifetime)
    const before = await activateLocalAccountCommit(database, token, await store.prepareActivation(operationId, initial, undefined)); store.committed(operationId)

    // Seed the exact authenticated evidence graph that a fresh pull would receive
    vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
    const prepared = await evidence.prepare({ additions: [archive] })
    const native = await prepareAccountWorkspaceWithEvidence(database, token, compact.state, prepared)
    vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', false)

    if (mode === 'immediate sync') {
      const content = memoryBlob(new Uint8Array(fixture.ref.byteLength))
      const badBody = { ref: { ...fixture.ref, sha256: await hashBlob(content) }, content }
      const opened = { ...native.opened, state: { ...native.opened.state, blobs: [badBody] } }
      await expect(prepareManagedAccountProjection(database, token, before, { ...native, opened })).rejects.toThrow('Contradictory shared backup body')
      expect(await database.profileMeta.get('active')).toEqual(before)
    }

    const snapshots = await import('./snapshot'), portable = await import('../interchange/workspace-backup-evidence')
    const reopenHistorical = vi.spyOn(snapshots, 'openHistoricalSnapshot')
    const joinPortable = vi.spyOn(portable, 'joinWorkspaceSnapshotEvidence')
    try {
      projection = await prepareManagedAccountProjection(database, token, before, native)
      expect(reopenHistorical).not.toHaveBeenCalled()
      expect(joinPortable).not.toHaveBeenCalled()
    } finally { reopenHistorical.mockRestore(); joinPortable.mockRestore() }
    if (mode === 'immediate sync') {
      const root = prepared.records.find(record => record.revisionId === prepared.root.revisionId)!
      const chunkKey: [string, number] = [root.payloadId, 0]
      const original = (await database.stagedCipherChunks.get(chunkKey))!
      const damaged = original.bytes.slice()
      damaged[0] ^= 1
      await database.stagedCipherChunks.put({ ...original, bytes: damaged })
      try {
        await expect(activateLocalAccountCommit(database, token, projection.prepared)).rejects.toThrow('Account evidence ciphertext changed')
        expect(await database.profileMeta.get('active')).toEqual(before)
        expect(await database.encryptedRevisions.get(projection.prepared.head.revisionId)).toBeUndefined()
      } finally { await database.stagedCipherChunks.put(original) }
    }
    const after = await activateLocalAccountCommit(database, token, projection.prepared)
    backup = await captureWorkspaceSnapshot(await openAccountManagedRepository(database, token, after))
    expect(backup.state.planner.catalogs).toEqual([fixture.catalog])
    if (backup.version !== 3) throw new Error('The compact historical originals were lost')
    expect(backup.historicalEvidence?.snapshots).toContainEqual({ format: 'compact-v2', id: fixture.id })
    const { blobs, catalogBodies: retainedCatalogs } = capturedBackupEvidence(backup)
    for (const retained of [blobs, retainedCatalogs].map(values => values?.find(body => blobIdentity(body.ref) === blobIdentity(fixture.ref)))) {
      expect(retained?.ref).toEqual(fixture.ref)
      expect(await readBlob(retained!.content, fixture.ref.byteLength)).toEqual(await readBlob(fixture.content, fixture.ref.byteLength))
    }
    const historical = await openHistoricalSnapshot(backup, fixture.id)
    try { expect(snapshotMetadata(historical)).toEqual(fixture.raw) }
    finally { await disposeWorkspaceSnapshot(historical) }
    expect(await database.outbox.count()).toBe(0)
    await projection.dispose(); projection = undefined
    const installed = await openAccountJson(database, token, after.head, LocalWorkspaceRootV3Schema)
    if (mode === 'save before sync') {
      const repository = await openAccountManagedRepository(database, token, after)
      const current = (await repository.readWorkspace()).planner.localData
      await repository.save(createPersonalDefinition(current, { kind: 'item', name: 'First edit on this device' }), current.revision)
      const [pending] = await database.outbox.toArray()
      await activateIncrementalMapping(database, token, await prepareIncrementalMapping(database, token, pending!))
    }
    const selected = (await database.profileMeta.get('active'))!
    const synced = await captureAccountSyncWorkspace(database, token, selected)
    try {
      expect(synced.inheritedEvidence).toEqual(prepared.root)
      expect(await readIncrementalAccountEvidence(database, token, installed.inheritedEvidence)).toEqual(prepared.root)
      if (mode === 'save before sync') expect(synced.workspace.state.planner.localData.personalDefinitions).toEqual((await (await openAccountManagedRepository(database, token, selected)).readWorkspace()).planner.localData.personalDefinitions)
    } finally { await synced.dispose() }
  } finally {
    vi.unstubAllGlobals()
    if (backup) await disposeWorkspaceSnapshot(backup)
    await projection?.dispose()
    await evidence.abandon()
    await disposeWorkspaceSnapshot(archive)
    await store.dispose()
    database.close()
    invalidateProfile()
  }
}, 30_000)

it('validates installed V2 mapping frames in one strict traversal and refuses damaged ciphertext', async ({ annotate }) => {
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  const fixture = await editorClosureFixture(), owner = createAccountInheritedEvidencePreparation(database, token)
  const original = ownWorkspaceSnapshot({ dataGeneration: LAUNCH_DATA_GENERATION, version: 1, snapshotId: 'mapping-validation', capturedAt: fixture.state.planner.localData.updatedAt, revisionVector: {}, state: fixture.state }, { check: async () => {}, dispose: async () => {} })
  const archive = await inheritWorkspaceSnapshot(original, [original])
  const codec = vi.spyOn(await import('./document-codec'), 'decodeWorkspaceDocument')
  try {
    const historical = await owner.prepare({ additions: [archive] })
    const target = await prepareAccountWorkspaceWithEvidence(database, token, fixture.state, historical)
    await activateLocalAccountCommit(database, token, { version: 1, id: accountLocalId(), expected: undefined, head: target.head, records: target.records, validatedEvidence: historical.handle, intentStatus: 'mapped-local' })
    codec.mockClear()
    const strict = await authenticateAccountWorkspaceSubtree(database, token, target.head, { version: 2 })
    await strict.dispose()
    const frames = codec.mock.calls.length
    expect(frames).toBeGreaterThan(0)
    codec.mockClear()
    await validateAccountWorkspace(database, token, target.head, historical.handle)
    const validationFrames = codec.mock.calls.length
    expect(validationFrames).toBe(frames)
    codec.mockClear()
    const opened = await openAccountWorkspace(database, token, target.head, historical.handle)
    const reusableFrames = codec.mock.calls.length
    expect(reusableFrames).toBeGreaterThan(frames)
    await annotate(JSON.stringify({ strictFrames: frames, validationFrames, reusableFrames }), 'V2 document frame decodes')
    expect(opened.head).toEqual(target.head)

    const frame = (await database.encryptedRevisions.get(target.entries[0].ref.revisionId))!
    const chunk = (await database.stagedCipherChunks.get([frame.payloadId, 0]))!
    const bytes = chunk.bytes.slice(); bytes[bytes.length - 1] ^= 1
    await database.stagedCipherChunks.put({ ...chunk, bytes })
    await expect(validateAccountWorkspace(database, token, target.head, historical.handle)).rejects.toThrow()
  } finally {
    codec.mockRestore()
    await owner.abandon()
    await disposeWorkspaceSnapshot(archive)
    database.close()
    invalidateProfile()
  }
})

it('installs authenticated legacy history without rebuilding a portable archive', async () => {
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  const fixture = await editorClosureFixture(), store = createAccountLocalStore(database, token), operation = accountLocalId()
  const evidence = createAccountInheritedEvidencePreparation(database, token)
  const original = ownWorkspaceSnapshot({ dataGeneration: LAUNCH_DATA_GENERATION, version: 1, snapshotId: 'legacy-pull-history', capturedAt: fixture.state.planner.localData.updatedAt, revisionVector: {}, state: fixture.state }, { check: async () => {}, dispose: async () => {} })
  const archive = await inheritWorkspaceSnapshot(original, [original])
  let projection: Awaited<ReturnType<typeof prepareManagedAccountProjection>> | undefined
  let backup: WorkspaceSnapshot | undefined
  try {
    const initial = await prepareLocalWorkspace(store.adapter, operation, fixture.state, store.lifetime)
    const before = await activateLocalAccountCommit(database, token, await store.prepareActivation(operation, initial, undefined)); store.committed(operation)
    const prepared = await evidence.prepare({ additions: [archive] })
    const native = await prepareAccountWorkspaceWithEvidence(database, token, fixture.state, prepared)
    expect(native.validatedEvidence?.origin).toBe('evidence-v1')
    const portable = await import('../interchange/workspace-backup-evidence')
    const join = vi.spyOn(portable, 'joinWorkspaceSnapshotEvidence')
    try {
      projection = await prepareManagedAccountProjection(database, token, before, native)
      expect(join).not.toHaveBeenCalled()
    } finally { join.mockRestore() }
    const root = prepared.records.find(record => record.revisionId === prepared.root.revisionId)!
    const chunkKey: [string, number] = [root.payloadId, 0]
    const originalChunk = (await database.stagedCipherChunks.get(chunkKey))!
    const damaged = originalChunk.bytes.slice(); damaged[0] ^= 1
    await database.stagedCipherChunks.put({ ...originalChunk, bytes: damaged })
    try {
      await expect(activateLocalAccountCommit(database, token, projection.prepared)).rejects.toThrow('Account evidence ciphertext changed')
      expect(await database.profileMeta.get('active')).toEqual(before)
    } finally { await database.stagedCipherChunks.put(originalChunk) }
    const after = await activateLocalAccountCommit(database, token, projection.prepared)
    backup = await captureWorkspaceSnapshot(await openAccountManagedRepository(database, token, after))
    if (backup.version !== 2 || archive.version !== 2) throw new Error('Legacy history is missing')
    expect(backup.historicalEvidence).toEqual(archive.historicalEvidence)
    const id = archive.historicalEvidence.snapshots[0]!.id
    const metadata = capturedBackupEvidence(archive).historical.get(id)!
    const restored = capturedBackupEvidence(backup).historical.get(id)!
    expect(await readBlob(restored, metadata.byteLength)).toEqual(await readBlob(metadata, metadata.byteLength))
    const historical = await openHistoricalSnapshot(backup, id)
    try {
      for (const body of fixture.state.blobs) {
        const retained = historical.state.blobs.find(value => blobIdentity(value.ref) === blobIdentity(body.ref))!
        expect(retained.ref).toEqual(body.ref)
        expect(await readBlob(retained.content, body.ref.byteLength)).toEqual(await readBlob(body.content, body.ref.byteLength))
      }
    } finally { await disposeWorkspaceSnapshot(historical) }
  } finally {
    if (backup) await disposeWorkspaceSnapshot(backup)
    await projection?.dispose()
    await evidence.abandon()
    await disposeWorkspaceSnapshot(archive)
    await store.dispose()
    database.close()
    invalidateProfile()
  }
}, 30_000)

it('restores into managed selection while retaining destination and imported originals and the settled-sync guard', async () => {
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  const fixture = await editorClosureFixture(), store = createAccountLocalStore(database, token), operation = accountLocalId()
  const original = ownWorkspaceSnapshot({ dataGeneration: LAUNCH_DATA_GENERATION, version: 1, snapshotId: 'destination-original', capturedAt: fixture.state.planner.localData.updatedAt, revisionVector: { original: 'one' }, state: fixture.state }, { check: async () => {}, dispose: async () => {} })
  const state = { ...fixture.state, planner: { ...fixture.state.planner, localData: createPersonalDefinition(fixture.state.planner.localData, { kind: 'item', name: 'Imported managed restore' }) } }
  const incoming = ownWorkspaceSnapshot({ dataGeneration: LAUNCH_DATA_GENERATION, version: 1, snapshotId: 'incoming-original', capturedAt: state.planner.localData.updatedAt, revisionVector: { imported: 'two' }, state }, { check: async () => {}, dispose: async () => {} })
  let stage: Awaited<ReturnType<typeof stageAccountWorkspaceRestore>> | undefined, backup: Awaited<ReturnType<typeof captureWorkspaceSnapshot>> | undefined
  try {
    const evidence = await prepareLocalEvidence(store.adapter, operation, await guestEvidenceFromFrozenCurrent(original))
    const initial = await prepareLocalWorkspace(store.adapter, operation, fixture.state, store.lifetime, undefined, evidence)
    const before = await activateLocalAccountCommit(database, token, await store.prepareActivation(operation, initial, undefined)); store.committed(operation)
    await activateIncrementalBaseline(database, token, await prepareIncrementalBaseline(database, token, before))
    const preview = await previewAccountWorkspaceRestore(database, token, incoming)
    stage = await stageAccountWorkspaceRestore(preview)
    const unrelated = { id: accountLocalId(), ref: before.head, status: 'unmapped-local' as const }
    await database.outbox.add(unrelated)
    await expect(activateAccountWorkspaceRestore(stage)).rejects.toMatchObject({ code: 'LOCAL_REVISION_CONFLICT' })
    expect(await database.profileMeta.get('active')).toEqual(before)
    await database.outbox.delete(unrelated.id)
    const after = await activateAccountWorkspaceRestore(stage)
    expect(after.head).toEqual(stage.targetHead)
    const repository = await openAccountManagedRepository(database, token, after)
    backup = await captureWorkspaceSnapshot(repository)
    expect(backup.state.planner.localData).toEqual(state.planner.localData)
    if (backup.version !== 2) throw new Error('Managed restore history is missing')
    const originals = []
    for (const member of backup.historicalEvidence.snapshots) {
      const historical = await openHistoricalSnapshot(backup, member.id)
      try {
        originals.push(historical.state.planner.localData)
        for (const body of fixture.state.blobs) expect(await readBlob(historical.state.blobs.find(value => blobIdentity(value.ref) === blobIdentity(body.ref))!.content, body.ref.byteLength)).toEqual(await readBlob(body.content, body.ref.byteLength))
      } finally { await disposeWorkspaceSnapshot(historical) }
    }
    expect(originals).toContainEqual(fixture.state.planner.localData)
    expect(originals).toContainEqual(state.planner.localData)
    expect(await readIncrementalMappedRoot(database, token, after)).toBeDefined()
    expect((await database.outbox.toArray())[0]!.status).toBe('mapped-local')
  } finally { if (backup) await disposeWorkspaceSnapshot(backup); if (stage) await releaseAccountWorkspaceRestoreStage(stage); await disposeWorkspaceSnapshot(original); await disposeWorkspaceSnapshot(incoming); await store.dispose(); database.close(); invalidateProfile() }
}, 30_000)

it('reuses an authenticated unchanged archive on pull and rejects damaged retained archive control', async () => {
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  const fixture = await editorClosureFixture(), store = createAccountLocalStore(database, token), operation = accountLocalId()
  const original = ownWorkspaceSnapshot({ dataGeneration: LAUNCH_DATA_GENERATION, version: 1, snapshotId: 'unchanged-pull-history', capturedAt: fixture.state.planner.localData.updatedAt, revisionVector: {}, state: fixture.state }, { check: async () => {}, dispose: async () => {} })
  let projection: Awaited<ReturnType<typeof prepareManagedAccountProjection>> | undefined
  let backup: Awaited<ReturnType<typeof captureWorkspaceSnapshot>> | undefined
  try {
    const evidence = await prepareLocalEvidence(store.adapter, operation, await guestEvidenceFromFrozenCurrent(original))
    const initial = await prepareLocalWorkspace(store.adapter, operation, fixture.state, store.lifetime, undefined, evidence)
    let before = await activateLocalAccountCommit(database, token, await store.prepareActivation(operation, initial, undefined)); store.committed(operation)
    await activateIncrementalBaseline(database, token, await prepareIncrementalBaseline(database, token, before))
    const mapped = (await readIncrementalMappedRoot(database, token, before))!
    const state = { ...fixture.state, planner: { ...fixture.state.planner, localData: createPersonalDefinition(fixture.state.planner.localData, { kind: 'item', name: 'Accepted same-archive publication' }) } }
    const native = await prepareAccountWorkspace(database, token, state, await openAccountWorkspace(database, token, mapped))
    projection = await prepareManagedAccountProjection(database, token, before, native)
    before = await activateLocalAccountCommit(database, token, projection.prepared)
    const selected = await openAccountJson(database, token, before.head, LocalWorkspaceRootV3Schema)
    expect(selected.inheritedEvidence).toEqual(evidence)
    await projection.dispose(); projection = undefined
    const installed = { ...native, records: [] }
    const record = (await database.encryptedRevisions.get(evidence.revisionId))!, chunk = (await database.stagedCipherChunks.get([record.payloadId, 0]))!
    const damaged = chunk.bytes.slice(); damaged[0] ^= 1
    await database.stagedCipherChunks.put({ ...chunk, bytes: damaged })
    await expect(prepareManagedAccountProjection(database, token, before, installed)).rejects.toThrow()
    expect(await database.profileMeta.get('active')).toEqual(before)
    await database.stagedCipherChunks.put(chunk)
    projection = await prepareManagedAccountProjection(database, token, before, installed)
    const after = await activateLocalAccountCommit(database, token, projection.prepared)
    backup = await captureWorkspaceSnapshot(await openAccountManagedRepository(database, token, after))
    expect(backup.state.planner.localData.personalDefinitions).toEqual(state.planner.localData.personalDefinitions)
    if (backup.version !== 2) throw new Error('Historical originals are missing')
    for (const member of backup.historicalEvidence.snapshots) {
      const child = await openHistoricalSnapshot(backup, member.id)
      try {
        expect(child.state.planner.localData).toEqual(fixture.state.planner.localData)
        for (const body of fixture.state.blobs) expect(await readBlob(child.state.blobs.find(value => blobIdentity(value.ref) === blobIdentity(body.ref))!.content, body.ref.byteLength)).toEqual(await readBlob(body.content, body.ref.byteLength))
      } finally { await disposeWorkspaceSnapshot(child) }
    }
  } finally { if (backup) await disposeWorkspaceSnapshot(backup); await projection?.dispose(); await disposeWorkspaceSnapshot(original); await store.dispose(); database.close(); invalidateProfile() }
}, 30_000)
