import { assertActiveProfile, currentProfileToken } from '../../src/account/profile'
import { activateLocalAccountCommit, AccountDatabase } from '../../src/persistence/account-database'
import { accountLocalId } from '../../src/workspace/account-cache'
import { prepareAccountWorkspace } from '../../src/workspace/account-graph'
import { writeDeviceSelection } from '../../src/workspace/device-selection'
import { editorClosureFixture } from '../../src/workspace/test-helpers'

export async function recoveryEvidenceAssociation() {
  const { readDeviceSelection } = await import('../../src/workspace/device-selection')
  const { createAccountLocalStore } = await import('../../src/workspace/account-local-store')
  const { admitLocalRoot } = await import('../../src/workspace/local-root')
  const { readIncrementalAccountEvidence, readIncrementalMappedRoot } = await import('../../src/workspace/account-local-mapping')
  const { openAccountJson } = await import('../../src/workspace/account-cache')
  const { AccountWorkspaceRootV1Schema, AccountWorkspaceRootV2Schema } = await import('../../src/workspace/account-graph')
  const token = currentProfileToken()!, database = new AccountDatabase(token.accountId), store = createAccountLocalStore(database, token)
  try {
    const fence = (await database.profileMeta.get('active'))!
    const local = await admitLocalRoot(store.adapter, fence.head, store.lifetime)
    const mapped = await readIncrementalMappedRoot(database, token, fence)
    const native = mapped && await openAccountJson(database, token, mapped, AccountWorkspaceRootV1Schema.or(AccountWorkspaceRootV2Schema))
    const associated = await readIncrementalAccountEvidence(database, token, local.root.inheritedEvidence)
    if (JSON.stringify(await database.profileMeta.get('active')) !== JSON.stringify(fence)) throw new Error('Recovery evidence selection changed')
    return { selection: await readDeviceSelection(), fence, local: local.root.inheritedEvidence, native: native?.version === 2 ? native.inheritedEvidence : undefined, associated }
  } finally { await store.dispose(); database.close() }
}

export async function saveRecoveryDefinition(name: string) {
  const { createPersonalDefinition } = await import('../../src/domain/local-data')
  const { openAccountRepository } = await import('../../src/workspace/account-repository')
  const { openAccountJson } = await import('../../src/workspace/account-cache')
  const { IncrementalWorkspaceIntentSchema } = await import('../../src/workspace/account-mapping-origin')
  const { LocalWorkspaceRootV3Schema } = await import('../../src/workspace/local-root')
  const token = currentProfileToken()!, database = new AccountDatabase(token.accountId)
  try {
    // Capture the real queued intent before the unmounted fixture runs a sync iteration
    const before = (await database.profileMeta.get('active'))!
    if (await database.outbox.count()) throw new Error('Recovery save requires an empty outbox')
    const repository = await openAccountRepository(token), loaded = await repository.load()
    const saved = await repository.save(createPersonalDefinition(loaded.localData, { kind: 'item', name }), loaded.revision)
    const after = (await database.profileMeta.get('active'))!, rows = await database.outbox.toArray()
    if (rows.length !== 1) throw new Error('Recovery save did not queue one command')
    const [row] = rows
    const root = await openAccountJson(database, token, after.head, LocalWorkspaceRootV3Schema)
    return { before, after, inherited: root.inheritedEvidence, row, intent: await openAccountJson(database, token, row.ref, IncrementalWorkspaceIntentSchema), saved: Object.values(saved.localData.personalDefinitions).some(value => value.name === name) }
  } finally { database.close() }
}

// Only explicit synthetic qualification loads this module, so ordinary Merge fixtures do not warm it
export async function seedSelectedNativeAccount() {
  const token = currentProfileToken()!, database = new AccountDatabase(token.accountId)
  try {
    if (await database.profileMeta.get('active')) throw new Error('Native startup qualification requires fresh storage')
    const fixture = await editorClosureFixture()
    const state = { ...fixture.state, editorDocuments: [fixture.file] }
    const prepared = await prepareAccountWorkspace(database, token, state)
    await activateLocalAccountCommit(database, token, { version: 1, id: accountLocalId(), expected: undefined, head: prepared.head, records: prepared.records })
    // Normal remembered startup must encounter this genuine selected native root itself
    // The fixture admission mount rewrites selection to guest and would bypass that public contract
    await writeDeviceSelection({ key: 'selected', version: 1, kind: 'account', accountId: token.accountId }, () => assertActiveProfile(token))
    return { originals: fixture.blobs.map(body => body.ref) }
  } finally { database.close() }
}

