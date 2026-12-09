import { LAUNCH_DATA_GENERATION } from '../domain/data-generation'
import 'fake-indexeddb/auto'
import { randomBytes } from 'node:crypto'
import { IDBFactory } from 'fake-indexeddb'
import Dexie from 'dexie'
import { afterEach, expect, it, vi } from 'vitest'
import { createServiceFixture } from '../../worker/testing/service-fixture'
import { accountLocalId } from '../workspace/account-cache'
import type { ServiceFixture } from '../../worker/testing/service-fixture'
import { AccountDatabase } from '../persistence/account-database'
import { installProfile, invalidateProfile } from '../account/profile'
import { openAccountRepository } from '../workspace/account-repository'
import { registerSyncProjectionGuard, runSyncIteration } from '../account/sync/outbox'
import { SyncError } from '../account/sync/client'

import { prepareManagedSync, seedManagedWorkspace } from './managed-sync.test-helpers'

import { customer } from './sync-customer.test-helpers'
import { previewCrystalEdit } from '../interchange/crystal-edit'
import { importLibrarySource } from '../workspace/mod-repository'

// Each file owns its profile and database lifetime; the shared sign-in helper retains no state
let service: ServiceFixture | undefined
afterEach(async () => { vi.unstubAllGlobals(); invalidateProfile(); await service?.dispose() })
it.each(['disjoint', 'local-superset'] as const)('preserves %s historical originals and reexports them on both devices', async mode => {
  const { activateLocalAccountCommit } = await import('./account-database')
  const { openAccountWorkspace, prepareAccountWorkspaceWithEvidence } = await import('../workspace/account-graph')
  const { createAccountInheritedEvidencePreparation, openAccountInheritedEvidence } = await import('../workspace/account-evidence-snapshots')
  const { editorClosureFixture } = await import('../workspace/test-helpers')
  const { inheritWorkspaceSnapshot } = await import('../interchange/workspace-backup-evidence')
  const { stageMappedWorkspaceIntent, mappedChanges } = await import('../workspace/account-intents')
  const { cipherRef } = await import('../workspace/account-cache')
  const { captureWorkspaceSnapshot, disposeWorkspaceSnapshot, openHistoricalSnapshot } = await import('../workspace/snapshot')
  const { exportWorkspaceBackup, readWorkspaceBackup } = await import('../interchange/workspace-backup')
  const { readBlob } = await import('../workspace/blobs')
  const { prepareIncrementalBaseline, activateIncrementalBaseline, readIncrementalMappedRoot } = await import('../workspace/account-local-mapping')
  const { prepareManagedAccountProjection } = await import('../workspace/account-managed-projection')
  const key = crypto.getRandomValues(new Uint8Array(32)), originalFactory = Dexie.dependencies.indexedDB
  const factories = [new IDBFactory(), new IDBFactory()], databases: AccountDatabase[] = []
  service = await createServiceFixture({ now: 1_800_000_000_000 })
  const session = await customer(service, 'history_devices')
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers); headers.set('cookie', session.headers.cookie); headers.set('origin', 'http://127.0.0.1')
    return service!.request(path, { ...init, headers })
  })
  const device = async (index: number) => {
    invalidateProfile(); Dexie.dependencies.indexedDB = factories[index]
    const token = installProfile(session.accountId, key.slice(), session)
    const db = new AccountDatabase(token.accountId); databases.push(db)
    let repo = await openAccountRepository(token)
    const fence = (await db.profileMeta.get('active'))!
    // Node runs the actual mapper preparation and activation; browser tests own its Worker transport
    if (!await readIncrementalMappedRoot(db, token, fence)) await activateIncrementalBaseline(db, token, await prepareIncrementalBaseline(db, token, fence))
    registerSyncProjectionGuard(token, () => true)
    const settle = async () => {
      for (let turn = 0; turn < 160; turn++) {
        try {
          const result = await runSyncIteration(token, new AbortController().signal)
          if (result.state === 'synced') { repo = await openAccountRepository(token); return }
          if (!result.moreWork) throw new Error(`Unexpected ${result.state}`)
        }
        catch (error) { if (!(error instanceof SyncError && error.code === 'SERVICE_UNAVAILABLE')) throw error }
      }
      throw new Error('Historical sync did not settle')
    }
    return { token, db, get repo() { return repo }, settle }
  }
  const stageHistory = async (selected: Awaited<ReturnType<typeof device>>, label: string, preserveExisting = false) => {
    const fence = (await selected.db.profileMeta.get('active'))!, mapped = (await readIncrementalMappedRoot(selected.db, selected.token, fence))!
    const source = await openAccountWorkspace(selected.db, selected.token, mapped)
    const fixture = await editorClosureFixture()
    const current = { dataGeneration: LAUNCH_DATA_GENERATION, version: 1 as const, snapshotId: `current-${label}`, capturedAt: '2026-10-13', revisionVector: {}, state: fixture.state }
    const historical = { ...current, snapshotId: `historical-${label}`, state: { ...fixture.state, editorDocuments: [{ ...fixture.file, unfinished: { ...fixture.file.unfinished, fieldState: { original: `\ud800${label}` } } }] } }
    const inherited = await inheritWorkspaceSnapshot(current, [historical])
    const operation = createAccountInheritedEvidencePreparation(selected.db, selected.token)
    const base = preserveExisting && source.inheritedEvidence ? await openAccountInheritedEvidence(selected.db, selected.token, source.inheritedEvidence) : undefined
    try {
      const evidence = await operation.prepare({ base, additions: [inherited] })
      const successor = await prepareAccountWorkspaceWithEvidence(selected.db, selected.token, source.state, evidence, source)
      const id = accountLocalId(), intent = await stageMappedWorkspaceIntent(selected.db, selected.token, {
        version: 1, kind: 'mapped-workspace-intent', operationId: id, portableGroupId: accountLocalId(), operation: 'workspace-command', mode: 'replace',
        original: { base: source.head, target: successor.head }, base: source.head, target: successor.head, localRevision: fence.headRevision + 1,
        changes: mappedChanges(source, successor.opened),
      })
      const projection = await prepareManagedAccountProjection(selected.db, selected.token, fence, successor, { id, ref: cipherRef(intent.record), records: intent.records })
      try { await activateLocalAccountCommit(selected.db, selected.token, projection.prepared) }
      finally { await projection.dispose() }
    } finally { await operation.abandon(); await base?.dispose(); await disposeWorkspaceSnapshot(inherited) }
  }
  const assertExport = async (selected: Awaited<ReturnType<typeof device>>) => {
    const snapshot = await captureWorkspaceSnapshot(selected.repo)
    try {
      expect(snapshot.version).toBe(2)
      if (snapshot.version !== 2) throw new Error('Missing historical evidence')
      expect(snapshot.historicalEvidence.snapshots).toHaveLength(2)
      const metadata = []
      for (const member of snapshot.historicalEvidence.snapshots) {
        const historical = await openHistoricalSnapshot(snapshot, member.id)
        try {
          const body = historical.state.blobs.find(blob => blob.ref.documentId === 'text')!
          expect(await readBlob(body.content, body.ref.byteLength)).toEqual(new Uint8Array([0x00, 0xd8]))
          metadata.push(historical.state.editorDocuments[0].unfinished.fieldState)
        } finally { await disposeWorkspaceSnapshot(historical) }
      }
      expect(metadata).toEqual(expect.arrayContaining([{ original: '\ud800A' }, { original: '\ud800B' }]))
      const exported = await readWorkspaceBackup(exportWorkspaceBackup(snapshot))
      try { expect(exported.version).toBe(2); if (exported.version === 2) expect(exported.historicalEvidence).toEqual(snapshot.historicalEvidence) }
      finally { await disposeWorkspaceSnapshot(exported) }
    } finally { await disposeWorkspaceSnapshot(snapshot) }
  }
  try {
    let a = await device(0)
    await a.settle()
    let b = await device(1)
    await b.settle()
    a = await device(0)
    await stageHistory(a, 'A')
    if (mode === 'local-superset') await a.settle()
    b = await device(1)
    if (mode === 'local-superset') await b.settle()
    await stageHistory(b, 'B', mode === 'local-superset')
    a = await device(0)
    await a.settle()
    b = await device(1)
    if (mode === 'local-superset') {
      const { captureAccountSyncWorkspace } = await import('../workspace/account-sync-capture')
      const { readRemoteState, readRemoteHeads } = await import('../account/sync/pull')
      const { openRemoteProjection } = await import('../account/sync/projection')
      const { accountEvidenceContains } = await import('../workspace/account-evidence-union')
      const local = await captureAccountSyncWorkspace(b.db, b.token, (await b.db.profileMeta.get('active'))!)
      try {
        const state = (await readRemoteState(b.db, b.token))!.value
        const remote = (await openRemoteProjection(b.db, b.token, await readRemoteHeads(b.db, b.token, state.heads), local.workspace.head, local.operativePlanner.localData.revision, local.validatedEvidence))!
        expect(await accountEvidenceContains(b.db, b.token, local.inheritedEvidence!, remote.inheritedEvidence!)).toBe(true)
        expect(await accountEvidenceContains(b.db, b.token, remote.inheritedEvidence!, local.inheritedEvidence!)).toBe(false)
      } finally { await local.dispose() }
    }
    await b.settle()
    a = await device(0)
    await a.settle()
    await assertExport(a)
    b = await device(1)
    await assertExport(b)
  } finally { invalidateProfile(); for (const db of databases) await db.delete(); Dexie.dependencies.indexedDB = originalFactory }
}, 180_000)

