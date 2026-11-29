import { z } from 'zod'
import { maxChunks, OpaqueIdSchema, RevisionDescriptorSchema } from './protocol'

export const revisionWindowPath = 'revision-window'
export const maxRevisionWindowRoots = 12
export const legacyRevisionWindowRoots = 4
export const maxRevisionWindowDescriptors = 48
export const maxRevisionWindowChunks = 16
export const maxPresentWindowPayloads = 64
export const maxRevisionWindowDescriptorBytes = 256 * 1024
export const maxRevisionWindowChunkBytes = 96 * 1024
export const maxRevisionWindowCiphertextBytes = 512 * 1024
export const maxRevisionWindowResponseBytes = 1024 * 1024
export const maxRevisionWindowRequestBytes = 4096

const chunkIndex = z.number().int().min(0).max(maxChunks - 1)
const reference = z.strictObject({
  documentId: OpaqueIdSchema, revisionId: OpaqueIdSchema, payload: z.boolean(),
  missingChunks: z.array(chunkIndex).min(1).max(maxRevisionWindowChunks)
    .refine(indices => new Set(indices).size === indices.length).optional(),
})
export const RevisionWindowRequestSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('exact').optional(),
  presentPayloads: z.array(OpaqueIdSchema).min(1).max(maxPresentWindowPayloads)
    .refine(ids => new Set(ids).size === ids.length).optional(),
  roots: z.array(reference).min(1).max(maxRevisionWindowRoots),
  descriptors: z.number().int().min(1).max(maxRevisionWindowDescriptors),
  chunks: z.number().int().min(0).max(maxRevisionWindowChunks),
}).refine(({ roots }) => new Set(roots.map(root => root.revisionId)).size === roots.length)
  .refine(({ kind, roots, presentPayloads }) => !(kind === 'exact' && presentPayloads)
    && roots.every(root => (kind === 'exact' && root.payload) === (root.missingChunks !== undefined)))

const ciphertextPart = z.strictObject({
  index: chunkIndex,
  ciphertext: z.string().min(1).max(Math.ceil(maxRevisionWindowChunkBytes * 4 / 3)).regex(/^[A-Za-z0-9_-]+$/),
})
export const RevisionWindowResponseSchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(z.strictObject({
    descriptor: RevisionDescriptorSchema,
    chunks: z.array(ciphertextPart).max(maxRevisionWindowChunks),
  })).max(maxRevisionWindowDescriptors),
})

export type RevisionWindowRequest = z.infer<typeof RevisionWindowRequestSchema>
export type RevisionWindowResponse = z.infer<typeof RevisionWindowResponseSchema>
