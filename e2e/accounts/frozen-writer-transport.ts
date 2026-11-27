import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { Browser, Request, Route, TestInfo } from '@playwright/test'
import type { CommitReceipt, CommitRequest } from '../../src/account/protocol'
import { captureOldSyncTerminal, type OldSyncTerminal } from './catalog-writer-terminal'
import { FROZEN_WRITER_PROOF, oldAction, savedFrozenPublication, settleWriter, WRITER_PROOF } from './frozen-writer-client'
import { beginSeededAccount, ACCOUNT_PREPARATION_TIMEOUT_MS } from './signin-helpers'
import { accountTableDigests, mergeInstallationBoundary, selectedAccountCiphertext } from './signin-qualification-storage'
import { expect, type Page } from './test-fixture'

export const OLD_TRANSPORT_BOUNDARIES = ['before upload', 'before commit', 'after lost acknowledgment'] as const
type Boundary = typeof OLD_TRANSPORT_BOUNDARIES[number]
const syncRoute = '**/api/v1/sync/**'
const commitPath = '/api/v1/sync/commits'
const uploadPath = '/api/v1/sync/uploads'

interface RoutedWrite {
  path: string
  bytes: Buffer
  mutation?: CommitRequest
  uploadId?: string
}

function routedWrite(request: Request): RoutedWrite | undefined {
  if (request.method() !== 'POST') return
  const path = new URL(request.url()).pathname
  if (path === commitPath) {
    const mutation: CommitRequest = request.postDataJSON()
    return { path, bytes: request.postDataBuffer()!, mutation }
  }
  if (path === uploadPath) return { path, bytes: request.postDataBuffer()!, uploadId: request.postDataJSON().uploadId }
}

function byteIdentity(bytes: string | Buffer) {
  return { sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: Buffer.byteLength(bytes) }
}

interface TransportProof {
  page: Page
  browser: Browser
  accountOrigin: string
  email: string
  password: string
  boundary: Boundary
  live?: true
  testInfo: TestInfo
}

interface CandidateProof<Evidence> {
  stage(page: Page): Promise<void>
  evidence(page: Page): Promise<Evidence>
  observeResume?(page: Page, run: () => Promise<OldSyncTerminal>, evidence: Evidence): Promise<OldSyncTerminal>
  terminal(terminal: OldSyncTerminal): void
  compareDownloaded?(producer: Evidence, downloaded: Evidence): void
}

async function candidateAuthority(page: Page) {
  const accepted = await page.evaluate(() => (window as any).accountBootstrapProof.signinMergeAcceptance())
  expect(accepted).toMatchObject({ accepted: true, pending: 0, hasMore: false })
  expect(accepted.localEpoch).toBe(accepted.serviceEpoch)
  const storage = await page.evaluate(() => (window as any).accountBootstrapProof.catalogPublicationState())
  expect(storage).toMatchObject({ outbox: [] })
  expect(storage.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'projection' }),
    expect.objectContaining({ id: 'remote', value: expect.objectContaining({ projectionPending: false, publicationEpoch: accepted.serviceEpoch }) }),
  ]))
  expect(storage.rows.some((row: { id: string }) => row.id === 'publication')).toBe(false)
  return { accepted, storage }
}

