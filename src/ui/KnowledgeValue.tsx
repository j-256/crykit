import { gameVersionLabel } from '../domain/gameplay-compatibility'
import { StatText } from './StatText'
import { statColorStyle } from './stat-colors'
import { Money, MoneyText } from './MoneyText'
import { NATIVE_RECORD_FIELD } from '../domain/native-game'
import { CLASS_FIELDS, CRYSTAL_EDIT_FIELDS } from '../domain/crystal-edit'
import type { Knowledge, KnowledgeClaim, SourceRef } from '../domain/types'
import { displayedApplicability, externalSources, sourceDisplay, visibleSources } from './source-display'
import { fieldIconKey, isEquipmentPermissionField } from '../catalog/menu-icons'
import { GameIcon } from './GameIcon'
import { isStatRatingField } from '../domain/stat-ratings'
import { StatRatings } from './StatRatings'
import { Sources } from './Sources'

const COPPER_FIELD = /(?:^copper$|\(copper\)$)/i
const NATIVE_COPPER_FIELDS = new Set(['Money', 'Cost'])
const GROWTH_RATING_FIELDS = new Set([CLASS_FIELDS.ratings, CRYSTAL_EDIT_FIELDS.ratings, 'Growth ratings'])
export type MoneyFormat = 'coins' | 'integer'

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function StructuredValue({ value, field, nativeSource = false, moneyFormat = 'coins' }: { value: unknown; field?: string; nativeSource?: boolean; moneyFormat?: MoneyFormat }) {
  if (field && isStatRatingField(field)) return <StatRatings field={field} value={value}/>
  const native = nativeSource || field === NATIVE_RECORD_FIELD
  if (value === null) return <span>Not set in source</span>
  if (typeof value === 'string') {
    if (field === 'Game version') return <span>{gameVersionLabel(value)}</span>
    if (field === 'Scales with' || field === 'Affected resource' || field === 'Charge time' || field === 'Cost' && /(?:HP|MP|AP|CT|CD)\b/.test(value)) return <StatText cost={field === 'Cost'}>{value}</StatText>
    const parts = value.split(/(,\s*)/)
    if (field && parts.some(part => fieldIconKey(field, part))) return <span className="icon-values">{parts.map((part, index) => /^,\s*$/.test(part) ? <span key={index}>{part}</span> : <span className="icon-label" key={index}><GameIcon iconKey={fieldIconKey(field, part)}/><span><MoneyText>{part}</MoneyText></span></span>)}</span>
    return <span className="structured-value__text"><MoneyText>{value}</MoneyText></span>
  }
  if (moneyFormat === 'coins' && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && (COPPER_FIELD.test(field ?? '') || native && NATIVE_COPPER_FIELDS.has(field ?? ''))) return <Money copper={value} showCopperEquivalent={field === 'Cost (copper)'}/>
  if (typeof value === 'number' || typeof value === 'boolean') return <span>{String(value)}</span>
  if (Array.isArray(value)) {
    if (value.length === 0) return <span>None</span>
    if (value.every(isRecord)) {
      const columns = Array.from(new Set(value.flatMap((row) => Object.keys(row))))
      return <div className="structured-value__table" tabIndex={0}><table><thead><tr>{columns.map((column) => <th key={column} style={statColorStyle(column)}>{column}</th>)}</tr></thead><tbody>{value.map((row, rowIndex) => <tr key={rowIndex}>{columns.map((column) => <td key={column}><StructuredValue field={column} moneyFormat={moneyFormat} nativeSource={native} value={row[column]}/></td>)}</tr>)}</tbody></table></div>
    }
    return <ul className="structured-value__list" role="list">{value.map((entry, index) => <li key={index}><StructuredValue field={field} moneyFormat={moneyFormat} nativeSource={native} value={entry}/></li>)}</ul>
  }
  if (isRecord(value)) return <dl className={`structured-value__record${GROWTH_RATING_FIELDS.has(field ?? '') ? ' structured-value__record--ratings' : ''}`}>{Object.entries(value).map(([name, nested]) => <div key={name}><dt style={statColorStyle(name)}>{name}</dt><dd><StructuredValue field={name} moneyFormat={moneyFormat} nativeSource={native} value={nested}/></dd></div>)}</dl>
  return <span>{String(value)}</span>
}

