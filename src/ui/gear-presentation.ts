import { entityDefinitionKey, selectedPlaythrough } from '../domain/core'
import { checkpointChoiceStock, gearChoiceStock, summarizeGear, type GearDemand } from '../domain/gear'
import { teamMemberName } from '../domain/team-checkpoints'
import type { BuildRevision, BuildRevisionContent, BuildRevisionId, CatalogSnapshot, EntityRef, GearItem, InventoryPosition, LocalData, SlotDefinition, SlotId, TeamScenario, ValidationReport } from '../domain/types'
import { ownRecordValue, quantityLabel, resolveEntity } from './model'

export interface PartyGear {
  readonly kind: 'party'
  readonly scenario: TeamScenario
  readonly report: ValidationReport
}

export type GearSource =
  | { kind: 'team' | 'build'; id: string; slots: readonly (BuildRevisionId | null)[]; label: string }
  | PartyGear

export interface TeamGearEdit {
  readonly slots: readonly (BuildRevisionId | null)[]
  readonly member: number
}

function draftMembers(localData: LocalData, equipment: BuildRevisionContent['equipment'] | null, team?: TeamGearEdit) {
  // The member being edited replaces only its own slot. Other occurrences of
  // the same Build retain their pins and use the Team's shared slot layout
  const members = team ? team.slots.map((id, index) => {
    if (index === team.member) return equipment
    if (!id) return null
    const revision = ownRecordValue(localData.buildRevisions, id)
    return revision?.publicSourceContext ? undefined : revision?.content.equipment
  }) : [equipment]
  // Omitting an unavailable member would make the remaining stock look sufficient
  return members.every(value => value !== undefined) ? members : undefined
}

export function draftCheckpointChoices(localData: LocalData, slots: readonly SlotDefinition[], team: TeamGearEdit) {
  const playthrough = selectedPlaythrough(localData)
  const members = playthrough && draftMembers(localData, null, team)
  if (!members) return undefined
  const check = checkpointChoiceStock(localData, members, slots, team.member)
  if (!check) return undefined
  const assess = (revision: BuildRevision) => revision.publicSourceContext ? undefined : check(revision.content.equipment)
  return { assess, playthrough: playthrough.label }
}

export function draftGearChoices(localData: LocalData, equipment: BuildRevisionContent['equipment'], slots: readonly SlotDefinition[], team?: TeamGearEdit) {
  const playthrough = selectedPlaythrough(localData)
  const members = playthrough && draftMembers(localData, equipment, team)
  if (!members) return undefined
  const assess = gearChoiceStock(localData, members, slots, team?.member ?? 0)
  if (!assess) return undefined
  return { assess, scope: team ? 'Team' : 'Build', playthrough: playthrough.label }
}

export type GearChoices = NonNullable<ReturnType<typeof draftGearChoices>>

export function activePartyGear(localData: LocalData, reports: Readonly<Record<string, ValidationReport | undefined>>): PartyGear | undefined {
  const playthrough = selectedPlaythrough(localData)
  const id = playthrough?.activeScenarioId
  if (!playthrough || !id) return undefined
  const scenario = ownRecordValue(playthrough.scenarios, id)
  const report = ownRecordValue(reports, id)
  // Other plans use the same inventory independently. A missing or stale active check cannot borrow their demand
  if (!scenario || !report || report.scenarioId !== id || report.playthroughRevision !== playthrough.revision) return undefined
  return { kind: 'party', scenario, report }
}

export function gearMemberLabel(localData: LocalData, source: GearSource) {
  if (source.kind === 'build') return () => undefined
  const playthrough = selectedPlaythrough(localData)
  const members = source.kind === 'party'
    ? source.scenario.memberIds.map(id => ({ id, name: playthrough && ownRecordValue(playthrough.characters, id)?.name }))
    : source.slots.map((id, index) => ({
      id: String(index), name: id ? teamMemberName(localData, id, `Member ${index + 1}`) : undefined,
    }))
  const labels = new Map(members.map(({ id, name }, index) => [
    id, !name ? `Member ${index + 1}` : members.some((other, i) => index !== i && other.name === name) ? `${name} (slot ${index + 1})` : name,
  ]))
  return (id: string) => labels.get(id) ?? 'Unknown member'
}

