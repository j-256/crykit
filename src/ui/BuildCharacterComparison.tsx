import { useState } from 'react'
import { sameBuildBehavior } from '../domain/build-behavior'
import { teamSlotForViewId } from '../domain/team-checkpoints'
import type { BuildRevision, CatalogSnapshot, Character, LocalData } from '../domain/types'
import { recordingComparison } from './recording-comparison'
import './recording-comparison.css'

interface Props {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly revision: BuildRevision
  readonly character: Character
}

const STATUS = Object.freeze({ changed: 'Different', check: 'Check', same: 'Same' })

export function BuildCharacterComparison(props: Props) {
  const { revision, character } = props
  return <Comparison {...props} key={JSON.stringify([revision.id, character.id, character.currentSnapshotId])}/>
}

function Comparison({ localData, catalogs, revision, character }: Props) {
  const [reviewOnly, setReviewOnly] = useState(false)
  const snapshot = character.currentSnapshotId ? character.snapshots[character.currentSnapshotId] : undefined
  const slot = teamSlotForViewId(localData, revision.id)
  const label = slot ? `${slot.name ?? 'Member'} at Team checkpoint` : localData.builds[revision.buildId]?.title ?? 'Build'
  const setup = localData.gameSetups[revision.gameSetupRevisionId]
  const recordedSetup = snapshot?.gameSetupRevisionId ? localData.gameSetups[snapshot.gameSetupRevisionId] : undefined
  const rows = recordingComparison(localData, catalogs, revision, snapshot)
  const changed = rows.filter(row => row.status === 'changed').length
  const check = rows.filter(row => row.status === 'check').length
  const canFilter = changed + check > 0 && changed + check < rows.length
  const visible = canFilter && reviewOnly ? rows.filter(row => row.status !== 'same') : rows
  return <section aria-label={`Compare ${character.name} with build`} className="loadout-comparison">
    <p>Compare {character.name}'s recorded loadout with {label} r{revision.revision}.</p>
    {snapshot && !sameBuildBehavior(recordedSetup, setup) && <p className="field__hint">{recordedSetup ? 'These Game Setups differ.' : 'The recorded Game Setup is unknown.'} Equipment is compared by slot ID.</p>}
    <div className="loadout-comparison__summary">
      <strong>{changed + check ? `${changed} ${changed === 1 ? 'change' : 'changes'} · ${check} to check` : 'All recorded selections match'}</strong>
      {canFilter && <label className="check-row"><input checked={reviewOnly} onChange={event => setReviewOnly(event.target.checked)} type="checkbox"/>Hide unchanged</label>}
    </div>
    <table aria-label="Loadout selections" role="table">
      <thead role="rowgroup"><tr role="row">
        <th role="columnheader" scope="col">Selection</th>
        <th role="columnheader" scope="col">Recorded now</th>
        <th role="columnheader" scope="col">Proposed build</th>
      </tr></thead>
      <tbody role="rowgroup">{visible.map(({ id, label, before, after, status }) =>
        <tr data-comparison={status} key={id} role="row">
          <th role="rowheader" scope="row"><span>{label}</span><small>{STATUS[status]}</small></th>
          <td role="cell">{before.label}{before.warning && <small>{before.warning}</small>}</td>
          <td role="cell">{after.label}{after.warning && <small>{after.warning}</small>}</td>
        </tr>
      )}</tbody>
    </table>
  </section>
}
