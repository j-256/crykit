import { nativeDescription } from '../catalog/native-description'
import { equipmentReferenceTarget } from '../catalog/native-equipment-summary'
import type { AppliedStatus } from '../domain/native-description/model'
import { nativeIdentity } from '../domain/native-game'
import type { CatalogEntity, CatalogSnapshot, EntityRef } from '../domain/types'
import { DefinitionLink } from './NavigationLink'
import { StatText } from './StatText'
import { CatalogArtwork } from './WikiSprite'

interface Props {
  readonly application: AppliedStatus
  readonly compact?: boolean
  readonly catalog: CatalogSnapshot
  readonly entity: CatalogEntity
  readonly onOpenDefinition?: (ref: EntityRef) => void
}

export function AppliedStatusEffect({ application, catalog, entity, compact = false, onOpenDefinition }: Props) {
  const mode = nativeIdentity(entity)?.mode
  const target = mode && equipmentReferenceTarget(catalog, 'status', application.statusId, mode)
  // The parent supplies the text even if the referenced status is missing or has been edited
  const status = target && nativeDescription(target) ? target : undefined
  const name = <strong>{application.name}</strong>
  return <span className="applied-status" role="group" aria-label={application.name}>
    {status && <span aria-hidden="true"><CatalogArtwork catalogId={catalog.id} compact entity={status}/></span>}
    <span>
      {application.label}: {status && onOpenDefinition
        ? <DefinitionLink preserveQuery definitionRef={{ kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: status.id }} onOpenDefinition={onOpenDefinition}>{name}</DefinitionLink>
        : name}{application.qualifier}.
      {!compact && application.effects.map((line, index) => <span className="applied-status__effect" key={index}><StatText>{line}</StatText></span>)}
    </span>
  </span>
}
