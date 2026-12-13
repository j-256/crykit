import { Select } from './Select'
import { moneyTextLabel } from '../domain/money'
import { MoneyText } from './MoneyText'
import { bundledCatalogForSnapshot } from '../catalog/bundled'
import { nativeDefinitionLabel, nativeDefinitionScope, nativeDisplayName, nativeIdentity } from '../domain/native-game'
import { referenceDescription } from '../catalog/native-description'
import { preferredDefinitionChoices } from './definition-preferences'
import { passivePointCost } from '../domain/mechanics-facts'
import { bundledModLabel } from '../domain/bundled-mods'
import { modListPriority } from '../domain/mods'
import { MOD_PROJECT_FIELD, type BundledLibraryMod } from '../domain/mod-library'
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type PropsWithChildren, type RefObject } from 'react'
import { starterEntitySourceLabel } from '../catalog/provenance'
import { definitionModAvailability, type DefinitionModAvailability } from '../catalog/mods'
import { entityDefinitionKey, isEditablePersonalDefinition, logicalEntityKey, preferredDefinitionRef, preferredPersonalDefinitions, selectedPlaythrough } from '../domain'
import type { CatalogEntity, CatalogEntityKind, CatalogRef, CatalogSnapshot, EntityRef, GameSetupRevision, JsonValue, Knowledge, PersonalDefinition, LocalData } from '../domain/types'
import { Badge, Button, Field, InlineNotice } from './components'
import { Icon } from './icons'
import { formatAppError } from './model'
import { parentRoute, routeWithOverlay, useNavigation, type DefinitionPickerOverlay } from './navigation'
import { Sheet } from './Sheet'
import { Dropdown } from './Dropdown'
import { DefinitionFactsEditor, DefinitionOverviewEditor } from './DefinitionEditorFields'
import { definitionDraftFields, draftFieldValue, fieldDraft, type DefinitionFieldDraft } from './definition-field-draft'
import { DefinitionDraftNotice, useDefinitionDraft } from './definition-draft'
import { DefinitionArtwork } from './GameIcon'
import { ModBadge } from './DefinitionModLabel'
import { MOD_CATALOG_SCHEMA, CRYSTAL_EDIT_CATALOG_SCHEMA, modCatalogTitle } from '../domain/mod-layers'
import { BUNDLED_MOD_LIBRARY } from '../catalog/mod-library-metadata'
import { bundledModSearchCatalogs } from '../catalog/mod-search'
import { isModSearchPreview, mergeModSearchCatalogs } from '../domain/mod-search'
import type { ImportPreview } from '../interchange/types'
import { isImmutableCatalogSnapshot } from '../interchange/native'

const DEFINITION_RESULT_PAGE_SIZE = 100
const defaultOptionLabel = (option: DefinitionOption) => option.name
const ALL_DEFINITION_KINDS: readonly CatalogEntityKind[] = ['item', 'class', 'ability', 'passive', 'innate', 'monsterMagic', 'monster', 'command', 'status', 'recipe', 'location', 'other']

type DefinitionRecord = CatalogEntity | PersonalDefinition
export interface DefinitionEditorDraft {
  readonly baseRef?: EntityRef
  readonly kind: CatalogEntityKind
  readonly name: string
  readonly aliases: readonly string[]
  readonly rawDescription?: string | null
  readonly fieldUpdates?: Readonly<Record<string, Knowledge<JsonValue> | null>>
}

export interface DefinitionOption {
  readonly key: string
  readonly ref: EntityRef
  readonly kind: CatalogEntityKind
  readonly name: string
  readonly aliases: readonly string[]
  readonly description?: string
  readonly category?: Knowledge<JsonValue>
  readonly ppCost?: Knowledge<number>
  readonly pickerSourceLabel?: string
  readonly sourceLabel: string
  readonly stockLabel: string
  readonly gameSetupStatus?: string
  readonly modAvailability?: DefinitionModAvailability
  readonly preferred: boolean
  readonly record: DefinitionRecord
}

export interface DefinitionLibraryValue {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly options: readonly DefinitionOption[]
  readonly availableOptions: readonly DefinitionOption[]
  readonly planningOptions: readonly DefinitionOption[]
  readonly availablePlanningOptions: readonly DefinitionOption[]
  readonly onSaveDefinition?: (draft: DefinitionEditorDraft) => Promise<EntityRef>
  readonly onImportMod?: (preview: ImportPreview) => Promise<void>
  readonly onLoadBundledMod?: (mod: BundledLibraryMod) => Promise<CatalogSnapshot>
  readonly onRequestBundledSearch: () => void
  readonly bundledSearchPending: boolean
  readonly bundledSearchError?: string
}

export const DefinitionLibraryContext = createContext<DefinitionLibraryValue | undefined>(undefined)

function categoryKnowledge(fields: Readonly<Record<string, Knowledge<JsonValue>>>): Knowledge<JsonValue> | undefined {
  const value = Object.entries(fields).find(([name]) => name.trim().toLocaleLowerCase() === 'category')?.[1]
  return value
}

function inventoryLabels(localData: LocalData): (ref: EntityRef) => string {
  // Resolve each recorded position once instead of rescanning stock for every catalog option
  // The domain key preserves personal lineage without merging unrelated same-name catalog records
  const groups = new Map<string, { confirmed: number; uncertain: boolean }>()
  for (const position of Object.values(selectedPlaythrough(localData)?.inventory ?? {})) {
    const key = logicalEntityKey(localData, position.ref)
    let group = groups.get(key)
    if (!group) { group = { confirmed: 0, uncertain: false }; groups.set(key, group) }
    if (position.possession === 'notOwned') continue
    if (position.possession === 'unknown' || position.quantity.kind === 'unknown') group.uncertain = true
    else group.confirmed += position.quantity.value
    if (position.quantity.kind === 'atLeast') group.uncertain = true
  }
  const labels = new Map([...groups].map(([key, { confirmed, uncertain }]) => [key,
    confirmed && uncertain ? `${confirmed}+ recorded owned; total uncertain`
      : confirmed ? `${confirmed} recorded owned`
        : uncertain ? 'Ownership or count uncertain' : 'Recorded not owned',
  ]))
  return ref => labels.get(logicalEntityKey(localData, ref)) ?? 'Stock unrecorded'
}

