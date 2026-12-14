import 'fake-indexeddb/auto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { composeWorldMap, markerSearch, type WorldMapModLayer } from '../domain/world-map'
import { previewCrystalEdit } from '../interchange/crystal-edit'
import { catalogSnapshotKey } from '../interchange/identity'
import { CryKitDatabase, setDatabaseForTests } from '../persistence/database'
import { CURRENT_CATALOG, DEFAULT_CATALOG } from './bundled'
import { composeCatalogWorldMap, createWorldMapLoader, createMapModLayerLoader, loadMapGeometryTile, loadMapModLayer, loadWorldMap, validateWorldMapSource, worldMapImage, worldMapTargetRef } from './world-map'
import { encodeMapGeometry } from '../domain/map-geometry'
import { sha256 } from '../interchange/util'
import { BUNDLED_MOD_LIBRARY, STARTER_MOD_PROJECT_IDS } from './mod-library-metadata'
import acquisition from './world-acquisition-v1.json'
import manifestSource from './world-map.json'

beforeAll(() => { vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(manifestSource)))) })
afterAll(() => { vi.unstubAllGlobals() })

describe('bundled native world map and original mod source joining', () => {
  it('resolves every acquisition shop link to the seller at its native coordinates', () => {
    expect(manifestSource.source.world.sha256).toBe(acquisition.source.world.sha256)
    const markers = new Map(manifestSource.markers.map(marker => [marker.id, marker]))
    for (const shop of acquisition.entries.filter(entry => entry.kind === 'shop')) {
      const marker = markers.get(`base:entity:${shop.entityID}`)
      expect(marker).toMatchObject({ sourceId: 'base', kind: 'shop', x: shop.coord!.X, y: shop.coord!.Y, z: shop.coord!.Z, layer: expect.any(Number) })
    }
  })

  it('resolves trade, loan and mastery locations and keeps the original Reference identities', async () => {
    const manifest = await loadWorldMap()
    const map = composeCatalogWorldMap(manifest, [])
    const markers = new Map(map.markers.map(marker => [marker.entityId, marker]))
    const placements = acquisition.entries.filter(entry => entry.kind === 'craft' || (entry.kind === 'reward' && entry.family === 'equipment' &&
      (entry.conditions.some(condition => condition.type === 'IsJobMastered') || [177, 178].includes(entry.targetID))))
    expect(placements.length).toBeGreaterThan(0)
    for (const placement of placements) {
      const marker = markers.get(placement.entityID!)!
      expect(marker).toMatchObject({ sourceId: 'base', x: placement.coord!.X, y: placement.coord!.Y, z: placement.coord!.Z, layer: expect.any(Number) })
      const target = marker.targets.find(target => target.id === placement.targetID && target.family === placement.family)!
      expect(target).toBeDefined()
      if (placement.kind === 'craft') expect(target.name).toMatch(/\(NPC trade\)$/)
      else expect(marker.description).toContain(placement.entityID === 547 ? 'Equipment loan' : 'Class mastery reward')
    }
    const quizard = markers.get(3603)!
    const mail = quizard.targets.find(target => target.family === 'recipe' && target.id === 61)!
    expect(mail.name).toBe('Warrior Mail (NPC trade)')
    expect(worldMapTargetRef(mail, [CURRENT_CATALOG])?.entityId).toBe('base:recipe:61')
    expect(markerSearch(quizard, 'Warrior Mail')).toBe(true)
    expect(markerSearch(quizard, 'Warrior Seal')).toBe(true)
    const armorsmith = markers.get(401)!
    for (const query of ['Silver Cape', 'Silver Robe', 'Craftwork Robe', 'Silver Dust']) expect(markerSearch(armorsmith, query), query).toBe(true)
    expect(manifest.markers.find(marker => marker.entityId === 3603)?.targets.find(target => target.id === 61)?.name).toBe('Warrior Seal')
  })

  it('keeps native trade labels off unrelated worlds and overridden offers and materials', async () => {
    const manifest = await loadWorldMap()
    const find = (map: typeof manifest, layers: readonly WorldMapModLayer[]) => composeCatalogWorldMap(map, layers).markers.find(marker => marker.entityId === 3603)!
    const layer = (family: string, id: number) => ({
      sourceId: 'example', sourceName: 'Example', revisionId: 'v1', entities: [], warnings: [],
      definitions: [{ family, id, name: 'Mod offer', sourceId: 'example', sourceRevisionId: 'v1' }],
    })
    const replaced = find(manifest, [layer('recipe', 61)])
    expect(replaced.targets.find(target => target.id === 61)).toMatchObject({ sourceId: 'example', name: 'Mod offer' })
    expect(markerSearch(replaced, 'Warrior')).toBe(false)
    for (const id of [533, 564]) {
      const changed = find(manifest, [layer('equipment', id)])
      expect(changed.targets.find(target => target.id === 61)?.name).toBe('Warrior Seal')
    }
    const other = find({ ...manifest, source: { ...manifest.source, world: { sha256: 'unrelated' } } }, [])
    expect(other.targets.find(target => target.id === 61)?.name).toBe('Warrior Seal')
  })

  it('bounds simultaneous geometry downloads and drains queued requests', async () => {
    const fixtures = await Promise.all(manifestSource.layers[0]!.geometry.slice(1, 9).map(async original => {
      const bytes = encodeMapGeometry(new Uint8Array([0, 81, 0, 49, 31, 3]), original.bounds, 0)
      return { bytes, metadata: { ...original, size: bytes.length, sha256: await sha256(bytes), minY: 81, maxY: 84 } }
    }))
    let active = 0
    let maximum = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      active++; maximum = Math.max(maximum, active)
      await new Promise(resolve => setTimeout(resolve, 2))
      active--
      const fixture = fixtures.find(value => url.includes(value.metadata.file))!
      return new Response(fixture.bytes as BodyInit)
    }))
    try {
      const tiles = await Promise.all(fixtures.map(value => loadMapGeometryTile(value.metadata, 0)))
      expect(tiles).toHaveLength(fixtures.length)
      expect(new Set(tiles.map(tile => tile.bounds.z)).size).toBe(fixtures.length)
      expect(maximum).toBe(4)
      expect(active).toBe(0)
    } finally { vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(manifestSource)))) }
  })
  it('checks geometry bytes before use, retries failures and shares successful immutable tiles', async () => {
    const manifest = await loadWorldMap()
    const original = manifestSource.layers[0]!.geometry[0]!
    const bytes = encodeMapGeometry(new Uint8Array([0, 90, 0, 49, 31, 8]), original.bounds, 0)
    const metadata = { ...original, size: bytes.length, sha256: await sha256(bytes), minY: 90, maxY: 98 }
    const fetchTile = vi.fn().mockResolvedValueOnce(new Response(new Uint8Array(bytes.length))).mockResolvedValueOnce(new Response(bytes as BodyInit))
    vi.stubGlobal('fetch', fetchTile)
    try {
      await expect(loadMapGeometryTile(metadata, 0)).rejects.toThrow('integrity')
      const [a, b] = await Promise.all([loadMapGeometryTile(metadata, 0), loadMapGeometryTile(metadata, 0)])
      expect(a).toBe(b)
      expect(a.cells).toEqual(new Uint8Array([0, 90, 0, 49, 31, 8]))
      expect(fetchTile).toHaveBeenCalledTimes(2)
      await expect(loadMapGeometryTile(metadata, 1)).rejects.toThrow('layer differs')
      expect(() => validateWorldMapSource({ ...manifest, layers: [{ ...manifest.layers[0]!, geometry: [{ ...original, file: 'geometry-1-0-0.bin' }] }] })).toThrow('does not match')
    } finally { vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(manifestSource)))) }
  })
  it('loads each native atlas layer and rejects a changed executable or native definition snapshot', async () => {
    const manifest = await loadWorldMap()
    expect(manifest.layers.map(layer => layer.id)).toEqual([0, 1, 4, 5, 6, 7, 8, 9])
    expect(manifest.layers.every(layer => worldMapImage(layer) === worldMapImage(layer.id) && worldMapImage(layer).length > 0)).toBe(true)
    expect(() => validateWorldMapSource({ ...manifest, source: { ...manifest.source, gameExecutableSha256: '0'.repeat(64) } })).toThrow('does not match')
    expect(() => validateWorldMapSource({ ...manifest, source: { ...manifest.source, nativeContentDigest: '0'.repeat(64) } })).toThrow('does not match')
    expect(() => validateWorldMapSource({ ...manifest, layers: [{ id: 0, label: 'Damaged', image: '../private.png' }] })).toThrow('does not match')
  })

  it('places both GargoyleGuy NPCs independently of load order and keeps the missing biome explicit', async () => {
    const map = await loadWorldMap()
    const layers = await Promise.all(['all-maps', 'exp-lxp-limiters'].map(async key => {
      const source = BUNDLED_MOD_LIBRARY.find(mod => mod.key === key && mod.revisionId === 'v1')!
      expect(STARTER_MOD_PROJECT_IDS).not.toContain(source.id)
      return loadMapModLayer({ catalogId: source.id, catalogRevisionId: source.revisionId }, [])
    }))
    for (const order of [layers, [...layers].reverse()]) {
      const { markers } = composeWorldMap(map, order)
      const npcs = markers.filter(marker => marker.entityId === 5000)
      expect(npcs).toHaveLength(2)
      expect(npcs.find(marker => marker.name === 'Ulia')).toMatchObject({ id: 'crystal-project/mod/all-maps:entity:5000', x: -10, y: 99, z: 3, layer: 0, region: 'Spawning Meadows' })
      expect(npcs.find(marker => marker.name === 'Masa')).toMatchObject({ id: 'crystal-project/mod/exp-lxp-limiters:entity:5000', x: 99, y: 114, z: -36, layer: 0, layerFromSurface: true, biomeId: 0, region: null })
    }
    const moved = { ...layers[1]!, entities: [{ ...layers[1]!.entities[0], Coord: { X: 99, Y: 115, Z: -36 } }] }
    expect(composeWorldMap(map, [moved]).markers.find(marker => marker.name === 'Masa')?.layer).toBeNull()
  })

  it('joins imported original placements, preserving empty replacements and unknown coordinates', async () => {
    const database = new CryKitDatabase(`synthetic-map-joining-${crypto.randomUUID()}`)
    setDatabaseForTests(database)
    try {
      const source = { ID: 'synthetic-map-joining', Title: 'Synthetic Map', EditorVersion: 34, Equipment: [{ ID: 9000, Name: 'Synthetic map blade' }], Monsters: [{ ID: 9000, Name: 'Synthetic boss', IsBoss: true }], Troops: [{ ID: 9000, Name: 'Synthetic troop', Members: [{ MonsterID: 9000 }] }], Entities: [
        { ID: 87, Coord: { X: 1, Y: 100, Z: 1 }, BiomeID: 1, EntityType: 5, TreasureData: { LootType: 0, LootValue: 0 } },
        { ID: 900000, Coord: { X: 2, Y: 100, Z: 2 }, BiomeID: 1, EntityType: 5, TreasureData: { LootType: 2, LootValue: 9000 } },
        { ID: 900001, Coord: { X: 3, Y: 100, Z: 3 }, BiomeID: 1, EntityType: 2, SparkData: { TroopPages: [{ TroopID: 9000 }] } },
        { ID: 900002, Coord: { X: 4, Y: 100, Z: 4 }, BiomeID: 0, EntityType: 5, TreasureData: { LootType: 2, LootValue: 9000 } },
      ] }
      const preview = await previewCrystalEdit(new TextEncoder().encode(JSON.stringify(source)), 'synthetic.json')
      const catalog = preview.proposed.catalogs[0]!
      await database.sources.put(preview.proposed.sources[0]!)
      await database.catalogs.put({ key: catalogSnapshotKey(catalog.id, catalog.revisionId), id: catalog.id, revisionId: catalog.revisionId, checksum: catalog.checksum, snapshot: catalog })
      const layer = await loadMapModLayer({ catalogId: catalog.id, catalogRevisionId: catalog.revisionId }, [CURRENT_CATALOG, catalog])
      const result = composeWorldMap(await loadWorldMap(), [layer])
      const added = result.markers.filter(marker => marker.sourceId === catalog.id && marker.change === 'added')
      expect(added.some(marker => marker.kind === 'chest')).toBe(true)
      expect(added.some(marker => marker.kind === 'boss')).toBe(true)
      expect(added.find(marker => marker.entityId === 900002)).toMatchObject({ region: null, biomeId: 0, layer: null })
      expect(result.markers.filter(marker => marker.entityId === 87)).toHaveLength(1)
      expect(result.markers.find(marker => marker.entityId === 87)).toMatchObject({ change: 'modified', name: 'Empty chest', targets: [] })
      const blade = result.markers.find(marker => marker.entityId === 900000)!
      const ref = worldMapTargetRef(blade.targets[0]!, [CURRENT_CATALOG, catalog])
      expect(catalog.entities[ref!.entityId]?.name).toBe('Synthetic map blade')
      const changed = { ...catalog, revisionId: 'synthetic-updated' as typeof catalog.revisionId, checksum: 'sha256:different' }
      expect(worldMapTargetRef(blade.targets[0]!, [CURRENT_CATALOG, changed])).toBeUndefined()
      expect(worldMapTargetRef({ ...blade.targets[0]!, sourceRevisionId: 'sha256:unknown' }, [catalog])).toBeUndefined()
    } finally { setDatabaseForTests(undefined); await database.delete() }
  })

  it('reports an unavailable pinned source without substituting another project version', async () => {
    const result = await loadMapModLayer({ catalogId: 'crystal-edit:synthetic-unavailable' as never, catalogRevisionId: 'sha256:unavailable' as never }, [DEFAULT_CATALOG])
    expect(result.entities).toEqual([])
    expect(result.warnings.join(' ')).toContain('exact mod revision is unavailable')
  })

  it('reads imported originals at the selected revision and recovers after damaged source bytes are repaired', async () => {
    const database = new CryKitDatabase(`world-map-${crypto.randomUUID()}`)
    setDatabaseForTests(database)
    try {
      const projectId = `synthetic-map-${crypto.randomUUID()}`
      const source = (name: string) => new TextEncoder().encode(JSON.stringify({ ID: projectId, Title: 'Synthetic map mod', EditorVersion: 34, Equipment: [{ ID: 900, Name: name }], Entities: [{ ID: 5000, Coord: { X: 1, Y: 100, Z: 1 }, BiomeID: 1, EntityType: 5, TreasureData: { LootType: 2, LootValue: 900 } }] }))
      const older = await previewCrystalEdit(source('Older blade'), 'older.json')
      const newer = await previewCrystalEdit(source('Newer blade'), 'newer.json')
      for (const preview of [older, newer]) {
        const snapshot = preview.proposed.catalogs[0]!
        await database.catalogs.put({ key: catalogSnapshotKey(snapshot.id, snapshot.revisionId), id: snapshot.id, revisionId: snapshot.revisionId, checksum: snapshot.checksum, snapshot })
        await database.sources.put(preview.proposed.sources[0]!)
      }
      const oldCatalog = older.proposed.catalogs[0]!
      const newCatalog = newer.proposed.catalogs[0]!
      const oldPin = { catalogId: oldCatalog.id, catalogRevisionId: oldCatalog.revisionId }
      const newPin = { catalogId: newCatalog.id, catalogRevisionId: newCatalog.revisionId }
      const catalogs = [oldCatalog, newCatalog]
      const original = older.proposed.sources[0]!
      await database.sources.put({ ...original, bytes: new TextEncoder().encode('{}') })
      expect((await loadMapModLayer(oldPin, catalogs)).warnings.join(' ')).toContain('missing or damaged')
      await database.sources.put(original)
      const [oldLayer, newLayer] = await Promise.all([loadMapModLayer(oldPin, catalogs), loadMapModLayer(newPin, catalogs)])
      const manifest = await loadWorldMap()
      expect(composeWorldMap(manifest, [oldLayer]).markers.find(marker => marker.id === `${oldCatalog.id}:entity:5000`)?.name).toBe('Older blade')
      expect(composeWorldMap(manifest, [newLayer]).markers.find(marker => marker.id === `${newCatalog.id}:entity:5000`)?.name).toBe('Newer blade')
      expect(worldMapTargetRef(oldLayer.definitions[0]!, catalogs)?.catalogRevisionId).toBe(oldCatalog.revisionId)
    } finally {
      setDatabaseForTests(undefined)
      await database.delete()
    }
  })

  it('binds imported layer reuse to the exact captured reader and rejects retired cached or late results', async () => {
    const text = JSON.stringify({ ID: 'captured-map', Title: 'Captured map', EditorVersion: 34, Equipment: [{ ID: 900, Name: 'Captured blade' }], Entities: [{ ID: 5000, Coord: { X: 1, Y: 100, Z: 1 }, BiomeID: 1, EntityType: 5, TreasureData: { LootType: 2, LootValue: 900 } }] })
    const preview = await previewCrystalEdit(new TextEncoder().encode(text), 'captured.json')
    const catalog = preview.proposed.catalogs[0]!, pin = { catalogId: catalog.id, catalogRevisionId: catalog.revisionId }
    let current = true
    const assertCurrent = () => { if (!current) throw new Error('Captured reader retired') }
    const read = vi.fn(async () => ({ filename: 'captured.json', text }))
    const load = createMapModLayerLoader(read, assertCurrent)
    const first = await load(pin, [catalog])
    expect(first.entities).toHaveLength(1)
    expect(first.definitions[0]?.name).toBe('Captured blade')
    expect(await load(pin, [catalog])).toBe(first)
    expect(read).toHaveBeenCalledTimes(1)
    current = false
    await expect(load(pin, [catalog])).rejects.toThrow('Captured reader retired')
    const otherRead = vi.fn(async () => { throw new Error('Source unavailable in this profile') })
    expect((await createMapModLayerLoader(otherRead, () => {})(pin, [catalog])).warnings).toEqual(['Source unavailable in this profile'])
    expect(otherRead).toHaveBeenCalledTimes(1)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    current = true
    const late = createMapModLayerLoader(async () => { await gate; return { filename: 'captured.json', text } }, assertCurrent)(pin, [catalog])
    current = false; release()
    await expect(late).rejects.toThrow('Captured reader retired')
    const wrong = createMapModLayerLoader(async () => ({ filename: 'wrong.json', text: text.replace('captured-map', 'different-project') }), () => {})
    expect((await wrong(pin, [catalog])).warnings.join(' ')).toContain('identity does not match')
    expect((await loadMapModLayer(pin, [])).entities).toEqual([])
  })

  it('retries a rejected manifest load after its source becomes usable', async () => {
    const retryLoad = createWorldMapLoader()
    const fetchSource = vi.fn().mockResolvedValueOnce(new Response('Unavailable', { status: 503 })).mockResolvedValueOnce(new Response(JSON.stringify(manifestSource)))
    vi.stubGlobal('fetch', fetchSource)
    await expect(retryLoad()).rejects.toThrow('HTTP 503')
    expect((await retryLoad()).source.gameExecutableSha256).toBe(manifestSource.source.gameExecutableSha256)
    expect(fetchSource).toHaveBeenCalledTimes(2)
    expect(fetchSource.mock.calls[0]?.[0]).toBe(fetchSource.mock.calls[1]?.[0])
  })

  it('rejects malformed marker coordinates and lets a valid bundled source load on retry', async () => {
    const retryLoad = createWorldMapLoader()
    const malformed = { ...manifestSource, markers: [{ ...manifestSource.markers[0], x: 'unresolved' }] }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(malformed))).mockResolvedValueOnce(new Response(JSON.stringify(manifestSource))))
    await expect(retryLoad()).rejects.toThrow('malformed')
    expect((await retryLoad()).markers.length).toBeGreaterThan(0)
  })
})
