import { ABILITY_STAT_RATES } from '../catalog/native-ability-summary'
import { StatText } from './StatText'
import { nativeRecord } from '../domain/native-game'
import { FieldHelp } from './FieldHelp'
import { KnowledgeValue } from './KnowledgeValue'

const HELP: Readonly<Record<string, string>> = {
  'Base power': 'The starting power of the ability. Stats, defenses, and battle effects determine the final result.',
  'Scales with': 'These stats contribute to the ability\'s power before battle modifiers.',
  Cooldown: 'How many of the user\'s turns the ability takes to recharge after use. Battle effects can change the cooldown.',
  'Charge time': 'The delay between starting the ability and its effect. Higher charge time means a longer wait.',
  'Default target': 'The side selected when aiming the ability. Targeting can change when the scope is unlocked.',
  'Ability modifiers': 'Each row is a game effect. The tag identifies the effect and determines how to read its numbered values.',
  'Ability costs': 'The costs recorded for this ability before battle effects. A zero means there is no cost of that kind.',
  'Is Sight Learned': 'Whether the ability can be learned from a monster.',
  'Is PAbil': 'Whether the game treats the ability as a weapon skill.',
  'Is MAbil': 'Whether the game treats the ability as magic.',
  'PDef As PAtk': 'Whether physical defense replaces attack in the power formula.',
  'Scope Locked': 'Whether the game locks the ability to its usual target selection.',
  Element: 'The base element recorded on the ability. Equipment and battle effects can change its effective element.',
}

export function abilityFactHelp(field: string, scalingHelp?: string) {
  const text = field === 'Scales with' ? scalingHelp || HELP[field] : HELP[field]
  return text && <FieldHelp iconOnly label={field} text={<StatText>{text}</StatText>}/>
}

const INPUT_NAMES: Readonly<Record<string, string>> = {
  'Scaling PAtk Rate': 'Attack scaling rate', 'Base PAtk Rate': 'Base attack rate',
  'Base Acc': 'Base accuracy', 'Base Crit Chance': 'Base critical chance', 'Base Crit Dmg': 'Base critical damage',
  'Base Var': 'Base variance', 'PDef Rate': 'Defense rate', 'MDef Rate': 'Resistance rate',
  'Base Power': 'Base power', 'Scaling Power': 'Scaling power',
}
const INPUT_HELP: Readonly<Record<string, string>> = {
  'Scaling Power': 'Determines how strongly the ability scales with stats. An unset value uses base power.',
  'Scaling PAtk Rate': 'The percentage of attack included in the scaling calculation. An unset value uses the base attack rate.',
  'Base PAtk Rate': 'The percentage of attack added to base power.',
  'Base Power': HELP['Base power']!,
}

// These names and units apply only to the verified native group, never to arbitrary imported fields
function AbilityScalingInputs({ inputs }: { inputs: Readonly<Record<string, unknown>> }) {
  return <dl className="structured-value__record">{Object.entries(inputs).map(([field, value]) => {
    const stat = ABILITY_STAT_RATES[field.replace(' ', '') as keyof typeof ABILITY_STAT_RATES]
    const label = stat ? `${stat} scaling` : INPUT_NAMES[field] ?? field
    const explanation = stat ? `The percentage of ${stat} used to calculate power. At 0%, ${stat} contributes no power.` : INPUT_HELP[field]
    const percent = stat || field === 'Scaling PAtk Rate' || field === 'Base PAtk Rate'
    let display = value
    if (percent && typeof value === 'number') display = `${value}%`
    if (value === null && field === 'Scaling PAtk Rate') display = 'Uses base attack rate'
    if (value === null && field === 'Scaling Power') display = 'Uses base power'
    return <div key={field}><dt><span><StatText>{label}</StatText></span>{explanation && <FieldHelp iconOnly label={label} text={<><StatText>{explanation}</StatText> Game field: {field.replaceAll(' ', '')}.</>}/>}</dt><dd><KnowledgeValue value={{ state: 'known', value: display }}/></dd></div>
  })}</dl>
}

export function abilityFactValue(field: string, value: unknown) {
  if (field === 'Element' && value === null) return <span>No base element</span>
  if (field === 'Ability scaling inputs' && nativeRecord(value)) return <AbilityScalingInputs inputs={value}/>
}
