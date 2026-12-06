import Dexie, { type Table } from 'dexie'

export type Account = {
  id?: number
  username: string
  account_id: string
  avatar: string
  client_id: string
  client_secret: string
  access_token: string
  refresh_token: string | null
  url: string
  domain: string
  sns: 'mastodon' | 'pleroma' | 'friendica' | 'firefish' | 'pixelfed'
}

export type SearchHistoryEntry = {
  id?: number
  // The scope contains both the local account and the remote instance identity.
  scopeKey: string
  accountId: number | null
  accountRemoteId: string
  instanceKey: string
  domain: string
  query: string
  normalizedQuery: string
  createdAt: number
  updatedAt: number
}

export class SubClassedDexie extends Dexie {
  // 'friends' is added by dexie when declaring the stores()
  // We just tell the typing system this is the case
  accounts!: Table<Account>
  searchHistory!: Table<SearchHistoryEntry>

  constructor() {
    super('whalebird')
    this.version(1).stores({
      accounts: '++id, username, account_id, avatar, client_id, client_secret, access_token, refresh_token, url, domain, sns'
    })
    this.version(2).stores({
      accounts: '++id, username, account_id, avatar, client_id, client_secret, access_token, refresh_token, url, domain, sns',
      searchHistory: '++id, scopeKey, normalizedQuery, updatedAt, [scopeKey+normalizedQuery]'
    })
  }
}

export const db = new SubClassedDexie()
