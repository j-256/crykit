import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import { BUNDLED_CATALOGS, CURRENT_CATALOG } from '../catalog/bundled'
import { SYNTHETIC_PACKAGED_CATALOG } from './catalog-writer.test-helpers'
import { SYNTHETIC_RETAINED_CATALOG } from '../domain/retained-catalog.test-helpers'
import { sourcePayloadValid } from '../domain/source-fulfillment'
import { compactCatalogEvidenceFixture } from './catalog-evidence.test-helpers'
import { ownWorkspaceSnapshot, snapshotMetadata, disposeWorkspaceSnapshot } from './snapshot'
import { captureCompactCatalogSnapshot } from './catalog-capture'
import { capturedBackupEvidence, equalMetadataStreams, inheritWorkspaceSnapshot, historicalEvidenceId } from '../interchange/workspace-backup-evidence'
import { exportWorkspaceBackup, readWorkspaceBackup } from '../interchange/workspace-backup'

// Keep production membership intact while giving isolated writer contracts a bounded exact source
vi.mock('../catalog/bundled', async importOriginal => {
  const actual = await importOriginal<typeof import('../catalog/bundled')>()
  const { SYNTHETIC_PACKAGED_CATALOG } = await import('./catalog-writer.test-helpers')
  return { ...actual, BUNDLED_CATALOGS: Object.freeze([...actual.BUNDLED_CATALOGS, SYNTHETIC_PACKAGED_CATALOG]) }
})

async function fixture(catalog = SYNTHETIC_PACKAGED_CATALOG) {
  const f = await compactCatalogEvidenceFixture(false, catalog)
  return ownWorkspaceSnapshot({ ...f.legacy.raw, state: { ...f.legacy.raw.state, blobs: [] } }, { async check() {}, async dispose() {} })
}
it('leaves production captures unchanged while the writer capability is disabled', async () => {
  const source = await fixture()
  expect(await captureCompactCatalogSnapshot(source)).toBe(source)
})
it('requires declared membership and exact encoded body even for a valid retained source', async () => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  try {
    expect(BUNDLED_CATALOGS).toContain(CURRENT_CATALOG)
    expect(BUNDLED_CATALOGS).toContain(SYNTHETIC_PACKAGED_CATALOG)
    expect(BUNDLED_CATALOGS).not.toContain(SYNTHETIC_RETAINED_CATALOG)
    const inline = await captureCompactCatalogSnapshot(await fixture(SYNTHETIC_RETAINED_CATALOG))
    try {
      expect(snapshotMetadata(inline).state.planner.catalogs[0]).toMatchObject({ kind: 'inline-catalog' })
      expect(capturedBackupEvidence(inline).catalogBodies).toEqual([])
    } finally { await disposeWorkspaceSnapshot(inline) }
    const reordered = Object.fromEntries(Object.entries(SYNTHETIC_PACKAGED_CATALOG).reverse()) as unknown as typeof SYNTHETIC_PACKAGED_CATALOG
    expect(sourcePayloadValid(reordered)).toBe(true)
    const source = await fixture(reordered)
    try { await expect(captureCompactCatalogSnapshot(source)).rejects.toThrow('Packaged catalog frame differs from the exact bundled body') }
    finally { await disposeWorkspaceSnapshot(source) }
  } finally { vi.unstubAllGlobals() }
})

