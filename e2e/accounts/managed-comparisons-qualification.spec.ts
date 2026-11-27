import { createHash } from 'node:crypto'
import type { Page } from '@playwright/test'
import { expect, test } from './compact-writer-test-fixture'
import { beginSeededAccount, mountSeededAccount, finishAccountSignin, ACCOUNT_PREPARATION_TIMEOUT_MS } from './signin-helpers'
import { loadAccountUpdate } from './workspace-updates'
import { assertOldCompactAdmissionRefusal, captureOldSyncTerminal } from './catalog-writer-terminal'
import { FROZEN_WRITER_PROOF as oldApp, observeFrozenBlobLookup, observeFrozenBlobRefusal, oldAction, registerWriterAccount, settleWriter, WRITER_PROOF as app } from './frozen-writer-client'
import { OLD_TRANSPORT_BOUNDARIES, qualifyFrozenTransport } from './frozen-writer-transport'
import { selectedAccountCiphertext } from './signin-qualification-storage'
import { assertOriginalPublicationDownload } from './signin-originals-publication'

const password = 'synthetic managed comparison qualification password'

async function publishManagedDestination(page: Page) {
  await page.evaluate(() => (window as any).accountBootstrapProof.seedManagedComparisonDestination())
  // Empty initial catch-up can be accepted before any authored destination values publish
  const publication = page.waitForResponse(response => response.url().endsWith('/sync/commits') && response.ok() && response.request().postDataJSON().heads.length > 0, { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
  await mountSeededAccount(page)
  const accepted = await publication
  await expect(page.getByRole('complementary', { name: 'Account sync' }).getByRole('status')).toHaveText('Synced', { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
  await expect.poll(() => page.evaluate(() => (window as any).workspaceProof.signinMergeAcceptance()), { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ accepted: true, pending: 0 })
  if (await page.getByRole('button', { name: 'Load updated data', exact: true }).isVisible()) await loadAccountUpdate(page)
  const evidence = await page.evaluate(() => (window as any).workspaceProof.qualificationEvidence())
  expect(evidence.progress).toContainEqual(expect.objectContaining({ id: 'account', unlocked: { state: 'known', value: true } }))
  expect(evidence.editors).toContainEqual(expect.objectContaining({ id: 'editor-1', revision: 0 }))
  return { status: accepted.status(), heads: accepted.request().postDataJSON().heads.length, evidence }
}

test('qualifies managed comparisons against an immutable old local reader', async ({ page, context, qualificationOrigin: accountOrigin }, testInfo) => {
  test.skip(process.env.CRYKIT_MANAGED_COMPARISON_QUALIFICATION !== '1' || !process.env.CRYKIT_OLD_MAPPING_WORKER_PATH, 'Requires explicit synthetic candidate and immutable old assets')
  test.setTimeout(180_000)
  const email = await registerWriterAccount(page, 'compare', password)
  await beginSeededAccount(page, app, email, password)
  await publishManagedDestination(page)
  // Both entry pages use this exact origin and BrowserContext, so they share the account IndexedDB
  // Service workers are blocked by the dedicated qualification context; immutable hashed imports stay distinct
  const old = await context.newPage()
  await beginSeededAccount(old, oldApp, email, password, true)
  await mountSeededAccount(old)
  expect((await old.request.get('/api/v1/account')).status()).toBe(200)
  expect(await oldAction(old, 'editor')).toMatchObject({ original: [0, 216], draft: [0, 216] })
  await old.evaluate(() => (window as any).workspaceProof.queueDefinition('Rejected old stale edit'))
  // The candidate remains unmounted during local activation, keeping publication a separate observed boundary
  await beginSeededAccount(page, app, email, password)
  const staged = await page.evaluate(() => (window as any).accountBootstrapProof.stageManagedComparisonFixture())
  expect(staged).toMatchObject({ version: 2, status: 'unmapped-local' })
  const before = await page.evaluate(() => (window as any).accountBootstrapProof.comparisonStorageDigests())
  const selected = await selectedAccountCiphertext(page)
  const oldSchema = await page.evaluate(copyId => (window as any).accountBootstrapProof.qualifyOldIntentSchema('/__accounts-proof/assets/account-graph-BJ7RvXuw.js', 'm', copyId), staged.copyId)
  expect(oldSchema).toMatchObject({ copyId: staged.copyId, candidateAccepted: true, oldAccepted: false, oldV1ControlAccepted: true })
  expect(oldSchema.issues).toContainEqual({ code: 'invalid_value', path: ['version'] })
  const refused = await page.evaluate(input => (window as any).accountBootstrapProof.qualifyOldComparisonWorker(input.path, input.copyId), { path: process.env.CRYKIT_OLD_MAPPING_WORKER_PATH!, copyId: staged.copyId })
  expect(refused).toBe('failed')
  expect(await page.evaluate(() => (window as any).accountBootstrapProof.comparisonStorageDigests())).toEqual(before)
  const stale = await old.evaluate(() => (window as any).workspaceProof.releaseQueued())
  expect(stale).toBe('The managed account changed')
  expect(await page.evaluate(() => (window as any).accountBootstrapProof.comparisonStorageDigests())).toEqual(before)
  const localOriginals = await page.evaluate(() => (window as any).accountBootstrapProof.managedComparisonOriginals())
  expect(localOriginals.originals).toHaveLength(1)
  await old.close()
  const reopened = await context.newPage()
  try {
    await beginSeededAccount(reopened, oldApp, email, password, true)
    expect((await reopened.request.get('/api/v1/account')).status()).toBe(200)
    expect(await oldAction(reopened, 'prepare')).toEqual({ prepared: true })
    const syncWrites: string[] = []
    reopened.on('request', request => {
      const path = new URL(request.url()).pathname
      if (request.method() !== 'GET' && path.startsWith('/api/v1/sync/')) syncWrites.push(path)
    })
    const direct = await captureOldSyncTerminal(() => settleWriter(reopened, true))
    expect(direct).toMatchObject({
      kind: 'refused', failure: { failed: 'ZodError', issues: [{ path: ['version'], code: 'invalid_value' }, { path: [], code: 'unrecognized_keys' }] },
    })
    const phases: string[] = []
    await reopened.exposeFunction('recordOldStartupPhase', (phase: string) => { phases.push(phase) })
    await reopened.addInitScript(() => {
      const record = (window as unknown as { recordOldStartupPhase(phase: string): Promise<void> }).recordOldStartupPhase
      new PerformanceObserver(entries => {
        for (const entry of entries.getEntries()) {
          if (entry.name === 'crykit-workspace-startup') void record((entry as PerformanceMark).detail.phase)
        }
      }).observe({ type: 'mark', buffered: true })
    })
    await reopened.goto(`${oldApp}#/settings/account`)
    const ready = reopened.getByRole('complementary', { name: 'Account sync' })
    const locked = reopened.getByRole('heading', { name: 'Account workspace locked', exact: true })
    await expect(ready).toBeVisible()
    await expect.poll(() => phases).toEqual(expect.arrayContaining(['unlocked', 'admitted-root', 'repository', 'planner-committed']))
    expect(syncWrites).toEqual([])
    await expect(locked).toHaveCount(0)
    expect(await selectedAccountCiphertext(reopened)).toEqual(selected)
    await testInfo.attach('old-comparison-startup', { body: JSON.stringify({ direct, phases, syncWrites }), contentType: 'application/json' })
  } finally { await reopened.close() }
  expect(await page.evaluate(() => (window as any).accountBootstrapProof.comparisonStorageDigests())).toEqual(before)
  expect((await page.evaluate(() => (window as any).accountBootstrapProof.managedComparisonOriginals())).originals).toEqual(localOriginals.originals)
  await testInfo.attach('old-local-qualification', { body: JSON.stringify({ origin: accountOrigin, staged, oldMapping: refused, oldStaleSave: stale, oldSchema }), contentType: 'application/json' })
})

test('publishes managed comparisons and preserves originals on an independent device', async ({ page, browser, qualificationOrigin: accountOrigin }, testInfo) => {
  test.skip(process.env.CRYKIT_MANAGED_COMPARISON_QUALIFICATION !== '1', 'Requires explicit synthetic candidate')
  test.setTimeout(180_000)
  const email = await registerWriterAccount(page, 'compare', password)
  await beginSeededAccount(page, app, email, password)
  const destinationPublication = await publishManagedDestination(page)
  await beginSeededAccount(page, app, email, password)
  const staged = await page.evaluate(() => (window as any).accountBootstrapProof.stageManagedComparisonFixture())
  expect(staged).toMatchObject({ version: 2, status: 'unmapped-local' })
  expect(staged.conflicts).toEqual(expect.arrayContaining(['["progress","play","account"]', '["editor","editor-1"]']))
  expect(staged.progressMappings).toContainEqual({ version: 1, sourceKey: '["progress","play","local"]', destinationKey: '["progress","play","account"]', equivalent: false })
  const localOriginals = await page.evaluate(() => (window as any).accountBootstrapProof.managedComparisonOriginals())
  expect(localOriginals.originals).toHaveLength(1)
  expect(localOriginals.originals[0].state.editorDocuments[0].filename).toBe('incoming.json')
  expect(localOriginals.originals[0].state.planner.localData.playthroughs.play.progress.local.unlocked).toEqual({ state: 'unknown', reason: 'Check later' })
  const sourceEditor = localOriginals.originals[0].state.editorDocuments[0]
  for (const [ref, bytes] of [[sourceEditor.unfinished.text, [66, 0]], [sourceEditor.original, [0, 216]]] as const) {
    expect(localOriginals.originals[0].state.blobs).toContainEqual({ ref, digest: createHash('sha256').update(new Uint8Array(bytes)).digest('hex') })
  }
  // Reopen the staged local account through the product's explicit account choice
  await page.goto(`${app}#/settings/account`)
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await finishAccountSignin(page)
  expect(await page.evaluate(async () => (await fetch('/api/v1/account')).status)).toBe(200)
  try {
    await expect.poll(() => page.evaluate(() => (window as any).workspaceProof.signinMergeAcceptance()), { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ accepted: true })
  } catch (error) {
    await testInfo.attach('sync-failure-fingerprint', { body: JSON.stringify(await page.evaluate(() => (window as any).workspaceProof.comparisonSyncDiagnostic())), contentType: 'application/json' })
    throw error
  }
  const published = await page.evaluate(() => (window as any).workspaceProof.managedComparisonOriginals())
  expect(published.originals).toEqual(localOriginals.originals)
  expect(published.branches.find((entry: any) => entry.key === '["progress","play","account"]').branches.map((branch: any) => branch.value.unlocked)).toEqual([{ state: 'unknown', reason: 'Check later' }, { state: 'known', value: true }])
  expect(published.branches.find((entry: any) => entry.key === '["editor","editor-1"]').branches.map((branch: any) => branch.bytes)).toEqual([[66, 0], [0, 216]])
  const otherContext = await browser.newContext({ baseURL: accountOrigin, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
  try {
    const second = await otherContext.newPage()
    await second.goto(`${app}#/settings/account`)
    await second.getByLabel('Email', { exact: true }).fill(email)
    await second.getByLabel('Password', { exact: true }).fill(password)
    await second.getByRole('button', { name: 'Sign in', exact: true }).click()
    await finishAccountSignin(second)
    await expect.poll(() => second.evaluate(() => (window as any).workspaceProof.signinMergeAcceptance()), { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ accepted: true })
    const downloaded = await second.evaluate(() => (window as any).workspaceProof.managedComparisonOriginals())
    expect(downloaded.originals).toEqual(published.originals)
    expect(downloaded.branches).toEqual(published.branches)
  } finally { await otherContext.close() }
  await testInfo.attach('candidate-publication-qualification', { body: JSON.stringify({ origin: accountOrigin, destinationPublication, staged, exactOriginalsOnSecondDevice: true, exactBranchesOnSecondDevice: true }), contentType: 'application/json' })
})


for (const boundary of OLD_TRANSPORT_BOUNDARIES) test(`preserves managed comparisons when old saved transport resumes ${boundary}`, async ({ page, browser, qualificationOrigin: accountOrigin }, testInfo) => {
  test.skip(process.env.CRYKIT_MANAGED_COMPARISON_QUALIFICATION !== '1', 'Requires explicit synthetic comparison capability')
  test.setTimeout(180_000)
  const email = await registerWriterAccount(page, 'compare', password)
  const compact = process.env.CRYKIT_COMPACT_CATALOG_QUALIFICATION === '1'
  await qualifyFrozenTransport({ page, browser, accountOrigin, email, password, boundary, testInfo }, {
    async stage(candidate) {
      const staged = await candidate.evaluate(compactSource => (window as any).accountBootstrapProof.stageManagedComparisonFixture({ compactSource }), compact)
      expect(staged).toMatchObject({ version: 2, status: 'unmapped-local', sourceVersion: compact ? 3 : 1, comparisonSidecar: { documentId: expect.any(String), revisionId: expect.any(String) } })
      const persisted = await candidate.evaluate(() => (window as any).accountBootstrapProof.catalogPublicationState())
      expect(persisted.outbox).toEqual([expect.objectContaining({ id: staged.copyId, value: expect.objectContaining({ version: 2, copiedComparisons: staged.comparisonSidecar }) })])
    },
    async evidence(candidate) {
      const { archive, ...captured } = await candidate.evaluate(() => (window as any).accountBootstrapProof.managedComparisonOriginals({ archiveProof: true }))
      const bodies = archive.bodies
      await testInfo.attach('comparison-complete-body-roles', { body: JSON.stringify({ bodies, roles: archive.bodyRoles }), contentType: 'application/json' })
      expect(captured.originals).toHaveLength(1)
      expect(captured.originals[0].state.planner.localData.playthroughs.play.progress.local.unlocked).toEqual({ state: 'unknown', reason: 'Check later' })
      const file = captured.originals[0].state.editorDocuments[0]
      expect(captured.originals[0].state.blobs).toContainEqual({ ref: file.original, digest: createHash('sha256').update(new Uint8Array([0, 216])).digest('hex') })
      const progress = captured.branches.find((entry: any) => entry.key === '["progress","play","account"]')
      expect(progress.branches.map((branch: any) => branch.value.unlocked)).toEqual([{ state: 'unknown', reason: 'Check later' }, { state: 'known', value: true }])
      const editor = captured.branches.find((entry: any) => entry.key === '["editor","editor-1"]')
      expect(editor.branches.map((branch: any) => branch.bytes)).toEqual([[66, 0], [0, 216]])
      const metadata = progress.progressIdentity.sourceMetadata
      expect(bodies).toContainEqual({ ref: metadata, digest: metadata.sha256 })
      for (const branch of [...progress.branches, ...editor.branches]) {
        for (const ref of [branch.closure.root, branch.closure.index]) expect(bodies).toContainEqual({ ref, digest: ref.sha256 })
      }
      if (compact) {
        expect(progress.progressIdentity).toMatchObject({ version: 2, sourceFormat: 'compact-v2', catalogBodies: expect.arrayContaining([expect.objectContaining({ source: expect.any(Object), retained: expect.any(Object) })]) })
        expect(archive.members).toEqual(expect.arrayContaining([expect.objectContaining({ format: 'compact-v2' })]))
        expect(archive.catalogs).toHaveLength(1)
        expect(captured.progressCatalogBodies).toEqual(progress.progressIdentity.catalogBodies.map((binding: { source: { sha256: string } }) => ({ binding, digest: binding.source.sha256 })))
        for (const { binding, digest } of captured.progressCatalogBodies) expect(bodies).toContainEqual({ ref: binding.source, digest })
      } else expect(progress.progressIdentity).toMatchObject({ version: 1 })
      return { captured, members: archive.members, metadata: archive.metadata, catalogs: archive.catalogs, publication: { bodies, bodyRoles: archive.bodyRoles } }
    },
    compareDownloaded(producer, downloaded) {
      const { publication: original, ...producerEvidence } = producer
      const { publication: received, ...downloadedEvidence } = downloaded
      expect(downloadedEvidence).toEqual(producerEvidence)
      assertOriginalPublicationDownload(original, received)
    },
    async observeResume(resumed, run, evidence) {
      if (compact) return run()
      const observe = async () => {
        if (testInfo.project.name !== 'desktop') return run()
        const debuggerReadback = await observeFrozenBlobRefusal(resumed, run)
        await testInfo.attach('frozen-comparison-debugger-admission', { body: JSON.stringify(debuggerReadback), contentType: 'application/json' })
        expect(debuggerReadback.failures).toEqual([])
        expect(debuggerReadback.observations).toEqual([{ required: evidence.captured.originals[0].state.editorDocuments[0].original }])
        return debuggerReadback.terminal
      }
      const observed = await observeFrozenBlobLookup(resumed, observe)
      await testInfo.attach('frozen-comparison-blob-admission', { body: JSON.stringify(observed), contentType: 'application/json' })
      expect(observed.overflow).toBe(false)
      expect(observed.observations).toHaveLength(1)
      const [{ required, cached }] = observed.observations
      expect(required).toEqual(evidence.captured.originals[0].state.editorDocuments[0].original)
      expect(evidence.publication.bodies).toContainEqual({ ref: required, digest: required.sha256 })
      expect(cached).toBeUndefined()
      return observed.terminal
    },
    terminal(terminal) {
      if (compact) { assertOldCompactAdmissionRefusal(terminal); return }
      // The frozen comparison-only read reaches its native blob-reference guard on this published V1 closure
      expect(terminal).toMatchObject({ kind: 'refused', failure: {
        failed: 'Error', message: 'Missing or contradictory blob reference',
        frames: expect.arrayContaining(['documents-DzQczqFp.js', 'snapshot-DPL1MswI.js']),
      } })
    },
  })
})
