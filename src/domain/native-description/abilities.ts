import { LEVEL_REQUIRED_TAG } from '../level-requirements.ts'
import travel from './travel.json' with { type: 'json' }
import { nativeRecord, type NativeRecord } from '../native-game'
import type { NativeDescriptionContext } from './context.ts'
import { PERCENT, ATTRIBUTES } from './model.ts'
import { nativeDescriptionRecord } from './records.ts'
import { formatNativeTemplate } from './templates.ts'
import { abilityIcon } from './ability-icon.ts'
import { abilityPowerExpression } from './power.ts'
import { statusApplication } from './statuses.ts'

const INSTRUMENT_SALMON_MOUNT = 2
const MATCH_ATTRIBUTE = 'Match'
const COMPLEX_ABILITY_TAGS = new Set(['ThreatGainFlat', 'DamagePerTargetDebuff', 'DamagePerSelfBuff', 'ConsumeComboTokens', 'ThreatGainMult', 'StatusRequiredTarget', 'StatusRequiredUser', 'StatusRestrictedTarget', 'StatusRestrictedUser', 'DamageReturnRateOverflow_100', 'DamageReturnRateOnKill_100', 'DamageReturnRateNoOverflow_100', 'RandomStatusUser', 'RandomStatusTarget', 'RemoveAllStatusCategory', 'RemoveOneFromStatusCategory', 'CopyAllStatusCategoryToSelf', 'DamageRateVsStatus', 'AddSpecificStatusCountTarget', 'AddSpecificStatusCountUser', 'AddToSpecificStatusCountTarget', 'AddToSpecificStatusCountUser', 'HealingRateVsStatus', 'BottomThreatDamageMult', 'NotBottomThreatDamageMult', 'SetSubJob', 'Teleport', 'SetMountType', 'SetMountToMyQuintar', 'ServiceShortcut', 'ChangeMonster', 'GetLevel'])

