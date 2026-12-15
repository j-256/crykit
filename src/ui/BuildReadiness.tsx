import { Select } from './Select'
import { rosterChoices } from './team-matching'
import { checkpointBuildView } from '../domain/team-checkpoints'
import { useRef, useState } from 'react'
import { sameBuildBehavior, effectiveScenarioAssignments, entityDefinitionKey, requirePlaythrough, selectedPlaythrough } from '../domain'
import type { Build, BuildRevision, CatalogRef, CatalogSnapshot, GearItem, LocalData, TeamScenario, ValidationIssue, ValidationReport } from '../domain/types'
import { groupValidationIssues } from './build-evidence'
import { NATIVE_SCOPE_UNVERIFIED } from '../domain/native-game'
import { Button, Field, InlineNotice } from './components'
import { Icon } from './icons'
import { StockButton } from './ItemStock'
import { gearItemDetails, gearMemberLabel, gearMembers } from './gear-presentation'
import { useStockReturnFocus } from './useStockReturnFocus'
import { catalogLocksMatch, entityName, ownRecordValue } from './model'
import { useNavigation, type AppRoute } from './navigation'

const VALIDATION_CODE = Object.freeze({
  catalogApplicabilityUnknown: 'CATALOG_APPLICABILITY_UNKNOWN',
  catalogSnapshotUnavailable: 'CATALOG_SNAPSHOT_UNAVAILABLE',
  ppLimitUnknown: 'PP_LIMIT_UNKNOWN',
  gameSetupFieldUnknown: 'GAME_SETUP_FIELD_UNKNOWN',
  suggestedSlotDefinition: 'SUGGESTED_SLOT_DEFINITION',
})

const SETUP_FIELD_LABELS: Readonly<Record<string, string>> = Object.freeze({ platform: 'Platform', gameVersion: 'Game version', mode: 'Game mode', difficulty: 'Difficulty', mods: 'Mods' })

interface ValidationAction {
  readonly label: string
  readonly route: AppRoute
}

function issueInputs(issue: ValidationIssue): Readonly<Record<string, unknown>> {
  return issue.inputs && typeof issue.inputs === 'object' && !Array.isArray(issue.inputs) ? issue.inputs as Readonly<Record<string, unknown>> : {}
}

function issueCatalog(issue: ValidationIssue, catalogs: readonly CatalogSnapshot[]): CatalogSnapshot | undefined {
  const inputs = issueInputs(issue)
  return typeof inputs.catalogId === 'string' && typeof inputs.revisionId === 'string'
    ? catalogs.find(catalog => catalog.id === inputs.catalogId && catalog.revisionId === inputs.revisionId)
    : undefined
}

function coverageRef(catalog: CatalogSnapshot): CatalogRef | undefined {
  const entity = Object.values(catalog.entities).find(candidate => candidate.kind === 'other' && /catalog coverage|coverage gaps/i.test(candidate.name))
  return entity ? { kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: entity.id } : undefined
}

function issueContext(issue: ValidationIssue, localData: LocalData, catalogs: readonly CatalogSnapshot[], report: ValidationReport, scenario?: TeamScenario, assigned?: string) {
  const details: string[] = []
  if (issue.ref) details.push(entityName(localData, catalogs, issue.ref))
  if (issue.characterId) details.push(ownRecordValue(requirePlaythrough(localData).characters, issue.characterId)?.name ?? issue.characterId)
  if (issue.slotId) details.push(ownRecordValue(localData.gameSetups, report.gameSetupRevisionId)?.slots.find((slot) => slot.id === issue.slotId)?.label ?? issue.slotId)
  if (assigned) details.push(`Assigned to ${assigned}`)
  else if (issue.ref && scenario && !issue.characterId) {
    const affected = Object.entries(effectiveScenarioAssignments(scenario)).flatMap(([characterId, revisionId]) => {
      const revision = revisionId ? checkpointBuildView(localData, revisionId) : undefined
      return revision && [...Object.values(revision.content.equipment).flatMap(selection => selection ? [selection] : []), ...revision.content.passives].some((selection) => entityDefinitionKey(selection.ref) === entityDefinitionKey(issue.ref!)) ? [ownRecordValue(requirePlaythrough(localData).characters, characterId)?.name ?? characterId] : []
    })
    if (affected.length) details.push(`Assigned to ${affected.join(', ')}`)
  }
  const inputs = issueInputs(issue)
  if (Object.keys(inputs).length > 0) {
    if (typeof inputs.field === 'string') details.push(SETUP_FIELD_LABELS[inputs.field] ?? inputs.field)
    const demand = typeof inputs.demand === 'number' ? inputs.demand : undefined
    const available = typeof inputs.available === 'number' ? inputs.available : typeof inputs.confirmedAvailable === 'number' ? inputs.confirmedAvailable : undefined
    if (demand !== undefined) details.push(`${demand} required${available !== undefined ? `, ${available} confirmed available` : ''}`)
  }
  if (issue.code === VALIDATION_CODE.catalogApplicabilityUnknown) {
    const catalog = issueCatalog(issue, catalogs)
    if (catalog) {
      const applicability = catalog.applicability
      if (applicability.state === 'unknown' && applicability.reason) details.push(applicability.reason)
      else if (applicability.state === 'conflicting') details.push("Sources disagree on this catalog's game compatibility")
    }
  }
  return [...new Set(details)].join(' · ')
}

