import { createHash } from 'node:crypto'
import { loadAccountUpdate, readCurrentAccountWorkspace } from './workspace-updates'
import { accountTableDigests, mergeInstallationBoundary } from './signin-qualification-storage'
import { observeMappingQualificationExceptions } from './signin-mapping-exception-probe'
import { expect, test } from './compact-writer-test-fixture'
import { beginSeededAccount, mountSeededAccount, finishAccountSignin, ACCOUNT_PREPARATION_TIMEOUT_MS } from './signin-helpers'
import { assertOldCompactAdmissionRefusal, captureOldSyncTerminal } from './catalog-writer-terminal'
import { FROZEN_WRITER_PROOF as oldApp, WRITER_PROOF as app, oldAction, registerWriterAccount, settleWriter as settle } from './frozen-writer-client'
import { OLD_TRANSPORT_BOUNDARIES, qualifyFrozenTransport } from './frozen-writer-transport'

const password = 'synthetic catalog qualification password'

function alterFallback(input: number[], remove: boolean): number[] {
  const bytes = Buffer.from(input), magic = Buffer.from('CRYKIT-WORKSPACE/2\n')
  const digest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex')
  const word = (value: number) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes }
  let offset = magic.length, chain = '0'.repeat(64), changed = false
  const frames: Buffer[] = [], documents = new Map<number, number>()
  while (offset < bytes.length) {
    const size = bytes.readUInt32LE(offset); offset += 4
    const header = JSON.parse(bytes.subarray(offset, offset + size).toString()); offset += size
    const length = bytes.readUInt32LE(offset); offset += 4
    const payload = Buffer.from(bytes.subarray(offset, offset + length)); offset += length
    if (header.kind === 'manifest') {
      if (!changed) throw new Error('The qualification archive lacks its fallback')
      const terminal = Buffer.from(JSON.stringify({ ...header, chain, frames: frames.length, documents: documents.size, bytes: magic.length + frames.reduce((sum, frame) => sum + frame.length, 0) }))
      return Array.from(Buffer.concat([magic, ...frames, word(terminal.length), terminal, word(0)]))
    }
    if (header.key.startsWith('catalog-body:')) {
      if (remove) { changed = true; continue }
      if (!changed) { payload[payload.length - 1] ^= 1; changed = true }
    }
    if (!documents.has(header.document)) documents.set(header.document, documents.size)
    const encoded = Buffer.from(JSON.stringify({ ...header, document: documents.get(header.document), digest: digest(payload) }))
    const frame = Buffer.concat([word(encoded.length), encoded, word(payload.length), payload])
    chain = digest(Buffer.concat([Buffer.from(chain), frame])); frames.push(frame)
  }
  throw new Error('Incomplete qualification archive')
}

