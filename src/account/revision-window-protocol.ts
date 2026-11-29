import { z } from 'zod'
import { maxChunks, OpaqueIdSchema, RevisionDescriptorSchema } from './protocol'

export const revisionWindowPath = 'revision-window'
export const maxRevisionWindowRoots = 4
export const maxRevisionWindowDescriptors = 48
export const maxRevisionWindowChunks = 16
export const maxRevisionWindowDescriptorBytes = 256 * 1024
export const maxRevisionWindowChunkBytes = 96 * 1024
export const maxRevisionWindowCiphertextBytes = 512 * 1024
export const maxRevisionWindowResponseBytes = 1024 * 1024
export const maxRevisionWindowRequestBytes = 4096

const reference = z.strictObject({ documentId: OpaqueIdSchema, revisionId: OpaqueIdSchema, payload: z.boolean() })
export const RevisionWindowRequestSchema = z.strictObject({
  version: z.literal(1),
  roots: z.array(reference).min(1).max(maxRevisionWindowRoots),
  descriptors: z.number().int().min(1).max(maxRevisionWindowDescriptors),
  chunks: z.number().int().min(0).max(maxRevisionWindowChunks),
}).refine(value => new Set(value.roots.map(root => root.revisionId)).size === value.roots.length)

const ciphertextPart = z.strictObject({
  index: z.number().int().min(0).max(maxChunks - 1),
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
