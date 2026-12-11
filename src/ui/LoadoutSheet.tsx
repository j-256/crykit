import { useRef, type ReactNode } from 'react'
import type { BuildCalculationPlan, BuildRevisionContent, CatalogSnapshot, GameSetupRevision, LocalData, ObservedStat, SlotDefinition } from '../domain/types'
import { modCatalogForPin } from '../domain/mod-layers'
import { BuildMechanics } from './BuildMechanics'
import { BuildSelectionDetails } from './BuildSelectionDetails'
import { BuildStatsOverview } from './BuildStatsOverview'
import { CalculatedStats } from './CalculatedStats'
import { Segmented } from './components'
import type { DefinitionOption } from './definitions'
import { DefinitionArtwork } from './GameIcon'
import { nativeDisplayName } from '../domain/native-game'
import { Icon } from './icons'
import { useCompactBuildLayout } from './useCompactBuildLayout'
import { PrimaryClassGrowth } from './PrimaryClassGrowth'

export type LoadoutView = 'loadout' | 'checks'

export function LoadoutSelectionDetails({ option, comparedWith, catalogs, localData, gameSetup, heading, showClassPermissions }: { option?: DefinitionOption; comparedWith?: DefinitionOption; catalogs?: readonly CatalogSnapshot[]; localData?: LocalData; gameSetup?: GameSetupRevision; heading?: ReactNode; showClassPermissions?: boolean }) {
  return option ? <BuildSelectionDetails catalogs={catalogs} comparedWith={comparedWith} gameSetup={gameSetup} localData={localData} option={option} showClassPermissions={showClassPermissions} heading={heading}/> : <p>Select a class, item, or passive for details. Empty means nothing is equipped; Unknown means it has not been recorded.</p>
}

