import { useId, type ReactElement } from 'react'
import { nativeDescription, playerDescriptionLines } from '../catalog/native-description'
import { classTreeSkill } from '../catalog/class-learn-tree'
import { learningCost } from '../domain/ability-estimates'
import { definitionIconKey } from '../catalog/menu-icons'
import { CLASS_FIELDS, CRYSTAL_EDIT_FIELDS, exportedTree, LEARN_NODE_TYPES, type ExportedTreeNode } from '../domain/crystal-edit'
import { learnTreeGraph, treePositionKey, type TreePosition } from '../domain/learn-tree'
import type { CatalogEntity, CatalogSnapshot, PersonalDefinition } from '../domain/types'
import { AppliedStatusEffect } from './AppliedStatusEffect'
import { AbilityPreview, AbilityPreviewGroup } from './AbilityPreview'
import { GameIcon } from './GameIcon'
import { SourceReferences } from './KnowledgeValue'
import { Sources } from './Sources'
import { formatAppRoute } from './navigation'
import { externalSources } from './source-display'

const TREE_LAYOUT = Object.freeze({ columnWidth: 100, rowHeight: 120, nodeHeight: 80, minColumnWidth: 84, maxColumnWidth: 150 })
const point = (position: TreePosition) => ({ x: (position.column + .5) * TREE_LAYOUT.columnWidth, y: position.row * TREE_LAYOUT.rowHeight + TREE_LAYOUT.nodeHeight / 2 })

function connectorPath(from: ExportedTreeNode, to: ExportedTreeNode): string {
  const start = point(from)
  const end = point(to)
  return `M ${start.x} ${start.y + (from.nodeType === LEARN_NODE_TYPES.gate ? 0 : TREE_LAYOUT.nodeHeight / 2)} L ${end.x} ${end.y - (to.nodeType === LEARN_NODE_TYPES.gate ? 0 : TREE_LAYOUT.nodeHeight / 2)}`
}

function previewLines(definition: CatalogEntity, catalog: CatalogSnapshot): readonly (string | ReactElement)[] {
  const native = nativeDescription(definition)
  if (native?.statusLines) return native.statusLines.map(line => typeof line === 'string' ? line : <AppliedStatusEffect application={line} catalog={catalog} entity={definition}/>)
  // A generated database inventory is not an effect. Only fall back to authored text for other sources
  if (native) return native.lines.length ? playerDescriptionLines(native) : ['Effect unavailable.']
  const field = definition.fields.Description
  const text = field?.state === 'known' && typeof field.value === 'string' ? field.value : definition.rawDescription
  return text?.trim() ? text.trim().split(/\r?\n/).filter(Boolean) : ['Effect unavailable.']
}

