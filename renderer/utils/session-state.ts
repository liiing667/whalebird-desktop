/**
 * Pure state machine for desktop account sessions ("desktop account token
 * refresh and streaming session rebinding").
 *
 * It intentionally has no React, network or database dependency so that the
 * refresh/freeze/re-authorization behavior can be reasoned about and tested in
 * isolation.
 */

export type SessionStatus = 'active' | 'frozen'

export type SessionState = {
  status: SessionStatus
  /**
   * Identity generation. It is only incremented when an account is authorized
   * or re-authorized. A short-lived access token refresh keeps the same
   * generation so that an established timeline streaming socket is not torn
   * down.
   */
  generation: number
}

export const initialSessionState = (generation = 0): SessionState => ({
  status: 'active',
  generation
})

/**
 * A refresh failure (or any authenticated request failing with an
 * authorization error) freezes the session. The generation is untouched
 * because no new identity has been established.
 */
export const freezeSession = (state: SessionState): SessionState => ({
  status: 'frozen',
  generation: state.generation
})

/**
 * A successful short-lived token refresh keeps the session active and does not
 * change the generation, therefore live streaming connections stay bound.
 */
export const refreshSucceeded = (state: SessionState): SessionState => ({
  status: 'active',
  generation: state.generation
})

/**
 * Re-authorization establishes a brand-new identity: the session becomes
 * active again and the generation is incremented. Every streaming socket
 * created for a previous generation must be closed and re-opened against the
 * new generation.
 */
export const reauthorizeSession = (state: SessionState): SessionState => ({
  status: 'active',
  generation: state.generation + 1
})

export const isFrozen = (state: SessionState): boolean => state.status === 'frozen'

/**
 * Megalodon rejects with axios errors, which carry the HTTP status code at
 * `response.status`. Streaming sockets emit `error` events whose payload may be
 * either such an axios error, a plain Error or a raw status-like object.
 */
export const isAuthorizationError = (err: unknown): boolean => {
  if (err === null || err === undefined) return false
  const anyErr = err as Record<string, any>
  const status = anyErr?.response?.status ?? anyErr?.statusCode ?? anyErr?.status
  if (status === 401 || status === 403) return true
  const message = (anyErr?.message ?? '') as string
  return /\b(401|403)\b/.test(message) || /unauthor/i.test(message)
}
