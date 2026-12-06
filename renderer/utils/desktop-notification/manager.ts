import { notificationKey } from './identity'
import { NotificationRegistry } from './registry'
import type {
  DesktopNotificationPayload,
  DesktopNotificationSettings,
  NotificationIdentity,
  NotificationPublisher,
  PublishedNotification,
  VisibilityMonitor
} from './types'

/**
 * Delay before publishing a system alert after the window visibility is
 * confirmed as hidden. The confirmation window avoids race conditions between
 * a streaming event arriving and the window gaining focus (pane switches),
 * and it gives the notification timeline time to mark items as read first.
 */
export const VISIBILITY_CONFIRMATION_DELAY_MS = 1000

type ScheduledEntry = {
  payload: DesktopNotificationPayload
  timer: ReturnType<typeof setTimeout> | null
}

/**
 * Browser Notification publisher. The `tag` option is set to the notification
 * primary key so that even the operating system notification center replaces
 * an existing item instead of stacking a duplicate.
 */
export class BrowserNotificationPublisher implements NotificationPublisher {
  show(title: string, options: { body: string; icon?: string; tag: string }): void {
    if (typeof window === 'undefined' || typeof window.Notification === 'undefined') return
    new window.Notification(title, {
      body: options.body,
      icon: options.icon,
      tag: options.tag
    })
  }
}

/**
 * Central coordinator for desktop notifications.
 * Responsibilities:
 * - accept each notification identity only once (pane/focus dedupe);
 * - wait for the window visibility confirmation before showing anything;
 * - suppress alerts while the window is visible and focused;
 * - drop alerts that get marked as read while waiting;
 * - keep an auditable history of everything actually published.
 */
export class DesktopNotificationManager {
  private registry: NotificationRegistry
  private visibility: VisibilityMonitor
  private publisher: NotificationPublisher
  private scheduled = new Map<string, ScheduledEntry>()
  private settingsProvider: (accountId: number) => DesktopNotificationSettings
  private readonly confirmationDelayMs: number
  private unsubscribe: (() => void) | null = null

  constructor(options: {
    registry?: NotificationRegistry
    visibility: VisibilityMonitor
    publisher: NotificationPublisher
    settingsProvider: (accountId: number) => DesktopNotificationSettings
    confirmationDelayMs?: number
  }) {
    this.registry = options.registry ?? new NotificationRegistry()
    this.visibility = options.visibility
    this.publisher = options.publisher
    this.settingsProvider = options.settingsProvider
    this.confirmationDelayMs = options.confirmationDelayMs ?? VISIBILITY_CONFIRMATION_DELAY_MS
  }

  /** Start observing window visibility/focus changes. */
  public start(): void {
    if (this.unsubscribe) return
    this.unsubscribe = this.visibility.subscribe(() => this.handleVisibilityChange())
  }

  public stop(): void {
    if (this.unsubscribe) {
      this.unsubscribe()
      this.unsubscribe = null
    }
    for (const entry of this.scheduled.values()) {
      if (entry.timer) clearTimeout(entry.timer)
    }
    this.scheduled.clear()
  }

  /**
   * Handle a notification received from any streaming connection.
   *
   * Returns true when the notification was accepted (new identity), false when
   * it was a duplicate or rejected by account settings.
   */
  public receive(payload: DesktopNotificationPayload): boolean {
    const settings = this.settingsProvider(payload.accountId)
    if (!settings.enabled) {
      // Remember the identity as suppressed to keep dedupe stable without
      // scheduling a timer or producing a system alert.
      if (this.registry.observe(payload)) {
        this.registry.suppress(payload)
      }
      return false
    }
    if (!this.registry.observe(payload)) {
      // Same notification already observed from another pane/connection.
      return false
    }

    if (this.visibility.isWindowVisible()) {
      // The user is looking at the application; no system alert is needed.
      // The item stays registered so a later duplicate event cannot pop it.
      this.registry.suppress(payload)
      return true
    }

    this.schedule(payload)
    return true
  }

  /** Mark a single notification as read, cancelling any pending alert. */
  public markRead(identity: NotificationIdentity): void {
    const key = notificationKey(identity)
    const entry = this.scheduled.get(key)
    if (entry && entry.timer) {
      clearTimeout(entry.timer)
    }
    this.scheduled.delete(key)
    this.registry.markRead(identity)
  }

  /** Mark all notifications up to an id as read (marker based "read all"). */
  public markReadUpTo(accountId: number, lastReadId: string): void {
    for (const [key, entry] of Array.from(this.scheduled.entries())) {
      if (entry.payload.accountId === accountId && parseInt(entry.payload.notificationId) <= parseInt(lastReadId)) {
        if (entry.timer) clearTimeout(entry.timer)
        this.scheduled.delete(key)
      }
    }
    this.registry.markReadUpTo(accountId, lastReadId)
  }

  public getPublishedHistory(): Array<PublishedNotification> {
    return this.registry.getPublishedHistory()
  }

  public countPublishedFor(identity: NotificationIdentity): number {
    return this.registry.countPublishedFor(identity)
  }

  public isScheduled(identity: NotificationIdentity): boolean {
    return this.scheduled.has(notificationKey(identity))
  }

  public isSuppressed(identity: NotificationIdentity): boolean {
    return this.registry.isSuppressed(identity)
  }

  /**
   * Schedule publication after the visibility confirmation delay. When the
   * timer fires the window state is checked again: if the window has become
   * visible in the meantime (user focused the pane) or the item was read, the
   * alert is suppressed.
   */
  private schedule(payload: DesktopNotificationPayload): void {
    const key = notificationKey(payload)
    const timer = setTimeout(() => {
      this.publishIfStillHidden(key, payload)
    }, this.confirmationDelayMs)
    this.scheduled.set(key, { payload, timer })
  }

  private handleVisibilityChange(): void {
    if (!this.visibility.isWindowVisible()) return
    // Window became visible/focused: every pending alert is now redundant.
    for (const [key, entry] of Array.from(this.scheduled.entries())) {
      if (entry.timer) clearTimeout(entry.timer)
      this.registry.suppress(entry.payload)
      this.scheduled.delete(key)
    }
  }

  private publishIfStillHidden(key: string, payload: DesktopNotificationPayload): void {
    this.scheduled.delete(key)
    if (this.registry.isRead(payload)) {
      return
    }
    if (this.visibility.isWindowVisible()) {
      // Visibility was confirmed during the delay: suppress the alert but
      // keep the identity recorded to block later duplicate events.
      this.registry.suppress(payload)
      return
    }
    const settings = this.settingsProvider(payload.accountId)
    if (!settings.enabled) {
      this.registry.markRead(payload)
      return
    }
    const record: PublishedNotification = { ...payload, publishedAt: Date.now() }
    if (!this.registry.markPublished(record)) {
      return
    }
    this.publisher.show(payload.title, {
      body: payload.body,
      icon: payload.icon,
      tag: key
    })
  }
}
