import type { VisibilityMonitor } from './types'

/**
 * VisibilityMonitor backed by the Page Visibility API and window focus events.
 *
 * In Electron the renderer shares the BrowserWindow visibility: when the
 * window is hidden, minimized or covered by a focused window the user is not
 * looking at the application. We consider the window "visible" only when the
 * document is visible AND the window has focus.
 */
export class WindowVisibilityMonitor implements VisibilityMonitor {
  isWindowVisible(): boolean {
    if (typeof document === 'undefined') return false
    const documentVisible = document.visibilityState === 'visible'
    const focused = typeof document.hasFocus === 'function' ? document.hasFocus() : true
    return documentVisible && focused
  }

  subscribe(callback: () => void): () => void {
    if (typeof window === 'undefined') {
      return () => {}
    }
    window.addEventListener('focus', callback)
    window.addEventListener('blur', callback)
    document.addEventListener('visibilitychange', callback)
    return () => {
      window.removeEventListener('focus', callback)
      window.removeEventListener('blur', callback)
      document.removeEventListener('visibilitychange', callback)
    }
  }
}
