/**
 * Standalone verification for the "desktop notification identity and focus
 * dedupe" flow. Runnable without third party dependencies:
 *
 *   node --experimental-strip-types renderer/utils/desktop-notification/desktop-notification.test.ts
 *
 * It simulates two panes receiving the same notification, focus switches,
 * read state changes and then audits both the notification timeline and the
 * system tray publication records.
 */
import { DesktopNotificationManager } from './manager'
import { NotificationRegistry } from './registry'
import { notificationKey } from './identity'
import { applyPrivacySettings, loadSettings, saveSettings, DEFAULT_SETTINGS } from './settings'
import type { DesktopNotificationSettings, NotificationPublisher, PublishedNotification, VisibilityMonitor } from './types'

let failures = 0
const assert = (condition: boolean, message: string): void => {
  if (condition) {
    console.log(`  ✓ ${message}`)
  } else {
    failures += 1
    console.error(`  ✗ ${message}`)
  }
}

const equal = (actual: unknown, expected: unknown, message: string): void => {
  assert(JSON.stringify(actual) === JSON.stringify(expected), message)
}

/** Controllable visibility monitor for deterministic focus simulation. */
class FakeVisibility implements VisibilityMonitor {
  private visible = false
  private callbacks: Array<() => void> = []

  setVisible(value: boolean): void {
    this.visible = value
    this.callbacks.forEach(cb => cb())
  }

  isWindowVisible(): boolean {
    return this.visible
  }

  subscribe(callback: () => void): () => void {
    this.callbacks.push(callback)
    return () => {
      this.callbacks = this.callbacks.filter(cb => cb !== callback)
    }
  }
}

/** Records every system tray alert instead of touching the OS. */
class FakePublisher implements NotificationPublisher {
  public shown: Array<{ title: string; options: { body: string; icon?: string; tag: string } }> = []

