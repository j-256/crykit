import { CLASS_FIELDS, CRYSTAL_EDIT_FIELDS } from '../domain/crystal-edit'
import { EQUIPMENT_CATEGORIES } from '../domain/equipment-categories'
import { MENU_ICON_KEYS, menuIcon } from './sprites'
import { nativeDescription } from './native-description'
import type { CatalogEntity, PersonalDefinition } from '../domain/types'

const EQUIPMENT_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  sword: 'swords', axe: 'axes', dagger: 'daggers', spear: 'spears', bow: 'bows',
  rapier: 'rapiers', scythe: 'scythes', staff: 'staves', 'two-handed staff': 'staves',
  wand: 'wands', book: 'books', katana: 'katanas', shield: 'shields', accessory: 'accessories',
  'heavy helmet': 'heavy helmets', 'light hat': 'light hats',
})
const EQUIPMENT_FIELDS = new Set(['weapon', 'weapons', 'armor', 'armors', 'accessories', 'off hand', 'category'])
const SKILL_TYPES = MENU_ICON_KEYS.filter(key => key.startsWith('skill:')).map(key => key.slice('skill:'.length)).sort((left, right) => right.length - left.length)

export function isEquipmentPermissionField(field: string | undefined): boolean {
  return field === CLASS_FIELDS.equipment || field === CRYSTAL_EDIT_FIELDS.equipment
}

export function fieldIconKey(field: string, value: string): string | undefined {
  const label = value.trim().toLowerCase().replace(/\s+/g, ' ')
  const name = field.trim().toLowerCase()
  // Legacy weapon lists include Unarmed, which has a skill icon but no equipment type
  if ((name === 'weapon' || name === 'weapons') && label === 'unarmed') return 'skill:unarmed skill'
  const permissionField = isEquipmentPermissionField(field)
  const permission = permissionField && Object.hasOwn(EQUIPMENT_CATEGORIES, value) ? EQUIPMENT_CATEGORIES[value as keyof typeof EQUIPMENT_CATEGORIES] : undefined
  let key = permissionField ? permission ? `equipment:${permission.label.toLowerCase()}` : undefined
    : EQUIPMENT_FIELDS.has(name) ? `equipment:${EQUIPMENT_ALIASES[label] ?? label}`
    : name === 'element' || name === 'elements' ? `element:${label}`
      : name === 'command' ? `command:${label}`
        : name === 'type' ? `skill:${label}` : undefined
  if (name === 'type') {
    const type = SKILL_TYPES.find(type => (` ${label} `).includes(` ${type} `))
    if (type) key = `skill:${type}`
  }
  if (name === 'category' && key && !menuIcon(key)) key = `skill:${label}`
  return key && menuIcon(key) ? key : undefined
}

export function definitionIconKey(entity: CatalogEntity | PersonalDefinition | Pick<CatalogEntity, 'kind' | 'name' | 'fields'>): string | undefined {
  if (entity.kind === 'passive' || entity.kind === 'innate') return 'skill:passive'
  // Only corroborated game records may override a supplied type with native category rules
  if ('id' in entity && (entity.kind === 'ability' || entity.kind === 'monsterMagic')) {
    const icon = nativeDescription(entity)?.abilityIcon
    if (icon) return icon
  }
  if (entity.kind === 'monsterMagic') return 'skill:monster magic'
  if (entity.kind === 'command') return fieldIconKey('Command', entity.name)
  if (entity.kind !== 'ability') return undefined
  const type = entity.fields.Type
  if (type?.state === 'conflicting') return undefined
  if (type?.state === 'known' && typeof type.value === 'string') {
    const key = fieldIconKey('Type', type.value)
    if (key) return key
  }
  const category = entity.fields.Category
  if (category?.state !== 'known') return undefined
  const values = Array.isArray(category.value) ? category.value : [category.value]
  const keys = [...new Set(values.flatMap(value => typeof value === 'string' && menuIcon(`skill:${value.toLowerCase()}`) ? [`skill:${value.toLowerCase()}`] : []))]
  return keys.length === 1 ? keys[0] : undefined
}