function catalogProvenance(catalogs: readonly CatalogSnapshot[], ref: EntityRef | undefined) {
  if (ref?.kind !== 'catalog') return undefined
  const entity = catalogs.find((catalog) => catalog.id === ref.catalogId && catalog.revisionId === ref.catalogRevisionId)?.entities[ref.entityId]
  return entity ? starterEntitySourceLabel(entity) : undefined
}

type CatalogDefinitionOption = Omit<DefinitionOption, 'ref' | 'record' | 'stockLabel' | 'gameSetupStatus' | 'modAvailability'> & { readonly ref: CatalogRef; readonly record: CatalogEntity }

// Owned view remounts can reuse presentation only after every nested input is immutable
// Shallow freezing is insufficient: mutable imported fields must still be reinterpreted
const immutableCatalogOptions = new WeakMap<CatalogSnapshot, readonly CatalogDefinitionOption[]>()
const deeplyImmutableInputs = new WeakSet<object>()
function recursivelyImmutable(value: unknown, visiting = new Set<object>()): boolean {
  if (!value || typeof value !== 'object') return true
  if (deeplyImmutableInputs.has(value)) return true
  if (!Object.isFrozen(value) || visiting.has(value)) return false
  visiting.add(value)
  const immutable = Object.values(value).every(child => recursivelyImmutable(child, visiting))
  visiting.delete(value)
  if (immutable) deeplyImmutableInputs.add(value)
  return immutable
}

function immutableCatalogInput(snapshot: CatalogSnapshot): boolean {
  // Admission already proved deep immutability for this exact object, including nested provenance
  // Other frozen inputs still need the recursive check; a frozen shell does not establish it
  return isImmutableCatalogSnapshot(snapshot) || recursivelyImmutable(snapshot)
}

function buildCatalogDefinitionOptions(catalogs: readonly CatalogSnapshot[]): readonly CatalogDefinitionOption[] {
  return catalogs.flatMap(snapshot => {
    const cached = immutableCatalogOptions.get(snapshot)
    if (cached) return cached
    const packaged = bundledCatalogForSnapshot(snapshot)
    const catalogTitle = modCatalogTitle(snapshot)
    // Untitled imports can fall back to a content digest. Keep the exact pin in sourceLabel
    const pickerCatalogTitle = catalogTitle === snapshot.id ? (packaged ? 'Bundled catalog' : 'Imported catalog') : catalogTitle
    const options = Object.values(snapshot.entities).map((entity): CatalogDefinitionOption => {
      const ref: CatalogRef = { kind: 'catalog', catalogId: snapshot.id, catalogRevisionId: snapshot.revisionId, entityId: entity.id }
      const provenance = nativeDefinitionLabel(entity) ?? bundledModLabel(entity) ?? (snapshot.schemaVersion === CRYSTAL_EDIT_CATALOG_SCHEMA ? catalogTitle : starterEntitySourceLabel(entity))
      const pickerSource = !provenance || provenance === snapshot.id ? pickerCatalogTitle : provenance
      const effectiveLayer = entity.fields['Effective mod layer']
      const layer = effectiveLayer?.state === 'known' && typeof effectiveLayer.value === 'string' ? effectiveLayer.value : undefined
      const layerLabel = layer ? `${layer} · effective definition · ` : ''
      const category = categoryKnowledge(entity.fields)
      return {
        key: entityDefinitionKey(ref), ref, kind: entity.kind, name: entity.name, aliases: entity.aliases,
        description: referenceDescription(entity),
        ...(category === undefined ? {} : { category }),
        ppCost: passivePointCost(entity),
        // The display name already identifies mode variants. Reserve exact catalog pins for source comparison
        pickerSourceLabel: layer ?? (packaged && nativeIdentity(entity) ? `Base game (${nativeDefinitionScope(entity)})` : pickerSource),
        sourceLabel: `${layerLabel}${provenance ? `${provenance} · ` : ''}${snapshot.id} · revision ${snapshot.revisionId}`,
        preferred: true, record: entity,
      }
    })
    if (immutableCatalogInput(snapshot)) immutableCatalogOptions.set(snapshot, options)
    return options
  })
}

