import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import { CURRENT_CATALOG } from '../catalog/bundled'
import { checkpointContentDigest } from '../domain/checkpoint-identity'
import type { CatalogSnapshot } from '../domain/types'
import { sourcePayloadContent } from '../domain/source-payload'
import { SYNTHETIC_RETAINED_CATALOG } from '../domain/retained-catalog.test-helpers'
import { captureWorkspaceDocument, privateRecordKey, type WorkspaceDocument } from './documents'
import { hashBlob } from './blobs'
import { decodeWorkspaceDocument, hydrateStoredWorkspaceDocument, matchesWorkspaceDocumentDigest, sameSharedVanillaCatalog, storedWorkspaceDocumentSource, workspaceDocumentSource } from './document-codec'

const capability = vi.hoisted(() => ({ enabled: true }))
vi.mock('./shared-vanilla-catalog', async importOriginal => ({
  ...await importOriginal<typeof import('./shared-vanilla-catalog')>(),
  sharedVanillaCatalogWritesEnabled: () => capability.enabled,
}))

const currentKey = privateRecordKey('catalog', CURRENT_CATALOG.id, CURRENT_CATALOG.revisionId)
const wrongRevisionKey = privateRecordKey('catalog', CURRENT_CATALOG.id, CURRENT_CATALOG.revisionId === 'v1' ? 'v2' : 'v1')
const current = () => captureWorkspaceDocument('catalog', currentKey, CURRENT_CATALOG)
const pin = (catalog: { id: string; revisionId: string; checksum: string }): WorkspaceDocument['value'] => ({
  version: 1, kind: 'shared-vanilla-catalog-reference', catalogId: catalog.id,
  catalogRevisionId: catalog.revisionId, checksum: catalog.checksum,
})

afterEach(() => { capability.enabled = true; vi.unstubAllGlobals() })

it('stores only an exact packaged pin while portable frames and user sources retain complete bodies', async () => {
  const saved = storedWorkspaceDocumentSource(current())
  expect(saved.byteLength).toBeLessThan(512)
  const raw = await decodeWorkspaceDocument(saved)
  expect(raw.value).toEqual(pin(CURRENT_CATALOG))
  expect((await hydrateStoredWorkspaceDocument(raw)).value).toBe(CURRENT_CATALOG)
  const portable = await decodeWorkspaceDocument(workspaceDocumentSource(current()))
  expect(portable.value).toMatchObject({ kind: 'compressed-catalog-snapshot' })
  expect((await hydrateStoredWorkspaceDocument(portable)).value).toEqual(CURRENT_CATALOG)
  const imported = captureWorkspaceDocument('catalog', privateRecordKey('catalog', SYNTHETIC_RETAINED_CATALOG.id, SYNTHETIC_RETAINED_CATALOG.revisionId), SYNTHETIC_RETAINED_CATALOG)
  expect((await decodeWorkspaceDocument(storedWorkspaceDocumentSource(imported))).value).toMatchObject({ kind: 'compressed-catalog-snapshot' })
  expect(sameSharedVanillaCatalog(current(), imported)).toBe(false)
})

it('reads an exact reference when authoring is off and rejects a wrong key, checksum, or extra field', async () => {
  capability.enabled = false
  const raw: WorkspaceDocument = { ...current(), value: pin(CURRENT_CATALOG) }
  expect((await decodeWorkspaceDocument(storedWorkspaceDocumentSource(current()))).value).toMatchObject({ kind: 'compressed-catalog-snapshot' })
  expect(sameSharedVanillaCatalog(current(), await hydrateStoredWorkspaceDocument(raw))).toBe(true)
  await expect(hydrateStoredWorkspaceDocument({ ...raw, key: wrongRevisionKey })).rejects.toThrow(/identity/i)
  await expect(hydrateStoredWorkspaceDocument({ ...raw, value: pin({ ...CURRENT_CATALOG, checksum: 'builtin:sha256:' + 'a'.repeat(64) }) })).rejects.toThrow(/checksum/i)
  await expect(hydrateStoredWorkspaceDocument({ ...raw, value: { ...raw.value as object, pages: [] } })).rejects.toThrow()
})

it('corroborates the exact stored pin digest from a portable capture while writing is disabled', async () => {
  const compactDigest = await hashBlob(storedWorkspaceDocumentSource(current()))
  const fullDigest = await hashBlob(workspaceDocumentSource(current()))
  expect(compactDigest).not.toBe(fullDigest)

  capability.enabled = false
  const portable = await hydrateStoredWorkspaceDocument(await decodeWorkspaceDocument(workspaceDocumentSource(current())))
  await expect(matchesWorkspaceDocumentDigest(portable, compactDigest)).resolves.toBe(true)
  await expect(matchesWorkspaceDocumentDigest(portable, fullDigest)).resolves.toBe(true)
  await expect(matchesWorkspaceDocumentDigest({ ...portable, key: wrongRevisionKey }, compactDigest)).resolves.toBe(false)
  await expect(matchesWorkspaceDocumentDigest(portable, 'a'.repeat(64))).resolves.toBe(false)
})

function oldCatalog(revisionId: CatalogSnapshot['revisionId']) {
  const { checksum: _old, ...source } = SYNTHETIC_RETAINED_CATALOG
  const content = { ...source, id: CURRENT_CATALOG.id, revisionId }
  return { ...content, checksum: 'builtin:sha256:' + checkpointContentDigest(sourcePayloadContent(content)) }
}

function packed(value: object) {
  const bytes = Buffer.from(JSON.stringify(value))
  return { schemaVersion: 1, encoding: 'gzip-base64', sha256: createHash('sha256').update(bytes).digest('hex'), data: gzipSync(bytes).toString('base64') }
}

it('loads and validates the exact older revision from its immutable public asset', async () => {
  const archived = oldCatalog('v101' as CatalogSnapshot['revisionId'])
  const fetch = vi.fn(async () => Response.json(packed(archived)))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('location', new URL('https://crykit.test/'))
  const document: WorkspaceDocument = { ...current(), key: privateRecordKey('catalog', archived.id, archived.revisionId), value: pin(archived) }
  const first = await hydrateStoredWorkspaceDocument(document)
  expect(first.value).toEqual(archived)
  expect((await hydrateStoredWorkspaceDocument(document)).value).toBe(first.value)
  expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL('https://crykit.test/catalogs/vanilla/v101/' + archived.checksum.split(':').at(-1) + '.json'), expect.objectContaining({ credentials: 'omit', redirect: 'error' }))
})

it('refuses an altered historical body and retries after availability returns', async () => {
  const archived = oldCatalog('v102' as CatalogSnapshot['revisionId'])
  const key = privateRecordKey('catalog', archived.id, archived.revisionId)
  const raw: WorkspaceDocument = { ...current(), key, value: pin(archived) }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(packed({ ...archived, claims: [], rights: { state: 'known', value: 'Altered asset' } })))
    .mockResolvedValueOnce(Response.json(packed(archived)))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('location', new URL('https://crykit.test/'))
  await expect(hydrateStoredWorkspaceDocument(raw)).rejects.toThrow(/checksum/i)
  expect((await hydrateStoredWorkspaceDocument(raw)).value).toEqual(archived)
})
