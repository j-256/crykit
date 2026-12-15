import { describe, expect, it } from 'vitest'
import type { CatalogRef, EntityRef } from '../domain/types'
import type { AppRoute, PageRoute } from './navigation'
import { formatAppRoute, isReferenceResearchRoute, isRouteWithin, parentRoute, parseAppRoute, routeDestination, routeForDestination, routeTitle } from './navigation'
import { PUBLIC_SHARE_LIMITS, PUBLIC_SHARE_ROUTE_PREFIX } from '../interchange/public-share-schema'
import { DEFAULT_CATALOG } from '../catalog/bundled'
import { createEntityRouteNameResolver, entityRouteSlug, isEntityRouteSlug, MAX_ENTITY_SLUG_LENGTH } from './entity-route-names'
import { MAX_ID_LENGTH } from '../domain/limits'

const catalogRef = { kind: 'catalog' as const, catalogId: 'pack / alpha', catalogRevisionId: 'revision:1', entityId: 'item ? one' } as EntityRef
const personalRef = { kind: 'personal' as const, definitionId: 'personal / one' } as EntityRef

function route(page: PageRoute): AppRoute {
  return { page, overlays: [], query: {} }
}

function expectRoundTrip(value: AppRoute) {
  expect(parseAppRoute(formatAppRoute(value))).toEqual(value)
}

