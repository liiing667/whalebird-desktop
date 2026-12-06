import { notificationKey } from './identity'
import type { NotificationIdentity, PublishedNotification } from './types'

/**
 * In-memory registry which guarantees a single system alert per notification.
 *
 * A notification goes through three phases:
 *
 * 1. observed  - a streaming handler received the event and the alert is
 *                waiting for the window visibility confirmation;
 * 2. published - the system notification was actually shown;
 * 3. read      - the notification was marked as read before publication, so
 *                any pending alert must be discarded.
 *
 * Because all streaming connections of the application share one registry,
 * the same notification observed from two panes (each with its own WebSocket)
 * is only accepted once.
 */
export class NotificationRegistry {
  /** Keys of notifications currently waiting for visibility confirmation. */
  private pending = new Set<string>()
  /** Keys which already produced a system notification. */
  private published = new Set<string>()
  /** Keys which were suppressed because the window was visible/focused. */
  private suppressed = new Set<string>()
  /** Keys which were marked as read (and therefore must never pop again). */
  private read = new Set<string>()
  /** Audit trail of every system notification actually shown. */
  private history: Array<PublishedNotification> = []

  private readonly historyLimit: number

  constructor(historyLimit = 500) {
    this.historyLimit = historyLimit
  }

  /**
   * Register an incoming notification.
   *
   * Returns true when the notification is new and an alert may be scheduled.
   * Returns false when it was already observed, published or read, in which
   * case the caller must do nothing. This is the focus/pane dedupe guard.
   */
  public observe(identity: NotificationIdentity): boolean {
    const key = notificationKey(identity)
    if (this.pending.has(key) || this.published.has(key) || this.suppressed.has(key) || this.read.has(key)) {
      return false
    }
    this.pending.add(key)
    return true
  }

  public isPending(identity: NotificationIdentity): boolean {
    return this.pending.has(notificationKey(identity))
  }

  public isPublished(identity: NotificationIdentity): boolean {
    return this.published.has(notificationKey(identity))
  }

  public isSuppressed(identity: NotificationIdentity): boolean {
    return this.suppressed.has(notificationKey(identity))
  }

  public isRead(identity: NotificationIdentity): boolean {
    return this.read.has(notificationKey(identity))
  }

  /**
   * Mark a notification as read.
   *
   * If a system alert is still pending it is cancelled by removing the key
   * from the pending set and recording it as read, which fixes the case where
   * the notification page already marked the item read but the tray still
   * showed the stale notification after a delay.
   */
  public markRead(identity: NotificationIdentity): void {
    const key = notificationKey(identity)
    this.pending.delete(key)
    this.read.add(key)
  }

  /**
   * Record that a pending notification was suppressed without a system alert,
   * typically because the application window was visible and focused. The key
   * remains blocked so duplicate streaming events cannot publish it later.
   */
  public suppress(identity: NotificationIdentity): void {
    const key = notificationKey(identity)
    this.pending.delete(key)
    this.suppressed.add(key)
  }

  /** Mark every notification at or before the given id of an account as read. */
  public markReadUpTo(accountId: number, lastReadId: string): void {
    const lastRead = parseInt(lastReadId)
    if (Number.isNaN(lastRead)) return
    const accountPrefix = `account:${accountId}:notification:`
    const consume = (set: Set<string>, addRead: boolean) => {
      for (const key of Array.from(set)) {
        if (!key.startsWith(accountPrefix)) continue
        const id = parseInt(key.slice(accountPrefix.length))
        if (!Number.isNaN(id) && id <= lastRead) {
          set.delete(key)
          if (addRead) this.read.add(key)
        }
      }
    }
    consume(this.pending, true)
    // Published items already produced their one system alert; the read set
    // only blocks hypothetical re-deliveries, history records stay intact.
    consume(this.published, true)
  }

  /**
   * Record that the system notification for a pending item was shown.
   * Returns false if the item can no longer be published (read or unknown).
   */
  public markPublished(record: PublishedNotification): boolean {
    const key = notificationKey(record)
    if (!this.pending.has(key) || this.read.has(key)) {
      return false
    }
    this.pending.delete(key)
    this.published.add(key)
    this.history.push(record)
    if (this.history.length > this.historyLimit) {
      this.history = this.history.slice(this.history.length - this.historyLimit)
    }
    return true
  }

  /** All system notifications that were actually published (tray audit). */
  public getPublishedHistory(): Array<PublishedNotification> {
    return this.history.slice()
  }

  public countPublishedFor(identity: NotificationIdentity): number {
    const key = notificationKey(identity)
    return this.history.filter(item => notificationKey(item) === key).length
  }

  public clear(): void {
    this.pending.clear()
    this.published.clear()
    this.suppressed.clear()
    this.read.clear()
    this.history = []
  }
}
