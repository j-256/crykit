import { EQUIPMENT_TYPES } from '../domain/crystal-edit'
import { equipmentPermission } from '../domain/mechanics-facts'
import { nativeIdentity, nativeRecord, nativeSourceRecord } from '../domain/native-game'
import type { CatalogEntity } from '../domain/types'
import { fieldIconKey } from './menu-icons'
import { nativeDescription } from './native-description'
import type { NativeEquipmentProjection } from './native-equipment-facts'
import type { NativeFieldFact } from './native-field-facts'
import { NATIVE_GAME_DATA } from './native-game'

interface ProficientClass { name: string; iconKey?: string }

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
    if (job.IsUnselectableJob === false && typeof job.Name === 'string' && Array.isArray(job.EquipmentTypes) && job.EquipmentTypes.includes(type)) {
      // The native class menu uses the job's command emblem
      const iconKey = typeof job.AbilitiesName === 'string' ? fieldIconKey('Command', job.AbilitiesName) : undefined
      classes.push({ name: job.Name, iconKey })
    }
  }
  return classes.sort((left, right) => left.name.localeCompare(right.name))
}

export function nativeEquipmentSummary(entity: CatalogEntity, equipment: NativeEquipmentProjection | undefined, nativeFacts: readonly NativeFieldFact[]) {
  const type = nativeFacts.find(fact => fact.field === 'Equipment Type')?.value
  const code = nativeSourceRecord(entity)?.EquipmentType
  const identity = nativeIdentity(entity)
  if (!equipment || !identity || type?.state !== 'known' || typeof type.value !== 'string' || typeof code !== 'number') return undefined

  // A compact permission label replaces the planning row only if it covers the entire recorded requirement
  const permission = entity.requirements?.state === 'known' && entity.requirements.value.length === 1 ? entity.requirements.value[0] : undefined
  const equipmentType = EQUIPMENT_TYPES[code]
  const hasProficiency = Boolean(equipmentType && permission?.kind === 'permission' && permission.permission === equipmentPermission(equipmentType))
  const summaryFields = new Set(['Equipment Type'])
  // Drop a verified flat stat from the facts panel only when its exact value is already visible in the description
  // Hidden modifiers, percentages, and conditional effects must remain independently inspectable
  const lines = nativeDescription(entity)?.lines.map(line => line.toLowerCase().replace(/\.(?=\s)/g, '').replace(/\s+/g, ' ').trim()) ?? []
  for (const { field, value } of equipment.facts) {
    if (value.state !== 'known' || typeof value.value !== 'number') continue
    const signed = value.value < 0 ? String(value.value) : `+${value.value}`
    if (lines.includes(`${field.toLowerCase()}: ${signed}`)) summaryFields.add(field)
  }
  return { type: type.value, summaryFields, hasProficiency, classes: hasProficiency ? classesWithProficiency(code, identity.mode) : [] }
}
