import { statColorStyle } from './stat-colors'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CLASS_FIELDS, CRYSTAL_EDIT_FIELDS, growthRatings, STAT_KEYS } from '../domain/crystal-edit'
import { calculateGrowth } from '../domain/growth'
import { PC_CALCULATION_SCOPE, PC_LEVEL_CAP } from '../domain/calculation-rules'
import { nativeStatRecord } from '../domain/pc-stats'
import { resolveGameRules } from '../domain/game-rules'
import { modCatalogRevision } from '../domain/mod-layers'
import { CalculationGenderField } from './CalculationGenderField'
import type { CatalogEntity, CatalogSnapshot, EntityRef, PersonalDefinition, BuildCalculationPlan } from '../domain/types'
import { Button, Field, InlineNotice } from './components'
import { DefinitionPickerField, findDefinitionOption, useDefinitionLibrary } from './definitions'
import { entityDefinitionKey } from '../domain'
import { useNavigation } from './navigation'
import { readRouteViewState, writeRouteViewState } from './navigation/history'
import { ClassLearnTree } from './ClassLearnTree'
import './class-research.css'

interface AllocationDraft { readonly id: number; readonly ref?: EntityRef; readonly levels: string }

interface GrowthDraft {
  readonly level: string
  readonly rows: readonly AllocationDraft[]
  readonly gender: Pick<BuildCalculationPlan, 'gender' | 'genderSelection'>
}

interface TreeVisit {
  readonly calculatorOpen: boolean
  readonly treeOpen: boolean
  readonly scrollLeft: number
  readonly mainTop: number
  readonly documentTop: number
  readonly skillHref: string
}

const growthClassKey = (index: number) => `growth-class-${index + 1}`

function GrowthCalculator({ entity, definitionRef }: { entity: CatalogEntity | PersonalDefinition; definitionRef: EntityRef }) {
  const navigation = useNavigation()
  const picker = navigation.route.overlays[0]
  const { options, localData, catalogs } = useDefinitionLibrary()
  const historyKey = `growth:${entityDefinitionKey(definitionRef)}`
  const [saved] = useState(() => typeof window !== 'undefined' ? readRouteViewState<GrowthDraft>(historyKey) : undefined)
  const [level, setLevel] = useState(saved?.level ?? String(PC_LEVEL_CAP))
  const [rows, setRows] = useState<readonly AllocationDraft[]>(() => {
    if (saved) return saved.rows
    // A fresh first-row link can start blank. Never infer prior allocations or allocate rows from a URL
    return picker?.kind === 'definition-picker' && picker.fieldKey === growthClassKey(0) ? [{ id: 1, levels: '0' }] : []
  })
  const [gender, setGender] = useState<GrowthDraft['gender']>(saved?.gender ?? {})
  const nextId = Math.max(0, ...rows.map(row => row.id)) + 1
  // Opening a picker, editing a class and changing the search each write a fresh history entry
  useLayoutEffect(() => {
    writeRouteViewState(historyKey, { level, rows, gender } satisfies GrowthDraft)
  }, [historyKey, level, rows, gender, navigation.route])
  const resolve = (ref: EntityRef) => findDefinitionOption(options, ref)?.record
  const setup = definitionRef.kind === 'catalog' ? Object.values(localData.gameSetups).find(setup => modCatalogRevision(setup.id) === definitionRef.catalogRevisionId) : undefined
  const rules = useMemo(() => resolveGameRules(setup, catalogs), [setup, catalogs])
  const result = calculateGrowth(level.trim() ? Number(level) : NaN, nativeStatRecord(definitionRef, 'job', resolve, rules.mode), rows.map(row => ({ levels: row.levels.trim() ? Number(row.levels) : NaN, record: row.ref ? nativeStatRecord(row.ref, 'job', resolve, rules.mode) : undefined })), gender.gender, rules, gender.genderSelection)
  const update = (rowId: number, patch: Partial<AllocationDraft>) => setRows(current => current.map(row => row.id === rowId ? { ...row, ...patch } : row))
  const display = (value: number | null) => value === null ? 'Unknown' : value.toLocaleString(undefined, { maximumFractionDigits: 0 })
  return <div className="stack growth-calculator">
    <p>Calculate native base stats before equipment and innates for <strong>{entity.name}</strong>. Enter the classes used for leveling up.</p>
    <div className="cluster"><Field label="Character level"><input aria-label="Character level" max={PC_LEVEL_CAP} min="1" onChange={event => setLevel(event.target.value)} type="number" value={level}/></Field><Button onClick={() => setRows([{ id: nextId, levels: level, ref: definitionRef }])} tone="secondary">Use {entity.name} for all growth levels</Button></div>
    {picker?.kind === 'definition-picker' && !rows.some((_, index) => picker.fieldKey === growthClassKey(index)) && <InlineNotice title="Growth row unavailable" tone="warning">This row is missing from the current calculation. <Button onClick={() => navigation.navigate({ ...navigation.route, overlays: [] }, { replace: true })} tone="quiet">Return to calculator</Button></InlineNotice>}
    {rows.map((row, index) => <div className="growth-allocation" key={row.id}>
      <DefinitionPickerField allowedKinds={['class']} routeKey={growthClassKey(index)} label={`Growth class ${index + 1}`} onChange={ref => update(row.id, { ref: ref ?? undefined })} value={row.ref}/>
      <Field label={`Growth levels ${index + 1}`}><input aria-label={`Growth levels ${index + 1}`} min="0" max={PC_LEVEL_CAP} onChange={event => update(row.id, { levels: event.target.value })} type="number" value={row.levels}/></Field>
      <Button onClick={() => setRows(current => current.filter(entry => entry.id !== row.id))} tone="quiet">Remove growth row {index + 1}</Button>
    </div>)}
    <Button onClick={() => setRows(current => [...current, { id: nextId, levels: '0' }])} tone="secondary">Add growth class</Button>
    <CalculationGenderField label="Growth calculation gender" genders={rules.genders} plan={gender} onChange={setGender}/>
    {result.issues.length > 0 && <InlineNotice title="Complete the calculation inputs"><ul>{result.issues.map(issue => <li key={issue}>{issue}</li>)}</ul></InlineNotice>}
    <div className="structured-value__table"><table aria-label="Native base stats"><thead><tr><th>Stat</th><th>Class rating</th><th>Native total</th></tr></thead><tbody>{STAT_KEYS.map(stat => <tr key={stat}><th scope="row" style={statColorStyle(stat)}>{stat}</th><td>{growthRatings(entity)[stat] ?? 'Unknown'}</td><td>{display(result.stats[stat])}</td></tr>)}</tbody></table></div>
    <p className="field__hint">{PC_CALCULATION_SCOPE} base growth with native integer steps and gender rounding. {setup ? `Gender bonuses and balance mode follow ${setup.label}.` : 'Native gender bonuses and Standard balance records are used for this source preview.'} Unspecified gender shows values without a gender bonus. Excludes gear, innates, passives, and battle effects. Switch and unverified mods are unsupported. These results do not change recorded stats.</p>
  </div>
}

