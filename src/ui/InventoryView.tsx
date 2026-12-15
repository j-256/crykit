import { itemStock, stockTarget, type ItemCount, type StockTarget } from '../domain/item-stock'
import { remainingPurchases } from '../domain/gear-shopping'
import { logicalEntityKey } from '../domain/definitions'
import { GearCheck } from './GearCheck'
import { copyLabel, currentStock, gearMemberLabel, gearMembers, usesOtherVersion, type PartyGear } from './gear-presentation'
import { shopConditions, shopName } from './gear-checklist'
import { Money } from './MoneyText'
import type { GearCountList } from './gear-count-context'
import { reviewGearCount } from './gear-counts'
import { NavigationLink } from './NavigationLink'
import { readRouteViewState, writeRouteViewState } from './navigation/history'
import { routeForSearchTarget } from './search-navigation'
import { Select } from './Select'
import { DefinitionArtwork } from './GameIcon'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { entityDefinitionKey, partitionQuery, requirePlaythrough } from '../domain'
import type { CatalogSnapshot, EntityRef, InventoryEventKind, InventoryPosition, Knowledge, PossessionState, LocalData, Quantity, QueryNode, QueryRecord, QueryValue } from '../domain/types'
import { Badge, Button, EmptyState, FacetDropdown, Field, IconButton, InlineNotice, ScreenHeader } from './components'
import { Icon } from './icons'
import { groupCategoryFacetValues } from './inventory-facets'
import { activeGameSetup, entityName, formatRelativeDate, knowledgeLabel, ownRecordValue } from './model'
import { INVENTORY_PAGE_SIZE, ROUTE_MAX_RESULT_LIMIT, commitInventoryRouteState, readInventoryRouteState, type InventoryRouteState } from './route-state'
import { buildFacetOptions, buildReferenceSearchItems, personalDefinitionCategoryKnowledge, personalDefinitionCategoryValues } from './search'
import { combineFacetKnowledge } from './reference-facets'
import { referenceCategoryLabel } from './reference-categories'
import { Sheet } from './Sheet'
import { DefinitionPickerField, findDefinitionOption, useDefinitionLibrary, type DefinitionOption } from './definitions'
import { routeWithoutOverlays, useNavigation, useNavigationBlocker, type AppRoute, type InventoryPageRoute } from './navigation'
import { DefinitionModLabel } from './DefinitionModLabel'
import { sourceDisplay } from './source-display'
import { useNavigationNotice } from './useNavigationNotice'
import './inventory.css'

export interface InventoryDraft {
  readonly name: string
  readonly ref?: EntityRef
  readonly possession: PossessionState
  readonly quantity: Quantity
  readonly favorite: boolean
  readonly protectedQuantity: number
  readonly wishlist: boolean
  readonly note?: string
  readonly observedAt?: string | null
}

export interface InventoryEventDraft {
  readonly name: string
  readonly ref?: EntityRef
  readonly kind: InventoryEventKind
  readonly quantity: Knowledge<number>
  readonly observedAt?: string
  readonly note?: string
}

const filters = ['All', 'Owned', 'Unknown', 'Wishlist', 'Protected'] as const

function toggleValue(values: readonly string[], value: string): readonly string[] {
  return values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value]
}

function blankDraft(): InventoryDraft {
  return { name: '', possession: 'unknown', quantity: { kind: 'unknown' }, favorite: false, protectedQuantity: 0, wishlist: false }
}

const EMPTY_EVENT_DRAFT: InventoryEventDraft = { name: '', kind: 'acquired', quantity: { state: 'unknown' } }

type SaveInventoryDraft<Draft> = (draft: Draft, onRetainedFailure: () => void) => Promise<void>

function useInventoryDraftForm(signature: string, onRetrySave: () => Promise<void>) {
  const navigation = useNavigation()
  // Picker and search descendants can close without discarding the form. For in-place stock edits the first overlay is the form itself
  const scope = useRef(navigation.route.overlays[0]?.kind === 'stock'
    ? { ...navigation.route, overlays: [navigation.route.overlays[0]] }
    : routeWithoutOverlays(navigation.route))
  const initialSignature = useRef(signature)
  const dirty = signature !== initialSignature.current
  const [busy, setBusy] = useState(false)
  const [retainedFailure, setRetainedFailure] = useState(false)
  const [error, setError] = useState<string>()
  const blocked = useRef(false)
  const exitAllowed = useRef(false)
  const needsDecision = dirty || busy || retainedFailure
  blocked.current = !exitAllowed.current && needsDecision
  const [warned, setWarned] = useState(false)
  const { noticeRef, revealNotice } = useNavigationNotice()
  const { noticeRef: errorRef, revealNotice: revealError } = useNavigationNotice()
  const warn = () => { setWarned(true); revealNotice() }
  useNavigationBlocker(scope.current, () => blocked.current, warn)
  useEffect(() => {
    if (!needsDecision) return
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (blocked.current) { event.preventDefault(); event.returnValue = '' }
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [needsDecision])
  const requestClose = () => {
    if (!blocked.current) return true
    warn()
    return false
  }
  const close = () => navigation.close()
  const leave = (navigate: () => boolean) => {
    // Release the guard before closing, since close may traverse browser history asynchronously
    exitAllowed.current = true
    blocked.current = false
    if (!navigate()) {
      exitAllowed.current = false
      blocked.current = needsDecision
    }
  }
  const finish = () => leave(close)
  const discardForEdit = (position: InventoryPosition) => leave(() => navigation.navigate({
    ...navigation.route, page: { page: 'inventory', view: 'edit', positionId: position.id }, overlays: [],
  }, { replace: true }))
  const save = async (submit: (onRetainedFailure: () => void) => Promise<void>, fallback: string) => {
    if (busy || exitAllowed.current) return
    setBusy(true)
    setError(undefined)
    try {
      // Retry the captured write only when this form produced it; replaying an add or event would allocate new IDs
      if (retainedFailure) await onRetrySave()
      else await submit(() => setRetainedFailure(true))
      finish()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : fallback)
      revealError()
    } finally {
      setBusy(false)
    }
  }
  return { busy, close, dirty, discardForEdit, error, errorRef, finish, needsDecision, noticeRef, requestClose, retainedFailure, save, warned }
}