it('publishesRestoredHistoricalOriginalsForExactReexportOnAnotherDevice', async () => {
  const { editorClosureFixture } = await import('../workspace/test-helpers')
  const { exportWorkspaceBackup, readWorkspaceBackup } = await import('../interchange/workspace-backup')
  const { captureWorkspaceSnapshot, disposeWorkspaceSnapshot, openHistoricalSnapshot } = await import('../workspace/snapshot')
  const { previewAccountWorkspaceRestore, stageAccountWorkspaceRestore, activateAccountWorkspaceRestore, releaseAccountWorkspaceRestorePreview, releaseAccountWorkspaceRestoreStage } = await import('../workspace/account-restore')
  const { readBlob } = await import('../workspace/blobs')
  const key = crypto.getRandomValues(new Uint8Array(32)), originalFactory = Dexie.dependencies.indexedDB
  const factories = [new IDBFactory(), new IDBFactory()], databases: AccountDatabase[] = []
  service = await createServiceFixture({ now: 1_800_000_000_000 })
  const session = await customer(service, 'restore_devices')
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers); headers.set('cookie', session.headers.cookie); headers.set('origin', 'http://127.0.0.1')
    return service!.request(path, { ...init, headers })
  })
  const device = async (index: number) => {
    invalidateProfile(); Dexie.dependencies.indexedDB = factories[index]
    const token = installProfile(session.accountId, key.slice(), session)
    const db = new AccountDatabase(token.accountId); databases.push(db)
    let repo = await openAccountRepository(token)
    registerSyncProjectionGuard(token, () => true)
    const settle = async () => {
      await prepareManagedSync(db, token)
      for (let turn = 0; turn < 160; turn++) {
        try { const result = await runSyncIteration(token, new AbortController().signal); if (result.state === 'synced') { repo = await openAccountRepository(token); return } if (!result.moreWork) throw new Error(`Unexpected ${result.state}`) }
        catch (error) { if (!(error instanceof SyncError && error.code === 'SERVICE_UNAVAILABLE')) throw error }
      }
      throw new Error('Restored history did not settle')
    }
    return { token, db, get repo() { return repo }, settle }
  }
  try {
    const a = await device(0)
    await a.settle()
    const fixture = await editorClosureFixture()
    const source = { dataGeneration: LAUNCH_DATA_GENERATION, version: 1 as const, snapshotId: 'restored-on-a', capturedAt: '2026-10-13', revisionVector: {}, state: { ...fixture.state, editorDocuments: [{ ...fixture.file, unfinished: { ...fixture.file.unfinished, fieldState: { original: '\ud800restored' } } }] } }
    const backup = await readWorkspaceBackup(exportWorkspaceBackup(source))
    try {
      const preview = await previewAccountWorkspaceRestore(a.db, a.token, backup)
      try {
        const stage = await stageAccountWorkspaceRestore(preview)
        try { await activateAccountWorkspaceRestore(stage) }
        finally { await releaseAccountWorkspaceRestoreStage(stage) }
      } finally { releaseAccountWorkspaceRestorePreview(preview) }
    } finally { await disposeWorkspaceSnapshot(backup) }
    await a.settle()
    const b = await device(1)
    await b.settle()
    const captured = await captureWorkspaceSnapshot(b.repo)
    try {
      expect(captured.version).toBe(2)
      if (captured.version !== 2) throw new Error('Restored original was not carried to device B')
      expect(captured.historicalEvidence.snapshots).toHaveLength(1)
      const historical = await openHistoricalSnapshot(captured, captured.historicalEvidence.snapshots[0].id)
      try {
        expect(historical.state.editorDocuments[0].unfinished.fieldState).toEqual({ original: '\ud800restored' })
        const original = historical.state.blobs.find(blob => blob.ref.documentId === 'text')!
        expect(await readBlob(original.content, original.ref.byteLength)).toEqual(new Uint8Array([0x00, 0xd8]))
      } finally { await disposeWorkspaceSnapshot(historical) }
      const exported = await readWorkspaceBackup(exportWorkspaceBackup(captured))
      try { expect(exported.version).toBe(2); if (exported.version === 2) expect(exported.historicalEvidence).toEqual(captured.historicalEvidence) }
      finally { await disposeWorkspaceSnapshot(exported) }
    } finally { await disposeWorkspaceSnapshot(captured) }
  } finally { invalidateProfile(); for (const db of databases) await db.delete(); Dexie.dependencies.indexedDB = originalFactory }
}, 120_000)

