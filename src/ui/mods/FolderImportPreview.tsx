import { useState } from 'react'
import type { FolderImportPreview as FolderPreview, FolderSelection } from '../../workspace/folder-import'
import { Button } from '../components'
import { DEFAULT_IMPORT_IN_REFERENCE } from '../mod-library-data'

const formatSize = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`
const candidateKey = (sourceId: string, relativePath: string) => JSON.stringify([sourceId, relativePath])

export function FolderImportPreview({ preview, busy, onConfirm, onCancel }: { readonly preview: FolderPreview; readonly busy: boolean; readonly onConfirm: (selection: FolderSelection) => void; readonly onCancel: () => void }) {
  const soleRevision = preview.projects.length === 1 ? preview.projects[0] : undefined
  const [selected, setSelected] = useState(() => soleRevision ? candidateKey(soleRevision.sourceId, soleRevision.relativePath) : '')
  const [inReference, setInReference] = useState<boolean>(DEFAULT_IMPORT_IN_REFERENCE)
  const [futureDefault, setFutureDefault] = useState(false)
  const [artwork, setArtwork] = useState<readonly string[]>([])
  const project = preview.projects.find(candidate => candidateKey(candidate.sourceId, candidate.relativePath) === selected)
  const eligible = preview.uploadCandidates.filter(asset => asset.projectRelativePath === project?.relativePath)
  const confirm = () => {
    if (!project) return
    onConfirm({ projects: [{ projectId: project.projectId, sourceId: project.sourceId, relativePath: project.relativePath, choices: { inReference, futureDefault } }], assets: artwork.map(relativePath => ({ relativePath, projectId: project.projectId, sourceId: project.sourceId, projectRelativePath: project.relativePath })) })
  }
  return <section aria-label="Folder import preview" className="panel"><div className="panel__body stack">
    <h3>Review selected mod files</h3>
    <p>{preview.projects.length} Crystal Edit {soleRevision ? 'revision' : 'revisions'} found. Selected files total {formatSize(preview.totalBytes)}.</p>
    {preview.projects.length ? <fieldset className="stack">
      <legend>{soleRevision ? 'Project revision' : 'Choose one project revision'}</legend>
      {preview.projects.map(candidate => {
        const key = candidateKey(candidate.sourceId, candidate.relativePath)
        return <label className="check-row" key={key}>
          <input type="radio" name="folder-project-revision" checked={selected === key} disabled={busy} onChange={() => {
            setArtwork([])
            setSelected(key)
            setInReference(DEFAULT_IMPORT_IN_REFERENCE)
            setFutureDefault(false)
          }}/>
          <span><strong>{candidate.title}</strong> · Project {candidate.projectId} · Version {candidate.declaredVersion ?? 'unspecified'} · {candidate.relativePath} · {formatSize(candidate.byteLength)}</span>
        </label>
      })}
    </fieldset> : <p>No supported Crystal Edit JSON was found.</p>}
    {project && <div className="mod-library__import">
      <p>The source joins your library. Existing Builds and Teams keep their saved versions. Enablement in the current Game Setup is a separate choice.</p>
      <div>
        <label className="check-row"><input type="checkbox" checked={inReference} disabled={busy} onChange={event => setInReference(event.target.checked)}/><span>Add this mod to Reference</span></label>
        <label className="check-row"><input type="checkbox" checked={futureDefault} disabled={busy} onChange={event => setFutureDefault(event.target.checked)}/><span>Enable this version for new Game Setups</span></label>
      </div>
    </div>}
    {eligible.length > 0 && <fieldset className="stack">
      <legend>Companion textures (optional)</legend>
      <label className="check-row"><input type="checkbox" checked={artwork.length === eligible.length} disabled={busy} onChange={event => setArtwork(event.target.checked ? eligible.map(asset => asset.relativePath) : [])}/>Select all textures</label>
      {eligible.map(asset => <label className="check-row" key={asset.relativePath}>
        <input type="checkbox" checked={artwork.includes(asset.relativePath)} disabled={busy} onChange={event => setArtwork(previous => event.target.checked ? [...previous, asset.relativePath] : previous.filter(path => path !== asset.relativePath))}/>
        <span>{asset.relativePath} · {asset.width} × {asset.height} · {formatSize(asset.byteLength)} · {asset.references.length ? `${asset.references.length} JSON reference${asset.references.length === 1 ? '' : 's'}` : 'Loaded by game path'}</span>
      </label>)}
    </fieldset>}
    {preview.excludedFiles.length > 0 && <details><summary>Excluded files ({preview.excludedFiles.length})</summary><ul>{preview.excludedFiles.map(file => <li key={file.relativePath}>{file.relativePath}: {file.reason}</li>)}</ul></details>}
    <div className="cluster"><Button type="button" disabled={!project || busy} onClick={confirm}>Save selected JSON{artwork.length ? ' and artwork' : ''}</Button><Button type="button" disabled={busy} tone="quiet" onClick={onCancel}>Cancel folder import</Button></div>
  </div></section>
}
