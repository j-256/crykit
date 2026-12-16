import { z } from 'zod'

export const snapshotFixedReservation = 8192
export const snapshotRowReservation = 512
export const snapshotByteMultiplier = 6
export const recoveryIndexGroupSize = 16
export const recoveryFragmentBytes = 32 * 1024
export const serviceBackupRetentionMs = 30 * 24 * 60 * 60 * 1000
// Leave room below D1's per-row limit for fragment/import row framing
// Larger source tuples pause snapshot admission without restricting customer storage
export const recoveryMaximumRowBytes = 1_900_000
export const recoveryPolicySchema = z.strictObject({
  version: z.literal(1),
  maxRows: z.number().int().positive(),
  maxBytes: z.number().int().positive(),
  maxEdges: z.number().int().nonnegative(),
  maxWork: z.number().int().positive(),
  maxTemporaryBytes: z.number().int().positive(),
  maxStatements: z.number().int().positive(),
  maxRowBytes: z.number().int().positive().max(recoveryMaximumRowBytes),
})
