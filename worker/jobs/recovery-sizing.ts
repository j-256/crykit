import { recoveryIndexGroupSize, snapshotByteMultiplier, snapshotFixedReservation, snapshotRowReservation } from './recovery-limits'
import { estimatePackedMetadataPages } from './recovery-packed-page'

export const fixedCaptureSteps = 8
export function packedCaptureSteps(shape: { rows: number; bytes: number; chunks: number }) {
  const items = estimatePackedMetadataPages(shape.rows, shape.bytes) + shape.chunks
  // Charge one write and one verification step per item even when a grouped scan can verify more
  return 2 * items + Math.ceil(items / recoveryIndexGroupSize) + fixedCaptureSteps
}

export function snapshotReservation(shape: { rows: number; bytes: number }) {
  return snapshotFixedReservation + shape.bytes * snapshotByteMultiplier + shape.rows * snapshotRowReservation
}
