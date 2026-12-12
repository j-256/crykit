import { EQUIPMENT_TYPES } from '../domain/crystal-edit'
import { equipmentPermission } from '../domain/mechanics-facts'
import { sameValue } from '../domain/definition-values'
import { nativeDescriptionRecord } from '../domain/native-description'
import { nativeCatalogTarget, nativeIdentity, nativeRecord, nativeSourceRecord } from '../domain/native-game'
import type { CatalogEntity, CatalogSnapshot } from '../domain/types'
import { fieldIconKey } from './menu-icons'
import { nativeDescription } from './native-description'
import type { NativeEquipmentProjection } from './native-equipment-facts'
import type { NativeFieldFact } from './native-field-facts'
import { NATIVE_GAME_DATA } from './native-game'

interface ProficientClass { databaseId: number; name: string; iconKey?: string }

// A sparse mode inherits base records, but a missing or changed override cannot stand in for the reviewed target
export function equipmentReferenceTarget(catalog: CatalogSnapshot, family: 'job' | 'status' | 'equipment', id: number, mode: string) {
  const target = nativeCatalogTarget(catalog, family, id, mode)
  const expected = nativeDescriptionRecord(NATIVE_GAME_DATA, family, id, mode)
  return expected && target && sameValue(nativeSourceRecord(target), expected) ? target : undefined
}

function classesWithProficiency(type: number, mode: string): ProficientClass[] {
  const { job, patch } = NATIVE_GAME_DATA.databases
  if (!Array.isArray(job)) return []
  const override = Array.isArray(patch) && patch.find(record => nativeRecord(record) && record.Name === mode)
  if (mode !== 'base' && !nativeRecord(override)) return []
  const overrides = nativeRecord(override) && Array.isArray(override.Jobs) ? override.Jobs : []
  // A mode can replace a job's equipment list, including removing a base proficiency
  const jobs = new Map([...job, ...overrides].filter(nativeRecord).map(record => [record.ID, record]))
  const classes: ProficientClass[] = []
  for (const job of jobs.values()) {
    if (typeof job.ID === 'number' && job.IsUnselectableJob === false && typeof job.Name === 'string' && Array.isArray(job.EquipmentTypes) && job.EquipmentTypes.includes(type)) {
      // The native class menu uses the job's command emblem
      const iconKey = typeof job.AbilitiesName === 'string' ? fieldIconKey('Command', job.AbilitiesName) : undefined
      classes.push({ databaseId: job.ID, name: job.Name, iconKey })
    }
  }
  return classes.sort((left, right) => left.name.localeCompare(right.name))
}

export function nativeEquipmentSummary(entity: CatalogEntity, equipment: NativeEquipmentProjection | undefined, nativeFacts: readonly NativeFieldFact[]) {
  const type = nativeFacts.find(fact => fact.field === 'Equipment Type')?.value
  const record = nativeSourceRecord(entity)
  const code = record?.EquipmentType
  const identity = nativeIdentity(entity)
  if (!equipment || !identity || type?.state !== 'known' || typeof type.value !== 'string' || typeof code !== 'number') return undefined

  // A compact permission label replaces the planning row only if it covers the entire recorded requirement
  const permission = entity.requirements?.state === 'known' && entity.requirements.value.length === 1 ? entity.requirements.value[0] : undefined
  const equipmentType = EQUIPMENT_TYPES[code]
  const hasProficiency = Boolean(equipmentType && permission?.kind === 'permission' && permission.permission === equipmentPermission(equipmentType))
  const summaryFields = new Set(['Equipment Type'])
  // Both catalog labels project the same equip restriction. Preserve unknown or dissenting field values
  if (record?.IsOneOnly === false || record?.IsOneOnly === true && equipmentType === 'Accessory') {
    for (const field of ['Is One Only', 'Unique']) {
      const claim = entity.fields[field]
      if (claim?.state === 'known' && claim.value === record.IsOneOnly) summaryFields.add(field)
    }
  }
  // Drop a verified flat stat from the facts panel only when its exact value is already visible in the description
  // Hidden modifiers, percentages, and conditional effects must remain independently inspectable
  const description = nativeDescription(entity)
  const directLines = description?.equipmentLines?.filter(line => typeof line === 'string') ?? description?.lines
  const lines = directLines?.map(line => line.toLowerCase().replace(/\.(?=\s)/g, '').replace(/\s+/g, ' ').trim()) ?? []
  for (const { field, value } of equipment.facts) {
    if (value.state !== 'known' || typeof value.value !== 'number') continue
    const signed = value.value < 0 ? String(value.value) : `+${value.value}`
    if (lines.includes(`${field.toLowerCase()}: ${signed}`)) summaryFields.add(field)
  }
  return { mode: identity.mode, type: type.value, summaryFields, hasProficiency, classes: hasProficiency ? classesWithProficiency(code, identity.mode) : [] }
}