it('captures exact bundled references and shares one fallback across new inherited captures', async () => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  try {
    const source = await fixture(), compact = await captureCompactCatalogSnapshot(source)
    expect(compact.version).toBe(3)
    expect(compact.state).toEqual(source.state)
    const metadata = snapshotMetadata(compact)
    expect(metadata.state.planner.catalogs[0]).toMatchObject({ kind: 'retained-catalog-reference' })
    expect(JSON.stringify(metadata)).not.toContain('compressed-catalog-snapshot')
    const next = await captureCompactCatalogSnapshot(ownWorkspaceSnapshot({ ...source, snapshotId: 'second-capture' }, { async check() {}, async dispose() {} }))
    const inherited = await inheritWorkspaceSnapshot(next, [source, compact, next])
    expect(inherited.version).toBe(3)
    const evidence = capturedBackupEvidence(inherited)
    expect(evidence.catalogBodies).toHaveLength(1)
    expect(inherited.historicalEvidence.snapshots).toHaveLength(3)
    expect(await equalMetadataStreams(evidence.historical.get(await historicalEvidenceId(capturedBackupEvidence(source).current))!, capturedBackupEvidence(source).current)).toBe(true)
    const restored = await readWorkspaceBackup(exportWorkspaceBackup(inherited))
    expect(restored.state).toEqual(inherited.state)
    expect(capturedBackupEvidence(restored).catalogBodies).toHaveLength(1)
    await expect((async () => { for await (const _bytes of exportWorkspaceBackup(inherited, { version: '2.1.0' })) {} })()).rejects.toThrow(/exact compact.*provenance.*2.2.0/i)
    await disposeWorkspaceSnapshot(restored); await disposeWorkspaceSnapshot(inherited)
  } finally { vi.unstubAllGlobals() }
})

it('writes mixed guest and encrypted account evidence with one retained fallback and exact legacy streams', async () => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  const { guestEvidenceFromSnapshot, writeCapturedGuestEvidence, readGuestEvidence, GUEST_FILES_V1_STORES, GUEST_EVIDENCE_STORES, emptyPlannerEvidence, compareGuestEvidence } = await import('./guest-evidence')
  const { AccountDatabase } = await import('../persistence/account-database')
  const { installProfile, invalidateProfile } = await import('../account/profile')
  const { createAccountInheritedEvidencePreparation, openAccountInheritedEvidence, accountInheritedSources } = await import('./account-evidence-snapshots')
  const token = installProfile((await import('./account-cache')).accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  try {
    const source = await fixture(), compact = await captureCompactCatalogSnapshot(source), inherited = await inheritWorkspaceSnapshot(compact, [source, compact])
    const evidence = await guestEvidenceFromSnapshot(inherited, emptyPlannerEvidence())
    const tables = new Map<string, Map<string, unknown>>(Object.keys({ ...GUEST_FILES_V1_STORES, ...GUEST_EVIDENCE_STORES }).map(name => [name, new Map()]))
    const key = (row: { key: string; index?: number }) => row.index === undefined ? row.key : JSON.stringify([row.key, row.index])
    await writeCapturedGuestEvidence(evidence, { async put(table, value) { const row = structuredClone(value) as { key: string; index?: number }; tables.get(table)!.set(key(row), row) } })
    const reopened = await readGuestEvidence({ tables: [...tables.keys()], async get(table, key) { return structuredClone(tables.get(table)!.get(typeof key === 'string' ? key : JSON.stringify(key))) }, async keys(table) { return [...tables.get(table)!.keys()].map(key => table === 'evidenceChunks' ? JSON.parse(key) : key) } }, async () => {})
    await compareGuestEvidence(evidence, reopened)
    const prepared = await createAccountInheritedEvidencePreparation(database, token).prepare({ additions: [inherited] })
    expect(prepared.handle.origin).toBe('evidence-v2')
    await database.encryptedRevisions.bulkAdd([...prepared.records])
    const handle = await openAccountInheritedEvidence(database, token, prepared.root)
    expect((await accountInheritedSources(handle)).catalogBodies).toHaveLength(1)
    const next = await createAccountInheritedEvidencePreparation(database, token).prepare({ base: handle })
    expect(next.root).toEqual(prepared.root)
    expect(next.records).toEqual([])
    const another = await captureCompactCatalogSnapshot(ownWorkspaceSnapshot({ ...source, snapshotId: 'another-current-capture' }, { async check() {}, async dispose() {} }))
    const extension = await inheritWorkspaceSnapshot(another, [another])
    const expanded = await createAccountInheritedEvidencePreparation(database, token).prepare({ base: handle, additions: [extension] })
    const fallbackLength = capturedBackupEvidence(inherited).catalogBodies![0].ref.byteLength
    expect(expanded.records.filter(record => record.descriptor.plainBytes === fallbackLength)).toEqual([])
    expect((await accountInheritedSources(expanded.handle)).members).toHaveLength(3)
    if (process.env.CRYKIT_CATALOG_WRITER_MEASUREMENTS) {
      const { writeFileSync } = await import('node:fs')
      const rows = [...tables.get('evidenceChunks')!.values()] as { key: string; bytes: Uint8Array }[]
      writeFileSync(process.env.CRYKIT_CATALOG_WRITER_MEASUREMENTS, JSON.stringify({ legacyCurrentMetadataBytes: capturedBackupEvidence(source).current.byteLength, compactCurrentMetadataBytes: capturedBackupEvidence(compact).current.byteLength, retainedFallbackFrameBytes: fallbackLength, guestFallbackChunkBytes: rows.filter(row => row.key.startsWith('catalog-body:')).reduce((sum, row) => sum + row.bytes.length, 0), accountInitialEvidenceCipherBytes: prepared.records.reduce((sum, row) => sum + row.descriptor.chunks.reduce((total, chunk) => total + chunk.cipherBytes, 0), 0), accountAddedCaptureCipherBytes: expanded.records.reduce((sum, row) => sum + row.descriptor.chunks.reduce((total, chunk) => total + chunk.cipherBytes, 0), 0), accountAddedFallbackRecords: expanded.records.filter(row => row.descriptor.plainBytes === fallbackLength).length }, null, 2))
    }
    await expanded.dispose(); await disposeWorkspaceSnapshot(extension)
    await next.dispose(); await handle.dispose(); await prepared.dispose(); await disposeWorkspaceSnapshot(inherited)
  } finally { invalidateProfile(); await database.delete(); vi.unstubAllGlobals() }
})

