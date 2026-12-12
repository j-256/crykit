import { StatText } from './StatText'
import type { ComponentProps } from 'react'
import type { nativeAbilitySummary } from '../catalog/native-ability-summary'
import { CLASS_FIELDS } from '../domain/crystal-edit'
import { equipmentFacts, equipmentPermission, isWeapon } from '../domain/mechanics-facts'
import type { NativeFieldFact } from '../catalog/native-field-facts'
import type { CatalogEntity, PersonalDefinition } from '../domain/types'
import { DefinitionFactsPanel, DefinitionPlanningPanel } from './DefinitionDetailSections'
import { abilityFactHelp, abilityFactValue } from './AbilityFactHelp'
import { ABILITY_COSTS } from '../domain/ability-estimates'
import { FieldHelp } from './FieldHelp'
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

export function ReferenceDefinitionFacts({ definition, facts, ability, verifiedNativeFacts = [], planningFacts = [], requirementsInSummary, children, ...props }: Props) {
  const equipmentType = definition.kind === 'item' && equipmentFacts(definition).type
  const technicalField = ([field, value]: typeof facts[number]) => ability?.technical.has(field) || isTechnicalReferenceFact(field)
    || (definition.kind === 'class' && (CLASS_TECHNICAL.has(field)
      || (field === 'Primary class selection disabled' || field === 'Secondary class selection disabled') && value.state === 'known' && value.value === false))
    || (definition.kind === 'status' && STATUS_TECHNICAL.test(field))
    || (field === 'Is Two Handed' && equipmentType && !isWeapon(equipmentType) && value.state === 'known' && value.value === false)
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
  return <div className="stack definition-detail-sections">
    {gameplay.length > 0 && <DefinitionFactsPanel {...props} fieldHelp={gameplayFieldHelp} formatKnownValue={(field, value) => field === powerLabel && typeof value === 'string' ? <StatText>{value}</StatText> : undefined} facts={gameplay} label={ability ? 'Ability details' : undefined} readableBooleans verifiedNativeFacts={verifiedNativeFacts}/>}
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
