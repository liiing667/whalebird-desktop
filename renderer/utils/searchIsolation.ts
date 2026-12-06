import type { Entity } from 'megalodon'
import type { Account } from '@/db'

export const SEARCH_HISTORY_LIMIT = 20

export type SearchScope = {
  scopeKey: string
  accountId: number | null
  remoteAccountId: string
  instanceKey: string
  domain: string
}

type SearchScopeAccount = Pick<Account, 'account_id' | 'url' | 'domain'> & {
  id?: number
}

export type SearchHistoryRecord = {
  id?: number | string
  scopeKey: string
  query: string
  normalizedQuery: string
  updatedAt: number
}

export function normalizeSearchQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function normalizeInstanceKey(url?: string | null, domain?: string | null): string {
  const rawUrl = (url ?? '').trim()
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl)
      return `${parsed.protocol}//${parsed.host.toLowerCase()}`
    } catch {
      // Older account records may contain only a domain or a malformed URL.
    }
  }
  return (domain ?? rawUrl)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
}

export function getSearchScope(account: SearchScopeAccount): SearchScope {
  const instanceKey = normalizeInstanceKey(account.url, account.domain)
  const accountId = typeof account.id === 'number' ? account.id : null
  const remoteAccountId = account.account_id || 'unknown'

  return {
    scopeKey: `${accountId ?? 'local'}:${remoteAccountId}:${instanceKey}`,
    accountId,
    remoteAccountId,
    instanceKey,
    domain: account.domain || instanceKey
  }
}

export function searchCacheKey(scopeKey: string, query: string): string {
  return `${scopeKey}\u0000${normalizeSearchQuery(query)}`
}

export function emptySearchResults(): Entity.Results {
  return {
    accounts: [],
    hashtags: [],
    statuses: []
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { name?: string; code?: string; message?: string }
  return (
    candidate.name === 'AbortError' || candidate.code === 'ABORT_ERR' || /aborted|abort|canceled|cancelled/i.test(candidate.message ?? '')
  )
}

export type SearchRequestToken = {
  sequence: number
  signal: AbortSignal
}

export class SearchRequestCoordinator {
  private sequence = 0
  private controller: AbortController | null = null

  begin(): SearchRequestToken {
    this.cancel()
    const controller = new AbortController()
    this.controller = controller
    this.sequence += 1
    return { sequence: this.sequence, signal: controller.signal }
  }

  cancel(): void {
    this.controller?.abort()
    this.controller = null
    this.sequence += 1
  }

  isCurrent(token: SearchRequestToken): boolean {
    return this.sequence === token.sequence && !token.signal.aborted
  }
}

export class IsolatedSearchResultCache {
  private entries = new Map<string, { results: Entity.Results; updatedAt: number }>()

  get(scopeKey: string, query: string): Entity.Results | undefined {
    return this.entries.get(searchCacheKey(scopeKey, query))?.results
  }

  set(scopeKey: string, query: string, results: Entity.Results): void {
    this.entries.set(searchCacheKey(scopeKey, query), { results, updatedAt: Date.now() })
  }

  clearScope(scopeKey: string): void {
    const prefix = `${scopeKey}\u0000`
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key)
      }
    }
  }

  clear(): void {
    this.entries.clear()
  }

  size(): number {
    return this.entries.size
  }
}

export function suggestionsForHistory(history: Array<Pick<SearchHistoryRecord, 'query'>>, query: string, limit = 8): Array<string> {
  const needle = normalizeSearchQuery(query)
  const seen = new Set<string>()
  const suggestions: Array<string> = []

  for (const entry of history) {
    const value = entry.query?.trim()
    if (!value) continue
    const normalized = normalizeSearchQuery(value)
    if (needle && !normalized.includes(needle)) continue
    if (seen.has(normalized)) continue
    seen.add(normalized)
    suggestions.push(value)
    if (suggestions.length >= limit) break
  }

  return suggestions
}