describe('semantic navigation routes', () => {
  it('uses exact current pins with stable IDs and descriptive final segments', () => {
    for (const [id, path] of [
      ['base:item:203', 'item/203/quintar-berries'],
      ['base:item:18', 'item/18/tonic'],
    ]) {
      const detail = route({ page: 'reference', view: 'detail', ref: { kind: 'catalog', catalogId: DEFAULT_CATALOG.id, catalogRevisionId: DEFAULT_CATALOG.revisionId, entityId: id as CatalogRef['entityId'] } })
      expect(formatAppRoute(detail)).toBe(`#/reference/crystal-project/vanilla/v4/${path}`)
      expectRoundTrip(detail)
    }
  })

  it('keeps an item observation on its parent page with a single exact source', () => {
    const detail = '#/reference/crystal-project/vanilla/v4/item/18/tonic'
    const parent = parseAppRoute(detail + '?q=tonic')
    const stock = parseAppRoute(detail + '/stock?page.q=tonic')
    expect(stock).toEqual({ ...parent, overlays: [{ kind: 'stock' }] })
    expect(routeTitle(stock)).toBe('Inventory observation | CryKit')
    expect(parentRoute(stock)).toEqual(parent)
    expectRoundTrip(stock)
    const stockSlug = formatAppRoute(stock, () => 'Stock')
    expect(stockSlug).toContain('/%73tock/stock')
    expect(parseAppRoute(stockSlug)).toEqual(stock)
    const team = parseAppRoute('#/teams/id/~sample/stock/crystal-project/vanilla/v4/item/18/tonic')
    expect(team.overlays).toEqual([{ kind: 'stock', ref: (parent.page as { ref: EntityRef }).ref }])
    expectRoundTrip(team)
    expectRoundTrip({ ...parseAppRoute('#/party-plans'), overlays: [{ kind: 'stock', ref: personalRef }, { kind: 'search', query: 'tonic' }] })
    expectRoundTrip({ ...parseAppRoute('#/builds/revision/~checkpoint'), overlays: [{ kind: 'stock', ref: catalogRef }] })
    const inventory = parseAppRoute('#/inventory/stock/personal/blade?page.q=short&page.filter=Owned')
    expect(inventory.page).toEqual({ page: 'inventory', view: 'list' })
    expect(inventory.overlays).toEqual([{ kind: 'stock', ref: { kind: 'personal', definitionId: 'blade' } }])
    expect(parentRoute(inventory)).toEqual(parseAppRoute('#/inventory?q=short&filter=Owned'))
    expectRoundTrip(inventory)
    expect(isRouteWithin(parent, stock)).toBe(false)
    expect(isRouteWithin(parseAppRoute(detail + '/stock/search'), stock)).toBe(true)
    for (const hash of [
      '#/reference/stock', detail + '/stock/personal/other', detail + '/stock/stock',
      '#/teams/id/~sample/stock', '#/party-plans/stock', '#/teams/stock/personal/blade',
      '#/inventory/stock', '#/inventory/new/stock/personal/blade', '#/builds/new/stock/personal/blade', '#/share/v1/ABCD/stock/personal/blade',
    ]) expect(parseAppRoute(hash).page.page, hash).toBe('unresolved')
  })

  it('opens a gear count sheet only on planning pages without putting the list or counts in the address', () => {
    for (const parent of ['#/teams/id/~sample', '#/party-plans', '#/inventory', '#/builds/revision/~checkpoint']) {
      const sheet = parseAppRoute(parent + '/stock/counts?page.q=blade')
      expect(sheet.overlays).toEqual([{ kind: 'stock', counts: true }])
      expect(routeTitle(sheet)).toBe('Count gear | CryKit')
      expect(parentRoute(sheet)).toEqual(parseAppRoute(parent + '?q=blade'))
      expectRoundTrip(sheet)
      expectRoundTrip({ ...sheet, overlays: [...sheet.overlays, { kind: 'search', query: 'sword' }] })
    }
    for (const hash of ['#/inventory/new', '#/teams', '#/builds/new', '#/reference/personal/blade', '#/share/v1/ABCD', '#/inventory/stock/counts']) {
      expect(parseAppRoute(hash + '/stock/counts').page.page, hash).toBe('unresolved')
    }
    expect(parseAppRoute('#/inventory/stock/personal/counts').overlays).toEqual([{ kind: 'stock', ref: { kind: 'personal', definitionId: 'counts' } }])
  })

  it('rejects historical aliases and keeps unknown supported source revisions exact', () => {
    for (const hash of ['#/reference/catalog/v1/mod/project/equipment/3/definition', '#/reference/catalog/crystal-project-public-starter/catalog-v3/base/item/203/name']) expect(parseAppRoute(hash).page.page).toBe('unresolved')
    const detail = route({ page: 'reference', view: 'detail', ref: { kind: 'catalog', catalogId: DEFAULT_CATALOG.id, catalogRevisionId: 'v99', entityId: 'base:item:203' } as CatalogRef })
    expect(formatAppRoute(detail)).toBe('#/reference/crystal-project/vanilla/v99/item/203/definition')
    expectRoundTrip(detail)
  })

  it('routes the save editor and its overlays without treating it as build research', () => {
    const editor = routeForDestination('save-editor')
    expect(formatAppRoute(editor)).toBe('#/save-editor')
    expect(parseAppRoute('#/save-editor')).toEqual(editor)
    expect(routeDestination(editor)).toBe('save-editor')
    expect(routeTitle(editor)).toBe('Save Editor | CryKit')
    expect(isReferenceResearchRoute(editor)).toBe(false)
    const search = parseAppRoute('#/save-editor/search?q=tonic')
    expect(search).toMatchObject({ page: { page: 'save-editor' }, overlays: [{ kind: 'search', query: 'tonic' }] })
    expect(parentRoute(search)).toEqual(editor)
    expect(parseAppRoute('#/save-editor/unknown').page).toMatchObject({ page: 'unresolved', recovery: 'save-editor' })
  })

  it('discards setup and mod choices while retaining destinations through search overlays', () => {
    const hash = '#/map?gameSetup=synthetic-setup&layer=caves&marker=chest%3A123&mods=first&mods=second'
    const map = parseAppRoute(hash)
    expect(map).toEqual({ page: { page: 'map' }, overlays: [], query: { layer: ['caves'], marker: ['chest:123'] } })
    expect(formatAppRoute(map)).toBe('#/map?marker=chest%3A123&layer=caves')
    expect(formatAppRoute({ ...map, query: { ...map.query, mods: ['none'], mod: ['a@v1'], setup: ['a'], gameSetup: ['local'] } })).toBe(formatAppRoute(map))
    expect(routeDestination(map)).toBe('map')
    expect(routeTitle(map)).toBe('World Map | CryKit')
    expect(formatAppRoute(routeForDestination('map'))).toBe('#/map')
    const searching = parseAppRoute('#/map/search?page.gameSetup=synthetic-setup&page.marker=chest%3A123&q=tonic')
    expect(searching).toMatchObject({ page: { page: 'map' }, overlays: [{ kind: 'search', query: 'tonic' }], query: { marker: ['chest:123'] } })
    expect(parentRoute(searching)).toEqual({ page: { page: 'map' }, overlays: [], query: { marker: ['chest:123'] } })
    expect(parseAppRoute('#/map/unknown').page).toEqual({ page: 'unresolved', requestedPath: '/map/unknown', reason: 'unknown-route', recovery: 'map' })
  })

  it('allows view-only map research while preserving build draft guards for editing routes', () => {
    expect(isReferenceResearchRoute(parseAppRoute('#/map?marker=chest%3A123'))).toBe(true)
    expect(isReferenceResearchRoute(parseAppRoute('#/reference'))).toBe(true)
    expect(isReferenceResearchRoute(parseAppRoute('#/map/search?q=tonic'))).toBe(false)
    expect(isReferenceResearchRoute(parseAppRoute('#/reference/promote'))).toBe(false)
    expect(isReferenceResearchRoute(parseAppRoute('#/mods/editor'))).toBe(false)
  })

  it('uses readable entity segments while retaining exact catalog and revision pins', () => {
    for (const entityId of ['mod:moonlight-project:ability:565', 'base:item:18', 'base:ability:28', 'base:monster:179:mode:Chaos']) {
      const ref = { kind: 'catalog', catalogId: 'fixture', catalogRevisionId: 'revision-a', entityId } as CatalogRef
      const value = route({ page: 'reference', view: 'detail', ref })
      expect(formatAppRoute(value)).toBe(`#/reference/local/catalog/fixture/revision-a/entries/${encodeURIComponent(entityId)}/definition`)
      expectRoundTrip(value)
    }
    for (const entityId of Object.keys(DEFAULT_CATALOG.entities)) {
      expectRoundTrip(route({ page: 'reference', view: 'detail', ref: { kind: 'catalog', catalogId: DEFAULT_CATALOG.id, catalogRevisionId: DEFAULT_CATALOG.revisionId, entityId: entityId as CatalogRef['entityId'] } }))
    }
  })

  it('keeps the exact numeric identity independent of the readable slug', () => {
    const root = '#/reference/crystal-project/vanilla/v4/'
    expect(formatAppRoute(parseAppRoute(`${root}recipe/61/warrior-seal`))).toBe(`${root}recipe/61/warrior-mail`)
    expect(formatAppRoute(parseAppRoute(`${root}recipe/44/silver-robe`))).toBe(`${root}recipe/44/silver-cape`)
    for (const id of [259, 305]) {
      const url = `${root}monster/${id}/astley`
      expect(formatAppRoute(parseAppRoute(url))).toBe(url)
    }
    const desert = route({ page: 'reference', view: 'detail', ref: { kind: 'catalog', catalogId: DEFAULT_CATALOG.id, catalogRevisionId: DEFAULT_CATALOG.revisionId, entityId: 'base:monster:316' as CatalogRef['entityId'] } })
    expect(formatAppRoute(desert)).toBe(`${root}monster/316/brutish-quintar-desert`)
    expect(parseAppRoute(`${root}monster/316/completely-wrong-name`)).toEqual(desert)
    expect(formatAppRoute(parseAppRoute(`${root}monster/316/completely-wrong-name`))).toBe(formatAppRoute(desert))
    const red = parseAppRoute(`${root}monster/57/brutish-quintar-desert`)
    expect(formatAppRoute(red)).toBe(`${root}monster/57/brutish-quintar-red`)
    for (const path of ['monster/316', 'item/tonic', 'mod/moonlight-project/ability/565', 'entries/foreign-record', 'monster/316/bad%2Fslug', 'monster/316/%00', 'monster/316/%E0%A4%A', 'monster/316/' + 'a'.repeat(MAX_ENTITY_SLUG_LENGTH + 1)]) expect(parseAppRoute(root + path).page.page).toBe('unresolved')
  })

  it('resolves names from exact imported revisions and keeps action-shaped names out of overlays', () => {
    const ref = { kind: 'catalog', catalogId: 'synthetic-import', catalogRevisionId: 'r1', entityId: 'foreign:record:1' } as CatalogRef
    const imported = { ...DEFAULT_CATALOG, id: ref.catalogId, revisionId: ref.catalogRevisionId, entities: { [ref.entityId]: { ...DEFAULT_CATALOG.entities['base:item:18']!, id: ref.entityId, name: 'Café / Wind & Rain' } } }
    const otherRevision = { ...imported, revisionId: 'r2' as CatalogRef['catalogRevisionId'], entities: { [ref.entityId]: { ...imported.entities[ref.entityId]!, name: 'Another name' } } }
    const resolveName = createEntityRouteNameResolver([otherRevision, imported])
    const detail = route({ page: 'reference', view: 'detail', ref })
    const hash = formatAppRoute(detail, resolveName)
    expect(hash).toContain('/entries/foreign%3Arecord%3A1/cafe-wind-rain')
    expect(parseAppRoute(hash)).toEqual(detail)
    expect(resolveName({ ...ref, catalogRevisionId: 'missing' as CatalogRef['catalogRevisionId'] })).toBeUndefined()
    for (const name of ['edit', 'search', 'field', 'correct', 'definitions']) {
      const editor = { ...detail, overlays: [{ kind: 'search' as const, query: '' }] }
      const formatted = formatAppRoute(editor, () => name)
      expect(parseAppRoute(formatted)).toEqual(editor)
      expect(formatted).toContain(`/foreign%3Arecord%3A1/%${name.charCodeAt(0).toString(16).toUpperCase()}${name.slice(1)}`)
    }
    expect(entityRouteSlug('東京の風')).toBe('東京の風')
    expect(entityRouteSlug('?!')).toBe('definition')
    expect(entityRouteSlug('x'.repeat(MAX_ENTITY_SLUG_LENGTH + 1))).toHaveLength(MAX_ENTITY_SLUG_LENGTH)
    const unicodeBoundary = entityRouteSlug('a' + '\u{10400}'.repeat(MAX_ENTITY_SLUG_LENGTH))
    expect(isEntityRouteSlug(unicodeBoundary)).toBe(true)
    expect(() => encodeURIComponent(unicodeBoundary)).not.toThrow()
  })

  it('keeps action words and escaped data distinct from entity path boundaries', () => {
    for (const entityId of ['base:class:edit', 'base:item:stock', 'base:ability:search', 'base:mechanic:stat:field', 'base:passive:0:mode:correct', 'mod:pick:ability:0', 'mod:definitions:ability:search', 'mod:project%3A%2Fname:ability:0', 'mod:project / name:ability:0']) {
      const ref = { kind: 'catalog', catalogId: 'fixture / catalog', catalogRevisionId: 'revision:1', entityId } as CatalogRef
      const detail: AppRoute = { ...route({ page: 'reference', view: 'detail', ref }), overlays: [{ kind: 'search', query: 'cost' }] }
      expectRoundTrip(detail)
      expectRoundTrip(route({ page: 'characters', view: 'class-edit', characterId: 'character' as never, ref }))
      expectRoundTrip(route({ page: 'characters', view: 'learning-edit', characterId: 'character' as never, learningKind: 'knowledge', ref }))
    }
    const ref = { kind: 'catalog', catalogId: 'fixture', catalogRevisionId: 'revision-a', entityId: 'base:ability:search' } as CatalogRef
    expect(formatAppRoute(route({ page: 'reference', view: 'detail', ref }))).toContain('/entries/base%3Aability%3Asearch/definition')
  })

  it('retains arbitrary imported IDs through an explicit opaque identity segment', () => {
    for (const entityId of ['item ? one', 'foreign:record:1', 'base::partial', 'base', 'constructor:record', 'id / value']) {
      const ref = { ...catalogRef, entityId } as CatalogRef
      const value = route({ page: 'reference', view: 'detail', ref })
      expect(formatAppRoute(value)).toContain(`/entries/${encodeURIComponent(entityId)}`)
      expectRoundTrip(value)
    }
  })

  it('rejects retired entity encodings and malformed structured identities', () => {
    const root = '#/reference/catalog/fixture/revision-a/'
    for (const identity of ['mod%3Amoonlight-project%3Aability%3A565', 'base%3Aitem%3Atonic', 'base/ability', 'mod/project/ability', 'base/ability/%E0%A4%A', 'base/ability/a%3Ab', 'base/ability/%00', 'id/base%3Aitem%3Atonic', 'constructor/record/1']) {
      expect(parseAppRoute(root + identity).page).toMatchObject({ page: 'unresolved', reason: 'malformed-entity-reference' })
    }
    expect(parseAppRoute(`${root}base/ability/${'a'.repeat(MAX_ID_LENGTH + 1)}`).page.page).toBe('unresolved')
    expect(parseAppRoute(`${root}base/ability/${'a'.repeat(MAX_ID_LENGTH)}`).page.page).toBe('unresolved')
  })

  it('canonicalizes the Playthrough settings shortcut without opening a Game Setup editor', () => {
    const playthrough = parseAppRoute('#/settings/game-setup?scope=playthrough')
    expect(playthrough).toEqual({ page: { page: 'settings', section: 'playthrough' }, overlays: [], query: {}, legacy: true })
    expect(formatAppRoute(playthrough)).toBe('#/settings/playthrough')
    expect(parseAppRoute('#/settings/game-setup?gameSetup=synthetic-revision')).toEqual({ page: { page: 'settings', section: 'game-setup' }, overlays: [], query: { gameSetup: ['synthetic-revision'] } })
  })

  it('gives Progress pages explicit paths and canonicalizes the root to the first page', () => {
    const root = parseAppRoute('#/progress')
    expect(root).toMatchObject({ page: { page: 'progress', view: 'list' }, legacy: true })
    expect(formatAppRoute(root)).toBe('#/progress/seals')
    expect(formatAppRoute(routeForDestination('progress'))).toBe('#/progress/seals')
    for (const [segment, view] of [['seals', 'list'], ['unlocks', 'unlocks'], ['summons', 'summons'], ['quintar', 'quintar']]) {
      const hash = `#/progress/${segment}`
      expect(parseAppRoute(hash)).toEqual(route({ page: 'progress', view } as PageRoute))
      expect(formatAppRoute(parseAppRoute(hash))).toBe(hash)
    }
    expect(formatAppRoute(parseAppRoute('#/progress/search?q=crystal'))).toBe('#/progress/seals/search?q=crystal')
    expect(parseAppRoute('#/progress/seals/extra').page.page).toBe('unresolved')
    expectRoundTrip(route({ page: 'progress', view: 'edit', recordId: 'seals' as never }))
    expect(parentRoute(parseAppRoute('#/progress/record/edit'))?.page).toEqual({ page: 'progress', view: 'list' })
  })

  it('allows long shared snapshots and their search overlay while retaining ordinary route bounds', () => {
    const shared = route({ page: 'share', encoded: 'a'.repeat(40_000), version: 6 })
    expectRoundTrip(shared)
    expect(parseAppRoute('#/share/v6/abc').page).toEqual({ page: 'share', encoded: 'abc', version: 6 })
    expect(formatAppRoute(parseAppRoute('#/share/v6/abc'))).toBe('#/share/v6/abc')
    expectRoundTrip({ ...shared, overlays: [{ kind: 'search', query: 'sword' }] })
    expect(parentRoute(shared)?.page).toEqual({ page: 'builds', view: 'library' })
    expect(parseAppRoute(`${PUBLIC_SHARE_ROUTE_PREFIX}${'a'.repeat(PUBLIC_SHARE_LIMITS.url)}`).page.page).toBe('unresolved')
    expect(parseAppRoute(`#/reference?q=${'a'.repeat(20_000)}`).page.page).toBe('unresolved')
    for (const hash of ['#/share/v7/abc', '#/share/v6/', '#/share/v6/a%2Fb', '#/share/v6/abc/extra']) expect(parseAppRoute(hash).page.page).toBe('unresolved')
  })
  it('rejects retired public share versions without retaining their payloads or overlays', () => {
    for (const version of [0, 1, 2, 3, 4, 5]) {
      for (const suffix of ['', '/search?q=private', '/inventory/equipment']) {
        const retired = parseAppRoute(`#/share/v${version}/private_snapshot${suffix}`)
        expect(retired.page).toMatchObject({ page: 'unresolved', requestedPath: '/share', recovery: 'builds' })
        expect(retired.overlays).toEqual([])
        expect(retired.query).toEqual({})
        expect(JSON.stringify(retired)).not.toContain('private_snapshot')
      }
    }
  })
  it('round-trips every page and action identity', () => {
    const pages = [
      { page: 'map' },
      { page: 'save-editor' },
      { page: 'mods', view: 'library' },
      { page: 'mods', view: 'editor' },
      { page: 'inventory', view: 'list' },
      { page: 'inventory', view: 'new' },
      { page: 'inventory', view: 'event-new' },
      { page: 'inventory', view: 'edit', positionId: 'position / one' },
      { page: 'characters', view: 'list' },
      { page: 'characters', view: 'new' },
      { page: 'characters', view: 'character', characterId: 'character / one', tab: 'current' },
      { page: 'characters', view: 'snapshot-new', characterId: 'character / one' },
      { page: 'characters', view: 'snapshot', characterId: 'character / one', snapshotId: 'snapshot / one' },
      { page: 'characters', view: 'snapshot-compare', characterId: 'character / one' },
      { page: 'characters', view: 'snapshot-pair', characterId: 'character / one', leftSnapshotId: 'snapshot / one', rightSnapshotId: 'snapshot / two' },
      { page: 'characters', view: 'skill-screenshots', characterId: 'character / one' },
      { page: 'characters', view: 'class-new', characterId: 'character / one' },
      { page: 'characters', view: 'class-edit', characterId: 'character / one', ref: catalogRef },
      { page: 'characters', view: 'learning-new', characterId: 'character / one', learningKind: 'knowledge' },
      { page: 'characters', view: 'learning-edit', characterId: 'character / one', learningKind: 'magic', ref: personalRef },
      { page: 'teams', view: 'list' },
      { page: 'teams', view: 'new' },
      { page: 'teams', view: 'team', teamId: 'team / one' },
      { page: 'teams', view: 'edit', teamId: 'team / one' },
      { page: 'teams', view: 'adopt', teamId: 'team / one' },
      { page: 'builds', view: 'library' },
      { page: 'builds', view: 'build-new' },
      { page: 'builds', view: 'build', buildId: 'build / one' },
      { page: 'builds', view: 'revision-new', buildId: 'build / one' },
      { page: 'builds', view: 'revision', buildId: 'build / one', revisionId: 'revision / one' },
      { page: 'builds', view: 'revision-edit', buildId: 'build / one', revisionId: 'revision / one', baseRevisionId: 'base / one' },
      { page: 'builds', view: 'record-current', buildId: 'build / one', revisionId: 'revision / one' },
      { page: 'builds', view: 'teams' },
      { page: 'builds', view: 'scenario-new' },
      { page: 'builds', view: 'scenario', scenarioId: 'scenario / one' },
      { page: 'builds', view: 'compare' },
      { page: 'builds', view: 'compare-pair', leftRevisionId: 'left / one', rightRevisionId: 'right / two' },
      { page: 'progress', view: 'list' },
      { page: 'progress', view: 'unlocks' },
      { page: 'progress', view: 'quintar' },
      { page: 'progress', view: 'new' },
      { page: 'progress', view: 'edit', recordId: 'record / one' },
      { page: 'reference', view: 'list' },
      { page: 'reference', view: 'detail', ref: catalogRef },
      { page: 'reference', view: 'detail', ref: personalRef },
      { page: 'reference', view: 'promote' },
      { page: 'settings', section: 'data' },
      { page: 'settings', section: 'data', previewId: 'preview / one' },
      { page: 'settings', section: 'playthrough' },
      { page: 'settings', section: 'game-setup' },
      { page: 'settings', section: 'history' },
      { page: 'settings', section: 'storage' },
      { page: 'settings', section: 'credits' },
    ] as unknown as PageRoute[]
    for (const page of pages) expectRoundTrip(route(page))
  })

  it('round-trips record identities that equal reserved route words', () => {
    const pages = [
      ...['new', 'search', 'stock', 'pick', 'definitions', 'corrections', 'correct'].flatMap((id) => [
        { page: 'characters', view: 'character', characterId: id, tab: 'current' },
        { page: 'builds', view: 'build', buildId: id },
        { page: 'builds', view: 'scenario', scenarioId: id },
        { page: 'progress', view: 'edit', recordId: id },
      ]),
      { page: 'builds', view: 'revision', buildId: 'build', revisionId: 'new' },
      ...['search', 'stock', 'pick', 'definitions'].map((id) => ({ page: 'characters', view: 'snapshot-pair', characterId: 'character', leftSnapshotId: id, rightSnapshotId: 'right' })),
      ...['search', 'stock', 'pick', 'definitions'].map((id) => ({ page: 'builds', view: 'compare-pair', leftRevisionId: id, rightRevisionId: 'right' })),
    ] as unknown as PageRoute[]

    for (const page of pages) {
      const formatted = formatAppRoute(route(page))
      expect(formatted).toContain(page.page === 'builds' && page.view === 'revision' ? '%6Eew' : '/~')
      expectRoundTrip(route(page))
    }
  })

  it('parses search overlays after page prefixes without accepting extra path segments', () => {
    expect(parseAppRoute('#/mods/search?q=RevealStatsAuto')).toMatchObject({ page: { page: 'mods', view: 'library' }, overlays: [{ kind: 'search', query: 'RevealStatsAuto' }] })
    expect(parseAppRoute('#/mods/unrecognized').page).toMatchObject({ page: 'unresolved', recovery: 'mods' })
    expect(parseAppRoute('#/inventory/search?q=sword')).toMatchObject({ page: { page: 'inventory', view: 'list' }, overlays: [{ kind: 'search', query: 'sword' }] })
    expect(parseAppRoute('#/reference/search?q=sword')).toMatchObject({ page: { page: 'reference', view: 'list' }, overlays: [{ kind: 'search', query: 'sword' }] })
    expect(parseAppRoute('#/characters/character-example/current/search')).toMatchObject({ page: { page: 'characters', view: 'character', characterId: 'character-example', tab: 'current' }, overlays: [{ kind: 'search' }] })
    expect(parseAppRoute('#/inventory/unknown/search').page.page).toBe('unresolved')
    expect(parseAppRoute('#/characters/character/history/compare/search?q=staff')).toMatchObject({ page: { page: 'characters', view: 'snapshot-compare' }, overlays: [{ kind: 'search', query: 'staff' }] })
    for (const hash of ['#/characters/c/history/snapshots/%E0%A4%A', '#/characters/c/history/compare/a', '#/characters/c/history/compare/a/b/extra']) expect(parseAppRoute(hash).page.page).toBe('unresolved')
    expect(parentRoute(parseAppRoute('#/characters/c/history/snapshots/s'))?.page).toEqual({ page: 'characters', view: 'character', characterId: 'c', tab: 'history' })
    expect(parentRoute(parseAppRoute('#/characters/c/history/compare/a/b'))?.page).toEqual({ page: 'characters', view: 'character', characterId: 'c', tab: 'history' })
  })

  it('canonicalizes character roots and rejects removed character subpages', () => {
    const root = parseAppRoute('#/characters/character-example')
    expect(root).toMatchObject({ page: { page: 'characters', view: 'character', characterId: 'character-example', tab: 'current' }, legacy: true })
    expect(formatAppRoute(root)).toBe('#/characters/id/~character-example')
    for (const section of ['classes', 'knowledge', 'magic']) expect(parseAppRoute(`#/characters/character-example/${section}`).page.page).toBe('unresolved')
  })

  it('round-trips picker and editor descendants with every parent query intact', () => {
    const value: AppRoute = {
      page: { page: 'characters', view: 'snapshot-new', characterId: 'character one' } as unknown as PageRoute,
      overlays: [
        { kind: 'definition-picker', fieldKey: 'slot:accessory / one', query: 'ward', resultLimit: 300 },
        { kind: 'definition-editor', mode: 'new' },
        { kind: 'search', query: 'other' },
      ],
      query: { category: ['Accessory'], source: ['source / one'] },
    }
    expectRoundTrip(value)
    expect(formatAppRoute(value)).toContain('/snapshots/new/pick/slot/')
  })

  it('allows personal editors and rejects catalog cloning and invalid picker identities', () => {
    const referenceOverride: AppRoute = {
      page: { page: 'reference', view: 'detail', ref: catalogRef },
      overlays: [{ kind: 'definition-editor', mode: 'override', ref: personalRef }],
      query: {},
    }
    expectRoundTrip(referenceOverride)
    expect(parseAppRoute(formatAppRoute({ ...referenceOverride, overlays: [{ kind: 'definition-editor', mode: 'override', ref: catalogRef }] })).page.page).toBe('unresolved')
    expect(parseAppRoute('#/inventory/pick/nope').page.page).toBe('unresolved')
    expect(parseAppRoute('#/inventory/new/pick/item-definition').page.page).toBe('inventory')
  })

  it('round trips growth pickers and their class editors only on Reference detail pages', () => {
    const detail = route({ page: 'reference', view: 'detail', ref: personalRef })
    const picker = { kind: 'definition-picker', fieldKey: 'growth-class-2', query: 'Synthetic', resultLimit: 100 } as const
    expectRoundTrip({ ...detail, overlays: [picker] })
    expectRoundTrip({ ...detail, overlays: [picker, { kind: 'definition-editor', mode: 'new' }] })
    expectRoundTrip({ ...detail, overlays: [picker, { kind: 'definition-editor', mode: 'override', ref: personalRef }] })
    for (const fieldKey of ['growth-class-0', 'growth-class-01', 'growth-class-2extra', 'primary-class']) {
      expect(parseAppRoute(formatAppRoute({ ...detail, overlays: [{ ...picker, fieldKey }] })).page.page).toBe('unresolved')
    }
    expect(parseAppRoute('#/reference/pick/growth-class-1').page.page).toBe('unresolved')
  })

  it('rejects removed correction routes', () => {
    for (const hash of ['#/reference/corrections', '#/settings/data/corrections', '#/reference/correct/personal/example', '#/reference/correct/catalog/a/revisions/b/entities/c/field']) expect(parseAppRoute(hash).page.page).toBe('unresolved')
  })

  it('rejects overlay shapes and disabled picker actions that no view can render', () => {
    const rejected = [
      '#/inventory/events/new/pick/item-reference',
      '#/characters/character/classes/personal/class/edit/pick/class-reference',
      '#/characters/character/knowledge/personal/node/edit/pick/node-reference',
      '#/progress/record/edit/pick/class-reference',
      '#/inventory/search/search',
      '#/inventory/new/pick/item-definition/pick/item-definition',
      '#/inventory/search/definitions/override/personal/definition',
      '#/inventory/definitions/new',
      '#/builds/library/new/pick/primary-class/definitions/new',
      '#/builds/library/build/revisions/new/pick/primary-class/definitions/new',
    ]
    for (const hash of rejected) expect(parseAppRoute(hash).page.page).toBe('unresolved')

    const pickerWithSearchEditor = parseAppRoute('#/inventory/new/pick/item-definition/definitions/new/search/definitions/new')
    expect(pickerWithSearchEditor.page).toEqual({ page: 'inventory', view: 'new' })
    expect(pickerWithSearchEditor.overlays.map((overlay) => overlay.kind)).toEqual(['definition-picker', 'definition-editor', 'search', 'definition-editor'])
    expect(parseAppRoute('#/inventory/events/new/pick/event-item-reference').page).toEqual({ page: 'inventory', view: 'event-new' })
  })

  it('handles empty locations and prototype-shaped query keys without throwing', () => {
    for (const hash of ['', '#', '#/']) {
      expect(parseAppRoute(hash)).toMatchObject({ page: { page: 'builds', view: 'library' }, legacy: true })
    }
    expect(() => parseAppRoute('#/inventory?__proto__=x&constructor=y&prototype=z')).not.toThrow()
    expect(parseAppRoute('#/inventory?__proto__=x&constructor=y&prototype=z').query).toEqual(Object.fromEntries([['__proto__', ['x']], ['constructor', ['y']], ['prototype', ['z']]]))
  })

  it('returns one semantic parent at a time', () => {
    const nested: AppRoute = {
      page: { page: 'builds', view: 'revision-new', buildId: 'build-1' } as unknown as PageRoute,
      overlays: [{ kind: 'definition-picker', fieldKey: 'primary-class', query: '', resultLimit: 100 }, { kind: 'search', query: 'Warrior' }],
      query: {},
    }
    const picker = parentRoute(nested)!
    const editor = parentRoute(picker)!
    expect(picker.overlays).toHaveLength(1)
    expect(editor.page).toEqual({ page: 'builds', view: 'revision-new', buildId: 'build-1' })
    expect(parentRoute(editor)?.page).toEqual({ page: 'builds', view: 'build', buildId: 'build-1' })
    expect(parentRoute(parseAppRoute('#/settings/data'))?.page).toEqual({ page: 'builds', view: 'library' })
    expect(parseAppRoute('#/unknown').page).toMatchObject({ page: 'unresolved', recovery: 'builds' })
    expect(parseAppRoute('#/inventory/unknown').page).toMatchObject({ page: 'unresolved', recovery: 'inventory' })
  })
})

