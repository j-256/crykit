import { base64urlSchema, type RevisionDescriptor } from '../protocol'
import { maxRevisionWindowCiphertextBytes, maxRevisionWindowChunkBytes, maxRevisionWindowDescriptorBytes, type RevisionWindowRequest, type RevisionWindowResponse } from '../revision-window-protocol'

export interface RevisionWindowEntry {
  readonly descriptor: RevisionDescriptor
  readonly chunks: ReadonlyMap<number, Uint8Array>
}

const utf8 = new TextEncoder()

export function decodeRevisionWindow(accountId: string, input: RevisionWindowRequest, response: RevisionWindowResponse): ReadonlyMap<string, RevisionWindowEntry> {
  if (response.entries.length > input.descriptors) throw new Error('Revision window exceeds its descriptor allowance')
  const entries = new Map<string, RevisionWindowEntry>()
  let chunkCount = 0, ciphertextBytes = 0, descriptorBytes = 0
  const presentPayloads = new Set(input.presentPayloads)
  for (const { descriptor, chunks: parts } of response.entries) {
    descriptorBytes += utf8.encode(JSON.stringify(descriptor)).length
    if (descriptor.accountId !== accountId || entries.has(descriptor.revisionId) || descriptorBytes > maxRevisionWindowDescriptorBytes
      || parts.length > 0 && presentPayloads.has(descriptor.revisionId)) throw new Error('Invalid revision window descriptor')
    const chunks = new Map<number, Uint8Array>()
    for (const part of parts) {
      const length = descriptor.chunks[part.index]?.cipherBytes
      if (!length || length > maxRevisionWindowChunkBytes || chunks.has(part.index) || !base64urlSchema(length).safeParse(part.ciphertext).success) throw new Error('Invalid revision window ciphertext')
      ciphertextBytes += length
      if (++chunkCount > input.chunks || ciphertextBytes > maxRevisionWindowCiphertextBytes) throw new Error('Revision window exceeds its ciphertext allowance')
      chunks.set(part.index, Uint8Array.from(atob(part.ciphertext.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0)))
    }
    entries.set(descriptor.revisionId, { descriptor, chunks })
  }
  if (input.kind === 'exact') {
    const roots = new Map(input.roots.map(root => [root.revisionId, root]))
    for (const [id, { descriptor, chunks }] of entries) {
      const root = roots.get(id)
      if (root?.documentId !== descriptor.documentId || [...chunks.keys()].some(index => !root.missingChunks?.includes(index))) throw new Error('Exact revision window returned unrequested data')
    }
    return entries
  }
  // Only edges reachable from the requested exact roots can populate the read cache
  // A metadata-only parent may carry payload only if a second authorized path demands it
  const pending = [...input.roots], seen = new Set<string>(), reached = new Set<string>(), payloads = new Set<string>()
  while (pending.length) {
    const { documentId, revisionId, payload } = pending.pop()!
    const entry = entries.get(revisionId)
    if (!entry) continue
    if (entry.descriptor.documentId !== documentId) throw new Error('Revision window descriptor names the wrong document')
    const visit = `${revisionId}:${payload}`
    if (seen.has(visit)) continue
    seen.add(visit)
    reached.add(revisionId)
    if (payload) {
      payloads.add(revisionId)
      pending.push(...entry.descriptor.dependencies.map(ref => ({ ...ref, payload: true })))
    }
    pending.push(...entry.descriptor.parents.map(parent => ({ documentId, revisionId: parent, payload: false })))
  }
  if (reached.size !== entries.size || [...entries].some(([id, entry]) => entry.chunks.size && !payloads.has(id))) throw new Error('Revision window returned unrequested data')
  return entries
}