const INVENTORY_FORM_ID = 'inventory-entry'

function InventoryDraftActions({ canSave, form, formId, submitLabel, warningTitle }: {
  formId?: string
  canSave: boolean
  form: ReturnType<typeof useInventoryDraftForm>
  submitLabel: string
  warningTitle: string
}) {
  const showWarning = form.warned && form.needsDecision
  const warning = form.retainedFailure ? 'Retry the save here, or close this form to use the planner\'s save recovery options.' : 'Save your changes or discard this draft before leaving.'
  const cancelLabel = form.retainedFailure ? 'Close form' : form.dirty ? 'Discard draft' : 'Cancel'
  const saveLabel = form.retainedFailure ? 'Retry save' : submitLabel
  return <div aria-label={showWarning ? 'Inventory navigation warning' : undefined} className="stack" ref={form.noticeRef} role={showWarning ? 'region' : undefined} tabIndex={showWarning ? -1 : undefined}>
    {showWarning && <InlineNotice title={form.busy ? 'Saving inventory' : warningTitle} tone="warning">{form.busy ? 'Wait for the save to finish.' : warning}</InlineNotice>}
    <div className="form-actions"><Button disabled={form.busy} onClick={form.finish} tone="quiet" type="button">{cancelLabel}</Button><Button disabled={form.busy || !canSave} form={formId} icon="check" type="submit">{form.busy ? 'Saving...' : saveLabel}</Button></div>
  </div>
}

