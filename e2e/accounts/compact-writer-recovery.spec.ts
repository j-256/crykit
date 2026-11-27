import 'fake-indexeddb/auto'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { CommitReceiptSchema, CommitRequestSchema } from '../../src/account/protocol'
import { CURRENT_CATALOG } from '../../src/catalog/bundled'
import { WORKSPACE_BACKUP_MARK, WORKSPACE_BACKUP_PHASE } from '../../src/diagnostics/workspace-backup'
import { readWorkspaceBackup } from '../../src/interchange/workspace-backup'
import { compactHistoricalIdentity } from '../../src/interchange/workspace-backup-catalog'
import { capturedBackupEvidence, metadataSource } from '../../src/interchange/workspace-backup-evidence'
import { blobIdentity, hashBlob, memoryBlob, readBlob } from '../../src/workspace/blobs'
import { inspectWorkspaceClosure } from '../../src/workspace/closure'
import type { EditorWorkspaceDocument, WorkspaceBlobRef } from '../../src/workspace/documents'
import { disposeWorkspaceSnapshot, openHistoricalSnapshot, snapshotMetadata } from '../../src/workspace/snapshot'
import { readQualificationEvidence } from '../../worker/testing/signin-merge-qualification'
import { expect, test, type Page } from './compact-writer-test-fixture'
import { registerWriterAccount, settleWriter, WRITER_PROOF } from './frozen-writer-client'
import { assertOriginalPublicationDownload } from './signin-originals-publication'
import { ACCOUNT_PREPARATION_TIMEOUT_MS, beginSeededAccount, finishAccountSignin, mountSeededAccount } from './signin-helpers'
import { loadAccountUpdate } from './workspace-updates'

const WRITER_OFF = '/__accounts-proof/writer-off/account-workspace.html'
// The journey includes independent account setup, restore, rollback, and repeated complete exports
const RECOVERY_JOURNEY_TIMEOUT_MS = 300_000
const PASSWORD = 'synthetic combined recovery password'
const BACKUP_NAME = 'synthetic-combined-recovery.crykit'
const DESTINATION_MARKER = 'Independent recovery destination'
const SAVED_DEFINITION = 'Ordinary save with both writers off'
const IMPORT_FILENAME = 'synthetic-combined-recovery.json'
const IMPORT_BYTES = Buffer.from('{ "ID": "Synthetic combined recovery", "EditorVersion": 34, "Items": [{ "ID": 9000, "Name": "Unknown stock" }] }')
const CAPABILITY_REFUSAL = 'Compact catalog writers are not enabled; keep the original backup and update the app'
const PROGRESS_KEY = '["progress","play","account"]'
const EDITOR_KEY = '["editor","editor-1"]'
const sha = (value: Uint8Array) => createHash('sha256').update(value).digest('hex')

async function accepted(page: Page) {
  const read = () => page.evaluate(() => (window as any).accountBootstrapProof.signinMergeAcceptance())
  await expect.poll(read, { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ accepted: true, pending: 0 })
  const proof = await read()
  expect(proof.localEpoch).toBe(proof.serviceEpoch)
  expect(proof.localWatermark).toBe(proof.serviceWatermark)
  return proof
}