function issueActions(issue: ValidationIssue, localData: LocalData, catalogs: readonly CatalogSnapshot[], report: ValidationReport): readonly ValidationAction[] {
  if (issue.dimension === 'inventory') return []
  if (issue.code === VALIDATION_CODE.ppLimitUnknown) return [{ label: 'Review passive rules', route: { page: { page: 'settings', section: 'game-setup' }, overlays: [], query: { gameSetup: [report.gameSetupRevisionId], focus: ['passives'] } } }]
  if (issue.characterId && (issue.code.includes('LEARN') || issue.code.startsWith('CLASS_'))) return [{ label: issue.code.startsWith('CLASS_') ? 'Review class unlocks' : 'Review learned skills', route: { page: { page: 'characters', view: 'character', characterId: issue.characterId, tab: 'current' }, overlays: [], query: {} } }]
  if (issue.code === VALIDATION_CODE.gameSetupFieldUnknown || issue.code === NATIVE_SCOPE_UNVERIFIED) return [{ label: 'Review setup', route: { page: { page: 'settings', section: 'game-setup' }, overlays: [], query: { gameSetup: [report.gameSetupRevisionId], focus: ['setup'] } } }]
  if (issue.code === VALIDATION_CODE.suggestedSlotDefinition) return [{ label: 'Review equipment slots', route: { page: { page: 'settings', section: 'game-setup' }, overlays: [], query: { gameSetup: [report.gameSetupRevisionId], focus: ['slots'] } } }]
  if (issue.code === VALIDATION_CODE.catalogApplicabilityUnknown) {
    const catalog = issueCatalog(issue, catalogs)
    const ref = catalog ? coverageRef(catalog) : undefined
    return [
      { label: 'Review catalog coverage', route: ref ? { page: { page: 'reference', view: 'detail', ref }, overlays: [], query: {} } : { page: { page: 'reference', view: 'list' }, overlays: [], query: { v: ['1'], q: ['catalog coverage'] } } },
      { label: 'Import reference data', route: { page: { page: 'settings', section: 'data' }, overlays: [], query: {} } },
    ]
  }
  if (issue.code === VALIDATION_CODE.catalogSnapshotUnavailable) return [{ label: 'Import reference data', route: { page: { page: 'settings', section: 'data' }, overlays: [], query: {} } }]
  if (issue.ref) return [{ label: `Inspect ${entityName(localData, catalogs, issue.ref)}`, route: { page: { page: 'reference', view: 'detail', ref: issue.ref }, overlays: [], query: {} } }]
  return []
}

function issueGroupPresentation(issue: ValidationIssue, count: number): { readonly summary: string; readonly detail?: string } {
  if (issue.code === VALIDATION_CODE.gameSetupFieldUnknown) return { summary: `Setup needs review${count > 1 ? ` · ${count} fields` : ''}`, detail: "Record this Build's version, difficulty, and mods. Checks need source data verified for that setup." }
  if (issue.code === VALIDATION_CODE.suggestedSlotDefinition) return { summary: `Standard equipment slots in use${count > 1 ? ` · ${count} slots` : ''}`, detail: 'These slots use the standard PC layout. Check the Game Setup for version and platform coverage.' }
  if (issue.code === VALIDATION_CODE.catalogApplicabilityUnknown) return { summary: 'Reference coverage is limited', detail: "This catalog's compatibility with your Game Setup is unverified." }
  if (issue.code === NATIVE_SCOPE_UNVERIFIED) return { summary: 'Compatibility has not been verified', detail: 'This game data is unverified for your platform, version, or mods. Check the source details before relying on it.' }
  if (issue.code === VALIDATION_CODE.catalogSnapshotUnavailable) return { summary: 'Pinned reference is unavailable', detail: 'Import the missing catalog version to run these checks.' }
  return { summary: `${issue.status === 'invalid' ? 'Needs attention' : 'Unknown'}: ${issue.message}${count > 1 ? ` (${count} checks)` : ''}` }
}