function updateDefinitionOptions(localData: LocalData, catalogs: readonly CatalogSnapshot[], catalogOptions: readonly CatalogDefinitionOption[]): readonly DefinitionOption[] {
  const stockLabel = inventoryLabels(localData)
  const preferredPersonalIds = new Set(preferredPersonalDefinitions(localData).map((definition) => definition.id))
  const activeGameSetup = localData.planningGameSetupRevisionId ? localData.gameSetups[localData.planningGameSetupRevisionId] : undefined
  const personal = Object.values(localData.personalDefinitions).map((definition): DefinitionOption => {
    const ref = { kind: 'personal', definitionId: definition.id } as const
    const editable = isEditablePersonalDefinition(localData, ref)
    const preferred = preferredPersonalIds.has(definition.id)
    const provenance = catalogProvenance(catalogs, definition.baseRef)
    return {
      key: entityDefinitionKey(ref), ref, kind: definition.kind, name: definition.name, aliases: definition.aliases,
      ...(definition.rawDescription === undefined ? {} : { description: definition.rawDescription }),
      ...(categoryKnowledge(definition.fields) === undefined ? {} : { category: categoryKnowledge(definition.fields) }),
      ppCost: passivePointCost(definition),
      pickerSourceLabel: editable ? `Custom version ${definition.revision}${preferred ? '' : ' (older version)'}` : 'Saved catalog version',
      sourceLabel: `${editable ? `Custom revision ${definition.revision}${preferred ? ' · preferred' : ' · older exact definition'}` : 'Saved catalog version · read-only'}${provenance ? ` · ${provenance}` : ''}`,
      stockLabel: stockLabel(ref), preferred, record: definition,
      modAvailability: definitionModAvailability(localData, ref, activeGameSetup, catalogs),
      ...(activeGameSetup?.definitionOverrides?.some((pinned) => entityDefinitionKey(pinned) === entityDefinitionKey(ref)) ? {} : { gameSetupStatus: activeGameSetup ? 'Outside the current Game Setup definition collection' : 'No current Game Setup definition collection' }),
    }
  })
  const catalog = catalogOptions.map((option): DefinitionOption => {
    const ref = option.ref
    return {
      ...option,
      stockLabel: stockLabel(ref),
      modAvailability: definitionModAvailability(localData, ref, activeGameSetup, catalogs),
      ...(activeGameSetup?.catalogLock[ref.catalogId] === ref.catalogRevisionId ? {} : { gameSetupStatus: activeGameSetup ? 'Outside the current Game Setup catalog pin' : 'No current Game Setup catalog pin' }),
    }
  })
  return [...personal, ...catalog].sort((left, right) => Number(right.preferred) - Number(left.preferred) || left.name.localeCompare(right.name) || Number(nativeIdentity(right.record)?.mode === 'base') - Number(nativeIdentity(left.record)?.mode === 'base') || left.sourceLabel.localeCompare(right.sourceLabel) || left.key.localeCompare(right.key))
}

export function buildDefinitionOptions(localData: LocalData, catalogs: readonly CatalogSnapshot[]): readonly DefinitionOption[] {
  return updateDefinitionOptions(localData, catalogs, buildCatalogDefinitionOptions(catalogs))
}

export function definitionOptionsForRevisions(options: readonly DefinitionOption[], catalogLock: Readonly<Record<string, string>> = {}): readonly DefinitionOption[] {
  return options.filter(option => {
    if (option.ref.kind !== 'catalog') return true
    const pinned = catalogLock[option.ref.catalogId]
    return pinned ? option.ref.catalogRevisionId === pinned : true
  })
}

export function definitionOptionsForSetup(options: readonly DefinitionOption[], catalogs: readonly CatalogSnapshot[], gameSetup?: GameSetupRevision): readonly DefinitionOption[] {
  const lock = { ...gameSetup?.catalogLock, ...Object.fromEntries((gameSetup?.modComposition?.layers ?? []).map(layer => [layer.catalogId, layer.catalogRevisionId])) }
  const revisions = definitionOptionsForRevisions(options, lock)
  const schemas = new Map(catalogs.map(catalog => [JSON.stringify([catalog.id, catalog.revisionId]), catalog.schemaVersion]))
  return revisions.filter(option => {
    if (option.ref.kind !== 'catalog') return true
    const schema = schemas.get(JSON.stringify([option.ref.catalogId, option.ref.catalogRevisionId]))
    if (schema === MOD_CATALOG_SCHEMA) return gameSetup?.catalogLock[option.ref.catalogId] === option.ref.catalogRevisionId
    if (!gameSetup?.modComposition) return true
    if (option.ref.catalogId === gameSetup.modComposition.baseline.catalogId) return gameSetup?.catalogLock[option.ref.catalogId] === option.ref.catalogRevisionId
    const catalogId = option.ref.catalogId
    return schema !== CRYSTAL_EDIT_CATALOG_SCHEMA || !gameSetup.modComposition.layers.some(layer => layer.catalogId === catalogId && layer.enabled)
  })
}

function useCurrentDefinitionOptions(localData: LocalData, catalogs: readonly CatalogSnapshot[], sameOptions?: readonly DefinitionOption[]): readonly DefinitionOption[] {
  const cached = useRef<{ inputs: readonly unknown[]; options: readonly DefinitionOption[] } | undefined>(undefined)
  if (sameOptions) { cached.current = undefined; return sameOptions }
  // These are the exact inputs used by stock, personal lineage, mod availability and preserved-pin projections
  // Notes, Build history and file edits do not change them; mutable or shallow-frozen inputs never qualify
  const localInputs = [localData.personalDefinitions, localData.gameSetups, localData.planningGameSetupRevisionId, selectedPlaythrough(localData)?.inventory]
  const inputs = [...localInputs, ...catalogs]
  const immutable = localInputs.every(input => recursivelyImmutable(input)) && catalogs.every(immutableCatalogInput)
  const prior = cached.current
  if (immutable && prior && inputs.length === prior.inputs.length && inputs.every((input, index) => input === prior.inputs[index])) return prior.options
  const options = buildDefinitionOptions(localData, catalogs)
  // This display cache stays within the mounted provider's existing profile-bound lifetime
  cached.current = immutable ? { inputs, options } : undefined
  return options
}