export function gearMembers(item: GearItem, memberName: (memberId: string) => string | undefined) {
  // A character with multiple copies still has one name in the item summary
  return [...new Set(item.copies.map(copy => copy.memberId))].map(memberName).filter(Boolean).join(', ')
}

export function usesOtherVersion(item: GearItem, ref: EntityRef) {
  const key = entityDefinitionKey(ref)
  return item.copies.some(copy => copy.slots.some(slot => entityDefinitionKey(slot.ref) !== key))
}

export function currentStock(position: InventoryPosition | undefined) {
  if (!position) return 'No stock recorded'
  if (position.possession === 'notOwned') return 'Not owned'
  if (position.possession === 'unknown') return 'Ownership unknown'
  return position.quantity.kind === 'unknown' ? 'Owned · Count unknown' : `${quantityLabel(position.quantity)} owned`
}

export function copyLabel(count: number) {
  return `${count} ${count === 1 ? 'copy' : 'copies'}`
}

export function missingGearReferences(report: ValidationReport) {
  return report.issues.some(issue => issue.code === 'BUILD_REVISION_REFERENCE_MISSING' || issue.code === 'CHARACTER_REFERENCE_MISSING')
}

export function needsAttention({ stock }: GearItem) {
  return stock.kind !== 'covered' && stock.kind !== 'unchecked'
}

export function gearSupply(item: GearDemand) {
  const { stock } = item
  if (stock.kind === 'unchecked') return undefined
  if (stock.kind === 'unknown') return {
    label: 'Check stock',
    available: stock.positionId ? 'Ownership unknown' : 'No record',
  }
  const available = stock.exact ? `${stock.available} available`
    : stock.available ? `At least ${stock.available} available` : 'None confirmed available'
  if (stock.kind === 'covered') return { label: 'Covered', available }
  if (stock.kind === 'minimum') return { label: 'Check count', available }

  // One exact shortfall can contain both missing and reserved copies. Only the missing ones need to be found
  const { missing, protected: reserved } = summarizeGear([item])
  return { label: missing ? `${missing} missing` : `${reserved} protected`, available }
}

interface GearLocation { memberId: string; slotId: SlotId; label: string }

export function gearUsage(item: GearItem, memberName: (memberId: string) => string | undefined) {
  const groups = new Map<string, { ref: EntityRef; uses: GearLocation[] }>()
  for (const { memberId, slots } of item.copies) {
    // A shared copy may join slots from different pins. Each exact source needs its own Reference link
    const sources = new Map(slots.map(slot => [entityDefinitionKey(slot.ref), slot.ref]))
    for (const [key, ref] of sources) {
      const group = groups.get(key) ?? { ref, uses: [] }
      const positions = slots.filter(slot => entityDefinitionKey(slot.ref) === key)
      const use = [memberName(memberId), positions.map(slot => slot.label).join(' + ')].filter(Boolean).join(' · ')
      // Shared slots have a single row per pin. Target its first matching slot even if another pin came first
      group.uses.push({ memberId, slotId: positions[0]!.id, label: slots.length > 1 ? use + ' (shared copy)' : use })
      groups.set(key, group)
    }
  }
  return [...groups.values()]
}

export function gearObservation(localData: LocalData, { stock }: GearItem) {
  if (stock.kind === 'unchecked' || !stock.positionId) return undefined
  const playthrough = selectedPlaythrough(localData)
  return playthrough && ownRecordValue(playthrough.inventory, stock.positionId)
}

export function gearItemDetails(localData: LocalData, catalogs: readonly CatalogSnapshot[], item: GearItem, memberName: ReturnType<typeof gearMemberLabel>) {
  const sources = gearUsage(item, memberName).map(source => ({
    ...source, entity: resolveEntity(localData, catalogs, source.ref),
  }))
  const position = gearObservation(localData, item)
  const supply = gearSupply(item)
  // A first observation pins a version. When the plan uses several, let the player choose which one to record
  const chooseSource = Boolean(supply && !position && sources.length > 1)
  const editable = sources.find(source => source.entity?.kind === 'item')
  return { sources, position, supply, chooseSource, editable }
}
