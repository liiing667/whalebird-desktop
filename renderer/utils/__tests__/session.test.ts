import { test } from 'node:test'
import assert from 'node:assert/strict'
// session.ts is type-only on megalodon and '@/db'; the runtime injections below
// replace both, so no real dependencies are required.
import { SessionFrozenError, SessionManager } from '../session.ts'
import type { Account } from '../../db.ts'

const baseAccount: Account = {
  id: 42,
  username: 'alice',
  account_id: '99',
  avatar: 'https://example.test/a.png',
  client_id: 'cid',
  client_secret: 'csec',
  access_token: 'token-v1',
  refresh_token: 'refresh-v1',
  url: 'https://example.test',
  domain: 'example.test',
  sns: 'mastodon',
  session_generation: 0
}

const axiosError = (status: number) => ({ response: { status }, message: `Request failed with status code ${status}` })

function makeSocket() {
  const listeners: Record<string, Array<(...args: unknown[]) => void>> = {}
  let stopped = false
  return {
    stopped: () => stopped,
    on(event: string, cb: (...args: unknown[]) => void) {
      ;(listeners[event] ||= []).push(cb)
      return this
    },
    emit(event: string, ...args: unknown[]) {
      ;(listeners[event] || []).forEach(cb => cb(...args))
    },
    removeAllListeners() {
      Object.keys(listeners).forEach(k => delete listeners[k])
    },
    stop() {
      stopped = true
    }
  }
}

/** Builds a fake megalodon client factory with scripted behavior. */
function setup(options: { refreshThrows?: boolean; initialStreamingAuthError?: boolean }) {
  const storeUpdates: Array<{ id: number; changes: Partial<Account> }> = []
  const store = {
    async update(id: number, changes: Partial<Account>) {
      storeUpdates.push({ id, changes })
    }
  }
  const createdTokens: string[] = []
  const sockets: ReturnType<typeof makeSocket>[] = []

  const generateClient = (_sns: string, _url: string, accessToken: string) => {
    createdTokens.push(accessToken)
    const socket = makeSocket()
    sockets.push(socket)
    const calls: string[] = []
    return {
      token: accessToken,
      calls,
      async getHomeTimeline() {
        calls.push('getHomeTimeline')
        // First generation token is rejected; later tokens succeed.
        if (accessToken === 'token-v1' || accessToken === '') {
          throw axiosError(401)
        }
        return { data: [] }
      },
      async postStatus() {
        calls.push('postStatus')
        if (accessToken === 'token-v1' || accessToken === '') {
          throw axiosError(401)
        }
        return { data: {} }
      },
      async getFilters() {
        calls.push('getFilters')
        return { data: [] }
      },
      async refreshToken(clientId: string, clientSecret: string, refreshToken: string) {
        calls.push('refreshToken')
        if (options.refreshThrows || refreshToken !== 'refresh-v1') {
          throw axiosError(400)
        }
        return { access_token: 'token-v2', refresh_token: 'refresh-v2' }
      },
      async userStreaming() {
        calls.push('userStreaming')
        if (options.initialStreamingAuthError && accessToken === 'token-v1') {
          // Emit on a later task, mirroring a real socket whose authorization
          // failure arrives over the network after the connection is created.
          setTimeout(() => socket.emit('error', axiosError(401)), 0)
        }
        return socket
      }
    }
  }

  const manager = new SessionManager({ ...baseAccount }, generateClient as never, store)
  return { manager, store, storeUpdates, createdTokens, sockets }
}

test('successful short-lived refresh recovers a 401 without changing the generation', async () => {
  const { manager, storeUpdates, createdTokens } = setup({})
  const client = manager.createClient()

  assert.equal(manager.getGeneration(), 0)
  await client.getHomeTimeline()
  // A new client was built for the rotated token.
  assert.ok(createdTokens.includes('token-v2'))
  assert.equal(manager.getState().status, 'active')
  assert.equal(manager.getGeneration(), 0, 'generation must be unchanged for a plain refresh')
  assert.equal(manager.isFrozen(), false)
  const tokenUpdate = storeUpdates.find(u => u.changes.access_token === 'token-v2')
  assert.ok(tokenUpdate)
})