it('publishes the first pending copy once and preserves every original on a fresh second device', async ({ task, signal, onTestFinished }) => {
  const MAX_PHASE_MARKS = 48, MAX_PENDING_DISPATCHES = 16
  const started = performance.now(), initialCpu = process.cpuUsage()
  const phases: { phase: string; elapsedMs: number; processCpuMs: number; started: number; completed: number }[] = []
  const requests = { started: 0, completed: 0, failed: 0, nonOk: 0, totalMs: 0, maximumMs: 0 }
  const pending = new Set<{ family: string; at: number }>()
  let settleTurn = 0, deleted = 0, omittedPhaseMarks = 0, truncatedPending = false
  // Vitest process CPU excludes work in the native Worker subprocess
  const cpuMs = () => { const cpu = process.cpuUsage(initialCpu); return (cpu.user + cpu.system) / 1000 }
  const mark = (phase: string) => {
    if (signal.aborted) return
    if (phases.length === MAX_PHASE_MARKS) {
      phases.shift()
      omittedPhaseMarks++
    }
    phases.push({ phase, elapsedMs: performance.now() - started, processCpuMs: cpuMs(), started: requests.started, completed: requests.completed })
  }
  // Capture the last phase on abort before cleanup can overwrite the stalled await
  const retain = () => {
    const now = performance.now()
    Object.assign(task.meta, { originalsTiming: { phases: [...phases], elapsedMs: now - started, processCpuMs: cpuMs(), aborted: signal.aborted, turn: settleTurn, deleted, omittedPhaseMarks,
      requests: { ...requests }, truncatedPending, pending: [...pending.values()].map(({ family, at }) => ({ family, ageMs: now - at })) } })
  }
  signal.addEventListener('abort', retain, { once: true })
  // The final elapsed time and process CPU include afterEach fixture teardown before this callback
  onTestFinished(() => {
    if (!signal.aborted) retain()
    signal.removeEventListener('abort', retain)
  })
  mark('imports')
  const { editorClosureFixture } = await import('../workspace/test-helpers')
  const { createGuestCopyService } = await import('../workspace/guest-copy')
  const { ownWorkspaceSnapshot, captureWorkspaceSnapshot, openHistoricalSnapshot, disposeWorkspaceSnapshot } = await import('../workspace/snapshot')
  const { blobIdentity, readBlob } = await import('../workspace/blobs')
  mark('service-fixture')
  service = await createServiceFixture({ now: 1_800_000_000_000 })
  mark('register-session')
  const session = await customer(service, 'first_copy'), key = crypto.getRandomValues(new Uint8Array(32))
  const originalFactory = Dexie.dependencies.indexedDB, databases: AccountDatabase[] = [], publications = new Set<string>()
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers); headers.set('cookie', session.headers.cookie); headers.set('origin', 'http://127.0.0.1')
    // Dispatch ends at response delivery; concurrent requests can overlap and later body reads are separate
    const at = performance.now()
    const family = /^\/api\/v1\/sync\/(uploads|changes|revisions|commits|mutations|recoveries|cleanup)(?:[/?]|$)/.exec(path)?.[1] ?? 'other'
    const dispatch = { family, at }
    requests.started++
    if (pending.size < MAX_PENDING_DISPATCHES) pending.add(dispatch)
    else truncatedPending = true
    let response: Response
    try {
      response = await service!.request(path, { ...init, headers })
      if (!response.ok) requests.nonOk++
    } catch (error) {
      requests.failed++
      throw error
    } finally {
      const ms = performance.now() - at
      pending.delete(dispatch)
      requests.completed++
      requests.totalMs += ms
      requests.maximumMs = Math.max(requests.maximumMs, ms)
    }
    if (path.endsWith('/commits') && response.ok) {
      const command = JSON.parse(init.body as string) as { mutationId: string; heads: unknown[] }
      if (command.heads.length) publications.add(command.mutationId)
    }
    return response
  })
  mark('source-fixture')
  const fixture = await editorClosureFixture(), blank = { ...fixture.state, blobs: [], retainedContent: [] }
  const source = ownWorkspaceSnapshot({ dataGeneration: LAUNCH_DATA_GENERATION, version: 1, snapshotId: 'first-copy-original', capturedAt: fixture.file.updatedAt, revisionVector: {}, state: { ...fixture.state, editorDocuments: [fixture.file] } }, { check: async () => {}, dispose: async () => {} })
  const copy = createGuestCopyService(async () => source)
  const openDevice = async () => {
    invalidateProfile(); Dexie.dependencies.indexedDB = new IDBFactory()
    const token = installProfile(session.accountId, key.slice(), session), db = new AccountDatabase(token.accountId)
    databases.push(db); await seedManagedWorkspace(db, token, blank); registerSyncProjectionGuard(token, () => true)
    return { token, db }
  }
  const settle = async ({ token, db }: Awaited<ReturnType<typeof openDevice>>) => {
    settleTurn = 0
    await prepareManagedSync(db, token)
    mark('settle-iterations')
    for (let turn = 0; turn < 160; turn++) {
      settleTurn = turn + 1
      try { const result = await runSyncIteration(token, new AbortController().signal); if (result.state === 'synced') return; expect(result.moreWork).toBe(true) }
      catch (error) { if (!(error instanceof SyncError && error.code === 'SERVICE_UNAVAILABLE')) throw error }
    }
    throw new Error('Initial copy did not settle')
  }
  try {
    mark('first-open')
    const first = await openDevice()
    mark('copy-preview')
    const preview = await copy.previewGuestCopy(first.token, ['["editor","editor-1"]'])
    mark('copy-commit')
    await copy.commitGuestCopy(first.token, preview)
    mark('first-selection')
    const localSelection = await first.db.profileMeta.get('active'), liveRepository = await openAccountRepository(first.token)
    mark('first-settle')
    await settle(first)
    mark('first-local-assertions')
    expect(await first.db.profileMeta.get('active')).toEqual(localSelection)
    expect((await liveRepository.readWorkspace()).editorDocuments).toEqual([fixture.file])
    expect(publications.size).toBe(1)
    expect(await first.db.outbox.count()).toBe(0)
    mark('first-capture')
    const saved = await captureWorkspaceSnapshot(await openAccountRepository(first.token))
    let originalIds: string[]
    try {
      if (saved.version !== 2) throw new Error('Originals are missing')
      originalIds = saved.historicalEvidence.snapshots.map(member => member.id)
    } finally { mark('first-capture-dispose'); await disposeWorkspaceSnapshot(saved) }
    mark('second-open')
    const second = await openDevice()
    mark('second-settle')
    await settle(second)
    expect(publications.size).toBe(1)
    const { captureAccountSyncWorkspace } = await import('../workspace/account-sync-capture')
    const { readRemoteState, readRemoteHeads } = await import('../account/sync/pull')
    const { openRemoteProjection } = await import('../account/sync/projection')
    const { accountEvidenceContains } = await import('../workspace/account-evidence-union')
    mark('second-remote-state')
    const before = (await readRemoteState(second.db, second.token))!.value
    mark('second-remote-heads')
    const heads = await readRemoteHeads(second.db, second.token, before.heads)
    mark('second-local-capture')
    const local = await captureAccountSyncWorkspace(second.db, second.token, (await second.db.profileMeta.get('active'))!)
    try {
      mark('second-open-projection')
      const remote = (await openRemoteProjection(second.db, second.token, heads, local.workspace.head, local.operativePlanner.localData.revision, local.validatedEvidence))!
      expect(local.inheritedEvidence).not.toEqual(remote.inheritedEvidence)
      mark('contains-local-remote')
      expect(await accountEvidenceContains(second.db, second.token, local.inheritedEvidence!, remote.inheritedEvidence!)).toBe(true)
      mark('contains-remote-local')
      expect(await accountEvidenceContains(second.db, second.token, remote.inheritedEvidence!, local.inheritedEvidence!)).toBe(true)
    } finally { mark('second-capture-dispose'); await local.dispose() }
    // Reopening an equivalent archive must not create another publication or reciprocal device churn
    for (let repeat = 0; repeat < 2; repeat++) {
      mark('repeat-sync')
      expect(await runSyncIteration(second.token, new AbortController().signal)).toEqual({ state: 'synced', moreWork: false })
      mark('repeat-readback')
      expect(await second.db.outbox.count()).toBe(0)
      expect(await second.db.syncState.get('publication')).toBeUndefined()
      const after = (await readRemoteState(second.db, second.token))!.value
      expect(after.publicationEpoch).toBe(before.publicationEpoch)
      expect(await readRemoteHeads(second.db, second.token, after.heads)).toEqual(heads)
      expect(publications.size).toBe(1)
    }
    mark('second-final-capture')
    const received = await captureWorkspaceSnapshot(await openAccountRepository(second.token))
    try {
      expect(received.state.editorDocuments).toEqual([fixture.file])
      if (received.version !== 2) throw new Error('Synced originals are missing')
      expect(received.historicalEvidence.snapshots.map(member => member.id)).toEqual(originalIds)
      mark('original-readback')
      for (const member of received.historicalEvidence.snapshots) {
        const child = await openHistoricalSnapshot(received, member.id)
        try {
          for (const body of fixture.state.blobs) expect(await readBlob(child.state.blobs.find(value => blobIdentity(value.ref) === blobIdentity(body.ref))!.content, body.ref.byteLength)).toEqual(await readBlob(body.content, body.ref.byteLength))
        } finally { await disposeWorkspaceSnapshot(child) }
      }
    } finally { mark('second-final-dispose'); await disposeWorkspaceSnapshot(received) }
  } finally {
    mark('copy-dispose'); await copy.dispose()
    mark('source-dispose'); await disposeWorkspaceSnapshot(source)
    invalidateProfile()
    mark('database-delete'); for (const db of databases) { await db.delete(); deleted++ }
    Dexie.dependencies.indexedDB = originalFactory; key.fill(0)
  }
  mark('finished')
})

