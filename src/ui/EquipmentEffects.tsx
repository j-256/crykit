import { useId, useState } from 'react'
import { nativeDescription } from '../catalog/native-description'
import { equipmentReferenceTarget } from '../catalog/native-equipment-summary'
import { nativeIdentity, NATIVE_SOURCE_PREFIX } from '../domain/native-game'
import type { BattleStartStatus } from '../domain/native-description/model'
import type { CatalogEntity, CatalogSnapshot, EntityRef } from '../domain/types'
import { SourceReferences } from './KnowledgeValue'
import { MoneyText } from './MoneyText'
import { DefinitionLink } from './NavigationLink'
import { StatLabel } from './StatRatings'
import { statColorStyle } from './stat-colors'
import { StatText } from './StatText'
import { CatalogArtwork } from './WikiSprite'

const SIGNED_STAT = /^([^:\n]+):\s+([+-]\d+%?)$/

type Lines = readonly (string | BattleStartStatus)[]
interface EquipmentProps { catalog: CatalogSnapshot; entity: CatalogEntity; lines: Lines }

function statusTarget(catalog: CatalogSnapshot, entity: CatalogEntity, effect: BattleStartStatus) {
  const mode = nativeIdentity(entity)?.mode
  const status = mode && equipmentReferenceTarget(catalog, 'status', effect.statusId, mode)
  // A locally modified target cannot supply evidence or artwork for the bundled effect
  return status && nativeDescription(status) ? status : undefined
}

function StatusLink({ status, catalog, onOpenDefinition }: { status: CatalogEntity; catalog: CatalogSnapshot; onOpenDefinition: (ref: EntityRef) => void }) {
  const id = useId()
  const [dismissed, setDismissed] = useState(false)
  const ref = { kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: status.id } as const
  return <span className="equipment-status-link" onPointerEnter={() => setDismissed(false)}>
    <DefinitionLink preserveQuery definitionRef={ref} onOpenDefinition={onOpenDefinition} aria-describedby={id} onFocus={() => setDismissed(false)} onKeyDown={event => { if (event.key === 'Escape') setDismissed(true) }}><CatalogArtwork catalogId={catalog.id} compact entity={status}/>{status.name}</DefinitionLink>
    <span className="equipment-status-tooltip" data-dismissed={dismissed} id={id} role="tooltip"><StatText>{nativeDescription(status)!.lines.join(' ')}</StatText></span>
  </span>
}

export function EquipmentEffects({ catalog, entity, lines, onOpenDefinition }: EquipmentProps & { onOpenDefinition?: (ref: EntityRef) => void }) {
  return <div className="equipment-effects">{lines.map((line, index) => {
    if (typeof line === 'string') {
      const stat = SIGNED_STAT.exec(line)
      return stat ? <dl className="equipment-stat" key={index}><dt><StatLabel label={stat[1]!}/></dt><dd>{stat[2]}</dd></dl> : <p key={index}><MoneyText stats>{line}</MoneyText></p>
    }
    const status = onOpenDefinition && statusTarget(catalog, entity, line)
    const bonus = line.effects.length === 1 ? SIGNED_STAT.exec(line.effects[0]!) : null
    return <div className="equipment-trigger" key={index}>
      <p>At battle start, gain {status && onOpenDefinition ? <StatusLink catalog={catalog} status={status} onOpenDefinition={onOpenDefinition}/> : line.name}{line.durationAndChance}{bonus && <> (<span style={statColorStyle(bonus[1]!)}>{bonus[2]} {bonus[1]}</span>)</>}.</p>
      {!bonus && line.effects.map((effect, i) => <p key={i}><StatText>{effect}</StatText></p>)}
    </div>
  })}</div>
}

export function EquipmentEffectEvidence({ catalog, entity, lines }: EquipmentProps) {
  const statuses = new Map(lines.flatMap(line => {
    const status = typeof line !== 'string' && statusTarget(catalog, entity, line)
    return status ? [[status.id, status] as const] : []
  }))
  return <>{[...statuses.values()].map(status => <section key={status.id}><h4>{status.name} status</h4><SourceReferences includeGameExports sources={status.sources.filter(source => source.sourceId.startsWith(NATIVE_SOURCE_PREFIX))}/></section>)}
    <section><h4>Game description</h4><p style={{ whiteSpace: 'pre-line' }}><StatText>{nativeDescription(entity)!.lines.join('\n')}</StatText></p></section>
  </>
}
