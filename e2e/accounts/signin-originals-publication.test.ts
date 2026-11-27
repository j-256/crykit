import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertOriginalPublicationDownload } from './signin-originals-publication.ts'

const ref = (id: string) => ({ documentId: id, revisionId: '1', byteLength: 1, sha256: id, encoding: 'bytes' })
const body = (value: ReturnType<typeof ref>) => ({ ref: value, digest: value.sha256 })
const original = ref('original'), root = ref('wrapper-root'), index = ref('wrapper-index')
const pending = { kind: 'pending-content', unit: { privateKey: 'editor' }, root, index }
const roles = {
  historicalMembers: [{ nativeRefs: [original], catalogRefs: [] }],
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
    ...downloaded, bodyRoles: { ...roles, historicalMembers: [{ nativeRefs: [], catalogRefs: [original] }] },
  }), /Fresh device historical member roles/)
})
