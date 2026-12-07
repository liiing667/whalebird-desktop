import path from 'path'
import { app, BrowserWindow, ipcMain, IpcMainEvent, IpcMainInvokeEvent, Menu, screen, WebContents } from 'electron'
import Store from 'electron-store'
import { randomUUID } from 'node:crypto'
import { createPersistentWindow, currentDisplayTopology, MAIN_WINDOW_ID, PersistentWindow } from './helpers/create-window'
import { topologyFingerprint, topologySnapshot } from './window-topology'
import { buildApplicationMenu } from './menu'

export type WindowDraftSummary = {
  preview: string
  bodyLength?: number
  updatedAt?: number
  windowId?: string
}

export type WindowDescriptor = {
  id: string
  index: number
  role: 'main' | 'secondary'
  title: string
  bounds: { x: number; y: number; width: number; height: number }
  displayId: number
  visible: boolean
  focused: boolean
  minimized: boolean
  draft?: WindowDraftSummary
}

export type MenuWindowEntry = {
  id: string
  label: string
  focused: boolean
  visible: boolean
  draftPreview?: string
}

export type WindowDiagnostics = {
  windowId?: string
  topologyEpoch: string
  displays: ReturnType<typeof topologySnapshot>
  windows: Array<WindowDescriptor>
}

type RegistryShape = { ids: Array<string> }

type WindowManagerOptions = {
  rendererUrl: () => string
}

export class WindowManager {
  private persistentWindows = new Map<string, PersistentWindow>()
  private registry: Store<RegistryShape>
  private draftSummaries = new Map<string, WindowDraftSummary>()
  private rendererUrl: () => string
  private menuRefreshTimer: ReturnType<typeof setTimeout> | null = null
  private reconcileTimer: ReturnType<typeof setTimeout> | null = null
  private quitting = false

  constructor(options: WindowManagerOptions) {
    this.rendererUrl = options.rendererUrl
    this.registry = new Store<RegistryShape>({
      name: 'window-registry',
      defaults: { ids: [MAIN_WINDOW_ID] }
    })
  }

  get mainWindow(): BrowserWindow | null {
    return this.persistentWindows.get(MAIN_WINDOW_ID)?.window ?? null
  }

  init(): void {
    this.registerIpcHandlers()
    screen.on('display-added', this.scheduleTopologyReconcile)
    screen.on('display-removed', this.scheduleTopologyReconcile)
    screen.on('display-metrics-changed', this.scheduleTopologyReconcile)
    app.on('before-quit', () => {
      // Normal application shutdown must preserve the open-window registry so
      // the next launch restores the same stable window identities. Closing
      // one window while the app keeps running removes that identity below.
      this.quitting = true
    })
    this.refreshMenu()
  }

  createMainWindow(): PersistentWindow {
    const existing = this.persistentWindows.get(MAIN_WINDOW_ID)
    if (existing) return existing

    const persistent = createPersistentWindow(MAIN_WINDOW_ID, {
      width: 1000,
      height: 600,
      webPreferences: this.defaultWebPreferences()
    })
    this.trackWindow(persistent)
    this.addRegistryId(MAIN_WINDOW_ID)
    this.refreshMenu()
    return persistent
  }

  restoreAdditionalWindows(): void {
    const ids = (this.registry.get('ids', [MAIN_WINDOW_ID]) as Array<string>).filter(id => id !== MAIN_WINDOW_ID)
    ids.forEach((id, index) => {
      this.openWindow({ id, cascade: index + 1, restore: true })
    })
  }

  openWindow(options: { id?: string; cascade?: number; restore?: boolean } = {}): BrowserWindow {
    const id = options.id ?? `window-${randomUUID()}`
    const existing = this.persistentWindows.get(id)
    if (existing) {
      this.focusWindow(id)
      return existing.window
    }

    const cascade = options.cascade ?? this.persistentWindows.size
    const persistent = createPersistentWindow(id, {
      width: 1000,
      height: 600,
      cascade,
      webPreferences: this.defaultWebPreferences()
    })
    this.trackWindow(persistent)
    this.addRegistryId(id)
    persistent.window.loadURL(this.rendererUrl()).catch(error => {
      console.error(`Failed to load window ${id}:`, error)
    })
    this.refreshMenu()
    return persistent.window
  }

  focusWindow(windowId: string): boolean {
    const persistent = this.persistentWindows.get(windowId)
    if (!persistent || persistent.window.isDestroyed()) return false
    if (persistent.window.isMinimized()) {
      persistent.window.restore()
    }
    persistent.window.show()
    persistent.window.focus()
    this.refreshMenu()
    return true
  }

  focusAllWindows(): void {
    this.persistentWindows.forEach(persistent => {
      if (persistent.window.isDestroyed()) return
      if (persistent.window.isMinimized()) {
        persistent.window.restore()
      }
      persistent.window.show()
    })
    const main = this.mainWindow
    if (main && !main.isDestroyed()) main.focus()
    this.refreshMenu()
  }

  reconcileAllWindows(): Array<WindowDescriptor> {
    this.persistentWindows.forEach(persistent => {
      persistent.reconcile()
    })
    this.refreshMenu()
    return this.listDescriptors()
  }

  listMenuWindows(): Array<MenuWindowEntry> {
    return this.listDescriptors().map(window => ({
      id: window.id,
      label: window.role === 'main' ? 'Main window' : `Window ${window.index + 1}`,
      focused: window.focused,
      visible: window.visible,
      draftPreview: window.draft?.preview
    }))
  }