it('migrates a managed account encoding without a personal edit and rejects a stale activation', async () => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  const { AccountDatabase, activateLocalAccountCommit } = await import('../persistence/account-database')
  const { installProfile, invalidateProfile } = await import('../account/profile')
  const { accountLocalId } = await import('./account-cache')
  const { seedManagedWorkspace } = await import('../persistence/managed-sync.test-helpers')
  const { prepareAccountCatalogMigration } = await import('./catalog-migration')
  const { captureManagedAccountSnapshot } = await import('./account-managed-snapshot')
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  try {
    const original = await fixture()
    const { editorClosureFixture } = await import('./test-helpers')
    const native = await editorClosureFixture()
    await seedManagedWorkspace(database, token, { ...original.state, blobs: native.state.blobs, retainedContent: native.state.retainedContent })
    const expected = (await database.profileMeta.get('active'))!
    const migration = await prepareAccountCatalogMigration(database, token, expected)
    expect(await database.profileMeta.get('active')).toEqual(expected)
    await database.profileMeta.put({ ...expected, headRevision: expected.headRevision + 1 })
    await expect(activateLocalAccountCommit(database, token, migration.prepared)).rejects.toThrow()
    await database.profileMeta.put(expected)
    const target = await activateLocalAccountCommit(database, token, migration.prepared)
    const snapshot = await captureManagedAccountSnapshot(database, token, target)
    expect(snapshot.state.planner.localData).toEqual(original.state.planner.localData)
    expect(snapshot.state.planner.history).toEqual(original.state.planner.history)
    expect(snapshot.version).toBe(3)
    expect(capturedBackupEvidence(snapshot).catalogBodies).toHaveLength(1)
    await disposeWorkspaceSnapshot(snapshot); await migration.dispose()
  } finally { invalidateProfile(); await database.delete(); vi.unstubAllGlobals() }
})

