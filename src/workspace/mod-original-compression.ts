import { CRYSTAL_EDIT_CATALOG_SCHEMA } from '../domain/catalog-schemas'
import { MAX_MOD_SOURCE_BYTES } from '../domain/mod-library'
import { decodeBackupPage, encodeBackupPage } from '../interchange/workspace-backup-compression'
import { blobIdentity } from './blobs'
import { privateRecordKey, type WorkspaceState } from './documents'
import type { BlobSource } from './file-types'

export const MOD_ORIGINAL_ENCODING = 'deflate-mod-original-v1'
const PAGE_BYTES = 256 * 1024
const LENGTH_BYTES = 4
// A level-6 DEFLATE page can grow slightly when the input has high entropy
const MAX_PAGE_BYTES = PAGE_BYTES + 1024

declare const __CRYKIT_COMPRESS_MOD_ORIGINALS__: boolean

export function modOriginalWritesEnabled(): boolean {
  return typeof __CRYKIT_COMPRESS_MOD_ORIGINALS__ !== 'undefined' && __CRYKIT_COMPRESS_MOD_ORIGINALS__
}

export function modOriginalKeys(state: WorkspaceState): Set<string> {
  return new Set(state.planner.sources.filter(source => source.format === CRYSTAL_EDIT_CATALOG_SCHEMA).map(source => privateRecordKey('blob', blobIdentity(source.original))))
}

// Fixed page boundaries make physical digests reproducible from portable originals
// even when their storage adapter or input chunk boundaries change
export async function packModOriginal(source: BlobSource): Promise<BlobSource | undefined> {
  if (!source.byteLength || source.byteLength > MAX_MOD_SOURCE_BYTES) return
  const pages: Uint8Array[] = []
  const buffer = new Uint8Array(Math.min(source.byteLength, PAGE_BYTES))
  let filled = 0, received = 0, byteLength = 0
  function finishPage() {
    const page = encodeBackupPage(buffer.subarray(0, filled))
    const prefix = new Uint8Array(LENGTH_BYTES)
    new DataView(prefix.buffer).setUint32(0, page.length, true)
    pages.push(prefix, page)
    byteLength += prefix.length + page.length
    filled = 0
  }
  for await (const chunk of source.open()) {
    received += chunk.length
    if (received > source.byteLength) throw new Error('Trailing mod original')
    for (let offset = 0; offset < chunk.length;) {
      const count = Math.min(buffer.length - filled, chunk.length - offset)
      buffer.set(chunk.subarray(offset, offset + count), filled)
      offset += count
      filled += count
      if (filled === buffer.length) finishPage()
    }
  }
  if (received !== source.byteLength) throw new Error('Truncated mod original')
  if (filled) finishPage()
  if (byteLength >= source.byteLength) return
  return { byteLength, async *open() { for (const page of pages) yield page.slice() } }
}

export async function* unpackModOriginal(exact: (size: number) => Promise<Uint8Array>, stored: number, expanded: number) {
  while (expanded > 0) {
    if (stored < LENGTH_BYTES) throw new Error('Missing compressed mod page')
    const prefix = await exact(LENGTH_BYTES)
    const size = new DataView(prefix.buffer).getUint32(0, true)
    stored -= LENGTH_BYTES
    if (size <= LENGTH_BYTES || size > MAX_PAGE_BYTES || size > stored) throw new Error('Invalid compressed mod page size')
    const page = await exact(size)
    const count = Math.min(PAGE_BYTES, expanded)
    if (new DataView(page.buffer).getUint32(0, true) !== count) throw new Error('Invalid expanded mod page size')
    // The page decoder bounds inflation, rejects trailing compressed data and checks exact length
    yield decodeBackupPage(page)
    stored -= size
    expanded -= count
  }
  if (stored) throw new Error('Trailing compressed mod pages')
}