it('routes hosted opaque shares without interpreting them as portable or private content', () => {
  const id = 'AAAAAAAAAAAAAAAAAAAAAA'
  const route = parseAppRoute(`#/s/${id}`)
  expect(route.page).toEqual({ page: 'hosted-share', shareId: id })
  expect(formatAppRoute(route)).toBe(`/s/${id}`)
  for (const suffix of ['short', `${id}/private`, 'AAAAAAAAAAAAAAAAAAAAAB']) expect(parseAppRoute(`#/s/${suffix}`).page.page).toBe('unresolved')
})

it('round-trips clean kind hints and strips non-authoritative share query and fragment data', () => {
  for (const id of ['Abc0123-_xy', 'AAAAAAAAAAAAAAAAAAAAAA']) for (const [prefix, kind] of [['b', 'build'], ['t', 'team'], ['s', undefined]] as const) {
    const value = parseAppRoute(`/${prefix}/${id}?private=discard#ignored`)
    expect(value).toEqual({ page: { page: 'hosted-share', shareId: id, ...(kind ? { kind } : {}) }, overlays: [], query: {} })
    expect(formatAppRoute(value)).toBe(`/${prefix}/${id}`)
    expect(parseAppRoute(formatAppRoute(value))).toEqual(value)
    expect(parseAppRoute(`/${prefix}/${id}/extra`).page.page).toBe('unresolved')
  }
})

