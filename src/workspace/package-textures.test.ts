import { expect, it } from 'vitest'
import { textureReferences } from './package-textures'

it('indexes exact JSON locations for display, battle, NPC and animation textures', () => {
  const index = textureReferences({
    Jobs: [{ ActorTexturePathF: 'Actor/Job', MemberTexturePathM: 'Member/Job', MemberTexturePathFAlt: 'Member/Job' }],
    Entities: [{ NpcData: { Outfits: [{ TextureKey: 'Actor/Npc' }] } }],
    System: { MainNpcs: [{ TextureKey: 'Actor/Npc' }] },
    Animations: [{ Images: [{ Path: 'Animation/Bolt' }, { Path: 'Animation/Bolt' }] }],
    Monsters: [{ TexturePath: 'Monster/Slime', TexturePathAlt: 'Monster/Shadow' }],
    Comments: 'Animation/Unused',
  })
  expect(index.get('Actor/Job')).toEqual(['/Jobs/0/ActorTexturePathF'])
  expect(index.get('Member/Job')).toEqual(['/Jobs/0/MemberTexturePathM', '/Jobs/0/MemberTexturePathFAlt'])
  expect(index.get('Actor/Npc')).toEqual(['/Entities/0/NpcData/Outfits/0/TextureKey', '/System/MainNpcs/0/TextureKey'])
  expect(index.get('Animation/Bolt')).toEqual(['/Animations/0/Images/0/Path', '/Animations/0/Images/1/Path'])
  expect(index.get('Monster/Shadow')).toEqual(['/Monsters/0/TexturePathAlt'])
  expect(index.has('Animation/Unused')).toBe(false)
})

it('matches a decomposed source key against the normalized companion path', () => {
  const index = textureReferences({ Jobs: [{ ActorTexturePathM: 'Actor/Cafe\u0301' }] })
  expect(index.get('Actor/Caf\u00e9')).toEqual(['/Jobs/0/ActorTexturePathM'])
})