function InventoryForm({ positionId, description, initial, lockedItem, onRetrySave, onSubmit, submitLabel, title }: {
  positionId?: InventoryPosition['id']
  description: string
  initial?: InventoryDraft
  lockedItem?: ReactNode
  onRetrySave: () => Promise<void>
  onSubmit: SaveInventoryDraft<InventoryDraft>
  submitLabel: string
  title: string
}) {
  const library = useDefinitionLibrary()
  const options = lockedItem ? [] : library.options
  const [draft, setDraft] = useState(initial ?? blankDraft())
  const selected = findDefinitionOption(options, draft.ref)
  const [editingName, setEditingName] = useState(Boolean(initial && initial.name !== selected?.name))
  const focusNameOnMount = useRef(false)
  const nameHintId = useId()
  const name = draft.name.trim() || selected?.name || ''
  const [quantityKind, setQuantityKind] = useState<Quantity['kind']>(draft.quantity.kind)
  const possessionRef = useRef<HTMLSelectElement>(null)
  // Empty numeric fields are incomplete edits. Coercing them to zero would record absence or release protected copies
  const [count, setCount] = useState(String(draft.quantity.kind === 'unknown' ? 1 : draft.quantity.value))
  const [reserved, setReserved] = useState(String(draft.protectedQuantity))
  const form = useInventoryDraftForm(JSON.stringify({ ...draft, quantityKind, count: quantityKind === 'unknown' ? undefined : count, reserved }), onRetrySave)
  const match = useMemo(() => !lockedItem && draft.ref ? itemStock(library.localData, draft.ref) : undefined, [library.localData, draft.ref, lockedItem])
  // A retained add already appears in optimistic state. Only retry may publish that captured write
  const duplicate = match && match.id !== positionId && !form.busy && !form.retainedFailure ? match : undefined
  const selectItem = (ref: EntityRef | null | undefined) => {
    if (ref && draft.ref && entityDefinitionKey(ref) === entityDefinitionKey(draft.ref)) return
    const option = findDefinitionOption(options, ref)
    setDraft({ ...draft, ref: ref ?? undefined, name: option?.name ?? name })
    setEditingName(!option)
  }
  const selectPossession = (possession: PossessionState) => {
    setDraft({ ...draft, possession })
    if (possession === 'notOwned') { setQuantityKind('exact'); setCount('0') }
    if (possession === 'unknown') setQuantityKind('unknown')
    if (possession === 'owned' && (quantityKind === 'unknown' || Number(count) < 1)) { setQuantityKind('atLeast'); setCount('1') }
  }
  const selectCountKind = (kind: Quantity['kind']) => {
    setQuantityKind(kind)
    if (kind === 'unknown') return
    if (draft.possession === 'unknown') setDraft({ ...draft, possession: 'owned' })
    // Ownership establishes a minimum of one. An exact count needs an explicit observation
    if (quantityKind === 'unknown') setCount(kind === 'exact' ? '' : '1')
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (duplicate || !reserved || (quantityKind !== 'unknown' && !count)) return
    const quantity: Quantity = quantityKind === 'unknown' ? { kind: 'unknown' } : { kind: quantityKind, value: Number(count) }
    const current = { ...draft, name, quantity, protectedQuantity: Number(reserved) }
    void form.save(retain => onSubmit(current, retain), 'The inventory observation could not be saved.')
  }
  const item = lockedItem ?? <>
    <DefinitionPickerField allowedKinds={['item']} autoFocus hint="Search for an item or create one in the picker." label="Item definition" onChange={selectItem} routeKey="item-definition" value={draft.ref}/>
    {duplicate && <InlineNotice title="Already in Inventory" tone="warning">
      <p>Saved as <bdi>{duplicate.observedName ?? entityName(library.localData, library.catalogs, duplicate.ref)}</bdi>. Choose another item to keep this draft.</p>
      <Button onClick={() => form.discardForEdit(duplicate)} tone="secondary" type="button">Discard draft and edit saved item</Button>
    </InlineNotice>}
    <div className="stack">
      {(selected || !editingName) && <Button onClick={() => {
        if (selected && editingName) {
          setDraft({ ...draft, name: selected.name })
          setEditingName(false)
        } else {
          focusNameOnMount.current = true
          setEditingName(true)
        }
      }} tone="quiet" type="button">{selected ? editingName ? 'Use item name' : 'Customize display name' : 'Enter an unlisted item'}</Button>}
      {editingName && <div className="field">
        <Field label={selected ? 'Display name' : 'Item name'} required={!selected}>
          <input
            aria-describedby={nameHintId}
            autoComplete="off"
            name="name"
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            placeholder={selected?.name ?? 'Enter the name shown in game'}
            ref={(input) => { if (input && focusNameOnMount.current) { focusNameOnMount.current = false; input.focus() } }}
            required={!selected}
            value={draft.name}
          />
        </Field>
        <small className="field__hint" id={nameHintId}>{selected ? 'Leave blank to use the item name. Only your inventory label changes.' : 'Use the name shown in game.'}</small>
      </div>}
    </div>
  </>
  const actions = <InventoryDraftActions canSave={Boolean(name) && !duplicate} form={form} formId={INVENTORY_FORM_ID} submitLabel={submitLabel} warningTitle="Unsaved inventory observation"/>
  const footer = lockedItem && <div className="stock-footer">{actions}</div>
  return <Sheet description={description} footer={footer} scrollOnShortScreens={Boolean(lockedItem)} initialFocusRef={lockedItem ? possessionRef : undefined} onClose={form.close} onRequestClose={form.requestClose} open title={title}>
    <form className="stack" id={INVENTORY_FORM_ID} onSubmit={submit}>
      <fieldset className="inventory-draft-fields stack" disabled={form.busy || form.retainedFailure}>
        {item}
        <div className="grid-2">
          <Field label="Do you own it?"><Select selectRef={possessionRef} onChange={event => selectPossession(event.target.value as PossessionState)} value={draft.possession}>
            <option value="unknown">Current possession unknown</option>
            <option value="owned">Owned now</option>
            <option value="notOwned">Not currently owned</option>
          </Select></Field>
          <Field label="How many?"><Select disabled={draft.possession === 'notOwned'} onChange={event => selectCountKind(event.target.value as Quantity['kind'])} value={quantityKind}>
            <option value="unknown">Unknown count</option>
            <option value="atLeast">At least</option>
            <option value="exact">Exact count</option>
          </Select></Field>
        </div>
        {quantityKind !== 'unknown' && <Field hint="Total stock includes equipped copies." label={quantityKind === 'exact' ? 'Current count' : 'Known minimum'}>
          <input disabled={draft.possession === 'notOwned'} inputMode="numeric" min="1" onChange={event => setCount(event.target.value)} required type="number" value={count}/>
        </Field>}
        <div className="grid-2">
          <Field hint="Reserve these copies. Party plans can use them only if you allow protected items." label="Copies to keep">
            <input inputMode="numeric" max={quantityKind === 'exact' ? count : undefined} min="0" onChange={event => setReserved(event.target.value)} required type="number" value={reserved}/>
          </Field>
          <Field hint={initial?.observedAt ? 'Clear to remove the saved date.' : undefined} label="Observed on">
            <input onChange={event => setDraft({ ...draft, observedAt: event.target.value || (initial?.observedAt ? null : undefined) })} type="date" value={draft.observedAt?.slice(0, 10) ?? ''}/>
          </Field>
        </div>
        <div className="grid-2"><label className="check-row"><input checked={draft.favorite} onChange={(event) => setDraft({ ...draft, favorite: event.target.checked })} type="checkbox"/><span><strong>Favorite</strong><small>Keep this item easy to find</small></span></label><label className="check-row"><input checked={draft.wishlist} onChange={(event) => setDraft({ ...draft, wishlist: event.target.checked })} type="checkbox"/><span><strong>Wishlist</strong><small>A desired item, separate from possession</small></span></label></div>
        <Field label="Note"><textarea onChange={(event) => setDraft({ ...draft, note: event.target.value || undefined })} placeholder="Optional observation or reminder" value={draft.note ?? ''}/></Field>
        {lockedItem || duplicate ? null : draft.ref ? <InlineNotice title={draft.ref.kind === 'catalog' ? 'Catalog-linked observation' : 'Personal item observation'}>This records current inventory for the selected item.</InlineNotice> : editingName && <InlineNotice title="Unlisted item">Creates a custom item and records its stock. You can link it to Reference later.</InlineNotice>}
      </fieldset>
      {form.error && <div ref={form.errorRef} tabIndex={-1}><InlineNotice title="Observation not saved" tone="danger">{form.error} Your entered values remain in this form.</InlineNotice></div>}
      {!lockedItem && actions}
    </form>
  </Sheet>
}

function positionDraft(localData: LocalData, catalogs: readonly CatalogSnapshot[], position: InventoryPosition): InventoryDraft {
  return { name: position.observedName ?? entityName(localData, catalogs, position.ref), ref: position.ref, possession: position.possession, quantity: position.quantity, favorite: position.favorite, protectedQuantity: position.protectedQuantity, wishlist: position.wishlist, note: position.note, observedAt: position.observedAt }
}