export function DefinitionProvider({ localData, catalogs, onSaveDefinition, onLoadBundledMod, onImportMod, onRequestParentSearch, children, planningCatalogs }: PropsWithChildren<{ localData: LocalData; catalogs: readonly CatalogSnapshot[]; planningCatalogs?: readonly CatalogSnapshot[]; onSaveDefinition?: (draft: DefinitionEditorDraft) => Promise<EntityRef>; onLoadBundledMod?: (mod: BundledLibraryMod) => Promise<CatalogSnapshot>; onImportMod?: (preview: ImportPreview) => Promise<void>; onRequestParentSearch?: () => void }>) {
  const [searchRequested, setSearchRequested] = useState(false)
  const [searchCatalogs, setSearchCatalogs] = useState<readonly CatalogSnapshot[]>()
  const [bundledSearchError, setBundledSearchError] = useState<string>()
  const canSearchBundled = Boolean(onLoadBundledMod)
  const onRequestBundledSearch = useCallback(() => { setSearchRequested(true); onRequestParentSearch?.() }, [onRequestParentSearch])
  useEffect(() => {
    if (!canSearchBundled || !searchRequested) return
    const timer = window.setTimeout(() => {
      try { setSearchCatalogs(bundledModSearchCatalogs()) } catch (reason) { setBundledSearchError(formatAppError(reason, 'Mod choices could not be loaded. Reload to try again.')) }
    }, 0)
    return () => window.clearTimeout(timer)
  }, [canSearchBundled, searchRequested])
  const bundledSearchPending = canSearchBundled && searchCatalogs === undefined && !bundledSearchError
  const searchable = useMemo(() => canSearchBundled && searchCatalogs ? mergeModSearchCatalogs(catalogs, searchCatalogs) : catalogs, [catalogs, canSearchBundled, searchCatalogs])
  const options = useCurrentDefinitionOptions(localData, searchable)
  const gameSetup = localData.planningGameSetupRevisionId ? localData.gameSetups[localData.planningGameSetupRevisionId] : undefined
  const availableOptions = useMemo(() => definitionOptionsForSetup(options, searchable, gameSetup), [searchable, options, gameSetup])
  const baseline = planningCatalogs ?? searchable
  const planningOptions = useCurrentDefinitionOptions(localData, baseline, baseline === searchable ? options : undefined)
  const availablePlanningOptions = useMemo(() => definitionOptionsForSetup(planningOptions, baseline, gameSetup), [baseline, planningOptions, gameSetup])
  const value = useMemo(() => ({ localData, catalogs: searchable, options, availableOptions, planningOptions, availablePlanningOptions, onSaveDefinition, onLoadBundledMod, onImportMod, onRequestBundledSearch, bundledSearchPending, bundledSearchError }), [availableOptions, availablePlanningOptions, searchable, onSaveDefinition, onLoadBundledMod, onImportMod, onRequestBundledSearch, bundledSearchPending, bundledSearchError, options, planningOptions, localData])
  return <DefinitionLibraryContext.Provider value={value}>{children}</DefinitionLibraryContext.Provider>
}

export function ScopedDefinitionProvider({ catalogs, filterOption, children }: PropsWithChildren<{ readonly catalogs: readonly CatalogSnapshot[]; readonly filterOption?: (option: DefinitionOption) => boolean }>) {
  const parent = useDefinitionLibrary()
  const options = useMemo(() => buildDefinitionOptions(parent.localData, catalogs).filter(option => option.ref.kind === 'catalog' && (!filterOption || filterOption(option))), [catalogs, filterOption, parent.localData])
  const value = useMemo<DefinitionLibraryValue>(() => ({ ...parent, catalogs, options, availableOptions: options, planningOptions: options, availablePlanningOptions: options }), [catalogs, options, parent])
  return <DefinitionLibraryContext.Provider value={value}>{children}</DefinitionLibraryContext.Provider>
}

export function useDefinitionLibrary() {
  const value = useContext(DefinitionLibraryContext)
  if (!value) throw new Error('DefinitionProvider is required for definition search and editing')
  return value
}

export function findDefinitionOption(options: readonly DefinitionOption[], ref: EntityRef | null | undefined) {
  const key = ref ? entityDefinitionKey(ref) : undefined
  return key ? options.find((option) => option.key === key) : undefined
}

export function definitionKindLabel(kind: CatalogEntityKind) {
  return kind === 'monsterMagic' ? 'Monster Magic' : kind.charAt(0).toLocaleUpperCase() + kind.slice(1)
}

