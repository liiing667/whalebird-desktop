import { screen, BrowserWindow, BrowserWindowConstructorOptions, Rectangle } from 'electron'
import Store from 'electron-store'
import { DisplayTopology, reconcileCurrentBounds, resolveWindowBounds, topologyFingerprint, topologySnapshot } from '../window-topology'

export const WINDOW_STATE_KEY = 'window-state'
export const MAIN_WINDOW_ID = 'main'

export type PersistentWindow = {
  id: string
  window: BrowserWindow
  store: Store<Record<string, unknown>>
  saveState: () => void
  reconcile: () => ReturnType<typeof reconcileCurrentBounds> | null
}

export const toDisplayTopology = (display: Electron.Display): DisplayTopology => ({
  id: display.id,
  ...display.bounds,
  workArea: { ...display.workArea },
  scaleFactor: display.scaleFactor,
  rotation: display.rotation,
  internal: display.internal
})

export const currentDisplayTopology = (): Array<DisplayTopology> => screen.getAllDisplays().map(toDisplayTopology)

export const currentPrimaryDisplayId = (): number => screen.getPrimaryDisplay().id

const getCurrentRect = (win: BrowserWindow): Rectangle => {
  const position = win.getPosition()
  const size = win.getSize()
  return {
    x: position[0],
    y: position[1],
    width: size[0],
    height: size[1]
  }
}

export const createPersistentWindow = (
  windowId: string,
  options: BrowserWindowConstructorOptions & { cascade?: number }
): PersistentWindow => {
  // Every stable window identity gets its own store file. Two windows can
  // therefore never read or overwrite the same window-state document.
  const store = new Store<Record<string, unknown>>({ name: `window-state-${windowId}` })
  const saved = store.get(WINDOW_STATE_KEY) as Record<string, unknown> | undefined
  const displays = currentDisplayTopology()
  const resolution = resolveWindowBounds(
    saved as Parameters<typeof resolveWindowBounds>[0],
    { width: options.width ?? 1000, height: options.height ?? 600 },
    displays,
    {
      primaryDisplayId: currentPrimaryDisplayId(),
      cascade: options.cascade ?? 0
    }
  )

  const { width = 1000, height = 600, webPreferences, cascade: _cascade, ...windowOptions } = options
  const win = new BrowserWindow({
    ...windowOptions,
    x: resolution.bounds.x,
    y: resolution.bounds.y,
    width: resolution.bounds.width,
    height: resolution.bounds.height,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      ...webPreferences
    }
  })

  let state: Record<string, unknown> = {
    ...(saved ?? {}),
    ...resolution.bounds,
    windowId
  }
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  const persistCurrentState = () => {
    if (win.isDestroyed() || win.isMinimized()) {
      return
    }
    const currentDisplays = currentDisplayTopology()
    if (win.isMaximized()) {
      state = {
        ...state,
        windowId,
        maximized: true,
        minimized: false,
        savedAt: Date.now()
      }
      store.set(WINDOW_STATE_KEY, state)
      return
    }
    const rect = getCurrentRect(win)
    const nearest = screen.getDisplayNearestPoint({
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2)
    })
    state = {
      ...state,
      ...rect,
      windowId,
      displayId: nearest.id,
      topologyEpoch: topologyFingerprint(currentDisplays),
      topology: topologySnapshot(currentDisplays),
      maximized: false,
      minimized: false,
      savedAt: Date.now()
    }
    store.set(WINDOW_STATE_KEY, state)
  }

  const scheduleSave = () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
    }
    saveTimer = setTimeout(() => {
      saveTimer = null
      persistCurrentState()
    }, 250)
  }

  const saveState = () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    persistCurrentState()
  }

  const reconcile = () => {
    if (win.isDestroyed() || win.isMinimized() || win.isMaximized()) {
      return null
    }
    const currentDisplays = currentDisplayTopology()
    const result = reconcileCurrentBounds(getCurrentRect(win), currentDisplays, {
      primaryDisplayId: currentPrimaryDisplayId()
    })
    if (result.changed) {
      win.setBounds(result.bounds)
    }
    state = {
      ...state,
      ...result.bounds,
      windowId,
      displayId: result.displayId,
      topologyEpoch: result.topologyEpoch,
      topology: topologySnapshot(currentDisplays),
      savedAt: Date.now()
    }
    store.set(WINDOW_STATE_KEY, state)
    return result
  }

  win.on('move', scheduleSave)
  win.on('resize', scheduleSave)
  win.on('maximize', saveState)
  win.on('unmaximize', scheduleSave)
  win.on('close', saveState)

  return { id: windowId, window: win, store, saveState, reconcile }
}

// Backwards-compatible helper for callers that only need the BrowserWindow.
export const createWindow = (windowName: string, options: BrowserWindowConstructorOptions): BrowserWindow =>
  createPersistentWindow(windowName, options).window
