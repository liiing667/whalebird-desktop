import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SessionFrozenError, SessionManager } from '../session.ts'
import type { Account } from '../../db.ts'

/**
 * End-to-end scenario matching the reported bug:
 * 1. Access token is rejected and the refresh fails.
 * 2. The account must freeze: writes and streaming are blocked immediately.
 * 3. Re-authorizing the same instance creates a new session generation, stops
 *    every socket bound to the previous identity and allows new connections.
 * 4. A normal short-lived refresh does not change the generation, so the
 *    timeline stream stays connected.
 */

const account: Account = {
  id: 7,
  username: 'bob',
  account_id: '7',
  avatar: '',
  client_id: 'cid',
  client_secret: 'csec',
  access_token: 'old-access',
  refresh_token: 'old-refresh',
  url: 'https://instance.test',
  domain: 'instance.test',
  sns: 'mastodon',
  session_generation: 0
}

function socket() {
  const listeners: Record<string, Array<(...a: unknown[]) => void>> = {}
  return {
    on(ev: string, cb: (...a: unknown[]) => void) {
      ;(listeners[ev] ||= []).push(cb)
      return this
    },
    emit(ev: string, ...args: unknown[]) {
      ;(listeners[ev] || []).forEach(cb => cb(...args))
    },
    removeAllListeners() {
      Object.keys(listeners).forEach(k => delete listeners[k])
    },
    stopped: false,
    stop() {
      this.stopped = true
    }
  }
}

test('full freeze then re-authorization flow rebinds streaming to the new generation', async () => {
  const persisted: Array<Partial<Account>> = []
  let refreshShouldFail = true
  const liveSockets: Array<ReturnType<typeof socket>> = []

  const manager = new SessionManager(
    { ...account },
    ((_sns, _url, token: string) => {
      const s = socket()
      liveSockets.push(s)
      return {
        token,
        async postStatus() {
          if (token === 'old-access' || token === '') throw { response: { status: 401 } }
          return { data: { id: '1' } }
        },
        async getHomeTimeline() {
          if (token === 'old-access' || token === '') throw { response: { status: 401 } }
          return { data: [] }
        },
        async refreshToken() {
          if (refreshShouldFail) throw { response: { status: 401 } }
          return { access_token: 'refreshed-access', refresh_token: 'refreshed-refresh' }
        },
        async userStreaming() {
          return s
        }
      }
    }) as never,
    { update: async (_id: number, changes: Partial<Account>) => void persisted.push(changes) }
  )

  const client = manager.createClient()
  const observed: string[] = []
  manager.subscribe(state => observed.push(`${state.status}:${state.generation}`))

  // Step 1: a write hits the expired token; refresh fails.
  await assert.rejects(() => client.postStatus('hi', {}), SessionFrozenError)
  assert.equal(manager.isFrozen(), true)
  assert.equal(manager.getGeneration(), 0)

  // Step 2: while frozen, streaming is refused (no stale identity connection).
  await assert.rejects(() => client.userStreaming(), SessionFrozenError)
  // Further writes fail fast without touching the network.
  await assert.rejects(() => client.postStatus('again', {}), SessionFrozenError)

  // Step 3: re-authorize the same instance with a brand-new token pair.
  await manager.reauthorize('new-access', 'new-refresh')
  assert.equal(manager.isFrozen(), false)
  assert.equal(manager.getGeneration(), 1, 're-authorization must create a new generation')
  assert.ok(persisted.some(p => p.session_generation === 1))
  assert.ok(persisted.some(p => p.access_token === 'new-access'))

  // A fresh streaming connection can now be opened for the new identity.
  const newSocket = await client.userStreaming()
  assert.ok(newSocket)
  assert.equal(liveSockets[liveSockets.length - 1].stopped, false)

  // Step 4: a later short-lived refresh succeeds without bumping the
  // generation, so the established stream remains valid.
  refreshShouldFail = false
  // Force the stored token to be rejected once by reverting the raw token via
  // a manager-level refresh path: call refreshAccessToken directly.
  const refreshed = await manager.refreshAccessToken()
  // The manager now holds the new refresh token from re-authorization, which is
  // valid in this scripted client.
  assert.equal(refreshed, 'refreshed-access')
  assert.equal(manager.getGeneration(), 1, 'plain refresh must not change the generation')
  assert.equal(manager.isFrozen(), false)

  // State transitions observed in order: frozen, then active gen 1.
  assert.deepEqual(observed, ['frozen:0', 'active:1', 'active:1'])
})