export function StockObservationSheet({ localData, catalogs, item, onSave, onRetrySave }: {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly item: EntityRef
  readonly onSave: (target: StockTarget, draft: InventoryDraft, onRetainedFailure: () => void) => Promise<void>
  readonly onRetrySave: () => Promise<void>
}) {
  const navigation = useNavigation()
  // Keep the opening version through the optimistic write and any retained failure, including a first observation gaining an ID
  const [target] = useState(() => stockTarget(localData, catalogs, item))
  if (!target || navigation.route.query['library-mod']) return <Sheet open title="Stock unavailable" onClose={navigation.close}>
    <p>Select a Playthrough and open an item from your saved library to record stock.</p>
  </Sheet>
  const { position } = target
  const name = entityName(localData, catalogs, item)
  const playthrough = requirePlaythrough(localData, target.playthroughId)
  const initial = position ? positionDraft(localData, catalogs, position) : { ...blankDraft(), ref: item, name }
  const differentPin = position && entityDefinitionKey(item) !== entityDefinitionKey(position.ref)
  const identity = <div className="stock-item">
    <div className="icon-label"><DefinitionArtwork localData={localData} catalogs={catalogs} value={item}/><strong>{name}</strong></div>
    {initial.name !== name && <span>In Inventory as {initial.name}</span>}
    {differentPin && <span>Inventory uses another version of this item. Saving keeps that version.</span>}
  </div>
  return <InventoryForm title={position ? 'Edit stock' : 'Record stock'}
    description={`${playthrough.label} · Current inventory only`} initial={initial} lockedItem={identity}
    onRetrySave={onRetrySave} onSubmit={(draft, retain) => onSave(target, draft, retain)} submitLabel="Save observation"/>
}

function advanceCount(input: HTMLInputElement) {
  // The submit button is in the sheet footer. Form order includes that
  // button and skips the read-only items that have no count field
  const controls = Array.from(input.form!.elements).filter(element =>
    element instanceof HTMLInputElement || element instanceof HTMLButtonElement && element.type === 'submit',
  )
  const next = controls[controls.indexOf(input) + 1]
  if (next instanceof HTMLElement) next.focus()
}

function ShopBalance({ balance }: { balance: ReturnType<typeof remainingPurchases> }) {
  return <div className="gear-shop-balance" role="status">
    {!balance ? 'Check the counts to see what remains.' : <>
      <strong>{balance.copies ? `${copyLabel(balance.copies)} left to buy` : 'No missing copies here'}</strong>
      {balance.copies > 0 && (balance.cost === undefined ? 'Cost unavailable' : <Money copper={balance.cost} showCopperEquivalent/>)}
      {balance.protected > 0 && <span>{copyLabel(balance.protected)} still needed from protected stock</span>}
    </>}
  </div>
}

export function GearCountSheet({ localData, catalogs, list, onSave, onRetrySave }: {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly list?: GearCountList
  readonly onSave: SaveInventoryDraft<readonly ItemCount[]>
  readonly onRetrySave: () => Promise<void>
}) {
  const navigation = useNavigation()
  const id = useId()
  const first = useRef<HTMLInputElement>(null)
  const invalid = useRef<HTMLInputElement>(null)
  const fill = useRef<HTMLButtonElement>(null)
  const [values, setValues] = useState(() => list?.rows.map(() => '') ?? [])
  const review = list?.rows.map((row, index) => reviewGearCount(row.target, values[index]!)) ?? []
  // An exact count matching the saved value has nothing to save or discard
  const form = useInventoryDraftForm(JSON.stringify(review.map(row => row.change?.count ?? row.error)), onRetrySave)
  if (!list || list.workspace !== localData.id || list.playthrough !== localData.selectedPlaythroughId ||
      list.parent !== navigation.href({ ...navigation.route, overlays: [], query: {} })) {
    return <Sheet open title="Count gear" onClose={navigation.close}><p>Close this sheet and choose Count gear from the list you want to check.</p></Sheet>
  }
  const changes = review.flatMap(row => row.change ? [row.change] : [])
  const firstError = review.findIndex(row => row.error)
  const canSave = changes.length > 0 && firstError === -1
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (canSave) void form.save(retain => onSave(changes, retain), 'The gear counts could not be saved.')
  }
  const footer = <div className="stock-footer">
    {firstError !== -1 && <Button type="button" icon="warning" tone="quiet" onClick={() => invalid.current?.focus()}>Review invalid count</Button>}
    <InventoryDraftActions canSave={canSave} form={form} formId={id} submitLabel={`Save counts (${changes.length})`} warningTitle="Unsaved gear counts"/>
  </div>
  const firstEditable = list.rows.findIndex(row => row.target)
  const { shop } = list
  const balance = shop && firstError === -1 ? remainingPurchases(shop, new Map(changes.map(({ target, count }) => [entityDefinitionKey(target.ref), count]))) : undefined
  const fillTotals = () => {
    // A shop order covers the exact gap between total stock and demand,
    // so the full purchase reaches demand without consuming the reserve
    setValues(values.map((value, index) => {
      const row = list.rows[index]!
      return !value && row.order && row.target ? String(row.required) : value
    }))
    // WebKit can move focus offscreen when the fill button becomes disabled
    // The first field uses the error ref when its own value is invalid
    const field = first.current ?? invalid.current
    field?.focus({ preventScroll: true })
    field?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  }
  const context = `${requirePlaythrough(localData).label} · ${list.label}`
  return <Sheet open title={shop ? 'Review purchases' : 'Count gear'} description={shop ? `${shopName(shop.orders[0]!.offer)} · ${context}` : context} scrollOnShortScreens
    initialFocusRef={shop ? fill : first} onClose={form.close} onRequestClose={form.requestClose} footer={footer}>
    <form className="gear-counts" id={id} onSubmit={submit}>
      {shop ? <>
        <p>Enter your totals after shopping, including equipped gear. Blank fields keep the saved counts.</p>
        <div className="gear-shop-review">
          <Button type="button" tone="secondary" ref={fill} onClick={fillTotals} disabled={form.busy || form.retainedFailure || !list.rows.some((row, i) => row.target && !values[i])}>Fill planned totals</Button>
          <span>Assumes you bought every planned copy. Fills only blank fields.</span>
        </div>
        <ShopBalance balance={balance}/>
      </> : <p>Enter exact totals including equipped copies. Enter 0 for none. Leave a field blank to keep its saved stock.</p>}
      {list.partial && <p className="gear-warning">This list covers only the gear that could be counted.</p>}
      <fieldset className="inventory-draft-fields" disabled={form.busy || form.retainedFailure}>
        {list.rows.map(({ name, uses, required, target, ref, hint, order }, index) => {
          const position = target?.position
          const remaining = order && balance?.items.get(order.key)
          const error = review[index]?.error
          const details = `${id}-item-${index}`
          return <div className="gear-count" key={entityDefinitionKey(ref)}>
            <div className="gear-count__item" id={details}>
              <div className="icon-label"><DefinitionArtwork localData={localData} catalogs={catalogs} value={ref}/><strong><bdi>{name}</bdi></strong></div>
              <span>Need {required}{order && position?.quantity.kind === 'exact' ? ` · Saved ${position.quantity.value}` : target && ` · ${currentStock(position)}`}{position?.protectedQuantity ? ` · ${position.protectedQuantity} protected` : ''}</span>
              {remaining && <span className="gear-shop-plan">{remaining.missing ? <>
                {remaining.missing} still missing · {remaining.cost === undefined ? 'Cost unavailable' : <Money copper={remaining.cost}/>}
              </> : 'None missing'}</span>}
              {order && shopConditions(order.offer).map((condition, i) => <small key={i}>{condition}</small>)}
              <small>{uses}</small>
              {ref.kind === 'personal' ? <small>Personal item</small> : <DefinitionModLabel localData={localData} value={ref}/>}
              {position?.observedName && position.observedName !== name && <small>In Inventory as <bdi>{position.observedName}</bdi></small>}
              {position?.observedAt && <small>Observed on {position.observedAt.slice(0, 10)}</small>}
              {hint && <small>{hint}</small>}
            </div>
            {target && <label>Total owned
              <input ref={index === firstError ? invalid : index === firstEditable ? first : undefined} aria-label={`Total owned for ${name}`} autoComplete="off" inputMode="numeric"
                aria-describedby={error ? `${details} ${details}-error` : details} aria-invalid={Boolean(error)} value={values[index]}
                onKeyDown={event => {
                  // A phone keyboard's Next key must never commit a partial count
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                  event.preventDefault()
                  if (!error) advanceCount(event.currentTarget)
                }}
                onChange={event => setValues(values.map((value, i) => i === index ? event.target.value : value))}/>
            </label>}
            {error && <span className="gear-count__error" id={`${details}-error`} role="alert">{error}</span>}
          </div>
        })}
      </fieldset>
      <p>Saving keeps dates, notes and protected copies. Use Edit stock to change them.</p>
      {form.error && <div ref={form.errorRef} tabIndex={-1}><InlineNotice title="Counts not saved" tone="danger">{form.error} Your entries remain here.</InlineNotice></div>}
    </form>
  </Sheet>
}

