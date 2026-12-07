import { app, Menu, MenuItem, MenuItemConstructorOptions } from 'electron'

type MenuWindowEntry = {
  id: string
  label: string
  focused: boolean
  visible: boolean
  draftPreview?: string
}

type MenuController = {
  listMenuWindows: () => Array<MenuWindowEntry>
  openWindow: () => unknown
  focusWindow: (windowId: string) => unknown
  focusAllWindows: () => unknown
  reconcileAllWindows: () => unknown
}

const isDarwin = () => process.platform === 'darwin'

const draftLabel = (entry: MenuWindowEntry): string => {
  const preview = entry.draftPreview?.replace(/\s+/g, ' ').trim().slice(0, 28)
  const draft = preview ? ` · Draft: ${preview}${preview.length >= 28 ? '…' : ''}` : ''
  const visibility = entry.visible ? '' : ' · Off-screen'
  const focus = entry.focused ? ' ✓' : ''
  return `${entry.label}${visibility}${draft}${focus}`
}

export const buildMenuTemplate = (controller?: MenuController): Array<MenuItemConstructorOptions | MenuItem> => {
  const windowSubmenu: Array<MenuItemConstructorOptions | MenuItem> = [
    {
      label: 'New Window',
      accelerator: 'CmdOrCtrl+Shift+N',
      click: () => controller?.openWindow()
    },
    { type: 'separator' },
    { role: 'minimize' },
    { role: 'zoom' }
  ]

  if (controller) {
    const entries = controller.listMenuWindows()
    if (entries.length > 0) {
      windowSubmenu.push({ type: 'separator' })
      entries.forEach(entry => {
        windowSubmenu.push({
          label: draftLabel(entry),
          click: () => controller.focusWindow(entry.id)
        })
      })
    }
    windowSubmenu.push(
      { type: 'separator' },
      {
        label: 'Bring All Windows to Front',
        click: () => controller.focusAllWindows()
      },
      {
        label: 'Recheck Display Layout',
        click: () => controller.reconcileAllWindows()
      }
    )
  }

  if (isDarwin()) {
    windowSubmenu.push({ type: 'separator' }, { role: 'front' }, { type: 'separator' }, { role: 'window' })
  } else {
    windowSubmenu.push({ type: 'separator' }, { role: 'close' })
  }

  return [
    ...(isDarwin()
      ? ([
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' }
            ]
          }
        ] as Array<MenuItemConstructorOptions | MenuItem>)
      : ([] as Array<MenuItem>)),
    {
      label: 'File',
      submenu: [isDarwin() ? { role: 'close' } : { role: 'quit' }]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isDarwin()
          ? ([
              { role: 'pasteAndMatchStyle' },
              { role: 'delete' },
              { role: 'selectAll' },
              { type: 'separator' },
              {
                label: 'Speech',
                submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }]
              }
            ] as Array<MenuItemConstructorOptions>)
          : ([{ role: 'delete' }, { type: 'separator' }, { role: 'selectAll' }] as Array<MenuItemConstructorOptions>))
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Window',
      submenu: windowSubmenu
    }
  ]
}

export const buildApplicationMenu = (controller?: MenuController): Menu => Menu.buildFromTemplate(buildMenuTemplate(controller))

// Keep the original exported menu available for lightweight callers/tests.
export const menu = buildApplicationMenu()