it.each(['quota', 'interrupted', 'stale', 'lost-response'] as const)('keeps guest migration atomic through %s', async fault => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  const { GuestCoordinatorDatabase } = await import('./guest-coordinator')
  const stores = await import('./guest-local-store')
  const { prepareLocalWorkspace, admitLocalRoot } = await import('./local-root')
  const { migrateGuestCatalogs } = await import('./catalog-migration')
  const { invalidateProfile } = await import('../account/profile')
  invalidateProfile()
  const database = new GuestCoordinatorDatabase(`synthetic-catalog-migration-${crypto.randomUUID()}`)
  try {
    const original = await fixture(), store = stores.createGuestLocalStore(database, () => {}), operationId = crypto.randomUUID(), lifetime = { check() {}, async assertCurrent() {} }
    const prepared = await prepareLocalWorkspace(store.adapter, operationId, original.state, lifetime)
    const before = (await store.activate(operationId, prepared.head, undefined, () => {})).target
    const create = stores.createGuestLocalStore
    let activated = 0
    vi.spyOn(stores, 'createGuestLocalStore').mockImplementation((database, check) => {
      const store = create(database, check)
      return { ...store, async flush(id) {
        if (fault === 'quota') throw new DOMException('synthetic quota', 'QuotaExceededError')
        await store.flush(id)
        if (fault === 'interrupted') throw new Error('synthetic interrupted staging')
        if (fault === 'stale') await database.active.put({ key: 'active', manifest: { ...before, revision: before.revision + 1 } } as never)
      }, async activate(...args) {
        const result = await store.activate(...args); activated++
        if (fault === 'lost-response') throw new Error('synthetic lost activation response')
        return result
      } }
    })
    if (fault === 'lost-response') {
      const target = await migrateGuestCatalogs(database, before, () => {})
      expect(activated).toBe(1)
      expect((await database.active.get('active'))!.manifest).toEqual(target)
      const result = await admitLocalRoot(create(database, () => {}).adapter, target.root, lifetime)
      expect(result.state.planner).toEqual(original.state.planner)
    } else {
      await expect(migrateGuestCatalogs(database, before, () => {})).rejects.toThrow()
      expect(activated).toBe(0)
      expect((await database.active.get('active'))!.manifest).toEqual(fault === 'stale' ? { ...before, revision: before.revision + 1 } : before)
      expect((await admitLocalRoot(create(database, () => {}).adapter, before.root, lifetime)).state.planner).toEqual(original.state.planner)
    }
  } finally { vi.restoreAllMocks(); vi.unstubAllGlobals(); await database.delete() }
})

it('retains inline imports and original source bytes in compact archives and planner ZIP exports', async () => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  const { previewCrystalEdit } = await import('../interchange/crystal-edit')
  const { previewImport } = await import('../interchange/import')
  const { exportAccountPlannerSnapshot } = await import('./account-planner-export')
  const { memoryBlob, readBlob } = await import('./blobs')
  try {
    const source = await fixture(), bytes = new TextEncoder().encode('{ "ID": "Synthetic compact original", "EditorVersion": 34, "Items": [{ "ID": 9000, "Name": "Unknown stock" }] }')
    const imported = await previewCrystalEdit(bytes, 'synthetic-original.json'), original = imported.proposed.sources[0]!
    const { bytes: originalBytes, ...metadata } = original
    const ref = { documentId: 'source-original', revisionId: 'source-original-1', byteLength: originalBytes.length, sha256: metadata.digest, encoding: 'bytes' as const }
    const state = { ...source.state, planner: { ...source.state.planner, catalogs: [...imported.proposed.catalogs, ...source.state.planner.catalogs], sources: [{ ...metadata, original: ref }] }, blobs: [{ ref, content: memoryBlob(originalBytes) }] }
    const compact = await captureCompactCatalogSnapshot(ownWorkspaceSnapshot({ ...source, state }, { async check() {}, async dispose() {} }))
    expect(snapshotMetadata(compact).state.planner.catalogs[0]).toMatchObject({ kind: 'inline-catalog' })
    const restored = await readWorkspaceBackup(exportWorkspaceBackup(compact))
    expect(restored.state.planner).toEqual(state.planner)
    expect(await readBlob(restored.state.blobs[0].content, bytes.length)).toEqual(bytes)
    const zip = await exportAccountPlannerSnapshot(restored.state.planner, [{ ...original, bytes: originalBytes.slice() }])
    const preview = await previewImport(zip, 'compact-planner.zip')
    expect(preview.proposed.catalogs).toEqual(state.planner.catalogs)
    expect(preview.proposed.sources[0].bytes).toEqual(bytes)
    expect(preview.proposed.sources[0].catalogs).toEqual(original.catalogs)
    await disposeWorkspaceSnapshot(restored); await disposeWorkspaceSnapshot(compact)
  } finally { vi.unstubAllGlobals() }
})

