import type { CommitReceipt, CommitRequest } from '../../src/account/protocol'
import type { AccountIntentRecord, CipherRef } from '../../src/persistence/account-database'
import type { WorkspaceBlobRef } from '../../src/workspace/documents'
import { OldSyncRefusal } from './catalog-writer-terminal'
import type { Page } from './test-fixture'

export const WRITER_PROOF = '/__accounts-proof/account-workspace.html'
export const FROZEN_WRITER_PROOF = '/__accounts-proof/old-account-workspace.html'

// These immutable asset aliases are bound to the retained proof manifest
export async function oldAction(page: Page, action: 'prepare' | 'save' | 'sync' | 'export' | 'digests' | 'editor') {
  return page.evaluate(async action => {
    if (!(window as any).oldCatalogFetchObserved) {
      const original = window.fetch.bind(window)
      window.fetch = async (...args) => {
        const response = await original(...args)
        if (response.url.endsWith('/api/v1/sync/commits')) (window as any).oldCatalogCommitResponse = { status: response.status, body: await response.clone().json() }
        return response
      }
      ;(window as any).oldCatalogFetchObserved = true
    }
    const load = (name: string) => import(/* @vite-ignore */ `/__accounts-proof/assets/${name}`)
    const profile = await load('profile-CFNkEXtD.js'), token = profile.o()
    const { t: Database } = await load('account-database-yErrwvoT.js')
    const database = new Database(token.accountId)
    try {
      if (action === 'sync') return await (await load('pull-Dw9BPiKE.js')).u(token, profile.p(token))
      if (action === 'digests') {
        await database.open()
        return { version: database.backendDB().version, tables: Object.fromEntries(await Promise.all(database.tables.map(async (table: any) => {
          const bytes = new TextEncoder().encode(JSON.stringify(await table.toArray(), (_key, value) => value instanceof Uint8Array ? Array.from(value) : value))
          return [table.name, Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')]
        }))) }
      }
      if (action === 'save') {
        const queued = (window as any).oldCatalogQueued
        await queued.repository.save(queued.loaded.localData, queued.loaded.revision)
        return { saved: true }
      }
      const { openAccountManagedRepository } = await load('account-managed-repository-CKK6oBee.js')
      const repository = await openAccountManagedRepository(database, token, await database.profileMeta.get('active'))
      if (action === 'editor') {
        const state = await repository.readWorkspace(), file = state.editorDocuments.find((file: any) => file.id === 'editor-1')
        if (!file) throw new Error('Missing shared synthetic native document')
        const bytes = async (ref: any) => {
          if (ref.byteLength > 1024) throw new Error('Unexpected synthetic editor body size')
          const body = state.blobs.find((body: any) => body.ref.documentId === ref.documentId && body.ref.revisionId === ref.revisionId)
          if (!body) throw new Error('Missing shared synthetic original')
          const output: number[] = []
          for await (const chunk of body.content.open()) output.push(...chunk)
          return output
        }
        return { file, original: await bytes(file.original), draft: await bytes(file.unfinished.text) }
      }
      if (action === 'prepare') { (window as any).oldCatalogQueued = { repository, loaded: await repository.load(), database }; return { prepared: true } }
      const snapshot = await (await load('snapshot-DPL1MswI.js')).i(repository)
      await (await load('snapshot-DPL1MswI.js')).a(snapshot)
      return { exported: true }
    } catch (error) {
      const value = error as { code?: string; name?: string; issues?: { path: unknown; code: string }[] }
      const frames = error instanceof Error ? [...(error.stack ?? '').matchAll(/\/__accounts-proof\/assets\/([\w.-]+\.js)/g)].slice(0, 8).map(match => match[1]) : []
      return { failed: value.code ?? value.name ?? 'unknown', message: error instanceof Error ? error.message.slice(0, 500) : undefined, cachedCommitResponse: (window as any).oldCatalogCommitResponse, issues: value.issues?.map(issue => ({ path: issue.path, code: issue.code })), frames }
    } finally { if (action !== 'prepare') database.close() }
  }, action)
}
export async function registerWriterAccount(page: Page, prefix: string, password: string) {
  await page.goto('/__accounts-proof/')
  await page.waitForFunction(() => !!(window as any).accountAuth)
  const username = `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`, email = `${username}@example.org`
  await page.evaluate(input => (window as any).accountAuth.registerAccount(input), { email, username, password, remember: false })
  await page.request.post('/__accounts/jobs')
  const emails = await (await page.request.get('/__accounts/emails')).json()
  await page.evaluate(capability => fetch('/api/v1/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capability }) }), emails.find((value: { recipient: string }) => value.recipient === email).capability)
  return email
}
export async function settleWriter(page: Page, old = false) {
  const progress = new Map<string, number>()
  for (let step = 0; step < 200; step++) {
    const result = old ? await oldAction(page, 'sync') : await page.evaluate(() => (window as any).accountBootstrapProof.syncCatalogOnce())
    // The frozen service advances bounded certificate work through retriable 503 responses
    const continuation = result.cachedCommitResponse?.body?.error?.continuation
    if (result.failed === 'SERVICE_UNAVAILABLE' && continuation && continuation.processed > (progress.get(continuation.workId) ?? 0)) { progress.set(continuation.workId, continuation.processed); continue }
    if (result.failed) throw new OldSyncRefusal(result)
    if (!result.moreWork) return result
  }
  throw new Error('Synthetic publication exceeded its bounded iteration count')
}

interface SavedCommand {
  readonly id: string
  readonly request: CommitRequest
  readonly bytes: string
  readonly uploads: readonly { uploadId: string; bytes: string; nextChunk: number; ready: boolean }[]
  readonly receipt?: CommitReceipt
}

interface SavedPublication {
  readonly accountId: string
  readonly operation: {
    readonly finalMutationId: string
    readonly offset: number
    readonly accepted: boolean
    readonly bulk: boolean
    readonly conflicted?: boolean
    readonly intentId?: string
    readonly intentRef?: { documentId: string; revisionId: string }
  }
  readonly mapping: { readonly accountId: string; readonly original: AccountIntentRecord; readonly mappedIntent: CipherRef; readonly intent: { operationId: string; after: CipherRef; sequence: number } }
  readonly active: SavedCommand
  readonly final: SavedCommand
  readonly observed?: SavedCommand
}

export async function savedFrozenPublication(page: Page, observedMutationId?: string): Promise<SavedPublication> {
  return page.evaluate(async observedMutationId => {
    const load = (name: string) => import(/* @vite-ignore */ `/__accounts-proof/assets/${name}`)
    const profile = await load('profile-CFNkEXtD.js'), token = profile.o()
    const { t: Database } = await load('account-database-yErrwvoT.js')
    const { openAccountJson } = await load('account-cache-B01qsbY4.js')
    const { f: mappingReceiptSchema } = await load('account-graph-BJ7RvXuw.js')
    const { c: requestSchema, s: receiptSchema, o: continuationSchema, U: uploadSchema } = await load('protocol-Def7EIlP.js')
    const { rr: object, Mn: literal, ir: string, Jt: boolean, Gn: number, Wt: array } = await load('zod-B8Aut0rV.js')
    const { f: pageSchema } = await load('publication-CoTtxYiQ.js'), { o: readPages } = await load('projection-CWajHBzB.js')
    const database = new Database(token.accountId)
    // The encrypted old journal's schemas are private exports, so use the same old validators and exact stored fields
    const ref = object({ documentId: string(), revisionId: string() })
    const offset = number().int().nonnegative()
    const operationSchema = object({
      version: literal(1), kind: literal('publication-operation'), intentId: string().optional(), intentRef: ref.optional(),
      commands: ref, bindings: ref, offset, finalMutationId: string(), accepted: boolean(), bulk: boolean(),
      lineageId: string().optional(), newLineageId: string(), target: ref.optional(), conflicted: boolean().optional(),
      readinessOffset: offset.default(0), revivalMutationId: string().optional(),
    })
    const commandSchema = object({
      version: literal(1), kind: literal('transport-command'), request: string(),
      uploads: array(object({ start: string(), payloadId: string(), nextChunk: offset, ready: boolean() })),
      receipt: receiptSchema.optional(), continuation: continuationSchema.optional(),
    })
    try {
      const operationRow = await database.syncState.get('publication')
      if (!operationRow) throw new Error('Missing frozen publication')
      const operation = await openAccountJson(database, token, operationRow.ref, operationSchema)
      const pages = pageSchema(object({ mutationId: string(), ref }), 'local-command-index')
      const index = await readPages(database, token, operation.commands, pages, (entry: { ref: unknown }) => [entry.ref])
      const command = async (id: string) => {
        const row = await database.syncState.get(`command:${id}`)
        if (!row) throw new Error('Missing saved frozen transport command')
        const value = await openAccountJson(database, token, row.ref, commandSchema)
        const request = requestSchema.parse(JSON.parse(value.request))
        if (request.mutationId !== id) throw new Error('Saved frozen command has a different mutation ID')
        return { id, request, bytes: value.request, receipt: value.receipt, uploads: value.uploads.map((upload: { start: string; nextChunk: number; ready: boolean }) => ({
          uploadId: uploadSchema.parse(JSON.parse(upload.start)).uploadId, bytes: upload.start, nextChunk: upload.nextChunk, ready: upload.ready,
        })) }
      }
      // Acceptance advances the offset past the last index entry while retaining the final receipt
      const activeId = operation.revivalMutationId ?? index[operation.offset]?.mutationId ?? (operation.accepted ? operation.finalMutationId : undefined)
      if (!activeId) throw new Error('Missing active frozen command index entry')
      const mappingRow = await database.syncState.get(`incremental-mapping:${operation.intentId}`)
      if (!mappingRow) throw new Error('Missing frozen mapping receipt for the saved intent')
      const mapping = await openAccountJson(database, token, mappingRow.ref, mappingReceiptSchema)
      return { accountId: token.accountId, operation, mapping, active: await command(activeId), final: await command(operation.finalMutationId), ...(observedMutationId ? { observed: await command(observedMutationId) } : {}) }
    } finally { database.close() }
  }, observedMutationId)
}

const frozenBlobValidator = '/__accounts-proof/assets/documents-DzQczqFp.js'

export async function observeFrozenBlobRefusal<T>(page: Page, run: () => Promise<T>) {
  const session = await page.context().newCDPSession(page)
  const observations: { required: WorkspaceBlobRef; cached?: WorkspaceBlobRef }[] = []
  const failures: string[] = []
  try {
    await session.send('Debugger.enable')
    // These offsets and names belong to the hash-pinned asset's blob-reference guard
    const point = await session.send('Debugger.setBreakpointByUrl', { urlRegex: frozenBlobValidator.replaceAll('.', '\\.'), lineNumber: 1, columnNumber: 45878 })
    if (point.locations.length !== 1) throw new Error('The immutable blob validator breakpoint did not resolve exactly once')
    session.on('Debugger.paused', event => {
      void (async () => {
        try {
          if (!event.hitBreakpoints?.includes(point.breakpointId)) throw new Error('Unexpected debugger pause')
          const { result, exceptionDetails } = await session.send('Debugger.evaluateOnCallFrame', {
            callFrameId: event.callFrames[0].callFrameId, expression: '({ required: e, cached: r.get(Ze(e)) })', returnByValue: true,
          })
          if (exceptionDetails || !result.value?.required || observations.length) throw new Error('Unexpected frozen reference observation')
          observations.push(result.value)
        } catch (error) { failures.push(String(error)) }
        finally { await session.send('Debugger.resume') }
      })().catch(error => failures.push(String(error)))
    })
    const terminal = await run()
    return { terminal, observations, failures }
  } finally { await session.detach() }
}

// Observe the two native JSON.stringify operands at the exact old reference guard
// The left operand is the frozen map lookup's return, including undefined when no entry exists
export async function observeFrozenBlobLookup<T>(page: Page, run: () => Promise<T>) {
  await page.evaluate(() => {
    const original = JSON.stringify
    type Reference = { documentId: string; revisionId: string; byteLength: number; sha256: string; encoding: string }
    const observations: { required: Reference; cached?: Reference; positions: [number, number] }[] = []
    let left: { value?: Reference; encoded?: string; column: number } | undefined
    let overflow = false
    const observed: typeof JSON.stringify = function (this: unknown, value, replacer?, space?) {
      const encoded = Reflect.apply(original, this, arguments)
      if (value !== undefined && (!value || typeof value !== 'object' || !Object.hasOwn(value, 'sha256') || !Object.hasOwn(value, 'revisionId'))) return encoded
      // Match the first application frame only. Both call-site ranges are pinned to this retained asset
      const frame = (new Error().stack ?? '').split('\n').find(line => /\/assets\/[^/]+\.js:\d+:\d+/.test(line))
      const location = frame?.match(/\/__accounts-proof\/assets\/documents-DzQczqFp\.js:2:(\d+)/)
      const column = Number(location?.[1])
      if (column >= 45830 && column < 45858) left = { value, encoded, column }
      else if (column >= 45861 && column < 45880 && left) {
        if (left.encoded !== encoded) {
          if (observations.length >= 1) overflow = true
          else observations.push({ required: value, cached: left.value, positions: [left.column, column] })
        }
        left = undefined
      }
      return encoded
    }
    JSON.stringify = observed
    Object.assign(window, { finishFrozenBlobLookup: () => {
      JSON.stringify = original
      Reflect.deleteProperty(window, 'finishFrozenBlobLookup')
      return { observations, overflow }
    } })
  })
  let terminal: T
  let readback: { observations: { required: WorkspaceBlobRef; cached?: WorkspaceBlobRef; positions: [number, number] }[]; overflow: boolean }
  try { terminal = await run() }
  finally {
    readback = await page.evaluate(() => (window as unknown as { finishFrozenBlobLookup(): typeof readback }).finishFrozenBlobLookup())
  }
  return { terminal, ...readback }
}