  show(title: string, options: { body: string; icon?: string; tag: string }): void {
    this.shown.push({ title, options })
  }
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length(): number {
    return this.map.size
  }
  clear(): void {
    this.map.clear()
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
}

const makeSettings =
  (storage: Storage) =>
  (accountId: number): DesktopNotificationSettings =>
    loadSettings(accountId, storage)

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

const basePayload = (accountId: number, notificationId: string) => ({
  accountId,
  notificationId,
  title: 'Mention',
  body: 'hello there',
  icon: 'https://example.com/avatar.png',
  receivedAt: Date.now()
})

async function main() {
  console.log('1) Identity primary key')
  equal(
    notificationKey({ accountId: 7, notificationId: '42' }),
    'account:7:notification:42',
    'key is scoped by account and notification id'
  )
  assert(
    notificationKey({ accountId: 7, notificationId: '42' }) === notificationKey({ accountId: 7, notificationId: '42' }),
    'same identity from different panes maps to the same key'
  )
  assert(
    notificationKey({ accountId: 7, notificationId: '42' }) !== notificationKey({ accountId: 8, notificationId: '42' }),
    'same id on another account is a different notification'
  )

  console.log('2) Two panes, one notification, hidden window -> single tray alert')
  {
    const visibility = new FakeVisibility()
    const publisher = new FakePublisher()
    const manager = new DesktopNotificationManager({
      registry: new NotificationRegistry(),
      visibility,
      publisher,
      settingsProvider: () => ({ ...DEFAULT_SETTINGS }),
      confirmationDelayMs: 30
    })
    manager.start()
    const payload = basePayload(1, '100')

    // Pane A (global account provider streaming) then pane B (notification
    // timeline streaming) both receive the same event while the window is
    // hidden, e.g. before the user focuses either pane.
    const first = manager.receive(payload)
    const second = manager.receive({ ...payload, receivedAt: payload.receivedAt + 5 })
    assert(first === true, 'first pane accepts the notification')
    assert(second === false, 'second pane is deduplicated on the primary key')
    assert(manager.isScheduled({ accountId: 1, notificationId: '100' }), 'one alert is pending')

    await delay(60)
    assert(publisher.shown.length === 1, 'exactly one system tray alert is published')
    assert(publisher.shown[0].options.tag === 'account:1:notification:100', 'the OS notification carries the identity as its tag')
    assert(
      manager.countPublishedFor({ accountId: 1, notificationId: '100' }) === 1,
      'tray audit history contains exactly one record for the identity'
    )

    // A late re-delivery (reconnect, another pane mount) must never re-pop.
    const third = manager.receive(payload)
    assert(third === false, 'late duplicate after publication is rejected')
    await delay(60)
    assert(publisher.shown.length === 1, 'still exactly one tray alert after late duplicate')
    manager.stop()
  }

  console.log('3) Focus switch during the delay suppresses the stale alert')
  {
    const visibility = new FakeVisibility()
    const publisher = new FakePublisher()
    const manager = new DesktopNotificationManager({
      visibility,
      publisher,
      settingsProvider: () => ({ ...DEFAULT_SETTINGS }),
      confirmationDelayMs: 40
    })
    manager.start()
    const payload = basePayload(2, '200')

    manager.receive(payload)
    assert(manager.isScheduled({ accountId: 2, notificationId: '200' }), 'alert pending while hidden')

    // User focuses the window / switches between the two panes.
    visibility.setVisible(true)
    assert(!manager.isScheduled({ accountId: 2, notificationId: '200' }), 'pending alert cancelled on focus')
    assert(manager.isSuppressed({ accountId: 2, notificationId: '200' }), 'notification recorded as suppressed')

    await delay(60)
    assert(publisher.shown.length === 0, 'no tray alert when the window became visible')

    // Blurring again must not resurrect the old notification.
    visibility.setVisible(false)
    const duplicate = manager.receive(payload)
    assert(duplicate === false, 'old notification does not reappear after blur')
    await delay(60)
    assert(publisher.shown.length === 0, 'tray stays empty for the already-seen notification')
    manager.stop()
  }

  console.log('4) Marked as read on the notification page cancels the pending tray pop')
  {
    const visibility = new FakeVisibility()
    const publisher = new FakePublisher()
    const manager = new DesktopNotificationManager({
      visibility,
      publisher,
      settingsProvider: () => ({ ...DEFAULT_SETTINGS }),
      confirmationDelayMs: 50
    })
    manager.start()
    manager.receive(basePayload(3, '300'))

    // Notification page marks it read before the confirmation delay elapsed.
    manager.markRead({ accountId: 3, notificationId: '300' })
    assert(!manager.isScheduled({ accountId: 3, notificationId: '300' }), 'pending timer removed on mark-read')
    await delay(80)
    assert(publisher.shown.length === 0, 'already-read notification never reaches the tray')

    // Marker style "read all": 301 and 302 pending, marker at 302.
    manager.receive(basePayload(3, '301'))
    manager.receive(basePayload(3, '302'))
    manager.markReadUpTo(3, '302')
    await delay(80)
    assert(publisher.shown.length === 0, 'markReadUpTo cancels every pending alert at or below the marker')
    manager.stop()
  }

  console.log('5) Visible window never interrupts with a system alert')
  {
    const visibility = new FakeVisibility()
    visibility.setVisible(true)
    const publisher = new FakePublisher()
    const manager = new DesktopNotificationManager({
      visibility,
      publisher,
      settingsProvider: () => ({ ...DEFAULT_SETTINGS }),
      confirmationDelayMs: 20
    })
    manager.start()
    manager.receive(basePayload(4, '400'))
    assert(!manager.isScheduled({ accountId: 4, notificationId: '400' }), 'nothing scheduled while visible')
    await delay(40)
    assert(publisher.shown.length === 0, 'no alert while the user is looking at the window')
    assert(manager.getPublishedHistory().length === 0, 'suppressed items do not pollute the tray audit history')
    manager.stop()
  }

  console.log('6) Account settings: disable alerts and privacy preview')
  {
    const storage = new MemoryStorage()
    equal(loadSettings(9, storage), DEFAULT_SETTINGS, 'default settings when nothing is stored')

    saveSettings(9, { enabled: false, privacyPreview: false }, storage)
    const disabled = loadSettings(9, storage)
    assert(disabled.enabled === false, 'enabled flag is persisted')
    assert(disabled.privacyPreview === false, 'privacy preview flag is persisted')

    const visibility = new FakeVisibility()
    const publisher = new FakePublisher()
    const manager = new DesktopNotificationManager({
      visibility,
      publisher,
      settingsProvider: makeSettings(storage),
      confirmationDelayMs: 20
    })
    manager.start()
    const accepted = manager.receive(basePayload(9, '500'))
    assert(accepted === false, 'disabled account does not schedule an alert')
    await delay(40)
    assert(publisher.shown.length === 0, 'disabled account produces no tray alert')
    manager.stop()

    const preview = applyPrivacySettings('Mention', 'secret body', { enabled: true, privacyPreview: false })
    equal(preview, { title: 'Mention', body: '' }, 'privacy preview off strips the body but keeps the title')
    const open = applyPrivacySettings('Mention', 'secret body', { enabled: true, privacyPreview: true })
    equal(open, { title: 'Mention', body: 'secret body' }, 'privacy preview on keeps the body')
  }

  console.log('7) End to end timeline + tray count audit')
  {
    const visibility = new FakeVisibility()
    const publisher = new FakePublisher()
    const manager = new DesktopNotificationManager({
      visibility,
      publisher,
      settingsProvider: () => ({ ...DEFAULT_SETTINGS }),
      confirmationDelayMs: 25
    })
    manager.start()
    const ids = ['600', '601', '602']

    // Two panes each observe all three notifications.
    ids.forEach(id => manager.receive(basePayload(5, id)))
    ids.forEach(id => manager.receive(basePayload(5, id)))

    // User reads 600 from the timeline while it is still pending.
    manager.markRead({ accountId: 5, notificationId: '600' })
    await delay(50)

    const history: Array<PublishedNotification> = manager.getPublishedHistory()
    const publishedIds = history.map(h => h.notificationId).sort()
    equal(publishedIds, ['601', '602'], 'tray timeline only contains notifications actually published')
    const trayTags = publisher.shown.map(s => s.options.tag).sort()
    equal(
      trayTags,
      ['account:5:notification:601', 'account:5:notification:602'],
      'system tray records match the notification identity primary keys'
    )
    ids.forEach(id => {
      assert(
        manager.countPublishedFor({ accountId: 5, notificationId: id }) <= 1,
        `notification ${id} generated at most one system reminder`
      )
    })
    assert(
      manager.countPublishedFor({ accountId: 5, notificationId: '600' }) === 0,
      'the notification marked read generated zero reminders'
    )
    manager.stop()
  }

  console.log('8) Real flow: two panes mounted in sequence with focus switches')
  {
    const visibility = new FakeVisibility()
    const publisher = new FakePublisher()
    const manager = new DesktopNotificationManager({
      visibility,
      publisher,
      settingsProvider: () => ({ ...DEFAULT_SETTINGS }),
      confirmationDelayMs: 30
    })
    manager.start()

    // Window starts hidden (app in background). Pane A (global streaming)
    // receives the event first.
    manager.receive(basePayload(6, '700'))

    // User focuses the window and opens the notifications timeline: pane B
    // mounts, opens its own WebSocket and receives the same notification.
    visibility.setVisible(true)
    const fromPaneB = manager.receive(basePayload(6, '700'))
    assert(fromPaneB === false, 'pane B duplicate is rejected while pane A alert is suppressed on focus')

    // User switches focus back and forth between the two panes.
    visibility.setVisible(false)
    visibility.setVisible(true)
    const fromPaneARedelivery = manager.receive(basePayload(6, '700'))
    assert(fromPaneARedelivery === false, 'focus toggles never resurrect the consumed notification')

    await delay(50)
    assert(publisher.shown.length === 0, 'zero tray alerts: the notification was seen inside the app')

    // A genuinely new notification arriving while hidden still alerts once.
    visibility.setVisible(false)
    manager.receive(basePayload(6, '701'))
    await delay(50)
    assert(publisher.shown.length === 1, 'new hidden notification produces exactly one alert')
    equal(publisher.shown[0].options.tag, 'account:6:notification:701', 'the single alert carries the correct identity tag')
    manager.stop()
  }

  if (failures > 0) {
    console.error(`\n${failures} assertion(s) failed`)
    process.exit(1)
  }
  console.log('\nAll desktop notification identity and focus dedupe checks passed')
}

main()
