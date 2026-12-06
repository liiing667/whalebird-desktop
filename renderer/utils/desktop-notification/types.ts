/**
 * Desktop notification related types.
 *
 * A desktop notification is identified by the account which received it and
 * the notification id returned by the server. That pair is used as the primary
 * key everywhere, so that the same notification can never produce more than
 * one system alert even when it is observed by several streaming connections
 * (for example when multiple panes are mounted).
 */

export type NotificationIdentity = {
  /** Local Dexie account id. */
  accountId: number
  /** Server side notification id (Entity.Notification.id). */
  notificationId: string
}

/** Per account desktop notification settings, persisted in localStorage. */
export type DesktopNotificationSettings = {
  /** Whether desktop / system tray alerts are enabled for the account. */
  enabled: boolean
  /**
   * Whether the notification body may contain private content.
   * When false only a generic title is shown, without sender or content.
   */
  privacyPreview: boolean
}

/** Payload required to eventually publish a system notification. */
export type DesktopNotificationPayload = NotificationIdentity & {
  title: string
  body: string
  icon?: string
  /** Epoch milliseconds at which the streaming event was received. */
  receivedAt: number
}

/** Record kept for verification, e.g. notification timeline / tray audit. */
export type PublishedNotification = DesktopNotificationPayload & {
  /** Epoch milliseconds at which the system notification was actually shown. */
  publishedAt: number
}

/** Abstraction over the browser/Electron Notification constructor. */
export interface NotificationPublisher {
  show(title: string, options: { body: string; icon?: string; tag: string }): void
}

/** Abstraction over window visibility / focus observation. */
export interface VisibilityMonitor {
  /**
   * Returns true when the application window is currently visible and
   * focused, i.e. the user is looking at the application.
   */
  isWindowVisible(): boolean
  /**
   * Invokes the callback whenever the window visibility or focus changes.
   * Returns an unsubscribe function.
   */
  subscribe(callback: () => void): () => void
}