it.each(['quota', 'interrupted', 'corrupt-readback', 'corrupt-intent'] as const)('leaves account selection and originals intact after %s', async fault => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  const { AccountDatabase, activateLocalAccountCommit } = await import('../persistence/account-database')
  const { installProfile, invalidateProfile } = await import('../account/profile')
  const { accountLocalId } = await import('./account-cache')
  const { seedManagedWorkspace } = await import('../persistence/managed-sync.test-helpers')
  const { prepareAccountCatalogMigration } = await import('./catalog-migration')
  const stores = await import('./account-local-store')
  const { IncrementalWorkspaceIntentSchema } = await import('./account-mapping-origin')
  const { readBlob } = await import('./blobs')
  const { maxDocumentBytes } = await import('../account/protocol')
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  let migration: Awaited<ReturnType<typeof prepareAccountCatalogMigration>> | undefined
  try {
    const original = await fixture()
    await seedManagedWorkspace(database, token, original.state)
    const expected = (await database.profileMeta.get('active'))!
    const descriptors = await database.encryptedRevisions.toArray(), chunks = await database.stagedCipherChunks.toArray()
    const journal = await database.migrationJournal.toArray(), heads = await database.documentHeads.toArray()
    const previous = new Set(descriptors.map(record => record.revisionId))
    let injected = false, intentRef: import('./local-root').LocalRecordRef | undefined
    const create = stores.createAccountLocalStore
    vi.spyOn(stores, 'createAccountLocalStore').mockImplementation((...args) => {
      const store = create(...args), stage = store.adapter.stage
      let lastStage: { ref: import('./local-root').LocalRecordRef; source: Parameters<typeof stage>[1] } | undefined
      store.adapter.stage = async (...args) => {
        const ref = await stage(...args)
        lastStage = { ref, source: args[1] }
        return ref
      }
      return { ...store, async persistOperation(...args) {
        if (fault === 'quota') throw new DOMException('synthetic quota', 'QuotaExceededError')
        await store.persistOperation(...args)
        if (fault === 'interrupted') throw new Error('synthetic interruption')
        // Random revision ordering can select the separate intent instead of the graph being reopened
        // Read the producer's plaintext only: pre-admitting ciphertext would change the boundary under test
        expect(lastStage).toBeDefined()
        const bytes = await readBlob(lastStage!.source, maxDocumentBytes)
        let intent: ReturnType<typeof IncrementalWorkspaceIntentSchema.parse>
        try { intent = IncrementalWorkspaceIntentSchema.parse(JSON.parse(new TextDecoder().decode(bytes))) }
        finally { bytes.fill(0) }
        expect(intent.operationId).toBe(args[0])
        expect(intent.before).toEqual(expected.head)
        intentRef = lastStage!.ref
        const target = fault === 'corrupt-intent' ? intentRef : intent.after
        const changed = (await database.encryptedRevisions.get(target.revisionId))!
        expect(changed.descriptor.documentId).toBe(target.documentId)
        expect(previous.has(changed.revisionId)).toBe(false)
        const chunk = (await database.stagedCipherChunks.get([changed.payloadId, 0]))!
        expect(chunk.bytes.length).toBeGreaterThan(0)
        const corrupted = chunk.bytes.slice(); corrupted[0] ^= 1
        await database.stagedCipherChunks.put({ ...chunk, bytes: corrupted })
        expect((await database.stagedCipherChunks.get([changed.payloadId, 0]))!.bytes).toEqual(corrupted)
        injected = true
      } }
    })
    if (fault === 'corrupt-intent') {
      migration = await prepareAccountCatalogMigration(database, token, expected)
      expect(injected).toBe(true)
      expect(migration.prepared.intent).toEqual(intentRef)
      // The live producer retains intent observations; the atomic activation must recheck their actual bytes
      await expect(activateLocalAccountCommit(database, token, migration.prepared)).rejects.toThrow('Consumed encrypted bytes changed')
    } else {
      await expect(prepareAccountCatalogMigration(database, token, expected)).rejects.toThrow()
      if (fault === 'corrupt-readback') expect(injected).toBe(true)
    }
    expect(await database.profileMeta.get('active')).toEqual(expected)
    expect(await database.outbox.count()).toBe(0)
    expect(await database.migrationJournal.toArray()).toEqual(journal)
    expect(await database.documentHeads.toArray()).toEqual(heads)
    expect((await database.encryptedRevisions.toArray()).filter(record => previous.has(record.revisionId))).toEqual(descriptors)
    const payloads = new Set(descriptors.map(record => record.payloadId))
    expect((await database.stagedCipherChunks.toArray()).filter(chunk => payloads.has(chunk.payloadId))).toEqual(chunks)
    const store = create(database, token), { admitLocalRoot } = await import('./local-root')
    expect((await admitLocalRoot(store.adapter, expected.head, store.lifetime)).state.planner).toEqual(original.state.planner)
    await store.dispose()
  } finally { await migration?.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); invalidateProfile(); await database.delete() }
})

