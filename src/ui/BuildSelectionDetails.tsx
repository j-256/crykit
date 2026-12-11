import { ReferenceGuidance } from './ReferenceGuidance'
import { GameIcon } from './GameIcon'
import { STARTER_CATALOG_ID } from '../catalog/catalog-ids'
import { definitionOrigins } from '../domain/definition-origins'
import { ReferenceLink } from './ReferenceLink'
import type { ReactNode } from 'react'
import { modPlanningReason } from '../catalog/mods'
import { corroboratedFact } from '../catalog/source-corroboration'
import { bundledModIdentity } from '../domain/bundled-mods'
import { CLASS_FIELDS, CRYSTAL_EDIT_FIELDS } from '../domain/crystal-edit'
import { EQUIPMENT_CATEGORIES } from '../domain/equipment-categories'
import { catalogEntity } from '../domain/entity-identities'
import type { CatalogSnapshot, GameSetupRevision, LocalData } from '../domain/types'
import { MoneyText } from './MoneyText'
import { compactKnowledge, decisionFacts, definitionChoiceSourceLabel, nativeStatSourceNotice, ppCostLabel, selectionSummaryLines } from './build-evidence'
import { definitionKindLabel, type DefinitionOption } from './definitions'
import { HistoricalInnateLearningBadge, ModBadge } from './DefinitionModLabel'
import { KnowledgeValue, SourceReferences } from './KnowledgeValue'
import { StatLabel } from './StatRatings'
import { fieldIconKey } from '../catalog/menu-icons'
import { CatalogArtworkSource, hasExternalCatalogArtwork } from './WikiSprite'
import { Icon } from './icons'
import { Sources } from './Sources'
import { externalSources } from './source-display'
import { CommandAbilities } from './CommandAbilities'

const MONK_JOB_ENTITY_ID = 'base:job:5'
export function isNativeMonk(ref: DefinitionOption['ref'] | null | undefined) {
  return ref?.kind === 'catalog' && ref.catalogId === STARTER_CATALOG_ID && ref.entityId === MONK_JOB_ENTITY_ID
}
const PERMISSION_GROUP_LABELS = Object.freeze({ Weapons: 'Weapons', 'Armor & headgear': 'Armor', 'Accessories & shields': 'Off hand' })

function classPermissionFacts(option: DefinitionOption) {
  const field = [CLASS_FIELDS.equipment, CRYSTAL_EDIT_FIELDS.equipment].find(field => Object.hasOwn(option.record.fields, field))
  if (!field) return undefined
  const value = option.record.fields[field]!
  // An explicit unknown or unsupported native field must not revive older known permissions
  if (value.state !== 'known' || !Array.isArray(value.value) || value.value.length === 0 || !value.value.every(type => typeof type === 'string' && Object.hasOwn(EQUIPMENT_CATEGORIES, type))) return [{ label: 'Equipment permissions', field, value }]
  const groups = new Map<string, string[]>()
  for (const type of value.value) {
    // Generic accessory permission adds no class distinction; individual items can still carry restrictions
    if (type === 'Accessory') continue
    const category = EQUIPMENT_CATEGORIES[type as keyof typeof EQUIPMENT_CATEGORIES]
    const label = PERMISSION_GROUP_LABELS[category.group]
    groups.set(label, [...(groups.get(label) ?? []), category.label])
  }
  return [...groups].map(([label, names]) => ({ label, field, value: { ...value, value: names.join(', ') } }))
}

function classCommandFact(option: DefinitionOption) {
  // A native unknown must not fall back to an older command label
  const commandField = [CLASS_FIELDS.command, CRYSTAL_EDIT_FIELDS.command, 'Command'].find(field => Object.hasOwn(option.record.fields, field)) ?? CLASS_FIELDS.command
  return { label: 'Command', field: commandField, value: option.record.fields[commandField] ?? { state: 'unknown' as const } }
}

function selectionFacts(option: DefinitionOption, showClassPermissions: boolean) {
  const facts = decisionFacts(option.record).map(fact => ({ ...fact, field: fact.label }))
  if (option.kind !== 'class') return facts.filter(({ label }) => !['passive', 'innate'].includes(option.kind) || !/^(pp|cost)$/i.test(label))
  const command = classCommandFact(option)
  if (!showClassPermissions) return [command]
  const permissions = classPermissionFacts(option)
  return [command, ...(permissions ?? []), ...facts.filter(({ label }) => !/^command$/i.test(label) && !(permissions && /^(weapons?|armors?|accessories)$/i.test(label)))]
}

