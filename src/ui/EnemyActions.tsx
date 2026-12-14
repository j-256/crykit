import type { ReactNode } from 'react'
import type { EnemyActionGroup } from '../catalog/native-enemy-actions'
import type { EnemyRule } from '../domain/enemy-conditions'

function ActionRule({ rule, root = false, shared = false }: { rule: EnemyRule; root?: boolean; shared?: boolean }) {
  if (rule.kind === 'unknown') return <span className="enemy-unresolved">Conditions unverified. Open Sources for action data.</span>
  if (rule.kind === 'test') return <span>{rule.text}</span>
  if (rule.kind === 'wait') {
    const wait = `${rule.turns} regular turn${rule.turns === 1 ? '' : 's'}`
    return <span>{shared ? `After using one move, the monster skips it for the next ${wait}.` : `Waits ${wait} between uses`}</span>
  }
  if (rule.kind === 'uses') return <ol className="enemy-use-steps" aria-label="Requirements by use">{rule.steps.map(({ hp, defeated }, index) =>
    <li key={index}><strong>Use {index + 1}</strong> <span>Own HP ≤ {hp}%</span> <span><small>or</small> {defeated}+ {defeated === 1 ? 'ally' : 'allies'} down</span></li>
  )}</ol>
  if (!rule.rules.length) return <>No additional conditions</>
  if (rule.rules.length === 1) return <ActionRule rule={rule.rules[0]} shared={shared}/>
  if (root && rule.kind === 'all' && rule.rules.length === 2 && rule.rules[1].kind === 'uses') {
    return <>{rule.rules.map((child, index) => <ActionRule key={index} rule={child}/>)}</>
  }
  return <div className="enemy-condition-group">
    {(!root || rule.kind === 'any') && <strong>{rule.kind === 'any' ? 'Any of these' : 'All of these'}</strong>}
    <ul>{rule.rules.map((child, index) => <li key={index}><ActionRule rule={child} shared={shared}/></li>)}</ul>
  </div>
}

const CHOICE_LABELS = ['First choice', 'Second choice', 'Third choice', 'Fourth choice', 'Fifth choice', 'Sixth choice', 'Seventh choice']

function unconditional(group: EnemyActionGroup) {
  return group.rule.kind === 'all' && !group.rule.rules.length
}

export function EnemyActions({ groups, actionLink }: { groups?: readonly EnemyActionGroup[]; actionLink: (index: number) => ReactNode }) {
  if (!groups) return <p>Action data is unresolved.</p>
  if (!groups.length) return <p>None listed in this record.</p>
  const available = groups.filter(group => !group.unavailable)
  // Groups arrive in descending priority. The raw values can skip numbers and tie across
  // different rules, so assign one choice per distinct priority that can occur in this fight
  const priorities = new Map<number | undefined, { choice: string; count: number; weights: Set<number | undefined> }>()
  for (const group of available) {
    const peers = priorities.get(group.priority) ?? {
      choice: CHOICE_LABELS[priorities.size] ?? `Choice ${priorities.size + 1}`,
      count: 0, weights: new Set<number | undefined>(),
    }
    peers.count++
    peers.weights.add(group.weight)
    priorities.set(group.priority, peers)
  }
  const verified = available.every(group => group.rule.kind !== 'unknown')
  const ranked = verified && priorities.size > 1
  const weighted = [...priorities.values()].some(peers => peers.weights.size > 1)
  return <div className="enemy-actions">
    {ranked && available.length > 3 && <p className="enemy-section__note">The monster moves to the next choice only if none of the earlier moves are usable.</p>}
    {verified && weighted && <p className="enemy-section__note">For tied moves, twice the weight means twice the chance when both are usable.</p>}
    {groups.map(group => {
      const peers = priorities.get(group.priority)
      const fallback = ranked && group === available.at(-1) && peers?.count === 1 && unconditional(group)
      const equal = verified && peers?.weights.size === 1 && group.weight !== undefined
      const priority = group.unavailable ? 'Unavailable in this fight' : group.priority === undefined ? 'Priority unknown'
        : !verified ? `Priority ${group.priority}` : !ranked ? undefined : fallback ? 'Fallback' : peers?.choice
      const odds = group.unavailable || (peers?.count === 1 && group.indices.length === 1) ? undefined
        : equal ? 'Equal chance' : `Weight ${group.weight ?? 'unknown'}`
      return <article className="enemy-action-group" key={group.indices[0]}>
        <div className="enemy-action__header">
          <h4>{group.indices.map(index => <span className="enemy-action" key={index}>{actionLink(index)}</span>)}{group.target && <span className="enemy-action__target">on {group.target}</span>}</h4>
          {(priority || odds) && <span className="enemy-action__rank" data-blocked={group.unavailable ? true : undefined}>{[priority, odds].filter(Boolean).join(' · ')}</span>}
        </div>
        <div className="enemy-action__conditions">
          {group.unavailable ?? (fallback ? 'Used when no higher-priority move is available.' : <>{group.effect && <>{group.effect} </>}<ActionRule root rule={group.rule} shared={group.indices.length > 1}/></>)}
        </div>
      </article>
    })}
  </div>
}