it('cancels a blocked compact metadata reader when account preparation is abandoned', async () => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  const { AccountDatabase } = await import('../persistence/account-database')
  const { installProfile, invalidateProfile } = await import('../account/profile')
  const { accountLocalId } = await import('./account-cache')
  const { createAccountInheritedEvidencePreparation } = await import('./account-evidence-snapshots')
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  try {
    const compact = await captureCompactCatalogSnapshot(await fixture()), inherited = await inheritWorkspaceSnapshot(compact, [compact])
    const evidence = capturedBackupEvidence(inherited), [id, metadata] = [...evidence.historical][0]
    let entered!: () => void, unblock!: (value: IteratorResult<Uint8Array>) => void, cancelled = false
    const opened = new Promise<void>(resolve => { entered = resolve })
    ;(evidence.historical as Map<string, typeof metadata>).set(id, { byteLength: metadata.byteLength, open() { const iterator: AsyncIterableIterator<Uint8Array> = { [Symbol.asyncIterator]() { return iterator }, next() { entered(); return new Promise<IteratorResult<Uint8Array>>(resolve => { unblock = resolve }) }, async return() { cancelled = true; unblock({ done: true, value: undefined }); return { done: true, value: undefined } } }; return iterator } })
    const operation = createAccountInheritedEvidencePreparation(database, token)
    const pending = operation.prepare({ additions: [inherited] })
    const rejected = expect(pending).rejects.toThrow()
    await opened
    await operation.abandon()
    await rejected
    expect(cancelled).toBe(true)
    expect(await database.profileMeta.count()).toBe(0)
    await disposeWorkspaceSnapshot(inherited)
  } finally { vi.unstubAllGlobals(); invalidateProfile(); await database.delete() }
})

it('restores a compact account archive through the public preview and activation callers without a V1 downgrade', async () => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  const { AccountDatabase } = await import('../persistence/account-database')
  const { installProfile, invalidateProfile } = await import('../account/profile')
  const { accountLocalId } = await import('./account-cache')
  const { seedManagedWorkspace, prepareManagedSync } = await import('../persistence/managed-sync.test-helpers')
  const restore = await import('./account-restore')
  const { captureManagedAccountSnapshot } = await import('./account-managed-snapshot')
  const { editorClosureFixture } = await import('./test-helpers')
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  try {
    const destination = await fixture(), native = await editorClosureFixture()
    await seedManagedWorkspace(database, token, destination.state)
    await prepareManagedSync(database, token)
    const source = await captureCompactCatalogSnapshot(ownWorkspaceSnapshot({ ...destination, snapshotId: 'explicit-compact-restore', state: { ...native.state, planner: { ...native.state.planner, catalogs: destination.state.planner.catalogs } } }, { async check() {}, async dispose() {} }))
    const original = capturedBackupEvidence(source), preview = await restore.previewAccountWorkspaceRestore(database, token, source)
    const stage = await restore.stageAccountWorkspaceRestore(preview)
    try {
      const target = await restore.activateAccountWorkspaceRestore(stage), captured = await captureManagedAccountSnapshot(database, token, target)
      try {
        expect(captured.version).toBe(3)
        const evidence = capturedBackupEvidence(captured)
        expect(evidence.catalogBodies).toHaveLength(1)
        const id = await (await import('../interchange/workspace-backup-catalog')).compactHistoricalIdentity(original.current)
        expect(await equalMetadataStreams(evidence.historical.get(id)!, original.current)).toBe(true)
        for (const body of original.blobs) expect(await equalMetadataStreams(evidence.blobs.find(value => value.ref.sha256 === body.ref.sha256)!.content, body.content)).toBe(true)
      } finally { await disposeWorkspaceSnapshot(captured) }
    } finally { await restore.releaseAccountWorkspaceRestoreStage(stage); restore.releaseAccountWorkspaceRestorePreview(preview); await disposeWorkspaceSnapshot(source) }
  } finally { vi.unstubAllGlobals(); invalidateProfile(); await database.delete() }
})