export function DefinitionEditor({ open, baseRef, allowedKinds, initialName = '', initialSourceMod, initialSourceModProjectId, routeIndex, onClose, onSaved }: { open: boolean; baseRef?: EntityRef; allowedKinds: readonly CatalogEntityKind[]; initialName?: string; initialSourceMod?: string; initialSourceModProjectId?: string; routeIndex?: number; onClose: () => void; onSaved: (ref: EntityRef) => void }) {
  const navigation = useNavigation()
  const { localData, options, onSaveDefinition } = useDefinitionLibrary()
  const ownedEditorIndex = routeIndex ?? navigation.route.overlays.findLastIndex(overlay => overlay.kind === 'definition-editor')
  const routedEditor = ownedEditorIndex >= 0 ? navigation.route.overlays[ownedEditorIndex] : undefined
  const routedBaseRef = routedEditor?.kind === 'definition-editor' && routedEditor.mode === 'override' ? routedEditor.ref : undefined
  const [editRef] = useState(() => baseRef ?? routedBaseRef)
  const [base] = useState(() => findDefinitionOption(options, editRef))
  const kinds = allowedKinds.length ? allowedKinds : ALL_DEFINITION_KINDS
  const [kind, setKind] = useState<CatalogEntityKind>(() => base?.kind ?? kinds[0] ?? 'other')
  const [name, setName] = useState(() => base?.name ?? initialName)
  const [aliases, setAliases] = useState(() => base?.aliases.join('\n') ?? '')
  const [description, setDescription] = useState(() => base?.description ?? '')
  const [fields, setFields] = useState<Readonly<Record<string, DefinitionFieldDraft>>>(() => {
    const fields = definitionDraftFields(base?.record ?? { fields: {} })
    return {
      ...(!Object.keys(fields).some(field => field.toLowerCase() === 'category') ? { Category: fieldDraft(undefined) } : {}),
      ...(!Object.keys(fields).some(field => ['pp', 'pp cost'].includes(field.toLowerCase())) ? { PP: fieldDraft(base?.ppCost) } : {}),
      ...(!base && initialSourceMod ? { 'Source mod': fieldDraft({ state: 'known', value: initialSourceMod }, true) } : {}),
      ...(!base && initialSourceModProjectId ? { [MOD_PROJECT_FIELD]: fieldDraft({ state: 'known', value: initialSourceModProjectId }, true) } : {}),
      ...fields,
    }
  })
  const [error, setError] = useState<string>()
  const [scope] = useState({ ...navigation.route, overlays: navigation.route.overlays.slice(0, Math.max(0, ownedEditorIndex + 1)) })
  const draft = useDefinitionDraft(scope)
  const formId = useId()
  const close = () => draft.complete(onClose)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (draft.busy || !onSaveDefinition) return
    setError(undefined)
    try {
      if (!name.trim()) throw new Error('Enter a definition name.')
      const fieldUpdates: Record<string, Knowledge<JsonValue> | null> = {}
      for (const [field, value] of Object.entries(fields)) {
        try { const after = draftFieldValue(value); if (after !== undefined) fieldUpdates[field] = after } catch (error) { throw new Error(`${field}: ${error instanceof Error ? error.message : 'Invalid value'}`) }
      }
      draft.pending(true)
      const ref = await onSaveDefinition({ ...(editRef ? { baseRef: editRef } : {}), kind, name: name.trim(), aliases: [...new Set(aliases.split('\n').map(alias => alias.trim()).filter(Boolean))], rawDescription: description.trim() || (editRef ? null : undefined), fieldUpdates })
      draft.complete(() => onSaved(ref), onClose)
    } catch (reason) { setError(formatAppError(reason, 'The definition could not be saved.')) } finally { draft.pending(false) }
  }
  const readOnly = Boolean(editRef && base && !isEditablePersonalDefinition(localData, editRef))
  const saveDisabled = !onSaveDefinition || !name.trim() || Boolean(editRef && !base) || readOnly
  const title = readOnly ? 'Definition is read-only' : editRef ? `Edit custom definition: ${base?.name ?? 'definition'}` : 'Create custom definition'
  const saveLabel = editRef ? 'Save personal revision' : 'Create definition'
  const footer = <div className="definition-editor-footer"><DefinitionDraftNotice draft={draft} formId={formId} onDiscard={close} saveDisabled={saveDisabled} title="Definition draft still open"/>{error && <InlineNotice title="Definition not saved" tone="danger">{error} Your edits are kept in this form. Try saving again.</InlineNotice>}<small>Available across Playthroughs. Creates a new version; saved records keep the old one.</small><div className="form-actions"><Button disabled={draft.busy} onClick={close} tone="quiet" type="button">{draft.dirty ? 'Discard draft' : 'Cancel'}</Button><Button disabled={draft.busy || saveDisabled} form={formId} icon="check" type="submit">{draft.busy ? 'Saving...' : saveLabel}</Button></div></div>
  return <Sheet description={readOnly ? 'Saved records keep this definition.' : 'Create a custom version for your library.'} footer={readOnly ? <Button onClick={close} tone="quiet">Close</Button> : footer} layer={ownedEditorIndex + 1} onClose={close} onRequestClose={draft.requestClose} open={open} title={title} width="wide">

    {readOnly ? <InlineNotice title="Catalog versions cannot be edited">Catalog entries are read-only. Use Report a data issue to report an error.</InlineNotice> : editRef && !base ? <InlineNotice title="Definition could not be opened" tone="warning">This definition could not be found.</InlineNotice> : <form className="stack definition-editor" id={formId} onSubmit={submit}>
      <fieldset className="definition-editor-fields stack" disabled={draft.busy}>
        <DefinitionOverviewEditor aliases={aliases} description={description} name={name} onAliases={value => { setAliases(value); draft.markDirty() }} onDescription={value => { setDescription(value); const field = Object.keys(fields).find(field => field.toLowerCase() === 'description'); if (field) setFields(current => ({ ...current, [field]: fieldDraft(value ? { state: 'known', value } : null, true) })); draft.markDirty() }} onName={value => { setName(value); draft.markDirty() }}><Field label="Definition type"><Select disabled={Boolean(editRef)} onChange={event => { setKind(event.target.value as CatalogEntityKind); draft.markDirty() }} value={kind}>{kinds.map(value => <option key={value} value={value}>{definitionKindLabel(value)}</option>)}</Select></Field></DefinitionOverviewEditor>
        <DefinitionFactsEditor fields={fields} onChange={value => { setFields(value); const field = Object.keys(value).find(field => field.toLowerCase() === 'description'); if (field && value[field] !== fields[field]) setDescription(value[field]?.mode === 'keep' ? base?.description ?? '' : value[field]?.mode === 'known' && value[field]?.type === 'text' ? value[field].text : ''); draft.markDirty() }} source={base?.record.fields ?? {}}/>
      </fieldset>

    </form>}
  </Sheet>
}

export interface DefinitionDropdownProps {
  readonly id: string
  readonly anchorRef: RefObject<HTMLButtonElement | null>
  readonly open: boolean
  readonly title: string
  readonly allowedKinds: readonly CatalogEntityKind[]
  readonly selected?: EntityRef | null
  readonly allowUnknown?: boolean
  readonly allowEmpty?: boolean
  readonly emptyLabel?: string
  readonly emptyDescription?: string
  readonly createLabel?: string
  readonly compact?: boolean
  readonly filterOption?: (option: DefinitionOption) => boolean
  readonly optionLabel?: (option: DefinitionOption) => string
  readonly onInspect?: (option: DefinitionOption) => void
  readonly query?: string
  readonly resultLimit?: number
  readonly onQueryChange?: (query: string) => void
  readonly onResultLimitChange?: (limit: number) => void
  readonly onClose: () => void
  readonly onSelect: (ref: EntityRef | null | undefined) => void
}

