import 'fake-indexeddb/auto'
import { afterEach, expect, it } from 'vitest'
import { createBuild, updateBuild } from '../../domain/builds'
import { upsertProgress } from '../../domain/characters'
import { asId } from '../../domain/core'
import { addTestDefinition, createTestLocalData, known, personalRef, TEST_GAME_SETUP_ID, TEST_NOW, TEST_PLAYTHROUGH_ID } from '../../domain/test-helpers'
import type { BuildId, ProgressRecordId } from '../../domain/types'
import { AccountDatabase } from '../../persistence/account-database'
import { accountLocalId, cipherRef } from '../../workspace/account-cache'
import { prepareAccountWorkspace } from '../../workspace/account-graph'
import { stageAccountSource } from '../../workspace/account-streams'
import { hashBlob } from '../../workspace/blobs'
import { workspaceDocumentSource } from '../../workspace/document-codec'
import { captureWorkspaceDocument } from '../../workspace/documents'
import { editorClosureFixture } from '../../workspace/test-helpers'
import { installProfile, invalidateProfile } from '../profile'
import { readInitialWorkspacePreview } from './initial-preview'
import { preparePublicationAttempt, stagePublicationControl, stagePublicationRecord } from './publication'
import { openRemoteProjection } from './projection'

let database: AccountDatabase | undefined
afterEach(async () => { invalidateProfile(); await database?.delete() })

async function seedWorkspace(version: 1 | 2, extraArchivedBuilds = 0) {
  const token = installProfile(accountLocalId(), crypto.getRandomValues(new Uint8Array(32)))
  const db = database = new AccountDatabase(token.accountId)
  const fixture = await editorClosureFixture()
  let localData = addTestDefinition(createTestLocalData(), 'Progress subject')
  localData = createBuild(localData, { id: asId<BuildId>('archived'), title: 'Archived Build', gameSetupId: TEST_GAME_SETUP_ID, archived: true, now: TEST_NOW })
  for (let index = 0; index < extraArchivedBuilds; index++) {
    localData = createBuild(localData, { id: asId<BuildId>(`archive-${index}`), title: `Archive ${index}`, gameSetupId: TEST_GAME_SETUP_ID, archived: true, now: TEST_NOW })
  }
  localData = createBuild(localData, { id: asId<BuildId>('spring'), title: 'Spring Build', gameSetupId: TEST_GAME_SETUP_ID, now: TEST_NOW })
  localData = upsertProgress(localData, { id: asId<ProgressRecordId>('route'), displayName: 'Spring route', playthroughId: TEST_PLAYTHROUGH_ID, subject: personalRef('Progress subject'), stage: known('unlocked'), unlocked: known(true), now: TEST_NOW })
  const native = await prepareAccountWorkspace(db, token, { ...fixture.state, planner: { ...fixture.state.planner, localData, lineage: { rootLocalDataId: localData.id } } })
  await db.encryptedRevisions.bulkAdd(native.records)
  const publication = await preparePublicationAttempt(db, token, native.opened, null, new Map(), 0)
  const heads = new Map(publication.final.heads.map(ref => [ref.documentId, ref.revisionId]))
  const projected = await openRemoteProjection(db, token, heads, native.head, 0)
  const deferred = { documentId: accountLocalId(), revisionId: accountLocalId() }
  const control = await stagePublicationControl(db, token, projected!.lineageId, projected!.baseline, projected!.control, version === 1 ? deferred : undefined, version === 2 ? deferred : undefined)
  heads.set(control.documentId, control.revisionId)
  const original = native.entries.find(entry => entry.kind === 'blob')!.ref
  const touched = new Set<string>()
  return { db, token, heads, deferred, original, projected: projected!, touched, ensure: async (refs: readonly ReturnType<typeof cipherRef>[]) => {
    for (const ref of refs) {
      touched.add(ref.revisionId)
      if (!await db.encryptedRevisions.get(ref.revisionId)) return false
    }
    return true
  } }
}

it.each([1, 2] as const)('reads the selected Builds and Progress before unavailable retained records in control V%s', async version => {
  const fixture = await seedWorkspace(version)
  const original = await fixture.db.encryptedRevisions.get(fixture.original.revisionId)
  await fixture.db.stagedCipherChunks.where('payloadId').equals(original!.payloadId).delete()
  const { db, token, heads, ensure, touched, deferred } = fixture
  await expect(readInitialWorkspacePreview(db, token, heads, ensure)).resolves.toMatchObject({
    status: 'ready',
    preview: {
      builds: [{ id: 'spring', title: 'Spring Build' }],
      progress: [{ id: 'route', playthroughId: TEST_PLAYTHROUGH_ID, playthrough: 'Test playthrough', label: 'Spring route', stage: { state: 'known', value: 'unlocked' }, unlocked: { state: 'known', value: true }, partyMastery: { state: 'unknown' } }],
    },
  })
  expect(touched).not.toContain(deferred.revisionId)
  expect(touched).not.toContain(fixture.original.revisionId)
  expect(await db.syncState.count()).toBe(0)
  expect(await db.profileMeta.count()).toBe(0)
  expect(await db.outbox.count()).toBe(0)
})