function StockActions({ localData, catalogs, item, memberName, disabled, onOpen }: {
  localData: LocalData
  catalogs: readonly CatalogSnapshot[]
  item: GearItem
  memberName: ReturnType<typeof gearMemberLabel>
  disabled: boolean
  onOpen: () => void
}) {
  const navigation = useNavigation()
  const { position, sources, chooseSource, editable } = gearItemDetails(localData, catalogs, item, memberName)
  const name = position?.observedName ?? entityName(localData, catalogs, item.ref)
  return <div className="validation-actions validation-stock">
    {chooseSource ? sources.map(({ entity, ref, uses }, index) => {
      if (entity?.kind !== 'item') return null
      const label = `${entity.name} · Source ${index + 1}`
      return <div className="validation-stock__source" key={entityDefinitionKey(ref)}>
        <span>{label} · {uses.map(use => use.label).join(', ')}</span>
        <StockButton item={ref} name={label} editing={false} disabled={disabled} onOpen={onOpen}/>
      </div>
    }) : editable?.entity && <StockButton item={editable.ref} name={editable.entity.name} editing={Boolean(position)} disabled={disabled} onOpen={onOpen}/>}
    <Button type="button" tone="quiet" onClick={() => navigation.navigate({
      page: { page: 'inventory', view: 'list' }, overlays: [], query: { q: [name] },
    })}>Review stock for {name}</Button>
  </div>
}

export function ValidationPanel({ report, localData, catalogs, scenario, stockDisabled = false }: {
  report?: ValidationReport
  localData: LocalData
  catalogs: readonly CatalogSnapshot[]
  scenario?: TeamScenario
  stockDisabled?: boolean
}) {
  const navigation = useNavigation()
  const overview = useRef<HTMLDivElement>(null)
  const onStock = useStockReturnFocus(overview)
  const labels: Record<string, string> = { structure: 'Structure', equipment: 'Equipment', passives: 'Passives', characterReadiness: 'Character readiness', inventory: 'Shared stock', gameSetupCertainty: 'Setup and reference coverage', calculationReadiness: 'Calculation readiness' }
  if (!report) return <InlineNotice title="Choose a party plan">Assign a saved checkpoint to a party plan to check learning and shared stock.</InlineNotice>
  const dimensions = Object.entries(report.dimensions)
  const concerns = dimensions.filter(([, result]) => result.status === 'invalid' || result.status === 'undetermined')
  const invalidCount = concerns.filter(([, result]) => result.status === 'invalid').length
  const clearCount = dimensions.filter(([, result]) => result.status === 'valid').length
  const overviewStatus = invalidCount > 0 ? 'invalid' : concerns.length > 0 ? 'undetermined' : 'valid'
  const overviewTitle = overviewStatus === 'invalid' ? 'Party needs changes' : overviewStatus === 'undetermined' ? 'Some party checks are unresolved' : 'No known party issues'
  // Stock issues point to the representative pin. Its copies can also belong to members using other pins
  const gear = new Map(report.gear.items.map(item => [entityDefinitionKey(item.ref), item]))
  const memberName = scenario ? gearMemberLabel(localData, { kind: 'party', scenario, report }) : () => undefined
  return <div className="validation-list">
    <div className="validation-overview" data-status={overviewStatus} ref={overview} tabIndex={-1}>
      <Icon name={overviewStatus === 'valid' ? 'check' : overviewStatus === 'invalid' ? 'close' : 'warning'}/>
      <strong>{overviewTitle}</strong><small>{clearCount} {clearCount === 1 ? 'check' : 'checks'} clear</small>
    </div>
    {concerns.map(([dimension, result]) => <div className={`validation-item validation-item--${result.status}`} key={dimension}>
      <span className="validation-item__icon"><Icon name={result.status === 'invalid' ? 'close' : 'warning'}/></span>
      <div><strong>{labels[dimension] ?? dimension}</strong>{groupValidationIssues(result.issues).map(group => {
        const first = group[0]!
        const presentation = issueGroupPresentation(first, group.length)
        const actions = new Map(group.flatMap(issue => issueActions(issue, localData, catalogs, report).map(action => [`${action.label}:${JSON.stringify(action.route)}`, action] as const)))
        return <details className="validation-group" open={first.status === 'invalid' && first.dimension === 'inventory'} key={`${first.code}:${first.message}:${first.status}`}>
          <summary>{presentation.summary}</summary>
          {presentation.detail && <p>{presentation.detail}</p>}
          <ul className="validation-issues">{group.map((issue, index) => {
            const item = issue.dimension === 'inventory' && issue.ref ? gear.get(entityDefinitionKey(issue.ref)) : undefined
            return <li key={item ? entityDefinitionKey(item.ref) : index}>
              {issueContext(issue, localData, catalogs, report, scenario, item && gearMembers(item, memberName)) || issue.message}
              {issue.suggestion && <small>{issue.suggestion}</small>}
              {item && <StockActions localData={localData} catalogs={catalogs} item={item} memberName={memberName} disabled={stockDisabled} onOpen={onStock}/>}
            </li>
          })}</ul>
          {actions.size > 0 && <div className="validation-actions">{[...actions].map(([key, action]) =>
            <Button key={key} onClick={() => navigation.navigate(action.route)} tone="quiet" type="button">{action.label}</Button>
          )}</div>}
        </details>
      })}</div>
    </div>)}
  </div>
}

