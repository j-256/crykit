import { z } from 'zod'
import { BUNDLED_CATALOGS } from '../catalog/bundled'
import { STARTER_CATALOG_ID } from '../catalog/catalog-ids'
import { SOURCE_REVISION_RECEIPTS, type BundledSourceRevisionReceipt } from '../catalog/source-revisions'
import { SHARED_VANILLA_ARCHIVE_START, SHARED_VANILLA_ASSET_BYTES, SHARED_VANILLA_ASSET_DIRECTORY, SHARED_VANILLA_BODY_BYTES, VANILLA_CHECKSUM_PREFIX } from '../catalog/shared-vanilla-archive'
import { parseSourceRevision } from '../domain/source-identity'
import { sourcePayloadValid } from '../domain/source-fulfillment'
import type { CatalogSnapshot } from '../domain/types'
import { NATIVE_BACKUP_JSON_LIMITS, parseBoundedJson } from '../interchange/json'
import { immutableCatalogSnapshot } from '../interchange/native'
import { sha256 } from '../interchange/sha256'
import { guestPlannerValuesEqual } from '../persistence/guest-planner-equality'
import { readBlob } from './blobs'

declare const __CRYKIT_SHARED_VANILLA_CATALOG_WRITES__: boolean

const SHA256 = /^[a-f0-9]{64}$/
const ARCHIVE_REQUEST_TIMEOUT_MS = 15_000
const ReferenceSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('shared-vanilla-catalog-reference'),
  catalogId: z.literal(STARTER_CATALOG_ID),
  catalogRevisionId: z.string().refine(value => parseSourceRevision('vanilla', value)?.kind === 'bundled'),
  checksum: z.string().refine(value => value.startsWith(VANILLA_CHECKSUM_PREFIX) && SHA256.test(value.slice(VANILLA_CHECKSUM_PREFIX.length))),
})
type Reference = z.infer<typeof ReferenceSchema>
const PackedAssetSchema = z.strictObject({
  schemaVersion: z.literal(1), encoding: z.literal('gzip-base64'),
  sha256: z.string().regex(SHA256), data: z.string().min(1).max(SHARED_VANILLA_ASSET_BYTES),
})

// Readers ship independently of authoring so a reader-capable rollback can open published references
export function sharedVanillaCatalogWritesEnabled(): boolean {
  return typeof __CRYKIT_SHARED_VANILLA_CATALOG_WRITES__ !== 'undefined' && __CRYKIT_SHARED_VANILLA_CATALOG_WRITES__
}

const archived = new Map<string, WeakRef<CatalogSnapshot>>()
const pending = new Map<string, Promise<CatalogSnapshot>>()
const identity = (revisionId: string, checksum: string) => JSON.stringify([revisionId, checksum])

export function sharedVanillaCatalogReference(snapshot: CatalogSnapshot): Reference | undefined {
  if (snapshot.id !== STARTER_CATALOG_ID) return undefined
  const known = BUNDLED_CATALOGS.find(value => value.id === STARTER_CATALOG_ID && value.revisionId === snapshot.revisionId)
    ?? archived.get(identity(snapshot.revisionId, snapshot.checksum))?.deref()
  if (known) {
    // A valid-looking pin does not authorize substituting a modified or partially copied body
    if (known.checksum !== snapshot.checksum || !guestPlannerValuesEqual(snapshot, known)) return undefined
  } else {
    // A portable backup may be the first source of a retired catalog on an offline device
    // The release receipt and complete verified body suffice to reconstruct its reference
    const revision = parseSourceRevision('vanilla', snapshot.revisionId)
    if (revision?.kind !== 'bundled' || revision.version < SHARED_VANILLA_ARCHIVE_START ||
      !SOURCE_REVISION_RECEIPTS.some(receipt => receipt.id === snapshot.id && receipt.revisionId === snapshot.revisionId && receipt.checksum === snapshot.checksum) ||
      !sourcePayloadValid(snapshot)) return undefined
  }
  return ReferenceSchema.parse({ version: 1, kind: 'shared-vanilla-catalog-reference', catalogId: snapshot.id, catalogRevisionId: snapshot.revisionId, checksum: snapshot.checksum })
}

