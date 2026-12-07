import type { Rectangle } from 'electron'

export const MIN_WINDOW_WIDTH = 420
export const MIN_WINDOW_HEIGHT = 280

export type DisplayTopology = {
  id: number
  x: number
  y: number
  width: number
  height: number
  workArea: Rectangle
  scaleFactor?: number
  rotation?: number
  internal?: boolean
}

export type SavedWindowState = Partial<Rectangle> & {
  windowId?: string
  displayId?: number
  topologyEpoch?: string
  topology?: Array<DisplayTopology>
  maximized?: boolean
  minimized?: boolean
  savedAt?: number
}

export type ResolveWindowOptions = {
  primaryDisplayId?: number
  cascade?: number
  minWidth?: number
  minHeight?: number
}

export type BoundsResolution = {
  bounds: Rectangle
  displayId: number
  topologyEpoch: string
  changed: boolean
  reason: 'first-launch-default' | 'restored-visible' | 'moved-to-remaining-display' | 'clamped-to-work-area'
}

const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export function isValidRect<T extends Partial<Rectangle>>(rect: T | null | undefined): rect is T & Rectangle {
  return (
    !!rect &&
    finiteNumber(rect.x) &&
    finiteNumber(rect.y) &&
    finiteNumber(rect.width) &&
    finiteNumber(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  )
}

const canonicalDisplay = (display: DisplayTopology) => ({
  id: display.id,
  x: Math.round(display.x),
  y: Math.round(display.y),
  width: Math.round(display.width),
  height: Math.round(display.height),
  workArea: {
    x: Math.round(display.workArea.x),
    y: Math.round(display.workArea.y),
    width: Math.round(display.workArea.width),
    height: Math.round(display.workArea.height)
  },
  scaleFactor: display.scaleFactor ?? 1,
  rotation: display.rotation ?? 0,
  internal: display.internal ?? false
})

/**
 * Stable fingerprint for the current display topology. It is intentionally
 * independent from Electron's display event ordering and from display IDs
 * being renumbered after a re-plug: only the canonical geometry/scale data is
 * hashed and the entries are sorted first.
 */
export const topologyFingerprint = (displays: Array<DisplayTopology>): string => {
  const canonical = displays
    .map(display => {
      const { id: _id, ...geometry } = canonicalDisplay(display)
      return geometry
    })
    .sort(
      (a, b) =>
        a.x - b.x ||
        a.y - b.y ||
        a.width - b.width ||
        a.height - b.height ||
        a.workArea.x - b.workArea.x ||
        a.workArea.y - b.workArea.y ||
        a.workArea.width - b.workArea.width ||
        a.workArea.height - b.workArea.height
    )
  const text = JSON.stringify(canonical)
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `topology-v1-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export const topologySnapshot = (displays: Array<DisplayTopology>): Array<DisplayTopology> => {
  return displays.map(display => ({
    ...canonicalDisplay(display),
    workArea: { ...canonicalDisplay(display).workArea }
  }))
}

export const rectCenter = (rect: Rectangle) => ({
  x: rect.x + rect.width / 2,
  y: rect.y + rect.height / 2
})

export const intersectionArea = (a: Rectangle, b: Rectangle): number => {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return width * height
}

export const displayAtPoint = (displays: Array<DisplayTopology>, point: { x: number; y: number }): DisplayTopology | undefined => {
  return displays.find(
    display => point.x >= display.x && point.x < display.x + display.width && point.y >= display.y && point.y < display.y + display.height
  )
}

export const findDisplayContainingRect = (displays: Array<DisplayTopology>, rect: Rectangle): DisplayTopology | undefined => {
  const center = rectCenter(rect)
  const containing = displayAtPoint(displays, center)
  if (containing) return containing

  const overlapping = displays.map(display => ({ display, area: intersectionArea(rect, display) })).sort((a, b) => b.area - a.area)[0]
  return overlapping && overlapping.area > 0 ? overlapping.display : undefined
}

export const findNearestDisplay = (displays: Array<DisplayTopology>, rect: Rectangle): DisplayTopology | undefined => {
  if (displays.length === 0) return undefined
  const center = rectCenter(rect)
  return displays
    .map(display => {
      const dx = Math.max(display.x - center.x, 0, center.x - (display.x + display.width))
      const dy = Math.max(display.y - center.y, 0, center.y - (display.y + display.height))
      return { display, distance: Math.hypot(dx, dy) }
    })
    .sort((a, b) => a.distance - b.distance)[0].display
}

/**
 * Keep the window inside the usable work area (not only the display bounds),
 * so a bottom taskbar/dock cannot hide the window title or page content.
 */
export const clampRectToWorkArea = (
  rect: Rectangle,
  workArea: Rectangle,
  minWidth = MIN_WINDOW_WIDTH,
  minHeight = MIN_WINDOW_HEIGHT
): Rectangle => {
  const width = Math.min(Math.max(Math.round(rect.width), minWidth), Math.round(workArea.width))
  const height = Math.min(Math.max(Math.round(rect.height), minHeight), Math.round(workArea.height))
  const maxX = workArea.x + workArea.width - width
  const maxY = workArea.y + workArea.height - height
  return {
    x: Math.round(Math.min(Math.max(rect.x, workArea.x), maxX)),
    y: Math.round(Math.min(Math.max(rect.y, workArea.y), maxY)),
    width,
    height
  }
}

const sameRect = (a: Rectangle, b: Rectangle): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

const findDisplayByIdentity = (
  displays: Array<DisplayTopology>,
  displayId: number | undefined,
  savedTopology: Array<DisplayTopology> | undefined
): DisplayTopology | undefined => {
  if (displayId != null) {
    const byId = displays.find(display => display.id === displayId)
    if (byId) return byId

    // Display IDs can be renumbered after a topology change. Match the old
    // display's logical bounds before falling back to the nearest overlap.
    const oldDisplay = savedTopology?.find(display => display.id === displayId)
    if (oldDisplay) {
      const byBounds = displays.find(
        display =>
          display.x === oldDisplay.x &&
          display.y === oldDisplay.y &&
          display.width === oldDisplay.width &&
          display.height === oldDisplay.height
      )
      if (byBounds) return byBounds
    }
  }
  return undefined
}

/**
 * Resolve a saved window rectangle against the current display topology.
 *
 * - first launch keeps the historical 1000x600 centered placement
 * - visible window rectangles are left untouched
 * - a window whose display disappeared is moved into a remaining work area
 * - every result is constrained to the target display's work area
 */
export const resolveWindowBounds = (
  saved: SavedWindowState | null | undefined,
  defaultSize: { width?: number; height?: number },
  displays: Array<DisplayTopology>,
  options: ResolveWindowOptions = {}
): BoundsResolution => {
  const epoch = topologyFingerprint(displays)
  const primary = displays.find(display => display.id === options.primaryDisplayId) ?? displays[0]

  if (!primary) {
    const width = defaultSize.width ?? 1000
    const height = defaultSize.height ?? 600
    return {
      bounds: { x: 0, y: 0, width, height },
      displayId: 0,
      topologyEpoch: epoch,
      changed: false,
      reason: 'first-launch-default'
    }
  }

  if (!isValidRect(saved)) {
    const width = Math.round(defaultSize.width ?? 1000)
    const height = Math.round(defaultSize.height ?? 600)
    // Preserve the historical first-run centering against full display bounds.
    let bounds: Rectangle = {
      width,
      height,
      x: Math.round(primary.x + (primary.width - width) / 2),
      y: Math.round(primary.y + (primary.height - height) / 2)
    }
    const cascade = options.cascade ?? 0
    if (cascade > 0) {
      bounds = { ...bounds, x: bounds.x + cascade * 28, y: bounds.y + cascade * 28 }
      bounds = clampRectToWorkArea(bounds, primary.workArea, options.minWidth, options.minHeight)
    }
    return {
      bounds,
      displayId: primary.id,
      topologyEpoch: epoch,
      changed: false,
      reason: 'first-launch-default'
    }
  }

  const identityDisplay = findDisplayByIdentity(displays, saved.displayId, saved.topology)
  const overlapDisplay = findDisplayContainingRect(displays, saved)
  const target = identityDisplay ?? overlapDisplay ?? findNearestDisplay(displays, saved) ?? primary
  const clamped = clampRectToWorkArea(saved, target.workArea, options.minWidth, options.minHeight)
  const unchanged = sameRect(saved, clamped)
  const removedDisplay = saved.displayId != null && !displays.some(display => display.id === saved.displayId)

  return {
    bounds: clamped,
    displayId: target.id,
    topologyEpoch: epoch,
    changed: !unchanged,
    reason: unchanged
      ? 'restored-visible'
      : removedDisplay && identityDisplay === undefined
        ? 'moved-to-remaining-display'
        : 'clamped-to-work-area'
  }
}

export const reconcileCurrentBounds = (
  current: Rectangle,
  displays: Array<DisplayTopology>,
  options: ResolveWindowOptions = {}
): BoundsResolution => {
  return resolveWindowBounds(current, { width: current.width, height: current.height }, displays, {
    ...options,
    cascade: 0
  })
}
