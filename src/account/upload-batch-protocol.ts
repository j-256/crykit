import { z } from 'zod'
import { base64urlSchema, maxChangedHeads, OpaqueIdSchema, UploadReadySchema, UploadStartSchema, wireVersion } from './protocol'

export const uploadBatchPath = 'upload-batches'
// Keep one D1 or R2 operation per member within the Worker's simultaneous connection limit
export const maxUploadBatchItems = 6
export const maxUploadBatchCipherBytes = 512 * 1024

const uploadIds = z.array(OpaqueIdSchema).min(1).max(maxChangedHeads)
const unique = (values: readonly string[]) => new Set(values).size === values.length
const transferItem = z.strictObject({
  start: UploadStartSchema,
  ciphertext: z.string().max(Math.ceil(maxUploadBatchCipherBytes * 4 / 3)),
})
const transfer = z.strictObject({ version: z.literal(wireVersion), kind: z.literal('transfer'), items: z.array(transferItem).min(1).max(maxUploadBatchItems) })
const readiness = z.strictObject({ version: z.literal(wireVersion), kind: z.literal('readiness'), uploads: uploadIds })
export const UploadBatchRequestSchema = z.discriminatedUnion('kind', [transfer, readiness]).refine(value => {
  if (value.kind === 'readiness') return unique(value.uploads)
  const starts = value.items.map(item => item.start)
  return unique(starts.map(start => start.uploadId)) && unique(starts.map(start => start.revisionId))
    && starts.reduce((total, start) => total + start.chunks[0].cipherBytes, 0) <= maxUploadBatchCipherBytes
    && value.items.every(({ start, ciphertext }) => start.chunks.length === 1 && base64urlSchema(start.chunks[0].cipherBytes).safeParse(ciphertext).success)
})
export const UploadBatchTransferResponseSchema = z.strictObject({ version: z.literal(wireVersion), kind: z.literal('transfer'), uploads: z.array(UploadReadySchema).min(1).max(maxUploadBatchItems) })
export const UploadBatchReadinessResponseSchema = z.strictObject({
  version: z.literal(wireVersion),
  kind: z.literal('readiness'),
  uploads: z.array(z.strictObject({ uploadId: OpaqueIdSchema, ready: z.boolean() })).min(1).max(maxChangedHeads),
})
