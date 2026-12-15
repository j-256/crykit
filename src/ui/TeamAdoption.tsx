import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react'
import { catalogIndex, createId, createScenario, requirePlaythrough, validateScenario } from '../domain'
import { TEAM_SIZE } from '../domain/scenarios'
import { teamMemberName, teamSlots } from '../domain/team-checkpoints'
import { matchedTeamParty } from '../domain/teams'
import type { CatalogSnapshot, CharacterId, LocalData, ScenarioId, Team, TeamId } from '../domain/types'
import { BuildCharacterComparison } from './BuildCharacterComparison'
import { ValidationPanel } from './BuildReadiness'
import { Button, IconButton, InlineNotice, ScreenHeader } from './components'
import { DefinitionArtwork } from './GameIcon'
import { GearCheck } from './GearCheck'
import { entityName, formatAppError, ownRecordValue } from './model'
import { useNavigation } from './navigation'
import { readRouteViewState, writeRouteViewState } from './navigation/history'
import { TeamPartyImpact } from './RecordingParty'
import { Select } from './Select'
import { teamMatchOptions, type TeamAdoptionVisit } from './team-matching'
import { useNavigationNotice } from './useNavigationNotice'

const REVIEW_ENTRY = 'team-adoption'

export interface AdoptionProps {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly adoptionVisit?: RefObject<TeamAdoptionVisit | undefined>
  readonly onAdopt: (id: TeamId, characterIds: readonly CharacterId[], reviewedRevision: number) => Promise<void>
}

export function TeamAdoption(props: AdoptionProps & { readonly team: Team }) {
  const { localData, team } = props
  const scope = JSON.stringify([localData.id, localData.selectedPlaythroughId, team.id, team.kind === 'shared' ? team.latestRevisionId : team.revision])
  return <Review {...props} scope={scope} key={scope}/>
}

