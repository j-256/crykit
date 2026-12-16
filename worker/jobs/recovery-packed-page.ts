import { ApiFailure } from '../http'
import { recoveryFragmentBytes, recoveryMaximumRowBytes } from './recovery-limits'
import { recoveryTables, type RecoveryTable } from './recovery-projection'

export const packedRecoveryRowsPerPage = 256

export interface RecoveryPackedFragment {
  readonly table: RecoveryTable
  readonly row: number
  readonly total: number
  readonly offset: number
  readonly bytes: Uint8Array
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
const tableNames = new Map(recoveryTables.map((table) => [table, encoder.encode(table)]))
const fixedFrameBytes = 19
const maxFrameBytes = fixedFrameBytes + Math.max(...Array.from(tableNames.values(), (name) => name.length))

function validFragment(row: number, total: number, offset: number, length: number): boolean {
  return Number.isSafeInteger(row) && row > 0 &&
    Number.isInteger(total) && total > 0 && total <= recoveryMaximumRowBytes &&
    Number.isInteger(offset) && offset >= 0 && length > 0 && length <= total - offset
}

export function packRecoveryPage(rows: readonly RecoveryPackedFragment[]): {
  bytes: Uint8Array
  consumedRows: number
  nextOffset: number
} {
  if (!rows.length || rows.length > packedRecoveryRowsPerPage) throw new ApiFailure('INTEGRITY_FAILED')
  const bytes = new Uint8Array(recoveryFragmentBytes)
  const view = new DataView(bytes.buffer)
  let cursor = 0, consumedRows = 0, nextOffset = 0
  for (const { table, row, total, offset, bytes: body } of rows) {
    const name = tableNames.get(table)
    if (!name || !validFragment(row, total, offset, body.length) || (consumedRows > 0 && offset !== 0))
      throw new ApiFailure('INTEGRITY_FAILED')
    const header = fixedFrameBytes + name.length
    const length = Math.min(body.length, bytes.length - cursor - header)
    if (length <= 0) break
    // Each frame names its table and exact source byte range so restore can walk the index backwards
    view.setUint8(cursor, name.length)
    bytes.set(name, cursor + 1)
    const fields = cursor + 1 + name.length
    view.setBigUint64(fields, BigInt(row))
    view.setUint32(fields + 8, total)
    view.setUint32(fields + 12, offset)
    view.setUint16(fields + 16, length)
    bytes.set(body.subarray(0, length), cursor + header)
    cursor += header + length
    if (offset + length < total) {
      nextOffset = offset + length
      break
    }
    consumedRows++
  }
  return { bytes: bytes.subarray(0, cursor), consumedRows, nextOffset }
}

export function decodePackedRecoveryPage(bytes: Uint8Array): readonly RecoveryPackedFragment[] {
  if (!bytes.length || bytes.length > recoveryFragmentBytes) throw new ApiFailure('INTEGRITY_FAILED')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const fragments: RecoveryPackedFragment[] = []
  const seen = new Set<string>()
  for (let cursor = 0; cursor < bytes.length;) {
    const width = view.getUint8(cursor)
    const headerEnd = cursor + fixedFrameBytes + width
    if (!width || width > maxFrameBytes - fixedFrameBytes || headerEnd >= bytes.length || fragments.length === packedRecoveryRowsPerPage)
      throw new ApiFailure('INTEGRITY_FAILED')
    const fields = cursor + 1 + width
    let table: RecoveryTable
    try {
      table = decoder.decode(bytes.subarray(cursor + 1, fields)) as RecoveryTable
    } catch {
      throw new ApiFailure('INTEGRITY_FAILED')
    }
    const row = Number(view.getBigUint64(fields))
    const total = view.getUint32(fields + 8)
    const offset = view.getUint32(fields + 12)
    const length = view.getUint16(fields + 16)
    const end = headerEnd + length
    const identity = table + ':' + row
    if (!tableNames.has(table) || !validFragment(row, total, offset, length) || end > bytes.length ||
        (fragments.length > 0 && offset !== 0) || (offset + length < total && end !== bytes.length) || seen.has(identity))
      throw new ApiFailure('INTEGRITY_FAILED')
    seen.add(identity)
    fragments.push({ table, row, total, offset, bytes: bytes.subarray(headerEnd, end) })
    cursor = end
  }
  return fragments
}

export function estimatePackedMetadataPages(rows: number, bytes: number): number {
  const framedBytes = bytes + rows * maxFrameBytes
  if (!Number.isSafeInteger(rows) || rows < 0 || !Number.isSafeInteger(bytes) || bytes < rows ||
      !Number.isSafeInteger(framedBytes) || (rows === 0 && bytes !== 0)) throw new ApiFailure('INTEGRITY_FAILED')
  // Byte-limited pages pay for tail slack and one continued frame, count-limited pages consume a full row batch
  return Math.ceil(framedBytes / (recoveryFragmentBytes - 2 * maxFrameBytes)) + Math.ceil(rows / packedRecoveryRowsPerPage)
}
