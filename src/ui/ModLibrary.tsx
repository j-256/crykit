import { useOptionalWorkspace } from './workspace-context'
import { Sources } from './Sources'
import { projectModAvailability } from '../catalog/mods'
import { modState, modListPriority } from '../domain/mods'
import { modIsInReference } from '../domain/reference-library'
import { useEffect, useMemo, useRef, useState } from 'react'
import { bundledModDefinitionCount, type BundledLibraryMod, type ModLibraryCard, type ModRevision } from '../domain/mod-library'
import { bundledModEditableSource } from '../catalog/mod-library'
import type { CatalogId } from '../domain/types'
import { Badge, Button, Field, InlineNotice } from './components'
import { useDefinitionLibrary } from './definitions'
import { useNavigation } from './navigation'
import type { SaveModToLibrary } from './ModInspectorView'
import { readModFile } from './mod-inspector/import-file'
import { buildModLibraryCards, DEFAULT_IMPORT_IN_REFERENCE } from './mod-library-data'
import { CRYSTAL_PROJECT_WORKSHOP_URL, steamWorkshopItemUrl } from '../domain/mod-workshop'
import './mod-library.css'
import { formatAppError } from './model'
import { Icon } from './icons'
import { previewModFolder, type FolderImportPreview as FolderPreview, type FolderSelection } from '../workspace/folder-import'
import { FolderImportPreview } from './mods/FolderImportPreview'
import type { LibraryImportReceipt } from '../workspace/mod-repository'

export type SetModReference = (modId: string, included: boolean) => Promise<void>

type ReferenceFeedback = { readonly cardId: string; readonly included: boolean } & (
  { readonly status: 'failed'; readonly message: string } |
  { readonly status: 'saved'; readonly warnings: readonly string[] }
)
const MOD_LIBRARY_STATE_LABELS = Object.freeze({ enabled: 'Enabled', disabled: 'Disabled', unknown: 'Enabled status not recorded', conflicting: 'Enabled status has conflicting records' })

function SavedRevision({ revision, busy, onEdit }: { readonly revision: ModRevision; readonly busy: boolean; readonly onEdit: (revision: ModRevision) => void }) {
  return <div className="split mod-library__revision">
    <div><Badge>Saved version</Badge><Sources anchor={<strong>{revision.declaredVersion ? `Version ${revision.declaredVersion}` : 'Version unspecified'}</strong>} label={`Sources for saved ${revision.title} version ${revision.declaredVersion ?? 'unspecified'}`}><p>Source {revision.payloadChecksum} · Editor format {revision.editorVersion ?? 'unknown'}</p></Sources><p>{Object.keys(revision.catalog.entities).length} catalog definitions</p></div>
    <Button disabled={busy} onClick={() => onEdit(revision)} tone="secondary">Edit this version</Button>
  </div>
}

