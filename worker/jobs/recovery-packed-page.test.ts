import { expect, it } from 'vitest'
import { ApiFailure } from '../http'
import { recoveryFragmentBytes } from './recovery-codec'
import { decodePackedRecoveryPage, estimatePackedMetadataPages, packRecoveryPage } from './recovery-packed-page'

const fragment = (row: number, bytes: Uint8Array, offset = 0, total = bytes.length) => ({
  table: 'mutation_receipts' as const, row, total, offset, bytes,
})

it('packs small tuple bodies together and resumes a split row at the exact byte', () => {
  const small = fragment(11, Uint8Array.of(9, 8, 7))
  const largeBody = new Uint8Array(recoveryFragmentBytes + 123)
  for (let i = 0; i < largeBody.length; i++) largeBody[i] = i % 253
  const first = packRecoveryPage([small, fragment(12, largeBody)])
  expect(first.bytes.length).toBe(recoveryFragmentBytes)
  expect(first.consumedRows).toBe(1)
  expect(first.nextOffset).toBeGreaterThan(0)
  expect(decodePackedRecoveryPage(first.bytes)).toEqual([
    small,
    fragment(12, largeBody.slice(0, first.nextOffset), 0, largeBody.length),
  ])

  const next = fragment(12, largeBody.slice(first.nextOffset), first.nextOffset, largeBody.length)
  const last = fragment(13, Uint8Array.of(5))
  const second = packRecoveryPage([next, last])
  expect(second).toMatchObject({ consumedRows: 2, nextOffset: 0 })
  expect(decodePackedRecoveryPage(second.bytes)).toEqual([next, last])
})

it('rejects empty, truncated and out-of-bounds packed metadata', () => {
  const { bytes } = packRecoveryPage([fragment(11, Uint8Array.of(1, 2, 3))])
  const unknownTable = bytes.slice()
  unknownTable[1] = 0x7f
  for (const invalid of [new Uint8Array(), bytes.slice(0, -1), unknownTable, new Uint8Array(recoveryFragmentBytes + 1)]) {
    expect(() => decodePackedRecoveryPage(invalid)).toThrow(ApiFailure)
  }
  expect(() => packRecoveryPage([fragment(0, Uint8Array.of(1))])).toThrow(ApiFailure)
  expect(() => packRecoveryPage([fragment(11, Uint8Array.of(1), 9, 1)])).toThrow(ApiFailure)
  expect(() => packRecoveryPage([fragment(11, new Uint8Array())])).toThrow(ApiFailure)
})

it('estimates conservatively across size and row-count boundaries', () => {
  const rows = Array.from({ length: 1400 }, (_, index) =>
    fragment(index + 1, new Uint8Array(index % 83 === 0 ? recoveryFragmentBytes + 812 : index % 89 + 10)),
  )
  let pages = 0, cursor = 0, offset = 0
  while (cursor < rows.length) {
    const source = rows.slice(cursor, cursor + 256)
    if (offset) source[0] = fragment(source[0].row, source[0].bytes.slice(offset), offset, source[0].total)
    const page = packRecoveryPage(source)
    expect(page.consumedRows > 0 || page.nextOffset > offset).toBe(true)
    cursor += page.consumedRows
    offset = page.nextOffset
    pages++
  }
  expect(estimatePackedMetadataPages(rows.length, rows.reduce((total, row) => total + row.total, 0))).toBeGreaterThanOrEqual(pages)
  expect(estimatePackedMetadataPages(0, 0)).toBe(0)
  expect(estimatePackedMetadataPages(59_070, 17_527_739)).toBeLessThan(1000)
})
