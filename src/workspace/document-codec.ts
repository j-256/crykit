import { decodeCatalogPayload, encodeCatalogPayload } from './catalog-codec'
import { readSharedVanillaCatalog, sharedVanillaCatalogReference, sharedVanillaCatalogWritesEnabled } from './shared-vanilla-catalog'
import type { CatalogSnapshot } from '../domain/types'
import { z } from 'zod'
import { parseBoundedJson, NATIVE_BACKUP_JSON_LIMITS } from '../interchange/json'
import { maxDocumentBytes } from '../account/protocol'
import { INDEX_PAGE_BYTES } from './directory'
import { WORKSPACE_DOCUMENT_KINDS, isBlobSource, type WorkspaceDocument } from './documents'
import type { BlobSource } from './file-types'
import { hashBlob, memoryBlob } from './blobs'
import { MAX_MOD_SOURCE_BYTES } from '../domain/mod-library'
import { MOD_ORIGINAL_ENCODING, modOriginalWritesEnabled, packModOriginal, unpackModOriginal } from './mod-original-compression'

const MAGIC = new TextEncoder().encode('CRYKIT-DOC/1\n')
const rawMetadata = z.object({ version: z.literal(1), kind: z.enum(WORKSPACE_DOCUMENT_KINDS), key: z.string().min(1), encoding: z.enum(['json', 'bytes']), byteLength: z.number().int().nonnegative().max(maxDocumentBytes) }).strict()
const metadataSchema = z.union([rawMetadata, rawMetadata.extend({ kind: z.literal('blob'), encoding: z.literal(MOD_ORIGINAL_ENCODING), expandedByteLength: z.number().int().positive().max(MAX_MOD_SOURCE_BYTES) }).strict()])
type Metadata = z.infer<typeof metadataSchema>
const utf8 = new TextEncoder()

async function* framedBody(source: BlobSource, expected?: Metadata, onMetadata?: (metadata: Metadata) => void): AsyncGenerator<Uint8Array, Metadata> {
  const iterator = source.open()[Symbol.asyncIterator]()
  let chunk: Uint8Array = new Uint8Array(0)
  let offset = 0
  let total = 0
  const next = async () => {
    const result = await iterator.next()
    if (result.done) return false
    if (!(result.value instanceof Uint8Array)) throw new Error('Invalid frame chunk')
    chunk = result.value; offset = 0; total += chunk.length
    if (total > source.byteLength) throw new Error('Trailing frame bytes')
    return true
  }
  const exact = async (size: number) => {
    const bytes = new Uint8Array(size)
    let at = 0
    while (at < size) {
      if (offset === chunk.length && !await next()) throw new Error('Truncated document frame')
      const count = Math.min(size - at, chunk.length - offset)
      bytes.set(chunk.subarray(offset, offset + count), at); offset += count; at += count
    }
    return bytes
  }
  try {
    const magic = await exact(MAGIC.length)
    if (magic.some((byte, index) => byte !== MAGIC[index])) throw new Error('Unsupported document frame version')
    const length = await exact(4), metadataLength = new DataView(length.buffer).getUint32(0, true)
    if (metadataLength > INDEX_PAGE_BYTES) throw new Error('Document frame metadata exceeds bound')
    const metadataBytes = await exact(metadataLength)
    const metadata = metadataSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(metadataBytes)))
    if (expected && JSON.stringify(metadata) !== JSON.stringify(expected)) throw new Error('Frame source changed')
    if (source.byteLength !== MAGIC.length + 4 + metadataLength + metadata.byteLength) throw new Error('Document frame length mismatch')
    onMetadata?.(metadata)
    if (metadata.encoding === MOD_ORIGINAL_ENCODING) {
      yield* unpackModOriginal(exact, metadata.byteLength, metadata.expandedByteLength)
    } else {
      let remaining = metadata.byteLength
      while (remaining) {
        if (offset === chunk.length && !await next()) throw new Error('Truncated document body')
        const count = Math.min(remaining, chunk.length - offset)
        yield chunk.subarray(offset, offset + count)
        offset += count; remaining -= count
      }
    }
    if (offset !== chunk.length) throw new Error('Trailing document body')
    while (await next()) if (chunk.length) throw new Error('Trailing document body')
    if (total !== source.byteLength) throw new Error('Truncated document frame')
    return metadata
  } finally { await iterator.return?.() }
}

export function workspaceDocumentSource(document: WorkspaceDocument): BlobSource {
  // Portable evidence and exact legacy digest reconstruction keep the original self-contained encoding
  const value = document.kind === 'catalog' ? encodeCatalogPayload(document.value as unknown as CatalogSnapshot) as WorkspaceDocument['value'] : document.value
  return frameWorkspaceDocument(document, value)
}

export function storedWorkspaceDocumentSource(document: WorkspaceDocument): BlobSource {
  return (sharedVanillaCatalogWritesEnabled() ? sharedCatalogFrame(document) : undefined) ?? workspaceDocumentSource(document)
}

export async function compressedModOriginalFrame(document: WorkspaceDocument): Promise<BlobSource | undefined> {
  if (document.kind !== 'blob' || !isBlobSource(document.value)) return
  const packed = await packModOriginal(document.value)
  if (!packed) return
  const frame = frameWorkspaceDocument(document, packed, document.value.byteLength)
  return frame.byteLength < workspaceDocumentSource(document).byteLength ? frame : undefined
}