function ModCard({ card, busy, referenceFeedback, onBrowse, onToggleReference, onEdit, onEditBundled, onImport }: { readonly card: ModLibraryCard; readonly busy: boolean; readonly referenceFeedback?: ReferenceFeedback; readonly onBrowse: () => void; readonly onToggleReference: (included?: boolean) => void; readonly onEdit: (revision: ModRevision) => void; readonly onEditBundled: (mod: BundledLibraryMod) => void; readonly onImport: (file: File, catalogId: CatalogId) => void }) {
  const navigation = useNavigation()
  const input = useRef<HTMLInputElement>(null)
  const feedbackRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const feedback = feedbackRef.current
    if (!referenceFeedback || !feedback) return
    const saveAlert = document.querySelector<HTMLElement>('.global-save-alert')
    const reveal = () => {
      feedback.style.setProperty('--reference-feedback-alert-height', `${saveAlert?.getBoundingClientRect().height ?? 0}px`)
      feedback.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    }
    reveal()
    if (!saveAlert) return
    const observer = new ResizeObserver(reveal)
    observer.observe(saveAlert)
    // A shorter phone viewport can cover Retry without reflowing the sticky alert
    const scroller = feedback.closest('main')
    if (scroller) observer.observe(scroller)
    return () => observer.disconnect()
  }, [referenceFeedback])
  const mod = card.project
  const saved = mod?.revisions[0]
  const bundled = mod?.bundled[0]
  const sourceCount = bundled ? bundledModDefinitionCount(bundled) : 0
  const unloadedSource = !saved && sourceCount > 0
  const bundledSource = Boolean(bundled && (!saved || mod?.bundled.some(source => source.payloadChecksum === saved.payloadChecksum)))
  const workshop = steamWorkshopItemUrl(mod?.revisions.find(revision => revision.steamWorkshopFileId)?.steamWorkshopFileId ?? mod?.bundled.find(revision => revision.steamWorkshopFileId)?.steamWorkshopFileId)
  const version = saved?.declaredVersion ?? bundled?.declaredVersion
  const sourceName = card.catalogNames[0] ?? card.title
  const { localData } = useDefinitionLibrary()
  const setup = localData.planningGameSetupRevisionId ? localData.gameSetups[localData.planningGameSetupRevisionId] : undefined
  const availability = mod ? projectModAvailability(mod.id, card.title, setup) : { requiredMod: card.title, state: modState(setup, sourceName) }
  const inReference = modIsInReference(localData, card)
  const setupStatus = MOD_LIBRARY_STATE_LABELS[availability.state]
  return <section aria-label={card.title} data-mod-state={availability.state} className="panel mod-library__card"><div className="panel__body stack">
    <div className="mod-library__identity"><Icon name="layers"/><div><div className="mod-library__title"><h3>{card.title}</h3><Badge tone={mod ? 'info' : 'neutral'}>{bundledSource ? 'Bundled JSON' : saved ? 'Imported JSON' : 'Mod JSON unavailable'}</Badge></div><p className="mod-library__summary">{bundledSource && bundled?.author && `By ${bundled.author} · `}{unloadedSource ? <>{sourceCount} definitions in bundled JSON{card.entryCount > 0 && ` · ${card.entryCount} existing catalog ${card.entryCount === 1 ? 'entry' : 'entries'}`}</> : card.entryCount ? `${card.entryCount} catalog ${card.entryCount === 1 ? 'entry' : 'entries'}` : bundledSource && !sourceCount ? 'No Reference definitions' : 'No catalog entries yet'}{mod && ` · ${version ? `Version ${version}` : 'Version unspecified'}`}</p></div></div>
    <div className="mod-library__status"><span className="icon-label"><Icon name={inReference ? 'book' : 'archive'}/>{inReference ? 'In Reference' : 'Not in Reference'}</span><span>Game Setup: <Badge tone={availability.state === 'enabled' ? 'positive' : availability.state === 'conflicting' ? 'warning' : 'neutral'}>{setupStatus}</Badge></span></div>
    <div className="cluster mod-library__actions">
      <Button disabled={(!card.entryCount && !unloadedSource) || busy} icon="book" onClick={onBrowse}>View catalog entries</Button>
      <Button aria-pressed={inReference} disabled={(!card.entryCount && !unloadedSource) || busy} onClick={() => onToggleReference()} tone="secondary" icon={inReference ? 'close' : 'plus'}>{inReference ? 'Remove from Reference' : 'Add to Reference'}</Button>
    </div>
    {bundledSource && !sourceCount && <p className="field__hint">Preview this mod in World Map or enable it in Game Setup.</p>}
    {!mod && <p className="field__hint">Add items, classes, or skills from what you see in-game. Missing facts can stay unknown.</p>}
    <div className="cluster mod-library__secondary-actions">
      <Button disabled={busy} onClick={() => navigation.navigate({ page: { page: 'mods', view: 'library' }, overlays: [{ kind: 'definition-editor', mode: 'new' }], query: { mod: [sourceName], ...(mod ? { 'mod-project': [mod.id] } : {}) } })} tone="secondary" icon="plus">Add catalog entry</Button>
      {mod && <><Button disabled={busy} onClick={() => saved ? onEdit(saved) : bundled && onEditBundled(bundled)} tone="secondary" icon="edit">Edit mod JSON</Button><Button disabled={busy} onClick={() => input.current?.click()} tone="secondary" icon="upload">Import updated version</Button><input ref={input} type="file" accept=".json,application/json" className="sr-only" aria-label={`Updated JSON for ${card.title}`} disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onImport(file, mod.id) }}/></>}
    </div>
    {referenceFeedback && <div className="mod-library__feedback" ref={feedbackRef}>{referenceFeedback.status === 'failed'
      ? <InlineNotice title="Reference not changed" tone="danger"><p>{referenceFeedback.message}</p><p>Your previous Reference membership is unchanged.</p><Button disabled={busy} onClick={() => onToggleReference(referenceFeedback.included)} tone="secondary" type="button">Retry Reference change</Button></InlineNotice>
      : <InlineNotice title={referenceFeedback.included ? 'Added to Reference' : 'Removed from Reference'} tone="positive"><p>{referenceFeedback.included ? 'These entries are included in Reference.' : 'These entries are hidden from Reference. Saved builds and mod settings are kept.'}</p>{referenceFeedback.warnings.length > 0 && <details><summary>Import notes</summary><ul>{referenceFeedback.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}</InlineNotice>}</div>}
    {workshop && <a className="mod-library__workshop" href={workshop} target="_blank" rel="noopener noreferrer" aria-label={`View ${card.title} on Steam Workshop`}>View on Steam Workshop</a>}
    {mod && <details className="mod-library__versions"><summary>Versions</summary><div className="stack">
      <p className="field__hint">Choose a version in Game Setup to use it for planning. Existing Builds keep their versions. Custom artwork is separate from the JSON.</p>
      {mod.revisions.map(revision => <SavedRevision key={revision.catalogRevisionId} revision={revision} busy={busy} onEdit={onEdit}/>)}
      {mod.bundled.map(source => <div className="split mod-library__revision" key={source.sourceDigest}><div><Badge tone="info">Bundled version</Badge><Sources anchor={<strong>{source.declaredVersion ? `Version ${source.declaredVersion}` : 'Version unspecified'}</strong>} label={`Sources for bundled ${source.title} version ${source.declaredVersion ?? 'unspecified'}`}><p>Source {source.sourceDigest} · Editor format {source.editorVersion}</p></Sources><p>{bundledModDefinitionCount(source)} supported model records · Full project JSON</p></div><Button disabled={busy} onClick={() => onEditBundled(source)} tone="secondary">Edit bundled copy</Button></div>)}
    </div></details>}
  </div></section>
}

