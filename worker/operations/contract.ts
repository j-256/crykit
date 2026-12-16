import { z } from 'zod'
import { base64urlSchema, digestBytes, OpaqueIdSchema } from '../../src/account/protocol.ts'

export const service = 'crykit-operations'
export const changeSchema = z.enum(['capacity-32-gib', 'open-registration', 'pause-registration', 'pause-uploads', 'pause-sharing', 'pause-email', 'pause-login-sync'])
export type Change = z.infer<typeof changeSchema>
export const approvalSchema = z.strictObject({
  actionId: OpaqueIdSchema, revision: z.int().positive(), digest: base64urlSchema(digestBytes),
})
export const operationSchema = z.discriminatedUnion('verb', [
  z.strictObject({ verb: z.literal('status') }),
  z.strictObject({ verb: z.literal('preview'), change: changeSchema, actionId: OpaqueIdSchema }),
  z.strictObject({ verb: z.literal('apply'), change: changeSchema, approval: approvalSchema }),
])
export const payloadSchema = z.strictObject({
  version: z.literal(1), service: z.literal(service), keyId: OpaqueIdSchema, issuedAt: z.int().positive(), operation: operationSchema,
})
export const envelopeSchema = z.strictObject({ payload: z.string().max(1024), signature: base64urlSchema(64) })
export const clientSchema = z.strictObject({
  version: z.literal(1), service: z.literal(service), keyId: OpaqueIdSchema, privateKey: base64urlSchema(48),
})
