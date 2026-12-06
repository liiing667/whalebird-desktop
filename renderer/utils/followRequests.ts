import { Account, FollowRequestState, FollowRequestTerminalState, db } from '@/db'
import { Entity, MegalodonInterface } from 'megalodon'

export const FOLLOW_REQUEST_STATE_CHANGED_EVENT = 'whalebird:follow-request-state-changed'

export type FollowRequestResolution = FollowRequestTerminalState

export type FollowRequestStateChangedDetail = {
  accountId: string
  requestId: string
  state: FollowRequestResolution
}

export type FollowRequestResolutionResult = 'resolved' | 'already-resolved' | 'busy'

// Mastodon identifies a follow request by the requester account. The follow
// request endpoint returns that account's id, while notifications expose the
// same identity as notification.account.id.
type FollowRequestLike = { id?: string | number; account?: { id?: string | number } }

// Keep the in-flight guard local to this module. It prevents double clicks from
// sending authorize/reject twice before the terminal state is persisted.
const resolvingRequests = new Set<string>()

export function localAccountIdentity(account: Account): number | string | null {
  if (!account || account.id === undefined || account.id === null) return null
  return account.id
}

export function localAccountId(account: Account): string | null {
  const identity = localAccountIdentity(account)
  if (identity === null) return null
  const id = String(identity)
  return id.length > 0 ? id : null
}

export function getRequesterId(request: FollowRequestLike): string | null {
  if (!request) return null
  const identity = request.account?.id ?? request.id
  if (identity === undefined || identity === null) return null
  const id = String(identity)
  return id.length > 0 ? id : null
}

export function getFollowRequestNotificationRequesterId(notification: Entity.Notification): string | null {
  if (!notification || notification.type !== 'follow_request') return null
  if (!notification.account || notification.account.id === undefined || notification.account.id === null) return null
  const id = String(notification.account.id)
  return id.length > 0 ? id : null
}

export async function getFollowRequestTerminalState(account: Account, requestId: string): Promise<FollowRequestTerminalState | null> {
  const accountIdentity = localAccountIdentity(account)
  if (accountIdentity === null || !requestId) return null
  const state = await db.followRequestStates.get([accountIdentity, String(requestId)])
  return state ? state.state : null
}

export async function isFollowRequestResolved(account: Account, requestId: string): Promise<boolean> {
  return (await getFollowRequestTerminalState(account, requestId)) !== null
}

export function emitFollowRequestStateChanged(detail: FollowRequestStateChangedDetail) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || typeof CustomEvent === 'undefined') return
  window.dispatchEvent(new CustomEvent(FOLLOW_REQUEST_STATE_CHANGED_EVENT, { detail }))
}

export async function markFollowRequestTerminalState(
  account: Account,
  requestId: string,
  state: FollowRequestResolution
): Promise<FollowRequestState> {
  const accountIdentity = localAccountIdentity(account)
  if (accountIdentity === null || !requestId) {
    throw new Error('Follow request terminal state requires both an account and a request identity')
  }
  const terminal: FollowRequestState = {
    account_id: accountIdentity,
    request_id: String(requestId),
    state,
    updated_at: new Date().toISOString()
  }
  await db.followRequestStates.put(terminal)
  emitFollowRequestStateChanged({
    accountId: String(accountIdentity),
    requestId: String(requestId),
    state
  })
  return terminal
}

export async function filterPendingFollowRequests<T extends FollowRequestLike>(account: Account, requests: Array<T>): Promise<Array<T>> {
  const resolved = await Promise.all(
    requests.map(async request => {
      const requestId = getRequesterId(request)
      if (!requestId) return false
      return await isFollowRequestResolved(account, requestId)
    })
  )
  return requests.filter((_, index) => !resolved[index])
}

export async function filterPendingFollowRequestNotifications(
  account: Account,
  notifications: Array<Entity.Notification>
): Promise<Array<Entity.Notification>> {
  const resolved = await Promise.all(
    notifications.map(async notification => {
      const requestId = getFollowRequestNotificationRequesterId(notification)
      if (!requestId) return false
      return await isFollowRequestResolved(account, requestId)
    })
  )
  return notifications.filter((_, index) => !resolved[index])
}

export async function loadPendingFollowRequests(
  account: Account,
  client: MegalodonInterface
): Promise<Array<Entity.FollowRequest | Entity.Account>> {
  const res = await client.getFollowRequests()
  return await filterPendingFollowRequests(account, res.data)
}

/**
 * Resolve a follow request exactly once for a local account.
 *
 * The account ID and requester ID are both part of the persisted key, so the
 * same requester can still have an independent pending request for another
 * logged-in account. Once the server action succeeds, the terminal state is
 * written before the event is emitted, making both the follow request list and
 * the notification timeline ignore the request after a reload/reconnect.
 */
export async function resolveFollowRequest(
  account: Account,
  client: MegalodonInterface,
  requestId: string,
  state: FollowRequestResolution
): Promise<FollowRequestResolutionResult> {
  const accountId = localAccountId(account)
  if (!accountId || !requestId) {
    throw new Error('Follow request resolution requires both an account and a request identity')
  }
  const key = `${accountId}:${String(requestId)}`
  if (resolvingRequests.has(key)) return 'busy'

  // Add the guard before the first await so two rapid clicks cannot both pass
  // the "already resolved" check and reach the API.
  resolvingRequests.add(key)
  try {
    const existingState = await getFollowRequestTerminalState(account, String(requestId))
    if (existingState !== null) {
      // A stale view may still be showing the terminal request. Re-emit its
      // persisted state so the list and notification timeline invalidate it
      // without sending another authorize/reject request.
      emitFollowRequestStateChanged({
        accountId,
        requestId: String(requestId),
        state: existingState
      })
      return 'already-resolved'
    }
    if (state === 'accepted') {
      await client.acceptFollowRequest(String(requestId))
    } else {
      await client.rejectFollowRequest(String(requestId))
    }
    await markFollowRequestTerminalState(account, String(requestId), state)
    return 'resolved'
  } finally {
    resolvingRequests.delete(key)
  }
}
