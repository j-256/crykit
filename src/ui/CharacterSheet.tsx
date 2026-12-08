import { statColorStyle } from './stat-colors'
import { PC_CALCULATION_SCOPE } from '../domain/calculation-rules'
import type { ReactNode } from 'react'
import { gameSetupMode } from '../domain/game-rules'
import { definitionModAvailability, type DefinitionModAvailability } from '../catalog/mods'
import { snapshotSlots, type SnapshotValue } from '../domain/character-snapshots'
import type { CatalogSnapshot, CharacterSnapshot, EntityRef, Knowledge, LocalData, GameSetupRevision, SourceRef } from '../domain/types'
import { IconButton, InlineNotice } from './components'
import { entityName, formatRelativeDate, ownRecordValue, resolveEntity } from './model'
import { useNavigation, type AppRoute } from './navigation'
import { ModBadge } from './DefinitionModLabel'
import { Sources } from './Sources'
import { displayedApplicability, externalSources } from './source-display'
import { battleCalculationSummary } from './battle-calculation-summary'

const GAME_SETUP_SETTINGS_ROUTE: AppRoute = { page: { page: 'settings', section: 'playthrough' }, overlays: [], query: {} }
const RECORDED_MOD_EXPLANATIONS: Readonly<Record<DefinitionModAvailability['state'], string>> = {
  unknown: 'This snapshot does not record whether the mod was enabled.',
  conflicting: 'This snapshot has conflicting records about whether the mod was enabled.',
  enabled: 'The mod was recorded as enabled.',
  disabled: 'The mod was recorded as disabled. This selection is kept as recorded.',
}

interface RecordedContext {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly gameSetup?: GameSetupRevision
}

function sourceLabel(source: SourceRef): string {
  return [source.sourceId, source.locator, source.snapshot, displayedApplicability(source), source.checkedAt].filter(Boolean).join(' · ')
}

export function RecordedModStatus({ availability, className = '' }: { readonly availability: DefinitionModAvailability; readonly className?: string }) {
  const navigation = useNavigation()
  if (!availability.requiredMod) return null
  return <details className={`recorded-sources recorded-mod ${className}`}>
    <summary><ModBadge name={availability.requiredMod} state={availability.state}/></summary>
    <p>This entry comes from the {availability.requiredMod} mod. {RECORDED_MOD_EXPLANATIONS[availability.state]} This label does not check slot compatibility.</p>
    <p>Choose updated rules in <a href={navigation.href(GAME_SETUP_SETTINGS_ROUTE)} onClick={(event) => { if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); navigation.navigate(GAME_SETUP_SETTINGS_ROUTE) } }}>Playthrough game settings</a>, then capture a new character snapshot. Edit rules under Saved Setups. Earlier snapshots keep their mod settings.</p>
  </details>
}

function DefinitionLink({ localData, catalogs, gameSetup, value, showIdentity }: RecordedContext & { readonly value: EntityRef; readonly showIdentity?: boolean }) {
  const navigation = useNavigation()
  const route = { page: { page: 'reference', view: 'detail', ref: value } as const, overlays: [], query: {} }
  const availability = definitionModAvailability(localData, value, gameSetup, catalogs)
  const entity = resolveEntity(localData, catalogs, value)
  const showSources = showIdentity && (value.kind === 'personal' || !entity || externalSources(entity.sources).length > 0)
  const link = <a href={navigation.href(route)} onClick={(event) => { if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); navigation.navigate(route) } }}>{entityName(localData, catalogs, value)}</a>
  return <div className="recorded-definition">{showSources ? <Sources anchor={link} label={`Sources for ${entityName(localData, catalogs, value)}`}><small>{value.kind === 'personal' ? `Custom definition: ${value.definitionId}` : `Catalog: ${value.catalogId} · revision: ${value.catalogRevisionId} · entry: ${value.entityId}`}</small></Sources> : link}<RecordedModStatus availability={availability}/></div>
}