test('fences an old same-profile save and refuses compact export after Dexie unversioned reopen', async ({ page, context, browser, qualificationOrigin: accountOrigin }, testInfo) => {
  test.skip(process.env.CRYKIT_COMPACT_CATALOG_QUALIFICATION !== '1', 'Requires immutable synthetic compact writer inputs')
  test.setTimeout(180_000)
  const email = await registerWriterAccount(page, 'catalog', password)
  await beginSeededAccount(page, app, email, password)
  await page.evaluate(() => (window as any).accountBootstrapProof.seedManagedComparisonDestination())
  // A synthetic schema bump reproduces Dexie's unversioned reopen after VersionError
  await page.evaluate(async () => {
    const entry = (await indexedDB.databases()).find(value => value.name?.startsWith('crykit-account-v1-'))!
    await new Promise<void>((resolve, reject) => { const request = indexedDB.open(entry.name!, 30); request.onsuccess = () => { request.result.close(); resolve() }; request.onerror = () => reject(request.error) })
  })
  const old = await context.newPage()
  await beginSeededAccount(old, oldApp, email, password)
  expect(await oldAction(old, 'prepare')).toEqual({ prepared: true })
  const target = await page.evaluate(() => (window as any).accountBootstrapProof.migrateCatalogFixture())
  const before = await page.evaluate(() => (window as any).accountBootstrapProof.comparisonStorageDigests())
  const stale = await oldAction(old, 'save')
  expect(stale).toMatchObject({ failed: 'Error', message: 'The managed account changed' })
  expect(await page.evaluate(() => (window as any).accountBootstrapProof.comparisonStorageDigests())).toEqual(before)
  const exported = await oldAction(old, 'export')
  expect(exported).toMatchObject({
    failed: 'ZodError', issues: [{ path: ['version'], code: 'invalid_value' }, { path: [], code: 'unrecognized_keys' }],
  })
  const reopened = await oldAction(old, 'digests')
  expect(reopened.version).toBe(30)
  expect(await page.evaluate(() => (window as any).accountBootstrapProof.comparisonStorageDigests())).toEqual(before)
  const evidence = await page.evaluate(() => (window as any).accountBootstrapProof.compactCatalogEvidence())
  expect(evidence.members).toEqual(expect.arrayContaining([expect.objectContaining({ format: 'compact-v2' })]))
  const readerContext = await browser.newContext({ baseURL: accountOrigin, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
  try {
    // The current packaged catalog has changed since the old binary. Keep its offline fallback proof on separate storage
    const producer = await readerContext.newPage()
    const packagedEmail = await registerWriterAccount(producer, 'packaged', password)
    await beginSeededAccount(producer, app, packagedEmail, password)
    await producer.evaluate(() => (window as any).accountBootstrapProof.seedCompactCatalogDestination())
    await producer.evaluate(() => (window as any).accountBootstrapProof.migrateCatalogFixture())
    const packagedEvidence = await producer.evaluate(() => (window as any).accountBootstrapProof.compactCatalogEvidence())
    expect(packagedEvidence.catalogs).toHaveLength(1)
    const archive = await producer.evaluate(() => (window as any).accountBootstrapProof.compactCatalogArchive())
    await testInfo.attach('self-contained-compact-archive', { body: Buffer.from(archive), contentType: 'application/octet-stream' })
    await producer.close()
    const reader = await readerContext.newPage(), requests: string[] = []
    await reader.goto('/__accounts-proof/catalog-fallback-reader/catalog-fallback-reader.html')
    await reader.waitForFunction(() => !!(window as any).catalogReader)
    expect(await reader.evaluate(() => (window as any).catalogReader.gates)).toEqual({ catalog: false, comparison: false })
    expect(await reader.evaluate(() => (window as any).catalogReader.packaged)).toEqual([])
    await readerContext.setOffline(true)
    reader.on('request', request => requests.push(request.url()))
    const restored = await reader.evaluate(bytes => (window as any).catalogReader.restore(bytes), archive)
    expect(restored.stored[0].kind).toBe('retained-catalog-reference')
    const { stored: _stored, ...restoredEvidence } = restored
    expect(restoredEvidence).toEqual(packagedEvidence)
    // Recompute valid outer framing so each negative control reaches the fallback admission boundary
    await expect(reader.evaluate(bytes => (window as any).catalogReader.restore(bytes), alterFallback(archive, true))).rejects.toThrow()
    await expect(reader.evaluate(bytes => (window as any).catalogReader.restore(bytes), alterFallback(archive, false))).rejects.toThrow()
    expect(requests).toEqual([])
    await testInfo.attach('physical-package-removal-offline-read', { body: JSON.stringify({ packaged: await reader.evaluate(() => (window as any).catalogReader.packaged), restoredEvidence, requests, missingAndCorruptFallbacksRefused: true, archiveSha256: createHash('sha256').update(Buffer.from(archive)).digest('hex') }), contentType: 'application/json' })
  } finally { await readerContext.close() }
  await testInfo.attach('frozen-local-catalog-qualification', { body: JSON.stringify({ target, stale, exported, reopened, before, allCandidateTablesUnchanged: true, scope: 'same origin and profile, actual frozen exported functions; no claim about full old UI startup' }), contentType: 'application/json' })
})

const catalogDeliveryCases = [
  ...OLD_TRANSPORT_BOUNDARIES.map(boundary => ({ boundary, title: `preserves compact evidence when old saved transport resumes ${boundary}` })),
  ...(['before upload', 'before commit'] as const).map(boundary => ({ boundary, live: true as const, title: `preserves compact evidence while old live delivery is held ${boundary}` })),
]

for (const { boundary, title, ...delivery } of catalogDeliveryCases) test(title, async ({ page, browser, qualificationOrigin: accountOrigin }, testInfo) => {
  test.skip(process.env.CRYKIT_COMPACT_CATALOG_QUALIFICATION !== '1', 'Requires immutable synthetic compact writer inputs')
  test.setTimeout(180_000)
  const email = await registerWriterAccount(page, 'catalog', password)
  await qualifyFrozenTransport({ page, browser, accountOrigin, email, password, boundary, testInfo, ...delivery }, {
    async stage(candidate) {
      await candidate.evaluate(() => (window as any).accountBootstrapProof.migrateCatalogFixture())
    },
    async evidence(candidate) {
      const evidence = await candidate.evaluate(() => (window as any).accountBootstrapProof.compactCatalogEvidence())
      expect(evidence.members).toEqual(expect.arrayContaining([expect.objectContaining({ format: 'compact-v2' })]))
      return evidence
    },
    terminal: assertOldCompactAdmissionRefusal,
  })
})

test('qualifies full old startup and local operations around compact inherited evidence', async ({ page }, testInfo) => {
  test.skip(process.env.CRYKIT_COMPACT_CATALOG_QUALIFICATION !== '1' || testInfo.project.name !== 'desktop', 'Requires immutable old assets and Chromium exception observation')
  test.setTimeout(180_000)
  const email = await registerWriterAccount(page, 'catalog', password)
  await beginSeededAccount(page, app, email, password, true)
  await page.evaluate(() => (window as any).accountBootstrapProof.seedManagedComparisonDestination())
  await beginSeededAccount(page, oldApp, email, password, true)
  const workerProbe = await observeMappingQualificationExceptions(page)
  expect(await oldAction(page, 'prepare')).toEqual({ prepared: true })
  expect(await oldAction(page, 'save')).toEqual({ saved: true })
  const supportedTransport = await settle(page, true)
  expect(supportedTransport.state).not.toBe('paused')
  await mountSeededAccount(page)
  await page.reload()
  await expect(page.getByRole('complementary', { name: 'Account sync' })).toBeVisible()
  expect(await page.evaluate(() => !!(window as any).workspaceProof)).toBe(true)

  await beginSeededAccount(page, app, email, password, true)
  await page.evaluate(() => (window as any).accountBootstrapProof.migrateCatalogFixture())
  const before = await page.evaluate(() => (window as any).accountBootstrapProof.comparisonStorageDigests())
  const storage = await page.evaluate(() => (window as any).accountBootstrapProof.accountStorage())
  const evidence = await page.evaluate(() => (window as any).accountBootstrapProof.compactCatalogEvidence())
  expect(evidence.members.some((member: any) => member.format === 'compact-v2')).toBe(true)
  const syncWrites: string[] = []
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/v1/sync/')) syncWrites.push(new URL(request.url()).pathname) })
  await page.goto(`${oldApp}#/settings/account`)
  const locked = page.getByRole('heading', { name: 'Account workspace locked', exact: true })
  await expect(locked.or(page.getByRole('complementary', { name: 'Account sync' }))).toBeVisible()
  await testInfo.attach('old-full-startup-observation', { body: JSON.stringify({ supportedTransport, syncWrites, storage, evidence, before, after: await accountTableDigests(page), locked: await locked.isVisible(), mounted: await page.evaluate(() => !!(window as any).workspaceProof) }), contentType: 'application/json' })
  expect(await locked.isVisible()).toBe(false)
  expect(await page.evaluate(() => !!(window as any).workspaceProof)).toBe(true)
  expect(await accountTableDigests(page)).toEqual(before)
  expect(syncWrites).toEqual([])
  const exported = await oldAction(page, 'export')
  await page.evaluate(() => (window as any).workspaceProof.queueDefinition('Synthetic old compatible projection edit'))
  const edited = await page.evaluate(() => (window as any).workspaceProof.releaseQueued())
  const afterEdit = await accountTableDigests(page)
  await testInfo.attach('old-full-local-operations', { body: JSON.stringify({ exported, edited, afterEdit }), contentType: 'application/json' })
  expect(exported).toMatchObject({ failed: 'ZodError' })
  expect(edited).toBe('saved')
  const savedBoundary = await mergeInstallationBoundary(page)
  // Retire the mounted scheduler before exercising the frozen transport directly on the same stored head
  await beginSeededAccount(page, oldApp, email, password, true)
  expect((await page.request.get('/api/v1/account')).status()).toBe(200)
  const terminal = await captureOldSyncTerminal(() => settle(page, true))
  await testInfo.attach('old-full-operation-terminal', { body: JSON.stringify({ terminal, syncWrites, workerSchemas: workerProbe.schemaFailures, probeFailures: workerProbe.failures }), contentType: 'application/json' })
  expect(terminal).toMatchObject({ kind: 'refused', failure: { failed: 'Error', message: 'Account background preparation failed' } })
  expect(workerProbe.failures).toEqual([])
  expect(syncWrites).toEqual([])
  expect(workerProbe.schemaFailures.some(error => error.worker.includes('account-local-mapping-worker') && JSON.stringify(error.issues) === JSON.stringify([{ path: ['version'], code: 'invalid_value' }, { path: [], code: 'unrecognized_keys' }]))).toBe(true)
  expect((await mergeInstallationBoundary(page)).protected).toEqual(savedBoundary.protected)
  await workerProbe.stop()
  await beginSeededAccount(page, app, email, password, true)
  const retained = await page.evaluate(() => (window as any).accountBootstrapProof.compactCatalogEvidence())
  expect(retained.members).toEqual(evidence.members)
  expect(retained.metadata).toEqual(evidence.metadata)
  expect(retained.native).toEqual(evidence.native)
  expect(retained.catalogs).toEqual(evidence.catalogs)
  expect((await page.evaluate(() => (window as any).accountBootstrapProof.accountStorage())).fence).toEqual((savedBoundary.protected.profileMeta as any[]).find(row => row.key === 'active'))
})


test('preserves competing edits to the same native document from old and new clients', async ({ page, browser, qualificationOrigin: accountOrigin }, testInfo) => {
  test.skip(process.env.CRYKIT_COMPACT_CATALOG_QUALIFICATION !== '1', 'Requires immutable old assets and explicit candidate capability')
  test.setTimeout(180_000)
  const email = await registerWriterAccount(page, 'catalog', password)
  await beginSeededAccount(page, oldApp, email, password)
  await page.evaluate(() => (window as any).accountBootstrapProof.seedConflictFixture())
  const initialPublication = page.waitForResponse(response => response.url().endsWith('/sync/commits') && response.ok() && response.request().postDataJSON().heads.length > 0)
  await mountSeededAccount(page)
  await initialPublication
  await expect(page.getByRole('complementary', { name: 'Account sync' }).getByRole('status')).toHaveText('Synced', { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
  if (await page.getByRole('button', { name: 'Load updated data', exact: true }).isVisible()) await loadAccountUpdate(page)
  const original = await oldAction(page, 'editor')
  expect(original).toMatchObject({ file: { id: 'editor-1', revision: 0 }, original: [0, 216], draft: [0, 216] })
  const otherContext = await browser.newContext({ baseURL: accountOrigin, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
  let release!: () => void
  try {
    const candidate = await otherContext.newPage()
    await candidate.goto(`${app}#/settings/account`)
    await candidate.getByLabel('Email', { exact: true }).fill(email)
    await candidate.getByLabel('Password', { exact: true }).fill(password)
    await candidate.getByRole('button', { name: 'Sign in', exact: true }).click()
    await finishAccountSignin(candidate)
    await expect.poll(() => candidate.evaluate(() => (window as any).workspaceProof.signinMergeAcceptance()), { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ accepted: true })
    const starting = await readCurrentAccountWorkspace(candidate, () => candidate.evaluate(() => (window as any).workspaceProof.qualificationEvidence()))
    expect(starting.editors.find((file: any) => file.id === 'editor-1')).toEqual(original.file)
    const gate = new Promise<void>(resolve => { release = resolve })
    await candidate.route('**/api/v1/sync/**', async route => { await gate; await route.continue() })
    await candidate.evaluate(() => (window as any).workspaceProof.editConflictFile('Competing invalid draft.json', false, 0xd802))
    // Check the mounted repository for the edit because the earlier old editor read opens a fresh one
    await readCurrentAccountWorkspace(page, () => page.evaluate(() => (window as any).workspaceProof.conflictSnapshot()))
    const oldPublication = page.waitForResponse(response => response.url().endsWith('/sync/commits') && response.ok() && response.request().postDataJSON().heads.length > 0)
    await page.evaluate(() => (window as any).workspaceProof.editConflictFile('Competing invalid draft.json', false, 0xd801))
    await oldPublication
    await expect(page.getByRole('complementary', { name: 'Account sync' }).getByRole('status')).toHaveText('Synced', { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
    const oldWinner = await oldAction(page, 'editor')
    expect(oldWinner).toMatchObject({ original: [0, 216], draft: [1, 216] })
    release()
    await candidate.unrouteAll({ behavior: 'wait' })
    await expect.poll(() => candidate.evaluate(() => (window as any).workspaceProof.signinMergeAcceptance()), { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ accepted: true })
    const conflicts = await readCurrentAccountWorkspace(candidate, () => candidate.evaluate(() => (window as any).workspaceProof.conflictSnapshot()))
    expect(conflicts.conflicts).toHaveLength(1)
    expect(conflicts.conflicts[0]).toMatchObject({ disposition: 'unresolved' })
    expect(conflicts.conflicts[0].versions.map((value: any) => value.draftBytes).sort()).toEqual([[1, 216], [2, 216]])
    const preserved = await candidate.evaluate(() => (window as any).workspaceProof.qualificationEvidence())
    const conflict = preserved.conflicts.find((value: any) => value.key === '["editor","editor-1"]')
    expect(conflict.branches.every((file: any) => JSON.stringify(file.original) === JSON.stringify(original.file.original))).toBe(true)
    const thirdContext = await browser.newContext({ baseURL: accountOrigin, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
    try {
      const third = await thirdContext.newPage()
      await third.goto(`${app}#/settings/account`)
      await third.getByLabel('Email', { exact: true }).fill(email)
      await third.getByLabel('Password', { exact: true }).fill(password)
      await third.getByRole('button', { name: 'Sign in', exact: true }).click()
      await finishAccountSignin(third)
      await expect.poll(() => third.evaluate(() => (window as any).workspaceProof.signinMergeAcceptance()), { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ accepted: true })
      expect(await third.evaluate(() => (window as any).workspaceProof.conflictSnapshot())).toEqual(conflicts)
      const downloaded = await third.evaluate(() => (window as any).workspaceProof.qualificationEvidence())
      expect(downloaded.conflicts).toEqual(preserved.conflicts)
      for (const branch of conflict.branches) {
        const body = preserved.bodies.find((body: any) => body.ref.documentId === branch.unfinished.text.documentId && body.ref.revisionId === branch.unfinished.text.revisionId)
        expect(downloaded.bodies).toContainEqual(body)
      }
    } finally { await thirdContext.close() }
    await testInfo.attach('same-native-document-old-new', { body: JSON.stringify({ original, oldWinner, conflicts, branches: conflict.branches, independentDevicePreserved: true }), contentType: 'application/json' })
  } finally { release?.(); await otherContext.close() }
})