function PickerSource({ option, showKind, compare = false }: { option: DefinitionOption; showKind: boolean; compare?: boolean }) {
  return <span className="definition-picker-source">
    {showKind && <Badge>{definitionKindLabel(option.kind)}</Badge>}
    <small className="picker-result__source" title={option.sourceLabel}>{option.pickerSourceLabel ?? option.sourceLabel}</small>
    {compare && option.ref.kind === 'catalog' && <small className="definition-picker-pin">Catalog {option.ref.catalogId} (revision {option.ref.catalogRevisionId})</small>}
  </span>
}

export function DefinitionDropdown({ id, anchorRef, open, title, allowedKinds, selected, allowUnknown = true, allowEmpty = false, emptyLabel = 'Empty', emptyDescription = 'Nothing is equipped in this slot', createLabel = 'Create custom definition', compact = false, filterOption, optionLabel = defaultOptionLabel, onInspect, query: controlledQuery, resultLimit: controlledLimit, onQueryChange, onResultLimitChange, onClose, onSelect }: DefinitionDropdownProps) {
  const navigation = useNavigation()
  const { localData, catalogs, options, availableOptions, onSaveDefinition, onLoadBundledMod, onRequestBundledSearch, bundledSearchPending, bundledSearchError } = useDefinitionLibrary()
  useEffect(() => { if (open) onRequestBundledSearch() }, [open, onRequestBundledSearch])
  const [includeAlternatives, setIncludeAlternatives] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [loadingSource, setLoadingSource] = useState(false)
  const sourcePending = useRef(false)
  const live = useRef(open)
  useEffect(() => { live.current = open; return () => { live.current = false } }, [open])
  const [internalQuery, setInternalQuery] = useState('')
  const [internalLimit, setInternalLimit] = useState(DEFINITION_RESULT_PAGE_SIZE)
  const [pendingSavedRef, setPendingSavedRef] = useState<EntityRef>()
  const searchRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const pickerIndex = open ? navigation.route.overlays.findLastIndex((overlay) => overlay.kind === 'definition-picker') : -1
  const pickerOverlay = pickerIndex >= 0 ? navigation.route.overlays[pickerIndex] : undefined
  const editorOverlay = pickerIndex >= 0 ? navigation.route.overlays[pickerIndex + 1] : undefined
  const editingRef = open && editorOverlay?.kind === 'definition-editor' && editorOverlay.mode === 'override' ? editorOverlay.ref : undefined
  const creating = open && editorOverlay?.kind === 'definition-editor' && editorOverlay.mode === 'new'
  const query = controlledQuery ?? (pickerOverlay?.kind === 'definition-picker' ? pickerOverlay.query : internalQuery)
  const limit = controlledLimit ?? (pickerOverlay?.kind === 'definition-picker' ? pickerOverlay.resultLimit : internalLimit)
  const updatePickerOverlay = (change: Partial<DefinitionPickerOverlay>) => {
    if (pickerIndex < 0 || pickerOverlay?.kind !== 'definition-picker') return
    const overlays = navigation.route.overlays.map((overlay, index) => index === pickerIndex ? { ...pickerOverlay, ...change } : overlay)
    navigation.navigate({ ...navigation.route, overlays }, { replace: true })
  }
  const setQuery = (value: string) => {
    onQueryChange?.(value)
    updatePickerOverlay({ query: value, resultLimit: DEFINITION_RESULT_PAGE_SIZE })
    if (controlledQuery === undefined && pickerIndex < 0) setInternalQuery(value)
    if (controlledLimit === undefined && pickerIndex < 0) setInternalLimit(DEFINITION_RESULT_PAGE_SIZE)
  }
  const setLimit = (value: number) => {
    onResultLimitChange?.(value)
    updatePickerOverlay({ resultLimit: value })
    if (controlledLimit === undefined && pickerIndex < 0) setInternalLimit(value)
  }
  const selectedOption = findDefinitionOption(options, selected)
  const displayOptionLabel = (option: DefinitionOption) => nativeDisplayName(option.record, optionLabel(option))
  const candidates = useMemo(() => {
    if (!open) return []
    const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    const choices = includeAlternatives ? availableOptions : preferredDefinitionChoices(availableOptions, selectedOption?.key)
    return choices.filter((option) => allowedKinds.includes(option.kind) && (!filterOption || filterOption(option)) && (!tokens.length || tokens.every((token) => `${optionLabel(option)} ${option.name} ${option.aliases.join(' ')} ${option.description ?? ''} ${option.kind} ${option.pickerSourceLabel ?? ''} ${option.sourceLabel}`.toLocaleLowerCase().includes(token)))).sort((a, b) => modListPriority(a.modAvailability) - modListPriority(b.modAvailability))
  }, [allowedKinds, availableOptions, filterOption, includeAlternatives, open, optionLabel, query, selectedOption?.key])
  const visible = candidates.slice(0, limit)
  const selectedVisible = selectedOption && allowedKinds.includes(selectedOption.kind) && visible.some((option) => option.key === selectedOption.key)
  const focusResult = (direction: 1 | -1 | 'first' | 'last', event: KeyboardEvent<HTMLElement>) => {
    const buttons = [...(resultsRef.current?.querySelectorAll<HTMLButtonElement>('button[data-definition-result="true"]') ?? [])]
    if (!buttons.length) return
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = direction === 'first' ? 0 : direction === 'last' ? buttons.length - 1 : current < 0 ? direction > 0 ? 0 : buttons.length - 1 : (current + direction + buttons.length) % buttons.length
    event.preventDefault()
    buttons[next]?.focus({ preventScroll: true })
    buttons[next]?.scrollIntoView({ block: 'nearest' })
  }
  const choose = async (ref: EntityRef | null | undefined) => {
    if (sourcePending.current) return
    sourcePending.current = true
    setLoadError(undefined)
    try {
      const preview = ref?.kind === 'catalog' && catalogs.find(catalog => catalog.id === ref.catalogId && catalog.revisionId === ref.catalogRevisionId && isModSearchPreview(catalog))
      if (preview) {
        const source = BUNDLED_MOD_LIBRARY.find(mod => mod.id === preview.id && preview.revisionId.startsWith(`${mod.sourceDigest}:`))
        if (!source || !onLoadBundledMod) throw new Error('The full source for this mod cannot be loaded.')
        setLoadingSource(true)
        const loaded = await onLoadBundledMod(source)
        if (ref?.kind !== 'catalog' || loaded.revisionId !== ref.catalogRevisionId || !loaded.entities[ref.entityId]) throw new Error('The selected definition differs from its bundled search record.')
      }
      if (live.current) { onSelect(ref); onClose() }
    } catch (reason) { if (live.current) setLoadError(formatAppError(reason, 'The mod source could not be saved.')) }
    finally { sourcePending.current = false; setLoadingSource(false) }
  }
  const editorSaved = (ref: EntityRef) => { setPendingSavedRef(ref) }
  useEffect(() => {
    if (!open || !pendingSavedRef || !findDefinitionOption(options, pendingSavedRef)) return
    setPendingSavedRef(undefined)
    onSelect(pendingSavedRef)
    const pickerRoute = parentRoute(navigation.route)
    const hostRoute = pickerRoute ? parentRoute(pickerRoute) : undefined
    if (hostRoute) navigation.navigate(hostRoute, { replace: true })
    else onClose()
  }, [navigation, onClose, onSelect, open, options, pendingSavedRef])
  return <>
    <Dropdown anchorRef={anchorRef} id={id} initialFocusRef={searchRef} onClose={onClose} onDismiss={() => { const parent = parentRoute(navigation.route); if (parent) navigation.navigate(parent, { replace: true }) }} open={open && !editorOverlay} title={title}>
      <div className="definition-dropdown__search search-field"><Icon name="search"/><input aria-label="Search available definitions" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'ArrowDown') focusResult(1, event); if (event.key === 'ArrowUp') focusResult(-1, event); if (event.key === 'Enter') event.preventDefault() }} placeholder="Search name, description, or source" ref={searchRef} type="search" value={query}/></div>
      {loadingSource && <p role="status">Loading the full mod source...</p>}
      {loadError && <InlineNotice title="Mod source not loaded" tone="danger">{loadError} Your selection is unchanged. Try again or choose another definition.</InlineNotice>}
      <label className="check-row"><input checked={includeAlternatives} onChange={event => setIncludeAlternatives(event.target.checked)} type="checkbox"/>Include other sources and mode variants</label>
      <div aria-label="Available definitions" className="picker-results" role="group" tabIndex={0} onKeyDown={(event) => { if (event.key === 'ArrowDown') focusResult(1, event); if (event.key === 'ArrowUp') focusResult(-1, event); if (event.key === 'Home') focusResult('first', event); if (event.key === 'End') focusResult('last', event) }} ref={resultsRef}>
        {/* Only slots with an explicit empty state need an independent unknown choice */}
        {allowUnknown && (allowEmpty || selected !== undefined) && <button aria-pressed={allowEmpty ? selected === undefined : undefined} className="picker-result picker-result--empty" data-definition-result="true" disabled={loadingSource} onClick={() => void choose(undefined)} tabIndex={-1} type="button">
          <span className="picker-result__content"><strong>{allowEmpty ? 'Unknown' : 'Clear selection'}</strong></span>
        </button>}
        {allowEmpty && <button aria-pressed={selected === null} className="picker-result picker-result--empty" data-definition-result="true" disabled={loadingSource} onClick={() => void choose(null)} tabIndex={-1} type="button"><span className="picker-result__content"><strong>{emptyLabel}</strong><small>{emptyDescription}</small></span></button>}
        {selectedOption && !selectedVisible && <button aria-pressed="true" className="picker-result" data-definition-result="true" disabled={loadingSource} onClick={() => void choose(selectedOption.ref)} tabIndex={-1} type="button"><span className="picker-result__content"><span className="picker-result__heading"><strong>{nativeDisplayName(selectedOption.record)}</strong>{selectedOption.modAvailability?.requiredMod && <ModBadge name={selectedOption.modAvailability.requiredMod} state={selectedOption.modAvailability.state}/>}</span><PickerSource option={selectedOption} showKind={allowedKinds.length > 1} compare={includeAlternatives}/><small>Current selection</small></span><Icon name="check"/></button>}
        {visible.map((option) => <button aria-pressed={selected ? entityDefinitionKey(selected) === option.key : false} className="picker-result" data-definition-result="true" data-mod-state={option.modAvailability?.requiredMod ? option.modAvailability.state : undefined} key={option.key} disabled={loadingSource} onClick={() => void choose(option.ref)} onFocus={() => onInspect?.(option)} tabIndex={-1} type="button"><DefinitionArtwork catalogs={catalogs} localData={localData} value={option.ref}/><span className="picker-result__content"><span className="picker-result__heading"><strong>{displayOptionLabel(option)}</strong>{option.modAvailability?.requiredMod && <ModBadge name={option.modAvailability.requiredMod} state={option.modAvailability.state}/>}{option.ppCost?.state === 'known' && <span className="picker-result__cost"><Badge tone="info">{option.ppCost.value} PP</Badge></span>}{selected && entityDefinitionKey(selected) === option.key && <Icon name="check"/>}</span>{optionLabel(option) !== option.name && <small>{option.name} class</small>}{option.description && <small className="picker-result__description" title={moneyTextLabel(option.description)}><MoneyText>{option.description}</MoneyText></small>}{!compact && <PickerSource option={option} showKind={allowedKinds.length > 1} compare={includeAlternatives}/>}<span className="picker-result__status">{!compact && option.kind === 'item' && <small>{option.stockLabel}</small>}{!compact && option.gameSetupStatus && <small className="picker-result__warning">{option.gameSetupStatus}</small>}{!option.preferred && <small>Historical or base</small>}</span></span></button>)}
        {candidates.length > limit && <Button onClick={() => setLimit(limit + DEFINITION_RESULT_PAGE_SIZE)} tone="quiet" type="button">Show {Math.min(DEFINITION_RESULT_PAGE_SIZE, candidates.length - limit)} more</Button>}
        {bundledSearchPending && <p role="status">Loading mod choices...</p>}
        {bundledSearchError && <InlineNotice title="Mod choices unavailable" tone="warning">{bundledSearchError} Reload to try again.</InlineNotice>}
        {candidates.length === 0 && !bundledSearchPending && <p className="definition-dropdown__empty" role="status">{onSaveDefinition ? 'No matching definitions. Try another search or create a custom definition.' : 'No matching definitions. Try another search.'}</p>}
      </div>
      {onSaveDefinition && <div className="definition-dropdown__actions">{selectedOption && isEditablePersonalDefinition(localData, selectedOption.ref) && <Button icon="edit" onClick={() => navigation.navigate(routeWithOverlay(navigation.route, { kind: 'definition-editor', mode: 'override', ref: preferredDefinitionRef(localData, selectedOption.ref) }))} tone="quiet" type="button">Edit selected definition</Button>}<Button icon="plus" onClick={() => navigation.navigate(routeWithOverlay(navigation.route, { kind: 'definition-editor', mode: 'new' }))} tone="quiet" type="button">{query.trim() ? `Create "${query.trim().slice(0, 80)}"` : createLabel}</Button></div>}
    </Dropdown>
    {editingRef && <DefinitionEditor allowedKinds={allowedKinds} baseRef={editingRef} initialName="" key={entityDefinitionKey(editingRef)} onClose={() => navigation.close()} onSaved={editorSaved} open routeIndex={pickerIndex + 1}/>}
    {creating && <DefinitionEditor allowedKinds={allowedKinds} initialName={query.trim()} key={`create:${query.trim()}`} onClose={() => navigation.close()} onSaved={editorSaved} open routeIndex={pickerIndex + 1}/>}
  </>
}

