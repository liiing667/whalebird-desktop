import type { Account } from '@/db'
import type { MegalodonInterface, WebSocketInterface } from 'megalodon'
import type { SessionState } from './session-state.ts'
import {
  freezeSession,
  initialSessionState,
  isAuthorizationError,
  isFrozen,
  reauthorizeSession,
  refreshSucceeded
} from './session-state.ts'

const APP_NAME = 'Whalebird'

export type ClientGenerator = (
  sns: Account['sns'],
  baseUrl: string,
  accessToken: string,
  userAgent: string
) => MegalodonInterface

type AccountStore = {
  update: (id: number, changes: Partial<Account>) => Promise<unknown>
}

// The real megalodon generator is loaded lazily and cached so this module
// stays importable in unit tests where the npm package is not installed. The
// dynamic import is coalesced: every consumer awaits the same promise, so it
// does not matter whether application startup or the first client wins the
// race.
let generatorPromise: Promise<typeof import('megalodon')['default']> | null = null
const loadGenerator = (): Promise<typeof import('megalodon')['default']> => {
  if (!generatorPromise) {
    generatorPromise = import('megalodon').then(mod => mod.default)
  }
  return generatorPromise
}

// Becomes usable after `warmupSessionClient()` resolves during app startup.
// Tests inject their own generator and never touch this default.
let generatorHolder: typeof import('megalodon')['default'] | null = null
const defaultGenerator: ClientGenerator = (sns, baseUrl, accessToken, userAgent) => {
  if (!generatorHolder) {
    throw new Error('megalodon generator has not been initialized; call warmupSessionClient() first')
  }
  return generatorHolder(sns, baseUrl, accessToken, userAgent)
}

/** Must be awaited once during application startup before creating clients. */
export const warmupSessionClient = async (): Promise<void> => {
  generatorHolder = await loadGenerator()
}

// Resolved lazily so this module can be unit-tested without a bundler or the
// Dexie-backed database available.
let defaultStore: AccountStore | null = null
const getDefaultStore = async (): Promise<AccountStore> => {
  if (!defaultStore) {
    const { db } = await import('@/db')
    defaultStore = db.accounts
  }
  return defaultStore
}

/**
 * Error raised when a call is attempted against a frozen session. Surfacing a
 * dedicated error lets the UI distinguish "session is intentionally blocked"
 * from an ordinary network failure.
 */
export class SessionFrozenError extends Error {
  readonly accountId: number
  constructor(accountId: number) {
    super('Session is frozen because the access token could not be refreshed. Re-authorization is required.')
    this.name = 'SessionFrozenError'
    this.accountId = accountId
  }
}

/** Methods that mutate server-side data and therefore must be frozen. */
const WRITE_METHODS = new Set([
  'postStatus',
  'editStatus',
  'deleteStatus',
  'reblogStatus',
  'unreblogStatus',
  'favouriteStatus',
  'unfavouriteStatus',
  'bookmarkStatus',
  'unbookmarkStatus',
  'uploadMedia',
  'updateMedia',
  'followAccount',
  'unfollowAccount',
  'blockAccount',
  'unblockAccount',
  'blockDomain',
  'unblockDomain',
  'muteAccount',
  'unmuteAccount',
  'votePoll',
  'postStatusPoll',
  'createEmojiReaction',
  'deleteEmojiReaction',
  'postConversation',
  'dismissNotification',
  'dismissNotifications',
  'readNotifications',
  'acceptFollowRequest',
  'rejectFollowRequest',
  'followTag',
  'unfollowTag',
  'createList',
  'updateList',
  'deleteList',
  'addAccountsToList',
  'deleteAccountsFromList',
  'updateCredentials',
  'report',
  'saveMarkers'
])

/** Streaming factories establish a long-lived, identity-bound connection. */
const STREAMING_METHODS = new Set([
  'userStreaming',
  'localStreaming',
  'publicStreaming',
  'directStreaming',
  'listStreaming',
  'tagStreaming'
])

type Listener = (state: SessionState) => void

/**
 * Owns the lifecycle of a single account session:
 *
 * - transparently refreshes short-lived access tokens on authorization errors
 * - freezes all writes and streaming when a refresh cannot be recovered
 * - increments the identity generation on re-authorization so stale streaming
 *   sockets created for a previous identity are torn down and rebound
 */
