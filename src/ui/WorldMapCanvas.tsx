import { Select } from './Select'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { worldMapImage } from '../catalog/world-map'
import { createWorldSpatialIndex, queryWorldSpatialIndex, createWorldMapClusterLevels, worldMapClustersInView, MAX_WORLD_MAP_ZOOM, type WorldMapCluster, type WorldMapManifest, type WorldMarker } from '../domain/world-map'
import { Icon, type IconName } from './icons'

export const MAP_KIND_ICONS: Readonly<Record<WorldMarker['kind'], IconName>> = { chest: 'chest', npc: 'user', shop: 'box', boss: 'sword', encounter: 'spark', crystal: 'crystal', home: 'compass', entrance: 'arrow-left', sign: 'info', resource: 'pickaxe', object: 'layers' }
export const MAP_KIND_LABELS: Readonly<Record<WorldMarker['kind'], string>> = { chest: 'Chests', npc: 'NPCs', resource: 'Resources', shop: 'Shops', boss: 'Bosses', crystal: 'Crystals', home: 'Home points', entrance: 'Entrances', encounter: 'Encounters', sign: 'Signs', object: 'Objects' }
const ZOOM_STEP = 1.6
const WHEEL_IDLE_MS = 120
const PAN_THRESHOLD_PIXELS = 4
const KEYBOARD_PAN_PIXELS = 70
const LABEL_WIDTH_PIXELS = 125
const LABEL_HEIGHT_PIXELS = 35
interface View { readonly x: number; readonly z: number; readonly zoom: number }
interface ScreenPoint { readonly x: number; readonly y: number }
interface Gesture { readonly points: Map<number, ScreenPoint>; startPoints: Map<number, ScreenPoint>; startView: View; moved: boolean }
const distance = (a: ScreenPoint, b: ScreenPoint) => Math.hypot(a.x - b.x, a.y - b.y)
const midpoint = (a: ScreenPoint, b: ScreenPoint): ScreenPoint => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

// Camera coordinates start at the inner border edge; a one-pixel anchor error grows with every zoom step
function viewportPoint(element: HTMLDivElement, event: { clientX: number; clientY: number }): ScreenPoint {
  const rect = element.getBoundingClientRect()
  return { x: event.clientX - rect.left - element.clientLeft, y: event.clientY - rect.top - element.clientTop }
}

function clusterContents(cluster: WorldMapCluster): string {
  const kinds = new Map<WorldMarker['kind'], number>()
  for (const marker of cluster.markers) kinds.set(marker.kind, (kinds.get(marker.kind) ?? 0) + 1)
  return [...kinds].sort((a, b) => b[1] - a[1]).map(([kind, count]) => `${MAP_KIND_LABELS[kind]}: ${count}`).join(' · ')
}

