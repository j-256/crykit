import { type InventoryPositionId, type CharacterId, type CharacterSnapshotId, type BuildId, type BuildRevisionId, type ScenarioId, type ProgressRecordId, type TeamId } from '../../domain/types'
import { type EntityRouteNameResolver } from '../entity-route-names'
import { PUBLIC_SHARE_ROUTE_PREFIX, PUBLIC_SHARE_LIMITS } from '../../interchange/public-share-schema'
import { type Destination, type UnresolvedPageRoute, type PageRoute, PROGRESS_PAGES } from './types.ts'
import { MAX_ROUTE_LENGTH, recordId, recordKey, overlayStartsAt, decodeSegment, encodeIdentitySegment, encodeSegment, COLLECTION_ID_RESERVED_SEGMENTS } from './segments.ts'
import { parseEntityRefPath, formatEntityRefPath } from './entities.ts'

const REVISION_ID_RESERVED_SEGMENTS = new Set(['new'])

export function unresolved(requestedPath: string, recovery: Destination, reason: UnresolvedPageRoute['reason'] = 'unknown-route'): PageRoute {
  return { page: 'unresolved', requestedPath: requestedPath.slice(0, MAX_ROUTE_LENGTH), reason, recovery }
}

export function recoveryFor(segments: readonly string[]): Destination {
  const root = segments[0]
  return root === 'teams' || root === 'inventory' || root === 'characters' || root === 'progress' || root === 'reference' || root === 'mods' || root === 'map' || root === 'save-editor' ? root : 'builds'
}

