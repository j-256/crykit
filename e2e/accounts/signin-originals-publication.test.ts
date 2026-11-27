import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertOriginalPublicationDownload } from './signin-originals-publication.ts'

const ref = (id: string) => ({ documentId: id, revisionId: '1', byteLength: 1, sha256: id, encoding: 'bytes' })
const body = (value: ReturnType<typeof ref>) => ({ ref: value, digest: value.sha256 })
const original = ref('original'), root = ref('wrapper-root'), index = ref('wrapper-index')
const pending = { kind: 'pending-content', unit: { privateKey: 'editor' }, root, index }
const roles = {
  historicalMembers: [{ id: 'original-history', nativeRefs: [original], catalogRefs: [] }],
  currentNativeRefs: [original], publishableNativeRefs: [original], requiredRefs: [original], pendingTargets: [],
}
const producer = {
  bodies: [body(original), body(root), body(index)],
  bodyRoles: { ...roles, currentNativeRefs: [original, root, index], pendingTargets: [pending] },
}
const downloaded = { bodies: [body(original)], bodyRoles: roles }

test('exempts only producer pending wrappers when checking the complete download', () => {
  assertOriginalPublicationDownload(producer, downloaded)
  const extraRoot = ref('fresh-only-root'), extraIndex = ref('fresh-only-index')
  assert.throws(() => assertOriginalPublicationDownload(producer, {
    bodies: [body(original), body(extraRoot), body(extraIndex)],
    bodyRoles: {
      ...roles, currentNativeRefs: [original, extraRoot, extraIndex],
      pendingTargets: [{ ...pending, root: extraRoot, index: extraIndex }],
    },
  }), /Fresh device physical body inventory/)
  assert.throws(() => assertOriginalPublicationDownload(producer, {
    ...downloaded, bodyRoles: { ...roles, historicalMembers: [{ id: 'original-history', nativeRefs: [], catalogRefs: [original] }] },
  }), /Fresh device historical member roles/)
})

test('preserves a pending closure in inherited history after its current role is dropped', () => {
  const child = ref('wrapper-child')
  const archivedRoles = { ...roles, historicalMembers: [{ id: 'pending-history', nativeRefs: [original, root, index, child], catalogRefs: [] }] }
  const archived = {
    bodies: [body(original), body(root), body(index), body(child)],
    bodyRoles: { ...archivedRoles, currentNativeRefs: [original, root, index, child], pendingTargets: [{ ...pending, closureRefs: [root, index, child] }] },
  }
  const received = { bodies: archived.bodies, bodyRoles: archivedRoles }
  assertOriginalPublicationDownload(archived, received)
  assert.throws(() => assertOriginalPublicationDownload(archived, { ...received, bodies: received.bodies.slice(0, -1) }), /Fresh device physical body inventory/)
  assert.throws(() => assertOriginalPublicationDownload(archived, {
    ...received, bodyRoles: { ...archivedRoles, currentNativeRefs: [original, child] },
  }), /Fresh device current native roles/)
  assert.throws(() => assertOriginalPublicationDownload(archived, {
    ...received, bodyRoles: { ...archivedRoles, currentNativeRefs: [] },
  }), /Fresh device current native roles/)
  assert.throws(() => assertOriginalPublicationDownload({
    ...archived, bodyRoles: { ...archived.bodyRoles, pendingTargets: [pending] },
  }, received), /Unclassified publication omission/)
  assert.throws(() => assertOriginalPublicationDownload({
    ...archived, bodyRoles: { ...archived.bodyRoles, requiredRefs: [original, child] },
  }, received), /Publication omitted required original or conflict body/)
})

test('retains exact imported current bodies only in their admitted restored history role', () => {
  const retired = ref('restored-conflict-body'), catalog = ref('fallback')
  const member = { id: 'restored-current', format: 'compact-v2' as const, nativeRefs: [original, retired], catalogRefs: [catalog] }
  const restored = { ...member, digest: 'source-current-stream-digest' }
  const after = { ...roles, historicalMembers: [member] }
  const archived = {
    bodies: [body(original), body(retired), body(catalog)],
    metadata: [{ id: member.id, digest: restored.digest }],
    bodyRoles: { ...after, currentNativeRefs: [original, retired] },
  }
  const received = { bodies: archived.bodies, metadata: archived.metadata, bodyRoles: after }
  assertOriginalPublicationDownload(archived, received, restored)
  assert.throws(() => assertOriginalPublicationDownload(archived, received), /Unclassified publication omission/)
  assert.throws(() => assertOriginalPublicationDownload(archived, received, { ...restored, digest: 'different-source-stream' }), /Restored current member evidence changed/)
  assert.throws(() => assertOriginalPublicationDownload(archived, received, { ...restored, catalogRefs: [] }), /Restored current member evidence changed/)
  assert.throws(() => assertOriginalPublicationDownload(archived, received, { ...restored, id: 'different-source-member' }), /Restored current member evidence changed/)
  assert.throws(() => assertOriginalPublicationDownload({
    ...archived, bodyRoles: { ...archived.bodyRoles, historicalMembers: [{ ...member, format: 'legacy-v1' as const }] },
  }, received, restored), /Restored current member evidence changed/)
  assert.throws(() => assertOriginalPublicationDownload(archived, received, { ...restored, nativeRefs: [retired] }), /Restored current member evidence changed/)
  assert.throws(() => assertOriginalPublicationDownload(archived, { ...received, bodies: [body(original), body(catalog)] }, restored), /Fresh device physical body inventory/)
  assert.throws(() => assertOriginalPublicationDownload({
    ...archived, bodyRoles: { ...archived.bodyRoles, requiredRefs: [original, retired] },
  }, received, restored), /Publication omitted required original or conflict body/)
  assert.throws(() => assertOriginalPublicationDownload({
    ...archived, bodyRoles: { ...archived.bodyRoles, publishableNativeRefs: [original, retired] },
  }, received, restored), /Fresh device current native roles/)
})
