import { ABILITY_STAT_RATES } from '../domain/native-description/power'
import { StatText } from './StatText'
import { nativeRecord } from '../domain/native-game'
import { FieldHelp } from './FieldHelp'
import { KnowledgeValue } from './KnowledgeValue'

const HELP: Readonly<Record<string, string>> = {
  'Base power': 'Stat scaling is added to this amount before defenses and other battle effects apply.',
  Cooldown: "The cooldown counts down on the user's turns.",
  'Charge time': 'The effect resolves after the charge finishes. Other combatants can act during the wait.',
  Targets: 'How many combatants the ability normally targets. Battle effects can change single-target and multi-target abilities.',
  'Default target': 'The cursor starts on this side. You can switch between allies and enemies when aiming.',
  'Ability modifiers': 'The tag determines what Value1 and Value2 control. The same numbers can mean different things under different tags.',
  'Ability costs': 'HP costs use a percentage of maximum HP. Flat cost modifiers can add an MP or AP cost even when the base cost is zero.',
  'Ability scaling inputs': "A 50% rate uses half the stat before scaling power is applied. Each stat's contribution is calculated separately.",
  'Is Sight Learned': 'Whether the ability can be learned from a monster.',
  'Is PAbil': 'The game classifies this ability as a weapon skill when enabled.',
  'Is MAbil': 'The game classifies this ability as magic when enabled.',
  'PDef As PAtk': 'Uses Defense in place of Attack in the power formula.',
  'Scope Locked': 'Locks targeting to one side of the battle, either allies or enemies.',
  Element: 'Equipment and battle effects can change the element used when the ability hits.',
}

export function abilityFactHelp(field: string, scalingHelp?: string) {
  const text = field === 'Scales with' ? scalingHelp : HELP[field]
  return text && <FieldHelp iconOnly label={field} text={<StatText>{text}</StatText>}/>
}

const INPUT_NAMES: Readonly<Record<string, string>> = {
  'Scaling PAtk Rate': 'Attack scaling rate', 'Base PAtk Rate': 'Base attack rate',
  'Base Acc': 'Base accuracy', 'Base Crit Chance': 'Base critical chance', 'Base Crit Dmg': 'Base critical damage',
  'Base Var': 'Base variance', 'PDef Rate': 'Defense rate', 'MDef Rate': 'Resistance rate',
  'Base Power': 'Base power', 'Scaling Power': 'Scaling power',
}
const INPUT_HELP: Readonly<Record<string, string>> = {
  'Scaling Power': 'The fixed part of the multiplier applied to each weighted stat. If unset, the game uses base power.',
  'Scaling PAtk Rate': 'Adds a percentage of the attack input to scaling power before stat weights are applied.',
  'Base PAtk Rate': 'Adds this percentage of the attack input to base power before stat scaling.',
  'Base Power': HELP['Base power']!,
}

// These names and units apply only to the verified native group, never to arbitrary imported fields
function AbilityScalingInputs({ inputs }: { inputs: Readonly<Record<string, unknown>> }) {
  return <dl className="structured-value__record">{Object.entries(inputs).map(([field, value]) => {
    const stat = ABILITY_STAT_RATES[field.replace(' ', '') as keyof typeof ABILITY_STAT_RATES]
    const label = stat ? `${stat} scaling` : INPUT_NAMES[field] ?? field
    const explanation = INPUT_HELP[field]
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