async function acceptedMutation(page: Page, started: number) {
  const response = await page.waitForResponse(response => response.url().endsWith('/sync/commits') && response.ok() && response.request().postDataJSON().heads.length > 0, { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
  const elapsedMs = performance.now() - started
  const command = CommitRequestSchema.parse(response.request().postDataJSON())
  // A returned HTTP status and the persisted receipt establish acceptance independently of CDP body lifetime
  const readback = await page.request.get(`/api/v1/sync/mutations/${command.mutationId}`)
  expect(readback.ok()).toBe(true)
  const receipt = CommitReceiptSchema.parse(await readback.json())
  expect(receipt).toMatchObject({ mutationId: command.mutationId, heads: command.heads })
  return { receipt, elapsedMs }
}

async function signIn(page: Page, app: string, email: string) {
  await page.goto(`${app}#/settings/account`)
  const credentials = page.locator('form').filter({ has: page.getByLabel('Email', { exact: true }) })
  await credentials.getByLabel('Email', { exact: true }).fill(email)
  await credentials.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await credentials.getByRole('button', { name: 'Sign in', exact: true }).click()
  await finishAccountSignin(page)
}

async function reopenForSync(page: Page, email: string) {
  await beginSeededAccount(page, WRITER_PROOF, email, PASSWORD, true)
  await settleWriter(page)
  await accepted(page)
  await mountSelected(page)
}

const syncStatus = (page: Page) => page.getByRole('complementary', { name: 'Account sync' }).getByRole('status')
async function mountSelected(page: Page) {
  await page.evaluate(() => (window as any).accountBootstrapProof.mount({ reopenSelected: true }))
  await expect(syncStatus(page)).toBeVisible({ timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
}

async function loadUpdateIfNeeded(page: Page) {
  if (await page.getByRole('button', { name: 'Load updated data', exact: true }).isVisible()) await loadAccountUpdate(page)
}

const dataPanel = (page: Page) => page.getByRole('region', { name: 'Data & Settings', exact: true })
async function openData(page: Page) {
  await page.evaluate(() => { window.location.hash = '#/settings/data' })
  await expect(dataPanel(page)).toBeVisible()
}

async function downloadBackup(page: Page) {
  await openData(page)
  const download = page.waitForEvent('download', { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
  await dataPanel(page).getByRole('button', { name: 'Export backup', exact: true }).click()
  const notice = dataPanel(page).getByRole('region', { name: 'Data navigation warning', exact: true })
  const result = await Promise.race([download, notice.waitFor({ state: 'visible', timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).then(async () => {
    throw new Error(`Complete backup export reported an error: ${await notice.innerText()}`)
  })])
  const bytes = await readFile((await result.path())!)
  await page.waitForFunction(({ mark, phase }) => (performance.getEntriesByName(mark)[0] as PerformanceMark | undefined)?.detail?.phase === phase,
    { mark: WORKSPACE_BACKUP_MARK, phase: WORKSPACE_BACKUP_PHASE.released })
  return bytes
}

async function previewReplacement(page: Page, bytes: Buffer) {
  await openData(page)
  const panel = dataPanel(page)
  await panel.getByLabel('Choose complete workspace backup').setInputFiles({ name: BACKUP_NAME, mimeType: 'application/octet-stream', buffer: bytes })
  await expect(panel.getByText('Sign in to resume sync after reopening if prompted', { exact: false })).toBeVisible({ timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
  await panel.getByLabel('Confirm complete workspace replacement').check()
  return panel.getByRole('button', { name: 'Replace saved workspace', exact: true })
}

async function readArchive(bytes: Buffer) {
  const snapshot = await readWorkspaceBackup(memoryBlob(bytes).open())
  try {
    const evidence = capturedBackupEvidence(snapshot), proof = await readQualificationEvidence(snapshot, { includePendingClosureRefs: true })
    const metadata = snapshotMetadata(snapshot)
    const current = metadata.version === 3 ? (() => {
      // Restore inherits the flat current member without embedding the history a second time
      const { historicalEvidence: _history, ...flat } = metadata
      return metadataSource(flat)
    })() : undefined
    const originals = []
    for (const member of proof.bodyRoles.historicalMembers) {
      const original = await openHistoricalSnapshot(snapshot, member.id)
      try {
        if (original.snapshotId !== 'managed-comparison-qualification-original') continue
        const stored = snapshotMetadata(original)
        const file = original.state.editorDocuments[0]!
        const source = original.state.planner.sources.find(source => source.filename === IMPORT_FILENAME)!
        const body = async (ref: WorkspaceBlobRef) => {
          const entry = original.state.blobs.find(body => blobIdentity(body.ref) === blobIdentity(ref))!
          return Array.from(await readBlob(entry.content, ref.byteLength))
        }
        originals.push({ id: member.id, metadataVersion: stored.version, editor: { original: await body(file.original), draft: await body(file.unfinished.text) },
          progress: original.state.planner.localData.playthroughs.play.progress.local.unlocked, source: { ref: source.original, bytes: source.original && await body(source.original) } })
      } finally { await disposeWorkspaceSnapshot(original) }
    }
    const progress = snapshot.state.conflicts.find(value => value.unit.privateKey === PROGRESS_KEY && value.disposition.kind === 'unresolved')
    const editor = snapshot.state.conflicts.find(value => value.unit.privateKey === EDITOR_KEY && value.disposition.kind === 'unresolved')
    const editorBranches = editor && await Promise.all(editor.branches.map(async branch => {
      const { value } = await inspectWorkspaceClosure(snapshot.state, branch.closure)
      const file = value as unknown as EditorWorkspaceDocument
      const body = async (ref: WorkspaceBlobRef) => Array.from(await readBlob(snapshot.state.blobs.find(body => blobIdentity(body.ref) === blobIdentity(ref))!.content, ref.byteLength))
      return { role: branch.role, filename: file.filename, validation: file.unfinished.validation, original: await body(file.original), draft: await body(file.unfinished.text) }
    }))
    return {
      ...proof, originals, editorBranches, progressIdentity: progress?.progressIdentity,
      progressBranches: proof.conflicts.find(value => value.key === PROGRESS_KEY && value.disposition.kind === 'unresolved')?.branches,
      version: metadata.version, currentMember: current && { id: await compactHistoricalIdentity(current), digest: await hashBlob(current) },
      storedCatalogs: metadata.version === 3 ? metadata.state.planner.catalogs.map(catalog => catalog.kind === 'inline-catalog'
        ? { kind: catalog.kind, catalogId: catalog.snapshot.id, catalogRevisionId: catalog.snapshot.revisionId, checksum: catalog.snapshot.checksum } : catalog) : [],
      catalogBodies: await Promise.all((evidence.catalogBodies ?? []).map(async body => ({ ref: body.ref, digest: await hashBlob(body.content) }))),
      playthrough: snapshot.state.planner.localData.playthroughs.play?.label,
      definitions: Object.values(snapshot.state.planner.localData.personalDefinitions).map(value => value.name),
    }
  } finally { await disposeWorkspaceSnapshot(snapshot) }
}

type Archive = Awaited<ReturnType<typeof readArchive>>
function expectOriginalsRetained(incoming: Archive, result: Archive) {
  expect(result.version).toBe(3)
  expect(result.catalogs).toEqual(incoming.catalogs)
  expect(result.sources).toEqual(incoming.sources)
  expect(result.originals).toEqual(incoming.originals)
  for (const member of incoming.bodyRoles.historicalMembers) {
    expect(result.bodyRoles.historicalMembers).toContainEqual(member)
    expect(result.metadata).toContainEqual(incoming.metadata.find(entry => entry.id === member.id))
    for (const ref of member.nativeRefs) expect(result.bodies).toContainEqual({ ref, digest: ref.sha256 })
    for (const ref of member.catalogRefs) expect(result.catalogBodies).toContainEqual({ ref, digest: ref.sha256 })
  }
  expect(result.catalogBodies).toEqual(incoming.catalogBodies)
}

function expectComparisonBranches(incoming: Archive, result: Archive) {
  expect(result.editorBranches).toEqual(incoming.editorBranches)
  expect(result.progressBranches).toEqual(incoming.progressBranches)
  const source = incoming.progressIdentity, target = result.progressIdentity
  if (source?.version !== 2 || target?.version !== 2) throw new Error('Missing compact Progress original identity')
  expect(target).toMatchObject({ sourceKey: source.sourceKey, destinationKey: source.destinationKey, sourceFormat: source.sourceFormat, sourceIdentity: source.sourceIdentity, sourceDigest: source.sourceDigest })
  expect(result.bodies).toContainEqual({ ref: target.sourceMetadata, digest: source.sourceDigest })
  expect(target.catalogBodies.map(binding => binding.source)).toEqual(source.catalogBodies.map(binding => binding.source))
  for (const { source, retained } of target.catalogBodies) expect(result.bodies).toContainEqual({ ref: retained, digest: source.sha256 })
}

test('restores combined writer originals durably and saves with both writers off', async ({ page, browser, qualificationOrigin }, testInfo) => {
  test.skip(process.env.CRYKIT_COMPACT_CATALOG_QUALIFICATION !== '1' || process.env.CRYKIT_MANAGED_COMPARISON_QUALIFICATION !== '1', 'Requires the isolated combined writer build')
  test.setTimeout(RECOVERY_JOURNEY_TIMEOUT_MS)
  const configureDownloads = (page: Page) => page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }) })
  await configureDownloads(page)
  const sourceEmail = await registerWriterAccount(page, 'recover_src', PASSWORD)
  await beginSeededAccount(page, WRITER_PROOF, sourceEmail, PASSWORD)
  expect(await page.evaluate(() => (window as any).accountBootstrapProof.compactWriterCapabilities())).toEqual({ catalog: true, comparison: true })
  await page.evaluate(() => (window as any).accountBootstrapProof.seedManagedComparisonDestination())
  await settleWriter(page)
  await accepted(page)
  const staged = await page.evaluate(() => (window as any).accountBootstrapProof.stageManagedComparisonFixture({ compactSource: true, importedContent: true }))
  expect(staged).toMatchObject({ sourceVersion: 3, version: 2, comparisonSidecar: { documentId: expect.any(String), revisionId: expect.any(String) }, status: 'unmapped-local' })
  await settleWriter(page)
  await accepted(page)
  await mountSeededAccount(page)
  const bytes = await downloadBackup(page)
  await page.context().close()
  await testInfo.attach('combined-recovery-backup', { body: bytes, contentType: 'application/octet-stream' })
  const incoming = await readArchive(bytes)
  expect(incoming.version).toBe(3) // The admitted metadata v3 envelope requires backup format 2.2.0
  const incomingCurrentMember = incoming.currentMember
  if (!incomingCurrentMember) throw new Error('Missing the exact current compact member')
  const fallback = incoming.storedCatalogs.find(catalog => catalog.kind === 'retained-catalog-reference')
  expect(fallback).toMatchObject({ catalogId: CURRENT_CATALOG.id, catalogRevisionId: CURRENT_CATALOG.revisionId, checksum: CURRENT_CATALOG.checksum })
  if (!fallback || fallback.kind !== 'retained-catalog-reference') throw new Error('Missing packaged fallback')
  expect(incoming.catalogBodies).toEqual([{ ref: fallback.body, digest: fallback.body.sha256 }])
  const imported = incoming.sources.find(source => source.filename === IMPORT_FILENAME)?.catalogs?.[0]
  expect(imported).toBeDefined()
  expect(incoming.storedCatalogs).toContainEqual({ kind: 'inline-catalog', catalogId: imported!.id, catalogRevisionId: imported!.revisionId, checksum: imported!.checksum })
  expect(incoming.originals).toHaveLength(1)
  expect(incoming.originals[0]).toMatchObject({ metadataVersion: 3, editor: { original: [0, 216], draft: [66, 0] }, progress: { state: 'unknown', reason: 'Check later' }, source: { bytes: Array.from(IMPORT_BYTES), ref: { sha256: sha(IMPORT_BYTES) } } })
  expect(incoming.editorBranches).toEqual([
    { role: 'local-pending', filename: 'incoming.json', validation: 'invalid', original: [0, 216], draft: [66, 0] },
    { role: 'accepted-cloud', filename: 'before.json', validation: 'invalid', original: [0, 216], draft: [0, 216] },
  ])
  expect(incoming.progressBranches).toEqual([
    expect.objectContaining({ unlocked: { state: 'unknown', reason: 'Check later' } }),
    expect.objectContaining({ unlocked: { state: 'known', value: true } }),
  ])
  expect(incoming.progressIdentity).toMatchObject({ version: 2, sourceFormat: 'compact-v2', sourceKey: '["progress","play","local"]', destinationKey: PROGRESS_KEY, catalogBodies: [{ source: fallback.body, retained: expect.objectContaining({ sha256: fallback.body.sha256 }) }] })
  expectComparisonBranches(incoming, incoming)
  await testInfo.attach('combined-recovery-source', { body: JSON.stringify({ sha256: sha(bytes), staged, incoming }), contentType: 'application/json' })

  const context = await browser.newContext({ baseURL: qualificationOrigin, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
  try {
    const destination = await context.newPage()
    await configureDownloads(destination)
    const email = await registerWriterAccount(destination, 'recover_dst', PASSWORD)
    await beginSeededAccount(destination, WRITER_OFF, email, PASSWORD, true)
    expect(await destination.evaluate(() => (window as any).accountBootstrapProof.compactWriterCapabilities())).toEqual({ catalog: false, comparison: false })
    await destination.evaluate(marker => (window as any).accountBootstrapProof.seedManagedComparisonDestination({ marker }), DESTINATION_MARKER)
    await settleWriter(destination)
    await accepted(destination)
    await mountSeededAccount(destination)
    const originalDestination = await readArchive(await downloadBackup(destination))
    expect(originalDestination.playthrough).toBe(DESTINATION_MARKER)
    const replace = await previewReplacement(destination, bytes)
    const before = await destination.evaluate(() => (window as any).accountBootstrapProof.comparisonStorageDigests())
    const selectedBefore = await destination.evaluate(() => (window as any).accountBootstrapProof.recoveryEvidenceAssociation())
    await replace.click()
    await expect(dataPanel(destination).getByText(CAPABILITY_REFUSAL, { exact: false })).toBeVisible({ timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
    expect(await destination.evaluate(() => (window as any).accountBootstrapProof.comparisonStorageDigests())).toEqual(before)
    expect(await destination.evaluate(() => (window as any).accountBootstrapProof.recoveryEvidenceAssociation())).toEqual(selectedBefore)
    await destination.reload()
    const afterRefusal = await readArchive(await downloadBackup(destination))
    expect(afterRefusal).toMatchObject({ playthrough: DESTINATION_MARKER, editors: originalDestination.editors, bodies: originalDestination.bodies, bodyRoles: originalDestination.bodyRoles })

    await reopenForSync(destination, email)
    const retry = await previewReplacement(destination, bytes)
    const reload = destination.waitForEvent('load', { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
    await retry.click()
    await reload
    // The reload reconnects to durable local data before it can start publication
    await expect(syncStatus(destination)).toHaveText('Needs sign-in', { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
    const restored = await readArchive(await downloadBackup(destination))
    expect(restored.playthrough).toBe(incoming.playthrough)
    expect(restored.editorBranches).toBeUndefined()
    expect(restored.progressBranches).toBeUndefined()
    expectOriginalsRetained(incoming, restored)
    expect(restored.metadata).toContainEqual(incomingCurrentMember)

    await reopenForSync(destination, email)
    const beforeContinuation = await accepted(destination)
    await destination.evaluate(() => { window.location.hash = '#/settings/account' })
    const copyPanel = destination.getByRole('region', { name: 'Copy local work', exact: true })
    const reviewCopies = copyPanel.getByRole('button', { name: 'Review copied comparisons', exact: true })
    await reviewCopies.click()
    const continueCopy = copyPanel.getByRole('button', { name: 'Continue copied comparison', exact: true })
    await expect(continueCopy).toBeEnabled({ timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
    const browserScheduling = await destination.evaluate(async () => {
      const before = { visibility: document.visibilityState, focused: document.hasFocus() }, added = performance.now()
      // The catalog codec also yields with a zero-delay task
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      return { ...before, yieldMs: performance.now() - added }
    })
    const readStorage = () => destination.evaluate(() => (window as any).accountBootstrapProof.accountStorage())
    const preContinuation = await readStorage()
    const started = performance.now()
    const [continued, localContinuation] = await Promise.all([acceptedMutation(destination, started), (async () => {
      await continueCopy.click()
      let storage = preContinuation
      try {
        await expect.poll(async () => {
          storage = await readStorage()
          return storage
        }, { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ fence: { headRevision: preContinuation.fence.headRevision + 1 }, pending: [{ status: 'mapped-local' }] })
      } catch (error) {
        const alert = await copyPanel.getByRole('alert').allTextContents()
        await testInfo.attach('combined-recovery-continuation-failure', { body: JSON.stringify({ preContinuation, storage, browserScheduling, alert }), contentType: 'application/json' })
        throw error
      }
      const elapsedMs = performance.now() - started
      // Reinspection must release the control within the same deadline as the original click
      await expect(reviewCopies).toBeEnabled({ timeout: Math.max(1, ACCOUNT_PREPARATION_TIMEOUT_MS - elapsedMs) })
      expect(await copyPanel.getByRole('alert').allTextContents()).toEqual([])
      return { storage, elapsedMs, uiSettledMs: performance.now() - started }
    })()])
    expect(localContinuation.uiSettledMs).toBeLessThanOrEqual(ACCOUNT_PREPARATION_TIMEOUT_MS)
    expect(continued.elapsedMs).toBeLessThanOrEqual(ACCOUNT_PREPARATION_TIMEOUT_MS)
    const settled = await accepted(destination)
    expect(settled.serviceEpoch).toBeGreaterThan(beforeContinuation.serviceEpoch)
    expect(continued.receipt.publicationEpoch).toBe(settled.serviceEpoch)
    await testInfo.attach('combined-recovery-continuation', { body: JSON.stringify({ beforeContinuation, localContinuation, continued, settled, browserScheduling, elapsedMs: performance.now() - started }), contentType: 'application/json' })
    // A remembered restart admits the accepted head without relying on the retired rendered repository
    await destination.reload()
    await expect(syncStatus(destination)).toHaveText('Needs sign-in', { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
    const installed = await readArchive(await downloadBackup(destination))
    expectOriginalsRetained(incoming, installed)
    expectComparisonBranches(incoming, installed)
    const association = await destination.evaluate(() => (window as any).accountBootstrapProof.recoveryEvidenceAssociation())
    expect(association.selection).toMatchObject({ kind: 'account', accountId: expect.any(String) })
    expect(association.local).toEqual(expect.objectContaining({ documentId: expect.any(String), revisionId: expect.any(String) }))
    expect(association.native).toEqual(expect.objectContaining({ documentId: expect.any(String), revisionId: expect.any(String) }))
    expect(association.associated).toEqual(association.native)

    await destination.goto(`${WRITER_OFF}#/settings/data`)
    await expect(syncStatus(destination)).toHaveText('Needs sign-in', { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
    expect(await destination.evaluate(() => (window as any).accountBootstrapProof.compactWriterCapabilities())).toEqual({ catalog: false, comparison: false })
    expect(await destination.evaluate(() => (window as any).accountBootstrapProof.recoveryEvidenceAssociation())).toEqual(association)
    const reopened = await readArchive(await downloadBackup(destination))
    expectOriginalsRetained(installed, reopened)
    expectComparisonBranches(installed, reopened)
    expect(reopened.bodyRoles).toEqual(installed.bodyRoles)
    expect(reopened.bodies).toEqual(installed.bodies)

    await beginSeededAccount(destination, WRITER_OFF, email, PASSWORD, true)
    const save = await destination.evaluate(name => (window as any).accountBootstrapProof.saveRecoveryDefinition(name), SAVED_DEFINITION)
    expect(save).toMatchObject({ before: association.fence, inherited: association.local, saved: true, row: { status: 'unmapped-local' }, intent: { version: 1, operation: 'save', before: save.before.head, after: save.after.head } })
    expect(save.after.headRevision).toBe(save.before.headRevision + 1)
    const [commit] = await Promise.all([acceptedMutation(destination, performance.now()), settleWriter(destination)])
    const afterSave = await accepted(destination)
    expect(afterSave.serviceEpoch).toBeGreaterThan(settled.serviceEpoch)
    expect(commit.receipt.publicationEpoch).toBe(afterSave.serviceEpoch)
    const savedAssociation = await destination.evaluate(() => (window as any).accountBootstrapProof.recoveryEvidenceAssociation())
    expect(savedAssociation).toMatchObject({ local: association.local, native: association.native, associated: association.native })
    await mountSelected(destination)
    const saved = await readArchive(await downloadBackup(destination))
    expect(saved.definitions).toContain(SAVED_DEFINITION)
    expectOriginalsRetained(installed, saved)
    expectComparisonBranches(installed, saved)
    await testInfo.attach('combined-recovery-destination', { body: JSON.stringify({ beforeRefusal: before, selectedBefore, sourceArchive: sha(bytes), restored, installed, association, reopened, save, commit, afterSave, savedAssociation, saved }), contentType: 'application/json' })

    await test.step('fresh device syncs and exports the accepted writer-off save', async () => {
      const fresh = await browser.newContext({ baseURL: qualificationOrigin, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
      try {
        const device = await fresh.newPage()
        await configureDownloads(device)
        await signIn(device, WRITER_OFF, email)
        expect(await device.evaluate(() => (window as any).accountBootstrapProof.compactWriterCapabilities())).toEqual({ catalog: false, comparison: false })
        await expect(syncStatus(device)).toHaveText(/^(Synced|Conflicting versions)$/, { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
        await accepted(device)
        await loadUpdateIfNeeded(device)
        const freshAssociation = await device.evaluate(() => (window as any).accountBootstrapProof.recoveryEvidenceAssociation())
        expect(freshAssociation.native).toEqual(expect.objectContaining({ documentId: expect.any(String), revisionId: expect.any(String) }))
        expect(freshAssociation.associated).toEqual(freshAssociation.native)
        const downloaded = await readArchive(await downloadBackup(device))
        await testInfo.attach('combined-recovery-fresh-device', { body: JSON.stringify(downloaded), contentType: 'application/json' })
        expect(downloaded.definitions).toContain(SAVED_DEFINITION)
        expectOriginalsRetained(saved, downloaded)
        expectComparisonBranches(saved, downloaded)
        assertOriginalPublicationDownload(saved, downloaded, {
          ...incomingCurrentMember,
          format: 'compact-v2',
          nativeRefs: incoming.bodyRoles.currentNativeRefs,
          catalogRefs: incoming.storedCatalogs.flatMap(catalog => catalog.kind === 'retained-catalog-reference' ? [catalog.body] : []),
        })
      } finally { await fresh.close() }
    }, { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
  } finally { await context.close() }
})
