import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { selectedPlaythrough } from '../domain/core'
import type { BuildRevision, CatalogSnapshot, LocalData } from '../domain/types'
import { BuildCharacterComparison } from './BuildCharacterComparison'
import { Button, Field, InlineNotice } from './components'
import { formatAppError, ownRecordValue } from './model'
import { useNavigation } from './navigation'
import { BuildPartyImpact } from './RecordingParty'
import { Select } from './Select'
import { Sheet } from './Sheet'
import { rosterChoices } from './team-matching'
import { useNavigationNotice } from './useNavigationNotice'

export type RecordCurrent = (buildId: string, revisionId: string, characterId: string, reviewedRevision: number) => Promise<void>

interface Props {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly revision: BuildRevision
  readonly requestedCharacter?: string
  readonly onRecord: RecordCurrent
}

export function BuildRecordingSheet({ localData, catalogs, revision, requestedCharacter, onRecord }: Props) {
  const navigation = useNavigation()
  const playthrough = selectedPlaythrough(localData)
  const { options } = useMemo(() => rosterChoices(Object.values(playthrough?.characters ?? {})), [playthrough?.characters])
  const [target, setTarget] = useState(requestedCharacter ?? options[0]?.id)
  const choice = options.find(option => option.id === target)
  const character = choice && playthrough && ownRecordValue(playthrough.characters, choice.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { noticeRef, revealNotice } = useNavigationNotice()
  const [confirmedRevision, setConfirmedRevision] = useState<number>()
  const confirmed = Boolean(character && confirmedRevision === localData.revision)
  const open = useRef(false)
  useLayoutEffect(() => {
    open.current = true
    return () => { open.current = false }
  }, [])

  const record = async () => {
    if (!character || !confirmed || busy) return
    setError(undefined)
    setBusy(true)
    try {
      await onRecord(revision.buildId, revision.id, character.id, localData.revision)
      // Browser Back during a write must not close the next page when that save settles
      if (open.current) navigation.close()
    } catch (reason) {
      setError(formatAppError(reason, 'The current Build could not be recorded.'))
      revealNotice()
    } finally { setBusy(false) }
  }
  return <Sheet open scrollOnShortScreens title="Compare and record Build" description="Review the loadout and party before saving a snapshot." onRequestClose={() => !busy} onClose={() => navigation.close()}>
    <div className="stack build-recording">
      {options.length ? <Field label="Character">
        <Select disabled={busy} onChange={event => {
          setTarget(event.target.value)
          setConfirmedRevision(undefined)
          setError(undefined)
        }} value={character?.id ?? ''}>
          {!character && <option value="">Choose a tracked character</option>}
          {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </Select>
      </Field> : <InlineNotice title="No tracked characters">Add a character under Tracking when you want to record an in-game loadout.<Button type="button" onClick={() => navigation.navigate({ page: { page: 'characters', view: 'new' }, overlays: [], query: {} })}>Add a tracked character</Button></InlineNotice>}
      {character && <>
        <BuildCharacterComparison revision={revision} character={character} localData={localData} catalogs={catalogs}/>
        <BuildPartyImpact localData={localData} catalogs={catalogs} revision={revision} character={character}/>
        <p>Recording keeps the character's history and level. Recapture in-game stats afterward. Inventory and learning stay unchanged.</p>
      </>}
      <label className="check-row"><input checked={confirmed} disabled={!character || busy} onChange={event => setConfirmedRevision(event.target.checked ? localData.revision : undefined)} type="checkbox"/><span>I made these changes in game</span></label>
      {error && <div ref={noticeRef} role="region" aria-label="Build recording error" tabIndex={-1}><InlineNotice title="Current Build not recorded" tone="danger">{error} Your previous snapshot was preserved.</InlineNotice></div>}
      <div className="form-actions">
        <Button disabled={busy} type="button" onClick={() => navigation.close()} tone="quiet">Close comparison</Button>
        <Button disabled={!confirmed || busy} type="button" icon="check" onClick={() => void record()}>{busy ? 'Recording...' : choice ? `Record on ${choice.label}` : 'Record Build'}</Button>
      </div>
    </div>
  </Sheet>
}