  listDescriptors(_requestedWindowId?: string): Array<WindowDescriptor> {
    return Array.from(this.persistentWindows.values()).map((persistent, index) => {
      const win = persistent.window
      if (win.isDestroyed()) {
        return {
          id: persistent.id,
          index,
          role: persistent.id === MAIN_WINDOW_ID ? 'main' : 'secondary',
          title: persistent.id,
          bounds: { x: 0, y: 0, width: 0, height: 0 },
          displayId: 0,
          visible: false,
          focused: false,
          minimized: true
        }
      }
      const bounds = win.getBounds()
      const nearest = screen.getDisplayNearestPoint({
        x: Math.round(bounds.x + bounds.width / 2),
        y: Math.round(bounds.y + bounds.height / 2)
      })
      const draft = this.draftSummaries.get(persistent.id)
      return {
        id: persistent.id,
        index,
        role: persistent.id === MAIN_WINDOW_ID ? 'main' : 'secondary',
        title: win.getTitle() || (persistent.id === MAIN_WINDOW_ID ? 'Whalebird' : `Whalebird ${index + 1}`),
        bounds,
        displayId: nearest.id,
        visible: win.isVisible() && !win.isMinimized(),
        focused: win.isFocused(),
        minimized: win.isMinimized(),
        ...(draft ? { draft } : {})
      }
    })
  }

  getDiagnostics(requestedWindowId?: string): WindowDiagnostics {
    const displays = currentDisplayTopology()
    return {
      windowId: requestedWindowId,
      topologyEpoch: topologyFingerprint(displays),
      displays: topologySnapshot(displays),
      windows: this.listDescriptors(requestedWindowId)
    }
  }

  refreshMenu(): void {
    const menu = buildApplicationMenu(this)
    Menu.setApplicationMenu(menu)
  }

  private defaultWebPreferences(): Electron.WebPreferences {
    return {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
      preload: path.join(__dirname, 'preload.js')
    }
  }

  private trackWindow(persistent: PersistentWindow): void {
    this.persistentWindows.set(persistent.id, persistent)
    const win = persistent.window
    win.on('focus', () => this.scheduleMenuRefresh())
    win.on('blur', () => this.scheduleMenuRefresh())
    win.on('minimize', () => this.scheduleMenuRefresh())
    win.on('restore', () => this.scheduleMenuRefresh())
    win.webContents.on('did-finish-load', () => this.scheduleMenuRefresh())
    win.on('closed', () => {
      this.persistentWindows.delete(persistent.id)
      this.draftSummaries.delete(persistent.id)
      if (!this.quitting) {
        this.removeRegistryId(persistent.id)
      }
      this.scheduleMenuRefresh()
    })
  }

  private scheduleMenuRefresh = (): void => {
    if (this.menuRefreshTimer) clearTimeout(this.menuRefreshTimer)
    this.menuRefreshTimer = setTimeout(() => {
      this.menuRefreshTimer = null
      this.refreshMenu()
    }, 120)
  }

  private scheduleTopologyReconcile = (): void => {
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = null
      this.reconcileAllWindows()
    }, 120)
  }

  private addRegistryId(windowId: string): void {
    const ids = this.registry.get('ids', [MAIN_WINDOW_ID]) as Array<string>
    if (!ids.includes(windowId)) {
      this.registry.set('ids', [...ids, windowId])
    }
  }

  private removeRegistryId(windowId: string): void {
    if (windowId === MAIN_WINDOW_ID) return
    const ids = this.registry.get('ids', [MAIN_WINDOW_ID]) as Array<string>
    this.registry.set(
      'ids',
      ids.filter(id => id !== windowId)
    )
  }

  private windowIdForWebContents(webContents: WebContents): string | null {
    for (const [windowId, persistent] of this.persistentWindows) {
      if (!persistent.window.isDestroyed() && persistent.window.webContents === webContents) {
        return windowId
      }
    }
    const win = BrowserWindow.fromWebContents(webContents)
    if (win) {
      for (const [windowId, persistent] of this.persistentWindows) {
        if (!persistent.window.isDestroyed() && persistent.window === win) return windowId
      }
    }
    return null
  }

  private registerIpcHandlers(): void {
    ipcMain.on('window:get-identity', (event: IpcMainEvent) => {
      event.returnValue = this.windowIdForWebContents(event.sender) ?? MAIN_WINDOW_ID
    })

    ipcMain.handle('window:new', (event: IpcMainInvokeEvent) => {
      const windowId = this.windowIdForWebContents(event.sender)
      this.openWindow()
      return this.getDiagnostics(windowId ?? undefined)
    })

    ipcMain.handle('window:list', (event: IpcMainInvokeEvent) => {
      const windowId = this.windowIdForWebContents(event.sender)
      return this.getDiagnostics(windowId ?? undefined)
    })

    ipcMain.handle('window:focus', (_event: IpcMainInvokeEvent, windowId: string) => {
      return this.focusWindow(windowId)
    })

    ipcMain.handle('window:reconcile', (event: IpcMainInvokeEvent) => {
      const windowId = this.windowIdForWebContents(event.sender)
      this.reconcileAllWindows()
      return this.getDiagnostics(windowId ?? undefined)
    })

    ipcMain.on('window:draft-changed', (event: IpcMainEvent, summary: WindowDraftSummary) => {
      const windowId = this.windowIdForWebContents(event.sender)
      if (!windowId || !summary || typeof summary.preview !== 'string') return
      this.draftSummaries.set(windowId, { ...summary, windowId })
      this.scheduleMenuRefresh()
    })
  }
}
