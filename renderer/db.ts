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
  sns: 'mastodon' | 'pleroma' | 'firefish' | 'friendica' | 'pixelfed'
  // Bumped every time the account is (re-)authorized. Streaming sockets created
  // for an older generation are discarded, so re-authorization always rebinds
  // the streaming connection to the fresh identity.
  session_generation: number
}

export class SubClassedDexie extends Dexie {
  // 'friends' is added by dexie when declaring the stores()
  // We just tell the typing system this is the case
  accounts!: Table<Account>

  constructor() {
    super('whalebird')
    this.version(1).stores({
      accounts: '++id, username, account_id, avatar, client_id, client_secret, access_token, refresh_token, url, domain, sns'
    })
    this.version(2).stores({
      accounts:
        '++id, username, account_id, avatar, client_id, client_secret, access_token, refresh_token, url, domain, sns, session_generation'
    }).upgrade(async transaction => {
      // Accounts created before sessions existed have no generation; treat
      // them as the first generation.
      await transaction.table('accounts').toCollection().modify(account => {
        if (account.session_generation === undefined || account.session_generation === null) {
          account.session_generation = 0
        }
      })
    })
  }
}

export const db = new SubClassedDexie()
