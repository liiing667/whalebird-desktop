import type { DesktopNotificationSettings } from './types'

const SETTINGS_PREFIX = 'desktop_notification'

export const DEFAULT_SETTINGS: DesktopNotificationSettings = {
  enabled: true,
  privacyPreview: true
}

const storageKey = (accountId: number): string => `${SETTINGS_PREFIX}_${accountId}`

/**
 * Read the desktop notification settings for an account.
 *
 * Missing or corrupt values fall back to the defaults instead of throwing, so
 * streaming never breaks because of an old/invalid localStorage entry.
 */
export const loadSettings = (
  accountId: number,
  storage: Storage | undefined = typeof localStorage === 'undefined' ? undefined : localStorage
): DesktopNotificationSettings => {
  if (!storage) return { ...DEFAULT_SETTINGS }
  try {
    const raw = storage.getItem(storageKey(accountId))
    if (!raw) return { ...DEFAULT_SETTINGS }
    const parsed = JSON.parse(raw) as Partial<DesktopNotificationSettings>
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_SETTINGS.enabled,
      privacyPreview: typeof parsed.privacyPreview === 'boolean' ? parsed.privacyPreview : DEFAULT_SETTINGS.privacyPreview
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export const saveSettings = (
  accountId: number,
  settings: DesktopNotificationSettings,
  storage: Storage | undefined = typeof localStorage === 'undefined' ? undefined : localStorage
): void => {
  if (!storage) return
  storage.setItem(storageKey(accountId), JSON.stringify(settings))
}

/**
 * Apply the privacy preview policy to a generated title/body pair.
 *
 * When privacy preview is disabled the sender and the message content must not
 * leak into the system tray: a generic title is kept and the body is emptied.
 * The read/unread state and unread counters are untouched by this policy.
 */
export const applyPrivacySettings = (
  title: string,
  body: string,
  settings: DesktopNotificationSettings
): { title: string; body: string } => {
  if (settings.privacyPreview) {
    return { title, body }
  }
  return { title, body: '' }
}