export async function storedModOriginal(document: WorkspaceDocument, previousDigest?: string): Promise<{ source: BlobSource; digest: string }> {
  const raw = workspaceDocumentSource(document)
  const writing = modOriginalWritesEnabled()
  // Preserve an existing encoding across writer activation or rollback. Reconstruct from
  // the validated incoming original so a reused key cannot substitute historical bytes
  const rawDigest = previousDigest !== undefined || !writing ? await hashBlob(raw) : undefined
  if (rawDigest !== undefined && (rawDigest === previousDigest || previousDigest === undefined)) return { source: raw, digest: rawDigest }
  const packed = await compressedModOriginalFrame(document)
  if (packed) {
    const digest = await hashBlob(packed)
    if (writing || digest === previousDigest) return { source: packed, digest }
  }
  return { source: raw, digest: rawDigest ?? await hashBlob(raw) }
}

function sharedCatalogFrame(document: WorkspaceDocument): BlobSource | undefined {
  if (document.kind !== 'catalog') return undefined
  const reference = sharedVanillaCatalogReference(document.value as unknown as CatalogSnapshot)
  if (reference) return frameWorkspaceDocument(document, reference)
}

// Portable captures keep the catalog body even if the authenticated original used a public pin
export async function matchesWorkspaceDocumentDigest(document: WorkspaceDocument, digest: string | undefined): Promise<boolean> {
  if (!digest) return false
  const reference = sharedCatalogFrame(document)
  if (reference && await hashBlob(reference) === digest) return true
  if (await hashBlob(workspaceDocumentSource(document)) === digest) return true
  const packed = await compressedModOriginalFrame(document)
  return !!packed && await hashBlob(packed) === digest
}

export async function hydrateStoredWorkspaceDocument(document: WorkspaceDocument, check?: () => void): Promise<WorkspaceDocument> {
  if (document.kind !== 'catalog') return document
  check?.()
  const catalog = await readSharedVanillaCatalog(document.value, document.key) ?? decodeCatalogPayload(document.value)
  check?.()
  return { ...document, value: catalog as WorkspaceDocument['value'] }
}

// Alternate physical frames are equivalent only for an exact, independently authenticated public catalog
export function sameSharedVanillaCatalog(left: WorkspaceDocument | undefined, right: WorkspaceDocument): boolean {
  if (left?.kind !== 'catalog' || right.kind !== 'catalog' || left.key !== right.key) return false
  const before = sharedVanillaCatalogReference(left.value as unknown as CatalogSnapshot)
  const after = sharedVanillaCatalogReference(right.value as unknown as CatalogSnapshot)
  return !!before && !!after && before.catalogRevisionId === after.catalogRevisionId && before.checksum === after.checksum
}

function frameWorkspaceDocument(document: WorkspaceDocument, value: WorkspaceDocument['value'], expandedByteLength?: number): BlobSource {
  const binary = isBlobSource(value)
  const source = binary ? value as BlobSource : memoryBlob(utf8.encode(JSON.stringify(value)))
  const metadata = metadataSchema.parse({ version: document.version, kind: document.kind, key: document.key, encoding: expandedByteLength !== undefined ? MOD_ORIGINAL_ENCODING : binary ? 'bytes' : 'json', byteLength: source.byteLength, ...(expandedByteLength === undefined ? {} : { expandedByteLength }) })
  const bytes = utf8.encode(JSON.stringify(metadata))
  if (bytes.length > INDEX_PAGE_BYTES) throw new Error('Document frame metadata exceeds bound')
  const length = new Uint8Array(4); new DataView(length.buffer).setUint32(0, bytes.length, true)
  return { byteLength: MAGIC.length + length.length + bytes.length + source.byteLength, async *open() {
    yield MAGIC.slice(); yield length; yield bytes
    let received = 0
    for await (const part of source.open()) { received += part.length; if (received > source.byteLength) throw new Error('Trailing source body'); yield part }
    if (received !== source.byteLength) throw new Error('Truncated source body')
  } }
}
export function encodeWorkspaceDocument(document: WorkspaceDocument): AsyncIterable<Uint8Array> { return workspaceDocumentSource(document).open() }

export async function decodeWorkspaceDocument(source: BlobSource, onFrameVerified?: () => void): Promise<WorkspaceDocument> {
  // Complete the authenticated frame observation before exposing a reusable body capability
  // JSON already needs a bounded complete body, so copy it during this scan instead of
  // reopening and decrypting the same frame; binary bodies stay lazy and check EOF on reuse
  let json: Uint8Array | undefined, offset = 0, complete = false
  const scan = framedBody(source, undefined, metadata => { if (metadata.encoding === 'json') json = new Uint8Array(metadata.byteLength) })
  try {
    let step = await scan.next()
    while (!step.done) {
      // Account streams clear delivered plaintext on advance, so retain only an owned JSON copy
      if (json) { json.set(step.value, offset); offset += step.value.length }
      step = await scan.next()
    }
    complete = true
    // EOF completes the source's integrity checks; parsing has not started at this diagnostic boundary
    onFrameVerified?.()
    const metadata = step.value
    const body: BlobSource = { byteLength: metadata.encoding === MOD_ORIGINAL_ENCODING ? metadata.expandedByteLength : metadata.byteLength, open: () => framedBody(source, metadata) }
    const value = json ? parseBoundedJson(json, 'workspace document', NATIVE_BACKUP_JSON_LIMITS) : body
    return { version: 1, kind: metadata.kind, key: metadata.key, value }
  } finally { json?.fill(0); if (!complete) await scan.return(undefined as never) }
}

// A captured immutable binary header can be checked during one consumption pass
// The owning store must still authenticate the actual frame bytes on every open
export function capturedWorkspaceBody(source: BlobSource, expected: { readonly key: string; readonly kind: WorkspaceDocument['kind']; readonly byteLength: number }): BlobSource {
  const metadata: Metadata = { version: 1, kind: expected.kind, key: expected.key, encoding: 'bytes', byteLength: expected.byteLength }
  return { byteLength: expected.byteLength, open: () => framedBody(source, metadata) }
}
