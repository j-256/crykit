import type { catalogSource } from '../domain/catalog-source'
import type { CatalogEntity, EntityRef, PersonalDefinition } from '../domain/types'
import { DefinitionClaimsPanel, DefinitionSourcesPanel } from './DefinitionDetailSections'
import { NativeClassSourceDetails, NativeEnemySourceDetails } from './NativeDefinitionDetails'
import { visibleDefinitionFacts } from './source-display'
import { CatalogArtworkSource, hasExternalCatalogArtwork } from './WikiSprite'

export function PersonalDefinitionSources({ definition, source, nativeEntity, enemyMode, onOpenDefinition }: { definition: CatalogEntity | PersonalDefinition; source?: ReturnType<typeof catalogSource>; nativeEntity?: CatalogEntity; enemyMode?: string; onOpenDefinition: (ref: EntityRef) => void }) {
  const uncertain = visibleDefinitionFacts(definition).some(([, value]) => value.state === 'unknown' || value.state === 'conflicting')
  const externalContent = Boolean(source && (hasExternalCatalogArtwork(source.catalog.id, source.entity) || source.claims.length > 0))
  // Personal edits keep inherited native evidence without implying an original for a new unsourced definition
  return <DefinitionSourcesPanel includeNativeSources label={`Sources for ${definition.name}`} sources={definition.sources} uncertain={uncertain} hasExternalContent={externalContent}>
    {source && <p>Sources refer to the original definition.</p>}
    {source && nativeEntity && <NativeEnemySourceDetails catalog={source.catalog} entity={nativeEntity} mode={enemyMode} onOpenDefinition={onOpenDefinition}/>}
    {uncertain && source && nativeEntity && <NativeClassSourceDetails catalog={source.catalog} entity={nativeEntity} onOpenDefinition={onOpenDefinition}/>}
    {source && <CatalogArtworkSource catalogId={source.catalog.id} entity={source.entity}/>}
    {(source?.claims.length ?? 0) > 0 && <DefinitionClaimsPanel claims={source!.claims}/>}
  </DefinitionSourcesPanel>
}