function RecordedKnowledge<T>({ value, format }: { readonly value: Knowledge<T>; readonly format: (value: T) => ReactNode }) {
  if (value.state === 'conflicting') return <div>Conflicting claims<ul className="recorded-claims">{value.claims.map((claim, index) => <li key={index}>{claim.sources.length > 0 ? <Sources anchor={format(claim.value)} label={`Sources for observation claim ${index + 1}`}><p>{claim.sources.map(sourceLabel).join('; ')}</p></Sources> : format(claim.value)}{claim.note && <small>{claim.note}</small>}</li>)}</ul></div>
  const content = <>{value.state === 'known' ? format(value.value) : value.state === 'notApplicable' ? 'Not applicable' : 'Unknown'}{'reason' in value && value.reason && <small>{value.reason}</small>}</>
  return <div>{'sources' in value && value.sources?.length ? <Sources anchor={content} label="Sources for observation">{value.sources.map((source, index) => <p key={index}>{sourceLabel(source)}</p>)}</Sources> : content}</div>
}

export function SnapshotValueView({ localData, catalogs, gameSetup: recordedGameSetup, value, showIdentity }: RecordedContext & { readonly value: SnapshotValue; readonly showIdentity?: boolean }) {
  const definition = (ref: EntityRef) => <DefinitionLink catalogs={catalogs} localData={localData} gameSetup={recordedGameSetup} showIdentity={showIdentity} value={ref}/>
  if (value.kind === 'unrecorded') return <>Unrecorded</>
  if (value.kind === 'sources') return value.value.length ? <Sources label="Sources for observation">{value.value.map((source, index) => <p key={index}>{sourceLabel(source)}</p>)}</Sources> : <>Unrecorded</>
  if (value.kind === 'text') return <>{value.value === '' ? 'Empty text' : value.value ?? 'Unrecorded'}</>
  if (value.kind === 'calculation') {
    const plan = value.value
    return plan ? <div><p>{`${PC_CALCULATION_SCOPE} (${gameSetupMode(recordedGameSetup) ?? plan.pcMode ?? 'standard'})`} · level {plan.level ?? 'unknown'} · {plan.growthMode === 'primary' ? 'follows primary class' : 'manual growth'}</p>{plan.growth.map((row, index) => <div key={index}>{row.classRef ? entityName(localData, catalogs, row.classRef) : 'Unknown class'}: {row.levels ?? '?'} levels</div>)}{plan.battle && <dl aria-label="Saved battle scenario" className="definition-list">{battleCalculationSummary(plan.battle, ref => entityName(localData, catalogs, ref)).map(([label, value]) => <div className="definition-row" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}{plan.statuses.length > 0 && <p>Retained statuses: {plan.statuses.map(ref => entityName(localData, catalogs, ref)).join(', ')}</p>}{plan.bonuses.length > 0 && <p>Bonuses: {plan.bonuses.join(', ')}</p>}</div> : <>No saved calculation assumptions</>
  }
  if (value.kind === 'selection') return value.value === undefined ? <>Unknown</> : value.value === null ? <>Empty</> : definition(value.value)
  if (value.kind === 'reference') return <RecordedKnowledge format={definition} value={value.value}/>
  if (value.kind === 'references') return <RecordedKnowledge format={(refs) => refs.length ? <>{refs.map((ref, index) => <div key={index}>{definition(ref)}</div>)}</> : <>None equipped</>} value={value.value}/>
  if (value.kind === 'number') return <RecordedKnowledge format={(number) => <>{number}{value.unit && value.unit !== 'displayed' ? ` ${value.unit}` : ''}</>} value={value.value}/>
  const gameSetup = value.value ? ownRecordValue(localData.gameSetups, value.value) : undefined
  return <>{gameSetup ? `${gameSetup.label} · revision ${gameSetup.revision}` : 'Unrecorded slot context'}</>
}

export function CharacterSheet({ localData, catalogs, snapshot, onEditSlot }: RecordedContext & { readonly snapshot: CharacterSnapshot; readonly onEditSlot?: (slotId: string) => void }) {
  const slots = snapshotSlots(localData, snapshot)
  const gameSetup = snapshot.gameSetupRevisionId ? ownRecordValue(localData.gameSetups, snapshot.gameSetupRevisionId) : undefined
  const summary: readonly { readonly label: string; readonly value: SnapshotValue }[] = [
    { label: 'Level', value: { kind: 'number', value: snapshot.level, unit: '' } },
    { label: 'Primary class', value: { kind: 'reference', value: snapshot.primaryClass } },
    { label: 'Secondary class', value: { kind: 'reference', value: snapshot.secondaryClass } },
    ...(snapshot.calculation ? [{ label: 'Calculation assumptions', value: { kind: 'calculation' as const, value: snapshot.calculation } }] : []),
  ]
  const context = { localData, catalogs, gameSetup }
  return <div className="recorded-sheet">
    <div className="recorded-sheet__observation"><span>{snapshot.observedAt ? `Observed ${formatRelativeDate(snapshot.observedAt)}` : 'Observation date unknown'}</span><small>Recorded {formatRelativeDate(snapshot.recordedAt)}</small>{snapshot.note && <p>{snapshot.note}</p>}</div>
    <dl className="recorded-summary">{summary.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd><SnapshotValueView {...context} value={value}/></dd></div>)}</dl>
    <details className="recorded-sources"><summary>Recorded mods</summary><p>{gameSetup ? `${gameSetup.label} · revision ${gameSetup.revision}` : 'Game Setup context unrecorded'}</p><dl className="definition-list"><div className="definition-row"><dt>Enabled mods</dt><dd><RecordedKnowledge value={gameSetup?.mods ?? { state: 'unknown' }} format={names => names.join(', ') || 'None'}/></dd></div><div className="definition-row"><dt>Disabled mods</dt><dd><RecordedKnowledge value={gameSetup?.disabledMods ?? { state: 'unknown' }} format={names => names.join(', ') || 'None'}/></dd></div></dl></details>
    <div className="recorded-sheet__columns">
      <section aria-label="Displayed final stats"><h3>Displayed final stats</h3><p className="settings-section__intro">Saved in-game totals</p>{Object.keys(snapshot.displayedStats).length ? <dl className="recorded-stats">{Object.entries(snapshot.displayedStats).map(([key, stat]) => <div key={key}><dt style={statColorStyle(key)}>{key}</dt><dd><SnapshotValueView {...context} value={{ kind: 'number', ...stat }}/></dd></div>)}</dl> : <p className="recorded-empty">No in-game stats recorded.</p>}</section>
      <section aria-label="Equipment and equipped passives"><h3>Equipment & passives</h3><p className="settings-section__intro">{gameSetup ? `${gameSetup.label} · revision ${gameSetup.revision}` : 'Slot context was not recorded'}</p>
        {!gameSetup && <p className="recorded-context-warning">Slot labels were not recorded. Saved IDs are shown instead.</p>}
        {slots.length ? <div className="recorded-slots">{slots.map((slot) => <div className="recorded-slot" key={slot.id}><div><span className="slot__label">{slot.label}{slot.kind === 'unmapped' && gameSetup && <small>Outside recorded slot context</small>}</span><div className="slot__value"><SnapshotValueView {...context} value={{ kind: 'selection', value: slot.selection }}/></div></div>{onEditSlot && gameSetup?.id === localData.planningGameSetupRevisionId && slot.kind !== 'unmapped' && <IconButton icon="edit" label={`Edit ${slot.label}`} onClick={() => onEditSlot(slot.id)}/>}</div>)}</div> : <p className="recorded-empty">No equipment selections recorded.</p>}
        <div className="recorded-slots">{snapshot.passives.state === 'known' ? snapshot.passives.value.length ? snapshot.passives.value.map((ref, index) => <div className="recorded-slot" key={`${entityName(localData, catalogs, ref)}:${index}`}><div><span className="slot__label">Equipped passive {index + 1}</span><div className="slot__value"><SnapshotValueView {...context} value={{ kind: 'selection', value: ref }}/></div></div></div>) : <p className="recorded-empty">No passives equipped.</p> : <p className="recorded-empty">Equipped passive list is {snapshot.passives.state === 'notApplicable' ? 'not applicable' : snapshot.passives.state}.</p>}</div>
      </section>
    </div>
    {onEditSlot && snapshot.gameSetupRevisionId !== localData.planningGameSetupRevisionId && <InlineNotice title="Slot context has changed">Capture a new snapshot to use the current Game Setup. This snapshot keeps its original equipment.</InlineNotice>}
  </div>
}
