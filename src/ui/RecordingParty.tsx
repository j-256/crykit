import { useMemo } from 'react'
import { entityDefinitionKey, requirePlaythrough } from '../domain/core'
import { summarizeGear } from '../domain/gear'
import { partyAfterRecording } from '../domain/teams'
import type { BuildRevision, CatalogSnapshot, Character, LocalData, Playthrough } from '../domain/types'
import { catalogIndex, validateScenario } from '../domain/validation'
import { copyLabel, gearMemberLabel, gearMembers, gearSupply, gearUsage, missingGearReferences, needsAttention } from './gear-presentation'
import { entityName } from './model'

interface Props {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly revision: BuildRevision
  readonly character: Character
}

export function BuildPartyImpact({ localData, catalogs, revision, character }: Props) {
  const preview = useMemo(() => {
    // Project only the assignment. A comparison must never capture a character or change the selected plan
    const result = partyAfterRecording(localData, requirePlaythrough(localData), character.id, revision)
    if (!result) return undefined
    const { data, scenario } = result
    const report = scenario.kind === 'recordedCurrent' && scenario.inventoryPolicy.enforceStock
      ? validateScenario(data, scenario.id, catalogIndex(catalogs)) : undefined
    return { scenario, report }
  }, [catalogs, character.id, localData, revision])
  if (!preview) return null
  const { scenario, report } = preview
  if (scenario.kind === 'draft') return <section aria-label="Recorded party after saving" className="recording-party recording-party--warning">
    <strong>{scenario.label} will move to drafts</strong>
    <p>This Build uses a different Game Setup. Recording updates {character.name}'s snapshot and keeps the party's previous assignments in the draft.</p>
  </section>
  const items = report?.gear.items ?? []
  const issues = items.filter(needsAttention)
  const totals = summarizeGear(items)
  const partial = report && (report.gear.skipped > 0 || missingGearReferences(report))
  const member = report && gearMemberLabel(localData, { kind: 'party', scenario, report })
  return <section aria-label="Recorded party after saving" className="recording-party">
    <strong>Recorded party · {scenario.label}</strong>
    <p>Recording assigns this Build to {character.name} in the party.</p>
    {!report ? <p>Stock checks are off for this party.</p> : <>
      {totals.required > 0 && <p>After recording · {totals.confirmed} of {copyLabel(totals.required)} confirmed.{scenario.inventoryPolicy.includeProtected && ' Includes protected copies.'}</p>}
      {partial && <p className="gear-warning">Some slots or members could not be checked.</p>}
      {member && issues.length > 0 && <ul>{issues.map(item => {
        const names = new Set(gearUsage(item, member).map(({ ref }) => entityName(localData, catalogs, ref)))
        const supply = gearSupply(item)!
        return <li key={entityDefinitionKey(item.ref)}>
          <strong>{[...names].join(' / ')} · {supply.label}</strong>
          <span>Need {item.required} for {gearMembers(item, member)} · {supply.available}</span>
        </li>
      })}</ul>}
    </>}
  </section>
}

export function TeamPartyImpact({ playthrough }: { readonly playthrough: Playthrough }) {
  const earlier = Object.values(playthrough.scenarios).filter(scenario => scenario.kind === 'recordedCurrent')
  if (!earlier.length) return null
  return <section aria-label="Recorded party after saving" className="recording-party">
    <strong>This Team will become your recorded party</strong>
    {earlier.map(scenario => <p key={scenario.id}>The previous party, <strong>{scenario.label}</strong>, will remain available as a draft.</p>)}
  </section>
}
