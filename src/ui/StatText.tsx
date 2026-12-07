import { statColorStyle } from './stat-colors'

// Only format stat-bearing labels and gameplay text. Keep source identifiers and user names literal
const STAT_TOKEN = /\b(HP cost|MP cost|AP cost|[Mm]ax\.? (?:HP|MP|AP)|HP|MP|AP|CT|CD|STR|VIT|DEX|AGI|MND|SPI|SPD|LUK|LCK|ATK|DEF|Strength|Vitality|Dexterity|Agility|Mind|Spirit|Speed|Luck|Attack|Defense)\b/g

export function StatText({ children, cost = false }: { children: string; cost?: boolean }) {
  return <>{children.split(STAT_TOKEN).map((part, index) => {
    if (index % 2 === 0) return part
    return <span key={index} style={statColorStyle(cost && part === 'HP' ? 'HP cost' : part)}>{part}</span>
  })}</>
}
