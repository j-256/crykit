import type { ComponentProps } from 'react'
import type { nativeAbilitySummary } from '../catalog/native-ability-summary'
import { equipmentFacts, isWeapon } from '../domain/mechanics-facts'
import type { NativeFieldFact } from '../catalog/native-field-facts'
import type { CatalogEntity, PersonalDefinition } from '../domain/types'
import { DefinitionFactsPanel, DefinitionPlanningPanel } from './DefinitionDetailSections'
import { Icon } from './icons'

const TECHNICAL_FIELDS = new Set(['Stat modifiers', 'Ability modifiers', 'Ability costs', 'Automatic equipment price disabled', 'Automatic equipment stats disabled', 'Automatic stat generation disabled', 'Prevent Auto Equip', 'Game platform', 'Game version', 'Mode data', 'Native category code', 'Hands', 'Max Capacity'])
const TECHNICAL_FIELD_PATTERN = /^(?:Crystal Edit |Is |Uses player-style|Hide |Invert |Raw )|(?: inputs?| ID| IDs)$/
const PLAYER_BOOLEAN_FIELDS = new Set(['Is Two Handed', 'Is One Only', 'Is Starting Job', 'Is Unselectable Job', 'Is Unselectable Sub Job', 'Is Not Crystal Job', 'Is Learnable', 'Is Innate', 'Is Sellable', 'Is Consumable'])

export function isTechnicalReferenceFact(field: string): boolean {
  // Familiar restrictions stay beside gameplay facts; engine flags and codes stay inspectable
  return !PLAYER_BOOLEAN_FIELDS.has(field) && (TECHNICAL_FIELDS.has(field) || TECHNICAL_FIELD_PATTERN.test(field))
}

type Props = Omit<ComponentProps<typeof DefinitionFactsPanel>, 'label' | 'embedded' | 'readableBooleans'> & { readonly definition: CatalogEntity | PersonalDefinition; readonly ability?: ReturnType<typeof nativeAbilitySummary>; readonly requirementsInSummary?: boolean; readonly planningFacts?: readonly NativeFieldFact[] }

export function ReferenceDefinitionFacts({ definition, facts, ability, verifiedNativeFacts = [], planningFacts = [], requirementsInSummary, ...props }: Props) {
  const equipmentType = definition.kind === 'item' && equipmentFacts(definition).type
  const technicalField = ([field, value]: typeof facts[number]) => ability?.technical.has(field) || isTechnicalReferenceFact(field)
    || (field === 'Is Two Handed' && equipmentType && !isWeapon(equipmentType) && value.state === 'known' && value.value === false)
  const decoded = ability?.rows.map(([field, value]) => [field, { state: 'known', value }] as const) ?? []
  const gameplay = [...decoded, ...facts.filter(fact => !technicalField(fact))]
  const technical = facts.filter(technicalField)
  return <div className="stack definition-detail-sections">
    {gameplay.length > 0 && <DefinitionFactsPanel {...props} facts={gameplay} label={ability ? 'Ability details' : undefined} readableBooleans verifiedNativeFacts={verifiedNativeFacts}/>}
    {/* Selection costs and restrictions are gameplay information even when their values are unknown */}
    <DefinitionPlanningPanel requirementsInSummary={requirementsInSummary} definition={definition} verifiedNativeFacts={planningFacts}/>
    {technical.length > 0 && <details className="reference-technical">
      <summary><Icon name="chevron-down"/>Technical details</summary>
      <DefinitionFactsPanel {...props} embedded facts={technical} label="Technical facts" verifiedNativeFacts={verifiedNativeFacts}/>
    </details>}
  </div>
}
