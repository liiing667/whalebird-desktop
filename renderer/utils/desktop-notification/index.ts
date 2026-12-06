import { BrowserNotificationPublisher, DesktopNotificationManager } from './manager'
import { loadSettings } from './settings'
import type { DesktopNotificationPayload, NotificationIdentity } from './types'
import { WindowVisibilityMonitor } from './visibility'

/**
 * Application wide singleton. All streaming connections (the global account
 * provider and every mounted notification timeline pane) share this instance,
 * which is why a notification identity can only produce one system alert.
 */
let manager: DesktopNotificationManager | null = null

export const getDesktopNotificationManager = (): DesktopNotificationManager => {
  if (!manager) {
    manager = new DesktopNotificationManager({
      visibility: new WindowVisibilityMonitor(),
      publisher: new BrowserNotificationPublisher(),
      settingsProvider: accountId => loadSettings(accountId)
    })
    manager.start()
  }
  return manager
}

/** Test/teardown helper: drop the singleton and its listeners. */
export const resetDesktopNotificationManager = (): void => {
  if (manager) {
    manager.stop()
    manager = null
  }
}

export const dispatchDesktopNotification = (payload: DesktopNotificationPayload): boolean => {
  return getDesktopNotificationManager().receive(payload)
}

export const markNotificationRead = (identity: NotificationIdentity): void => {
  getDesktopNotificationManager().markRead(identity)
}

export const markNotificationsReadUpTo = (accountId: number, lastReadId: string): void => {
  getDesktopNotificationManager().markReadUpTo(accountId, lastReadId)
}

export { notificationKey } from './identity'
export { applyPrivacySettings, loadSettings, saveSettings, DEFAULT_SETTINGS } from './settings'
export { NotificationRegistry } from './registry'
export { BrowserNotificationPublisher, DesktopNotificationManager, VISIBILITY_CONFIRMATION_DELAY_MS } from './manager'
export { WindowVisibilityMonitor } from './visibility'
export * from './types'
