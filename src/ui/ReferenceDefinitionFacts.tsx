import { StatText } from './StatText'
import type { ComponentProps } from 'react'
import type { nativeAbilitySummary } from '../catalog/native-ability-summary'
import { fieldIconKey, isEquipmentPermissionField } from '../catalog/menu-icons'
import { CLASS_FIELDS, CRYSTAL_EDIT_FIELDS, EQUIPMENT_TYPES } from '../domain/crystal-edit'
import { CRYSTAL_EDIT_LOCALIZATION_FIELD } from '../domain/crystal-edit-compatibility'
import { nativeSourceRecord } from '../domain/native-game'
import { classEquipmentTypes, definitionSourceRecord, equipmentFacts, equipmentPermission, isWeapon, knownField } from '../domain/mechanics-facts'
import type { NativeFieldFact } from '../catalog/native-field-facts'
import type { CatalogEntity, PersonalDefinition } from '../domain/types'
import { DefinitionFactsPanel, DefinitionPlanningPanel } from './DefinitionDetailSections'
import { abilityFactHelp, abilityFactValue } from './AbilityFactHelp'
import { ABILITY_COSTS } from '../domain/ability-estimates'
import { FieldHelp } from './FieldHelp'
import { GameIcon } from './GameIcon'
import { KnowledgeValue } from './KnowledgeValue'
import { Icon } from './icons'

const TECHNICAL_FIELDS = new Set(['Stat modifiers', 'Ability modifiers', 'Ability costs', 'Automatic equipment price disabled', 'Automatic equipment stats disabled', 'Automatic stat generation disabled', 'Prevent Auto Equip', 'Game platform', 'Game version', 'Mode data', 'Native category code', 'Hands', 'Max Capacity'])
const TECHNICAL_FIELD_PATTERN = /^(?:Crystal Edit |Is |Uses player-style|Hide |Invert |Raw )|(?: inputs?| ID| IDs)$/
const PLAYER_BOOLEAN_FIELDS = new Set(['Is Two Handed', 'Is One Only', 'Is Starting Job', 'Is Unselectable Job', 'Is Unselectable Sub Job', 'Is Not Crystal Job', 'Is Learnable', 'Is Innate', 'Is Sellable', 'Is Consumable'])

const CLASS_FIRST = [CLASS_FIELDS.command, CLASS_FIELDS.equipment, 'Available as a starting class', 'Is Starting Job']
const CLASS_TECHNICAL = new Set(['Is Unselectable Job', 'Is Unselectable Sub Job', 'Is Not Crystal Job', 'Weapon Hold Type M', 'Weapon Hold Type F', 'Preferred Hand AType', 'Preferred Head Type', 'Preferred Body Type', 'Excluded from crystal count'])
const STATUS_TECHNICAL = /^(?:Has (?:Battler|Outline) Color$|(?:Battler|Outline) Color Opacity$|Force Motion$|Visual Priority$|Decrement On |Remove On |Re Apply Resistance$|Persists Through Death$|Prevent Removal$)/

const COST_ALIASES = new Set(['Cost', 'Learning cost', ...ABILITY_COSTS.map(cost => `${cost} cost`)])
const ABILITY_GROUPS = ['Ability costs', 'Ability scaling inputs', 'Targeting and requirements', 'Ability modifiers', 'Game flags and metadata']
const TARGET_FIELDS = new Set(['Target', 'Scope', 'Scope Locked', 'Element', 'Attribute', 'Enabled Weapon Types', 'Enabled Unarmed'])

function abilityGroup(field: string) {
  if (ABILITY_GROUPS.includes(field)) return field
  return TARGET_FIELDS.has(field) ? 'Targeting and requirements' : 'Game flags and metadata'
}

function classFieldOrder(field: string) {
  const index = CLASS_FIRST.indexOf(field)
  return index < 0 ? CLASS_FIRST.length : index
}

export function isTechnicalReferenceFact(field: string): boolean {
  // Familiar restrictions stay beside gameplay facts; engine flags and codes stay inspectable
  return !PLAYER_BOOLEAN_FIELDS.has(field) && (TECHNICAL_FIELDS.has(field) || TECHNICAL_FIELD_PATTERN.test(field))
}

type Props = Omit<ComponentProps<typeof DefinitionFactsPanel>, 'label' | 'embedded' | 'readableBooleans'> & { readonly definition: CatalogEntity | PersonalDefinition; readonly ability?: ReturnType<typeof nativeAbilitySummary>; readonly requirementsInSummary?: boolean; readonly planningFacts?: readonly NativeFieldFact[] }

