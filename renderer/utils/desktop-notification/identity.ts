import type { NotificationIdentity } from './types'

/**
 * Build the stable primary key for a desktop notification.
 *
 * The key is scoped to the account because notification ids are only unique
 * per server/account. Every consumer (streaming handlers, the notification
 * timeline, tests) must derive the key through this function so that the same
 * logical notification always maps to the same string.
 */
export const notificationKey = (identity: NotificationIdentity): string => {
  return `account:${identity.accountId}:notification:${identity.notificationId}`
}