describe('compact record links', () => {
  const key = 'ABEiM0RVZneImaq7zN3u_w'
  const uuid = '00112233-4455-6677-8899-aabbccddeeff'

  it('preserves every UUID byte and keeps opaque imports distinct', () => {
    expect(parseAppRoute(`#/builds/revision/${key}`).page).toEqual({ page: 'builds', view: 'revision-edit', revisionId: 'buildRevision_' + uuid })
    for (const hash of [
      `#/builds/revision/${key}/from/~source`, `#/builds/revision/${key}/record-current?member=${key}`,
      `#/builds/new?setup=${key}`, `#/party-plans/new?revision=${key}`, `#/party-plans/${key}`,
      `#/teams/id/${key}/edit`, `#/teams/id/~${key}`, '#/teams/id/~~old', '#/builds/~old%20%2F%201',
      `#/inventory/${key}/edit`, `#/progress/records/${key}/edit`, `#/characters/id/${key}/history/compare/~a/~b`,
    ]) {
      const parsed = parseAppRoute(hash)
      expect(parsed.page.page).not.toBe('unresolved')
      expect(formatAppRoute(parsed)).toBe(hash)
    }
    expect(parseAppRoute(`#/teams/${key}`).page).toEqual(parseAppRoute(`#/teams/id/~${key}`).page)
    expect(formatAppRoute(parentRoute(parseAppRoute(`#/builds/revision/${key}/record-current?member=${key}`))!)).toBe(`#/builds/revision/${key}`)
    expect(parseAppRoute('#/builds/compare/r/~left').page.page).toBe('unresolved')
    expect(parseAppRoute(`#/builds/revision/${key.slice(0, -1)}x`).page.page).toBe('unresolved')
  })

  it('protects drafts across tab and checkpoint changes while permitting picker descendants', () => {
    const sheet = parseAppRoute('#/characters/id/~rowan')
    expect(isRouteWithin(parseAppRoute('#/characters/id/~rowan/history'), sheet)).toBe(false)
    expect(isRouteWithin(parseAppRoute('#/characters/id/~rowan/pick/slot/hand'), sheet)).toBe(true)
    expect(isRouteWithin(parseAppRoute('#/builds/revision/~a/from/~b'), parseAppRoute('#/builds/revision/~a'))).toBe(false)
  })

  it('preserves source-qualified destinations and complete fallback pins through overlays', () => {
    const source = 'ce1-' + 'a'.repeat(64)
    const hash = `#/map/imported/${source}/5000/search?page.x=-12&page.z=4.5&page.layer=4&q=ore`
    const parsed = parseAppRoute(hash)
    expect(parsed.query).toEqual({
      marker: [`crystal-project/imported/${source}:entity:5000`],
      x: ['-12'], z: ['4.5'], layer: ['4'],
    })
    expect(formatAppRoute(parsed)).toBe(hash)
    expect(formatAppRoute(parentRoute(parsed)!)).toBe(`#/map/imported/${source}/5000?x=-12&z=4.5&layer=4`)
    for (const path of ['base/1', 'region/1', 'mod/example-a/5000', 'mod/example-a/5000?x=124&z=-87&layer=1']) {
      expect(formatAppRoute(parseAppRoute('#/map/' + path))).toBe('#/map/' + path)
    }
    expect(formatAppRoute(parseAppRoute('#/map?marker=base%3Aentity%3A590&layer=0'))).toBe('#/map/base/590?layer=0')
    expect(formatAppRoute(parseAppRoute('#/map/base/1?mod=a@v1&mods=none&setup=private'))).toBe('#/map/base/1')
    for (const bad of ['marker=region%3A1', 'layer=0&layer=1', 'mod=' + 'a'.repeat(4097), 'mod=a@v1&'.repeat(257), 'x=2&z=1&layer=1']) {
      expect(parseAppRoute('#/map/base/1?' + bad).page.page).toBe('unresolved')
    }
    expect(parseAppRoute('#/map/mod/a/1?x=1&z=2').page.page).toBe('unresolved')
    for (const bad of ['x=1', 'z=2', 'x=1&x=3&z=1', 'x=&z=3', 'x=NaN&z=4', 'x=0&z=Infinity', 'x=1&z=1&layer=0']) {
      expect(parseAppRoute('#/map/mod/a/1?' + bad + '&layer=1').page.page).toBe('unresolved')
    }
  })
})
