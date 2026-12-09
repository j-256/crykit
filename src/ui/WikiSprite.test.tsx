import { CURRENT_CATALOG } from '../catalog/bundled'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { EntityId } from '../domain/types'
import { CatalogArtwork, CatalogArtworkSource, ClassWorldArtwork, hasExternalCatalogArtwork } from './WikiSprite'
import { GameIcon } from './GameIcon'
import { KnowledgeValue } from './KnowledgeValue'

describe('class standing artwork', () => {
  it('renders native menu icons alongside readable equipment labels', () => {
    const fields = { Armor: { state: 'known' as const, value: 'Heavy armor' }, Weapons: { state: 'known' as const, value: 'Swords' } }
    expect(renderToStaticMarkup(<GameIcon iconKey="equipment:heavy armor"/>)).toContain('<img')
    const weapons = renderToStaticMarkup(<KnowledgeValue field="Weapons" value={fields.Weapons}/>)
    expect(weapons).toContain('Swords')
    expect(weapons).toContain('/game-assets/')
  })

  it('omits credits for native and unbound artwork and uses a placeholder for an unbound entry', () => {
    const props = { catalogId: CURRENT_CATALOG.id }
    const warrior = { id: 'base:job:0' as EntityId, kind: 'class' as const, name: 'Warrior' }
    const unbound = { id: 'base:monster:ref-849' as EntityId, kind: 'monster' as const, name: 'Slime' }
    expect(hasExternalCatalogArtwork(props.catalogId, warrior)).toBe(false)
    expect(hasExternalCatalogArtwork(props.catalogId, unbound)).toBe(false)
    expect(renderToStaticMarkup(<CatalogArtworkSource {...props} entity={warrior}/>)).toBe('')
    expect(renderToStaticMarkup(<CatalogArtworkSource {...props} entity={unbound}/>)).toBe('')
    const fallback = renderToStaticMarkup(<CatalogArtwork {...props} detailed entity={unbound}/>)
    expect(fallback).toContain('Slime artwork placeholder')
    expect(fallback).not.toContain('<img')
  })

  it('preserves the full-body display size while using local native frames', () => {
    const markup = renderToStaticMarkup(<ClassWorldArtwork catalogId={CURRENT_CATALOG.id} detailed entity={{ id: 'base:job:0' as EntityId, kind: 'class', name: 'Warrior' }}/>)
    expect(markup).toContain('data-artwork-source="native"')
    expect(markup).toContain('alt="Warrior game artwork"')
    expect(markup).toContain('width="100"')
    expect(markup).toContain('height="72"')
    expect(markup).not.toContain('/wiki-sprites/')
  })

  it('keeps a placeholder for an unbound class instead of borrowing matching names', () => {
    const markup = renderToStaticMarkup(<ClassWorldArtwork catalogId={CURRENT_CATALOG.id} detailed entity={{ id: 'synthetic:warrior' as EntityId, kind: 'class', name: 'Warrior' }}/>)
    expect(markup).toContain('Warrior artwork placeholder')
    expect(markup).not.toContain('<img')
  })
})