function classPermissions(definition: Props['definition'], field: string, value: unknown) {
  if (definition.kind !== 'class' || !isEquipmentPermissionField(field) || !Array.isArray(value)) return
  // Only a complete, matching job record can establish that a permission was omitted
  // Localization projects supply text and cannot establish equipment restrictions
  if (knownField(definition, CRYSTAL_EDIT_LOCALIZATION_FIELD) === true) return
  const permissions = classEquipmentTypes(definition)
  const accessory = 'Accessory'
  if (!permissions || permissions.includes(accessory) !== value.includes(accessory)) return
  const codes = definitionSourceRecord(definition)?.EquipmentTypes
  if (!Array.isArray(codes) || codes.length !== value.length) return
  if (!codes.every((code, index) => typeof code === 'number' && EQUIPMENT_TYPES[code] === value[index])) return

  // The native class menu skips the shared accessory proficiency. Format only the display
  // so source verification and planning still use the complete permission list
  if (value.includes(accessory)) {
    if (!nativeSourceRecord(definition) || value.every(type => type === accessory)) return
    return <KnowledgeValue field={field} value={{ state: 'known', value: value.filter(type => type !== accessory) }}/>
  }
  return <>
    <KnowledgeValue field={field} value={{ state: 'known', value }}/>
    <div><span className="icon-label"><GameIcon iconKey={fieldIconKey(field, accessory)}/>No accessory proficiency</span></div>
  </>
}

export function ReferenceDefinitionFacts({ definition, insertAfter, facts, ability, verifiedNativeFacts = [], planningFacts = [], requirementsInSummary, children, ...props }: Props) {
  const equipmentType = definition.kind === 'item' && equipmentFacts(definition).type
  const technicalField = ([field, value]: typeof facts[number]) => {
    // An unknown or disputed primary field must take precedence over the imported fallback
    if (definition.kind === 'class' && field === CRYSTAL_EDIT_FIELDS.equipment && !definition.fields[CLASS_FIELDS.equipment]) return false
    return ability?.technical.has(field) || isTechnicalReferenceFact(field)
      || (definition.kind === 'class' && (CLASS_TECHNICAL.has(field)
        || (field === 'Primary class selection disabled' || field === 'Secondary class selection disabled') && value.state === 'known' && value.value === false))
      || (definition.kind === 'status' && STATUS_TECHNICAL.test(field))
      || (field === 'Is Two Handed' && equipmentType && !isWeapon(equipmentType) && value.state === 'known' && value.value === false)
  }
  const decoded = ability?.rows.map(([field, value]) => [field, { state: 'known', value }] as const) ?? []
  const gameplay = [...decoded, ...facts.filter(fact => !technicalField(fact))]
  if (definition.kind === 'class') gameplay.sort(([a], [b]) => classFieldOrder(a) - classFieldOrder(b))
  const permissions = definition.kind === 'class' && gameplay.find(([field]) => field === CLASS_FIELDS.equipment)?.[1]
  const shownGrants = permissions && permissions.state === 'known' && Array.isArray(permissions.value)
    ? new Set(permissions.value.filter((type): type is string => typeof type === 'string').map(equipmentPermission)) : undefined
  const costs = definition.fields['Ability costs']
  const groupedCosts = ability?.costLine && costs?.state === 'known'
  // Only corroborated ability definitions can replace their generated cost aliases with the native group
  const technical = facts.filter(fact => technicalField(fact) && !(groupedCosts && fact[1].state === 'known' && COST_ALIASES.has(fact[0])))
  const groups = ability ? ABILITY_GROUPS.map(label => ({ label, members: technical.filter(([field]) => abilityGroup(field) === label) })).filter(group => group.members.length) : [{ label: '', members: technical }]
  const powerLabel = ability?.power?.label
  const gameplayFieldHelp = (field: string) => {
    // The native comparison uses equipment level; the equip check tests proficiency and slot restrictions
    if (field === 'Level' && requirementsInSummary) return <FieldHelp iconOnly label="Equipment level" text="The game uses equipment level to compare gear. You can equip gear above your character's level."/>
    if (ability?.powerHelp && field === powerLabel) return <FieldHelp iconOnly label={field} text={<StatText>{ability.powerHelp}</StatText>}/>
    return ability && abilityFactHelp(field, ability.scalingHelp)
  }
  const gameplayValue = (field: string, value: unknown) => field === powerLabel && typeof value === 'string' ? <StatText>{value}</StatText> : classPermissions(definition, field, value)
  return <div className="stack definition-detail-sections">
    {gameplay.length > 0 && <DefinitionFactsPanel {...props} fieldHelp={gameplayFieldHelp} formatKnownValue={gameplayValue} facts={gameplay} label={ability ? 'Ability details' : undefined} readableBooleans verifiedNativeFacts={verifiedNativeFacts} insertAfter={insertAfter}/>}
    {/* Selection costs and restrictions are gameplay information even when their values are unknown */}
    <DefinitionPlanningPanel shownGrants={shownGrants} requirementsInSummary={requirementsInSummary} definition={definition} verifiedNativeFacts={planningFacts}/>
    {children}
    {technical.length > 0 && <details className="reference-technical">
      <summary><Icon name="chevron-down"/>Technical details</summary>
      <section aria-label="Technical facts">{groups.map(({ label: group, members }) => <div key={group}>
        {group && members[0]?.[0] !== group && <h4>{group}</h4>}
        <DefinitionFactsPanel {...props} embedded facts={members} fieldLabels={ability?.defaultTarget ? { Target: 'Default target' } : undefined} fieldHelp={ability ? abilityFactHelp : undefined} formatKnownValue={ability ? abilityFactValue : undefined} label={group || 'Source fields'} readableBooleans verifiedNativeFacts={verifiedNativeFacts}/>
      </div>)}</section>
    </details>}
  </div>
}