export function parsePage(segments: readonly string[], requestedPath: string): { readonly page: PageRoute; readonly consumed: number; readonly legacy?: true } {
  const bad = (recovery = recoveryFor(segments), reason?: UnresolvedPageRoute['reason']) => ({ page: unresolved(requestedPath, recovery, reason), consumed: segments.length })
  const [root, action, key, tail] = segments
  if (root === 'party-plans') {
    if (overlayStartsAt(segments, 1)) return { page: { page: 'builds', view: 'teams' }, consumed: 1 }
    if (action === 'new') return { page: { page: 'builds', view: 'scenario-new' }, consumed: 2 }
    const scenarioId = recordId(action, 'scenario') as ScenarioId | undefined
    return scenarioId ? { page: { page: 'builds', view: 'scenario', scenarioId }, consumed: 2 } : bad()
  }
  if (root === 'builds') {
    if (overlayStartsAt(segments, 1)) return { page: { page: 'builds', view: 'library' }, consumed: 1 }
    if (action === 'new') return { page: { page: 'builds', view: 'build-new' }, consumed: 2 }
    if (action === 'revision') {
      const revisionId = recordId(key, 'buildRevision') as BuildRevisionId | undefined
      if (!revisionId) return bad()
      if (tail === 'record-current') return { page: { page: 'builds', view: 'record-current', revisionId }, consumed: 4 }
      if (tail === 'from') {
        const baseRevisionId = recordId(segments[4], 'buildRevision') as BuildRevisionId | undefined
        return baseRevisionId ? { page: { page: 'builds', view: 'revision-edit', revisionId, baseRevisionId }, consumed: 5 } : bad()
      }
      return { page: { page: 'builds', view: 'revision-edit', revisionId }, consumed: 3 }
    }
    if (action === 'compare' && key === 'r') {
      const leftRevisionId = recordId(tail, 'buildRevision') as BuildRevisionId | undefined
      const rightRevisionId = recordId(segments[4], 'buildRevision') as BuildRevisionId | undefined
      return leftRevisionId && rightRevisionId ? { page: { page: 'builds', view: 'compare-pair', leftRevisionId, rightRevisionId }, consumed: 5 } : bad()
    }
    const buildId = recordId(action, 'build') as BuildId | undefined
    if (buildId) {
      if (key === 'revisions' && tail === 'new') return { page: { page: 'builds', view: 'revision-new', buildId }, consumed: 4 }
      return { page: { page: 'builds', view: 'build', buildId }, consumed: 2 }
    }
  }
  if (root === 'inventory' && key === 'edit') {
    const positionId = recordId(action, 'inventory') as InventoryPositionId | undefined
    return positionId ? { page: { page: 'inventory', view: 'edit', positionId }, consumed: 3 } : bad()
  }
  if (root === 'progress' && action === 'records' && tail === 'edit') {
    const record = recordId(key, 'progress') as ProgressRecordId | undefined
    return record ? { page: { page: 'progress', view: 'edit', recordId: record }, consumed: 4 } : bad()
  }
  if (root === 'teams' && action === 'id' && !overlayStartsAt(segments, 2) && key !== 'edit' && key !== 'adopt') {
    const teamId = recordId(key, 'team') as TeamId | undefined
    if (!teamId) return bad()
    if (tail === 'edit' || tail === 'adopt') return { page: { page: 'teams', view: tail, teamId }, consumed: 4 }
    return { page: { page: 'teams', view: 'team', teamId }, consumed: 3 }
  }
  if (segments[0] === 'save-editor') return overlayStartsAt(segments, 1) ? { page: { page: 'save-editor' }, consumed: 1 } : bad('save-editor')
  if (segments[0] === 'map') return overlayStartsAt(segments, 1) ? { page: { page: 'map' }, consumed: 1 } : bad('map')
  if (segments[0] === 'mods') {
    if (overlayStartsAt(segments, 1)) return { page: { page: 'mods', view: 'library' }, consumed: 1 }
    if (segments[1] === 'editor' && overlayStartsAt(segments, 2)) return { page: { page: 'mods', view: 'editor' }, consumed: 2 }
    return bad('mods')
  }
  if (segments[0] === 'inventory') {
    if (overlayStartsAt(segments, 1)) return { page: { page: 'inventory', view: 'list' }, consumed: 1 }
    if (segments[1] === 'new') return { page: { page: 'inventory', view: 'new' }, consumed: 2 }
    if (segments[1] === 'events' && segments[2] === 'new') return { page: { page: 'inventory', view: 'event-new' }, consumed: 3 }
    if (segments[1] === 'items' && segments[3] === 'edit') {
      const positionId = decodeSegment(segments[2] ?? '')
      return positionId ? { page: { page: 'inventory', view: 'edit', positionId: positionId as InventoryPositionId }, consumed: 4 } : bad('inventory', 'malformed-identifier')
    }
    return bad('inventory')
  }
  if (segments[0] === 'characters') {
    if (overlayStartsAt(segments, 1)) return { page: { page: 'characters', view: 'list' }, consumed: 1 }
    if (segments[1] === 'new') return { page: { page: 'characters', view: 'new' }, consumed: 2 }
    // Both spellings share the same tab and action grammar after expanding the compact member key
    const compact = action === 'id' && key !== undefined && key !== 'current' && key !== 'history'
    const characterId = compact ? recordId(key, 'character') : decodeSegment(segments[1] ?? '')
    if (!characterId) return bad('characters', 'malformed-identifier')
    const offset = compact && tail === 'history' ? 1 : 0
    if (compact) {
      if (tail === 'history') segments = [root, key, ...segments.slice(3)]
      else if (tail === 'snapshots' && segments[4] !== 'new') segments = [root, key, 'history', ...segments.slice(3)]
      else segments = [root, key, 'current', ...segments.slice(3)]
    }
    const tab = segments[2]
    const currentPage = { page: 'characters', view: 'character', characterId: characterId as CharacterId, tab: 'current' } as const
    if (tab === undefined) return { page: currentPage, consumed: 2, legacy: true }
    if (tab === 'current') {
      if (overlayStartsAt(segments, 3)) return { page: currentPage, consumed: 3 }
      if (segments[3] === 'snapshots' && segments[4] === 'new') return { page: { page: 'characters', view: 'snapshot-new', characterId: characterId as CharacterId }, consumed: 5 }
      if (segments[3] === 'classes' && segments[4] === 'new') return { page: { page: 'characters', view: 'class-new', characterId: characterId as CharacterId }, consumed: 5 }
      if (segments[3] === 'classes') {
        const parsed = parseEntityRefPath(segments, 4)
        if (parsed && segments[4 + parsed.consumed] === 'edit') return { page: { page: 'characters', view: 'class-edit', characterId: characterId as CharacterId, ref: parsed.ref }, consumed: 5 + parsed.consumed }
      }
      if (segments[3] === 'skills' && segments[4] === 'screenshots') return { page: { page: 'characters', view: 'skill-screenshots', characterId: characterId as CharacterId }, consumed: 5 }
      const learningKind = segments[3] === 'skills' && (segments[4] === 'knowledge' || segments[4] === 'magic') ? segments[4] : undefined
      if (learningKind && segments[5] === 'new') return { page: { page: 'characters', view: 'learning-new', characterId: characterId as CharacterId, learningKind }, consumed: 6 }
      if (learningKind) {
        const parsed = parseEntityRefPath(segments, 5)
        if (parsed && segments[5 + parsed.consumed] === 'edit') return { page: { page: 'characters', view: 'learning-edit', characterId: characterId as CharacterId, learningKind, ref: parsed.ref }, consumed: 6 + parsed.consumed }
      }
    }
    if (tab === 'history') {
      if (overlayStartsAt(segments, 3)) return { page: { page: 'characters', view: 'character', characterId: characterId as CharacterId, tab }, consumed: 3 + offset }
      if (segments[3] === 'snapshots') {
        const snapshotId = compact ? recordId(segments[4], 'characterSnapshot') : decodeSegment(segments[4] ?? '')
        return snapshotId ? { page: { page: 'characters', view: 'snapshot', characterId: characterId as CharacterId, snapshotId: snapshotId as CharacterSnapshotId }, consumed: 5 + offset } : bad('characters', 'malformed-identifier')
      }
      if (segments[3] === 'compare') {
        if (overlayStartsAt(segments, 4)) return { page: { page: 'characters', view: 'snapshot-compare', characterId: characterId as CharacterId }, consumed: 4 + offset }
        const leftSnapshotId = compact ? recordId(segments[4], 'characterSnapshot') : decodeSegment(segments[4] ?? '')
        const rightSnapshotId = compact ? recordId(segments[5], 'characterSnapshot') : decodeSegment(segments[5] ?? '')
        return leftSnapshotId && rightSnapshotId ? { page: { page: 'characters', view: 'snapshot-pair', characterId: characterId as CharacterId, leftSnapshotId: leftSnapshotId as CharacterSnapshotId, rightSnapshotId: rightSnapshotId as CharacterSnapshotId }, consumed: 6 + offset } : bad('characters', 'malformed-identifier')
      }
    }
    return bad('characters', segments.some((segment) => segment === 'catalog' || segment === 'personal') ? 'malformed-entity-reference' : 'unknown-route')
  }
  if (segments[0] === 'builds') {
    if (segments[1] === undefined || segments[1] === 'library' && overlayStartsAt(segments, 2)) return { page: { page: 'builds', view: 'library' }, consumed: segments[1] ? 2 : 1 }
    if (segments[1] === 'library') {
      if (segments[2] === 'new') return { page: { page: 'builds', view: 'build-new' }, consumed: 3 }
      const buildId = decodeSegment(segments[2] ?? '')
      if (!buildId) return bad('builds', 'malformed-identifier')
      if (overlayStartsAt(segments, 3)) return { page: { page: 'builds', view: 'build', buildId: buildId as BuildId }, consumed: 3 }
      if (segments[3] === 'revisions') {
        if (segments[4] === 'new' && overlayStartsAt(segments, 5)) return { page: { page: 'builds', view: 'revision-new', buildId: buildId as BuildId }, consumed: 5 }
        const revisionId = decodeSegment(segments[4] ?? '')
        if (!revisionId) return bad('builds', 'malformed-identifier')
        if (overlayStartsAt(segments, 5)) return { page: { page: 'builds', view: 'revision', buildId: buildId as BuildId, revisionId: revisionId as BuildRevisionId }, consumed: 5 }
        if (segments[5] === 'record-current') return { page: { page: 'builds', view: 'record-current', buildId: buildId as BuildId, revisionId: revisionId as BuildRevisionId }, consumed: 6 }
        if (segments[5] === 'edit') {
          if (segments[6] === 'from') {
            const baseRevisionId = decodeSegment(segments[7] ?? '')
            return baseRevisionId ? { page: { page: 'builds', view: 'revision-edit', buildId: buildId as BuildId, revisionId: revisionId as BuildRevisionId, baseRevisionId: baseRevisionId as BuildRevisionId }, consumed: 8 } : bad('builds', 'malformed-identifier')
          }
          return { page: { page: 'builds', view: 'revision-edit', buildId: buildId as BuildId, revisionId: revisionId as BuildRevisionId }, consumed: 6 }
        }
      }
      return bad('builds')
    }
    if (segments[1] === 'teams') {
      if (overlayStartsAt(segments, 2)) return { page: { page: 'builds', view: 'teams' }, consumed: 2 }
      if (segments[2] === 'new') return { page: { page: 'builds', view: 'scenario-new' }, consumed: 3 }
      const scenarioId = decodeSegment(segments[2] ?? '')
      return scenarioId ? { page: { page: 'builds', view: 'scenario', scenarioId: scenarioId as ScenarioId }, consumed: 3 } : bad('builds', 'malformed-identifier')
    }
    if (segments[1] === 'compare') {
      if (overlayStartsAt(segments, 2)) return { page: { page: 'builds', view: 'compare' }, consumed: 2 }
      const leftRevisionId = decodeSegment(segments[2] ?? '')
      const rightRevisionId = decodeSegment(segments[3] ?? '')
      return leftRevisionId && rightRevisionId ? { page: { page: 'builds', view: 'compare-pair', leftRevisionId: leftRevisionId as BuildRevisionId, rightRevisionId: rightRevisionId as BuildRevisionId }, consumed: 4 } : bad('builds', 'malformed-identifier')
    }
    return bad('builds')
  }
  if (segments[0] === 'progress') {
    if (overlayStartsAt(segments, 1)) return { page: PROGRESS_PAGES[0].page, consumed: 1, legacy: true }
    const progressPage = PROGRESS_PAGES.find(entry => entry.segment === segments[1])
    if (progressPage && overlayStartsAt(segments, 2)) return { page: progressPage.page, consumed: 2 }
    if (segments[1] === 'new') return { page: { page: 'progress', view: 'new' }, consumed: 2 }
    const recordId = decodeSegment(segments[1] ?? '')
    return recordId && segments[2] === 'edit' ? { page: { page: 'progress', view: 'edit', recordId: recordId as ProgressRecordId }, consumed: 3 } : bad('progress', 'malformed-identifier')
  }
  if (segments[0] === 'reference') {
    if (overlayStartsAt(segments, 1)) return { page: { page: 'reference', view: 'list' }, consumed: 1 }
    if (segments[1] === 'promote') return { page: { page: 'reference', view: 'promote' }, consumed: 2 }
    const parsed = parseEntityRefPath(segments, 1)
    return parsed ? { page: { page: 'reference', view: 'detail', ref: parsed.ref }, consumed: 1 + parsed.consumed } : bad('reference', 'malformed-entity-reference')
  }
  if (segments[0] === 'teams') {
    if (overlayStartsAt(segments, 1)) return { page: { page: 'teams', view: 'list' }, consumed: 1 }
    if (segments[1] === 'new' && overlayStartsAt(segments, 2)) return { page: { page: 'teams', view: 'new' }, consumed: 2 }
    const teamId = decodeSegment(segments[1] ?? '') as TeamId | undefined
    if (!teamId) return bad('teams', 'malformed-identifier')
    if (segments[2] === 'edit' && overlayStartsAt(segments, 3)) return { page: { page: 'teams', view: 'edit', teamId }, consumed: 3 }
    if (segments[2] === 'adopt' && overlayStartsAt(segments, 3)) return { page: { page: 'teams', view: 'adopt', teamId }, consumed: 3 }
    return overlayStartsAt(segments, 2) ? { page: { page: 'teams', view: 'team', teamId }, consumed: 2 } : bad('teams')
  }
  if (segments[0] === 'settings') {
    const section = segments[1]
    if (section !== 'account' && section !== 'playthrough' && section !== 'data' && section !== 'game-setup' && section !== 'history' && section !== 'storage' && section !== 'credits') return bad('inventory')
    if (section === 'data' && segments[2] === 'import') {
      const previewId = decodeSegment(segments[3] ?? '')
      return previewId ? { page: { page: 'settings', section, previewId }, consumed: 4 } : bad('inventory', 'malformed-identifier')
    }
    return overlayStartsAt(segments, 2) ? { page: { page: 'settings', section }, consumed: 2 } : bad('inventory')
  }
  return bad()
}