it('releases cancelled compact restore staging and fences a previously staged restore after a concurrent save', async () => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  const { AccountDatabase } = await import('../persistence/account-database')
  const { installProfile, invalidateProfile } = await import('../account/profile')
  const { accountLocalId } = await import('./account-cache')
  const { seedManagedWorkspace, prepareManagedSync } = await import('../persistence/managed-sync.test-helpers')
  const { openAccountRepository } = await import('./account-repository')
  const { createPersonalDefinition } = await import('../domain/local-data')
  const restore = await import('./account-restore')
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  const storage = () => database.transaction('r', database.tables, async () => ({
    active: await database.profileMeta.get('active'), heads: await database.documentHeads.toArray(),
    outbox: await database.outbox.toArray(), journal: await database.migrationJournal.toArray(),
    sync: await database.syncState.toArray(), records: await database.encryptedRevisions.toArray(),
    chunks: await database.stagedCipherChunks.toArray(), reserved: await database.preparationPayloads.toArray(),
  }))
  let snapshot: Awaited<ReturnType<typeof readWorkspaceBackup>> | undefined
  let preview: Awaited<ReturnType<typeof restore.previewAccountWorkspaceRestore>> | undefined
  let stage: Awaited<ReturnType<typeof restore.stageAccountWorkspaceRestore>> | undefined
  try {
    const destination = await fixture(), source = await captureCompactCatalogSnapshot(await fixture())
    try { snapshot = await readWorkspaceBackup(exportWorkspaceBackup(source)) }
    finally { await disposeWorkspaceSnapshot(source) }
    expect(snapshot.version).toBe(3)
    await seedManagedWorkspace(database, token, destination.state)
    await prepareManagedSync(database, token)
    const before = await storage()
    preview = await restore.previewAccountWorkspaceRestore(database, token, snapshot)
    stage = await restore.stageAccountWorkspaceRestore(preview)
    expect(await database.stagedCipherChunks.count()).toBeGreaterThan(before.chunks.length)
    await restore.releaseAccountWorkspaceRestoreStage(stage)
    await expect(restore.activateAccountWorkspaceRestore(stage)).rejects.toThrow('A staged account restore is required')
    expect(await storage()).toEqual(before)

    stage = await restore.stageAccountWorkspaceRestore(preview)
    const repository = await openAccountRepository(token)
    const loaded = await repository.load()
    const winner = await repository.save(createPersonalDefinition(loaded.localData, { kind: 'item', name: 'Concurrent winning definition' }), loaded.revision)
    const during = await storage()
    expect(during.active?.headRevision).toBe(before.active!.headRevision + 1)
    expect(during.outbox).toHaveLength(1)
    await expect(restore.activateAccountWorkspaceRestore(stage)).rejects.toMatchObject({ code: 'LOCAL_REVISION_CONFLICT', message: 'This account changed in another tab. Reload before saving.' })
    expect(await storage()).toEqual(during)
    await restore.releaseAccountWorkspaceRestoreStage(stage)
    const after = await storage()
    const keptPayloads = new Set(after.records.map(record => record.payloadId))
    expect(after).toEqual({ ...during, chunks: during.chunks.filter(chunk => keptPayloads.has(chunk.payloadId)), reserved: before.reserved })
    expect((await (await openAccountRepository(token)).load()).localData).toEqual(winner.localData)
  } finally {
    if (stage) await restore.releaseAccountWorkspaceRestoreStage(stage)
    if (preview) restore.releaseAccountWorkspaceRestorePreview(preview)
    if (snapshot) await disposeWorkspaceSnapshot(snapshot)
    vi.unstubAllGlobals(); invalidateProfile(); await database.delete()
  }
})