function InventoryEventForm({ onRetrySave, onSubmit }: {
  readonly onRetrySave: () => Promise<void>
  readonly onSubmit: SaveInventoryDraft<InventoryEventDraft>
}) {
  const { options } = useDefinitionLibrary()
  const [draft, setDraft] = useState(EMPTY_EVENT_DRAFT)
  const form = useInventoryDraftForm(JSON.stringify(draft), onRetrySave)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void form.save(retain => onSubmit(draft, retain), 'The inventory event could not be saved.')
  }
  return <Sheet description="Record a historical event without adjusting current stock." onClose={form.close} onRequestClose={form.requestClose} open title="Record acquisition or loss"><form className="stack" onSubmit={submit}>
    <fieldset className="inventory-draft-fields stack" disabled={form.busy || form.retainedFailure}>
      <DefinitionPickerField allowedKinds={['item']} autoFocus hint="Choose an item or create a custom entry." label="Item reference" onChange={(ref) => { const option = findDefinitionOption(options, ref); setDraft({ ...draft, ref: ref ?? undefined, name: option?.name ?? draft.name }) }} routeKey="event-item-reference" value={draft.ref}/>
      <Field label="Item display name" required><input onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="Enter the observed item name" required value={draft.name}/></Field>
      <div className="grid-2"><Field label="Event"><Select onChange={(event) => setDraft({ ...draft, kind: event.target.value as InventoryEventKind })} value={draft.kind}><option value="acquired">Acquired</option><option value="lost">Lost</option></Select></Field><Field label="Amount certainty"><Select onChange={(event) => setDraft({ ...draft, quantity: event.target.value === 'known' ? { state: 'known', value: 1 } : { state: 'unknown' } })} value={draft.quantity.state === 'known' ? 'known' : 'unknown'}><option value="unknown">Amount unknown</option><option value="known">Known amount</option></Select></Field></div>
      {draft.quantity.state === 'known' && <Field hint="Amount gained or lost in this event." label="Amount"><input inputMode="numeric" min="1" onChange={(event) => setDraft({ ...draft, quantity: { state: 'known', value: event.target.valueAsNumber } })} required type="number" value={draft.quantity.value}/></Field>}
      <div className="grid-2"><Field label="Occurred on"><input onChange={(event) => setDraft({ ...draft, observedAt: event.target.value || undefined })} type="date" value={draft.observedAt ?? ''}/></Field><Field label="Event note"><input onChange={(event) => setDraft({ ...draft, note: event.target.value || undefined })} placeholder="Optional historical context" value={draft.note ?? ''}/></Field></div>
      <InlineNotice title="History does not change stock">This event does not change current stock. Update your inventory separately.</InlineNotice>
    </fieldset>
    {form.error && <div ref={form.errorRef} tabIndex={-1}><InlineNotice title="Event not saved" tone="danger">{form.error} Your entered values remain in this form.</InlineNotice></div>}
    <InventoryDraftActions canSave={Boolean(draft.name.trim())} form={form} submitLabel="Save event" warningTitle="Unsaved inventory event"/>
  </form></Sheet>
}

export interface InventoryViewProps {
  readonly activeParty?: PartyGear
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly onAdd: SaveInventoryDraft<InventoryDraft>
  readonly onUpdate: (positionId: string, draft: InventoryDraft, onRetainedFailure: () => void) => Promise<void>
  readonly onRecordEvent: SaveInventoryDraft<InventoryEventDraft>
  readonly onRetrySave: () => Promise<void>
  readonly onOpenData: () => void
}