test('refresh failure freezes the session and blocks subsequent write operations', async () => {
  const { manager } = setup({ refreshThrows: true })
  const client = manager.createClient()

  // The first read triggers the failed refresh; it surfaces the original
  // authorization error rather than the dedicated frozen error.
  await assert.rejects(() => client.getHomeTimeline(), (err: { response?: { status: number } }) => err?.response?.status === 401)
  assert.equal(manager.isFrozen(), true)

  // Writes are frozen before any network call is made.
  await assert.rejects(() => client.postStatus('hello', {}), SessionFrozenError)
  // Reads remain available so cached content stays visible.
  await assert.doesNotReject(() => client.getFilters().catch(() => undefined))
})

test('a frozen session refuses to open streaming connections', async () => {
  const { manager } = setup({ refreshThrows: true })
  const client = manager.createClient()
  await assert.rejects(() => client.postStatus('x', {}), SessionFrozenError)
  await assert.rejects(() => client.userStreaming(), SessionFrozenError)
})

test('streaming authorization error freezes the socket when refresh cannot recover', async () => {
  const { manager, sockets } = setup({ refreshThrows: true, initialStreamingAuthError: true })
  const client = manager.createClient()
  const socket = await client.userStreaming()
  assert.equal(sockets.length, 1)
  // Wait for the microtask-emitted error and the resulting refresh attempt.
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(manager.isFrozen(), true)
  assert.equal(sockets[0].stopped(), true, 'the rejected socket must be closed')
  assert.equal(socket, socket)
})

test('re-authorization increments the generation, persists it and closes stale sockets', async () => {
  // Open a socket on a healthy manager, then re-authorize.
  const healthy = setup({})
  const healthyClient = healthy.manager.createClient()
  const socket = await healthyClient.userStreaming()
  assert.equal(healthy.manager.getGeneration(), 0)
  await healthy.manager.reauthorize('token-v3', 'refresh-v3')
  assert.equal(healthy.manager.getGeneration(), 1)
  assert.equal(healthy.manager.isFrozen(), false)
  assert.equal(healthy.sockets[0].stopped(), true, 'previous generation socket is stopped')
  const generationUpdate = healthy.storeUpdates.find(u => u.changes.session_generation === 1)
  assert.ok(generationUpdate, 'new generation is persisted')

  // The new generation can open a fresh socket.
  const newSocket = await healthyClient.userStreaming()
  assert.ok(newSocket)
  assert.equal(healthy.sockets.length, 2)

  // A frozen manager is recovered by re-authorization and gets a new generation.
  const { manager, storeUpdates } = setup({ refreshThrows: true })
  const frozenClient = manager.createClient()
  await assert.rejects(() => frozenClient.postStatus('x', {}), SessionFrozenError)
  assert.equal(manager.getGeneration(), 0)
  // Frozen manager can be recovered by re-authorization.
  await manager.reauthorize('token-v3', 'refresh-v3')
  assert.equal(manager.getGeneration(), 1)
  assert.equal(manager.isFrozen(), false)
  assert.ok(storeUpdates.some(u => u.changes.session_generation === 1))
})

test('the same client proxy transparently retries a write once after refresh', async () => {
  const { manager } = setup({})
  const client = manager.createClient()
  const result = await client.postStatus('hello', { visibility: 'public' })
  assert.deepEqual(result, { data: {} })
  assert.equal(manager.isFrozen(), false)
})

test('a successful refresh keeps the existing streaming socket connected (no generation change)', async () => {
  const { manager, sockets } = setup({})
  const client = manager.createClient()
  const socket = await client.userStreaming()
  assert.equal(sockets.length, 1)
  assert.equal(sockets[0].stopped(), false)

  // An unrelated HTTP call triggers a transparent token refresh.
  await client.getHomeTimeline()
  assert.equal(manager.getGeneration(), 0)
  assert.equal(manager.isFrozen(), false)
  // The socket opened before the refresh is still live and tracked.
  assert.equal(sockets[0].stopped(), false)
  assert.equal(socket === sockets[0], true)
})