export function formatPage(page: PageRoute, resolveName: EntityRouteNameResolver): string {
  if (page.page === 'save-editor') return '/save-editor'
  if (page.page === 'map') return '/map'
  if (page.page === 'mods') return page.view === 'editor' ? '/mods/editor' : '/mods'
  if (page.page === 'teams') return page.view === 'list' ? '/teams' : page.view === 'new' ? '/teams/new' : `/teams/id/${recordKey(page.teamId, 'team')}${page.view === 'adopt' ? '/adopt' : page.view === 'edit' ? '/edit' : ''}`
  if (page.page === 'hosted-share') return `/s/${page.shareId}`
  if (page.page === 'share') {
    if (!/^[A-Za-z0-9_-]+$/.test(page.encoded) || PUBLIC_SHARE_ROUTE_PREFIX.length + page.encoded.length > PUBLIC_SHARE_LIMITS.url) throw new Error('Share route is invalid')
    return `${PUBLIC_SHARE_ROUTE_PREFIX.slice(1)}${page.encoded}`
  }
  if (page.page === 'inventory') {
    if (page.view === 'new') return '/inventory/new'
    if (page.view === 'event-new') return '/inventory/events/new'
    if (page.view === 'edit') return `/inventory/${recordKey(page.positionId, 'inventory')}/edit`
    return '/inventory'
  }
  if (page.page === 'characters') {
    if (page.view === 'new') return '/characters/new'
    if (page.view === 'list') return '/characters'
    const root = `/characters/id/${recordKey(page.characterId, 'character')}`
    if (page.view === 'snapshot-new') return `${root}/snapshots/new`
    if (page.view === 'snapshot') return `${root}/snapshots/${recordKey(page.snapshotId, 'characterSnapshot')}`
    if (page.view === 'snapshot-compare') return `${root}/history/compare`
    if (page.view === 'snapshot-pair') return `${root}/history/compare/${recordKey(page.leftSnapshotId, 'characterSnapshot')}/${recordKey(page.rightSnapshotId, 'characterSnapshot')}`
    if (page.view === 'skill-screenshots') return `${root}/skills/screenshots`
    if (page.view === 'class-new') return `${root}/classes/new`
    if (page.view === 'class-edit') return `${root}/classes/${formatEntityRefPath(page.ref, resolveName)}/edit`
    if (page.view === 'learning-new') return `${root}/skills/${page.learningKind}/new`
    if (page.view === 'learning-edit') return `${root}/skills/${page.learningKind}/${formatEntityRefPath(page.ref, resolveName)}/edit`
    return page.tab === 'history' ? `${root}/history` : root
  }
  if (page.page === 'builds') {
    if (page.view === 'library') return '/builds'
    if (page.view === 'build-new') return '/builds/new'
    if (page.view === 'build') return `/builds/${recordKey(page.buildId, 'build')}`
    if (page.view === 'revision-new') return `/builds/${recordKey(page.buildId, 'build')}/revisions/new`
    if (page.view === 'revision') return `/builds/library/${encodeIdentitySegment(page.buildId, COLLECTION_ID_RESERVED_SEGMENTS)}/revisions/${encodeIdentitySegment(page.revisionId, REVISION_ID_RESERVED_SEGMENTS)}`
    if (page.view === 'revision-edit' || page.view === 'record-current') {
      // Preserve the owner constraint on incoming legacy links until the workspace validates it
      if (page.buildId) {
        const root = `/builds/library/${encodeIdentitySegment(page.buildId, COLLECTION_ID_RESERVED_SEGMENTS)}/revisions/${encodeIdentitySegment(page.revisionId, REVISION_ID_RESERVED_SEGMENTS)}`
        if (page.view === 'record-current') return `${root}/record-current`
        return `${root}/edit${page.baseRevisionId ? `/from/${encodeSegment(page.baseRevisionId)}` : ''}`
      }
      const root = `/builds/revision/${recordKey(page.revisionId, 'buildRevision')}`
      if (page.view === 'record-current') return `${root}/record-current`
      return page.baseRevisionId ? `${root}/from/${recordKey(page.baseRevisionId, 'buildRevision')}` : root
    }
    if (page.view === 'teams') return '/party-plans'
    if (page.view === 'scenario-new') return '/party-plans/new'
    if (page.view === 'scenario') return `/party-plans/${recordKey(page.scenarioId, 'scenario')}`
    if (page.view === 'compare-pair') return `/builds/compare/r/${recordKey(page.leftRevisionId, 'buildRevision')}/${recordKey(page.rightRevisionId, 'buildRevision')}`
    return '/builds/compare'
  }
  if (page.page === 'progress') {
    if (page.view === 'new') return '/progress/new'
    if (page.view === 'edit') return `/progress/records/${recordKey(page.recordId, 'progress')}/edit`
    const progressPage = PROGRESS_PAGES.find(entry => entry.page.view === page.view)!
    return `/progress/${progressPage.segment}`
  }
  if (page.page === 'reference') {
    if (page.view === 'promote') return '/reference/promote'
    if (page.view === 'detail') return `/reference/${formatEntityRefPath(page.ref.kind === 'catalog' ? resolveName.sourceRef?.(page.ref) ?? page.ref : page.ref, resolveName)}`
    return '/reference'
  }
  if (page.page === 'settings') return `/settings/${page.section}${'previewId' in page ? `/import/${encodeSegment(page.previewId)}` : ''}`
  return page.requestedPath.startsWith('/') ? page.requestedPath : '/inventory'
}