export class SessionManager {
  private account: Account
  private readonly generateClient: ClientGenerator
  private readonly store: AccountStore | null
  private state: SessionState
  private client: MegalodonInterface
  private accessToken: string
  private clientToken: string
  private refreshInFlight: Promise<string> | null = null
  private listeners = new Set<Listener>()

  constructor(
    account: Account,
    generateClient: ClientGenerator = defaultGenerator,
    store: AccountStore | null = null
  ) {
    this.account = account
    this.generateClient = generateClient
    this.store = store
    this.state = initialSessionState(account.session_generation ?? 0)
    this.accessToken = account.access_token
    this.client = generateClient(account.sns, account.url, this.accessToken, APP_NAME)
    this.clientToken = this.accessToken
  }

  private async persist(id: number, changes: Partial<Account>): Promise<void> {
    if (this.store) {
      await this.store.update(id, changes)
      return
    }
    const accounts = await getDefaultStore()
    await accounts.update(id, changes)
  }

  getAccount(): Account {
    return this.account
  }

  getState(): SessionState {
    return this.state
  }

  getGeneration(): number {
    return this.state.generation
  }

  isFrozen(): boolean {
    return isFrozen(this.state)
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private setState(next: SessionState) {
    this.state = next
    this.listeners.forEach(listener => listener(next))
  }

  /**
   * A client whose every call is guarded by the session state. Components keep
   * using the familiar MegalodonInterface instead of calling the manager
   * directly.
   */
  createClient(): MegalodonInterface {
    const manager = this
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return new Proxy({} as MegalodonInterface, {
      get(_target, property: string) {
        if (typeof property !== 'string') {
          return undefined
        }
        if (STREAMING_METHODS.has(property)) {
          return (...args: unknown[]) => manager.openStreaming(property, args)
        }
        const target = manager.getRawClient() as unknown as Record<string, unknown>
        const value = target[property]
        if (typeof value !== 'function') {
          return value
        }
        return (...args: unknown[]) => manager.invoke(property, args, value.bind(target))
      }
    })
  }

  /**
   * Returns the underlying client, rebuilding it when the access token has been
   * rotated. Reads are allowed on a frozen session so the user can still view
   * cached data, but writes are blocked.
   */
  private getRawClient(): MegalodonInterface {
    if (this.clientToken !== this.accessToken) {
      this.client = this.generateClient(this.account.sns, this.account.url, this.accessToken, APP_NAME)
      this.clientToken = this.accessToken
    }
    return this.client
  }

  private async invoke(method: string, args: unknown[], call: () => Promise<unknown>): Promise<unknown> {
    if (this.isFrozen() && WRITE_METHODS.has(method)) {
      throw new SessionFrozenError(this.account.id as number)
    }
    const isWrite = WRITE_METHODS.has(method)
    try {
      return await call()
    } catch (err) {
      if (!isAuthorizationError(err)) {
        throw err
      }
      // The stored token was rejected. Attempt a single transparent refresh.
      const refreshed = await this.refreshAccessToken()
      if (refreshed === null) {
        this.setState(freezeSession(this.state))
        // Writes are blocked with a dedicated error so the UI can prompt for
        // re-authorization. A failed read surfaces the original error and is
        // handled by the calling component (the timeline stays visible).
        if (isWrite) {
          throw new SessionFrozenError(this.account.id as number)
        }
        throw err
      }
      const retriedClient = this.getRawClient() as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
      return retriedClient[method](...args)
    }
  }

  /**
   * Performs an OAuth refresh. Coalesces concurrent failures so only one
   * refresh request is in flight at a time. Returns the new access token, or
   * `null` when refreshing is impossible (no refresh token, network error,
   * rejected grant, ...). A successful refresh does not change the generation,
   * so timeline streaming stays connected.
   */
  async refreshAccessToken(): Promise<string | null> {
    if (this.refreshInFlight) {
      return this.refreshInFlight
    }
    if (!this.account.refresh_token) {
      return null
    }
    this.refreshInFlight = this.doRefresh()
    try {
      return await this.refreshInFlight
    } finally {
      this.refreshInFlight = null
    }
  }

  private async doRefresh(): Promise<string | null> {
    try {
      const refreshClient = this.generateClient(this.account.sns, this.account.url, '', APP_NAME)
      const tokenData = await refreshClient.refreshToken(
        this.account.client_id,
        this.account.client_secret,
        this.account.refresh_token as string
      )
      this.accessToken = tokenData.access_token
      const updated: Partial<Account> = { access_token: tokenData.access_token }
      if (tokenData.refresh_token) {
        updated.refresh_token = tokenData.refresh_token
        this.account = Object.assign({}, this.account, { refresh_token: tokenData.refresh_token })
      }
      this.account = Object.assign({}, this.account, { access_token: tokenData.access_token })
      if (this.account.id !== undefined) {
        await this.persist(this.account.id, updated)
      }
      // Rebuild the client bound to the fresh token.
      this.client = this.generateClient(this.account.sns, this.account.url, this.accessToken, APP_NAME)
      this.clientToken = this.accessToken
      this.setState(refreshSucceeded(this.state))
      return this.accessToken
    } catch (err) {
      console.error(`token refresh failed for ${this.account.domain}:`, err)
      return null
    }
  }

  /**
   * Re-authorization establishes a new identity. The generation is incremented
   * and sockets belonging to older generations are stopped before the new
   * streaming connection is opened.
   */
  async reauthorize(accessToken: string, refreshToken: string | null): Promise<void> {
    this.accessToken = accessToken
    this.account = Object.assign({}, this.account, {
      access_token: accessToken,
      refresh_token: refreshToken
    })
    if (this.account.id !== undefined) {
      await this.persist(this.account.id, {
        access_token: accessToken,
        refresh_token: refreshToken
      })
    }
    this.client = this.generateClient(this.account.sns, this.account.url, this.accessToken, APP_NAME)
    this.clientToken = this.accessToken
    this.stopStaleSockets()
    this.setState(reauthorizeSession(this.state))
    if (this.account.id !== undefined) {
      await this.persist(this.account.id, { session_generation: this.state.generation })
    }
  }

  private sockets = new Map<WebSocketInterface, number>()

  private stopStaleSockets() {
    this.sockets.forEach((_generation, socket) => {
      try {
        socket.removeAllListeners()
        socket.stop()
      } catch (err) {
        console.error('failed to close stale streaming socket', err)
      }
    })
    this.sockets.clear()
  }

  /**
   * Opens a streaming socket bound to the current generation. While frozen,
   * streaming is refused so the connection cannot keep using the rejected
   * identity. If the socket later reports an authorization error the session
   * is frozen and the socket is closed.
   */
  private async openStreaming(method: string, args: unknown[]): Promise<WebSocketInterface> {
    if (this.isFrozen()) {
      throw new SessionFrozenError(this.account.id as number)
    }
    const generation = this.state.generation
    const raw = this.getRawClient() as unknown as Record<string, (...a: unknown[]) => Promise<WebSocketInterface>>
    const socket = await raw[method](...args)
    this.sockets.set(socket, generation)
    socket.on('error', (err: unknown) => {
      if (this.sockets.get(socket) !== this.state.generation) {
        // Socket belongs to a superseded identity; ignore its events.
        return
      }
      if (isAuthorizationError(err)) {
        console.error(`streaming authorization error for ${this.account.domain}, freezing session`, err)
        this.closeSocket(socket)
        this.refreshAccessToken().then(token => {
          if (token === null) {
            this.setState(freezeSession(this.state))
          }
        })
      }
    })
    return socket
  }

  private closeSocket(socket: WebSocketInterface) {
    try {
      socket.removeAllListeners()
      socket.stop()
    } catch (err) {
      console.error('failed to close streaming socket', err)
    }
    this.sockets.delete(socket)
  }

  dispose() {
    this.stopStaleSockets()
    this.listeners.clear()
  }
}

/**
 * Process-wide registry of session managers, keyed by Dexie account id. The
 * same manager (and therefore the same generation) is shared by every
 * component rendering a given account.
 */
const managers = new Map<number, SessionManager>()

export const getSessionManager = (account: Account): SessionManager => {
  const id = account.id as number
  let manager = managers.get(id)
  if (!manager) {
    manager = new SessionManager(account)
    managers.set(id, manager)
  }
  return manager
}

export const disposeSessionManager = (accountId: number): void => {
  const manager = managers.get(accountId)
  if (manager) {
    manager.dispose()
    managers.delete(accountId)
  }
}

/** Builds a session-aware megalodon client for an account. */
export const createSessionClient = (account: Account): MegalodonInterface => {
  return getSessionManager(account).createClient()
}