it('measures starter storage after importing a private mod', async () => {
  service = await createServiceFixture({ storageCapBytes: 32 * 1024 ** 3 })
  const fixture = service
  const session = await customer(fixture)
  const token = installProfile(session.accountId, crypto.getRandomValues(new Uint8Array(32)), session)
  const db = new AccountDatabase(token.accountId)
  registerSyncProjectionGuard(token, () => true)
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    headers.set('cookie', session.headers.cookie)
    headers.set('origin', 'http://127.0.0.1')
    return fixture.request(path, { ...init, headers })
  })
  async function publish() {
    await prepareManagedSync(db, token)
    for (let pass = 0; pass < 160; pass++) {
      try {
        const result = await runSyncIteration(token, new AbortController().signal)
        if (result.state === 'synced') return
        if (!result.moreWork) throw new Error(`Unexpected mod sync state ${result.state}`)
      } catch (error) {
        if (!(error instanceof SyncError && error.code === 'SERVICE_UNAVAILABLE')) throw error
      }
    }
    throw new Error('Mod sync did not settle')
  }
  const usage = () => fixture.db.prepare('SELECT accounted_bytes FROM quota_counters WHERE scope=?')
    .bind(session.accountId).first<number>('accounted_bytes')
  try {
    await openAccountRepository(token)
    await publish()
    const before = await usage()
    const repository = await openAccountRepository(token)
    // Base64 art-sized data keeps the original file realistic in size without using any third-party content
    const measureLaunchSize = process.env.CRYKIT_STORAGE_MEASUREMENTS === '1'
    const art = Array.from({ length: measureLaunchSize ? 1024 : 16 }, () => randomBytes(48 * 1024).toString('base64'))
    const source = new TextEncoder().encode(JSON.stringify({
      ID: 'synthetic-capacity-mod', Title: 'Synthetic capacity rehearsal', Version: '1', EditorVersion: 34,
      Items: [{ ID: 9, Name: 'Synthetic item' }], SyntheticArt: art,
    }))
    const preview = await previewCrystalEdit(source, 'synthetic-capacity.json')
    await importLibrarySource(repository, preview, { inReference: true, futureDefault: false })
    await publish()
    const after = await usage()
    const account = await fixture.db.prepare('SELECT storage_tier,capacity_bytes FROM accounts WHERE id=?')
      .bind(session.accountId).first<{ storage_tier: string; capacity_bytes: number }>()
    expect(account).toEqual({ storage_tier: 'starter', capacity_bytes: 128 * 1024 ** 2 })
    expect(after).toBeGreaterThanOrEqual(source.byteLength)
    expect(after).toBeLessThanOrEqual(account!.capacity_bytes)
    expect(await db.outbox.count()).toBe(0)
    if (measureLaunchSize) {
      const { results: objectAllowanceUsed } = await fixture.db.prepare("SELECT id,attempts FROM rate_counters WHERE id IN ('object-bytes-service-daily:shared','object-operations-service-daily:shared') ORDER BY id").all()
      expect(objectAllowanceUsed).toHaveLength(2)
      console.info('Private mod storage in bytes', { source: source.byteLength, before, after, allowance: account!.capacity_bytes, objectAllowanceUsed })
    }
  } finally { await db.delete() }
}, 180_000)


