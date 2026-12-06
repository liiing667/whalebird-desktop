import { Account, db, SearchHistoryEntry } from '@/db'
import { getSearchScope, normalizeSearchQuery, SEARCH_HISTORY_LIMIT } from './searchIsolation'
import type { SearchHistoryStore } from './searchController'

export type { SearchHistoryEntry } from '@/db'

export async function listSearchHistory(account: Account): Promise<SearchHistoryEntry[]> {
  const scope = getSearchScope(account)
  return db.searchHistory.where('scopeKey').equals(scope.scopeKey).orderBy('updatedAt').reverse().toArray()
}

async function pruneSearchHistory(scopeKey: string): Promise<void> {
  const entries = await db.searchHistory.where('scopeKey').equals(scopeKey).orderBy('updatedAt').reverse().toArray()
  const stale = entries.slice(SEARCH_HISTORY_LIMIT)
  if (stale.length > 0) {
    await db.searchHistory.bulkDelete(stale.map(entry => entry.id).filter((id): id is number => typeof id === 'number'))
  }
}

export async function addSearchHistory(account: Account, rawQuery: string): Promise<SearchHistoryEntry> {
  const query = rawQuery.trim()
  if (query.length === 0) {
    throw new Error('Search history query must not be empty')
  }

  const scope = getSearchScope(account)
  const normalizedQuery = normalizeSearchQuery(query)
  const now = Date.now()
  const existing = await db.searchHistory.where('[scopeKey+normalizedQuery]').equals([scope.scopeKey, normalizedQuery]).first()

  if (existing?.id) {
    await db.searchHistory.update(existing.id, { query, updatedAt: now })
    await pruneSearchHistory(scope.scopeKey)
    return { ...existing, query, updatedAt: now }
  }

  const id = await db.searchHistory.add({
    scopeKey: scope.scopeKey,
    accountId: scope.accountId,
    accountRemoteId: scope.remoteAccountId,
    instanceKey: scope.instanceKey,
    domain: scope.domain,
    query,
    normalizedQuery,
    createdAt: now,
    updatedAt: now
  })
  await pruneSearchHistory(scope.scopeKey)
  const created = await db.searchHistory.get(id as number)
  if (created) {
    return created
  }
  return {
    id: id as number,
    scopeKey: scope.scopeKey,
    accountId: scope.accountId,
    accountRemoteId: scope.remoteAccountId,
    instanceKey: scope.instanceKey,
    domain: scope.domain,
    query,
    normalizedQuery,
    createdAt: now,
    updatedAt: now
  }
}

export async function clearSearchHistory(account: Account): Promise<void> {
  const scope = getSearchScope(account)
  await db.searchHistory.where('scopeKey').equals(scope.scopeKey).delete()
}

export async function removeSearchHistoryEntry(id: number): Promise<void> {
  await db.searchHistory.delete(id)
}

export function createDexieSearchHistoryStore(account: Account): SearchHistoryStore {
  return {
    list: () => listSearchHistory(account),
    add: record => addSearchHistory(account, record.query),
    clear: () => clearSearchHistory(account),
    remove: id => removeSearchHistoryEntry(Number(id))
  }
}