export async function seedQualificationChoices(repository: import('../../src/workspace/repository').WorkspaceRepository, baseline: 'default' | 'retained') {
  const { createPersonalDefinition, createPlaythrough, addGameSetupRevision } = await import('../../src/domain/local-data')
  const { upsertProgress } = await import('../../src/domain/characters')
  const { prepareModComposition, composeModCatalog, expandModCatalogs } = await import('../../src/domain/mod-layers')
  const { DEFAULT_CATALOG } = await import('../../src/catalog/bundled')
  const { SYNTHETIC_RETAINED_CATALOG } = await import('../../src/domain/retained-catalog.test-helpers')
  if (baseline !== 'default' && baseline !== 'retained') throw new Error('Qualification requires an explicit bundled or synthetic retained baseline')
  const catalog = baseline === 'default' ? DEFAULT_CATALOG : SYNTHETIC_RETAINED_CATALOG
  const before = await repository.readWorkspace()
  const imported = before.planner.catalogs.find(catalog => catalog.schemaVersion === 'crystal-edit-json-1')
  if (!imported) throw new Error('Qualification requires the actual imported source')
  let localData = createPersonalDefinition(before.planner.localData, { id: 'subject' as never, kind: 'class', name: 'Class' })
  localData = createPlaythrough(localData, { id: 'play' as never, label: 'Run' })
  localData = upsertProgress(localData, { id: 'local' as never, subject: { kind: 'personal', definitionId: 'subject' as never }, displayName: 'Class', unlocked: { state: 'unknown', reason: 'Check later' } })
  const composition = prepareModComposition({ baseline: { catalogId: catalog.id, catalogRevisionId: catalog.revisionId }, layers: [{ catalogId: imported.id, catalogRevisionId: imported.revisionId, enabled: true }], links: [] }, before.planner.catalogs)
  localData = addGameSetupRevision(localData, { label: 'Synthetic retained qualification setup', modComposition: composition, activate: false })
  const setup = Object.values(localData.gameSetups).find(setup => setup.label === 'Synthetic retained qualification setup')!
  const catalogs = expandModCatalogs([...before.planner.catalogs, composeModCatalog(setup, before.planner.catalogs)!])
  await repository.commitWorkspace({ ...before, planner: { ...before.planner, localData, catalogs } }, before.planner.localData.revision)
}

export async function qualificationEvidence(repository: import('../../src/workspace/repository').WorkspaceRepository) {
  const { captureWorkspaceSnapshot, disposeWorkspaceSnapshot } = await import('../../src/workspace/snapshot')
  const snapshot = await captureWorkspaceSnapshot(repository)
  try { return await readQualificationEvidence(snapshot) }
  finally { await disposeWorkspaceSnapshot(snapshot) }
}