export function WorldMapCanvas({ manifest, markers, layerId, onLayerChange, selected, temporaryPin, onSelect, onVisibleChange, coordinatePick, onGestureChange }: { readonly manifest: WorldMapManifest; readonly markers: readonly WorldMarker[]; readonly layerId: number; readonly onLayerChange?: (layerId: number) => void; readonly selected?: WorldMarker; readonly temporaryPin?: Pick<WorldMarker, 'id' | 'x' | 'z'>; readonly onSelect: (marker: WorldMarker) => void; readonly onVisibleChange: (markers: readonly WorldMarker[]) => void; readonly coordinatePick?: { readonly label: string; readonly onPick: (point: { readonly x: number; readonly z: number }) => void }; readonly onGestureChange?: (pending: boolean) => void }) {
  const stageRef = useRef<HTMLDivElement>(null)
  const fullscreenButton = useRef<HTMLButtonElement>(null)
  const fullscreenDialog = useRef<HTMLDialogElement>(null)
  const [nativeFullscreen, setNativeFullscreen] = useState(false)
  const [dialogFullscreen, setDialogFullscreen] = useState(false)
  const fullscreen = nativeFullscreen || dialogFullscreen
  const fullscreenLabel = fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'

  const toggleFullscreen = async () => {
    const stage = stageRef.current
    const dialog = fullscreenDialog.current
    if (!stage || !dialog) return
    if (dialog.open) { dialog.close(); return }
    if (document.fullscreenElement === stage) {
      await document.exitFullscreen()
      return
    }
    if (document.fullscreenEnabled && stage.requestFullscreen) {
      try {
        await stage.requestFullscreen()
        return
      } catch {
        // An embedding page can deny native fullscreen; the modal still fills the available viewport
      }
    }
    if (stage.isConnected && !dialog.open) {
      dialog.showModal()
      setDialogFullscreen(true)
    }
  }
  useEffect(() => {
    // Escape and browser controls can exit native fullscreen independently of the toggle
    const changed = () => setNativeFullscreen(!!document.fullscreenElement && document.fullscreenElement === stageRef.current)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  const previousDialogFullscreen = useRef(false)
  useLayoutEffect(() => {
    if (previousDialogFullscreen.current !== dialogFullscreen) fullscreenButton.current?.focus({ preventScroll: true })
    previousDialogFullscreen.current = dialogFullscreen
  }, [dialogFullscreen])
  const viewportRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const bounds = manifest.bounds
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [view, setView] = useState<View>(() => ({ x: bounds.x + bounds.width / 2, z: bounds.z + bounds.height / 2, zoom: 1 }))
  const [imageResult, setImageResult] = useState<{ key: string; status: 'ready' | 'error' }>()
  const [retry, setRetry] = useState(0)
  const [expanded, setExpanded] = useState<WorldMapCluster>()
  const chooserOpener = useRef<HTMLButtonElement>(null)
  const firstChoice = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (expanded) firstChoice.current?.focus({ preventScroll: true }) }, [expanded])
  const dismissChooser = () => {
    setExpanded(undefined)
    const target = chooserOpener.current?.isConnected ? chooserOpener.current : viewportRef.current
    target?.focus({ preventScroll: true })
  }
  const [gestureActive, setGestureActive] = useState(false)
  const [wheelStart, setWheelStart] = useState<View>()
  const [pinchStart, setPinchStart] = useState<View>()
  const wheelTimer = useRef<number | undefined>(undefined)
  const gesture = useRef<Gesture | null>(null)
  const gestureChange = useRef(onGestureChange)
  gestureChange.current = onGestureChange
  useEffect(() => () => {
    window.clearTimeout(wheelTimer.current)
    if (gesture.current) gestureChange.current?.(false)
  }, [])
  const fitScale = Math.max(0.01, Math.min(size.width / bounds.width, size.height / bounds.height))
  const scale = fitScale * view.zoom
  const viewRef = useRef(view)
  viewRef.current = view
  const index = useMemo(() => createWorldSpatialIndex(markers), [markers])
  const levels = useMemo(() => createWorldMapClusterLevels(markers, fitScale), [markers, fitScale])
  // Hold the partition during a continuous gesture while projecting its pins with the live camera
  const clusterZoom = (pinchStart ?? wheelStart ?? view).zoom
  const clusters = useMemo(() => {
    const width = size.width / scale
    const height = size.height / scale
    const visible = queryWorldSpatialIndex(index, { x: view.x - width / 2, z: view.z - height / 2, width, height })
    return worldMapClustersInView(levels, clusterZoom, visible, selected?.id)
  }, [index, levels, clusterZoom, size, scale, view.x, view.z, selected?.id])
  const terrainLayer = manifest.layers.find(layer => layer.id === layerId)
  const image = terrainLayer ? worldMapImage(terrainLayer) : ''
  // Cached image events can precede passive effects, so a later reset must not overwrite readiness
  const imageKey = JSON.stringify([layerId, retry, image])
  const imageStatus = imageResult?.key === imageKey ? imageResult.status : 'loading'
  const finishImage = (element: HTMLImageElement, status: 'ready' | 'error') => {
    // Events from a detached request cannot replace the active image's result
    if (element === imageRef.current) setImageResult({ key: imageKey, status })
  }
  // The location list describes the settled viewport; sorting and painting it during a gesture competes with the map
  useEffect(() => {
    if (gestureActive || wheelStart) return
    onVisibleChange([...clusters.keys()].flatMap(group => group.markers))
  }, [gestureActive, wheelStart, clusters, onVisibleChange])
  useEffect(() => { setExpanded(undefined) }, [layerId, markers, view])
  useEffect(() => {
    const element = viewportRef.current
    if (!element) return
    // The dialog fallback replaces the viewport node but keeps the camera in this component
    const measure = () => {
      if (dialogFullscreen && !fullscreenDialog.current?.open) return
      setSize({ width: element.clientWidth, height: element.clientHeight })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [dialogFullscreen])
  const clamp = (next: View): View => {
    const nextScale = fitScale * next.zoom
    const halfWidth = Math.min(bounds.width / 2, size.width / nextScale / 2)
    const halfHeight = Math.min(bounds.height / 2, size.height / nextScale / 2)
    return { x: Math.max(bounds.x + halfWidth, Math.min(bounds.x + bounds.width - halfWidth, next.x)), z: Math.max(bounds.z + halfHeight, Math.min(bounds.z + bounds.height - halfHeight, next.z)), zoom: Math.max(1, Math.min(MAX_WORLD_MAP_ZOOM, next.zoom)) }
  }
  const zoomAt = (previous: View, zoom: number, anchor: ScreenPoint): View => {
    const nextZoom = Math.max(1, Math.min(MAX_WORLD_MAP_ZOOM, zoom))
    const oldScale = fitScale * previous.zoom
    const newScale = fitScale * nextZoom
    return clamp({ x: previous.x + (anchor.x - size.width / 2) * (1 / oldScale - 1 / newScale), z: previous.z + (anchor.y - size.height / 2) * (1 / oldScale - 1 / newScale), zoom: nextZoom })
  }
  const focus = selected ?? temporaryPin
  useEffect(() => {
    if (!focus || !size.width) return
    setView(previous => clamp({ x: focus.x, z: focus.z, zoom: Math.max(8, previous.zoom) }))
    // Selection focus follows the source-qualified marker identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.id, focus?.x, focus?.z, size.width > 0, layerId])
  useEffect(() => {
    const element = viewportRef.current
    if (!element) return
    const wheel = (event: WheelEvent) => {
      if ((event.target as Element).closest('.world-map-stack')) return
      event.preventDefault()
      const start = viewRef.current
      setWheelStart(previous => previous ?? start)
      window.clearTimeout(wheelTimer.current)
      wheelTimer.current = window.setTimeout(() => setWheelStart(undefined), WHEEL_IDLE_MS)
      const anchor = viewportPoint(element, event)
      const amount = Math.exp(-Math.max(-180, Math.min(180, event.deltaY)) * 0.003)
      setView(previous => zoomAt(previous, previous.zoom * amount, anchor))
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
    // The native listener needs the latest measured viewport
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitScale, size.width, size.height, dialogFullscreen])
  const resetGesture = (current: Gesture) => { current.startPoints = new Map(current.points); current.startView = viewRef.current }
  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('.world-map-stack')) return
    const button = (event.target as Element).closest('button')
    if (event.button !== 0 || (button && !button.matches('.world-map-marker'))) return
    const current = gesture.current ?? { points: new Map(), startPoints: new Map(), startView: viewRef.current, moved: false }
    current.points.set(event.pointerId, viewportPoint(event.currentTarget, event))
    if (current.points.size > 1) current.moved = true
    // Keep a stationary marker press on its native button for click and focus. A pinch owns both contacts
    if (current.moved) {
      for (const id of current.points.keys()) event.currentTarget.setPointerCapture(id)
    } else {
      (button ?? event.currentTarget).setPointerCapture(event.pointerId)
    }
    resetGesture(current)
    if (current.points.size === 2) setPinchStart(wheelStart ?? current.startView)
    gesture.current = current
    // A quiet-save handoff must not replace the Editor between pointer press and release
    if (current.points.size === 1) {
      setGestureActive(true)
      onGestureChange?.(true)
    }
  }
  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current
    if (!current?.points.has(event.pointerId)) return
    current.points.set(event.pointerId, viewportPoint(event.currentTarget, event))
    const starts = [...current.startPoints.values()]
    const points = [...current.points.values()]
    if (starts.length >= 2 && points.length >= 2) {
      const originalDistance = distance(starts[0]!, starts[1]!)
      if (originalDistance < 1) return
      const startMid = midpoint(starts[0]!, starts[1]!)
      const nextMid = midpoint(points[0]!, points[1]!)
      const zoomed = zoomAt(current.startView, current.startView.zoom * distance(points[0]!, points[1]!) / originalDistance, startMid)
      const nextScale = fitScale * zoomed.zoom
      setView(clamp({ ...zoomed, x: zoomed.x - (nextMid.x - startMid.x) / nextScale, z: zoomed.z - (nextMid.y - startMid.y) / nextScale }))
      current.moved = true
    } else if (starts[0] && points[0]) {
      const dx = points[0].x - starts[0].x
      const dy = points[0].y - starts[0].y
      if (!current.moved && Math.hypot(dx, dy) <= PAN_THRESHOLD_PIXELS) return
      current.moved = true
      // Reclustering may remove the pressed marker as soon as the terrain moves
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId)
      const startScale = fitScale * current.startView.zoom
      setView(clamp({ ...current.startView, x: current.startView.x - dx / startScale, z: current.startView.z - dy / startScale }))
    }
  }
  const pointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current
    if (!current?.points.has(event.pointerId)) return
    // Moving capture from a marker to the viewport emits a bubbling loss for the old owner
    if (event.type === 'lostpointercapture' && event.currentTarget.hasPointerCapture(event.pointerId)) return
    if (event.type === 'pointerup' && !(event.target as Element).closest('.world-map-marker') && current.points.size === 1 && !current.moved && coordinatePick && imageStatus === 'ready') {
      const point = viewportPoint(event.currentTarget, event)
      const x = Math.floor(viewRef.current.x + (point.x - size.width / 2) / scale)
      const z = Math.floor(viewRef.current.z + (point.y - size.height / 2) / scale)
      // Empty viewport margins are not world cells, and cancelled gestures must never author edits
      if (x >= bounds.x && x < bounds.x + bounds.width && z >= bounds.z && z < bounds.z + bounds.height) coordinatePick.onPick({ x, z })
    }
    current.points.delete(event.pointerId)
    if (current.points.size === 1) setPinchStart(undefined)
    if (!current.points.size) {
      gesture.current = null
      setGestureActive(false)
      onGestureChange?.(false)
    } else resetGesture(current)
  }
  const changeZoom = (factor: number) => setView(previous => zoomAt(previous, previous.zoom * factor, { x: size.width / 2, y: size.height / 2 }))
  const keyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (expanded && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      dismissChooser()
      return
    }
    if (event.target !== event.currentTarget) return
    const pan: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    if (pan[event.key]) { event.preventDefault(); const delta = pan[event.key]!; setView(previous => clamp({ ...previous, x: previous.x + delta[0] * KEYBOARD_PAN_PIXELS / scale, z: previous.z + delta[1] * KEYBOARD_PAN_PIXELS / scale })) }
    else if (['+', '='].includes(event.key)) { event.preventDefault(); changeZoom(ZOOM_STEP) }
    else if (event.key === '-') { event.preventDefault(); changeZoom(1 / ZOOM_STEP) }
    else if (event.key === 'Home' || event.key === '0') { event.preventDefault(); fit() }
  }
  const fit = () => setView({ x: bounds.x + bounds.width / 2, z: bounds.z + bounds.height / 2, zoom: 1 })
  // Project directly into viewport space so the compositor rounds each pin once, even when the camera moves thousands of world pixels
  const position = (point: { x: number; z: number }): CSSProperties => ({
    transform: `translate3d(${size.width / 2 + (point.x - view.x) * scale}px, ${size.height / 2 + (point.z - view.z) * scale}px, 0) translate(-50%, -50%)`,
  })
  const terrainStyle = {
    width: bounds.width * scale, height: bounds.height * scale,
    transform: `translate(${size.width / 2 + (bounds.x - view.x) * scale}px, ${size.height / 2 + (bounds.z - view.z) * scale}px)`,
  }
  const labels = useMemo(() => {
    if (view.zoom < 2.5 || view.zoom > 7) return []
    const displayed: { x: number; z: number; id: number; name: string; layer: number }[] = []
    const pins = [...clusters.values()]
    for (const region of manifest.regions) {
      if (region.layer !== layerId || !region.name.trim()) continue
      const x = size.width / 2 + (region.x - view.x) * scale
      const y = size.height / 2 + (region.z - view.z) * scale
      if (x < 40 || x > size.width - 40 || y < 25 || y > size.height - 25) continue
      if (displayed.some(other => Math.abs(region.x - other.x) * scale < LABEL_WIDTH_PIXELS && Math.abs(region.z - other.z) * scale < LABEL_HEIGHT_PIXELS)) continue
      if (pins.some(cluster => Math.abs(region.x - cluster.x) * scale < LABEL_WIDTH_PIXELS / 2 && Math.abs(region.z - cluster.z) * scale < LABEL_HEIGHT_PIXELS)) continue
      displayed.push(region)
    }
    return displayed
  }, [manifest.regions, layerId, size, scale, view, clusters])
  const stage = <div className="world-map-stage" ref={stageRef}>
    <div className="world-map-controls" role="group" aria-label="Map view controls">
      {onLayerChange && <label className="world-map-layer-picker" title="Map layer">
        <Icon name="layers"/>
        <Select aria-label="Map layer" value={layerId} onChange={event => onLayerChange(Number(event.target.value))}>
          {manifest.layers.map(layer => <option key={layer.id} value={layer.id}>{layer.label}</option>)}
        </Select>
      </label>}
      <div className="world-map-zoom"><button aria-label="Zoom in" disabled={view.zoom >= MAX_WORLD_MAP_ZOOM} onClick={() => changeZoom(ZOOM_STEP)} title="Zoom in (+)" type="button">+</button><button aria-label="Zoom out" disabled={view.zoom <= 1} onClick={() => changeZoom(1 / ZOOM_STEP)} title="Zoom out (-)" type="button">−</button><button aria-label="Fit map" onClick={fit} title="Fit map (Home)" type="button"><Icon name="compass"/></button>
        <button aria-label={fullscreenLabel} onClick={() => { void toggleFullscreen() }} ref={fullscreenButton} title={fullscreenLabel} type="button"><Icon name={fullscreen ? 'exit-fullscreen' : 'enter-fullscreen'}/></button>
      </div>
      <div className="world-map-scale" aria-live="off"><span>Zoom</span><strong>{view.zoom.toFixed(1)}×</strong></div>
    </div>
    <div aria-label="Interactive world map" aria-describedby="world-map-controls-help" className={`world-map-viewport${view.zoom > 1 ? ' world-map-viewport--pannable' : ''}${coordinatePick ? ' world-map-viewport--picking' : ''}`} onDoubleClick={event => { if (!coordinatePick && !(event.target as HTMLElement).closest('button')) { const anchor = viewportPoint(event.currentTarget, event); setView(previous => zoomAt(previous, previous.zoom * ZOOM_STEP, anchor)) } }} onDragStart={event => event.preventDefault()} onKeyDown={keyboard} onLostPointerCapture={pointerUp} onPointerCancel={pointerUp} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} ref={viewportRef} role="region" tabIndex={0}>
      <div className="world-map-terrain" style={terrainStyle}>
        {image && <img alt="" draggable={false} height={bounds.height} key={imageKey} onError={event => finishImage(event.currentTarget, 'error')} onLoad={event => finishImage(event.currentTarget, 'ready')} ref={imageRef} src={image} style={{ transform: `scale(${scale})` }} width={bounds.width}/>}
      </div>
      {imageStatus === 'ready' && <div aria-hidden="true" className="world-map-region-labels">{labels.map(region => <span className="world-map-region-label" key={region.id} style={position(region)}>{region.name}</span>)}</div>}
      {imageStatus === 'ready' && [...clusters].map(([cluster, anchor]) => {
        const count = cluster.markers.length
        const isSelected = anchor.id === selected?.id
        const modded = cluster.markers.some(marker => marker.change !== 'base')
        const singleKind = count > 1 && cluster.markers.every(marker => marker.kind === anchor.kind)
        const action = cluster.splitZoom ? 'Zoom in' : 'Choose a location'
        const label = count > 1 ? `${count} locations near ${anchor.region ?? anchor.name}. ${action}` : `${MAP_KIND_LABELS[anchor.kind]}: ${anchor.name}${modded ? ` (${anchor.sourceName})` : ''}`
        const description = count > 1 ? clusterContents(cluster) : undefined
        return <button aria-label={isSelected ? `Selected location: ${anchor.name}` : label} aria-description={isSelected && count > 1 ? `${label}. ${description}` : description} aria-pressed={isSelected || undefined}
          className={`world-map-marker world-map-marker--${anchor.kind}${modded ? ' world-map-marker--mod' : ''}${count > 1 ? ' world-map-marker--cluster' : ''}${singleKind ? ' world-map-marker--single-kind' : ''}${isSelected ? ' world-map-marker--selected' : ''}`}
          key={cluster.anchor.id} onClick={event => {
            if (count === 1) onSelect(anchor)
            else if (cluster.splitZoom) setView(clamp({ x: anchor.x, z: anchor.z, zoom: cluster.splitZoom }))
            else { chooserOpener.current = event.currentTarget; setExpanded(cluster) }
          }} style={position(anchor)} title={description ? `${label} · ${description}` : label} type="button">
          {(count === 1 || singleKind) && <Icon name={MAP_KIND_ICONS[anchor.kind]}/>}
          {count > 1 && <span className="world-map-marker-count">{count}</span>}
          {modded && <span className="world-map-marker-source" aria-hidden="true">M</span>}
          {isSelected && <span className="world-map-selected-label">{anchor.name}</span>}
        </button>
      })}
      {temporaryPin && <span aria-label="Temporary location pin" role="img" className="world-map-marker world-map-marker--selected" style={{ ...position(temporaryPin), pointerEvents: 'none' }}><Icon name="compass"/><span className="world-map-selected-label">Shared location</span></span>}
      {selected && !levels[0]?.byMarker.has(selected.id) && <button aria-label={`Selected location: ${selected.name}`} aria-pressed="true" className={`world-map-marker world-map-marker--${selected.kind} world-map-marker--selected${selected.change === 'base' ? '' : ' world-map-marker--mod'}`} onClick={() => onSelect(selected)} style={position(selected)} title={selected.name} type="button"><Icon name={MAP_KIND_ICONS[selected.kind]}/><span className="world-map-selected-label">{selected.name}</span></button>}
      {imageStatus !== 'ready' && <div className="world-map-image-status" role={imageStatus === 'error' ? 'alert' : 'status'}><Icon name={imageStatus === 'error' ? 'warning' : 'compass'}/><strong>{imageStatus === 'error' ? 'Map image could not be opened' : 'Opening terrain...'}</strong>{imageStatus === 'error' && <button className="button button--secondary" onClick={() => setRetry(value => value + 1)} type="button">Retry map image</button>}</div>}
      {expanded && <section aria-label="Nearby map locations" className="world-map-stack"><header><strong>Choose a location</strong><button aria-label="Close nearby locations" onClick={dismissChooser} type="button"><Icon name="close"/></button></header>{expanded.markers.map((marker, index) => <button key={marker.id} ref={index === 0 ? firstChoice : undefined} onClick={() => { setExpanded(undefined); viewportRef.current?.focus({ preventScroll: true }); onSelect(marker) }} type="button"><Icon name={MAP_KIND_ICONS[marker.kind]}/><span>{marker.name}<small>{marker.change === 'base' ? 'Vanilla' : marker.sourceName} · Height {marker.y}</small></span></button>)}</section>}
    </div>
    <p className="world-map-help" id="world-map-controls-help"><span>{coordinatePick && `${coordinatePick.label} · `}{view.zoom > 1 ? 'Drag to explore' : 'Zoom in to pan'} · Scroll or pinch to zoom</span><span>Arrow keys to pan · + / - to zoom · Home to fit</span></p>
  </div>
  return <>
    {dialogFullscreen ? null : stage}
    <dialog aria-label="Fullscreen map" className="world-map-fullscreen-dialog" onClose={() => setDialogFullscreen(false)} ref={fullscreenDialog}>
      {dialogFullscreen && stage}
    </dialog>
  </>
}
