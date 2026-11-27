import assert from 'node:assert/strict'

interface BodyRef {
  readonly documentId: string
  readonly revisionId: string
  readonly byteLength: number
  readonly sha256: string
  readonly encoding: string
}
interface BodyEvidence { readonly ref: BodyRef; readonly digest: string }
interface HistoricalMemberRoles {
  readonly id?: string
  readonly format?: 'legacy-v1' | 'compact-v2'
  readonly nativeRefs: readonly BodyRef[]
  readonly catalogRefs: readonly BodyRef[]
}
interface RestoredCurrentMember extends HistoricalMemberRoles { readonly id: string; readonly format: 'compact-v2'; readonly digest: string }
interface OriginalPublicationEvidence {
  readonly bodies: readonly BodyEvidence[]
  readonly metadata?: readonly { readonly id: string; readonly digest: string }[]
  readonly bodyRoles: {
    readonly historicalMembers: readonly HistoricalMemberRoles[]
    readonly currentNativeRefs: readonly BodyRef[]
    readonly publishableNativeRefs: readonly BodyRef[]
    readonly requiredRefs: readonly BodyRef[]
    readonly pendingTargets: readonly { readonly kind: string; readonly unit: { readonly privateKey: string }; readonly root: BodyRef; readonly index: BodyRef; readonly closureRefs?: readonly BodyRef[] }[]
  }
}
const fullRef = (ref: BodyRef) => JSON.stringify([ref.documentId, ref.revisionId, ref.byteLength, ref.sha256, ref.encoding])
const identities = (refs: readonly BodyRef[]) => refs.map(fullRef).sort()

// Operational wrappers may disappear on another device, but a projection cannot authorize its own omissions
// Require exact pending target identity and reject any overlap with original or conflict reachability
export function originalPublicationBodies(evidence: OriginalPublicationEvidence, restored?: RestoredCurrentMember) {
  const { bodies, bodyRoles: roles } = evidence
  const all = new Set(bodies.map(body => fullRef(body.ref)))
  for (const body of bodies) if (body.digest !== body.ref.sha256) throw new Error('Original body hash mismatch')
  const current = new Set(roles.currentNativeRefs.map(fullRef)), published = new Set(roles.publishableNativeRefs.map(fullRef))
  const historical = new Set(roles.historicalMembers.flatMap(member => [...member.nativeRefs, ...member.catalogRefs]).map(fullRef))
  const currentRequired = new Set(roles.requiredRefs.map(fullRef))
  const required = new Set([...currentRequired, ...historical])
  for (const ref of [...current, ...required]) if (!all.has(ref)) throw new Error('Missing original role body')
  for (const ref of published) if (!current.has(ref)) throw new Error('Foreign publication role')
  const wrappers = new Set(roles.pendingTargets.filter(entry => entry.kind === 'pending-content' && entry.unit.privateKey).flatMap(entry => [entry.root, entry.index, ...entry.closureRefs ?? []].map(fullRef)))
  // Restored current body refs can include inert originals from the source's former current graph
  // Those refs can leave the live projection once the exact flat source member owns them as history
  const restoredRefs = new Set<string>()
  if (restored) {
    const member = roles.historicalMembers.find(member => member.id === restored.id)
    const metadata = evidence.metadata?.find(entry => entry.id === restored.id)
    assert.deepEqual(member && metadata && { id: member.id, format: member.format, digest: metadata.digest, nativeRefs: identities(member.nativeRefs), catalogRefs: identities(member.catalogRefs) }, {
      ...restored, nativeRefs: identities(restored.nativeRefs), catalogRefs: identities(restored.catalogRefs),
    }, 'Restored current member evidence changed')
    for (const ref of restored.nativeRefs) restoredRefs.add(fullRef(ref))
  }
  const localOnly = [...current].filter(ref => !published.has(ref))
  for (const ref of localOnly) {
    if (!wrappers.has(ref) && !restoredRefs.has(ref)) throw new Error('Unclassified publication omission')
    if (currentRequired.has(ref)) throw new Error('Publication omitted required original or conflict body')
  }
  // A pending role can end at publication while an inherited archive still owns the physical body
  const omitted = new Set(localOnly.filter(ref => !historical.has(ref)))
  return { published: bodies.filter(body => !omitted.has(fullRef(body.ref))), omitted: bodies.filter(body => omitted.has(fullRef(body.ref))) }
}

export function assertOriginalPublicationDownload(producer: OriginalPublicationEvidence, downloaded: OriginalPublicationEvidence, restored?: RestoredCurrentMember) {
  const { published } = originalPublicationBodies(producer, restored)
  // Apply publication exemptions in one direction. Include every body and role on the fresh device
  assert.deepEqual(downloaded.bodies, published, 'Fresh device physical body inventory differs from the published originals')
  const before = producer.bodyRoles, after = downloaded.bodyRoles
  assert.deepEqual(after.historicalMembers, before.historicalMembers, 'Fresh device historical member roles changed')
  if (restored) assert.deepEqual(downloaded.metadata, producer.metadata, 'Fresh device historical streams changed')
  assert.deepEqual(identities(after.requiredRefs), identities(before.requiredRefs), 'Fresh device required body roles changed')
  assert.deepEqual(identities(after.currentNativeRefs), identities(before.publishableNativeRefs), 'Fresh device current native roles changed')
  assert.deepEqual(identities(after.publishableNativeRefs), identities(before.publishableNativeRefs), 'Fresh device publishable native roles changed')
  assert.deepEqual(after.pendingTargets, [], 'Fresh device pending wrapper roles changed')
}