interface ClassResearchProps {
  entity: CatalogEntity | PersonalDefinition
  catalog?: CatalogSnapshot
  definitionRef: EntityRef
  sourceEntity?: CatalogEntity
}

export function ClassResearch(props: ClassResearchProps) {
  const { entity } = props
  if (entity.kind !== 'class' || !(CLASS_FIELDS.ratings in entity.fields || CLASS_FIELDS.tree in entity.fields || CRYSTAL_EDIT_FIELDS.ratings in entity.fields || CRYSTAL_EDIT_FIELDS.tree in entity.fields)) return null
  return <ClassResearchVisit {...props}/>
}

function ClassResearchVisit({ entity, catalog, definitionRef, sourceEntity }: ClassResearchProps) {
  const { route } = useNavigation()
  const [openedFromPicker] = useState(() => route.overlays[0]?.kind === 'definition-picker')
  const historyKey = `learnTree:${entityDefinitionKey(definitionRef)}`
  const [visit] = useState(() => typeof window !== 'undefined' ? readRouteViewState<TreeVisit>(historyKey) : undefined)
  const section = useRef<HTMLElement>(null)
  const calculator = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    const root = section.current
    if (!root || !visit) return
    const tree = root.querySelector<HTMLElement>('.learn-tree-scroll')
    const main = root.closest('main')
    const skill = Array.from(root.querySelectorAll<HTMLAnchorElement>('.learn-tree__skill[href]')).find(link => link.href === visit.skillHref)
    const restore = () => {
      if (tree) tree.scrollLeft = visit.scrollLeft
      if (main) main.scrollTop = visit.mainTop
      window.scrollTo({ top: visit.documentTop, behavior: 'instant' })
    }
    skill?.focus({ preventScroll: true })
    restore()
    // Browser traversal can restore scroll a second time after React commits the expanded tree
    const frame = requestAnimationFrame(restore)
    return () => cancelAnimationFrame(frame)
  }, [visit])
  return <section ref={section} onClickCapture={event => {
    const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a.learn-tree__skill')
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    // Record the outgoing visit before the skill link creates its own history entry
    writeRouteViewState(historyKey, {
      calculatorOpen: Boolean(calculator.current?.open), treeOpen: Boolean(link.closest('details')?.open),
      scrollLeft: link.closest('.learn-tree-scroll')?.scrollLeft ?? 0, mainTop: link.closest('main')?.scrollTop ?? 0,
      documentTop: window.scrollY, skillHref: link.href,
    } satisfies TreeVisit)
  }} aria-label="Class growth and learning" className="panel class-research"><div className="panel__header"><h3>Class growth and learning</h3></div><div className="panel__body stack">
    <details open={openedFromPicker || visit?.calculatorOpen} ref={calculator}><summary>Growth calculator</summary><GrowthCalculator definitionRef={definitionRef} entity={entity}/></details>
    <ClassLearnTree initiallyOpen={visit?.treeOpen} catalog={catalog} entity={entity} sourceEntity={sourceEntity}/>
  </div></section>
}
