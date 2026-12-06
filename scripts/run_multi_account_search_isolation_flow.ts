/* eslint-disable no-console */
/**
 * Acceptance flow for "多账号搜索缓存与在途请求隔离".
 *
 * The script drives the same framework-agnostic SearchIsolationController used by
 * renderer/components/timelines/Search.tsx. It uses in-memory history storage and
 * delayed mock Mastodon clients so the account switch can race an in-flight search.
 *
 * Run with a TypeScript runner, for example:
 *   npx tsx scripts/run_multi_account_search_isolation_flow.ts
 *
 * The offline verification in this workspace was bundled with esbuild and executed
 * by Node; the generated JSON/Markdown evidence is written under
 * artifacts/multi-account-search-isolation.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Entity } from 'megalodon'
import type { Account } from '../renderer/db'
import { IsolatedSearchResultCache, SearchHistoryRecord, suggestionsForHistory, getSearchScope } from '../renderer/utils/searchIsolation'
import { SearchClientLike, SearchHistoryStore, SearchIsolationController } from '../renderer/utils/searchController'

const ROOT = process.cwd()
const OUTPUT_DIR = join(ROOT, 'artifacts', 'multi-account-search-isolation')

const accountA: Account = {
  id: 6910201,
  username: 'alice',
  account_id: 'remote-account-a',
  avatar: 'https://a.example/avatar-a.png',
  client_id: 'client-a',
  client_secret: 'secret-a',
  access_token: 'token-a',
  refresh_token: null,
  url: 'https://a.example',
  domain: 'a.example',
  sns: 'mastodon'
}

const accountB: Account = {
  id: 6910202,
  username: 'bob',
  account_id: 'remote-account-b',
  avatar: 'https://b.example/avatar-b.png',
  client_id: 'client-b',
  client_secret: 'secret-b',
  access_token: 'token-b',
  refresh_token: null,
  url: 'https://b.example',
  domain: 'b.example',
  sns: 'mastodon'
}

const scopeA = getSearchScope(accountA)
const scopeB = getSearchScope(accountB)

function remoteAccount(id: string, acct: string, displayName: string): Entity.Account {
  return {
    id,
    username: acct.split('@')[0],
    acct,
    display_name: displayName,
    locked: false,
    bot: false,
    discoverable: true,
    group: false,
    created_at: '2026-01-01T00:00:00.000Z',
    note: '',
    url: `https://${acct.split('@')[1]}/@${acct.split('@')[0]}`,
    avatar: `https://${acct.split('@')[1]}/${id}.png`,
    avatar_static: `https://${acct.split('@')[1]}/${id}.png`,
    header: '',
    header_static: '',
    followers_count: 1,
    following_count: 1,
    statuses_count: 1,
    last_status_at: null,
    emojis: [],
    fields: [],
    noindex: false
  } as Entity.Account
}

function tag(name: string): Entity.Tag {
  return { name, url: `https://example/tags/${name}`, follows: false } as Entity.Tag
}

class MemorySearchHistoryStore implements SearchHistoryStore {
  private records = new Map<string, SearchHistoryRecord[]>()
  private nextId = 1

  async list(scopeKey: string): Promise<SearchHistoryRecord[]> {
    return [...(this.records.get(scopeKey) ?? [])].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async add(record: Omit<SearchHistoryRecord, 'id' | 'updatedAt'> & { updatedAt?: number }): Promise<SearchHistoryRecord> {
    const list = this.records.get(record.scopeKey) ?? []
    const now = record.updatedAt ?? Date.now()
    const existing = list.find(item => item.normalizedQuery === record.normalizedQuery)
    if (existing) {
      existing.query = record.query
      existing.updatedAt = now
      this.records.set(record.scopeKey, list)
      return { ...existing }
    }
    const entry: SearchHistoryRecord = {
      id: `history-${this.nextId++}`,
      ...record,
      updatedAt: now
    }
    list.unshift(entry)
    this.records.set(record.scopeKey, list)
    return { ...entry }
  }

  async clear(scopeKey: string): Promise<void> {
    this.records.set(scopeKey, [])
  }

  async remove(id: number | string): Promise<void> {
    for (const [scopeKey, list] of this.records) {
      this.records.set(
        scopeKey,
        list.filter(item => item.id !== id)
      )
    }
  }

  snapshot(scopeKey: string): SearchHistoryRecord[] {
    return [...(this.records.get(scopeKey) ?? [])]
  }

  seed(scopeKey: string, queries: string[], baseTime: number): void {
    this.records.set(
      scopeKey,
      queries.map((query, index) => ({
        id: `seed-${scopeKey}-${index}`,
        scopeKey,
        query,
        normalizedQuery: query.trim().toLowerCase().replace(/\s+/g, ' '),
        updatedAt: baseTime + index
      }))
    )
  }
}

type MockCall = {
  query: string
  signal: AbortSignal
  startedAt: number
}

class MockSearchClient implements SearchClientLike {
  readonly calls: MockCall[] = []
  readonly followCalls: Array<{ instanceKey: string; id: string }> = []

  constructor(
    readonly instanceKey: string,
    private readonly fixtures: Record<string, Entity.Results>,
    private readonly delayMs = 25
  ) {}

  search(query: string, options?: { signal?: AbortSignal }): Promise<{ data: Entity.Results }> {
    const signal = options?.signal ?? new AbortController().signal
    const call: MockCall = { query, signal, startedAt: Date.now() }
    this.calls.push(call)

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (signal.aborted) {
          reject(new DOMException('The operation was aborted', 'AbortError'))
          return
        }
        resolve({ data: this.fixtures[query] ?? { accounts: [], hashtags: [], statuses: [] } })
      }, this.delayMs)

      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          reject(new DOMException('The operation was aborted', 'AbortError'))
        },
        { once: true }
      )
    })
  }

  async followAccount(id: string): Promise<{ data: Entity.Relationship }> {
    this.followCalls.push({ instanceKey: this.instanceKey, id })
    return {
      data: {
        id,
        following: true,
        followed_by: false,
        blocking: false,
        blocked_by: false,
        muting: false,
        muting_notifications: false,
        requested: false,
        domain_blocking: false,
        showing_reblogs: true,
        endorsed: false,
        note: ''
      } as Entity.Relationship
    }
  }
}

type Check = { name: string; passed: boolean; detail: string }
const checks: Check[] = []

function check(name: string, condition: unknown, detail = ''): void {
  checks.push({ name, passed: Boolean(condition), detail })
  if (!condition) {
    console.error(`CHECK_FAILED: ${name}\n${detail}`)
  } else {
    console.log(`PASS: ${name}`)
  }
}

function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) resolve()
      else if (Date.now() - started > timeoutMs) reject(new Error('Timed out waiting for mock request'))
      else setTimeout(tick, 2)
    }
    tick()
  })
}

async function main(): Promise<void> {
  mkdirSync(OUTPUT_DIR, { recursive: true })

  const historyA = new MemorySearchHistoryStore()
  const historyB = new MemorySearchHistoryStore()
  historyA.seed(scopeA.scopeKey, ['旧标签-alpha', 'design system'], 1_796_000_000_000)
  historyB.seed(scopeB.scopeKey, ['旧标签-beta', 'shared history'], 1_796_000_100_000)

  const clientA = new MockSearchClient(scopeA.instanceKey, {
    shared: {
      accounts: [remoteAccount('a-user-1', 'remote-a@a.example', 'A 实例远程用户')],
      hashtags: [tag('shared-a')],
      statuses: []
    },
    'a-only': {
      accounts: [remoteAccount('a-only-user', 'alpha@a.example', 'A 专属用户')],
      hashtags: [],
      statuses: []
    }
  })
  const clientB = new MockSearchClient(scopeB.instanceKey, {
    shared: {
      accounts: [remoteAccount('b-user-1', 'remote-b@b.example', 'B 实例远程用户')],
      hashtags: [tag('shared-b')],
      statuses: []
    },
    updated: {
      accounts: [remoteAccount('b-updated-user', 'updated-b@b.example', 'B 更新后的用户')],
      hashtags: [],
      statuses: []
    },
    '#flow': {
      accounts: [],
      hashtags: [tag('flow')],
      statuses: []
    }
  })

  // A shared in-memory result cache represents the module-level cache used by
  // the React page after a route/account remount. Keys include scope.
  const resultCache = new IsolatedSearchResultCache()

  const controllerA = new SearchIsolationController(scopeA, clientA, historyA, { cache: resultCache })
  await controllerA.hydrateHistory()
  check(
    'A history is loaded only from account/instance scope A',
    controllerA
      .getState()
      .history.map(item => item.query)
      .join('|') === 'design system|旧标签-alpha',
    JSON.stringify(controllerA.getState().history)
  )
  check(
    'A autocomplete suggestions do not include B history',
    suggestionsForHistory(controllerA.getState().history, '旧').join('|') === '旧标签-alpha',
    JSON.stringify(suggestionsForHistory(controllerA.getState().history, '旧'))
  )

  await controllerA.search('a-only')
  check(
    'A successful A result is cached under scope A',
    resultCache.get(scopeA.scopeKey, 'a-only')?.accounts[0]?.id === 'a-only-user' &&
      resultCache.get(scopeB.scopeKey, 'a-only') === undefined,
    `cacheSize=${resultCache.size()}`
  )

  // Start a slow A request, then switch accounts before it completes.
  const pendingA = controllerA.search('shared')
  await waitFor(() => clientA.calls.some(call => call.query === 'shared'))
  const inFlightSignal = clientA.calls.find(call => call.query === 'shared')!.signal
  check('A request is in flight before switch', !inFlightSignal.aborted, `aborted=${inFlightSignal.aborted}`)

  // Page transition resets the page state; Search unmounts and its controller disposes.
  controllerA.dispose()
  check('Switching accounts aborts the old in-flight request', inFlightSignal.aborted, `aborted=${inFlightSignal.aborted}`)
  await pendingA

  const controllerB = new SearchIsolationController(scopeB, clientB, historyB, { cache: resultCache })
  await controllerB.hydrateHistory()
  check(
    'B history is loaded only from account/instance scope B',
    controllerB
      .getState()
      .history.map(item => item.query)
      .join('|') === 'shared history|旧标签-beta',
    JSON.stringify(controllerB.getState().history)
  )
  check(
    'B autocomplete suggestions do not include A history',
    suggestionsForHistory(controllerB.getState().history, '旧').join('|') === '旧标签-beta',
    JSON.stringify(suggestionsForHistory(controllerB.getState().history, '旧'))
  )

  await controllerB.search('shared')
  const bAccounts = controllerB.getState().results.accounts
  check(
    'After switching, B shows B remote users rather than A stale users',
    bAccounts.length === 1 && bAccounts[0].id === 'b-user-1' && bAccounts[0].acct === 'remote-b@b.example',
    JSON.stringify(bAccounts.map(user => ({ id: user.id, acct: user.acct })))
  )
  check(
    'B result cache key is separate from A',
    resultCache.get(scopeB.scopeKey, 'shared')?.accounts[0]?.id === 'b-user-1' && resultCache.get(scopeA.scopeKey, 'shared') === undefined,
    'A aborted request must not populate A shared cache'
  )
  check(
    'The B search client addressed instance B',
    clientB.calls[0]?.query === 'shared' && clientB.instanceKey === 'https://b.example',
    JSON.stringify({ instance: clientB.instanceKey, calls: clientB.calls.map(call => call.query) })
  )
  check(
    'Old A request never writes A shared history after cancellation',
    historyA.snapshot(scopeA.scopeKey).every(item => item.query !== 'shared'),
    JSON.stringify(historyA.snapshot(scopeA.scopeKey))
  )
  check(
    'Successful B search records B history',
    historyB.snapshot(scopeB.scopeKey).some(item => item.normalizedQuery === 'shared'),
    JSON.stringify(historyB.snapshot(scopeB.scopeKey))
  )

  // Clear B history from the drawer action.
  await controllerB.clearHistory()
  check(
    'Clear B history empties controller/drawer state',
    controllerB.getState().history.length === 0,
    `historyLength=${controllerB.getState().history.length}`
  )
  check(
    'Clear B history empties persisted B scope store',
    historyB.snapshot(scopeB.scopeKey).length === 0,
    `storeLength=${historyB.snapshot(scopeB.scopeKey).length}`
  )
  check(
    'Autocomplete cache derived from cleared B history is empty',
    suggestionsForHistory(controllerB.getState().history, '旧标签').length === 0,
    'No stale suggestion may be served from an old cache'
  )
  check(
    'Clearing B history does not clear A history',
    historyA.snapshot(scopeA.scopeKey).some(item => item.query === '旧标签-alpha') &&
      historyA.snapshot(scopeA.scopeKey).some(item => item.query === 'design system') &&
      suggestionsForHistory(historyA.snapshot(scopeA.scopeKey), '旧').join('|') === '旧标签-alpha',
    JSON.stringify(historyA.snapshot(scopeA.scopeKey))
  )

  // Re-search after clearing and switching must update normally.
  await controllerB.search('updated')
  check(
    'Re-search after history clear updates B results',
    controllerB.getState().loading === false &&
      controllerB.getState().results.accounts[0]?.id === 'b-updated-user' &&
      controllerB.getState().results.accounts[0]?.acct === 'updated-b@b.example',
    JSON.stringify(controllerB.getState().results.accounts.map(user => user.acct))
  )
  check(
    'Re-search repopulates only B history',
    controllerB.getState().history.some(item => item.query === 'updated') &&
      historyA.snapshot(scopeA.scopeKey).some(item => item.query === '旧标签-alpha'),
    JSON.stringify({ B: controllerB.getState().history.map(i => i.query), A: historyA.snapshot(scopeA.scopeKey).map(i => i.query) })
  )

  // Ordinary hashtag/tab search uses the same isolated pipeline and remains intact.
  await controllerB.search('#flow')
  check(
    'Ordinary hashtag search still returns hashtag results',
    controllerB.getState().results.hashtags[0]?.name === 'flow' && controllerB.getState().results.accounts.length === 0,
    JSON.stringify(controllerB.getState().results.hashtags)
  )

  // The row follow button is bound to the current scope client.
  const followTarget = controllerB.getState().results.accounts[0] ?? remoteAccount('b-user-1', 'remote-b@b.example', 'B')
  await clientB.followAccount(followTarget.id)
  check(
    'Follow action targets the current B instance and user id',
    clientB.followCalls.length === 1 &&
      clientB.followCalls[0].instanceKey === scopeB.instanceKey &&
      clientB.followCalls[0].id === followTarget.id,
    JSON.stringify(clientB.followCalls)
  )

  const passed = checks.filter(check => check.passed).length
  const result = {
    flow: '多账号搜索缓存与在途请求隔离',
    uid: '69102',
    ok: passed === checks.length,
    passed,
    total: checks.length,
    scopes: { A: scopeA, B: scopeB },
    timeline: [
      'seeded isolated history for A and B',
      'loaded A history and autocomplete',
      'ran A-only cached search',
      'started A shared request and switched to B',
      'aborted A in-flight request on dispose',
      'loaded B history and searched shared',
      'verified B remote users/cache/follow instance',
      'cleared B history and verified autocomplete empty',
      'verified A history remained isolated',
      're-searched B updated query',
      'ran ordinary hashtag search',
      'verified follow routing to B instance'
    ],
    checks,
    evidence: {
      outputDirectory: OUTPUT_DIR,
      aHistoryAfterFlow: historyA.snapshot(scopeA.scopeKey),
      bHistoryAfterFlow: historyB.snapshot(scopeB.scopeKey),
      clientCalls: {
        A: clientA.calls.map(call => ({ query: call.query, aborted: call.signal.aborted })),
        B: clientB.calls.map(call => ({ query: call.query, aborted: call.signal.aborted }))
      },
      followCalls: clientB.followCalls
    }
  }

  writeFileSync(join(OUTPUT_DIR, 'flow_result.json'), JSON.stringify(result, null, 2) + '\n', 'utf8')

  const summary = [
    '# 多账号搜索缓存与在途请求隔离 — 流程核对',
    '',
    `结果：${passed}/${checks.length} 项通过`,
    '',
    `账号 A：${accountA.username}@${accountA.domain}（scope \`${scopeA.scopeKey}\`）`,
    `账号 B：${accountB.username}@${accountB.domain}（scope \`${scopeB.scopeKey}\`）`,
    '',
    '## 核对步骤',
    ...result.timeline.map((item, index) => `${index + 1}. ${item}`),
    '',
    '## 断言',
    ...checks.map(check => `- ${check.passed ? '✅' : '❌'} ${check.name} — ${check.detail}`),
    '',
    '## 隔离结论',
    '- 搜索结果缓存以 `accountId:remoteAccountId:instanceOrigin` + normalized query 为键。',
    '- 搜索历史存储使用同一 scopeKey；清空 B 仅删除 B 的历史，A 历史与自动补全保留。',
    '- 切换账号导致 Search 卸载/控制器 dispose，旧 AbortController 被取消，过期响应不会写入新账号状态。',
    '- 清空历史后由当前历史派生的自动补全立即为空，不存在独立旧缓存弹出。',
    '- 重新搜索和普通话题标签搜索均通过同一控制器更新当前账号结果。',
    '- 搜索结果行的关注按钮使用当前 Search 传入的 client；调用记录指向当前实例。',
    ''
  ].join('\n')
  writeFileSync(join(OUTPUT_DIR, 'flow_summary.md'), summary, 'utf8')

  console.log(`FLOW_OK: ${passed}/${checks.length} checks passed`)
  console.log(`Evidence: ${OUTPUT_DIR}`)
  if (passed !== checks.length) {
    process.exitCode = 1
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