export function BuildReadinessAssignment({ build, revision, localData, disabled, onAssign, onCompare, scenarioId, onScenarioChange }: { onCompare?: (characterId?: string) => void; scenarioId?: string; onScenarioChange: (scenarioId: string) => void; build: Build; revision: BuildRevision; localData: LocalData; disabled: boolean; onAssign: (scenarioId: string, characterId: string, revisionId: string) => Promise<void> }) {
  void build
  const navigation = useNavigation()
  const scenarios = Object.values((selectedPlaythrough(localData)?.scenarios ?? {})).filter((scenario) => {
    return scenario.kind !== 'recordedCurrent' && sameBuildBehavior(localData.gameSetups[scenario.gameSetupRevisionId], localData.gameSetups[revision.gameSetupRevisionId]) && catalogLocksMatch(scenario.catalogLock, revision.catalogLock)
  })
  const [characterChoice, setCharacterChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const scenario = scenarios.find((entry) => entry.id === scenarioId) ?? scenarios.find((entry) => entry.id === selectedPlaythrough(localData)?.activeScenarioId) ?? scenarios[0]
  const members = new Set(scenario?.memberIds ?? [])
  const { options } = rosterChoices(Object.values(selectedPlaythrough(localData)?.characters ?? {}))
  const characters = options.filter(character => members.has(character.id))
  const character = characters.find((entry) => entry.id === characterChoice) ?? characters[0]
  const assignment = scenario && character ? effectiveScenarioAssignments(scenario)[character.id] : undefined
  const assigned = Boolean(assignment && checkpointBuildView(localData, assignment)?.id === revision.id)
  const assign = async () => {
    if (!scenario || !character || busy || disabled) return
    setBusy(true)
    setError(undefined)
    try { await onAssign(scenario.id, character.id, revision.id); onScenarioChange(scenario.id) } catch (reason) { setError(reason instanceof Error ? reason.message : 'The assignment could not be saved.') } finally { setBusy(false) }
  }
  return <>{onCompare && <Button disabled={disabled} icon="check" onClick={() => onCompare(character?.id)} tone="secondary">Compare / record on a character</Button>}<section aria-label="Assign revision for readiness" className="readiness-assignment stack">
    <h3>Check party readiness</h3>
    <p>Assign saved r{revision.revision} to a tracked character in a party plan. Check stock and learned skills before using it in game. Assigning does not change the recorded loadout.</p>
    {disabled && <p>Save or discard editor changes before assigning a revision.</p>}
    {scenarios.length > 0 && characters.length > 0 ? <><div className="grid-2"><Field label="Party plan"><Select disabled={busy || disabled} onChange={(event) => onScenarioChange(event.target.value)} value={scenario?.id}>{scenarios.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</Select></Field><Field label="Tracked character"><Select disabled={busy || disabled} onChange={(event) => setCharacterChoice(event.target.value)} value={character?.id}>{characters.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</Select></Field></div><div className="cluster"><Button disabled={busy || disabled || assigned} onClick={() => void assign()} type="button">{busy ? 'Assigning...' : assigned ? 'Revision assigned' : 'Assign revision to party'}</Button><Button disabled={busy || disabled} onClick={() => { if (scenario) navigation.navigate({ page: { page: 'builds', view: 'scenario', scenarioId: scenario.id }, overlays: [], query: {} }) }} tone="quiet" type="button">Open party plan</Button></div></> : <div className="cluster">{characters.length === 0 && <Button disabled={disabled} onClick={() => navigation.navigate({ page: { page: 'characters', view: 'new' }, overlays: [], query: {} })} type="button">Add a character</Button>}{scenarios.length === 0 && <><p>No editable party plan matches this checkpoint's Game Setup and catalog version.</p><Button disabled={disabled} onClick={() => navigation.navigate({ page: { page: 'builds', view: 'scenario-new' }, overlays: [], query: { forRevision: [revision.id] } })} type="button">Create a party plan</Button></>}</div>}
    {error && <InlineNotice title="Assignment not saved" tone="danger">{error} Retry after resolving the save problem.</InlineNotice>}
  </section></>
}
