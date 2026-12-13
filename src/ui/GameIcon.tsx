import { useContext, useState } from 'react'
import { entityDefinitionKey } from '../domain/core'
import type { CatalogEntityKind, CatalogSnapshot, EntityRef, LocalData } from '../domain/types'
import { catalogArtwork, menuIcon, type MenuIcon } from '../catalog/sprites'
import { definitionIconKey } from '../catalog/menu-icons'
import { resolveDefinition } from '../domain/definitions'
import { ArtworkPlaceholder, CatalogArtwork } from './WikiSprite'
import { LocalArtworkContext } from './mods/PrivateArtwork'

const ICON_SIZE = 24
export { LocalArtworkContext } from './mods/PrivateArtwork'

function IconImage({ icon, iconKey, size = ICON_SIZE, placeholderKind = 'other' }: { icon: MenuIcon; iconKey: string; size?: number; placeholderKind?: CatalogEntityKind }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <ArtworkPlaceholder compact entity={{ kind: placeholderKind, name: icon.binding.name }}/>
  const region = icon.binding.region
  const width = region?.width ?? icon.asset.width
  const height = region?.height ?? icon.asset.height
  const scale = Math.min(size / width, size / height)
  return <span aria-hidden="true" className="game-icon" data-game-icon={iconKey}>
    <span className="game-icon__crop" style={{ width: width * scale, height: height * scale }}><img alt="" decoding="async" draggable={false} height={icon.asset.height * scale} onError={() => setFailed(true)} src={icon.url} style={{ left: -(region?.x ?? 0) * scale, top: -(region?.y ?? 0) * scale }} width={icon.asset.width * scale}/></span>
  </span>
}

export function GameIcon({ iconKey, placeholderKind, size }: { iconKey?: string; size?: number; placeholderKind?: CatalogEntityKind }) {
  const icon = iconKey ? menuIcon(iconKey) : undefined
  return icon && iconKey ? <IconImage icon={icon} iconKey={iconKey} size={size} key={`${iconKey}:${icon.asset.file}`} placeholderKind={placeholderKind}/> : null
}

function LocalDefinitionImage({ url }: { readonly url: string }) {
  const [failed, setFailed] = useState(false)
  return failed ? <ArtworkPlaceholder compact entity={{ kind: 'other', name: 'Local artwork unavailable' }}/> : <img alt="" className="game-icon" decoding="async" height={ICON_SIZE} onError={() => { if (url.startsWith('blob:')) URL.revokeObjectURL(url); setFailed(true) }} src={url} width={ICON_SIZE}/>
}

export function DefinitionArtwork({ localData, catalogs, value, compact = true }: { localData: LocalData; catalogs: readonly CatalogSnapshot[]; value?: EntityRef | null; compact?: boolean }) {
  const localArtwork = useContext(LocalArtworkContext)
  if (!value) return null
  const localImage = localArtwork[entityDefinitionKey(value)]
  if (localImage) return <LocalDefinitionImage key={localImage} url={localImage}/>
  const entity = resolveDefinition(localData, catalogs, value)
  if (!entity) return <ArtworkPlaceholder compact={compact} entity={{ kind: 'other', name: 'Unresolved definition' }}/>
  if (value.kind === 'catalog') {
    const artworkEntity = { ...entity, id: value.entityId }
    if (catalogArtwork(value.catalogId, artworkEntity) || entity.fields['Source mod project ID']) return <CatalogArtwork catalogId={value.catalogId} catalogRevisionId={value.catalogRevisionId} compact={compact} entity={artworkEntity}/>
  }
  const iconKey = definitionIconKey(entity)
  if (iconKey) return <GameIcon iconKey={iconKey} placeholderKind={entity.kind}/>
  return <ArtworkPlaceholder compact={compact} entity={entity}/>
}
