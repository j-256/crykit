import { useMemo } from 'react'
import { nativeClassOverview } from '../catalog/native-class-overview'
import type { CatalogEntity, CatalogSnapshot, EntityRef } from '../domain/types'
import { DefinitionLink } from './NavigationLink'
import { FieldHelp } from './FieldHelp'
import { CatalogArtwork } from './WikiSprite'
import { StatText } from './StatText'

export function ClassOverview({ catalog, entity, onOpenDefinition }: { catalog: CatalogSnapshot; entity: CatalogEntity; onOpenDefinition: (ref: EntityRef) => void }) {
  const overview = useMemo(() => nativeClassOverview(catalog, entity), [catalog, entity])
  if (!overview) return null
  const { innates, mastery, starter, equipment, crystal } = overview
  const link = (entry: CatalogEntity) => <DefinitionLink className="class-fact-link" definitionRef={{ kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: entry.id }} onOpenDefinition={onOpenDefinition}>{entry.kind === 'item' && <span aria-hidden="true"><CatalogArtwork compact catalogId={catalog.id} entity={entry}/></span>}{entry.name}</DefinitionLink>
  const gearLabel = starter ? 'Starting equipment' : 'Level 3 gear preview'
  return <>
    {innates.length > 0 && <div className="definition-row"><dt>{innates.length === 1 ? 'Innate passive' : 'Innate passives'}</dt><dd>{innates.map(({ passive, lines }) => <div key={passive.id}>{link(passive)} {lines.map(line => <div key={line}><StatText>{line}</StatText></div>)}</div>)}</dd></div>}
    {mastery && <div className="definition-row"><dt>LP to master<FieldHelp iconOnly label="LP to master" text="Total cost of the class learn tree before any skills have been learned."/></dt><dd>{mastery.lp} LP{mastery.monsterLearning && ' plus monster learning'}</dd></div>}
    {equipment.length > 0 && <div className="definition-row"><dt>{gearLabel}<FieldHelp iconOnly label={gearLabel} text={starter ? 'Equipment assigned to this class at the start of a standard level 3 game.' : 'The equipment the starter rules would choose at level 3. This class is unavailable at a standard start. Changing classes does not grant this gear.'}/></dt><dd>{equipment.map(item => <div key={item.id}>{link(item)}</div>)}</dd></div>}
    {crystal && <div className="definition-row"><dt>Crystal location</dt><dd>{link(crystal)}</dd></div>}
  </>
}
