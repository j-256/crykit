import { referenceGuidance, REFERENCE_GUIDANCE_RIGHTS, type ReferenceGuidanceKind, type ReferenceGuidanceRecord } from '../catalog/reference-guidance'
import type { CatalogEntity, CatalogSnapshot, PersonalDefinition } from '../domain/types'
import { MoneyText } from './MoneyText'
import { SourceReferences } from './KnowledgeValue'
import { Sources } from './Sources'

const LABELS: Readonly<Record<ReferenceGuidanceKind, string>> = Object.freeze({ destination: 'Arrival location', directions: 'Directions', 'master-directions': 'Class master' })

export function ReferenceGuidance({ catalog, entity, kind, compact = false }: { catalog: CatalogSnapshot; entity: CatalogEntity | PersonalDefinition; kind: ReferenceGuidanceKind; compact?: boolean }) {
  const records = referenceGuidance(catalog, entity, kind)
  if (!records.length) return null
  return <div className="reference-guidance">
    {kind === 'destination' && <h4>Arrival location</h4>}
    {kind === 'master-directions' && <h4>Class master</h4>}
    {records.map(record => <GuidanceText compact={compact} key={record.text} record={record}/>)}
  </div>
}

export function GuidanceText({ record, compact = false }: { record: ReferenceGuidanceRecord; compact?: boolean }) {
  const text = <p style={{ whiteSpace: 'pre-line' }}><MoneyText>{record.text}</MoneyText></p>
  if (compact) return text
  const label = record.shopEntityId === undefined ? `Sources for ${LABELS[record.kind]}` : 'Wiki directions'
  return <Sources anchor={text} label={label} triggerText={record.shopEntityId !== undefined ? 'Wiki' : record.kind === 'directions' ? 'Sources' : undefined}><SourceReferences sources={record.sources}/><p><a href={REFERENCE_GUIDANCE_RIGHTS.licenseUrl} rel="noreferrer" target="_blank">{REFERENCE_GUIDANCE_RIGHTS.attribution} · {REFERENCE_GUIDANCE_RIGHTS.license}</a></p></Sources>
}
