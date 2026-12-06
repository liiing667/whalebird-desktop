import { useEffect, useMemo, useRef, useState } from 'react'
import type { MegalodonInterface } from 'megalodon'
import type { Account } from '@/db'
import { getSearchScope } from './searchIsolation'
import { SearchControllerState, SearchHistoryStore, SearchIsolationController } from './searchController'
import { createDexieSearchHistoryStore } from './searchHistory'

export function useSearchController(account: Account, client: MegalodonInterface, historyStore?: SearchHistoryStore) {
  const scope = useMemo(() => getSearchScope(account), [account])
  const controllerRef = useRef<SearchIsolationController | null>(null)

  if (controllerRef.current === null) {
    controllerRef.current = new SearchIsolationController(scope, client, historyStore ?? createDexieSearchHistoryStore(account))
  }

  const [state, setState] = useState<SearchControllerState>(() => controllerRef.current!.getState())

  useEffect(() => {
    const controller = controllerRef.current!
    const unsubscribe = controller.subscribe(setState)
    void controller.hydrateHistory()

    return () => {
      unsubscribe()
      controller.dispose()
      controllerRef.current = null
    }
  }, [])

  return { scope, controller: controllerRef.current!, state }
}
