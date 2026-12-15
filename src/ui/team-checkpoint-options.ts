import { teamSlotForViewId } from '../domain/team-checkpoints'
import type { BuildRevisionId, CatalogSnapshot, LocalData } from '../domain/types'
import { SUGGESTED_BUILD_SLOTS } from '../domain/build-planning'
import { subCommandLabel } from './definition-fields'
import { entityName, resolveEntity } from './model'

export function teamCheckpointOptions(localData: LocalData, catalogs: readonly CatalogSnapshot[], selectedId: BuildRevisionId | null) {
  return Object.values(localData.buildRevisions).flatMap(revision => {
    if (teamSlotForViewId(localData, revision.id)) return []
    const build = localData.builds[revision.buildId]
    if (!build || build.archived && revision.id !== selectedId) return []
    const setup = localData.gameSetups[revision.gameSetupRevisionId]
    const secondary = revision.content.secondaryClass ? resolveEntity(localData, catalogs, revision.content.secondaryClass) : undefined
    const className = revision.content.primaryClass ? entityName(localData, catalogs, revision.content.primaryClass) : 'No class selected'
    const command = secondary ? subCommandLabel({ name: secondary.name, record: secondary }) : revision.content.secondaryClass ? entityName(localData, catalogs, revision.content.secondaryClass) : 'No sub-command'
    const equipment = (setup?.slots.length ? setup.slots : SUGGESTED_BUILD_SLOTS).flatMap(slot => {
      const selection = revision.content.equipment[slot.id]
      return selection ? [`${slot.label}: ${entityName(localData, catalogs, selection.ref)}`] : []
    })
    const label = `${build.title} · r${revision.revision}`
    return [{ revision, label, title: build.title, className, command, equipment, setup: setup?.label ?? 'Game Setup unavailable', sample: build.tags.includes('sample'), archived: Boolean(build.archived), search: [label, revision.note, className, command, ...equipment, setup?.label].join(' ').toLocaleLowerCase() }]
  }).sort((left, right) => left.sample === right.sample ? left.title.localeCompare(right.title) || right.revision.revision - left.revision.revision : left.sample ? 1 : -1)
}