export async function qualifyFrozenTransport<Evidence>({ page, browser, accountOrigin, email, password, boundary, live, testInfo }: TransportProof, candidateProof: CandidateProof<Evidence>) {
  const lost = boundary === 'after lost acknowledgment', context = page.context()
  const newDevice = () => browser.newContext({ baseURL: accountOrigin, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
  // The shared destination uses only the old supported workspace format and has a pinned native body
  await beginSeededAccount(page, WRITER_PROOF, email, password)
  await page.evaluate(() => (window as any).accountBootstrapProof.seedManagedComparisonDestination())
  await beginSeededAccount(page, FROZEN_WRITER_PROOF, email, password)
  await settleWriter(page, true)
  const oldEditor = await oldAction(page, 'editor')
  expect(oldEditor).toMatchObject({ file: { id: 'editor-1' }, original: [0, 216], draft: [0, 216] })
  const next = await newDevice()
  try {
    const candidate = await next.newPage()
    const initialize = async (device: Page) => {
      await beginSeededAccount(device, WRITER_PROOF, email, password)
      await device.evaluate(() => (window as any).accountBootstrapProof.initializeCatalogDevice())
      await settleWriter(device)
    }
    await initialize(candidate)
    const baseline = await candidateAuthority(candidate)
    expect(baseline.accepted.serviceEpoch).toBeGreaterThan(0)
    expect(await oldAction(page, 'prepare')).toEqual({ prepared: true })
    expect(await oldAction(page, 'save')).toEqual({ saved: true })
    const oldSelected = await selectedAccountCiphertext(page)
    const oldIntent = (await mergeInstallationBoundary(page)).protected.outbox
    expect(oldIntent).toEqual([expect.objectContaining({ status: 'unmapped-local' })])

    let held: RoutedWrite | undefined, dropped: CommitReceipt | undefined
    let heldPath: string | undefined, liveObserver: ((route: Route) => Promise<void>) | undefined
    let aborting = false, forwardedOriginal = false
    const releasedObserver = () => liveObserver
    let abortHeld!: () => void
    const gate = new Promise<void>(resolve => { abortHeld = resolve })
    const initialHeadStatuses: number[] = []
    const initialWrites: RoutedWrite[] = []
    const initialRoute = async (route: Route) => {
      const request = route.request(), write = routedWrite(request)
      if (aborting) { await route.abort('failed'); return }
      if (liveObserver) { await liveObserver(route); return }
      if ((boundary === 'before upload' && request.method() === 'POST') || (boundary === 'before commit' && write?.mutation?.heads.length)) {
        const isOriginal = !heldPath
        if (isOriginal) { heldPath = new URL(request.url()).pathname; held = write }
        await gate
        const forward = releasedObserver()
        if (forward && !aborting) {
          if (isOriginal) forwardedOriginal = true
          await forward(route)
        } else await route.abort('failed')
        return
      }
      if (write) initialWrites.push(write)
      if (!write?.mutation?.heads.length) { await route.continue(); return }
      const response = await route.fetch()
      initialHeadStatuses.push(response.status())
      if (response.status() === 200) {
        // The service accepts exactly the intercepted bytes. Withhold only delivery to the old page
        dropped = await response.json()
        held = write
        heldPath = write.path
        await route.abort('failed')
      } else await route.fulfill({ response })
    }
    await page.route(syncRoute, initialRoute)
    const pending = captureOldSyncTerminal(() => settleWriter(page, true))
    let saved!: Awaited<ReturnType<typeof savedFrozenPublication>>, first!: OldSyncTerminal
    let initialFailed = false
    try {
      await expect.poll(() => heldPath, { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toBe(boundary === 'before upload' ? uploadPath : commitPath)
      if (boundary === 'before upload') expect(initialWrites).toHaveLength(0)
      if (!lost) expect(initialHeadStatuses).toEqual([])
      saved = await savedFrozenPublication(page)
      expect(oldIntent).toEqual([saved.mapping.original])
      expect(saved.mapping).toMatchObject({
        accountId: saved.accountId, intent: { operationId: saved.mapping.original.id, after: oldSelected.fence.head, sequence: oldSelected.fence.headRevision },
      })
      expect(saved.operation).toMatchObject({ accepted: false, intentId: saved.mapping.original.id, intentRef: saved.mapping.mappedIntent })
      expect(saved.final.receipt).toBeUndefined()
      expect(saved.final.request.heads.length).toBeGreaterThan(0)
      expect(saved.final.request.expected.map(({ documentId }) => documentId)).toEqual(saved.final.request.heads.map(({ documentId }) => documentId))
      expect(saved.final.request.expected.some(({ revisionId }) => revisionId !== null)).toBe(true)
      expect(saved.final.request.expectedPublicationEpoch).toBe(saved.operation.bulk ? baseline.accepted.serviceEpoch : undefined)
      if (held!.uploadId) {
        const declaration = saved.active.uploads.find(upload => upload.uploadId === held!.uploadId)
        expect(declaration).toMatchObject({ nextChunk: 0, ready: false })
        expect(held!.bytes.equals(Buffer.from(declaration!.bytes))).toBe(true)
      } else {
        expect(held!.mutation).toEqual(saved.final.request)
        expect(held!.bytes.equals(Buffer.from(saved.final.bytes))).toBe(true)
      }
      if (!live) {
        aborting = true
        abortHeld()
        first = await pending
        await testInfo.attach('frozen-first-transport-terminal', { body: JSON.stringify({ boundary, first, dropped }), contentType: 'application/json' })
        expect(first).toMatchObject({ kind: 'refused', failure: { failed: 'TypeError' } })
        expect(await selectedAccountCiphertext(page)).toEqual(oldSelected)
        expect(await oldAction(page, 'editor')).toEqual(oldEditor)
        if (lost) {
          expect(initialHeadStatuses.filter(status => status === 200)).toEqual([200])
          expect(dropped).toMatchObject({ version: 1, mutationId: saved.final.id, heads: saved.final.request.heads, publicationEpoch: baseline.accepted.serviceEpoch + 1 })
          await settleWriter(candidate)
          const adopted = await candidateAuthority(candidate)
          expect(adopted.accepted).toMatchObject({ serviceEpoch: dropped!.publicationEpoch, serviceWatermark: dropped!.sequence })
        }
        expect((await savedFrozenPublication(page)).final).toEqual(saved.final)
        await page.unrouteAll({ behavior: 'wait' })
        await page.close()
      }

      await candidateProof.stage(candidate)
      await settleWriter(candidate)
      const published = await candidateAuthority(candidate)
      expect(published.accepted.serviceEpoch).toBeGreaterThan(dropped?.publicationEpoch ?? baseline.accepted.serviceEpoch)
      const candidateEvidence = await candidateProof.evidence(candidate)
      const candidateTables = await accountTableDigests(candidate)
      const candidateSelected = await selectedAccountCiphertext(candidate)

      const resumed = live ? page : await context.newPage()
      try {
        if (!live) {
          await beginSeededAccount(resumed, FROZEN_WRITER_PROOF, email, password)
          expect((await resumed.request.get('/api/v1/account')).status()).toBe(200)
        }
        const carried = await savedFrozenPublication(resumed)
        expect(carried).toEqual(saved)
        expect(await selectedAccountCiphertext(resumed)).toEqual(oldSelected)
        expect(await oldAction(resumed, 'editor')).toEqual(oldEditor)
        const resumedWrites: RoutedWrite[] = [], commitStatuses: { status: number; mutationId: string; code?: string }[] = []
        const lookups: { mutationId: string; status: number; body: unknown }[] = []
        const registrations: { mutationId: string; bytes: Buffer; status: number; receipt?: CommitReceipt }[] = []
        const receiptPaths = new Map([saved.active.id, saved.final.id].map(id => [`/api/v1/sync/mutations/${id}`, id]))
        const resumedRoute = async (route: Route) => {
          const request = route.request(), write = routedWrite(request)
          if (write) resumedWrites.push(write)
          const path = new URL(request.url()).pathname
          const receiptId = request.method() === 'GET' ? receiptPaths.get(path) : undefined
          if (!receiptId && !write?.mutation) { await route.continue(); return }
          const response = await route.fetch(), body = await response.json()
          if (receiptId) lookups.push({ mutationId: receiptId, status: response.status(), body })
          if (write?.mutation?.heads.length) commitStatuses.push({ status: response.status(), mutationId: write.mutation.mutationId, code: body.error?.code })
          else if (write?.mutation) registrations.push({ mutationId: write.mutation.mutationId, bytes: write.bytes, status: response.status(), ...(response.ok() ? { receipt: body } : {}) })
          await route.fulfill({ response })
        }
        if (live) {
          expect(initialHeadStatuses).toEqual([])
          if (boundary === 'before upload') expect(initialWrites).toHaveLength(0)
          // Releasing this gate forwards the very request still owned by the original old page
          liveObserver = resumedRoute
          abortHeld()
        } else await resumed.route(syncRoute, resumedRoute)
        const run = () => live ? pending : captureOldSyncTerminal(() => settleWriter(resumed, true))
        const terminal = candidateProof.observeResume ? await candidateProof.observeResume(resumed, run, candidateEvidence) : await run()
        if (!live) await resumed.unroute(syncRoute, resumedRoute)
        expect(forwardedOriginal).toBe(live === true)
        await testInfo.attach('frozen-saved-transport-wire', { body: JSON.stringify({
          boundary, delivery: live ? 'live' : 'restart', forwardedOriginal, first, terminal, savedOffset: saved.operation.offset,
          activeRequest: { id: saved.active.id, ...byteIdentity(saved.active.bytes) },
          finalRequest: { id: saved.final.id, ...byteIdentity(saved.final.bytes), expected: saved.final.request.expected, expectedPublicationEpoch: saved.final.request.expectedPublicationEpoch },
          held: { path: held!.path, uploadId: held!.uploadId, ...byteIdentity(held!.bytes) },
          initialHeadStatuses, dropped, lookups, commitStatuses,
          registrations: registrations.map(({ bytes, ...registration }) => ({ ...registration, ...byteIdentity(bytes) })),
          resumedWrites: resumedWrites.map(write => ({ path: write.path, uploadId: write.uploadId, mutationId: write.mutation?.mutationId, ...byteIdentity(write.bytes) })),
        }), contentType: 'application/json' })
        const final = await savedFrozenPublication(resumed, boundary === 'before upload' ? saved.active.id : undefined)
        expect(final.final.bytes).toBe(saved.final.bytes)
        expect(final.operation.intentRef).toEqual(saved.operation.intentRef)
        if (lost) {
          expect(lookups).toEqual([{ mutationId: saved.final.id, status: 200, body: dropped }])
          expect(commitStatuses).toEqual([])
          expect(final.final.receipt).toEqual(dropped)
          expect(final.operation.accepted).toBe(true)
        } else {
          if (!live) for (const mutationId of new Set([saved.active.id, saved.final.id])) expect(lookups).toContainEqual({ mutationId, status: 200, body: { unknown: true } })
          expect(commitStatuses.at(-1)).toEqual({ status: 409, mutationId: saved.final.id, code: 'HEAD_CONFLICT' })
          const commits = resumedWrites.filter(write => write.mutation?.heads.length)
          expect(commits.length).toBeGreaterThan(0)
          for (const write of commits) expect(write.bytes.equals(Buffer.from(saved.final.bytes))).toBe(true)
          if (held!.uploadId) expect(resumedWrites.some(write => write.uploadId === held!.uploadId && write.bytes.equals(held!.bytes))).toBe(true)
          expect(final.final.receipt).toBeUndefined()
          expect(final.operation.conflicted).toBe(true)
        }
        candidateProof.terminal(terminal)
        expect(await selectedAccountCiphertext(resumed)).toEqual(oldSelected)
        expect(await oldAction(resumed, 'editor')).toEqual(oldEditor)
        // Transport may replace mapped receipts and download ciphertext. The same intent must remain recoverable
        const resumedIntent = (await mergeInstallationBoundary(resumed)).protected.outbox
        expect(resumedIntent).toEqual([expect.objectContaining({ id: saved.operation.intentId, ref: saved.operation.intentRef })])
        // Staging receipts can advance the service's sequence while leaving the published heads and epoch fixed
        let serviceWatermark = published.accepted.serviceWatermark
        if (boundary === 'before upload') {
          expect(saved.active.request.heads).toEqual([])
          expect(saved.active.request.revisions.length).toBeGreaterThan(0)
          expect(saved.active.receipt).toBeUndefined()
          expect(saved.active.id).not.toBe(saved.final.id)
          expect(registrations.length).toBeGreaterThan(0)
          for (const registration of registrations) {
            expect(registration.mutationId).toBe(saved.active.id)
            expect(registration.bytes.equals(Buffer.from(saved.active.bytes))).toBe(true)
          }
          expect(registrations.filter(registration => registration.receipt).length).toBe(1)
          const accepted = registrations.find(registration => registration.receipt)!
          expect(accepted).toMatchObject({ status: 200, receipt: {
            version: 1, mutationId: saved.active.id, heads: [], publicationEpoch: published.accepted.serviceEpoch, sequence: serviceWatermark + 1,
          } })
          expect(final.observed).toMatchObject({ id: saved.active.id, receipt: accepted.receipt })
          expect(final.observed!.bytes).toBe(saved.active.bytes)
          serviceWatermark = accepted.receipt!.sequence
        } else expect(registrations).toHaveLength(0)
        const serviceAfterOld = await candidate.evaluate(() => (window as any).accountBootstrapProof.signinMergeAcceptance())
        expect(serviceAfterOld).toEqual({ ...published.accepted, serviceWatermark, accepted: serviceWatermark === published.accepted.localWatermark })
        expect(await candidate.evaluate(() => (window as any).accountBootstrapProof.catalogPublicationState())).toEqual(published.storage)
        expect(await accountTableDigests(candidate)).toEqual(candidateTables)
        expect(await selectedAccountCiphertext(candidate)).toEqual(candidateSelected)
        assert.deepEqual(await candidateProof.evidence(candidate), candidateEvidence, 'Candidate originals changed after old resumption')
        const third = await newDevice()
        try {
          const downloaded = await third.newPage()
          await initialize(downloaded)
          await expect.poll(async () => {
            await settleWriter(downloaded)
            return downloaded.evaluate(() => (window as any).accountBootstrapProof.signinMergeAcceptance())
          }, { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toEqual({ ...published.accepted, localWatermark: serviceWatermark, serviceWatermark })
          expect((await candidateAuthority(downloaded)).accepted.serviceEpoch).toBe(published.accepted.serviceEpoch)
          const downloadedEvidence = await candidateProof.evidence(downloaded)
          if (candidateProof.compareDownloaded) candidateProof.compareDownloaded(candidateEvidence, downloadedEvidence)
          else assert.deepEqual(downloadedEvidence, candidateEvidence, 'Fresh device originals differ from the accepted candidate')
        } finally { await third.close() }
        await testInfo.attach('frozen-saved-transport-storage', { body: JSON.stringify({
          origin: accountOrigin, oldFence: oldSelected.fence, oldEditor, mapping: final.mapping, operation: final.operation, retainedIntent: resumedIntent,
          accepted: published.accepted, serviceAfterOld, candidateFence: candidateSelected.fence, candidateEvidence,
        }), contentType: 'application/json' })
      } finally { if (!live) await resumed.close() }
    } catch (error) {
      initialFailed = true
      throw error
    } finally {
      aborting = true
      abortHeld()
      try {
        if (!page.isClosed()) {
          if (initialFailed) await page.close()
          else {
            await pending
            await page.unrouteAll({ behavior: 'wait' })
            await page.close()
          }
        }
        await pending
      } catch (error) {
        if (!initialFailed) throw error
        await testInfo.attach('frozen-transport-cleanup-error', { body: String(error), contentType: 'text/plain' })
      }
    }
  } finally { await next.close() }
}