export function ModLibrary({ onOpenEditor, onEdit, onEditBundled, onImport, onConfirmFolder, onSetReference }: { readonly onOpenEditor: () => void; readonly onEdit: (revision: ModRevision) => Promise<void>; readonly onEditBundled: (mod: BundledLibraryMod) => Promise<void>; readonly onImport: SaveModToLibrary; readonly onConfirmFolder: (preview: FolderPreview, selection: FolderSelection) => Promise<readonly LibraryImportReceipt[]>; readonly onSetReference: SetModReference }) {
  const workspace = useOptionalWorkspace()
  const library = useDefinitionLibrary()
  const catalogs = library.catalogs
  const cards = useMemo(() => buildModLibraryCards(catalogs, library.options, library.localData), [catalogs, library.options, library.localData])
  const navigation = useNavigation()
  const input = useRef<HTMLInputElement>(null)
  const filesInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  useEffect(() => { folderInput.current?.setAttribute('webkitdirectory', '') }, [])
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<string>()
  const [referenceFeedback, setReferenceFeedback] = useState<ReferenceFeedback | undefined>(() => {
    const retry = workspace?.readReferenceRetry()
    return retry && { ...retry, status: 'failed' }
  })
  const [result, setResult] = useState<{ readonly saved: Awaited<ReturnType<SaveModToLibrary>>; readonly futureDefault: boolean } | undefined>(() => workspace?.readModLibraryResult())
  const [selectedImport, setSelectedImport] = useState<{ readonly file: File; readonly catalogId?: CatalogId }>()
  const [folderPreview, setFolderPreview] = useState<FolderPreview>()
  const [folderResult, setFolderResult] = useState<string>()
  const [includeInReference, setIncludeInReference] = useState<boolean>(DEFAULT_IMPORT_IN_REFERENCE)
  const [futureDefault, setFutureDefault] = useState(false)
  const [query, setQuery] = useState('')
  const busy = Boolean(pending)
  const directorySupported = typeof document !== 'undefined' && 'webkitdirectory' in document.createElement('input')
  const selectImport = (file: File, catalogId?: CatalogId) => {
    workspace?.clearModLibraryResult()
    setFolderPreview(undefined)
    setSelectedImport({ file, catalogId })
    setIncludeInReference(DEFAULT_IMPORT_IN_REFERENCE)
    setFutureDefault(false)
  }
  const cancelImport = () => setSelectedImport(undefined)
  const selectFolderFiles = async (files: readonly File[]) => {
    if (!files.length) return
    workspace?.clearModLibraryResult()
    setSelectedImport(undefined); setFolderPreview(undefined); setFolderResult(undefined); setError(undefined); setPending('Reviewing selected files...')
    try {
      setFolderPreview(await previewModFolder(files.map(file => ({ relativePath: file.webkitRelativePath || file.name, file }))))
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The selected files could not be reviewed.') }
    finally { setPending(undefined) }
  }
  const confirmFolder = async (selection: FolderSelection) => {
    if (!folderPreview) return
    setError(undefined); setPending('Saving selected mod files...')
    try {
      const receipts = await onConfirmFolder(folderPreview, selection)
      const receipt = receipts[0]
      const excluded = receipt?.excludedArtwork ?? []
      setFolderResult(`${receipt?.filename ?? 'The selected JSON'} was saved to your library.${receipt?.savedArtworkCount ? ` ${receipt.savedArtworkCount} companion image${receipt.savedArtworkCount === 1 ? '' : 's'} saved privately.` : ''}${excluded.length ? ` ${excluded.length} image${excluded.length === 1 ? ' was' : 's were'} excluded: ${excluded.map(value => `${value.relativePath} (${value.reason})`).join('; ')}.` : ''}`)
      setFolderPreview(undefined)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The selected revision could not be saved.') }
    finally { setPending(undefined) }
  }
  const toggleReference = async (card: ModLibraryCard, included = !modIsInReference(library.localData, card)) => {
    workspace?.clearModLibraryResult()
    workspace?.rememberReferenceRetry(undefined)
    setPending(included ? 'Adding mod to Reference...' : 'Removing mod from Reference...'); setError(undefined); setReferenceFeedback(undefined); setResult(undefined)
    try {
      const mod = card.project
      const bundled = mod?.bundled[0]
      let warnings: readonly string[] = []
      if (!included || card.entryCount > 0) await onSetReference(card.id, included)
      else if (bundled && mod && !mod.revisions.length) {
        const source = await bundledModEditableSource(bundled)
        warnings = (await onImport(source.text, source.filename, { catalogId: bundled.id, catalogRevisionId: bundled.revisionId }, true)).warnings
      }
      setReferenceFeedback({ cardId: card.id, included, status: 'saved', warnings })
    } catch (reason) {
      const retry = { cardId: card.id, included, message: formatAppError(reason, 'Reference membership could not be changed.') }
      if (!workspace || workspace.isCurrent()) { workspace?.rememberReferenceRetry(retry); setReferenceFeedback({ ...retry, status: 'failed' }) }
    }
    finally { setPending(undefined) }
  }
  const edit = async (open: () => Promise<void>) => {
    workspace?.clearModLibraryResult()
    setPending('Opening mod JSON...'); setError(undefined); setResult(undefined)
    try { await open() } catch (reason) { setError(reason instanceof Error ? reason.message : 'The mod revision could not be opened.') }
    finally { setPending(undefined) }
  }
  const importFile = async () => {
    if (!selectedImport) return
    setPending('Importing mod...'); setError(undefined); setResult(undefined)
    try {
      const saved = await onImport(await readModFile(selectedImport.file), selectedImport.file.name, selectedImport.catalogId, includeInReference, futureDefault)
      setResult({ saved, futureDefault })
      cancelImport()
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'The mod revision could not be imported.') }
    finally { setPending(undefined) }
  }
  const search = query.trim().toLocaleLowerCase()
  const setup = library.localData.planningGameSetupRevisionId ? library.localData.gameSetups[library.localData.planningGameSetupRevisionId] : undefined
  const cardPriority = (card: ModLibraryCard) => modListPriority(card.project ? projectModAvailability(card.project.id, card.title, setup) : { requiredMod: card.title, state: modState(setup, card.catalogNames[0] ?? card.title) })
  const visible = cards.filter(card => [card.title, card.id, ...card.catalogNames].some(value => value.toLocaleLowerCase().includes(search))).sort((a, b) => cardPriority(a) - cardPriority(b))
  const hasMods = cards.length > 0
  const importButton = <Button disabled={busy} onClick={() => input.current?.click()} icon="upload" tone={hasMods ? 'secondary' : 'primary'}>Import mod</Button>
  const artworkImportButtons = <>
    {directorySupported && <Button disabled={busy} onClick={() => folderInput.current?.click()} icon="upload" tone="secondary">Choose folder</Button>}
    <Button disabled={busy} onClick={() => filesInput.current?.click()} icon="upload" tone="secondary">Choose files</Button>
  </>
  return <div className="stack mod-library">
    <h2 className="sr-only">Mod library</h2>
    {!hasMods && <section className="panel"><div className="panel__body mod-library__import">
      <div>
        <h3>No mods in your library yet</h3>
        <p>Import a Crystal Edit mod JSON to save it in this workspace.</p>
      </div>
      <div className="cluster">{importButton}</div>
      <details className="mod-library__artwork-import">
        <summary>Import JSON with artwork</summary>
        <div className="cluster">{artworkImportButtons}</div>
      </details>
    </div></section>}
    <div className={hasMods ? 'mod-library__toolbar' : undefined}>
      {hasMods && <Field label="Search mods"><input ref={searchInput} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Mod name or project ID"/></Field>}
      <div className="cluster mod-library__tools">
        {hasMods && <>{importButton}{artworkImportButtons}</>}
        <Button disabled={busy} onClick={onOpenEditor} tone="secondary">Open mod editor</Button>
        <Button disabled={busy} onClick={() => navigation.navigate({ page: { page: 'settings', section: 'game-setup' }, overlays: [], query: {} })} tone="secondary">Game Setups</Button>
      </div>
    </div>
    <input ref={input} type="file" accept=".json,application/json" className="sr-only" aria-label="Import mod JSON" disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) selectImport(file) }}/>
    <input ref={folderInput} type="file" multiple className="sr-only" aria-label="Import mod folder" disabled={busy} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void selectFolderFiles(files) }}/>
    <input ref={filesInput} type="file" multiple accept=".json,.png,.jpg,.jpeg" className="sr-only" aria-label="Import mod files" disabled={busy} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void selectFolderFiles(files) }}/>
    {folderPreview && <FolderImportPreview preview={folderPreview} busy={busy} onConfirm={selection => void confirmFolder(selection)} onCancel={() => setFolderPreview(undefined)}/>}
    {selectedImport && <section aria-label="Import mod choices" className="panel"><div className="panel__body mod-library__import">
      <div>
        <h3>Add {selectedImport.file.name}</h3>
        <p>The JSON is saved privately in this workspace. Existing Builds and Teams keep their saved mod versions.</p>
      </div>
      <div>
        <label className="check-row"><input checked={includeInReference} disabled={busy} onChange={event => setIncludeInReference(event.target.checked)} type="checkbox"/><span>Add this mod to Reference</span></label>
        <label className="check-row"><input checked={futureDefault} disabled={busy} onChange={event => setFutureDefault(event.target.checked)} type="checkbox"/><span>Enable this version for new Game Setups</span></label>
      </div>
      <div className="cluster">
        <Button disabled={busy} onClick={() => void importFile()} icon="upload">{pending ? 'Adding...' : 'Add mod JSON'}</Button>
        <Button disabled={busy} onClick={cancelImport} tone="quiet">Cancel</Button>
      </div>
    </div></section>}
    <p className="field__hint mod-library__help">Add to Reference makes a mod browsable. Choose mods changes your Game Setup. Neither changes your game or saved Builds.</p>
    <div className="mod-library__links"><a href={CRYSTAL_PROJECT_WORKSHOP_URL} target="_blank" rel="noopener noreferrer" aria-label="Browse Crystal Project's Steam Workshop">Find mods on Steam Workshop</a>{visible.length > 0 && <span>Enabled mods appear first.</span>}</div>
    {pending && <p role="status">{pending}</p>}
    {error && <InlineNotice title="Mod operation failed" tone="danger">{error}</InlineNotice>}
    {folderResult && <InlineNotice title="Mod source saved" tone="positive">{folderResult}</InlineNotice>}
    {result && <InlineNotice title={result.saved.unchanged ? 'This mod revision is already saved' : 'Mod revision saved to CryKit'} tone="positive"><p>{result.saved.title}. {result.futureDefault ? 'New Game Setups will use this version.' : 'Select this version in a Game Setup to use it.'}</p>{result.saved.warnings.length > 0 && <details><summary>Import notes</summary><ul>{result.saved.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}</InlineNotice>}
    {visible.map(card => <ModCard key={card.id} card={card} busy={busy} referenceFeedback={referenceFeedback?.cardId === card.id ? referenceFeedback : undefined} onBrowse={() => navigation.navigate({ page: { page: 'reference', view: 'list' }, overlays: [], query: { 'library-mod': [card.id], audience: ['alternatives'] } })} onToggleReference={included => void toggleReference(card, included)} onEdit={revision => void edit(() => onEdit(revision))} onEditBundled={source => void edit(() => onEditBundled(source))} onImport={selectImport}/>)}
    {hasMods && !visible.length && <div className="cluster">
      <p role="status">No mods match this search.</p>
      <Button tone="secondary" onClick={() => { setQuery(''); searchInput.current?.focus() }}>Clear search</Button>
    </div>}
  </div>
}
