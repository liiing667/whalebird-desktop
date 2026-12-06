import type { Entity } from 'megalodon'
import {
  emptySearchResults,
  IsolatedSearchResultCache,
  isAbortError,
  SearchHistoryRecord,
  SearchRequestCoordinator,
  SearchScope
} from './searchIsolation'

export type SearchControllerState = {
  query: string
  results: Entity.Results
  loading: boolean
  history: SearchHistoryRecord[]
  error: string | null
}

export type SearchClientLike = {
  search: (query: string, options?: { signal?: AbortSignal }) => Promise<{ data: Entity.Results }>
}

export type NewSearchHistoryRecord = Omit<SearchHistoryRecord, 'id' | 'updatedAt'> & {
  updatedAt?: number
}

export interface SearchHistoryStore {
  list: (scopeKey: string) => Promise<SearchHistoryRecord[]>
  add: (record: NewSearchHistoryRecord) => Promise<SearchHistoryRecord>
  clear: (scopeKey: string) => Promise<void>
  remove?: (id: number | string) => Promise<void>
}

type SearchControllerOptions = {
  cache?: IsolatedSearchResultCache
  maxHistory?: number
}

const defaultSearchResultCache = new IsolatedSearchResultCache()

export class SearchIsolationController {
  private readonly coordinator = new SearchRequestCoordinator()
  private readonly cache: IsolatedSearchResultCache
  private readonly maxHistory: number
  private state: SearchControllerState
  private readonly listeners = new Set<(state: SearchControllerState) => void>()
  private disposed = false

  constructor(
    private readonly scope: SearchScope,
    private readonly client: SearchClientLike,
    private readonly historyStore: SearchHistoryStore,
    options: SearchControllerOptions = {}
  ) {
    this.cache = options.cache ?? defaultSearchResultCache
    this.maxHistory = options.maxHistory ?? 20
    this.state = {
      query: '',
      results: emptySearchResults(),
      loading: false,
      history: [],
      error: null
    }
  }

  get scopeKey(): string {
    return this.scope.scopeKey
  }

  getState(): SearchControllerState {
    return this.state
  }

  subscribe(listener: (state: SearchControllerState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private patch(patch: Partial<SearchControllerState>): void {
    if (this.disposed) return
    this.state = { ...this.state, ...patch }
    this.listeners.forEach(listener => listener(this.state))
  }

  async hydrateHistory(): Promise<void> {
    try {
      const history = await this.historyStore.list(this.scope.scopeKey)
      if (this.disposed) return
      this.patch({ history })
    } catch (error) {
      console.error('Failed to load search history', error)
    }
  }

  reset(): void {
    this.coordinator.cancel()
    this.patch({
      query: '',
      results: emptySearchResults(),
      loading: false,
      error: null
    })
  }

  async search(rawQuery: string, options: { recordHistory?: boolean } = {}): Promise<void> {
    const query = rawQuery.trim()
    if (query.length === 0 || this.disposed) return

    const recordHistory = options.recordHistory !== false
    const token = this.coordinator.begin()
    const cachedResults = this.cache.get(this.scope.scopeKey, query)

    this.patch({
      query,
      loading: true,
      error: null,
      results: cachedResults ?? emptySearchResults()
    })

    let response: { data: Entity.Results }
    try {
      response = await this.client.search(query, { signal: token.signal })
    } catch (error) {
      if (!this.coordinator.isCurrent(token) || isAbortError(error)) {
        return
      }
      this.patch({
        loading: false,
        error: error instanceof Error ? error.message : String(error)
      })
      return
    }

    if (!this.coordinator.isCurrent(token)) {
      return
    }

    const results = response.data ?? emptySearchResults()
    this.cache.set(this.scope.scopeKey, query, results)

    let history = this.state.history
    if (recordHistory) {
      try {
        const now = Date.now()
        const entry = await this.historyStore.add({
          scopeKey: this.scope.scopeKey,
          query,
          normalizedQuery: query.trim().toLowerCase().replace(/\s+/g, ' '),
          updatedAt: now
        })
        if (this.coordinator.isCurrent(token)) {
          history = [
            entry,
            ...this.state.history.filter(item => item.normalizedQuery !== entry.normalizedQuery && item.id !== entry.id)
          ].slice(0, this.maxHistory)
        }
      } catch (error) {
        console.error('Failed to save search history', error)
      }
    }

    if (!this.coordinator.isCurrent(token)) {
      return
    }

    this.patch({ results, loading: false, history, error: null })
  }

  async clearHistory(): Promise<void> {
    await this.historyStore.clear(this.scope.scopeKey)
    this.patch({ history: [] })
  }

  async removeHistory(id: number | string): Promise<void> {
    await this.historyStore.remove?.(id)
    this.patch({ history: this.state.history.filter(item => item.id !== id) })
  }

  dispose(): void {
    this.disposed = true
    this.coordinator.cancel()
    this.listeners.clear()
  }
}