export function LoadoutSheet({ content, slots, localData, catalogs, gameSetup, view, onViewChange, onSectionJump, viewLabel, primaryClassField, subCommandField, equipmentFields, passiveFields, passiveTools, selection, comparedWith, notes, context, onCalculationChange, onReviewGameSetup, onUploadMod, onReviewIssues, recorded, unknownInputs, unknownSecondaryClass, unknownPrimaryClass, selectionActions, showClassPermissions, showChecks = true, showStats = true, readOnly = false, sectionHeadingLevel = 3 }: {
  content: BuildRevisionContent; slots: readonly SlotDefinition[]; localData: LocalData; catalogs: readonly CatalogSnapshot[]; gameSetup?: GameSetupRevision
  onSectionJump?: (section: 'class' | 'equipment' | 'passives' | 'stats') => void
  view: LoadoutView; onViewChange: (view: LoadoutView) => void; viewLabel: string
  primaryClassField: ReactNode; subCommandField: ReactNode; equipmentFields: ReactNode; passiveFields: ReactNode; passiveTools?: ReactNode
  selection?: DefinitionOption; comparedWith?: DefinitionOption; selectionActions?: ReactNode; showClassPermissions?: boolean
  notes?: ReactNode; context?: ReactNode; onCalculationChange?: (plan: BuildCalculationPlan | undefined) => void; onReviewGameSetup?: () => void; onUploadMod?: () => void; onReviewIssues?: () => void
  recorded?: Readonly<Record<string, ObservedStat>>; unknownInputs?: readonly string[]; unknownSecondaryClass?: boolean; unknownPrimaryClass?: boolean
  showChecks?: boolean; showStats?: boolean
  readOnly?: boolean
  sectionHeadingLevel?: 2 | 3
}) {
  // Missing enabled layers can change calculation rules even when selected native facts are known
  // Offer import only for unavailable source pins, never as a remedy for ordinary missing inputs
  const uploadCalculationSources = gameSetup?.modComposition?.layers.some(layer => layer.enabled && !modCatalogForPin(catalogs, layer)) ? onUploadMod : undefined
  // The Build editor owns the page heading; shared Builds and party loadouts sit under a section heading
  const SectionHeading = sectionHeadingLevel === 2 ? 'h2' : 'h3'
  const compact = useCompactBuildLayout()
  const classSection = useRef<HTMLElement>(null)
  const equipmentSection = useRef<HTMLElement>(null)
  const passiveSection = useRef<HTMLElement>(null)
  const statsSection = useRef<HTMLDetailsElement>(null)
  const reveal = (section: HTMLElement | null) => {
    if (!section) return
    if (section instanceof HTMLDetailsElement) section.open = true
    section.scrollIntoView({ block: 'start' })
    section.focus({ preventScroll: true })
  }
  return <div className="stack loadout-sheet">
    {showChecks && <div className="build-sheet__view-switch"><Segmented label={viewLabel} onChange={onViewChange} options={[{ value: 'loadout', label: 'Loadout' }, { value: 'checks', label: 'Checks & Notes' }]} value={view}/></div>}
    {view === 'loadout' ? <>
      <nav aria-label="Loadout sections" className="loadout-sections">
        <button aria-label="Jump to class and command" onClick={() => { onSectionJump?.('class'); reveal(classSection.current) }} type="button">Class</button>
        <button aria-label="Jump to equipment" onClick={() => { onSectionJump?.('equipment'); reveal(equipmentSection.current) }} type="button">Equipment</button>
        <button aria-label="Jump to passives" onClick={() => { onSectionJump?.('passives'); reveal(passiveSection.current) }} type="button">Passives</button>
        {showStats && <button aria-label="Jump to stats" onClick={() => { onSectionJump?.('stats'); reveal(statsSection.current) }} type="button">Stats</button>}
      </nav>
      <div className="build-sheet__layout">
        <div className="build-sheet__slots">
          <section aria-label="Class and command" className="build-sheet__group" ref={classSection} tabIndex={-1}><SectionHeading className="build-sheet__group-heading"><Icon name="crystal"/>Class & command</SectionHeading>{primaryClassField}{!readOnly && !compact && <PrimaryClassGrowth catalogs={catalogs} headingLevel={sectionHeadingLevel === 2 ? 3 : 4} localData={localData} primaryClass={content.primaryClass}/>}{subCommandField}{(readOnly || compact) && content.primaryClass && <details className="share-class-growth"><summary>Class growth</summary><PrimaryClassGrowth catalogs={catalogs} localData={localData} primaryClass={content.primaryClass}/></details>}</section>
          <section aria-label="Equipment" className="build-sheet__group" ref={equipmentSection} tabIndex={-1}><SectionHeading className="build-sheet__group-heading"><Icon name="sword"/>Equipment</SectionHeading><div className="build-sheet__equipment">{equipmentFields}</div></section>
          <section aria-label="Passives" className="build-sheet__group" ref={passiveSection} tabIndex={-1}><SectionHeading className="build-sheet__group-heading"><Icon name="spark"/>Equipped passives</SectionHeading>{passiveTools}<div className="build-sheet__passives">{passiveFields}</div></section>
        </div>
        <aside aria-label="Selection details" className="build-sheet__preview">
          {!readOnly && <span className="eyebrow">Selection details</span>}
          <LoadoutSelectionDetails catalogs={catalogs} comparedWith={comparedWith} gameSetup={gameSetup} localData={localData} option={selection} showClassPermissions={showClassPermissions} heading={selection && <SectionHeading className="icon-label build-sheet__preview-heading"><DefinitionArtwork catalogs={catalogs} localData={localData} value={selection.ref}/>{nativeDisplayName(selection.record)}</SectionHeading>}/>{selection && selectionActions}
        </aside>
      </div>
      {context}
      {showStats && <details className="loadout-stats" open ref={statsSection} tabIndex={-1}>
        <summary><SectionHeading>Stats</SectionHeading></summary>
        <div className="stack">
          <CalculatedStats showHeading={false} gameSetup={gameSetup} catalogs={catalogs} content={content} localData={localData} onChange={onCalculationChange} onReviewGameSetup={onReviewGameSetup} onUploadMod={uploadCalculationSources} recorded={recorded} slots={slots} unknownInputs={unknownInputs} unknownSecondaryClass={unknownSecondaryClass}/>
          <details className="loadout-stat-breakdown"><summary>Stat contributions</summary><BuildStatsOverview gameSetup={gameSetup} catalogs={catalogs} content={content} localData={localData} onReviewGameSetup={onReviewGameSetup} onUploadMod={uploadCalculationSources} slots={slots} unknownPrimaryClass={unknownPrimaryClass} unknownInputs={unknownInputs} unknownSecondaryClass={unknownSecondaryClass}/></details>
        </div>
      </details>}
    </> : <section aria-label="Build checks and notes" className="build-sheet__checks stack">
      {sectionHeadingLevel === 2 && <h2 className="sr-only">Checks & Notes</h2>}
      {unknownInputs?.length ? <p className="field__hint">Equipment checks use recorded selections. Unknown slots cannot be checked.</p> : null}
      <BuildMechanics unknownInputs={unknownInputs} unknownSecondaryClass={unknownSecondaryClass} gameSetup={gameSetup} catalogs={catalogs} content={content} localData={localData} onChange={onCalculationChange} onReviewGameSetup={onReviewGameSetup} onUploadMod={uploadCalculationSources} onReviewIssues={onReviewIssues} slots={slots}/>
      {notes}
    </section>}
  </div>
}
