import { AppliedStatusEffect } from './AppliedStatusEffect'
import { EquipmentEffects } from './EquipmentEffects'
import { CURRENT_CATALOG } from '../catalog/bundled'
import { referenceGuidance } from '../catalog/reference-guidance'
import { ReferenceGuidance } from './ReferenceGuidance'
import { nativeDescription, referenceDescription } from '../catalog/native-description'
import { nativeMechanic } from '../catalog/native-mechanics'
import { nativeIdentity, nativeSourceRecord } from '../domain/native-game'
import type { AppliedStatus } from '../domain/native-description/model'
import type { CatalogEntity, CatalogSnapshot, EntityRef } from '../domain/types'
import { MoneyText } from './MoneyText'
import { SourceReferences } from './KnowledgeValue'
import { Sources } from './Sources'
import { externalSources } from './source-display'
import { corroboratedFact } from '../catalog/source-corroboration'
import { bundledModIdentity } from '../domain/bundled-mods'

export function descriptionTextMatches(left: string | undefined, right: string | undefined): boolean {
  return Boolean(left?.trim() && right?.trim() && left.replace(/\s+/g, ' ').trim() === right.replace(/\s+/g, ' ').trim())
}

function compactFacts(text: string) {
  return text.replace(/([.!?])\n/g, '$1 ').replaceAll('\n', ' · ')
}

// Only merge adjacent facts. A status between them can change which effect the next line describes
function compactStatusLines(lines: readonly (string | AppliedStatus)[]) {
  const result: (string | AppliedStatus)[] = []
  for (const line of lines) {
    const previous = result.at(-1)
    if (typeof line === 'string' && typeof previous === 'string') result[result.length - 1] = `${previous}\n${line}`
    else result.push(line)
  }
  return result
}

export function ReferenceDescription({ entity, catalog, onOpenDefinition, compact = false, omitGeneratedLines, fallback = 'No description supplied.', hideGeneratedSummary = false, showClassMaster = true }: { entity: CatalogEntity; onOpenDefinition?: (ref: EntityRef) => void; catalog?: CatalogSnapshot; compact?: boolean; omitGeneratedLines?: readonly (string | undefined)[]; fallback?: string; hideGeneratedSummary?: boolean; showClassMaster?: boolean }) {
  const record = nativeSourceRecord(entity)
  const native = nativeDescription(entity)
  const guidanceCatalog = catalog ?? CURRENT_CATALOG
  const supplemental = referenceGuidance(guidanceCatalog, entity, 'destination')
  const generatedSummary = record && native && !record.Description && !native.lines.length
  // A source-record inventory is useful in evidence, but it is not a gameplay description
  const description = (hideGeneratedSummary || supplemental.length > 0) && generatedSummary ? undefined : referenceDescription(entity)
  const mechanic = nativeMechanic(entity)
  const field = entity.fields.Description
  const sourcesFor = (text: string) => {
    const matchesField = field?.state === 'known' && typeof field.value === 'string' && descriptionTextMatches(field.value, text)
    if (matchesField && catalog && !bundledModIdentity(entity) && corroboratedFact({ catalog, entity }, 'Description', field)) return []
    return externalSources(matchesField && field.sources?.length ? field.sources : entity.sources)
  }
  const keepLine = (line: string) => !omitGeneratedLines?.includes(line) || line === record?.Description || line === record?.Flavor
  const displayed = omitGeneratedLines && native?.lines.length ? native.lines.filter(keepLine).join('\n') : description
  // Preserve the game's generated wording in Sources while clarifying whose turns consume duration here
  const playerText = native && nativeIdentity(entity)?.database === 'status' && record?.DecrementOnEachUserTurn === true
    ? displayed?.split('\n').map(line => line === 'Ticks down on turn.' && line !== record.Description && line !== record.Flavor ? "Duration decreases on each of the holder's turns." : line).join('\n')
    : displayed
  const statusLines = native?.statusLines?.filter(line => typeof line !== 'string' || keepLine(line))
  const summary = compact && native && playerText ? compactFacts(playerText) : playerText
  const sources = sourcesFor(description ?? '')
  const text = native?.equipmentLines && catalog ? <EquipmentEffects catalog={catalog} entity={entity} lines={native.equipmentLines} onOpenDefinition={onOpenDefinition}/>
    : statusLines && catalog && !mechanic && entity.kind !== 'status' ? <span className="status-description">{(compact ? compactStatusLines(statusLines) : statusLines).map((line, index) => typeof line === 'string'
      ? <span key={index}><MoneyText stats>{compact ? compactFacts(line) : line}</MoneyText></span>
      : <AppliedStatusEffect key={index} compact={compact} application={line} catalog={catalog} entity={entity} onOpenDefinition={compact ? undefined : onOpenDefinition}/>)}</span>
    : <p style={{ whiteSpace: 'pre-line' }}><MoneyText stats={Boolean(native)}>{summary ?? fallback}</MoneyText></p>
  return <div className="reference-description">
    {displayed !== '' && (description || supplemental.length === 0) && (!compact && description && !native?.lines.length && !mechanic && sources.length ? <Sources anchor={text} label="Sources for Description"><SourceReferences sources={sources}/></Sources> : text)}
    {!compact && <ReferenceGuidance catalog={guidanceCatalog} entity={entity} kind="destination"/>}
    {!compact && showClassMaster && <ReferenceGuidance catalog={guidanceCatalog} entity={entity} kind="master-directions"/>}
    {!compact && mechanic?.calculationLinks?.length ? <p>{mechanic.calculationLinks.map(link => <a key={link.href} href={link.href} rel="noreferrer" target="_blank">{link.label} </a>)}</p> : null}
  </div>
}