it('reports a pending preview while exact current records are still transferring', async () => {
  const { db, token, heads, projected, ensure } = await seedWorkspace(2)
  const missing = new Set(['["build","spring"]', JSON.stringify(['progress', TEST_PLAYTHROUGH_ID, 'route'])].map(key => projected.units.get(key)!.body.ref.revisionId))
  await expect(readInitialWorkspacePreview(db, token, heads, async refs => !refs.some(ref => missing.has(ref.revisionId)) && await ensure(refs))).resolves.toEqual({ status: 'loading' })
})

it('reads the new Build head only when it descends from the selected lineage seed', async () => {
  const { db, token, heads, projected, ensure } = await seedWorkspace(2)
  const unit = projected.units.get('["build","spring"]')!
  const next = updateBuild(projected.workspace.state.planner.localData, { buildId: asId<BuildId>('spring'), title: 'Latest Build', now: TEST_NOW })
  const source = workspaceDocumentSource(captureWorkspaceDocument('build', unit.key, next.builds.spring))
  const body = await stageAccountSource(db, token, source, [], unit.body.ref)
  await db.encryptedRevisions.add(body)
  const entry = { key: unit.key, kind: 'build' as const, ref: cipherRef(body), digest: await hashBlob(source) }
  const edited = await stagePublicationRecord(db, token, entry, projected.lineageId, unit.ref)
  heads.set(unit.ref.documentId, edited.revisionId)
  let stoppedAtSeed = false
  await expect(readInitialWorkspacePreview(db, token, heads, async (refs, kind, stops?: readonly ReturnType<typeof cipherRef>[]) => {
    if (kind === 'ancestry' && refs.some(ref => ref.revisionId === edited.revisionId)) stoppedAtSeed = stops?.some(ref => ref.documentId === unit.ref.documentId && ref.revisionId === unit.ref.revisionId) ?? false
    return ensure(refs)
  })).resolves.toMatchObject({ status: 'ready', preview: { builds: [{ id: 'spring', title: 'Latest Build' }] } })
  expect(stoppedAtSeed).toBe(true)
  const detached = await stagePublicationRecord(db, token, entry, projected.lineageId)
  heads.set(unit.ref.documentId, detached.revisionId)
  await expect(readInitialWorkspacePreview(db, token, heads, ensure)).rejects.toThrow('INTEGRITY_FAILED')
})

it('keeps verified Builds and retries before finishing a preview that is still missing Progress', async () => {
  const { db, token, heads, projected, ensure } = await seedWorkspace(2)
  const progressKey = JSON.stringify(['progress', TEST_PLAYTHROUGH_ID, 'route'])
  const withheld = projected.units.get(progressKey)!.body.ref
  await expect(readInitialWorkspacePreview(db, token, heads, async refs => !refs.some(ref => ref.revisionId === withheld.revisionId) && await ensure(refs))).resolves.toMatchObject({
    status: 'loading',
    preview: { builds: [{ id: 'spring', title: 'Spring Build' }], progress: [], progressLimited: true },
  })
  await expect(readInitialWorkspacePreview(db, token, heads, ensure)).resolves.toMatchObject({
    status: 'ready',
    preview: { builds: [{ id: 'spring', title: 'Spring Build' }], progress: [{ label: 'Spring route' }] },
  })
})

it('finds an active Build beyond archived records before the Build transfer allowance runs out', async () => {
  const { db, token, heads, projected, ensure } = await seedWorkspace(2, 48)
  const buildRevisions = new Set([...projected.units.values()].flatMap(unit => unit.body.kind === 'build' ? [unit.ref.revisionId, unit.body.ref.revisionId] : []))
  let buildAllowance = 5
  await expect(readInitialWorkspacePreview(db, token, heads, async refs => {
    const buildReads = refs.filter(ref => buildRevisions.has(ref.revisionId)).length
    if (buildReads > buildAllowance) return false
    buildAllowance -= buildReads
    return ensure(refs)
  })).resolves.toMatchObject({
    status: 'ready',
    preview: { builds: [{ id: 'spring', title: 'Spring Build' }], buildsLimited: true },
  })
})
