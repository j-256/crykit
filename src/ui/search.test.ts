import { describe, expect, it } from 'vitest'
import { CURRENT_CATALOG, DEFAULT_CATALOG } from '../catalog/bundled'
import { nativeSourceRecord } from '../domain/native-game'
import { CRYSTAL_EDIT_CATALOG_SCHEMA } from '../domain/catalog-schemas'
import type {
  CatalogClaim,
  CatalogEntity,
  CatalogId,
  CatalogRevisionId,
  CatalogSnapshot,
  EntityId,
  Timestamp,
} from '../domain/types'
import {
  aggregateKnowledgeCounts,
  buildFacetOptions,
  referenceFilterOptions,
  withRequiredMod,
  buildReferenceSearchItems,
  decodeReferenceEntityKey,
  encodeReferenceEntityKey,
  findReferenceSearchItem,
  partitionPersonalDefinitionOptions,
  partitionReferenceItems,
  personalDefinitionCategoryValues,
  personalDefinitionFacetValues,
  projectReferenceEntity,
} from './search'
import { EQUIPMENT_CATEGORIES, EQUIPMENT_CATEGORY_KEY, referenceCategoryKey } from './reference-categories'

const importedAt = '2026-09-24T00:00:00.000Z' as Timestamp

function entity(id: string, values: Partial<CatalogEntity> & Pick<CatalogEntity, 'kind' | 'name'>): CatalogEntity {
  return {
    id: id as EntityId,
    aliases: [],
    fields: {},
    sources: [],
    ...values,
  }
}

function catalog(entities: readonly CatalogEntity[], claims: readonly CatalogClaim[] = []): CatalogSnapshot {
  return {
    id: 'pack:alpha' as CatalogId,
    revisionId: 'r:1' as CatalogRevisionId,
    schemaVersion: '1.0.0',
    checksum: 'synthetic',
    importedAt,
    applicability: { state: 'unknown' },
    rights: { state: 'known', value: 'Synthetic test fixture' },
    entities: Object.fromEntries(entities.map((value) => [value.id, value])),
    claims,
  }
}