export function ClassLearnTree({ entity, catalog, sourceEntity, initiallyOpen }: { initiallyOpen?: boolean; entity: CatalogEntity | PersonalDefinition; catalog?: CatalogSnapshot; sourceEntity?: CatalogEntity }) {
  const arrowId = useId().replace(/:/g, '')
  const tree = exportedTree(entity)
  const graph = learnTreeGraph(tree)
  const columns = Math.max(1, ...tree.map(node => node.column + 1))
  const rows = Math.max(1, ...tree.map(node => node.row + 1))
  const width = columns * TREE_LAYOUT.columnWidth
  const height = (rows - 1) * TREE_LAYOUT.rowHeight + TREE_LAYOUT.nodeHeight
  const skills = new Map(graph.nodes.map(node => [treePositionKey(node), classTreeSkill(entity, node, catalog, sourceEntity)]))
  const unresolved = new Set(graph.unresolved.map(treePositionKey))
  const treeField = entity.fields[CLASS_FIELDS.tree] ?? entity.fields[CRYSTAL_EDIT_FIELDS.tree]
  const recordedSources = treeField?.state === 'known' ? treeField.sources ?? [] : []
  const sources = unresolved.size > 0 || [...skills.values()].some(skill => !skill.definition) ? recordedSources : externalSources(recordedSources)
  const help = <p className="learn-tree-help">Learn every linked prerequisite to unlock a skill. LP is the learning cost. Select a skill for details.</p>
  if (!graph.nodes.length) return null
  return <details open={initiallyOpen} className="class-learn-tree"><summary>Learn tree</summary>
    {sources.length > 0 ? <Sources anchor={help} label={`Sources for ${entity.name} learning`}><SourceReferences includeGameExports sources={sources}/></Sources> : help}
    <div aria-label="Scrollable learn tree" className="learn-tree-scroll" role="group" tabIndex={0}>
      <div className="learn-tree" style={{ height, minWidth: columns * TREE_LAYOUT.minColumnWidth, maxWidth: columns * TREE_LAYOUT.maxColumnWidth }}>
        <svg aria-hidden="true" className="learn-tree__connectors" height={height} preserveAspectRatio="none" viewBox={`0 0 ${width} ${height}`} width="100%">
          <defs><marker id={arrowId} markerHeight="8" markerWidth="8" orient="auto" refX="7" refY="4"><path d="M 1 1 L 7 4 L 1 7" fill="none" stroke="currentColor" strokeWidth="1.5"/></marker></defs>
          {graph.connectors.map((edge, index) => <path d={connectorPath(edge.from, edge.to)} data-from={treePositionKey(edge.from)} data-to={treePositionKey(edge.to)} key={index} markerEnd={edge.to.nodeType === LEARN_NODE_TYPES.gate ? undefined : `url(#${arrowId})`}/>)}
        </svg>
        <AbilityPreviewGroup><ol aria-label="Learn tree skills" className="learn-tree__nodes">
          {graph.nodes.map(node => {
            const key = treePositionKey(node)
            const skill = skills.get(key)!
            const prerequisiteNames = [...new Set(graph.edges.filter(edge => treePositionKey(edge.to) === key).map(edge => skills.get(treePositionKey(edge.from))!.name))]
            const requirement = [...(prerequisiteNames.length ? [`Requires all: ${prerequisiteNames.join(' and ')}`] : []), ...(unresolved.has(key) ? ['Prerequisite unknown'] : [])].join('. ')
            const cost = skill.monsterLearned ? 'Monster learning' : skill.jp === undefined ? 'LP unknown' : `${learningCost(skill.jp)?.displayedLp ?? 'Unknown'} LP`
            const iconKey = skill.definition ? definitionIconKey(skill.definition) : skill.kind === 'passive' || skill.kind === 'innate' ? 'skill:passive' : undefined
            const contents = <><span className="learn-tree__type"><GameIcon iconKey={iconKey} placeholderKind={skill.kind} size={16}/><small>{skill.kind === 'monsterMagic' ? 'Monster magic' : skill.kind}</small></span><strong>{skill.name}</strong><span className="learn-tree__cost">{cost}</span></>
            const descriptionId = `${arrowId}-${key}`
            const definition = skill.definition
            return <li className={`learn-tree__node learn-tree__node--${skill.kind}${definition ? '' : ' learn-tree__node--unresolved'}`} data-position={key} key={key} style={{ left: `${node.column / columns * 100}%`, top: node.row * TREE_LAYOUT.rowHeight, width: `${100 / columns}%`, height: TREE_LAYOUT.nodeHeight }}>
              {definition && catalog ? <AbilityPreview name={skill.name} lines={previewLines(definition, catalog)} requirement={requirement} href={formatAppRoute({ page: { page: 'reference', view: 'detail', ref: { kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: definition.id } }, overlays: [], query: {} }, () => definition.name)}>{contents}</AbilityPreview> : <div aria-describedby={requirement ? descriptionId : undefined} className="learn-tree__skill" title={requirement || undefined}>{contents}</div>}
              {!definition && requirement && <span className="learn-tree__requirement" id={descriptionId}>{requirement}</span>}
            </li>
          })}
        </ol></AbilityPreviewGroup>
      </div>
    </div>
    {unresolved.size > 0 && <p className="learn-tree-warning">Some prerequisite cells are missing or unrecognized. Their connections remain unknown.</p>}
  </details>
}