export function DefinitionPickerField({ label, hint, allowedKinds, value, disabled = false, allowUnknown = true, allowEmpty = false, autoFocus = false, routeKey, onChange }: { label: string; hint?: string; allowedKinds: readonly CatalogEntityKind[]; value?: EntityRef | null; disabled?: boolean; allowUnknown?: boolean; allowEmpty?: boolean; autoFocus?: boolean; routeKey?: string; onChange: (ref: EntityRef | null | undefined) => void }) {
  const navigation = useNavigation()
  const { localData, catalogs, options } = useDefinitionLibrary()
  const pickerMemoryRef = useRef({ query: '', resultLimit: DEFINITION_RESULT_PAGE_SIZE })
  const fieldKey = routeKey ?? (label.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'definition')
  const picker = navigation.route.overlays.findLast((overlay) => overlay.kind === 'definition-picker')
  const open = picker?.kind === 'definition-picker' && picker.fieldKey === fieldKey
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dropdownId = useId()
  const openPicker = () => navigation.navigate(routeWithOverlay({ ...navigation.route, overlays: [] }, { kind: 'definition-picker', fieldKey, ...pickerMemoryRef.current }), { replace: Boolean(picker) })
  if (open) pickerMemoryRef.current = { query: picker.query, resultLimit: picker.resultLimit }
  const selected = findDefinitionOption(options, value)
  const placeholder = allowEmpty ? 'Unknown' : allowedKinds.length === 1 && allowedKinds[0] === 'class' ? 'Choose a class' : 'Not selected'
  const display = value === null ? 'Empty' : selected ? nativeDisplayName(selected.record) : value ? 'Unavailable definition' : placeholder
  // Keep native autofocus available when the containing dialog opens
  return <div className="field definition-picker-field"><span className="field__label">{label}</span><button aria-controls={open ? dropdownId : undefined} aria-expanded={open} aria-haspopup="dialog" aria-label={`Choose ${label}`} autoFocus={autoFocus} className="definition-picker-trigger" data-definition-trigger="true" disabled={disabled} onClick={() => open ? navigation.close() : openPicker()} onKeyDown={(event) => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (!open) openPicker() } }} ref={(trigger) => { triggerRef.current = trigger; if (trigger) trigger.autofocus = autoFocus }} type="button"><DefinitionArtwork catalogs={catalogs} localData={localData} value={value}/><span><span className="definition-badge-heading"><strong>{display}</strong>{selected?.modAvailability?.requiredMod && <ModBadge name={selected.modAvailability.requiredMod} state={selected.modAvailability.state}/>}</span>{selected ? <PickerSource option={selected} showKind={allowedKinds.length > 1}/> : <small>{hint}</small>}</span><Icon name="chevron-down"/></button>{hint && selected && <span className="field__hint">{hint}</span>}<DefinitionDropdown anchorRef={triggerRef} id={dropdownId} allowEmpty={allowEmpty} allowedKinds={allowedKinds} allowUnknown={allowUnknown} onClose={() => navigation.close()} onSelect={onChange} open={open} selected={value} title={`Choose ${label}`}/></div>
}
