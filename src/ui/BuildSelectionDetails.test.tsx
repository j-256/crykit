import { markupText } from './markup-text.test-helpers'
import { renderToStaticMarkup as renderMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CATALOG } from '../catalog/bundled'
import { createBlankLocalData } from '../domain'
import { CLASS_FIELDS, CRYSTAL_EDIT_FIELDS } from '../domain/crystal-edit'
import { BuildSelectionDetails, BuildSelectionFacts, PickerClassCommand, PickerClassProficiencies } from './BuildSelectionDetails'
import { buildDefinitionOptions } from './definitions'

import type { ReactNode } from 'react'
import { NavigationProvider, formatAppRoute, type NavigationController } from './navigation'
const navigation = { href: formatAppRoute } as NavigationController
const renderToStaticMarkup = (children: ReactNode) => renderMarkup(<NavigationProvider controller={navigation}>{children}</NavigationProvider>)

const options = buildDefinitionOptions(createBlankLocalData(), [DEFAULT_CATALOG])

describe('selection inspector facts', () => {
  it('shows the granted ability list for a sub-command and quiets its corroborated class evidence', () => {
    const cleric = options.find(option => option.kind === 'class' && option.name === 'Cleric')!
    const before = JSON.stringify(cleric.record)
    const inspector = renderToStaticMarkup(<BuildSelectionDetails catalogs={[DEFAULT_CATALOG]} localData={createBlankLocalData()} option={cleric} showClassPermissions={false}/>)
    expect(inspector).toContain('White Magic')
    expect(inspector).not.toMatch(/growth|stat-ratings|Weapons|Armor|Innate|equipment permissions|Sources for Cleric/)
    expect(inspector).toContain('Cure details')
    expect(inspector).not.toContain('<dt><span>Command</span></dt>')
    const facts = renderToStaticMarkup(<BuildSelectionFacts option={cleric} showClassPermissions={false}/>)
    expect(facts).toContain('Command: White Magic')
    expect(facts).not.toMatch(/Weapons|Armor|Innate/)
    expect(JSON.stringify(cleric.record)).toBe(before)
  })

  it('presents exact native permission groups in full and compact class details without changing source facts', () => {
    const warrior = options.find(option => option.ref.kind === 'catalog' && option.ref.entityId === 'base:job:0')!
    const before = JSON.stringify(warrior.record)
    const html = renderToStaticMarkup(<BuildSelectionDetails catalogs={[DEFAULT_CATALOG]} option={warrior}/>)
    for (const name of ['Swords', 'Axes', 'Daggers', 'Spears', 'Shields', 'Heavy helmets', 'Heavy armor']) expect(html).toContain(name)
    const compact = renderToStaticMarkup(<BuildSelectionFacts option={warrior}/>)
    expect(compact).toContain('Weapons: Swords')
    expect(compact).toContain('Armor: Heavy helmets')
    expect(compact).toContain('Off hand: Shields')
    expect(compact).not.toContain('Accessories')
    expect(JSON.stringify(warrior.record)).toBe(before)
  })

  it('keeps command, weapons and defense separate in class choices and distinguishes absent from unknown permissions', () => {
    const mimic = options.find(option => option.kind === 'class' && option.name === 'Mimic')!
    expect(renderToStaticMarkup(<PickerClassCommand option={mimic}/>)).toContain('Command: Copycat')
    const rows = renderToStaticMarkup(<PickerClassProficiencies option={mimic}/>)
    const [weapons, defense] = rows.split('>Defense</span>')
    expect(weapons).toContain('Weapons: Books')
    expect(weapons).not.toMatch(/Off hand: Shields|Command:/)
    expect(defense).toMatch(/Off hand: Shields.*Armor: Heavy helmets/)
    expect(defense).not.toContain('Weapons:')
    const onlyWeapons = { ...mimic, record: { ...mimic.record, fields: { [CLASS_FIELDS.equipment]: { state: 'known' as const, value: ['Sword'] } } } }
    expect(markupText(renderToStaticMarkup(<PickerClassProficiencies option={onlyWeapons}/>))).toMatch(/Defense\s*None/)
    const unavailable = { ...mimic, record: { ...mimic.record, fields: { [CLASS_FIELDS.equipment]: { state: 'unknown' as const } } } }
    expect(markupText(renderToStaticMarkup(<PickerClassProficiencies option={unavailable}/>))).toBe('Equipment permissions: Unknown')
  })

  it('shows the unarmed skill fist for the native Monk with known weaponless permissions', () => {
    const monk = options.find(option => option.ref.kind === 'catalog' && option.ref.entityId === 'base:job:5')!
    const rows = renderToStaticMarkup(<PickerClassProficiencies option={monk}/>)
    expect(rows.split('>Defense</span>')[0]).toMatch(/aria-label="Weapons: Unarmed"[^>]+data-tooltip="Unarmed".*data-game-icon="skill:unarmed skill"/)
    const uncertain = { ...monk, record: { ...monk.record, fields: { [CLASS_FIELDS.equipment]: { state: 'unknown' as const } } } }
    expect(renderToStaticMarkup(<PickerClassProficiencies option={uncertain}/>)).not.toContain('Weapons: Unarmed')
    const mimic = options.find(option => option.kind === 'class' && option.name === 'Mimic')!
    expect(renderToStaticMarkup(<PickerClassProficiencies option={{ ...monk, ref: mimic.ref }}/>)).not.toContain('Weapons: Unarmed')
  })

  it('does not replace authoritative uncertain or unrecognized permissions with known legacy fields', () => {
    const warrior = options.find(option => option.ref.kind === 'catalog' && option.ref.entityId === 'base:job:0')!
    const legacy = { Weapons: { state: 'known' as const, value: 'Synthetic obsolete weapon' }, Armor: { state: 'known' as const, value: 'Synthetic obsolete armor' } }
    for (const value of [{ state: 'unknown' as const, reason: 'Synthetic unknown permissions' }, { state: 'conflicting' as const, claims: [{ value: ['Sword'], sources: [] }, { value: ['Axe'], sources: [] }] }, { state: 'known' as const, value: ['Synthetic future type'] }, { state: 'notApplicable' as const }]) {
      const option = { ...warrior, record: { ...warrior.record, fields: { ...legacy, [CLASS_FIELDS.equipment]: value } } }
      const html = renderToStaticMarkup(<BuildSelectionDetails option={option}/>)
      expect(html).toContain('Equipment permissions')
      expect(html).not.toContain('Synthetic obsolete')
      if (value.state === 'known') expect(html).toContain('Synthetic future type')
      if (value.state === 'unknown') expect(html).toContain('Synthetic unknown permissions')
      if (value.state === 'conflicting') expect(html).toContain('2 differing source values')
    }
    const legacyOnly = { ...warrior, record: { ...warrior.record, fields: legacy } }
    const html = renderToStaticMarkup(<BuildSelectionDetails option={legacyOnly}/>)
    expect(html).toContain('Synthetic obsolete weapon')
    expect(html).toContain('Synthetic obsolete armor')
  })

  it('uses declared imported permissions only when the native field is absent', () => {
    const warrior = options.find(option => option.ref.kind === 'catalog' && option.ref.entityId === 'base:job:0')!
    const imported = { [CRYSTAL_EDIT_FIELDS.equipment]: { state: 'known' as const, value: ['Wand', 'Light Body'] }, Weapons: { state: 'known' as const, value: 'Synthetic obsolete weapon' } }
    const option = { ...warrior, record: { ...warrior.record, fields: imported } }
    const html = renderToStaticMarkup(<BuildSelectionDetails option={option}/>)
    expect(html).toContain('Wands')
    expect(html).toContain('Light armor')
    expect(html).not.toContain('Synthetic obsolete')
    const unavailable = { ...option, record: { ...option.record, fields: { ...imported, [CLASS_FIELDS.equipment]: { state: 'unknown' as const } } } }
    const unknown = renderToStaticMarkup(<BuildSelectionFacts option={unavailable}/>)
    expect(unknown).toContain('Equipment permissions: Unknown')
    expect(unknown).not.toMatch(/Wands|Light armor|Synthetic obsolete/)
  })

  it('includes attributed missing descriptions and class master notes without acquisition duplication', () => {
    const shard = options.find(option => option.ref.kind === 'catalog' && option.ref.entityId === 'base:item:22')!
    const html = renderToStaticMarkup(<BuildSelectionDetails catalogs={[DEFAULT_CATALOG]} option={shard}/>)
    expect(html).toContain('The roof of the Gaea Shrine')
    expect(html).toContain('Sources for Arrival location')
    const warrior = options.find(option => option.ref.kind === 'catalog' && option.ref.entityId === 'base:job:0')!
    const master = renderToStaticMarkup(<BuildSelectionDetails catalogs={[DEFAULT_CATALOG]} option={warrior}/>)
    expect(master).toContain('Class master')
    expect(master).toContain('walk under the green roof')
    const sword = options.find(option => option.ref.kind === 'catalog' && option.ref.entityId === 'base:equipment:0')!
    expect(renderToStaticMarkup(<BuildSelectionDetails catalogs={[DEFAULT_CATALOG]} option={sword}/>)).not.toContain('Nan&#x27;s Knick Knacks')
    const changed = { ...shard, record: { ...shard.record, name: 'Custom shard' } }
    expect(renderToStaticMarkup(<BuildSelectionDetails catalogs={[DEFAULT_CATALOG]} option={changed}/>)).not.toContain('The roof of the Gaea Shrine')
  })

  it('keeps evidence for changed, uncertain, or imported commands instead of inheriting native trust', () => {
    const cleric = options.find(option => option.kind === 'class' && option.name === 'Cleric')!
    const command = cleric.record.fields[CLASS_FIELDS.command]!
    const native = { sourceId: 'native-game:windows:1.6.9', locator: 'Synthetic changed command' }
    const changed = { state: 'known' as const, value: 'Synthetic command', sources: [native] }
    for (const value of [changed, { state: 'unknown' as const, sources: [native] }, { state: 'conflicting' as const, claims: [{ value: 'Synthetic command', sources: [native] }, { value: 'White Magic', sources: [] }] }]) {
      const option = { ...cleric, record: { ...cleric.record, fields: { ...cleric.record.fields, [CLASS_FIELDS.command]: value } } }
      expect(renderToStaticMarkup(<BuildSelectionDetails catalogs={[DEFAULT_CATALOG]} option={option} showClassPermissions={false}/>)).toContain('Sources for Cleric')
    }
    const unpinned = { ...DEFAULT_CATALOG, checksum: 'synthetic-import-checksum' }
    expect(renderToStaticMarkup(<BuildSelectionDetails catalogs={[unpinned]} option={cleric} showClassPermissions={false}/>)).toContain('Sources for Cleric')
    const unknown = { ...cleric, record: { ...cleric.record, fields: { ...cleric.record.fields, [CLASS_FIELDS.command]: { state: 'unknown' as const } } } }
    const inspector = renderToStaticMarkup(<BuildSelectionDetails catalogs={[DEFAULT_CATALOG]} option={unknown} showClassPermissions={false}/>)
    expect(inspector).toContain('Unknown')
    expect(inspector).not.toContain('White Magic')
    expect(command.state).toBe('known')
  })

  it('keeps native-only facts visible without a marker and retains external or disputed evidence', () => {
    const option = options.find(option => option.name === 'HP Boost')!
    const native = { sourceId: 'native-game:windows:1.6.9', locator: 'Synthetic native passive' }
    const record = { ...option.record, rawDescription: undefined, fields: { Description: { state: 'known' as const, value: 'Synthetic native effect', sources: [native] } }, sources: [native] }
    const onlyNative = { ...option, record, ppCost: { state: 'known' as const, value: 4, sources: [native] } }
    const markup = renderToStaticMarkup(<BuildSelectionDetails option={onlyNative}/>)
    expect(markup).toContain('Synthetic native effect')
    expect(markup).toContain('4 PP')
    expect(markup).not.toContain('aria-label="Sources')
    const external = { ...onlyNative, record: { ...record, sources: [...record.sources, { sourceId: 'https://example.com/wiki', locator: 'Synthetic guide' }] } }
    expect(renderToStaticMarkup(<BuildSelectionDetails option={external}/>)).toContain('Sources for HP Boost')
    expect(renderToStaticMarkup(<BuildSelectionDetails option={{ ...onlyNative, ppCost: { state: 'unknown', sources: [native] } }}/>)).toContain('Sources for HP Boost')
  })

  it('shows native passive PP once without a redundant disclosure', () => {
    const passive = options.find(option => option.name === 'HP Boost')!
    const markup = renderToStaticMarkup(<BuildSelectionDetails option={passive}/>)
    const visible = markup
    expect(visible.match(/4 PP/g)).toHaveLength(1)
    expect(visible).not.toMatch(/PP: 4|Cost: 4/)
    expect(markup).not.toContain('Sources for HP Boost')
  })

  it('shows native stats consistently in facts and comparisons', () => {
    const shoes = options.find(option => option.name === 'Acrobat Shoes')!
    const markup = renderToStaticMarkup(<BuildSelectionFacts option={shoes}/>)
    const facts = markupText(markup)
    expect(facts).toContain('Dexterity: +14')
    expect(markup).toContain('<span style="color:rgb(192, 128, 255)">Dexterity</span>')
    expect(facts).not.toMatch(/Dexterity: \+16|Dexterity \+6/)
    expect(markup).not.toContain('Source stat values differ')
    const inspector = renderToStaticMarkup(<BuildSelectionDetails option={shoes}/>)
    expect(inspector).not.toContain('Sources for Acrobat Shoes')
    expect(inspector).not.toContain('equipment 320')
    const comparison = renderToStaticMarkup(<BuildSelectionDetails comparedWith={options.find(option => option.name === 'Beads of Defense')} option={shoes}/>)
    const comparisonText = markupText(comparison)
    expect(comparisonText).toContain('Dexterity: +14')
    expect(comparisonText).not.toMatch(/Dexterity: \+16|Dexterity \+6/)
  })

  it('shows each passive cost once in its own comparison column', () => {
    const hpBoost = options.find(option => option.name === 'HP Boost')!
    const counter = options.find(option => option.kind === 'passive' && option.name === 'Counter')!
    const visible = renderToStaticMarkup(<BuildSelectionDetails comparedWith={hpBoost} option={counter}/>)
    const columns = [...visible.matchAll(/<td>(.*?)<\/td>/g)].map(match => match[1]!)
    expect(columns).toHaveLength(2)
    expect(columns[0]).toContain('4 PP')
    expect(columns[1]).toContain('3 PP')
    expect(visible.match(/4 PP/g)).toHaveLength(1)
    expect(visible.match(/3 PP/g)).toHaveLength(1)
    expect(visible).not.toMatch(/PP: [34]|Cost: [34]/)
  })
})