async function boundedBytes(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  return readBlob({
    byteLength: limit,
    async *open() {
      const reader = stream.getReader()
      let complete = false
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) { complete = true; return }
          yield value
        }
      } finally {
        if (!complete) await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    },
  }, limit, false)
}

async function readArchivedCatalog(reference: Reference): Promise<CatalogSnapshot> {
  const checksum = reference.checksum.slice(VANILLA_CHECKSUM_PREFIX.length)
  // Reference validation restricts both path segments; no account identity or credentials leave storage
  const address = new URL(`/${SHARED_VANILLA_ASSET_DIRECTORY}/${reference.catalogRevisionId}/${checksum}.json`, location.origin)
  const response = await fetch(address, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(ARCHIVE_REQUEST_TIMEOUT_MS) })
  if (!response.ok || !response.body) throw new Error('The exact shared vanilla catalog revision is unavailable')
  const packed = PackedAssetSchema.parse(parseBoundedJson(await boundedBytes(response.body, SHARED_VANILLA_ASSET_BYTES), 'shared vanilla catalog asset'))
  const binary = atob(packed.data), compressed = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) compressed[index] = binary.charCodeAt(index)
  // Public assets are input bytes too; enforce an expansion bound before constructing the domain object
  const decoded = await boundedBytes(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')), SHARED_VANILLA_BODY_BYTES)
  if (await sha256(decoded) !== packed.sha256) throw new Error('Shared vanilla catalog payload checksum mismatch')
  const catalog = immutableCatalogSnapshot(parseBoundedJson(decoded, 'shared vanilla catalog', NATIVE_BACKUP_JSON_LIMITS) as unknown as CatalogSnapshot)
  if (catalog.id !== reference.catalogId || catalog.revisionId !== reference.catalogRevisionId || catalog.checksum !== reference.checksum || !sourcePayloadValid(catalog)) throw new Error('Shared vanilla catalog identity or checksum mismatch')
  return catalog
}

export async function readSharedVanillaCatalog(value: unknown, key: string): Promise<CatalogSnapshot | undefined> {
  if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'shared-vanilla-catalog-reference') return undefined
  const reference = ReferenceSchema.parse(value)
  if (key !== JSON.stringify(['catalog', reference.catalogId, reference.catalogRevisionId])) throw new Error('Shared vanilla catalog frame identity mismatch')
  return resolveVanillaCatalog(reference)
}

export function readReleasedVanillaCatalog(receipt: BundledSourceRevisionReceipt): Promise<CatalogSnapshot> {
  return resolveVanillaCatalog(ReferenceSchema.parse({ version: 1, kind: 'shared-vanilla-catalog-reference', catalogId: receipt.id, catalogRevisionId: receipt.revisionId, checksum: receipt.checksum }))
}

async function resolveVanillaCatalog(reference: Reference): Promise<CatalogSnapshot> {
  const packaged = BUNDLED_CATALOGS.find(catalog => catalog.id === STARTER_CATALOG_ID && catalog.revisionId === reference.catalogRevisionId)
  if (packaged) {
    if (packaged.checksum !== reference.checksum) throw new Error('Shared vanilla catalog checksum differs from the packaged revision')
    return packaged
  }
  const id = identity(reference.catalogRevisionId, reference.checksum)
  const cached = archived.get(id)?.deref()
  if (cached) return cached
  let load = pending.get(id)
  if (!load) {
    load = readArchivedCatalog(reference).then(catalog => { archived.set(id, new WeakRef(catalog)); return catalog }).finally(() => pending.delete(id))
    pending.set(id, load)
  }
  return load
}
