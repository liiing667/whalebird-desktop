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

export type WindowDraftRow = {
  windowId: string
  scopeKey: string
  body: string
  spoiler: string
  spoilerEnabled: boolean
  visibility: 'public' | 'unlisted' | 'private' | 'direct' | 'local'
  updatedAt: number
}

export const composeDraftScopeKey = (accountId?: number | null, replyTargetId?: string | null): string => {
  return `account:${accountId ?? 'unknown'}:${replyTargetId ? `reply:${replyTargetId}` : 'timeline'}`
}

export class SubClassedDexie extends Dexie {
  // 'friends' is added by dexie when declaring the stores()
  // We just tell the typing system this is the case
  accounts!: Table<Account>
  windowDrafts!: Table<WindowDraftRow>

  constructor() {
    super('whalebird')
    this.version(1).stores({
      accounts: '++id, username, account_id, avatar, client_id, client_secret, access_token, refresh_token, url, domain, sns'
    })
    // Drafts are keyed by the stable window identity AND the compose scope.
    // The same account/timeline scope in two windows therefore has two rows.
    this.version(2).stores({
      windowDrafts: '[windowId+scopeKey], windowId, scopeKey, updatedAt'
    })
  }
}

export const db = new SubClassedDexie()