function stringFacetValues(value: unknown) {
  return typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === 'string')
      : []
}

function categoryFacetValues(option: DefinitionOption | undefined) {
  return option ? personalDefinitionCategoryValues(option) : []
}

function categoryQueryValues(value: QueryValue | undefined) {
  if (value?.state === 'known') return stringFacetValues(value.value)
  if (value?.state === 'conflicting') return value.claims.flatMap((claim) => stringFacetValues(claim.value))
  return []
}

function categoryQueryValue(option: DefinitionOption | undefined): QueryValue {
  return option ? combineFacetKnowledge(personalDefinitionCategoryKnowledge(option)) : { state: 'unknown', reason: 'No linked definition category' }
}

interface ItemVisit {
  readonly positionId: InventoryPosition['id']
  readonly filtersOpen: boolean
}

export function InventoryView({ localData, catalogs, activeParty, onAdd, onUpdate, onRecordEvent, onRetrySave, onOpenData }: InventoryViewProps) {
  const navigation = useNavigation()
  const { options } = useDefinitionLibrary()
  const gameSetup = activeGameSetup(localData)
  const playthrough = requirePlaythrough(localData)
  const positions = useMemo(() => Object.values(playthrough.inventory), [playthrough.inventory])
  const demand = new Map(activeParty?.report.gear.items.map(item => [logicalEntityKey(localData, item.ref), item]))
  const memberName = activeParty && gearMemberLabel(localData, activeParty)
  const events = Object.values(playthrough.inventoryEvents).sort((left, right) => (right.observedAt ?? right.recordedAt).localeCompare(left.observedAt ?? left.recordedAt))
  const route = readInventoryRouteState()
  const [eventLimit, setEventLimit] = useState(100)
  const visitKey = JSON.stringify(['inventory-item', localData.id, playthrough.id])
  const [visit] = useState(() => typeof window === 'undefined' ? undefined : readRouteViewState<ItemVisit>(visitKey))
  const [filtersOpen, setFiltersOpen] = useState(visit?.filtersOpen === true)
  const returningItem = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!visit) return
    writeRouteViewState(visitKey, undefined)
    // A stock change in Reference can remove the edited row from an active filter
    const target = returningItem.current?.querySelector('a') ?? search.current
    target?.focus({ preventScroll: true })
  }, [visit, visitKey])
  const openItem = (route: AppRoute, positionId: InventoryPosition['id']) => {
    writeRouteViewState(visitKey, { positionId, filtersOpen } satisfies ItemVisit)
    if (!navigation.navigate(route)) writeRouteViewState(visitKey, undefined)
  }
  const inventoryFiltersId = useId()
  const activeFilterCount = Number(route.filter !== 'All') + route.categories.length + route.sources.length
  const page = navigation.route.page.page === 'inventory' ? navigation.route.page : { page: 'inventory', view: 'list' } as const
  const adding = page.view === 'new'
  const recordingEvent = page.view === 'event-new'
  const editing = page.view === 'edit' ? ownRecordValue(playthrough.inventory, page.positionId) : undefined
  const missingPosition = page.view === 'edit' && !editing
  const navigate = (next: InventoryPageRoute) => navigation.navigate({ ...navigation.route, page: next, overlays: [] })
  const referenceItems = useMemo(() => buildReferenceSearchItems(catalogs), [catalogs])
  const referenceByDefinition = useMemo(() => new Map(referenceItems.map((item) => [entityDefinitionKey({ kind: 'catalog', catalogId: item.catalog.id, catalogRevisionId: item.catalog.revisionId, entityId: item.entity.id }), item])), [referenceItems])
  const optionByDefinition = useMemo(() => new Map(options.map((option) => [option.key, option])), [options])
  const linkedReferenceItems = useMemo(() => {
    const linked = new Map<string, (typeof referenceItems)[number]>()
    for (const position of positions) {
      const item = referenceByDefinition.get(entityDefinitionKey(position.ref))
      if (item) linked.set(item.key, item)
    }
    return [...linked.values()]
  }, [positions, referenceByDefinition, referenceItems])
  const categoryGroups = useMemo(() => groupCategoryFacetValues(positions.map((position) => {
    const key = entityDefinitionKey(position.ref)
    return position.ref.kind === 'catalog' ? categoryQueryValues(referenceByDefinition.get(key)?.projection.category) : categoryFacetValues(optionByDefinition.get(key))
  })), [optionByDefinition, positions, referenceByDefinition])
  const sourceOptions = useMemo(() => {
    const imported = buildFacetOptions(linkedReferenceItems, 'source')
    const personalCount = positions.filter((position) => position.ref.kind === 'personal').length
    return personalCount ? [{ value: 'Personal entry', count: personalCount }, ...imported] : imported
  }, [linkedReferenceItems, positions])
  const updateRoute = useCallback((change: Partial<InventoryRouteState>, mode: 'push' | 'replace' = 'replace') => {
    commitInventoryRouteState({ ...route, ...change }, mode)
  }, [route])
  const updateFilter = useCallback((change: Partial<InventoryRouteState>, mode: 'push' | 'replace' = 'replace') => updateRoute({ ...change, resultLimit: INVENTORY_PAGE_SIZE }, mode), [updateRoute])
  const partition = useMemo(() => {
    const children: QueryNode[] = []
    for (const token of route.query.trim().split(/\s+/).filter(Boolean)) children.push({ kind: 'predicate', field: 'text', operator: 'contains', value: token })
    if (route.filter === 'Owned') children.push({ kind: 'predicate', field: 'possession', operator: 'eq', value: 'owned' })
    if (route.filter === 'Unknown') children.push({ kind: 'or', children: [{ kind: 'predicate', field: 'possession', operator: 'eq', value: 'unknown' }, { kind: 'predicate', field: 'quantityKind', operator: 'eq', value: 'unknown' }] })
    if (route.filter === 'Wishlist') children.push({ kind: 'predicate', field: 'wishlist', operator: 'eq', value: true })
    if (route.filter === 'Protected') children.push({ kind: 'predicate', field: 'protectedQuantity', operator: 'gt', value: 0 })
    if (route.categories.length) children.push({ kind: 'or', children: route.categories.map((value) => ({ kind: 'predicate', field: 'category', operator: 'eq', value })) })
    if (route.sources.length) children.push({ kind: 'or', children: route.sources.map((value) => ({ kind: 'predicate', field: 'source', operator: 'eq', value })) })
    const tree: QueryNode = { kind: 'and', children }
    return partitionQuery(positions, tree, (position): QueryRecord => {
      const reference = referenceByDefinition.get(entityDefinitionKey(position.ref))
      const personalDefinition = position.ref.kind === 'personal' ? optionByDefinition.get(entityDefinitionKey(position.ref)) : undefined
      const name = position.observedName ?? entityName(localData, catalogs, position.ref)
      const referenceText = reference ? `${reference.entity.name} ${reference.entity.aliases.join(' ')} ${reference.entity.rawDescription ?? ''}` : personalDefinition ? `${personalDefinition.name} ${personalDefinition.aliases.join(' ')} ${personalDefinition.description ?? ''} ${categoryFacetValues(personalDefinition).map(referenceCategoryLabel).join(' ')}` : ''
      return {
        text: { state: 'known', value: `${name} ${referenceText}` },
        possession: { state: 'known', value: position.possession },
        quantityKind: { state: 'known', value: position.quantity.kind },
        wishlist: { state: 'known', value: position.wishlist },
        protectedQuantity: { state: 'known', value: position.protectedQuantity },
        category: reference?.projection.category ?? categoryQueryValue(personalDefinition),
        source: position.ref.kind === 'personal' ? { state: 'known', value: ['Personal entry'] } : reference?.projection.source ?? { state: 'unknown', reason: 'No linked catalog source' },
      }
    })
  }, [catalogs, optionByDefinition, positions, localData, referenceByDefinition, route])
  const visible = [...partition.confirmed, ...partition.possible]

  return <>
    <ScreenHeader actions={<><Button icon="plus" onClick={() => navigate({ page: 'inventory', view: 'new' })}>Add item</Button><Button onClick={() => navigate({ page: 'inventory', view: 'event-new' })} tone="secondary">Record event</Button><Button icon="upload" onClick={onOpenData} tone="secondary">Import</Button></>} className="inventory-heading" description="Track equipment, consumables, and available copies." eyebrow="Items & equipment" title="Inventory"/>
    {missingPosition && <InlineNotice title="Inventory entry unavailable" tone="warning">This item is missing from the active Playthrough. Check that you selected the right Playthrough. <Button onClick={() => navigate({ page: 'inventory', view: 'list' })} tone="quiet">Return to inventory</Button></InlineNotice>}
    {activeParty && <GearCheck localData={localData} catalogs={catalogs} source={activeParty}/>}
    {positions.length === 0 ? <EmptyState className="empty-state--inventory" aside={<><strong>Not sure how many you own?</strong>Leave the quantity unknown until you check it in game.</>} description="Add an item after checking what you own in game." icon="chest" title="Record your first item"><Button icon="plus" onClick={() => navigate({ page: 'inventory', view: 'new' })}>Add an item</Button><Button icon="upload" onClick={onOpenData} tone="secondary">Import a record</Button></EmptyState> : <div className="panel">
      <div className="panel__header toolbar inventory-toolbar"><div className="search-field"><Icon name="search"/><input ref={search} aria-label="Search inventory" onChange={(event) => updateFilter({ query: event.target.value })} placeholder="Search items" title="Search names and linked descriptions" type="search" value={route.query}/></div><Button aria-controls={inventoryFiltersId} aria-expanded={filtersOpen} className="inventory-filter-toggle" onClick={() => setFiltersOpen(open => !open)} tone="secondary" type="button">Filters <Badge>{activeFilterCount} active</Badge></Button><div className="cluster inventory-match-count"><Badge tone="neutral">{partition.confirmed.length} matches</Badge>{partition.possible.length > 0 && <Badge tone="neutral">{partition.possible.length} possible matches</Badge>}</div></div>
      <div className={`panel__body inventory-facets${filtersOpen ? ' is-open' : ''}`} id={inventoryFiltersId}><fieldset className="inventory-facets__state"><legend>Inventory state</legend><div className="filter-chips inventory-state-filters">{filters.map((value) => <button aria-pressed={route.filter === value} className="filter-chip" key={value} onClick={() => updateFilter({ filter: value }, 'push')} type="button">{value}</button>)}</div></fieldset>{categoryGroups.length > 0 && <FacetDropdown allLabel="All categories" groupLabel="Inventory category filters" label="Linked category" onClear={() => updateFilter({ categories: [] }, 'push')} onToggle={(value) => updateFilter({ categories: toggleValue(route.categories, value) }, 'push')} options={categoryGroups} searchLabel="Search inventory categories" selected={route.categories}/>} {sourceOptions.length > 0 && <FacetDropdown allLabel="All sources" formatOption={sourceDisplay} groupLabel="Inventory source filters" label="Linked source" onClear={() => updateFilter({ sources: [] }, 'push')} onToggle={(value) => updateFilter({ sources: toggleValue(route.sources, value) }, 'push')} options={sourceOptions} searchLabel="Search inventory sources" selected={route.sources}/>}</div>
      {visible.length ? <><ul aria-live="polite" className="list">{visible.slice(0, route.resultLimit).map((position) => {
        const name = position.observedName ?? entityName(localData, catalogs, position.ref)
        const tone = position.possession === 'owned' ? 'positive' : 'neutral'
        const key = entityDefinitionKey(position.ref)
        const linked = position.ref.kind === 'personal' ? optionByDefinition.has(key) : referenceByDefinition.has(key)
        const gear = demand.get(logicalEntityKey(localData, position.ref))
        return <li className="list-row inventory-row" key={position.id}>
          <div className="list-row__primary">
            <div className="definition-badge-heading">
              <strong className="icon-label inventory-item-label" ref={visit?.positionId === position.id ? returningItem : undefined}>
                <DefinitionArtwork catalogs={catalogs} localData={localData} value={position.ref}/>
                {linked ? <NavigationLink className="inventory-item-label__name" route={routeForSearchTarget({ kind: 'definition', ref: position.ref })}
                  onNavigate={route => openItem(route, position.id)}>{name}</NavigationLink> : <span className="inventory-item-label__name">{name}</span>}
              </strong>
              <DefinitionModLabel localData={localData} gameSetup={gameSetup} value={position.ref}/>
            </div>
            {gear && memberName && <small>Party needs {gear.required} · {gearMembers(gear, memberName)}{usesOtherVersion(gear, position.ref) && ' · Stock shared across versions'}</small>}
            {(position.ref.kind === 'personal' || position.observedAt) && <small>{[position.ref.kind === 'personal' ? 'Personal entry' : undefined, position.observedAt ? `Observed ${formatRelativeDate(position.observedAt)}` : undefined].filter(Boolean).join(' · ')}</small>}
          </div>
          <div className="inventory-counts">
            <Badge tone={tone}>{position.possession === 'owned' ? 'Owned' : position.possession === 'notOwned' ? 'Not owned' : 'Possession unknown'}</Badge>
            <div className="list-row__fact inventory-quantity">
              <strong><span className="sr-only">Quantity: </span>{position.quantity.kind === 'exact' ? <><span aria-hidden="true">×</span>{position.quantity.value}</> : position.quantity.kind === 'atLeast' ? <><span aria-hidden="true">≥</span><span className="sr-only">At least </span>{position.quantity.value}</> : 'Count unknown'}</strong>
              <div className="inventory-policies">
                {position.quantity.kind === 'atLeast' && <small>At least</small>}
                {position.protectedQuantity > 0 && <small><Icon name="shield"/>{position.protectedQuantity} protected</small>}
                {position.favorite && <small><Icon name="spark"/>Favorite</small>}
                {position.wishlist && <small><Icon name="chest"/>Wishlist</small>}
              </div>
            </div>
          </div>
          <div className="list-row__action"><IconButton icon="edit" label={`Edit ${name}`} onClick={() => navigate({ page: 'inventory', view: 'edit', positionId: position.id })}/></div>
        </li>
      })}</ul>{visible.length > route.resultLimit && route.resultLimit < ROUTE_MAX_RESULT_LIMIT && <div className="panel__body"><Button onClick={() => updateRoute({ resultLimit: Math.min(ROUTE_MAX_RESULT_LIMIT, route.resultLimit + INVENTORY_PAGE_SIZE) })} tone="secondary">Show {Math.min(INVENTORY_PAGE_SIZE, visible.length - route.resultLimit)} more</Button></div>}{visible.length > ROUTE_MAX_RESULT_LIMIT && route.resultLimit >= ROUTE_MAX_RESULT_LIMIT && <div className="panel__body"><InlineNotice title="Inventory display limit reached">Refine the name, category, source, or inventory-state filters to reach entries beyond the first {ROUTE_MAX_RESULT_LIMIT.toLocaleString()} matches.</InlineNotice></div>}</> : <div className="panel__body"><InlineNotice title="No matching entries">Try another search or change the filters. Items with unknown details may still match.</InlineNotice></div>}
    </div>}
    <section className="panel inventory-history" style={{ marginTop: 18 }}><div className="panel__header"><div><h2>Acquisition & loss history</h2><p>Events do not change current stock</p></div><Button onClick={() => navigate({ page: 'inventory', view: 'event-new' })} tone="secondary">Record event</Button></div>{events.length ? <><ul className="list">{events.slice(0, eventLimit).map((entry) => <li className="list-row" key={entry.id}><div className="list-row__primary"><div className="definition-badge-heading"><strong>{entry.observedName ?? entityName(localData, catalogs, entry.ref)}</strong><DefinitionModLabel localData={localData} gameSetup={gameSetup} value={entry.ref}/></div><small>{formatRelativeDate(entry.observedAt)} · Recorded {formatRelativeDate(entry.recordedAt)}</small></div><Badge tone={entry.kind === 'acquired' ? 'positive' : 'warning'}>{entry.kind === 'acquired' ? 'Acquired' : 'Lost'}</Badge><div className="list-row__fact"><strong>{knowledgeLabel(entry.quantity, (value) => `${value}`)}</strong><small>{entry.quantity.state === 'known' ? 'Recorded amount' : 'Amount unknown'}</small></div><div className="list-row__fact">{entry.note}</div></li>)}</ul>{events.length > eventLimit && <div className="panel__body"><Button onClick={() => setEventLimit((value) => value + 100)} tone="secondary">Show 100 more events</Button></div>}</> : <div className="panel__body"><InlineNotice title="No acquisition or loss events">No gains or losses recorded.</InlineNotice></div>}</section>
    {adding && <InventoryForm description="Record what you own in game." key="new" onRetrySave={onRetrySave} onSubmit={onAdd} submitLabel="Add item" title="Add inventory item"/>}
    {editing && <InventoryForm positionId={editing.id} description="Updates current stock without adding a gain or loss event." initial={positionDraft(localData, catalogs, editing)} key={editing.id} onRetrySave={onRetrySave} onSubmit={(draft, retain) => onUpdate(editing.id, draft, retain)} submitLabel="Save observation" title="Edit inventory observation"/>}
    {recordingEvent && <InventoryEventForm onRetrySave={onRetrySave} onSubmit={onRecordEvent}/>}
  </>
}