export function describeAbility(context: NativeDescriptionContext, record: NativeRecord, isItem: boolean) {
  const { snapshot, mode, vocabulary, general, sourceText, enumName, join, vocab, listName, name, child, add, unresolved } = context
    const effects: string[] = []
    const addEffect = (text: string | undefined, reason?: string) => {
      add(text, reason)
      if (text?.trim()) effects.push(text.trim())
    }
    const modifiers = Array.isArray(record.AbilityMods) ? record.AbilityMods.filter(nativeRecord) : []
    if (!Array.isArray(record.AbilityMods) || modifiers.length !== record.AbilityMods.length) unresolved.push('Invalid ability modifiers')
    const hasTag = (tag: string) => modifiers.some(modifier => enumName('SangAbilityModTag', modifier.Tag) === tag)
    const target = enumName('SangAbilityTarget', record.Target)
    const scope = enumName('SangAbilityScope', record.Scope)
    const attribute = enumName('SangAbilityAttribute', record.Attribute)
    const hasStance = ['TargetStatuses', 'UserStatuses'].some(key => Array.isArray(record[key]) && record[key].some(setter => nativeRecord(setter) && typeof setter.StatusID === 'number' && enumName('SangStatusCategory', nativeDescriptionRecord(snapshot, 'status', setter.StatusID, mode)?.Category) === 'Stance'))
    if (record.HideScopeFromDescription !== true) {
      let scopeText: string | undefined
      if (hasTag('Escape')) scopeText = vocab(record.IsPAbil ? 'WinAbilityMod_WeaponSkill' : record.IsMAbil ? 'WinAbilityMod_Magic' : 'WinAbilityMod_Ability')
      else if (target === 'SelfOnly' && hasStance) scopeText = join(vocab('WinAbilityMod_StanceChange'), record.IsMAbil ? vocab('WinAbilityMod_magic_Brc') : '')
      else {
        let scopeKey: string | undefined
        if (target === 'SelfOnly' || target === 'DeadSelfOnly') scopeKey = 'SelfOnly'
        else if (scope === 'Everything') scopeKey = 'EverythingTargeted'
        else if ((scope === 'Single' || scope === 'Multiple') && target) scopeKey = `${scope === 'Single' ? 'Single' : 'Multi'}${record.ScopeLocked ? target === 'Enemy' ? 'Enemy' : 'Ally' : 'Target'}`
        if (scopeKey) scopeText = vocab(`WinAbilityMod_${scopeKey}`)
        if (record.IsBasic) scopeText = join(scopeText, vocab(record.IsMAbil ? 'WinAbilityMod_basicMagic' : 'WinAbilityMod_basicAttack'))
        else if (record.IsPAbil) {
          if (Array.isArray(record.EnabledWeaponTypes) && record.EnabledWeaponTypes.length === 0 && record.EnabledUnarmed === false) {
            scopeText = join(scopeText, vocab('WinAbilityMod_weapon'), vocab('WinAbilityMod_skill'))
          } else unresolved.push('Weapon type scope details')
        } else if (record.IsMAbil) scopeText = join(scopeText, vocab('WinAbilityMod_magic'))
        else if (hasStance) scopeText = join(scopeText, vocab('WinAbilityMod_stanceChange'))
        else if (!isItem) scopeText = join(scopeText, vocab('WinAbilityMod_ability'))
      }
      add(scopeText === undefined ? undefined : `${scopeText}.`, 'Ability scope')
      if (hasStance) add(vocab(typeof record.CTCost === 'number' && record.CTCost > 0 ? 'WinAbilityMod_DoesNotUseTurn_Charges' : 'WinAbilityMod_DoesNotUseTurn'), 'Stance turn cost')
      if (target === 'OtherOnly' || target === 'DeadOrAlive') add(vocab(`WinAbilityMod_${target}`), 'Ability target restriction')
    }
    const costs = ['HP', 'MP', 'AP', 'CT', 'CD'].flatMap(key => {
      const value = record[`${key}Cost`]
      return typeof value === 'number' && value > 0 ? [`${value}${key === 'HP' ? '%' : ''} ${key}`] : []
    })
    if (costs.length) add(`Cost: ${costs.join(', ')}.`)
    const powerFields = ['BasePower', 'BasePAtkRate', 'ScalingPower', 'ScalingPAtkRate']
    const hasFormulaPower = powerFields.some(key => typeof record[key] === 'number' && record[key] !== 0)
    // Fixed power is only complete when every scaling and defense input is explicitly null or zero
    const fixedPower = typeof record.BasePower === 'number' && Number.isSafeInteger(record.BasePower) && ['BasePAtkRate', 'ScalingPower', 'ScalingPAtkRate', 'StrRate', 'VitRate', 'DexRate', 'AgiRate', 'MndRate', 'SpiRate', 'SpdRate', 'LckRate', 'PDefRate', 'MDefRate'].every(key => record[key] === 0 || record[key] === null) && record.IsPAbil === false && record.IsMAbil === false && attribute !== undefined && Object.hasOwn(ATTRIBUTES, attribute)
    if (hasFormulaPower && !fixedPower) unresolved.push('Ability defense and scaling details')
    const heals = [record.BasePower, record.BasePAtkRate, record.ScalingPower, record.ScalingPAtkRate].some(value => typeof value === 'number' && value < 0)
      || modifiers.some(mod => /^DamageRate(User)?(Current|Missing|Max)_100$/.test(enumName('SangAbilityModTag', mod.Tag) ?? '') && typeof mod.Value1 === 'number' && mod.Value1 < 0)
    const transfer = heals && modifiers.some(mod => ['DamageReturnRateOverflow_100', 'DamageReturnRateNoOverflow_100'].includes(enumName('SangAbilityModTag', mod.Tag) ?? '') && mod.Value1 === record.Attribute && mod.Value2 === -PERCENT)
    const powerLabel = (heals: boolean) => {
      if (target === 'DeadAlly' || target === 'DeadSelfOnly') return vocab('WinAbilityMod_ReviveDead')
      if (heals && transfer) return vocab('WinAbilityMod_Transfer')
      return vocab(heals ? attribute === 'MP' ? 'WinAbilityMod_Restore' : attribute === 'AP' ? 'WinAbilityMod_Accumulate' : 'WinAbilityMod_Recovery' : 'WinAbilityMod_Damage')
    }
    const formula = record.HideDamageFromDescription === false && hasFormulaPower && !fixedPower ? abilityPowerExpression(record) : undefined
    const label = formula && attribute && Object.hasOwn(ATTRIBUTES, attribute) ? powerLabel(heals) : undefined
    const power = formula && label ? { label: attribute === 'HP' ? label : `${attribute} ${label}`, expression: formula.expression } : undefined
    // A transfer's power line describes both its amount and its return modifier
    const addPower = transfer ? addEffect : add
    if (power) addPower(`${power.label}: ${power.expression}`)
    else if (record.HideDamageFromDescription !== true && hasFormulaPower && !fixedPower) unresolved.push('Ability power formula')
    if (record.HideDamageFromDescription !== true && fixedPower && typeof record.BasePower === 'number' && record.BasePower !== 0) addPower(join(powerLabel(record.BasePower < 0), vocab('Colon_Sep'), Math.abs(record.BasePower), ' ', attribute && vocab(attribute)), 'Ability fixed power')
    // Rates apply to the target's defenses before later combat adjustments
    if (power && !heals && typeof record.PDefRate === 'number' && typeof record.MDefRate === 'number') {
      const physical = record.IsPAbil === true
      const magic = record.IsMAbil === true
      const defense = vocab('PDef')
      const resistance = vocab('MDef')
      const usual = physical ? defense : resistance
      const rate = physical ? record.PDefRate : record.MDefRate
      const otherRate = physical ? record.MDefRate : record.PDefRate
      if (record.PDefRate === 50 && record.MDefRate === 50) add(join(vocab('WinAbilityMod_AffectedByAvg_p1'), defense, vocab('WinAbilityMod_AffectedByAvg_p2'), resistance, vocab('WinAbilityMod_AffectedByAvg_p3')))
      else if (physical || magic) {
        if (otherRate === PERCENT && rate === 0) {
          const key = physical ? 'WinAbilityMod_AffectedByMDef' : 'WinAbilityMod_AffectedByPDef'
          add(join(vocab(`${key}_p1`), physical ? resistance : defense, vocab(`${key}_p2`)))
        } else if (otherRate === 0 && rate < PERCENT) add(join(vocab('WinAbilityMod_Ignores_p1'), rate === 0 ? '' : `${PERCENT - rate}% `, usual, vocab('WinAbilityMod_Ignores_p2')))
        else if (otherRate === 0 && rate > PERCENT) add(join(vocab('WinAbilityMod_WeakVs_p1'), usual, vocab('WinAbilityMod_WeakVs_p2')))
      }
    }
    for (const modifier of modifiers) {
      if (modifier.Tag === LEVEL_REQUIRED_TAG) {
        if (record.HideModsFromDescription !== true) addEffect(Number.isSafeInteger(modifier.Value1) ? `Requires level ${modifier.Value1}.` : undefined, 'Ability level requirement')
        continue
      }
      const tag = enumName('SangAbilityModTag', modifier.Tag)
      const value1 = modifier.Value1
      const value2 = modifier.Value2
      if (!tag || typeof value1 !== 'number' || typeof value2 !== 'number' || !Number.isSafeInteger(value1) || !Number.isSafeInteger(value2)) { unresolved.push('Unknown ability modifier'); continue }
      const percentage = /^DamageRate(User)?(Current|Missing|Max)_100$/.test(tag)
      // Damage visibility and modifier visibility are separate native controls; NeverMiss is exceptional
      if (percentage ? record.HideDamageFromDescription === true : tag !== 'NeverMiss' && record.HideModsFromDescription === true) continue
      const templates = vocabulary.AbilityModText
      const template = Array.isArray(templates) && typeof modifier.Tag === 'number' && typeof templates[modifier.Tag] === 'string' ? templates[modifier.Tag] as string : ''
      const format = (first = value1, second = value2, label?: string, attr?: string) => formatNativeTemplate(sourceText(template) ?? '', general, first, second, label, attr)
      let text: string | undefined
      if (percentage) {
        const sourceAttribute = enumName('SangAbilityAttribute', value2)
        const resolved = sourceAttribute === MATCH_ATTRIBUTE ? attribute : sourceAttribute
        const attr = resolved && ATTRIBUTES[resolved as keyof typeof ATTRIBUTES]
        if (attr) text = format(value1, 0, powerLabel(value1 < 0), vocab(attr))
      } else if (tag === 'RemoveOneFromStatusCategory' || tag === 'RemoveAllStatusCategory') {
        const category = enumName('SangStatusCategory', value1)
        if (category) text = format(value1, 0, vocab(category))
      } else if (tag === 'DamagePerSelfBuff' || tag === 'DamagePerTargetDebuff' || tag === 'ConsumeComboTokens') {
        // The bonus feeds both the base and the scaling term for each qualifying stack
        if (record.HideDamageFromDescription === true) continue
        const bonus = abilityPowerExpression({ ...record, BasePower: value2 === 1 ? value1 : 0, BasePAtkRate: value2 === 0 ? value1 : 0, ScalingPower: null, ScalingPAtkRate: null })
        if (bonus) text = join(format(), ' ', vocab('WinAbilityMod_Bonus'), ': ', bonus.expression)
      } else if (tag === 'DamageReturnRateOverflow_100' || tag === 'DamageReturnRateNoOverflow_100' || tag === 'DamageReturnRateOnKill_100') {
        const resource = enumName('SangAbilityAttribute', value1)
        if (transfer) continue
        if (resource && Object.hasOwn(ATTRIBUTES, resource)) {
          const kind = (heals ? -value2 : value2) < 0 ? 'ABSORB' : 'RECOIL'
          text = join(vocab(`${resource}_${kind}`), tag === 'DamageReturnRateOnKill_100' ? vocab('WinAbilityMod_OnKill') : '', vocab('Colon_Sep'), Math.abs(value2), vocab('Percent'))
        }
      } else if (tag === 'Teleport' || tag === 'SetMountType') {
        // These display names are projected separately from the immutable catalog snapshot
        const matches = snapshot.source.executable.sha256 === travel.executableSha256 && snapshot.source.files.some(file => file.path === 'Database/system.dat' && file.sha256 === travel.systemDataSha256)
        if (matches && tag === 'Teleport') {
          const destinations: Readonly<Record<string, string>> = travel.destinations
          if (destinations[value1]) text = format(value1, 0, destinations[value1])
        } else if (matches) {
          const mounts: Readonly<Record<string, string>> = travel.mountVocabulary
          const key = mounts[value1]
          const mount = key && vocab(key)
          if (mount) {
            const label = vocabulary.FixLowercaseProperNames ? mount[0]!.toLowerCase() + mount.slice(1) : mount
            text = join(vocab(/^[AEIOU]/.test(mount) ? 'WinAbilityMod_SetMountType_p1b' : 'WinAbilityMod_SetMountType_p1a'), label, vocab('WinAbilityMod_SetMountType_p2'))
            // CField.InitializePhysics gives the instrument mounts distinct swimming speeds
            if (text && value1 === INSTRUMENT_SALMON_MOUNT) text += ' Swims in water.'
            if (text && key === 'Mount_RoyalSalmon') text += ' Swims faster than a regular Salmon.'
          }
        }
      } else if (tag === 'ItemRequired' || tag === 'ConsumeItem') {
        const item = name('item', value1)
        text = join(tag === 'ConsumeItem' ? format(value1, Math.abs(value2), vocab(value2 < 0 ? 'FORMAT_P_Provides' : 'Consumes')) : format(value1, 0), ' ', item, (tag === 'ConsumeItem' ? Math.abs(value2) !== 1 : value2 > 1) ? ` x${Math.abs(value2)}` : '')
      } else if (tag === 'JobRequired' || tag === 'SubJobRequired') text = join(format(value1, 0), ' ', name('job', value1, tag === 'JobRequired' ? 'Name' : 'AbilitiesName'))
      else if (tag === 'ThreatGainMult') text = value1 === -PERCENT ? vocab('WinAbilityMod_GenNoThreat') : value1 === PERCENT ? vocab('WinAbilityMod_Gen2xThreat') : format(value1, 0)
      else if (!COMPLEX_ABILITY_TAGS.has(tag)) text = format()
      addEffect(text, `Ability modifier: ${tag}`)
    }
    if (record.IsBasic === true) addEffect(vocab('WinAbilityMod_AccumulatesAP'), 'Basic attack AP')
    for (const [key, label, offset] of [['BaseAcc', 'PAcc', PERCENT], ['BaseCritChance', 'PCritChance', 0], ['BaseCritDmg', 'PCritDmg', 0], ['BaseVar', 'PVarRate', 0]] as const) {
      const value = record[key]
      if (typeof value === 'number' && value !== 0) add(join(vocab(label), vocab('Colon_Sep'), record.IsPAbil && (key === 'BaseCritChance' || key === 'BaseCritDmg') && value >= 0 ? vocab('Plus') : '', value + offset, vocab('Percent')), `Ability ${key}`)
    }
    // The 1.7 vocabulary includes the leading separator; retained older snapshots omit it
    if (typeof record.Element === 'number') add(join(listName('ElementNames', record.Element), ' ', vocab('WinAbilityMod_Elemental')?.trimStart()), 'Ability element')
    if (record.IsPAbil === true || record.IsMAbil === true) unresolved.push('Ability combat details')
    if (record.HideStatusesFromDescription !== true) for (const key of ['TargetStatuses', 'UserStatuses']) {
      const statuses = record[key]
      if (!Array.isArray(statuses)) { unresolved.push('Invalid status applications'); continue }
      for (const setter of statuses) {
        if (!nativeRecord(setter)) { unresolved.push('Invalid status application'); continue }
        if (setter.Count === 0) continue
        const status = typeof setter.StatusID === 'number' ? nativeDescriptionRecord(snapshot, 'status', setter.StatusID, mode) : undefined
        if (!status || typeof setter.Chance !== 'number' || typeof setter.Count !== 'number' || !Number.isSafeInteger(setter.Chance) || !Number.isSafeInteger(setter.Count) || setter.Chance < 0 || setter.Chance > PERCENT) { unresolved.push('Status application'); continue }
        if (setter.Count < 0) addEffect(join(vocab(key === 'UserStatuses' ? 'DESC_STATUS_SELF_CLEAR_' : 'DESC_STATUS_REMOVE_'), typeof status.Name === 'string' ? status.Name : undefined, setter.Chance !== 0 && setter.Chance !== PERCENT ? ` (${setter.Chance}%)` : ''), 'Status removal')
        else {
          const debuff = enumName('SangStatusCategory', status.Category) === 'Debuff'
          const label = key === 'UserStatuses' ? debuff ? 'DESC_STATUS_SELF_INFLICT' : 'DESC_STATUS_SELF_APPLY' : debuff ? 'DESC_STATUS_INFLICT' : 'DESC_STATUS_APPLY'
          const application = statusApplication(context, status, setter.Count, setter.Chance, vocab(label))
          const details = child('status', setter.StatusID)?.lines ?? []
          if (application && typeof setter.StatusID === 'number') {
            context.lines.push({ ...application, statusId: setter.StatusID, effects: details })
            effects.push(application.text, ...details)
          } else {
            unresolved.push('Status application')
            for (const line of details) addEffect(line)
          }
        }
      }
    }
    const icon = !isItem && abilityIcon(context, record, modifiers, hasStance, heals)
    return { ...(icon && { abilityIcon: icon }), ...(power && { power }), ...(effects.length > 0 && { effectLines: [...new Set(effects)] }) }
}