export async function readQualificationEvidence(snapshot: import('../../src/workspace/snapshot').WorkspaceSnapshot, { includePendingClosureRefs = false } = {}) {
  const { openHistoricalSnapshot, disposeWorkspaceSnapshot } = await import('../../src/workspace/snapshot')
  const { capturedBackupEvidence } = await import('../../src/interchange/workspace-backup-evidence')
  const { hashBlob, blobIdentity } = await import('../../src/workspace/blobs')
  const { inspectWorkspaceClosure, inspectWorkspaceClosures, archiveTypedReferences, publicationDocuments } = await import('../../src/workspace/closure')
  const { splitWorkspace } = await import('../../src/workspace/documents')
  const evidence = capturedBackupEvidence(snapshot), state = snapshot.state
  const historicalMembers: { id: string; format: 'legacy-v1' | 'compact-v2'; nativeRefs: readonly import('../../src/workspace/documents').WorkspaceBlobRef[]; catalogRefs: readonly import('../../src/workspace/documents').WorkspaceBlobRef[] }[] = []
  if (snapshot.version !== 1) for (const member of snapshot.historicalEvidence?.snapshots ?? []) {
    const historical = await openHistoricalSnapshot(snapshot, member.id)
    try {
      historicalMembers.push({ id: member.id, format: historical.version === 3 ? 'compact-v2' : 'legacy-v1', nativeRefs: historical.state.blobs.map(body => body.ref), catalogRefs: historical.version === 3 ? historical.catalogBodies : [] })
    } finally { await disposeWorkspaceSnapshot(historical) }
  }
  const requiredRefs = splitWorkspace(state).filter(document => document.kind !== 'retained-content' || (document.value as { kind: string }).kind !== 'pending-content').flatMap(document => archiveTypedReferences(document.kind, document.value))
  const requiredClosureBodies = new Set<string>()
  const inspect = async (closure: import('../../src/workspace/documents').WorkspaceConflictClosure) => {
    const result = await inspectWorkspaceClosure(state, closure)
    for (const ref of result.refs) requiredClosureBodies.add(ref)
    return result.value
  }
  const conflicts = await Promise.all(state.conflicts.map(async conflict => {
    if (conflict.commonAncestor.kind === 'present') await inspect(conflict.commonAncestor.closure)
    if (conflict.disposition.kind === 'resolved') await inspect(conflict.disposition.result)
    return { key: conflict.unit.privateKey, disposition: conflict.disposition, branches: await Promise.all(conflict.branches.map(branch => inspect(branch.closure))) }
  }))
  for (const retained of state.retainedContent) if (retained.kind === 'file-history') await inspect(retained.content)
  const published = new Set((await publicationDocuments(state)).filter(document => document.kind === 'blob').map(document => (JSON.parse(document.key) as string[])[1]))
  const targets = state.retainedContent.filter(retained => retained.kind === 'pending-content')
  const targetClosures = includePendingClosureRefs ? await inspectWorkspaceClosures(state, targets.map(retained => retained.target)) : []
  // A publication projection alone cannot justify missing originals
  // Preserve admitted member subsets separately: a current pending wrapper can also be an immutable historical original
  // A target body may be absent from a fresh device only when no required role retains it
  const bodyRoles = {
    historicalMembers,
    currentNativeRefs: state.blobs.map(body => body.ref),
    publishableNativeRefs: state.blobs.filter(body => published.has(blobIdentity(body.ref))).map(body => body.ref),
    requiredRefs: [...requiredRefs, ...state.blobs.filter(body => requiredClosureBodies.has(blobIdentity(body.ref))).map(body => body.ref), ...evidence.catalogBodies?.map(body => body.ref) ?? []],
    pendingTargets: targets.map((retained, index) => ({ kind: retained.kind, unit: retained.unit, root: retained.target.root, index: retained.target.index,
      ...(targetClosures[index] ? { closureRefs: state.blobs.filter(body => targetClosures[index].refs.has(blobIdentity(body.ref))).map(body => body.ref) } : {}),
    })),
  }
  return {
    bodyRoles,
    members: snapshot.version === 1 ? [] : snapshot.historicalEvidence?.snapshots,
    metadata: await Promise.all([...evidence.historical].map(async ([id, body]) => ({ id, digest: await hashBlob(body) }))),
    bodies: await Promise.all([...evidence.blobs, ...evidence.catalogBodies ?? []].map(async body => ({ ref: body.ref, digest: await hashBlob(body.content) }))),
    catalogs: state.planner.catalogs.map(catalog => ({ id: catalog.id, revisionId: catalog.revisionId, checksum: catalog.checksum })),
    setups: Object.values(state.planner.localData.gameSetups).filter(setup => setup.label === 'Synthetic retained qualification setup'),
    progress: Object.values(state.planner.localData.playthroughs).flatMap(play => Object.values(play.progress)),
    sources: state.planner.sources, editors: state.editorDocuments, saves: state.saveDocuments, assets: state.assets,
    conflicts,
  }
}

// Decode authenticated discovery state without running discovery or adopting its projection
export async function qualificationScan() {
  const { z } = await import('zod')
  const { readSyncState } = await import('../../src/account/sync/outbox')
  const { readRemoteHeads } = await import('../../src/account/sync/pull')
  const { CipherRefSchema } = await import('../../src/workspace/account-cache')
  const token = currentProfileToken()!, database = new AccountDatabase(token.accountId)
  try {
    const scan = await readSyncState(database, token, 'scan', z.object({ version: z.literal(1), kind: z.literal('remote-scan'), base: CipherRefSchema.nullable(), watermark: z.number().int().nonnegative(), publicationEpoch: z.number().int().nonnegative(), heads: CipherRefSchema, complete: z.boolean() }))
    if (!scan) throw new Error('Qualification requires authenticated discovery')
    const { heads, ...state } = scan.value
    return { row: scan.row, state, heads: [...await readRemoteHeads(database, token, heads)].sort(([a], [b]) => a.localeCompare(b)) }
  } finally { database.close() }
}

