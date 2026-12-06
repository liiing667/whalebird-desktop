import { Account } from '@/db'
import generateNotification from '@/utils/notification'
import { unreadCount } from '@/entities/marker'
import { Entity, MegalodonInterface, WebSocketInterface } from 'megalodon'
import { createContext, useContext, useRef, useState } from 'react'
import { useUnreads } from './unreads'
import { useIntl } from 'react-intl'
import { SessionFrozenError, createSessionClient, disposeSessionManager, getSessionManager } from '@/utils/session'
import { useSessions } from './sessions'

type Context = {
  addAccount: (account: Account) => void
  removeAccount: (account: Account) => void
  removeAll: () => void
}

const AccountsContext = createContext<Context>({
  addAccount: (_: Account) => {},
  removeAccount: (_: Account) => {},
  removeAll: () => {}
})

AccountsContext.displayName = 'AccountsContext'

export const useAccounts = () => {
  return useContext(AccountsContext)
}

type Props = {
  children: React.ReactNode
}

export const AccountsProvider: React.FC<Props> = ({ children }) => {
  const [_accounts, setAccounts] = useState<Array<Account>>([])
  const streamings = useRef<{ [key: string]: WebSocketInterface }>({})
  const unsubscribers = useRef<{ [key: string]: () => void }>({})
  const { setUnreads } = useUnreads()
  const { formatMessage } = useIntl()
  const { register, unregister } = useSessions()

  const stopStreaming = (account: Account) => {
    if (!account.id) return
    const socket = streamings.current[account.id]
    if (socket) {
      socket.removeAllListeners()
      socket.stop()
      delete streamings.current[account.id]
      console.log(`close user streaming for ${account.domain}`)
    }
  }

  const startStreaming = async (account: Account) => {
    if (!account.id) return
    // Re-authorization bumps the generation: drop any socket bound to the
    // previous identity before rebinding to the fresh session.
    stopStreaming(account)

    const client = createSessionClient(account)
    let notifications
    try {
      notifications = (await client.getNotifications()).data
    } catch (err) {
      if (err instanceof SessionFrozenError) {
        // The session is frozen: writes and streaming stay blocked until the
        // user re-authorizes.
        console.warn(`skip user streaming for frozen account ${account.domain}`)
        return
      }
      throw err
    }
    try {
      const res = await client.getMarkers(['notifications'])
      const marker = res.data as Entity.Marker
      if (marker.notifications) {
        const count = unreadCount(marker.notifications, notifications)
        setUnreads(current =>
          Object.assign({}, current, {
            [account.id?.toString()]: count
          })
        )
      }
    } catch (err) {
      console.error(err)
    }

    const socket = await client.userStreaming()
    streamings.current = Object.assign({}, streamings.current, {
      [account.id]: socket
    })
    socket.on('connect', () => {
      console.log(`connect to user streaming for ${account.domain}`)
    })
    socket.on('notification', (notification: Entity.Notification) => {
      const [title, body, icon] = generateNotification(notification, formatMessage)
      if (title.length > 0) {
        new window.Notification(title, { body: body, icon: icon })
      }
      updateUnreads(account, client)
    })
  }

  const addAccount = (account: Account) => {
    setAccounts(current =>
      current.some(a => a.id === account.id) ? current.map(a => (a.id === account.id ? account : a)) : [...current, account]
    )
    if (account.id === undefined) return
    register(account)
    const manager = getSessionManager(account)
    const accountRef = { current: account }
    // A single subscription per account drives freeze/re-authorization
    // transitions of the user streaming socket.
    if (!unsubscribers.current[account.id]) {
      let lastGeneration = manager.getGeneration()
      unsubscribers.current[account.id] = manager.subscribe(state => {
        if (state.status === 'frozen') {
          stopStreaming(accountRef.current)
        } else if (state.generation !== lastGeneration) {
          // New identity after re-authorization: the old socket was already
          // closed by the session manager, open one for the new generation.
          lastGeneration = state.generation
          startStreaming(accountRef.current)
        }
      })
    } else {
      // Re-authorization of an already tracked account. The state subscription
      // restarts streaming for the new generation; do not open a duplicate
      // socket here.
      return
    }
    startStreaming(account)
  }

  const removeAccount = (account: Account) => {
    setAccounts(current => current.filter(a => a.id !== account.id))
    stopStreaming(account)
    if (account.id !== undefined) {
      const unsubscribe = unsubscribers.current[account.id]
      if (unsubscribe) {
        unsubscribe()
        delete unsubscribers.current[account.id]
      }
      unregister(account.id)
      disposeSessionManager(account.id)
    }
  }

  const removeAll = () => {
    setAccounts([])
    Object.keys(streamings.current).map(key => {
      streamings.current[key].removeAllListeners()
      streamings.current[key].stop()
    })
    console.log('close all user streamings')
    streamings.current = {}
    Object.keys(unsubscribers.current).map(key => {
      unsubscribers.current[key]()
    })
    unsubscribers.current = {}
  }

  const updateUnreads = async (account: Account, client: MegalodonInterface) => {
    try {
      const res = await client.getMarkers(['notifications'])
      const marker = res.data as Entity.Marker
      if (marker.notifications) {
        const notifications = (await client.getNotifications()).data
        const count = unreadCount(marker.notifications, notifications)
        setUnreads(current =>
          Object.assign({}, current, {
            [account.id?.toString()]: count
          })
        )
      }
    } catch (err) {
      console.error(err)
    }
  }

  return <AccountsContext.Provider value={{ addAccount, removeAccount, removeAll }}>{children}</AccountsContext.Provider>
}
