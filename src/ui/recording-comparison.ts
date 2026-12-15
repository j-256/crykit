import { entityDefinitionKey } from '../domain/core'
import { retainedSelectionRefs } from '../domain/retained-selections'
import { recordedLoadout } from '../domain/teams'
import type { BuildRevision, CatalogSnapshot, CharacterSnapshot, EntityRef, Knowledge, LocalData } from '../domain/types'
import { knowledgeLabel, resolveEntity } from './model'

interface Selection {
  readonly label: string
  readonly key?: string
  readonly warning?: string
}

interface ComparisonRow {
  readonly id: string
  readonly label: string
  readonly before: Selection
  readonly after: Selection
  readonly status: 'same' | 'changed' | 'check'
}

const UNRECORDED: Selection = { label: 'Unrecorded' }
const EMPTY: Selection = { label: 'No selection', key: 'empty' }
const OMITTED: Selection = { label: 'Omitted from snapshot', key: 'omitted' }

function compare(id: string, label: string, before: Selection, after: Selection): ComparisonRow {
  const uncertain = before.warning || after.warning || before.key === undefined || after.key === undefined
  const status = uncertain ? 'check' : before.key === after.key ? 'same' : 'changed'
  const sameLabel = status === 'changed' && before.label === after.label
  return { id, label, before, after: sameLabel ? { ...after, warning: 'Different definition or version' } : after, status }
}

export function recordingComparison(localData: LocalData, catalogs: readonly CatalogSnapshot[], revision: BuildRevision, snapshot?: CharacterSnapshot) {
  const setup = localData.gameSetups[revision.gameSetupRevisionId]
  const previous = snapshot?.gameSetupRevisionId ? localData.gameSetups[snapshot.gameSetupRevisionId] : undefined
  const next = recordedLoadout(revision, setup ?? { slots: [] })
  const retained = retainedSelectionRefs(revision.content)
  const retainedSlots = new Set<string>(revision.content.retainedSelections?.slotIds)
  const receipts = new Map(revision.content.referenceNames?.map(receipt => [entityDefinitionKey(receipt.ref), receipt.name]))
  const selection = (refs: readonly EntityRef[], proposed: boolean): Selection => {
    // A shared stock lineage can contain different checkpoints. Compare the exact definitions and passive order the snapshot stores
    const keys = refs.map(entityDefinitionKey)
    const names = refs.map(ref => resolveEntity(localData, catalogs, ref)?.name)
    const warning = proposed && keys.some(key => retained.has(key)) ? 'Outside this Game Setup'
      : names.some(name => !name) ? 'Definition unavailable' : undefined
    const label = names.map((name, index) => name ?? (proposed ? receipts.get(keys[index]!) : undefined) ?? 'Unresolved entry').join(', ') || 'None'
    return { label, key: JSON.stringify(keys), warning }
  }
  const observed = (value: Knowledge<EntityRef | readonly EntityRef[]> | undefined, proposed: boolean): Selection => {
    if (!value) return UNRECORDED
    if (value.state === 'known') return selection('kind' in value.value ? [value.value] : value.value, proposed)
    return { label: knowledgeLabel(value), key: value.state === 'notApplicable' ? value.state : undefined }
  }
  const equipment = (loadout: typeof next | undefined, slot: string, proposed: boolean): Selection => {
    // Only slots present in a snapshot can be explicitly empty. A slot in the old setup may disappear entirely
    if (!loadout || !Object.hasOwn(loadout.equipment, slot)) return proposed ? OMITTED : UNRECORDED
    const ref = loadout.equipment[slot]
    const value = ref ? selection([ref], proposed) : EMPTY
    return proposed && retainedSlots.has(slot) ? { ...value, warning: 'Outside this Game Setup' } : value
  }
  const labels = new Map([...(previous?.slots ?? []), ...(setup?.slots ?? [])].map(slot => [String(slot.id), slot.label]))
  const slots = new Set([...(setup?.slots.map(slot => slot.id) ?? []), ...Object.keys(next.equipment), ...Object.keys(snapshot?.equipment ?? {})])
  return [
    compare('primary', 'Class', observed(snapshot?.primaryClass, false), observed(next.primaryClass, true)),
    compare('secondary', 'Sub-command', observed(snapshot?.secondaryClass, false), observed(next.secondaryClass, true)),
    ...[...slots].map(id => compare(`equipment:${id}`, labels.get(id) ?? id, equipment(snapshot, id, false), equipment(next, id, true))),
    compare('passives', 'Passives', observed(snapshot?.passives, false), observed(next.passives, true)),
  ]
}
