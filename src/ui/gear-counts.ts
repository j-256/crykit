import { requirePlaythrough } from '../domain/core'
import type { GearShop } from '../domain/gear-shopping'
import { stockTarget, type ItemCount, type StockTarget } from '../domain/item-stock'
import type { CatalogSnapshot, GearItem, LocalData } from '../domain/types'
import { gearItemDetails, type gearMemberLabel, usesOtherVersion } from './gear-presentation'

export function gearCountList(localData: LocalData, catalogs: readonly CatalogSnapshot[], selection: readonly GearItem[] | GearShop,
  memberName: ReturnType<typeof gearMemberLabel>, parent: string, label: string, partial: boolean) {
  // Freeze the targets at the click. A pending write or an optimistic update
  // can change the visible rows while the sheet or its lazy module opens
  const shop = 'orders' in selection ? selection : undefined
  const entries = 'orders' in selection ? selection.orders : selection.map(item => ({ item }))
  const rows = entries.map(entry => {
    const { item } = entry
    const { chooseSource, sources, editable } = gearItemDetails(localData, catalogs, item, memberName)
    const target = !chooseSource && editable ? stockTarget(localData, catalogs, editable.ref) : undefined
    const ref = editable?.ref ?? item.ref
    const names = sources.map(source => source.entity?.kind === 'item' ? source.entity.name : 'Item unavailable')
    const uses = sources.flatMap(source => source.uses.map(use => use.label))
    const otherVersion = target?.position && usesOtherVersion(item, target.position.ref)
    return {
      ref, target, name: [...new Set(names)].join(' / '), uses: uses.join(', '), required: item.required,
      order: 'offer' in entry ? entry : undefined,
      hint: chooseSource ? 'Use Record stock to choose a version first.' : !target ? 'Item definition unavailable.'
        : otherVersion ? 'Keeps the version saved in Inventory.' : undefined,
    }
  })
  return { workspace: localData.id, playthrough: requirePlaythrough(localData).id, parent, label, rows, partial, shop }
}

export function reviewGearCount(target: StockTarget | undefined, input: string): { error?: string; change?: ItemCount } {
  if (!target || !input) return {}
  // Number alone accepts exponents, signs and whitespace. Only a typed whole
  // number can turn unknown ownership into a confirmed count, including zero
  const count = Number(input)
  if (!/^[0-9]+$/.test(input)) return { error: 'Enter a whole number using digits only.' }
  if (!Number.isSafeInteger(count)) return { error: 'This number is too large to save exactly.' }
  const position = target.position
  if (position && position.protectedQuantity > count) return { error: 'Below the protected count. Use Edit stock to change the reserve.' }
  if (position?.quantity.kind === 'exact' && position.quantity.value === count) return {}
  return { change: { target, count } }
}
