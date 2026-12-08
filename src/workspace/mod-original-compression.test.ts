import { randomBytes } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { MAX_MOD_SOURCE_BYTES } from '../domain/mod-library'
import { compressedModOriginalFrame, decodeWorkspaceDocument, matchesWorkspaceDocumentDigest, storedModOriginal, workspaceDocumentSource } from './document-codec'
import { hashBlob, memoryBlob, readBlob } from './blobs'
import { isBlobSource, type BlobSource, type WorkspaceDocument } from './documents'

afterEach(() => vi.unstubAllGlobals())

const original = new TextEncoder().encode('{\r\n  "Name": "雪", "Data": "' + 'abcdef'.repeat(65_536) + '"\r\n}\n')
const document = (value: BlobSource): WorkspaceDocument => ({ version: 1, kind: 'blob', key: 'original', value })
async function expectBytes(frame: BlobSource, expected: Uint8Array) {
  const decoded = await decodeWorkspaceDocument(frame)
  if (!isBlobSource(decoded.value)) throw new Error('Expected a binary original')
  expect(decoded.value.byteLength).toBe(expected.length)
  expect(Buffer.compare(await readBlob(decoded.value, expected.length), expected)).toBe(0)
}

it('preserves exact bytes across raw and compressed frames and different input chunk boundaries', async () => {
  const doc = document(memoryBlob(original))
  const raw = workspaceDocumentSource(doc)
  const packed = (await compressedModOriginalFrame(doc))!
  expect(packed.byteLength).toBeLessThan(original.length / 10)
  await expectBytes(raw, original)
  await expectBytes(packed, original)
  const fragmented = document({ byteLength: original.length, async *open() {
    for (let offset = 0; offset < original.length; offset += 173) yield original.subarray(offset, offset + 173)
  } })
  expect(await matchesWorkspaceDocumentDigest(fragmented, await hashBlob(packed))).toBe(true)
  expect(await matchesWorkspaceDocumentDigest(fragmented, await hashBlob(raw))).toBe(true)
})

it('keeps small and incompressible originals raw and checks the input bound before reading', async () => {
  for (const bytes of [new Uint8Array(), new Uint8Array([123, 125]), new Uint8Array(randomBytes(300_000))]) expect(await compressedModOriginalFrame(document(memoryBlob(bytes)))).toBeUndefined()
  expect(await compressedModOriginalFrame(document({ byteLength: MAX_MOD_SOURCE_BYTES + 1, open() { throw new Error('Oversized source opened') } }))).toBeUndefined()
})

it('rejects invalid expanded and stored lengths and corrupt page data', async () => {
  const packed = (await compressedModOriginalFrame(document(memoryBlob(original))))!
  const bytes = await readBlob(packed, packed.byteLength)
  const prefix = new TextEncoder().encode('CRYKIT-DOC/1\n').length
  const body = prefix + 4 + new DataView(bytes.buffer).getUint32(prefix, true)
  for (const [offset, number] of [[body, 0xffffffff], [body + 4, MAX_MOD_SOURCE_BYTES], [body + 4, 1]]) {
    const corrupt = bytes.slice()
    new DataView(corrupt.buffer).setUint32(offset!, number!, true)
    await expect(decodeWorkspaceDocument(memoryBlob(corrupt))).rejects.toThrow()
  }
  const corrupt = bytes.slice()
  corrupt[body + 9] ^= 0xff
  await expect(decodeWorkspaceDocument(memoryBlob(corrupt))).rejects.toThrow()
  await expect(decodeWorkspaceDocument(memoryBlob(bytes.subarray(0, -1)))).rejects.toThrow()
})

it('retains existing raw and compressed revisions across activation and rollback', async () => {
  const doc = document(memoryBlob(original))
  vi.stubGlobal('__CRYKIT_COMPRESS_MOD_ORIGINALS__', false)
  const raw = await storedModOriginal(doc)
  vi.stubGlobal('__CRYKIT_COMPRESS_MOD_ORIGINALS__', true)
  expect((await storedModOriginal(doc, raw.digest)).digest).toBe(raw.digest)
  const packed = await storedModOriginal(doc)
  expect(packed.source.byteLength).toBeLessThan(raw.source.byteLength)
  vi.stubGlobal('__CRYKIT_COMPRESS_MOD_ORIGINALS__', false)
  expect((await storedModOriginal(doc, packed.digest)).digest).toBe(packed.digest)
  const changed = await storedModOriginal(document(memoryBlob(original.subarray(0, 350_000))), packed.digest)
  expect(changed.digest).not.toBe(packed.digest)
  await expectBytes(changed.source, original.subarray(0, 350_000))
})
