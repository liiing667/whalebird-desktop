export const MAIN_WINDOW_ID = 'main'

type WindowWithIpc = Window & {
  ipc?: {
    getWindowId?: () => string
    send?: (channel: string, value: unknown) => void
  }
}

const createBrowserWindowId = (): string => {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `browser-window-${random}`
}

/**
 * Stable renderer-side identity for a window. Electron gives the main process
 * registry ID through preload; browser-only development falls back to a
 * per-tab sessionStorage identity so drafts are still isolated per window.
 */
export const getWindowId = (): string => {
  if (typeof window === 'undefined') {
    return MAIN_WINDOW_ID
  }
  const electronWindow = window as WindowWithIpc
  try {
    const electronWindowId = electronWindow.ipc?.getWindowId?.()
    if (typeof electronWindowId === 'string' && electronWindowId.length > 0) {
      return electronWindowId
    }
  } catch (error) {
    console.warn('Unable to read Electron window identity; using browser fallback', error)
  }

  try {
    const storageKey = 'whalebird.windowId'
    const existing = window.sessionStorage.getItem(storageKey)
    if (existing) {
      return existing
    }
    const generated = createBrowserWindowId()
    window.sessionStorage.setItem(storageKey, generated)
    return generated
  } catch {
    return createBrowserWindowId()
  }
}

export const notifyDraftSummary = (preview: string, bodyLength: number, updatedAt: number): void => {
  if (typeof window === 'undefined') return
  const ipc = (window as WindowWithIpc).ipc
  if (!ipc?.send) return
  try {
    ipc.send('window:draft-changed', { preview, bodyLength, updatedAt })
  } catch (error) {
    console.warn('Unable to report window draft summary', error)
  }
}
