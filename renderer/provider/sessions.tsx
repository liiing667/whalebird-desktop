import type { Account } from '@/db'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { SessionFrozenError, SessionManager, getSessionManager } from '@/utils/session'
import type { SessionState } from '@/utils/session-state'
import { initialSessionState } from '@/utils/session-state'

type SessionsContextValue = {
  /** Current session state for an account, or the default active state. */
  sessionState: (accountId: number | undefined) => SessionState
  isFrozen: (accountId: number | undefined) => boolean
  /** Re-authorize an existing account with a fresh token pair. */
  reauthorize: (account: Account, accessToken: string, refreshToken: string | null) => Promise<void>
  /** Register an account so its session state is tracked by the UI. */
  register: (account: Account) => void
  /** Forget an account's session (on account removal). */
  unregister: (accountId: number) => void
  frozenError: (err: unknown) => boolean
}

const defaultValue: SessionsContextValue = {
  sessionState: () => initialSessionState(0),
  isFrozen: () => false,
  reauthorize: async () => {},
  register: () => {},
  unregister: () => {},
  frozenError: () => false
}

const SessionsContext = createContext<SessionsContextValue>(defaultValue)
SessionsContext.displayName = 'SessionsContext'

export const useSessions = () => useContext(SessionsContext)

type Props = {
  children: React.ReactNode
}

export const SessionsProvider: React.FC<Props> = ({ children }) => {
  const [states, setStates] = useState<{ [accountId: number]: SessionState }>({})
  const managersRef = useRef<Map<number, SessionManager>>(new Map())
  const unsubscribersRef = useRef<Map<number, () => void>>(new Map())

  const syncState = useCallback((accountId: number, manager: SessionManager) => {
    setStates(current => Object.assign({}, current, { [accountId]: manager.getState() }))
  }, [])

  const register = useCallback(
    (account: Account) => {
      if (account.id === undefined) return
      if (managersRef.current.has(account.id)) return
      const manager = getSessionManager(account)
      managersRef.current.set(account.id, manager)
      syncState(account.id, manager)
      const unsubscribe = manager.subscribe(state => {
        setStates(current => Object.assign({}, current, { [account.id as number]: state }))
      })
      unsubscribersRef.current.set(account.id, unsubscribe)
    },
    [syncState]
  )

  const unregister = useCallback((accountId: number) => {
    managersRef.current.delete(accountId)
    const unsubscribe = unsubscribersRef.current.get(accountId)
    if (unsubscribe) {
      unsubscribe()
      unsubscribersRef.current.delete(accountId)
    }
    setStates(current => {
      const next = Object.assign({}, current)
      delete next[accountId]
      return next
    })
  }, [])

  const reauthorize = useCallback(async (account: Account, accessToken: string, refreshToken: string | null) => {
    if (account.id === undefined) return
    const manager = getSessionManager(account)
    await manager.reauthorize(accessToken, refreshToken)
    setStates(current => Object.assign({}, current, { [account.id as number]: manager.getState() }))
  }, [])

  const sessionState = useCallback(
    (accountId: number | undefined) => {
      if (accountId === undefined) return initialSessionState(0)
      return states[accountId] ?? initialSessionState(0)
    },
    [states]
  )

  const frozen = useCallback(
    (accountId: number | undefined) => {
      if (accountId === undefined) return false
      return (states[accountId] ?? initialSessionState(0)).status === 'frozen'
    },
    [states]
  )

  const frozenError = useCallback((err: unknown) => err instanceof SessionFrozenError, [])

  const value = useMemo(
    () => ({
      sessionState,
      isFrozen: frozen,
      reauthorize,
      register,
      unregister,
      frozenError
    }),
    [sessionState, frozen, reauthorize, register, unregister, frozenError]
  )

  useEffect(() => {
    return () => {
      managersRef.current.forEach(manager => manager.dispose())
      managersRef.current.clear()
      unsubscribersRef.current.forEach(unsubscribe => unsubscribe())
      unsubscribersRef.current.clear()
    }
  }, [])

  return <SessionsContext.Provider value={value}>{children}</SessionsContext.Provider>
}