function Review({ team, localData, catalogs, adoptionVisit, scope, onAdopt }: AdoptionProps & { readonly team: Team; readonly scope: string }) {
  const navigation = useNavigation()
  const playthrough = requirePlaythrough(localData)
  const form = useRef<HTMLFormElement>(null)
  const rowId = useId()
  const [visit] = useState(() => {
    const saved = adoptionVisit?.current
    return saved?.scope === scope && saved.previewId === readRouteViewState(REVIEW_ENTRY) ? saved : undefined
  })
  const [previewId] = useState(() => visit?.previewId ?? createId<ScenarioId>('team-preview'))
  const [ids, setIds] = useState<readonly string[]>(() => Array.from({ length: TEAM_SIZE }, (_, index) => {
    const id = visit?.ids[index]
    return id && Object.hasOwn(playthrough.characters, id) ? id : ''
  }))
  const [undo, setUndo] = useState<readonly string[] | undefined>(() =>
    visit?.undo?.every(id => !id || Object.hasOwn(playthrough.characters, id)) ? visit.undo : undefined)
  const [readinessOpen, setReadinessOpen] = useState(visit?.readinessOpen ?? false)
  const [confirmedRevision, setConfirmedRevision] = useState<number>()
  const confirmed = confirmedRevision === localData.revision
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { noticeRef, revealNotice } = useNavigationNotice()

  useLayoutEffect(() => {
    // The Adopt action is at the bottom of the overview. Start at slot one unless Back is restoring a review
    if (visit) return
    const main = form.current?.closest('.main-shell')
    if (main) main.scrollTop = 0
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [visit])
  useEffect(() => {
    if (!adoptionVisit || navigation.route.overlays.length) return
    // History carries only a random visit token. Keep character choices in this workspace's memory and never restore confirmation
    adoptionVisit.current = { scope, previewId, ids, undo, readinessOpen }
    if (readRouteViewState(REVIEW_ENTRY) !== previewId) writeRouteViewState(REVIEW_ENTRY, previewId)
  }, [adoptionVisit, ids, navigation.route.overlays.length, previewId, readinessOpen, scope, undo])

  const slots = teamSlots(localData, team)
  const revision = team.kind === 'shared' ? localData.teamRevisions[team.latestRevisionId] : undefined
  const { options, suggestion } = useMemo(() => teamMatchOptions(
    revision?.slots.map(slot => slot?.name) ?? [], Object.values(playthrough.characters), ids,
  ), [ids, playthrough.characters, revision])
  const filled = ids.filter(id => id && Object.hasOwn(playthrough.characters, id)).length
  const ready = Boolean(revision && slots.every(Boolean))
  const complete = ready && filled === TEAM_SIZE && new Set(ids).size === TEAM_SIZE
  const preview = useMemo(() => {
    if (!complete) return undefined
    const party = matchedTeamParty(localData, { teamId: team.id, characterIds: ids as CharacterId[] })
    const data = createScenario(localData, { ...party, id: previewId, activate: false })
    return { data, scenario: requirePlaythrough(data).scenarios[previewId]!, report: validateScenario(data, previewId, catalogIndex(catalogs)) }
  }, [catalogs, complete, ids, localData, previewId, team.id])
  const choose = (next: readonly string[], previous?: readonly string[]) => {
    setIds(next)
    setUndo(previous)
    setConfirmedRevision(undefined)
    setError(undefined)
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!complete || !confirmed || busy) return
    setBusy(true)
    setError(undefined)
    try {
      await onAdopt(team.id, ids as CharacterId[], localData.revision)
      navigation.navigate({ page: { page: 'characters', view: 'list' }, overlays: [], query: {} })
    } catch (reason) {
      setError(formatAppError(reason, 'The Team could not be recorded.'))
      revealNotice()
    } finally { setBusy(false) }
  }
  return <form className="stack team-adoption" ref={form} onSubmit={submit}>
    <ScreenHeader eyebrow="Tracking" title={`Adopt ${team.title}`} description={`Match each member to a different character in ${playthrough.label}.`} breadcrumb={<IconButton label="Back to Team" icon="arrow-left" onClick={() => navigation.navigate({ page: { page: 'teams', view: 'team', teamId: team.id }, overlays: [], query: {} })}/>}/>
    {!ready && <InlineNotice title="Team setup needed">Choose a shared Game Setup and save a Build in every slot before recording this Team.<Button type="button" tone="secondary" onClick={() => navigation.navigate({ page: { page: 'teams', view: 'edit', teamId: team.id }, overlays: [], query: {} })}>Edit Team</Button></InlineNotice>}
    {options.length < TEAM_SIZE && <InlineNotice title="Tracked characters needed">Add four characters under Tracking to adopt this Team. You can keep planning without them.<Button type="button" tone="secondary" onClick={() => navigation.navigate({ page: { page: 'characters', view: 'new' }, overlays: [], query: {} })}>Add a tracked character</Button></InlineNotice>}
    <section className="team-matches" aria-label="Character matches">
      <div className="team-matches__tools">
        <strong role="status">{filled} of {TEAM_SIZE} matched</strong>
        <Button disabled={busy || !ready || !(undo || suggestion)} type="button" tone="secondary" onClick={() => {
          if (undo) choose(undo)
          else if (suggestion) choose(suggestion, ids)
        }}>{undo ? 'Undo match' : 'Match by name'}</Button>
        {ready && !complete && <p>{suggestion ? 'Fill empty slots only when the name is unique in both lists.' : 'Choose the remaining characters manually. Only unique, exact names can be matched.'}</p>}
      </div>
      {slots.map((id, index) => {
        const build = id ? localData.buildRevisions[id] : undefined
        const primary = build?.content.primaryClass
        const character = ownRecordValue(playthrough.characters, ids[index]!)
        const labelId = `${rowId}-${index}`
        return <div className="team-matches__row" key={index}>
          <div className="team-matches__identity" id={labelId}>
            {primary && <span aria-hidden="true" className="team-overview__portrait"><DefinitionArtwork catalogs={catalogs} compact={false} localData={localData} value={primary}/></span>}
            <div>
              <h2>{index + 1}. {id && build ? teamMemberName(localData, id) : 'Empty slot'}</h2>
              {build && <p>{primary ? entityName(localData, catalogs, primary) : 'Class not selected'}</p>}
            </div>
          </div>
          <Select disabled={busy || !build} aria-label={`Tracked character ${index + 1}`} aria-describedby={labelId} value={ids[index]} onChange={event => choose(ids.map((value, position) => position === index ? event.target.value : value))}>
            <option value="">Choose character</option>
            {options.map(option => <option disabled={ids.some((value, position) => position !== index && value === option.id)} key={option.id} value={option.id}>{option.label}</option>)}
          </Select>
          {build && character && <details><summary aria-describedby={labelId}>Compare with current loadout</summary><BuildCharacterComparison revision={build} character={character} localData={localData} catalogs={catalogs}/></details>}
        </div>
      })}
    </section>
    {preview && <details className="team-readiness" open={readinessOpen} onToggle={event => { if (event.target === event.currentTarget) setReadinessOpen(event.currentTarget.open) }}>
      <summary>Check party readiness and shared equipment</summary>
      <div className="stack">
        <GearCheck localData={preview.data} catalogs={catalogs} source={{ kind: 'party', scenario: preview.scenario, report: preview.report }} disabled={busy}/>
        <ValidationPanel stockDisabled={busy} report={preview.report} scenario={preview.scenario} localData={preview.data} catalogs={catalogs}/>
      </div>
    </details>}
    <TeamPartyImpact playthrough={playthrough}/>
    <p>Recording adds character snapshots and keeps their history. Recapture in-game stats afterward. Learning, levels, and inventory stay unchanged.</p>
    <label className="check-row"><input type="checkbox" checked={confirmed} disabled={!complete || busy} onChange={event => setConfirmedRevision(event.target.checked ? localData.revision : undefined)}/><span>I applied these builds in game</span></label>
    {error && <div role="region" aria-label="Team recording error" tabIndex={-1} ref={noticeRef}><InlineNotice title="Team not recorded" tone="danger">{error} No partial party was saved.</InlineNotice></div>}
    <Button disabled={!complete || !confirmed || busy} type="submit">{busy ? 'Recording...' : 'Record Team as current'}</Button>
  </form>
}
