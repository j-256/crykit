import { jsonRecord } from '../domain/crystal-edit'
import { MOD_ARTWORK_FAMILIES } from '../domain/mod-artwork'
import type { JsonValue } from '../domain/types'
import { normalizeProjectPath } from './project-path'

const TEXTURE_DIRECTORIES = new Set(['Actor', 'Animation', 'Equipment', 'Icon', 'Member', 'Monster'])

const JOB_TEXTURE_FIELDS = ['ActorTexturePathM', 'ActorTexturePathF', 'MemberTexturePathM', 'MemberTexturePathF', 'MemberTexturePathMAlt', 'MemberTexturePathFAlt', 'IconTexturePath']

export function companionTexture(relativePath: string) {
  const parts = normalizeProjectPath(relativePath).split('/')
  const filename = parts.pop()!
  const directory = parts.pop()
  if (!directory || !parts.length || !TEXTURE_DIRECTORIES.has(directory) || !/^.+\.(?:png|jpe?g)$/i.test(filename)) return undefined
  // The game addresses images by directory and stem, independently of file extension
  const stem = filename.slice(0, filename.lastIndexOf('.'))
  return { root: parts.join('/'), key: directory + '/' + stem }
}

export function textureReferences(root: Record<string, JsonValue>): ReadonlyMap<string, readonly string[]> {
  const index = new Map<string, string[]>()
  function add(value: unknown, pointer: string) {
    if (typeof value !== 'string' || !value) return
    const key = value.normalize('NFC')
    const locations = index.get(key)
    if (locations) locations.push(pointer)
    else index.set(key, [pointer])
  }
  function records(value: unknown, visit: (record: Record<string, JsonValue>, i: number) => void) {
    if (Array.isArray(value)) value.forEach((entry, i) => { if (jsonRecord(entry)) visit(entry, i) })
  }
  for (const family of MOD_ARTWORK_FAMILIES) {
    const fields = family === 'Jobs' ? JOB_TEXTURE_FIELDS : family === 'Monsters' ? ['TexturePath', 'TexturePathAlt'] : ['TexturePath']
    records(root[family], (record, i) => {
      for (const field of fields) add(record[field], '/' + [family, i, field].join('/'))
    })
  }
  records(root.Entities, (record, i) => {
    if (jsonRecord(record.NpcData)) records(record.NpcData.Outfits, (outfit, j) => add(outfit.TextureKey, `/Entities/${i}/NpcData/Outfits/${j}/TextureKey`))
  })
  if (jsonRecord(root.System)) records(root.System.MainNpcs, (npc, i) => add(npc.TextureKey, `/System/MainNpcs/${i}/TextureKey`))
  records(root.Animations, (record, i) => records(record.Images, (image, j) => add(image.Path, `/Animations/${i}/Images/${j}/Path`)))
  return index
}