it('does not encode discarded legacy metadata while capturing compact native bodies', async () => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  const { observeBackupJsonWork } = await import('../interchange/workspace-backup-json')
  const source = await fixture()
  let encodedBytes = 0
  const stop = observeBackupJsonWork((counter, bytes) => { if (counter === 'encodedOutputBytes') encodedBytes += bytes })
  try {
    const compact = await captureCompactCatalogSnapshot(source)
    stop()
    expect(encodedBytes).toBe(capturedBackupEvidence(compact).current.byteLength)
    expect(capturedBackupEvidence(compact).blobs).toEqual(source.state.blobs)
    await disposeWorkspaceSnapshot(compact)
  } finally { stop(); vi.unstubAllGlobals() }
})

it('keeps newly selected merge catalogs compact while preserving exact legacy originals', async () => {
  vi.stubGlobal('__CRYKIT_COMPACT_CATALOG_QUALIFICATION__', true)
  const { AccountDatabase } = await import('../persistence/account-database')
  const { installProfile, invalidateProfile } = await import('../account/profile')
  const { accountLocalId } = await import('./account-cache')
  const { seedManagedWorkspace } = await import('../persistence/managed-sync.test-helpers')
  const { createGuestCopyService } = await import('./guest-copy')
  const { captureManagedAccountSnapshot } = await import('./account-managed-snapshot')
  const { readBackupMetadata } = await import('../interchange/workspace-backup-evidence')
  const { workspace, now } = await import('./signin-merge.test-helpers')
  const { createBlankLocalData } = await import('../domain/local-data')
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32))), database = new AccountDatabase(token.accountId)
  const base = await fixture()
  const { createPlaythroughWithSetup } = await import('../domain/game-setups')
  const catalog = base.state.planner.catalogs[0]
  const localData = createPlaythroughWithSetup(base.state.planner.localData, { label: 'Synthetic pinned Progress', catalogLock: { [catalog.id]: catalog.revisionId }, now })
  const legacy = ownWorkspaceSnapshot({ ...base, state: { ...base.state, planner: { ...base.state.planner, localData } } }, { async check() {}, async dispose() {} })
  const exact = capturedBackupEvidence(legacy).current, legacyId = await historicalEvidenceId(exact)
  const source = await inheritWorkspaceSnapshot(await captureCompactCatalogSnapshot(legacy), [legacy])
  const service = createGuestCopyService(async () => source)
  try {
    await seedManagedWorkspace(database, token, workspace(createBlankLocalData({ now })))
    const preview = await service.previewSigninMerge(token)
    await service.commitGuestCopy(token, preview)
    const saved = await captureManagedAccountSnapshot(database, token, (await database.profileMeta.get('active'))!)
    try {
      const evidence = capturedBackupEvidence(saved)
      expect(await equalMetadataStreams(evidence.historical.get(legacyId)!, exact)).toBe(true)
      const members = await Promise.all([...evidence.historical.values()].map(readBackupMetadata)) as { version: number; snapshotId: string; state: { planner: { catalogs: unknown[] } } }[]
      const selection = members.find(member => member.snapshotId.endsWith(':selection'))!
      expect(selection).toBeDefined()
      expect(selection.version).toBe(3)
      expect(selection.state.planner.catalogs).toEqual([expect.objectContaining({ kind: 'retained-catalog-reference' })])
      expect(evidence.catalogBodies).toHaveLength(1)
    } finally { await disposeWorkspaceSnapshot(saved) }
  } finally { await service.dispose(); invalidateProfile(); await database.delete(); vi.unstubAllGlobals() }
})