function ClassSummaryFact({ label, value, interactiveHelp }: ReturnType<typeof decisionFacts>[number] & { interactiveHelp: boolean }) {
  const text = compactKnowledge(value)
  if (/^command$/i.test(label)) {
    const iconKey = fieldIconKey(label, text)
    return <span className="build-class-facts__command">{iconKey ? <GameIcon iconKey={iconKey}/> : <Icon name="tome"/>}<span>Command: {text}</span></span>
  }
  if (/^(weapons?|armors?|off hand)$/i.test(label) && value.state === 'known') {
    const entries = typeof value.value === 'string' ? value.value.split(',').map(part => part.trim()).filter(Boolean) : Array.isArray(value.value) && value.value.every(part => typeof part === 'string') ? value.value as readonly string[] : undefined
    if (entries?.length) return <span className="build-class-facts__types">{entries.map((name, index) => {
      const iconKey = fieldIconKey(label, name)
      return iconKey ? <span aria-label={`${label}: ${name}`} className="build-class-facts__equipment" data-tooltip={label === 'Off hand' ? `${name} (off hand)` : name} key={`${name}:${index}`} role="img" tabIndex={interactiveHelp ? 0 : undefined}><GameIcon iconKey={iconKey}/></span> : <span key={`${name}:${index}`}>{name}</span>
    })}</span>
  }
  return <span>{label}: {text}</span>
}

export function PickerClassCommand({ option }: { option: DefinitionOption }) {
  return <small className="picker-class-command"><ClassSummaryFact {...classCommandFact(option)} interactiveHelp={false}/></small>
}

export function PickerClassProficiencies({ option }: { option: DefinitionOption }) {
  const permissions = classPermissionFacts(option)
  const facts = permissions ?? decisionFacts(option.record).filter(({ label }) => !/^(command|cost)$/i.test(label))
  const weapons = facts.filter(({ label }) => /^weapons?$/i.test(label))
  const defense = [...facts.filter(({ label }) => /^off hand$/i.test(label)), ...facts.filter(({ label }) => /^armors?$/i.test(label))]
  const other = facts.filter(fact => !weapons.includes(fact) && !defense.includes(fact))
  // Only a decoded equipment list establishes that an omitted group has no proficiencies
  const decoded = permissions !== undefined && !permissions.some(fact => fact.label === 'Equipment permissions')
  // Monk's job description identifies unarmed combat as its specialty even though fists have no equipment type
  if (decoded && !weapons.length && isNativeMonk(option.ref)) {
    weapons.push({ label: 'Weapons', value: { state: 'known', value: 'Unarmed' } })
  }
  const renderFact = (fact: (typeof facts)[number]) => <ClassSummaryFact {...fact} interactiveHelp={false} key={fact.label}/>
  return <span className="build-class-facts picker-class-proficiencies">
    {(decoded || weapons.length > 0 || defense.length > 0) && Object.entries({ Weapons: weapons, Defense: defense }).map(([label, group]) => <span className="picker-class-proficiencies__row" key={label}>
      <span>{label}</span><span className="picker-class-proficiencies__icons">{group.length ? group.map(renderFact) : decoded ? 'None' : 'Unknown'}</span>
    </span>)}
    {other.map(renderFact)}
    {!facts.length && !decoded && <span>Equipment permissions: Unknown</span>}
  </span>
}

function SelectionSummary({ option, showPpCost = false }: { option: DefinitionOption; showPpCost?: boolean }) {
  const passive = ['passive', 'innate'].includes(option.kind)
  return <>{showPpCost && passive && <p>{ppCostLabel(option)}</p>}<ul className="build-selection-details__summary">{selectionSummaryLines(option).filter(line => !passive || !/^(cost|pp):/i.test(line)).map(line => <li key={line}><MoneyText stats>{line}</MoneyText></li>)}</ul></>
}