function oldProgressConflictControl(): import('../../src/workspace/documents').WorkspaceConflict {
  const key = (id: string) => JSON.stringify(['progress', 'frozen-schema-control', id])
  const ref = (documentId: string) => ({ documentId, revisionId: '1', byteLength: 1, sha256: '0'.repeat(64), encoding: 'bytes' as const })
  const closure = (name: string) => ({ version: 1 as const, root: ref(`${name}-root`), index: ref(`${name}-index`) })
  return {
    version: 1, id: 'frozen-progress-v1-schema-control', unit: { kind: 'record', privateKey: key('destination') },
    progressIdentity: { version: 1, sourceKey: key('source'), destinationKey: key('destination'), sourceIdentity: '1'.repeat(64), sourceDigest: '2'.repeat(64), sourceMetadata: ref('control-source-metadata') },
    commonAncestor: { kind: 'absent' },
    branches: [{ role: 'local-pending', closure: closure('control-pending') }, { role: 'accepted-cloud', closure: closure('control-cloud') }],
    disposition: { kind: 'unresolved' },
  }
}

export async function qualifyOldPublishedProgress(repository: import('../../src/workspace/repository').WorkspaceRepository, privateKey: string) {
  const { captureWorkspaceSnapshot, validateWorkspaceSnapshot, assertOwnedWorkspaceSnapshot, disposeWorkspaceSnapshot } = await import('../../src/workspace/snapshot')
  const { capturedBackupEvidence } = await import('../../src/interchange/workspace-backup-evidence')
  const { archiveTypedReferences } = await import('../../src/workspace/closure')
  const { hashBlob } = await import('../../src/workspace/blobs')
  const captured = await captureWorkspaceSnapshot(repository)
  try {
    const conflict = captured.state.conflicts.find(value => value.unit.kind === 'record' && value.unit.privateKey === privateKey)
    if (conflict?.progressIdentity?.destinationKey !== privateKey || conflict.disposition.kind !== 'unresolved') throw new Error('Qualification requires the published unresolved Progress comparison')
    await validateWorkspaceSnapshot(captured)
    const bodySources = [...captured.state.blobs, ...capturedBackupEvidence(captured).catalogBodies ?? []]
    const bodyDigests = async () => Promise.all(bodySources.map(async body => ({ ref: body.ref, digest: await hashBlob(body.content) })))
    const before = await bodyDigests()
    for (const body of before) if (body.ref.sha256 !== body.digest) throw new Error('Published qualification body differs from its full ref')
    const conflictBefore = JSON.stringify(conflict)
    const digestsByRef = new Map(before.map(body => [JSON.stringify(body.ref), body.digest]))
    const associatedBodies = archiveTypedReferences('conflict', conflict).map(ref => {
      const digest = digestsByRef.get(JSON.stringify(ref))
      if (digest !== ref.sha256) throw new Error('Published Progress association lacks its exact original body')
      return { ref, digest }
    })

    // The old full validator can reject current catalog inputs before reaching this exact conflict schema
    // Exercise the frozen schema directly on the downloaded record and a separate synthetic structural control
    const path = '/__accounts-proof/assets/file-schemas-o4Hl7LYB.js'
    const old = await import(/* @vite-ignore */ path)
    if (typeof old.c?.safeParse !== 'function') throw new Error('Missing immutable old conflict schema')
    const control = old.c.safeParse(oldProgressConflictControl())
    if (!control.success) throw new Error('Frozen conflict schema refused the structural V1 control', { cause: control.error })
    const admitted = old.c.safeParse(conflict)
    const issues = admitted.success ? [] : (admitted.error.issues as { code: string; path: (string | number)[]; keys?: string[] }[]).map(
      ({ code, path, keys }) => ({ code, path, ...(keys ? { keys: [...keys].sort() } : {}) }),
    )
    const after = await bodyDigests()
    await assertOwnedWorkspaceSnapshot(captured)
    return {
      candidateAccepted: true, compatibleControlAccepted: true, oldAccepted: admitted.success, issues,
      schema: path, conflictId: conflict.id, identity: conflict.progressIdentity, associatedBodies, bodies: before,
      bodyAssociationsPreserved: conflictBefore === JSON.stringify(conflict) && JSON.stringify(before) === JSON.stringify(after),
    }
  } finally { await disposeWorkspaceSnapshot(captured) }
}