describe('reference search projection', () => {
  const spear = entity('spear', {
    kind: 'item',
    name: 'Alpha Spear',
    aliases: ['Field lance'],
    rawDescription: 'Balanced reach weapon',
    fields: {
      Category: { state: 'known', value: 'Weapon' },
      Effect: { state: 'known', value: 'Poison on every hit' },
    },
    sources: [{ sourceId: 'equipment-sheet', locator: 'Items!A2' }],
  })
  const mantle = entity('mantle', {
    kind: 'passive',
    name: 'Beta Mantle',
    fields: { category: { state: 'known', value: 'Defense' } },
    ppCost: { state: 'known', value: 4 },
  })
  const echo = entity('echo', {
    kind: 'passive',
    name: 'Echo Ward',
    fields: { category: { state: 'unknown', reason: 'Missing label' } },
    ppCost: { state: 'conflicting', claims: [
      { value: 3, sources: [{ sourceId: 'sheet-a' }] },
      { value: 7, sources: [{ sourceId: 'sheet-b' }] },
    ] },
  })
  const snapshot = catalog([echo, mantle, spear], [{
    entityId: spear.id,
    field: 'Location',
    value: { state: 'unknown', reason: 'Not documented' },
    sources: [{ sourceId: 'locations-sheet' }],
  }])
  const items = buildReferenceSearchItems([snapshot])

  it('finds a trade by output, input, shop, location, and original name without renaming the source', () => {
    const records = ['base:recipe:61', 'base:equipment:564', 'base:equipment:533', 'base:recipe:44', 'base:equipment:177', 'base:equipment:178']
      .map(id => projectReferenceEntity(CURRENT_CATALOG, CURRENT_CATALOG.entities[id]!))
    const filters = { query: '', kinds: [], categories: [], sources: [] }
    const search = (query: string) => partitionReferenceItems(records, { ...filters, query }).confirmed.map(row => row.title)
    expect(search('npc trade warrior mail')).toEqual(['Warrior Mail'])
    expect(search('Warrior Seal Quizard')).toEqual(['Warrior Mail'])
    expect(search('trade Jade Cavern')).toEqual(['Warrior Mail'])
    expect(search('Warrior Seal mastery reward')).toEqual(['Warrior Seal'])
    expect(search('silver robe')).toEqual(['Silver Cape'])
    expect(search('silver dust armorsmith')).toEqual(['Silver Cape'])
    expect(search('borrow boomer treasury')).toEqual(['Boomer Sword', 'Boomer Shield'])
    expect(search('boomer trade')).toEqual([])
    expect(records[0]!.entity.name).toBe('Warrior Seal')
    expect(records[0]!.trade?.result.id).toBe('base:equipment:533')
    expect(partitionReferenceItems(records, { ...filters, kinds: ['recipe'], categories: [referenceCategoryKey('Recipes')] }).confirmed.map(row => row.title)).toEqual(['Warrior Mail', 'Silver Cape'])
  })

  it('keeps unverified recipe labels distinct in imported and mixed libraries', () => {
    const record = entity('local', { kind: 'recipe', name: 'Warrior Seal', fields: { Category: { state: 'known', value: 'Recipes' } } })
    const imported = projectReferenceEntity(catalog([record]), record)
    const native = projectReferenceEntity(CURRENT_CATALOG, CURRENT_CATALOG.entities['base:recipe:61']!)
    const filters = { query: '', kinds: [], categories: [], sources: [] }
    expect(imported.title).toBe(record.name)
    expect(imported.trade).toBeUndefined()
    expect(partitionReferenceItems([imported], { ...filters, query: 'npc trade' }).confirmed).toEqual([])
    expect(referenceFilterOptions([imported], [], filters).recipeLabel).toBe('Recipes')
    expect(referenceFilterOptions([native], [], filters).recipeLabel).toBe('NPC trades')
    const mixed = referenceFilterOptions([native, imported], [], filters)
    expect(mixed.recipeLabel).toBe('NPC trades & recipes')
    expect(mixed.categoryLabel(referenceCategoryKey('Recipes'))).toBe('NPC trades & recipes')
    const other = entity('other', { kind: 'recipe', name: 'Soup', fields: { Category: { state: 'known', value: 'Cooking' } } })
    const separate = referenceFilterOptions([native, projectReferenceEntity(catalog([other]), other)], [], filters)
    expect(separate.recipeLabel).toBe('NPC trades & recipes')
    expect(separate.categoryLabel(referenceCategoryKey('Recipes'))).toBe('NPC trades')
  })

  it('finds definitions by a combination of name, type and recorded labels', () => {
    const search = (query: string) => partitionReferenceItems(items, { query, kinds: [], categories: [], sources: [] }).confirmed.map(item => item.entity.id)
    expect(search('item field lance')).toEqual(['spear'])
    expect(search('defense passive mantle')).toEqual(['mantle'])
    expect(search('passive field lance')).toEqual([])
    const record = entity('hood', { kind: 'item', name: "Cleric's Hood" })
    const filters = { query: 'clerics hood item', kinds: [], categories: [], sources: [] }
    expect(partitionReferenceItems(buildReferenceSearchItems([catalog([record])]), filters).confirmed).toHaveLength(1)
    expect(partitionPersonalDefinitionOptions([{ ...record, sourceLabel: 'Personal' }], filters).confirmed).toHaveLength(1)
  })

  it('uses the exact source and monster location to separate repeated names', () => {
    const records = ['base:monster:179', 'base:monster:318'].map(id => projectReferenceEntity(CURRENT_CATALOG, CURRENT_CATALOG.entities[id]!))
    const filters = { query: 'woke qui overpass', kinds: [], categories: [], sources: [] }
    expect(partitionReferenceItems(records, filters).confirmed.map(item => item.entity.id)).toEqual(['base:monster:318'])
    expect(partitionReferenceItems(records, { ...filters, query: 'Woke Record #179' }).confirmed.map(item => item.entity.id)).toEqual(['base:monster:179'])
  })

  it('distinguishes the two final battles while keeping exact names searchable', () => {
    const records = ['base:monster:259', 'base:monster:305'].map(id => projectReferenceEntity(CURRENT_CATALOG, CURRENT_CATALOG.entities[id]!))
    expect(records.map(record => record.title)).toEqual(['Astley · Final battle', 'Astley · Proof of Merit'])
    expect(records.every(record => record.context === 'Level 57 · The New World (Castle)')).toBe(true)
    const filters = { query: 'Astley', kinds: [], categories: [], sources: [] }
    expect(partitionReferenceItems(records, filters).confirmed).toEqual(records)
    expect(partitionReferenceItems(records, { ...filters, query: 'Astley proof' }).confirmed.map(item => item.entity.id)).toEqual(['base:monster:305'])
  })

  it('indexes admitted explanations and directions without changing native source records', () => {
    const shard = CURRENT_CATALOG.entities['base:item:22']!
    const before = JSON.stringify(shard)
    const item = projectReferenceEntity(CURRENT_CATALOG, shard)
    expect(item.projection.text).toMatchObject({ state: 'known', value: expect.stringContaining('the roof of the gaea shrine') })
    const sword = projectReferenceEntity(CURRENT_CATALOG, CURRENT_CATALOG.entities['base:equipment:0']!)
    expect(sword.projection.text).toMatchObject({ state: 'known', value: expect.stringContaining('nans knick knacks') })
    const imported = projectReferenceEntity({ ...CURRENT_CATALOG, checksum: 'synthetic-import' }, shard)
    expect(imported.projection.text).toMatchObject({ state: 'known', value: expect.not.stringContaining('the roof of the gaea shrine') })
    expect(JSON.stringify(shard)).toBe(before)
    for (const source of shard.sources) expect(source.sourceId).not.toContain('fandom.com')
  })

  it('searches names, aliases, and raw text without treating normalized effects as labels', () => {
    expect(partitionReferenceItems(items, { query: 'field lance', kinds: [], categories: [], sources: [] }).confirmed.map((item) => item.entity.id)).toEqual(['spear'])
    expect(partitionReferenceItems(items, { query: 'balanced reach', kinds: [], categories: [], sources: [] }).confirmed.map((item) => item.entity.id)).toEqual(['spear'])
    const effectSearch = partitionReferenceItems(items, { query: 'poison', kinds: [], categories: [], sources: [] })
    expect(effectSearch.confirmed).toEqual([])
    expect(effectSearch.possible).toEqual([])
  })

  it('replaces the fallback source in search and filters without modifying the cached definition', () => {
    const source = projectReferenceEntity(CURRENT_CATALOG, CURRENT_CATALOG.entities['base:monster:179']!)
    const linked = withRequiredMod(source, 'Synthetic expansion')
    const search = (query: string) => partitionReferenceItems([source, linked], { query, kinds: [], categories: [], sources: [] }).confirmed
    expect(search('base game')).toEqual([source])
    expect(search('synthetic expansion')).toEqual([linked])
    expect(linked.projection.mods).toEqual({ state: 'known', value: ['Synthetic expansion'] })
    expect(source.projection.mods).toEqual({ state: 'known', value: ['Base game'] })
  })

  it('offers the base game once and keeps exact citations searchable only through existing source filters', () => {
    const context = { query: '', kinds: [], categories: [], sources: [] }
    const base = buildReferenceSearchItems([CURRENT_CATALOG]).filter(item => item.audience === 'default')
    const filters = referenceFilterOptions(base, [], context)
    expect(filters.libraryOptions).toEqual([])
    expect(filters.fieldFacetOptions.mods).toEqual([{ value: 'Base game', count: base.length }])
    const standard = partitionReferenceItems(base, { ...context, mods: ['Base game'] })
    expect(standard.confirmed.map(item => item.key)).toEqual(base.map(item => item.key))
    expect(standard.possible).toEqual([])
    const shard = base.find(item => item.entity.id === 'base:item:22')!
    const wiki = 'https://crystal-project.fandom.com/wiki/Gaea_Shard?oldid=7599'
    expect(shard.sources).toContain(wiki)
    expect(partitionReferenceItems(base, { ...context, sources: [wiki] }).confirmed.map(item => item.key)).toEqual([shard.key])
    expect(partitionReferenceItems([shard], { ...context, sources: [`https://example.invalid/?source=${wiki}`] }).confirmed).toEqual([])
    const native = shard.sources.find(source => source.startsWith('native-game:'))!
    for (const source of [CURRENT_CATALOG.id, native]) {
      expect(partitionReferenceItems(base, { ...context, sources: [source] }).confirmed.map(item => item.key)).toEqual(standard.confirmed.map(item => item.key))
    }
  })

  it('uses one choice per imported catalog alongside custom definitions and keeps mod projects under Mod', () => {
    const research = { ...snapshot, id: `crystal-project/imported/research1-${'a'.repeat(64)}` as CatalogId, schemaVersion: '1.1.0' }
    const workbook = { ...snapshot, id: `crystal-project/imported/xlsx1-${'b'.repeat(64)}` as CatalogId, schemaVersion: 'xlsx-v2' }
    const mod = { ...catalog([entity('bonus', { name: 'Bonus', kind: 'passive', fields: { 'Source mod': { state: 'known', value: 'Test pack' } } })]), id: `crystal-project/imported/ce1-${'c'.repeat(64)}` as CatalogId, schemaVersion: CRYSTAL_EDIT_CATALOG_SCHEMA }
    const records = buildReferenceSearchItems([research, workbook, mod])
    const personal = [{ name: 'Custom spear', aliases: [], kind: 'item' as const, sourceLabel: 'Custom revision 1' }]
    const context = { query: 'spear', kinds: [], categories: [], sources: [research.id] }
    const filters = referenceFilterOptions(records, personal, context)
    expect(filters.libraryOptions).toEqual([
      { value: 'Personal definitions', label: 'Custom definitions', count: 1 },
      { value: research.id, label: 'Research data', count: 1 },
      { value: workbook.id, label: 'Workbook', count: 1 },
    ])
    expect(filters.fieldFacetOptions.mods).toEqual([{ value: 'Test pack', count: 0 }])
    expect(partitionReferenceItems(records, context).confirmed.map(item => item.catalog.id)).toEqual([research.id])
    expect(partitionPersonalDefinitionOptions(personal, context).confirmed).toEqual([])
    expect(partitionPersonalDefinitionOptions(personal, { ...context, sources: ['Personal definitions'] }).confirmed).toEqual(personal)
  })

  it('keeps same-name imports distinct without treating unclassified records as native', () => {
    const copies = ['a', 'b'].map(key => ({
      ...catalog([CURRENT_CATALOG.entities['base:system:0']!]),
      id: `crystal-project/imported/research1-${key.repeat(64)}` as CatalogId,
      legacy: { catalog_id: 'Test project' },
    }))
    const records = buildReferenceSearchItems(copies)
    const context = { query: '', kinds: [], categories: [], sources: [] }
    const { fieldFacetOptions, libraryOptions } = referenceFilterOptions(records, [], context)
    expect(fieldFacetOptions.mods).toEqual([])
    expect(libraryOptions.map(option => option.value)).toEqual(copies.map(copy => copy.id))
    expect(new Set(libraryOptions.map(option => option.label)).size).toBe(copies.length)
    for (const option of libraryOptions) {
      expect(option.label).toContain('Test project')
      expect(partitionReferenceItems(records, { ...context, sources: [option.value] }).confirmed.map(item => item.catalog.id)).toEqual([option.value])
    }
  })

  it('counts confirmed matches under the other filters and keeps same-filter alternatives reachable', () => {
    const options = referenceFilterOptions(items, [
      { name: 'Personal mantle', aliases: [], kind: 'item', sourceLabel: 'Personal definitions' },
    ], { query: 'mantle', kinds: ['item'], categories: [], sources: [] })
    expect(options.kindOptions).toEqual([{ value: 'item', count: 1 }, { value: 'passive', count: 1 }])
    expect(options.libraryOptions.find(option => option.value === 'Personal definitions')?.count).toBe(1)
    expect(options.libraryOptions.find(option => option.value === snapshot.id)?.count).toBe(0)
    expect(options.libraryOptions.some(option => option.value === 'equipment-sheet')).toBe(false)
    const filtered = referenceFilterOptions(items, [], { query: '', kinds: ['passive'], categories: [referenceCategoryKey('Defense')], sources: [] })
    expect(filtered.kindOptions).toContainEqual({ value: 'passive', count: 1 })
    expect(filtered.categoryOptions).toContainEqual({ value: referenceCategoryKey('Defense'), count: 1 })
    expect(filtered.categoryOptions).not.toContainEqual({ value: referenceCategoryKey('Weapon'), count: 1 })
  })

  it('combines facets with OR within a facet and AND across facets', () => {
    const partition = partitionReferenceItems(items, {
      query: '',
      kinds: ['item', 'passive'],
      categories: [referenceCategoryKey('Weapon'), referenceCategoryKey('Defense')],
      sources: ['pack:alpha', 'equipment-sheet'],
    })
    expect(partition.confirmed.map((item) => item.entity.id)).toEqual(['spear', 'mantle'])
    expect(partition.possible.map((item) => item.entity.id)).toEqual(['echo'])
  })

  it('keeps unknown and conflicting PP values as possible while excluding inapplicable kinds', () => {
    const partition = partitionReferenceItems(items, {
      query: '',
      kinds: [],
      categories: [],
      sources: [],
      pp: { min: 3, max: 5, unit: 'PP' },
    })
    expect(partition.confirmed.map((item) => item.entity.id)).toEqual(['mantle'])
    expect(partition.possible.map((item) => item.entity.id)).toEqual(['echo'])
    expect(partition.excluded.map((item) => item.entity.id)).toEqual(['spear'])
    const wrongUnit = partitionReferenceItems(items, { query: '', kinds: [], categories: [], sources: [], pp: { min: 3, unit: 'LP' } })
    expect(wrongUnit.confirmed).toEqual([])
    expect(wrongUnit.possible).toEqual([])
  })

  it('sorts deterministically and exposes source, category, and knowledge facets', () => {
    expect(items.map((item) => item.entity.name)).toEqual(['Alpha Spear', 'Beta Mantle', 'Echo Ward'])
    expect(buildFacetOptions(items, 'source')).toContainEqual({ value: 'equipment-sheet', count: 1 })
    expect(buildFacetOptions(items, 'source')).toContainEqual({ value: 'locations-sheet', count: 1 })
    expect(buildFacetOptions(items, 'category')).toEqual([
      { value: referenceCategoryKey('Defense'), count: 1 },
      { value: referenceCategoryKey('Weapon'), count: 1 },
    ])
    expect(aggregateKnowledgeCounts(items)).toMatchObject({ unknown: 2, conflicting: 1 })
    expect(projectReferenceEntity(snapshot, spear).claims).toHaveLength(1)
  })

  it('opens an exact revision without enumerating unrelated definitions', () => {
    const historical = { ...snapshot, revisionId: 'r:historical' as CatalogRevisionId, entities: { [spear.id]: { ...spear, name: 'Historical spear' } } }
    const guarded = { ...snapshot, entities: { [spear.id]: spear } }
    Object.defineProperty(guarded.entities, 'unrelated', { enumerable: true, get: () => { throw new Error('Unrelated definitions must not be projected for a detail') } })
    const ref = { catalogId: snapshot.id, catalogRevisionId: snapshot.revisionId, entityId: spear.id }
    const detail = findReferenceSearchItem([historical, guarded], ref)
    expect(detail?.catalog).toBe(guarded)
    expect({ ...detail, catalog: snapshot }).toEqual(items.find(item => item.entity.id === spear.id))
    expect(findReferenceSearchItem([historical, guarded], { ...ref, catalogRevisionId: historical.revisionId })?.entity.name).toBe('Historical spear')
    expect(findReferenceSearchItem([historical, guarded], { ...ref, catalogRevisionId: 'missing' })).toBeUndefined()
    expect(findReferenceSearchItem([historical, guarded], { ...ref, entityId: 'missing' })).toBeUndefined()
    expect(findReferenceSearchItem([historical, guarded], { ...ref, entityId: 'toString' })).toBeUndefined()
  })

  it('keeps mode audiences and independent identities consistent between details and search', () => {
    const mode = DEFAULT_CATALOG.entities['base:monster:201:mode:Chaos']!
    const independent = entity('synthetic:other:independent', { kind: 'other', name: 'Independent record' })
    const modeCatalog = { ...catalog([spear, mode, independent]), id: DEFAULT_CATALOG.id }
    const indexed = buildReferenceSearchItems([modeCatalog])
    const filters = { query: 'Akamanto (Chaos mode)', kinds: [], categories: [], sources: [] }
    expect(partitionReferenceItems(indexed, filters).confirmed.map(item => item.entity.id)).toEqual([mode.id])
    for (const item of indexed) expect(findReferenceSearchItem([modeCatalog], item.keyParts)).toEqual(item)
    expect(findReferenceSearchItem([modeCatalog], { catalogId: modeCatalog.id, catalogRevisionId: modeCatalog.revisionId, entityId: mode.id })?.audience).toBe('alternatives')
    expect(findReferenceSearchItem([modeCatalog], { catalogId: modeCatalog.id, catalogRevisionId: modeCatalog.revisionId, entityId: independent.id })?.entity).toEqual(independent)
  })

  it('keeps enemy groups out of ordinary lookups while preserving their exact detail links', () => {
    const items = buildReferenceSearchItems([CURRENT_CATALOG])
    const matches = partitionReferenceItems(items, { query: 'Slime', kinds: [], categories: [], sources: [] }).confirmed
    const visible = matches.filter(item => item.audience === 'default')
    expect(visible.map(item => item.title)).toEqual(['Gelid Slime', 'Slime', 'Slime Coat'])
    const group = matches.find(item => item.entity.id === 'base:troop:103')!
    expect(group.audience).toBe('technical')
    expect(findReferenceSearchItem([CURRENT_CATALOG], group.keyParts)).toEqual(group)
    const internals = items.filter(item => /^base:(?:troop|spark|system):/.test(item.entity.id))
    expect(internals.some(item => item.entity.id.includes(':mode:'))).toBe(true)
    expect(internals.every(item => item.audience === 'technical')).toBe(true)
  })

  it('projects native technical audiences without classifying imported records by their names', () => {
    const technical = CURRENT_CATALOG.entities['mechanic:stat:467']!
    const imported = entity('imported:other:technical-looking', { kind: 'other', name: technical.name })
    const projected = buildReferenceSearchItems([{ ...CURRENT_CATALOG, entities: { [technical.id]: technical } }, catalog([imported])])
    expect(projected.map(item => [item.entity.id, item.audience])).toEqual([
      [technical.id, 'technical'],
      [imported.id, 'default'],
    ])
  })

  it('preserves independently recorded source claims without inferring equivalent wording', () => {
    const location = { state: 'conflicting' as const, claims: [
      { value: 'Chest: Shoudu Province', sources: [{ sourceId: 'table' }] },
      { value: 'It can be found in a chest, in Shoudu Province', sources: [{ sourceId: 'detail' }] },
    ] }
    const shoes = entity('shoes', { kind: 'item', name: 'Acrobat Shoes', fields: { Location: location } })
    const item = projectReferenceEntity(catalog([shoes]), shoes)
    expect(item.entity.fields.Location).toEqual(location)
    expect(item.knowledgeCounts).toMatchObject({ known: 0, conflicting: 1 })
    expect(shoes.fields.Location).toBe(location)
  })

  it('searches native Dress effects without mutating the source record', () => {
    const dress = DEFAULT_CATALOG.entities['base:equipment:134']!
    const original = JSON.stringify(dress)
    expect(dress.fields['Max mp']).toBeUndefined()
    expect(nativeSourceRecord(dress)?.StatMods).toContainEqual({ Tag: 1, Value1: 20, Value2: 0, Value3: 0 })
    const item = projectReferenceEntity(DEFAULT_CATALOG, dress)
    const search = (query: string) => partitionReferenceItems([item], { query, kinds: [], categories: [], sources: [] })
    expect(search('Max. MP: +20').confirmed).toEqual([item])
    expect(search('Take 5% less magical damage.').confirmed).toEqual([item])
    for (const query of ['Maximum MP +20', 'Reduce Magical Damage by 5%']) {
      const result = search(query)
      expect(result.confirmed).toEqual([])
      expect(result.possible).toEqual([])
      expect(result.excluded).toEqual([item])
    }

    expect(item.knowledgeCounts.known).toBeGreaterThan(0)
    expect(item.entity.fields['Native source record']).toEqual(dress.fields['Native source record'])
    expect(item.entity.fields['Max mp']).toBeUndefined()
    expect(JSON.stringify(dress)).toBe(original)
  })

  it('uses a collision-safe tuple for selected reference identity', () => {
    const left = encodeReferenceEntityKey({ catalogId: 'a:b', catalogRevisionId: 'c', entityId: 'd' })
    const right = encodeReferenceEntityKey({ catalogId: 'a', catalogRevisionId: 'b:c', entityId: 'd' })
    expect(left).not.toBe(right)
    expect(decodeReferenceEntityKey(left)).toEqual({ catalogId: 'a:b', catalogRevisionId: 'c', entityId: 'd' })
    expect(decodeReferenceEntityKey('a:b:c:d')).toBeUndefined()
  })

  it('combines class alternatives with element and mod filters without inventing missing facts', () => {
    const fixtures = [
      entity('ember', { kind: 'ability', name: 'Ember', fields: { Class: { state: 'known', value: 'Scribe' }, Element: { state: 'known', value: 'Fire' }, 'Source mod': { state: 'known', value: 'Test pack' } } }),
      entity('spark', { kind: 'ability', name: 'Spark', fields: { 'reference.associated_class': { state: 'known', value: 'Mage' }, elements: { state: 'known', value: ['Fire', 'Wind'] }, required_mod: { state: 'known', value: 'Test pack' } } }),
      entity('ice', { kind: 'ability', name: 'Ice', fields: { Class: { state: 'known', value: 'Scribe' }, Element: { state: 'known', value: 'Ice' } } }),
      entity('unknown', { kind: 'ability', name: 'Unknown' }),
      entity('conflict', { kind: 'ability', name: 'Conflict', fields: { Class: { state: 'conflicting', claims: [{ value: 'Scribe', sources: [] }, { value: 'Scout', sources: [] }] } } }),
      entity('town', { kind: 'location', name: 'Town' }),
    ]
    const items = buildReferenceSearchItems([catalog(fixtures)])
    const partition = partitionReferenceItems(items, { query: '', kinds: [], categories: [], sources: [], classes: ['Scribe', 'Mage'], elements: ['Fire'], mods: ['Test pack'] })
    expect(partition.confirmed.map(item => item.entity.id)).toEqual(['ember', 'spark'])
    expect(partition.possible.map(item => item.entity.id)).toEqual(['conflict', 'unknown'])
    expect(partition.excluded.map(item => item.entity.id)).toEqual(['ice', 'town'])
    expect(buildFacetOptions(items, 'classes')).toEqual([{ value: 'Mage', count: 1 }, { value: 'Scout', count: 1 }, { value: 'Scribe', count: 3 }])
  })

  it('uses explicit slot metadata and claim fields without guessing slots or element from names', () => {
    const blade = entity('blade', { kind: 'item', name: 'Fire Head Blade', fields: { equipment_type: { state: 'known', value: 'Blade' } }, slotKinds: { state: 'known', value: ['mainHand', 'offHand'] } })
    const body = entity('body', { kind: 'item', name: 'Coat', fields: { 'equipment slot': { state: 'known', value: 'body' } } })
    const unclear = entity('unclear', { kind: 'item', name: 'Unknown coat' })
    const recipe = entity('recipe', { kind: 'recipe', name: 'Recipe' })
    const items = buildReferenceSearchItems([catalog([blade, body, unclear, recipe], [{ entityId: blade.id, field: 'Element', value: { state: 'known', value: ['Wind', 'Wind'] }, sources: [] }])])
    const partition = partitionReferenceItems(items, { query: '', kinds: [], categories: [], sources: [], slots: ['mainHand', 'offHand'], elements: ['Wind'] })
    expect(partition.confirmed.map(item => item.entity.id)).toEqual(['blade'])
    expect(partition.possible.map(item => item.entity.id)).toEqual(['unclear'])
    expect(partition.excluded.map(item => item.entity.id)).toEqual(['body', 'recipe'])
    expect(buildFacetOptions(items, 'elements')).toEqual([{ value: 'Wind', count: 1 }])
    expect(buildFacetOptions(items, 'category')).toEqual([{ value: referenceCategoryKey('Blade'), count: 1 }])
  })

  it('keeps class definitions with their documented skills when filtering by class', () => {
    const items = buildReferenceSearchItems([catalog([
      entity('scribe', { kind: 'class', name: 'Scribe' }),
      entity('scout', { kind: 'class', name: 'Scout' }),
      entity('skill', { kind: 'passive', name: 'Script', fields: { Class: { state: 'known', value: 'Scribe' } } }),
    ])])
    expect(partitionReferenceItems(items, { query: '', kinds: [], categories: [], sources: [], classes: ['Scribe'] }).confirmed.map(item => item.entity.id)).toEqual(['scribe', 'skill'])
  })

  it('includes all structured personal categories and field facets in filters and counts', () => {
    const personal = [
      { name: 'Personal blade', kind: 'item' as const, aliases: [], sourceLabel: 'Personal definitions', record: entity('personal', { name: 'Personal blade', kind: 'item', fields: { category: { state: 'known', value: 'Equipment' }, item_type: { state: 'known', value: 'Swords' }, Element: { state: 'known', value: 'Wind' } }, slotKinds: { state: 'known', value: ['mainHand'] } }) },
      { name: 'Personal area', kind: 'location' as const, aliases: [], sourceLabel: 'Personal definitions' },
    ]
    expect(personalDefinitionCategoryValues(personal[0]!)).toEqual([EQUIPMENT_CATEGORY_KEY, EQUIPMENT_CATEGORIES.Sword.key])
    expect(personalDefinitionFacetValues(personal[0]!, 'slots')).toEqual(['mainHand'])
    const partition = partitionPersonalDefinitionOptions(personal, { query: '', kinds: [], categories: [EQUIPMENT_CATEGORIES.Sword.key], sources: [], elements: ['Wind'], slots: ['mainHand'] })
    expect(partition.confirmed.map(option => option.name)).toEqual(['Personal blade'])
    expect(partition.possible).toEqual([])
    expect(partition.excluded.map(option => option.name)).toEqual(['Personal area'])
  })

  it('keeps uncertain personal facets possible and excludes known mismatches', () => {
    const personal = [
      { name: 'Unknown Ward', kind: 'passive' as const, aliases: [], sourceLabel: 'Personal definitions', category: { state: 'unknown' as const }, ppCost: { state: 'unknown' as const } },
      { name: 'Conflicted Ward', kind: 'passive' as const, aliases: [], sourceLabel: 'Personal definitions', category: { state: 'conflicting' as const, claims: [
        { value: 'Defense', sources: [] },
        { value: 'Support', sources: [] },
      ] }, ppCost: { state: 'conflicting' as const, claims: [
        { value: 2, sources: [] },
        { value: 6, sources: [] },
      ] } },
      { name: 'Known Ward', kind: 'passive' as const, aliases: [], sourceLabel: 'Personal definitions', category: { state: 'known' as const, value: 'Defense' }, ppCost: { state: 'known' as const, value: 4 } },
      { name: 'Known Mismatch', kind: 'passive' as const, aliases: [], sourceLabel: 'Personal definitions', category: { state: 'known' as const, value: 'Offense' }, ppCost: { state: 'known' as const, value: 9 } },
    ]
    const partition = partitionPersonalDefinitionOptions(personal, {
      query: '',
      kinds: ['passive'],
      categories: [referenceCategoryKey('Defense')],
      sources: ['Personal definitions'],
      pp: { min: 3, max: 5, unit: 'PP' },
    })
    expect(partition.confirmed.map((option) => option.name)).toEqual(['Known Ward'])
    expect(partition.possible.map((option) => option.name)).toEqual(['Unknown Ward', 'Conflicted Ward'])
    expect(partition.excluded.map((option) => option.name)).toEqual(['Known Mismatch'])
    expect(personalDefinitionCategoryValues(personal[1]!)).toEqual([referenceCategoryKey('Defense'), referenceCategoryKey('Support')])
  })

  it('uses an override lineage mod association without hiding conflicting recorded fields', () => {
    const personal = [
      { name: 'Mod override', kind: 'item' as const, aliases: [], sourceLabel: 'Personal definitions', modAvailability: { requiredMod: 'Synthetic expansion' } },
      { name: 'Conflicting override', kind: 'item' as const, aliases: [], sourceLabel: 'Personal definitions', modAvailability: { requiredMod: 'Synthetic expansion' }, record: entity('conflicting-mod', { kind: 'item', name: 'Conflicting override', fields: { 'Source mod': { state: 'conflicting', claims: [{ value: 'Synthetic expansion', sources: [] }, { value: 'Another pack', sources: [] }] } } }) },
    ]
    const partition = partitionPersonalDefinitionOptions(personal, { query: '', kinds: [], categories: [], sources: [], mods: ['Synthetic expansion'] })
    expect(partition.confirmed.map(option => option.name)).toEqual(['Mod override'])
    expect(partition.possible.map(option => option.name)).toEqual(['Conflicting override'])
    expect(personalDefinitionFacetValues(personal[0]!, 'mods')).toEqual(['Synthetic expansion'])
  })
})