export function BuildSelectionFacts({ option, interactiveHelp = true, showClassPermissions = true }: { option: DefinitionOption; interactiveHelp?: boolean; showClassPermissions?: boolean }) {
  const facts = selectionFacts(option, showClassPermissions).filter(({ label }) => !/^cost$/i.test(label))
  if (option.kind === 'class' && facts.length) return <span className="build-selection-facts build-class-facts">{[...facts].sort((left, right) => Number(!/^command$/i.test(left.label)) - Number(!/^command$/i.test(right.label))).slice(0, 4).map(fact => <ClassSummaryFact interactiveHelp={interactiveHelp} key={fact.label} {...fact}/>)}</span>
  const lines = selectionSummaryLines(option).filter(line => !/^(cost|pp):/i.test(line))
  return <span className="build-selection-facts"><MoneyText stats>{lines.length ? lines.slice(0, 4).join(' · ') : 'Stats and effects not recorded'}</MoneyText></span>
}

export function BuildSelectionDetails({ option, comparedWith, alternatives = [], catalogs = [], localData, gameSetup, heading, showClassPermissions = true }: { option: DefinitionOption; comparedWith?: DefinitionOption; alternatives?: readonly DefinitionOption[]; catalogs?: readonly CatalogSnapshot[]; localData?: LocalData; gameSetup?: GameSetupRevision; heading?: ReactNode; showClassPermissions?: boolean }) {
  const visibleFacts = (value: DefinitionOption) => selectionFacts(value, showClassPermissions)
  const facts = visibleFacts(option)
  const command = facts.find(fact => /^command$/i.test(fact.label))
  const showAbilities = option.kind === 'class' && localData !== undefined
  const displayedFacts = showAbilities ? facts.filter(fact => !/^command$/i.test(fact.label)) : facts
  const previous = comparedWith && comparedWith.key !== option.key ? visibleFacts(comparedWith) : undefined
  const labels = [...new Set([...facts.map((fact) => fact.label), ...(previous?.map((fact) => fact.label) ?? [])])].sort((left, right) => Number(/^cost$/i.test(left)) - Number(/^cost$/i.test(right)))
  const sourceNotice = nativeStatSourceNotice(option.record)
  // Sub-command evidence covers its command and ability membership, without implying growth or equipment access
  const membershipField = [CLASS_FIELDS.abilities, CRYSTAL_EDIT_FIELDS.abilities].find(field => Object.hasOwn(option.record.fields, field))
  // Grouped permission labels are presentation only; corroboration checks the complete original field
  const sourceFields = option.kind === 'class' ? { ...Object.fromEntries(facts.map(({ field, value }) => [field, option.record.fields[field] ?? value])), ...(showAbilities && membershipField ? { [membershipField]: option.record.fields[membershipField]! } : {}) } : option.record.fields
  const values = [...Object.values(sourceFields), ...(option.ppCost ? [option.ppCost] : [])]
  const fieldSources = values.flatMap(value => value.state === 'conflicting' ? value.claims.flatMap(claim => claim.sources) : value.state === 'notApplicable' ? [] : value.sources ?? [])
  const catalog = option.ref.kind === 'catalog' ? catalogs.find(catalog => option.ref.kind === 'catalog' && catalog.id === option.ref.catalogId && catalog.revisionId === option.ref.catalogRevisionId) : undefined
  const entity = catalog && option.ref.kind === 'catalog' ? catalogEntity(catalog, option.ref.entityId) : undefined
  const origins = entity && catalog ? definitionOrigins(catalog, entity) : undefined
  const localized = origins && JSON.stringify(origins.mechanical) !== JSON.stringify(origins.text)
  const target = entity && catalog && !bundledModIdentity(option.record) ? { catalog, entity: { ...option.record, id: entity.id } } : undefined
  // Only exact field receipts can quiet citations; imported or changed facts keep their evidence
  const verified = option.kind === 'class' && Object.entries(sourceFields).every(([field, value]) => corroboratedFact(target, field, value))
  const sourceRefs = option.kind === 'class' ? fieldSources.length ? fieldSources : option.record.sources : [...option.record.sources, ...fieldSources]
  const external = verified ? [] : externalSources(sourceRefs)
  const externalArtwork = option.ref.kind === 'catalog' && hasExternalCatalogArtwork(option.ref.catalogId, { ...option.record, id: option.ref.entityId })
  const uncertain = alternatives.length > 0 || facts.some(fact => fact.value.state === 'unknown' || fact.value.state === 'conflicting') || option.ppCost?.state === 'unknown' || option.ppCost?.state === 'conflicting'
  const showSources = external.length > 0 || externalArtwork || uncertain || option.ref.kind === 'personal' || option.kind === 'class' && !verified && sourceRefs.length > 0
  const identity = heading ?? <strong>{option.name}</strong>
  const sourceControl = showSources ? <Sources anchor={identity} label={`Sources for ${option.name}`}><p>{definitionChoiceSourceLabel(option)}</p>{sourceNotice && <p>{sourceNotice}</p>}{option.kind !== 'class' && option.record.rawDescription && <p><MoneyText>{option.record.rawDescription}</MoneyText></p>}{alternatives.length > 0 && <p className="field__hint">Similar spelling: {alternatives.map((other) => other.name).join(', ')}. These entries have separate IDs. CryKit has not confirmed they are the same item.</p>}<dl className="definition-list">{Object.entries(sourceFields).sort(([left], [right]) => Number(/^cost$/i.test(left)) - Number(/^cost$/i.test(right))).map(([label, value]) => <div className="definition-row" key={label}><dt>{label}</dt><dd><KnowledgeValue field={label} showSources value={value}/></dd></div>)}{option.ppCost && <div className="definition-row"><dt>PP cost</dt><dd><KnowledgeValue showSources value={option.ppCost}/></dd></div>}</dl><p className="field__hint">{option.sourceLabel}</p><SourceReferences includeGameExports sources={option.kind === 'class' ? sourceRefs : uncertain ? option.record.sources : externalSources(option.record.sources)}/>{option.ref.kind === 'catalog' && <CatalogArtworkSource catalogId={option.ref.catalogId} entity={{ ...option.record, id: option.ref.entityId }}/>}</Sources> : null
  const legacyInnate = option.kind === 'innate' && !option.modAvailability?.requiredMod
  const showPpCost = !previous && ['passive', 'innate'].includes(option.kind)
  return <div className="build-selection-details">
    {origins && <nav aria-label="Definition contributors"><ReferenceLink refValue={origins.mechanical}>{localized ? 'Gameplay data' : 'View in Reference'}</ReferenceLink>{localized && <> · <ReferenceLink refValue={origins.text}>Translated text</ReferenceLink></>}</nav>}
    <div className="cluster">{sourceControl ?? identity}{legacyInnate && <HistoricalInnateLearningBadge record={option.record}/>}{option.modAvailability?.requiredMod && <ModBadge name={option.modAvailability.requiredMod} showState={false} state={option.modAvailability.state}/>}{(!heading || showPpCost) && <small>{!heading ? definitionKindLabel(option.kind) : ''}{showPpCost ? `${!heading ? ' · ' : ''}${ppCostLabel(option)}` : ''}</small>}</div>
    {modPlanningReason(option.modAvailability) && <p className="field__hint">{modPlanningReason(option.modAvailability)}</p>}
    {previous && option.kind !== 'class' ? <table className="build-fact-table"><caption>Catalog facts compared with {comparedWith!.name}</caption><thead><tr><th>{comparedWith!.name}</th><th>{option.name}</th></tr></thead><tbody><tr><td><SelectionSummary option={comparedWith!} showPpCost/></td><td><SelectionSummary option={option} showPpCost/></td></tr></tbody></table> : previous ? <table className="build-fact-table"><caption>Catalog facts compared with {comparedWith!.name}</caption><thead><tr><th>Field</th><th>{comparedWith!.name}</th><th>{option.name}</th></tr></thead><tbody>{labels.map((label) => <tr key={label}><th><StatLabel label={label}/></th><td><KnowledgeValue compact field={label} value={previous.find((fact) => fact.label === label)?.value ?? { state: 'unknown' }}/></td><td><KnowledgeValue compact field={label} value={facts.find((fact) => fact.label === label)?.value ?? { state: 'unknown' }}/></td></tr>)}</tbody></table> : option.kind === 'class' ? <dl className="definition-list">{displayedFacts.map(({ label, value }) => <div className="definition-row" key={label}><dt><StatLabel label={label}/></dt><dd><KnowledgeValue compact field={label} value={value}/></dd></div>)}</dl> : <SelectionSummary option={option}/>}
    {catalog && option.ref.kind === 'catalog' && (option.kind !== 'class' || showClassPermissions) && <><ReferenceGuidance catalog={catalog} entity={option.record} kind="destination"/><ReferenceGuidance catalog={catalog} entity={option.record} kind="master-directions"/></>}
    {showAbilities && <CommandAbilities catalogs={catalogs} command={command?.value.state === 'known' && typeof command.value.value === 'string' ? command.value.value : 'Command abilities'} gameSetup={gameSetup} localData={localData} option={option}/>}
  </div>
}
