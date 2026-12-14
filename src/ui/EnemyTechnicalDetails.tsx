import { enemyModifiers } from '../catalog/native-enemy-modifiers'
import type { NativeFieldFact } from '../catalog/native-field-facts'
import { enemyDetailFacts } from '../domain/enemy-details'
import { gameFieldLabel } from '../domain/game-record-facts'
import type { EnemyDifficultyPreview } from '../domain/enemy-difficulty'
import { nativeRelationships, nativeSourceRecord } from '../domain/native-game'
import type { CatalogEntity, CatalogSnapshot, EntityRef, Knowledge, PersonalDefinition } from '../domain/types'
import { DefinitionFactsPanel, DefinitionPlanningPanel } from './DefinitionDetailSections'
import { DefinitionLink } from './NavigationLink'
import { StatText } from './StatText'

const SETUP_LABELS = {
  'Native category code': 'Monster type',
  'Has Shadow': 'Shadow',
  'Has Breathing': 'Breathing animation',
  'Automatic stat generation disabled': 'Automatic stats',
}
const APPEARANCE = new Map([['/PvpJobID', 'Class'], ['/PvpGenderID', 'Sprite'], ['/PvpWeaponID', 'Weapon']])

function setupValue(field: string, value: unknown) {
  // Format the display without changing the value used for source corroboration
  if (field === 'Automatic stat generation disabled' && typeof value === 'boolean') return value ? 'No' : 'Yes'
  if (field === 'Native category code' && typeof value === 'string') {
    const match = /^(\w+) \(code \d+\)$/.exec(value)
    if (match) return gameFieldLabel(match[1])
  }
}

interface EnemyTechnicalProps {
  readonly catalog: CatalogSnapshot
  readonly entity: CatalogEntity
  readonly personal?: PersonalDefinition | CatalogEntity
  readonly facts: readonly (readonly [string, Knowledge<unknown>])[]
  readonly verifiedNativeFacts?: readonly NativeFieldFact[]
  readonly mode?: string
  readonly preview?: EnemyDifficultyPreview
  readonly onOpenDefinition: (ref: EntityRef) => void
}

export function EnemyTechnicalDetails({ catalog, entity, personal, facts, verifiedNativeFacts, mode, preview, onOpenDefinition }: EnemyTechnicalProps) {
  const { setup, inputs } = enemyDetailFacts(entity, facts, preview)
  const modifiers = enemyModifiers(catalog, entity, mode)
  const hasModifiers = Boolean(modifiers?.effects.length || modifiers?.immunities.length)
  const definition = personal ?? entity
  const corroboration = personal ? undefined : { catalog, entity }
  const aliases = entity.aliases.filter(alias => alias !== entity.name)
  // The game stores placeholder character links even on ordinary monsters
  const playerStyle = nativeSourceRecord(entity)?.IsPvp === true
  const appearance = playerStyle ? nativeRelationships(catalog, entity, mode).filter(link => APPEARANCE.has(link.label)) : []
  const fields = setup.filter(([field]) => !(field === 'Stat modifiers' && modifiers))
  const planning = Boolean(definition.listedContributions && Object.keys(definition.listedContributions).length)
  const linkTo = (id: string, name: string) => <DefinitionLink className="enemy-definition-link" definitionRef={{ kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: id as CatalogEntity['id'] }} onOpenDefinition={onOpenDefinition}>{name}</DefinitionLink>
  if (!fields.length && !inputs.length && !aliases.length && !appearance.length && !hasModifiers && !planning) return null
  const sections = [hasModifiers && 'Modifiers', inputs.length && 'Base stats', (fields.length || appearance.length) && 'Setup'].filter(Boolean)
  return <details className="enemy-technical">
    <summary>Technical details {sections.length > 0 && <span>{sections.join(' · ')}</span>}</summary>
    <div className="stack">
      {hasModifiers && modifiers && <section aria-label="Stat modifiers" className="enemy-modifiers">
        {modifiers.immunities.length > 0 && <div className="enemy-immunities"><h4>Immune to</h4><ul>{modifiers.immunities.map(status => <li key={status.id}>{linkTo(status.id, status.name)}</li>)}</ul></div>}
        {modifiers.effects.length > 0 && <><h4>Effects</h4><ul>{modifiers.effects.map((text, index) => <li key={index}><StatText>{text}</StatText></li>)}</ul></>}
      </section>}
      {inputs.length > 0 && <section className="enemy-originals"><h4>Before difficulty adjustments</h4>
        <DefinitionFactsPanel embedded facts={inputs}/>
      </section>}
      {(fields.length > 0 || appearance.length > 0) && <section className="enemy-setup"><h4>Monster setup</h4>
        {appearance.length > 0 && <dl className="enemy-appearance">{appearance.map(link => <div key={link.label}><dt>{APPEARANCE.get(link.label)}</dt><dd>{link.targetId && link.name ? linkTo(link.targetId, link.name) : 'Unresolved'}</dd></div>)}</dl>}
        {fields.length > 0 && <DefinitionFactsPanel embedded readableBooleans label="Setup details" facts={fields} formatKnownValue={setupValue} corroboration={corroboration} fieldLabels={SETUP_LABELS} verifiedNativeFacts={verifiedNativeFacts}/>}
      </section>}
      {aliases.length > 0 && <p>Also known as {aliases.join(', ')}</p>}
      {planning && <DefinitionPlanningPanel definition={definition} verifiedNativeFacts={verifiedNativeFacts}/>}
    </div>
  </details>
}
