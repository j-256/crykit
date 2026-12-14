import { CURRENT_CATALOG } from './bundled'
import { STARTER_CATALOG_ID } from './catalog-ids'
import { classTreeSkill, JP_PER_LP } from './class-learn-tree'
import { nativeDescription, playerDescriptionLines } from './native-description'
import { SOURCE_REVISION_RECEIPTS } from './source-revisions'
import { EQUIPMENT_TYPES, exportedTree } from '../domain/crystal-edit'
import { sameValue } from '../domain/definition-values'
import { learnTreeGraph } from '../domain/learn-tree'
import { equipmentFitsRole, knownField } from '../domain/mechanics-facts'
import { nativeCatalogTarget, nativeIdentity, nativeSourceRecord, type NativeRecord } from '../domain/native-game'
import { sourcePayloadValid } from '../domain/source-fulfillment'
import type { CatalogEntity, CatalogSnapshot } from '../domain/types'

const START_LEVEL = 3
const REVIEWED_VERSIONS = new Set(['1.7.0.1', '1.7.1.3'])

function mastery(catalog: CatalogSnapshot, job: CatalogEntity) {
  const skills = new Set<string>()
  let jp = 0
  let monsterLearning = false
  // IsJobMastered checks learned flags for tree nodes, not the class ability and passive lists
  for (const node of learnTreeGraph(exportedTree(job)).nodes) {
    const skill = classTreeSkill(job, node, catalog)
    if (!skill.definition || skill.jp === undefined) return undefined
    if (skills.has(skill.definition.id)) continue
    skills.add(skill.definition.id)
    if (skill.monsterLearned) monsterLearning = true
    else jp += skill.jp
  }
  return skills.size ? { lp: jp / JP_PER_LP, monsterLearning } : undefined
}

function startingEquipment(catalog: CatalogSnapshot, job: NativeRecord, mode: string) {
  const types = job.EquipmentTypes
  if (!Array.isArray(types)) return []
  // HEquipment.GetStarterEquipment considers shields only for the second hand and skips accessories
  // Within each slot the reviewed types sort in enum order, including the three armor weights
  const candidates = Object.values(catalog.entities).flatMap(item => {
    const id = item.kind === 'item' && nativeIdentity(item)
    if (!id || id.database !== 'equipment' || nativeCatalogTarget(catalog, 'equipment', id.databaseId, mode) !== item) return []
    const gear = nativeSourceRecord(item)
    const code = gear?.EquipmentType
    if (!gear || gear.PreventAutoEquip !== false || typeof code !== 'number' || !types.includes(code) ||
      typeof gear.Level !== 'number' || gear.Level <= 0 || gear.Level > START_LEVEL || typeof gear.SortOrder !== 'number') return []
    const type = EQUIPMENT_TYPES[code]
    if (!type || type === 'Accessory') return []
    const preferred = code === job.PreferredHandAType || code === job.PreferredHeadType || code === job.PreferredBodyType
    return [{ item, type, code, preferred, level: gear.Level, order: gear.SortOrder, twoHanded: gear.IsTwoHanded === true }]
  }).sort((a, b) => b.level - a.level || Number(b.preferred) - Number(a.preferred) || a.code - b.code || a.order - b.order)
  const main = candidates.find(gear => equipmentFitsRole(gear.type, 'mainHand'))
  const shield = main?.twoHanded ? undefined : candidates.find(gear => gear.type === 'Shield')
  const head = candidates.find(gear => equipmentFitsRole(gear.type, 'head'))
  const body = candidates.find(gear => equipmentFitsRole(gear.type, 'body'))
  return [main, shield, head, body].flatMap(gear => gear ? [gear.item] : [])
}

export function nativeClassOverview(catalog: CatalogSnapshot, entity: CatalogEntity) {
  const identity = nativeIdentity(entity)
  const job = nativeSourceRecord(entity)
  const version = knownField(entity, 'Game version')
  if (identity?.database !== 'job' || !job || typeof version !== 'string' || !REVIEWED_VERSIONS.has(version) ||
    catalog.id !== STARTER_CATALOG_ID || catalog.entities[entity.id] !== entity) return undefined
  // Related records must come from the same verified release, including any mode overrides
  if (catalog !== CURRENT_CATALOG && (!SOURCE_REVISION_RECEIPTS.some(receipt => receipt.id === catalog.id && receipt.revisionId === catalog.revisionId && receipt.checksum === catalog.checksum) || !sourcePayloadValid(catalog))) return undefined
  const innates = Array.isArray(job.PassiveIDs) ? job.PassiveIDs.flatMap(id => {
    if (typeof id !== 'number') return []
    const passive = nativeCatalogTarget(catalog, 'passive', id, identity.mode)
    if (!passive || nativeSourceRecord(passive)?.IsInnate !== true) return []
    // These releases share the innate effect rules. Reuse the text renderer only for identical inputs
    const current = CURRENT_CATALOG.entities[passive.id]
    const description = current && sameValue(nativeSourceRecord(current), nativeSourceRecord(passive)) ? nativeDescription(current) : undefined
    return [{ passive, lines: description?.complete ? playerDescriptionLines(description) : [] }]
  }) : []
  const crystal = typeof job.LocationBiomeID === 'number' ? nativeCatalogTarget(catalog, 'biome', job.LocationBiomeID, identity.mode) : undefined
  return { innates, crystal, mastery: mastery(catalog, entity), starter: job.IsStartingJob === true, equipment: startingEquipment(catalog, job, identity.mode) }
}