function sourceHref(source: SourceRef): string | undefined {
  for (const candidate of [source.locator, source.sourceId]) {
    if (!candidate) continue
    try {
      const url = new URL(candidate)
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.href
    } catch {
      // Plain source identifiers remain visible without becoming links
    }
  }
  return undefined
}

export function SourceSummary({ source }: { source: SourceRef }) {
  const href = sourceHref(source)
  const display = sourceDisplay(source.sourceId)
  return <div className="source-summary"><strong>{href ? <a href={href} rel="noreferrer noopener" target="_blank">{display.label}</a> : display.label}</strong><p>{source.locator ?? source.sourceId}</p><small>{[source.snapshot, source.checkedAt ? `Checked ${source.checkedAt}` : undefined, display.detail, displayedApplicability(source)].filter(Boolean).join(' · ')}</small></div>
}

export function SourceReferences({ sources, includeGameExports = false }: { sources: readonly SourceRef[]; includeGameExports?: boolean }) {
  const displayed = includeGameExports ? sources : visibleSources(sources)
  if (sources.length > 0 && displayed.length === 0) return null
  return <div className="source-references">{displayed.length ? displayed.map((source, index) => <SourceSummary key={`${source.sourceId}:${source.locator ?? ''}:${index}`} source={source}/>) : <small>No source locator supplied</small>}</div>
}

interface ClaimSelection {
  readonly name: string
  readonly index?: number
  readonly onChange: (index: number) => void
}

export function ClaimList({ claims, selection, field, moneyFormat = 'coins' }: { claims: readonly KnowledgeClaim<unknown>[]; selection?: ClaimSelection; field?: string; moneyFormat?: MoneyFormat }) {
  // Keep disputed permission text and citations without presenting either branch as confirmed icons
  const valueField = isEquipmentPermissionField(field) ? undefined : field
  return <ol className="knowledge-claims">{claims.map((claim, index) => <li className="knowledge-claim" key={index}>
    {selection ? <label className="check-row"><input aria-describedby={`${selection.name}-claim-${index}`} checked={selection.index === index} name={selection.name} onChange={() => selection.onChange(index)} type="radio" value={index}/><strong>Use claim {index + 1}</strong></label> : <strong className="knowledge-claim__label">Claim {index + 1}</strong>}
    <Sources anchor={<div className="knowledge-claim__value" id={selection ? `${selection.name}-claim-${index}` : undefined}><StructuredValue field={valueField} moneyFormat={moneyFormat} value={claim.value}/></div>} label={`Sources for ${field ?? 'claim'} ${index + 1}`}><SourceReferences includeGameExports sources={claim.sources}/></Sources>
    {claim.note && <p className="knowledge-claim__note"><MoneyText>{claim.note}</MoneyText></p>}
  </li>)}</ol>
}

export function KnowledgeValue({ value, field, compact = false, showSources = false, moneyFormat = 'coins' }: { value: Knowledge<unknown>; field?: string; compact?: boolean; showSources?: boolean; moneyFormat?: MoneyFormat }) {
  if (value.state === 'known') {
    const content = <StructuredValue field={field} moneyFormat={moneyFormat} value={value.value}/>
    const sources = showSources ? externalSources(value.sources ?? []) : []
    return sources.length ? <Sources anchor={content} label={`Sources for ${field ?? 'value'}`}><SourceReferences sources={sources}/></Sources> : content
  }
  if (value.state === 'conflicting') return <><span>{value.claims.length} differing source values</span>{!compact && <ClaimList claims={value.claims} field={field} moneyFormat={moneyFormat}/>}</>
  if (value.state === 'notApplicable') return <span><MoneyText>{value.reason ?? 'Not applicable'}</MoneyText></span>
  const content = <span><MoneyText>{value.reason ?? 'Unknown'}</MoneyText></span>
  return showSources && value.sources?.length ? <Sources anchor={content} label={`Sources for ${field ?? 'value'}`}><SourceReferences includeGameExports sources={value.sources}/></Sources> : content
}
