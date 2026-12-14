import { nativeCatalogTarget, nativeDisplayName, nativeIdentity, nativeRecord } from '../domain/native-game'
import type { CatalogEntity, CatalogSnapshot } from '../domain/types'
import { matchesBundledRecord } from './bundled'

// Pin interpretations of battle rules to the inspected PC 1.7.1.3 extraction, including mode patches
const NATIVE_DIGEST = 'f7cefc736d978e2b84723b906e501ba69ebf94ce4d6d3f63473e1dd685919f25'

export function reviewedEnemy(catalog: CatalogSnapshot, entity: CatalogEntity): boolean {
  return entity.kind === 'monster' && nativeRecord(catalog.legacy) && catalog.legacy.sourceContentDigest === NATIVE_DIGEST && matchesBundledRecord(catalog, entity)
}

// Castle event 2959 selects troop 321 only on accepting the reveal prompt for item 191
// Declining and arriving without the item both select troop 285. Each slot has its own monster ID
const FINAL_BATTLE = { label: 'Final battle', link: 'View standard fight', instruction: 'Decline to reveal the Proof of Merit or arrive without it.', members: [259, 260, 261, 262] }
const PROOF_BATTLE = { label: 'Proof of Merit', link: 'View Proof of Merit fight', instruction: 'Choose to reveal it when prompted.', members: [305, 306, 307, 308] }

export function enemyEncounter(catalog: CatalogSnapshot, entity: CatalogEntity) {
  if (entity.kind !== 'monster') return
  const identity = nativeIdentity(entity)
  if (identity?.database !== 'monster') return
  const battle = [FINAL_BATTLE, PROOF_BATTLE].find(entry => entry.members.includes(identity.databaseId))
  if (!battle || !reviewedEnemy(catalog, entity)) return
  const other = battle === FINAL_BATTLE ? PROOF_BATTLE : FINAL_BATTLE
  const target = nativeCatalogTarget(catalog, 'monster', other.members[battle.members.indexOf(identity.databaseId)], identity.mode)
  const counterpart = target && reviewedEnemy(catalog, target) ? { link: other.link, id: target.id } : undefined
  return {
    label: battle.label, title: `${nativeDisplayName(entity)} · ${battle.label}`, members: battle.members,
    location: 'The New World (Castle)', instruction: battle.instruction, counterpart,
  }
}