it('preserves a compressed library original through encrypted sync and a portable backup', async () => {
  const { modOriginalKeys } = await import('../workspace/mod-original-compression')
  const { openManagedNativeWorkspace } = await import('./managed-sync.test-helpers')
  const { readLibrarySource } = await import('../workspace/mod-repository')
  const { captureWorkspaceSnapshot, disposeWorkspaceSnapshot } = await import('../workspace/snapshot')
  const { exportWorkspaceBackup, readWorkspaceBackup } = await import('../interchange/workspace-backup')
  const { readBlob, blobIdentity } = await import('../workspace/blobs')
  const factory = Dexie.dependencies.indexedDB
  const key = crypto.getRandomValues(new Uint8Array(32))
  const databases: AccountDatabase[] = []
  service = await createServiceFixture()
  const fixture = service, session = await customer(fixture)
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    headers.set('cookie', session.headers.cookie)
    headers.set('origin', 'http://127.0.0.1')
    return fixture.request(path, { ...init, headers })
  })
  async function device() {
    invalidateProfile()
    Dexie.dependencies.indexedDB = new IDBFactory()
    const token = installProfile(session.accountId, key.slice(), session)
    const db = new AccountDatabase(token.accountId)
    databases.push(db)
    await openAccountRepository(token)
    registerSyncProjectionGuard(token, () => true)
    const sync = async () => {
      await prepareManagedSync(db, token)
      for (let pass = 0; pass < 160; pass++) {
        try {
          const result = await runSyncIteration(token, new AbortController().signal)
          if (result.state === 'synced') return
          if (!result.moreWork) throw new Error('Unexpected mod publication state')
        } catch (error) { if (!(error instanceof SyncError && error.code === 'SERVICE_UNAVAILABLE')) throw error }
      }
      throw new Error('Mod publication did not settle')
    }
    return { db, token, sync }
  }
  try {
    vi.stubGlobal('__CRYKIT_COMPRESS_MOD_ORIGINALS__', true)
    const first = await device()
    await first.sync()
    const source = new TextEncoder().encode(JSON.stringify({ ID: 'lossless-test', Title: 'Exact source', EditorVersion: 34, Items: [{ ID: 1, Name: 'Item' }], Notes: '繰'.repeat(100_000) }, null, 2) + '\r\n')
    const filename = 'original.json'
    const preview = await previewCrystalEdit(source, filename)
    const receipt = await importLibrarySource(await openAccountRepository(first.token), preview, { inReference: true, futureDefault: false })
    await first.sync()
    const native = await openManagedNativeWorkspace(first.db, first.token)
    const [key] = modOriginalKeys(native.state).keys()
    expect(native.payloads.get(key)!.byteLength).toBeLessThan(source.length / 10)

    // Reader-only builds must open another device's compressed writes, including after rollback
    vi.stubGlobal('__CRYKIT_COMPRESS_MOD_ORIGINALS__', false)
    const second = await device()
    await second.sync()
    const repo = await openAccountRepository(second.token)
    const result = await readLibrarySource(repo, receipt)
    expect(result.filename).toBe(filename)
    expect(Buffer.compare(result.bytes, source)).toBe(0)
    const snapshot = await captureWorkspaceSnapshot(repo)
    try {
      const restored = await readWorkspaceBackup(exportWorkspaceBackup(snapshot))
      try {
        const original = restored.state.planner.sources.find(value => value.filename === filename)!.original
        const body = restored.state.blobs.find(value => blobIdentity(value.ref) === blobIdentity(original))!
        expect(Buffer.compare(await readBlob(body.content, original.byteLength), source)).toBe(0)
      } finally { await disposeWorkspaceSnapshot(restored) }
    } finally { await disposeWorkspaceSnapshot(snapshot) }
  } finally {
    invalidateProfile()
    for (const database of databases) await database.delete()
    Dexie.dependencies.indexedDB = factory
    key.fill(0)
  }
}, 120_000)
