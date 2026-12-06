/* eslint-disable no-console */
/**
 * Acceptance flow: "流式时间线缺口补齐与顺序".
 *
 * It drives the production gap/order helpers used by DirectMessages and Thread:
 * 1. Load the first DM page and confirm the last position.
 * 2. Disconnect the mock user stream.
 * 3. Send a message in the outage gap.
 * 4. Reconnect through ResumableTimelineStream + TimelineGapReconciler.
 * 5. Verify DM order, cursor requests, dedupe/top-prepend behavior, filtered holes,
 *    and the two-cursor thread anchor/refresh semantics.
 *
 * Run locally with Node 22+ (type stripping):
 *   node scripts/run_stream_timeline_gap_flow.ts
 *
 * The script also writes artifacts/stream-timeline-gap/flow_result.json and
 * flow_summary.md.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  LocalStorageTimelinePositionStore,
  MemoryTimelinePositionStore,
  ResumableTimelineStream,
  TimelineGapReconciler,
  buildThreadTimeline,
  compareTimelineIds,
  mergeTimelineItems,
  prependQueuedTimelineItems,
  resolveThreadAnchorIndex,
  sortTimelineItems,
  type TimelinePageParams
} from '../renderer/utils/timelineGap.ts'

const ROOT = process.cwd()
const OUTPUT_DIR = join(ROOT, 'artifacts', 'stream-timeline-gap')
mkdirSync(OUTPUT_DIR, { recursive: true })

type Check = { name: string; passed: boolean; detail: string }
const checks: Check[] = []
const events: string[] = []

function check(name: string, condition: unknown, detail = ''): void {
  const passed = Boolean(condition)
  checks.push({ name, passed, detail: String(detail) })
  console.log(`${passed ? 'PASS' : 'FAIL'}: ${name}${detail ? ` — ${detail}` : ''}`)
  if (!passed) console.error(`CHECK_FAILED: ${name}\n${detail}`)
}

function event(message: string): void {
  events.push(message)
  console.log(`[flow] ${message}`)
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function waitFor<T>(getter: () => T | undefined, predicate: (value: T) => boolean, timeoutMs = 1000): Promise<T> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = getter()
    if (value !== undefined && predicate(value)) return value
    await wait(10)
  }
  const value = getter()
  if (value !== undefined && predicate(value)) return value
  throw new Error(`Timed out waiting for condition: ${timeoutMs}ms`)
}

type Message = {
  id: string
  content: string
  created_at: string
  visibility?: 'direct' | 'public'
}

type Conversation = {
  id: string
  last_status: Message
}

function message(id: string, content = `MESSAGE_${id}`, createdAt?: string): Message {
  return {
    id,
    content,
    created_at: createdAt ?? `2026-12-07T0${Number(id.replace(/\D/g, '').slice(0, 2) || 1) % 9}:00:00.000Z`,
    visibility: 'direct'
  }
}

function conversation(last_status: Message): Conversation {
  return { id: `conversation-${last_status.id}`, last_status }
}

class MockStream {
  readonly id: number
  private readonly listeners = new Map<string, Set<(...args: any[]) => void>>()
  private closed = false
  private readonly server: MockDmServer

  constructor(server: MockDmServer, id: number) {
    this.server = server
    this.id = id
    setTimeout(() => {
      if (!this.closed) this.emit('connect')
    }, 5)
  }

  on(event: string, listener: (...args: any[]) => void): this {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event)!.add(listener)
    return this
  }

  emit(event: string, ...args: unknown[]): void {
    this.listeners.get(event)?.forEach(listener => listener(...(args as [])))
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.server.removeStream(this)
    this.emit('close')
    this.removeAllListeners()
  }

  stop(): void {
    this.close()
  }

  removeAllListeners(): this {
    this.listeners.clear()
    return this
  }
}

class MockDmServer {
  readonly calls: TimelinePageParams[] = []
  readonly streams: MockStream[] = []
  streamCount = 0
  messages: Message[]

  constructor(messages: Message[]) {
    this.messages = messages
  }

  async getConversationTimeline(params: TimelinePageParams): Promise<{ data: Conversation[] }> {
    this.calls.push({ ...params })
    let rows = [...this.messages]
    if (params.sinceId) rows = rows.filter(item => compareTimelineIds(item.id, params.sinceId!) > 0)
    if (params.maxId) rows = rows.filter(item => compareTimelineIds(item.id, params.maxId!) < 0)
    if (params.minId) rows = rows.filter(item => compareTimelineIds(item.id, params.minId!) > 0)
    rows = sortTimelineItems(rows, 'newest-first')
    const limit = params.limit ?? 30
    return { data: rows.slice(0, limit).map(conversation) }
  }

  openStream(): MockStream {
    this.streamCount += 1
    const stream = new MockStream(this, this.streamCount)
    this.streams.push(stream)
    event(`mock DM stream #${stream.id} opened`)
    return stream
  }

  removeStream(stream: MockStream): void {
    const index = this.streams.indexOf(stream)
    if (index >= 0) this.streams.splice(index, 1)
  }

  disconnectAll(): void {
    event(`disconnecting ${this.streams.length} active DM stream(s)`)
    ;[...this.streams].forEach(stream => stream.close())
  }

  send(item: Message): void {
    this.messages.push(item)
    event(`server received outage message ${item.id}: ${item.content}`)
  }

  recentCalls(afterIndex: number): TimelinePageParams[] {
    return this.calls.slice(afterIndex)
  }
}

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>()
  get length(): number {
    return this.values.size
  }

  clear(): void {
    this.values.clear()
  }

  getItem(key: string): string | null {
    return this.values.has(key) ? this.values.get(key)! : null
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.values.delete(key)
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }
}

function ids(items: Array<{ id: string | number }>): string[] {
  return items.map(item => String(item.id))
}

function expectMonotonicNewestFirst(name: string, items: Array<Message>, hidden: Set<string> = new Set()): void {
  const visible = items.filter(item => !hidden.has(item.id))
  let monotonic = true
  for (let index = 1; index < visible.length; index += 1) {
    if (compareTimelineIds(visible[index - 1].id, visible[index].id) <= 0) monotonic = false
  }
  check(name, monotonic && new Set(ids(visible)).size === visible.length, ids(visible).join(','))
}

async function main(): Promise<void> {
  // ---------------------------------------------------------------------------
  // 1. Exact requested procedure: initial 30, disconnect, one gap message, reconnect.
  // ---------------------------------------------------------------------------
  const initialMessages = Array.from({ length: 30 }, (_, index) => message(String(101 + index), `BASE_DM_${101 + index}`))
  const dmServer = new MockDmServer(initialMessages)
  const positionStore = new MemoryTimelinePositionStore()
  const reconciler = new TimelineGapReconciler<Message>({
    scope: 'direct_messages:69060',
    source: async params => (await dmServer.getConversationTimeline(params)).data.map(item => item.last_status),
    store: positionStore,
    limit: 30,
    direction: 'newest-first'
  })

  const initialPage = await reconciler.source({ limit: 30 })
  const initialItems = sortTimelineItems(initialPage, 'newest-first')
  check(
    'DM initial page contains exactly the latest 30 seeded messages',
    initialItems.length === 30,
    `${initialItems.length}: ${ids(initialItems).join(',')}`
  )
  check(
    'DM initial order is newest-first and starts at 130',
    ids(initialItems)[0] === '130' && ids(initialItems).at(-1) === '101',
    ids(initialItems).slice(0, 3).join(',')
  )
  await reconciler.record(initialItems)

  let currentDmItems = initialItems
  const streamController = new ResumableTimelineStream<Message>({
    createStream: () => dmServer.openStream(),
    onItem: async item => {
      currentDmItems = mergeTimelineItems(currentDmItems, [item], { direction: 'newest-first' })
      await reconciler.record(currentDmItems)
    },
    onStateChange: (state, detail) => event(`DM stream state=${state}${detail ? ` ${detail}` : ''}`),
    onReconnectGap: async context => {
      event(`reconnect gap callback started attempt=${context.attempt}`)
      try {
        const result = await reconciler.reconnect(currentDmItems)
        currentDmItems = result.items
        event(`reconnect gap callback finished added=${result.added.length} ids=${ids(currentDmItems).slice(0, 5).join(',')}`)
      } catch (error) {
        console.error('reconnect gap callback failed', error)
      }
    },
    reconnectDelayMs: 20,
    maxReconnectDelayMs: 100
  })
  await streamController.start()
  await wait(20)
  check(
    'DM stream connected before disconnect',
    dmServer.streamCount === 1 && dmServer.streams.length === 1,
    `streams=${dmServer.streamCount}`
  )

  const callsBeforeOutage = dmServer.calls.length
  event('disconnecting DM stream once')
  dmServer.disconnectAll()
  const middleGapMessage = message('131', 'FLOW_MIDDLE_GAP_MESSAGE')
  dmServer.send(middleGapMessage)

  await waitFor(
    () => currentDmItems.find(item => item.id === '131'),
    item => item?.content === 'FLOW_MIDDLE_GAP_MESSAGE',
    1000
  )
  await wait(50)

  const reconnectCalls = dmServer.recentCalls(callsBeforeOutage)
  check('reconnect opened a replacement DM stream', dmServer.streamCount >= 2, `streamCount=${dmServer.streamCount}`)
  check(
    'reconnect fetch is anchored at last confirmed id 130 instead of an unconstrained latest page',
    reconnectCalls.some(call => call.sinceId === '130' && call.limit === 30),
    JSON.stringify(reconnectCalls)
  )
  check(
    'the outage middle message is present in DM timeline',
    currentDmItems.some(item => item.id === '131' && item.content === 'FLOW_MIDDLE_GAP_MESSAGE')
  )
  check(
    'DM timeline has all 31 unique messages in monotonic newest-first order',
    currentDmItems.length === 31 &&
      ids(currentDmItems).join(',') === Array.from({ length: 31 }, (_, index) => String(131 - index)).join(','),
    ids(currentDmItems).join(',')
  )
  expectMonotonicNewestFirst('DM survivors remain strictly monotonic after gap merge', currentDmItems)
  const dmPosition = await positionStore.get('direct_messages:69060')
  check(
    'last confirmed DM position advanced to gap message 131',
    dmPosition?.lastConfirmedId === '131' && dmPosition?.newestConfirmedId === '131',
    JSON.stringify(dmPosition)
  )

  streamController.stop()

  // ---------------------------------------------------------------------------
  // 2. Latest-only reconnect reproduces the original permanent middle gap.
  //    The cursor reconciler pages through the whole gap, including page two.
  // ---------------------------------------------------------------------------
  const batchSeed = Array.from({ length: 30 }, (_, index) => message(String(201 + index), `BATCH_BASE_${201 + index}`))
  const batchServer = new MockDmServer(batchSeed)
  const batchStore = new MemoryTimelinePositionStore()
  const batchReconciler = new TimelineGapReconciler<Message>({
    scope: 'direct_messages:batch',
    source: async params => (await batchServer.getConversationTimeline(params)).data.map(item => item.last_status),
    store: batchStore,
    limit: 30,
    maxPages: 5,
    direction: 'newest-first'
  })
  const batchInitial = sortTimelineItems(await batchReconciler.source({ limit: 30 }), 'newest-first')
  await batchReconciler.record(batchInitial)

  const outageBatch = Array.from({ length: 35 }, (_, index) =>
    message(String(231 + index), index === 2 ? 'BATCH_MIDDLE_GAP_SECRET' : `OUTAGE_${231 + index}`)
  )
  outageBatch.forEach(item => batchServer.send(item))
  const naiveLatest = (await batchServer.getConversationTimeline({ limit: 30 })).data.map(conversation => conversation.last_status)
  check(
    'buggy latest-30 reconnect misses earlier outage message 233',
    !naiveLatest.some(item => item.id === '233'),
    `naive ids=${ids(naiveLatest).slice(0, 5)}...${ids(naiveLatest).slice(-3)}`
  )

  const batchResult = await batchReconciler.reconnect(batchInitial)
  check(
    'cursor backfill issues the first since_id page and a bounded second range page',
    batchResult.requests.length === 2,
    JSON.stringify(batchResult.requests)
  )
  check(
    'cursor backfill recovers the middle outage secret 233',
    batchResult.items.some(item => item.id === '233' && item.content === 'BATCH_MIDDLE_GAP_SECRET')
  )
  check(
    'cursor backfill restores all 65 messages exactly once in order',
    batchResult.items.length === 65 &&
      ids(batchResult.items).join(',') === Array.from({ length: 65 }, (_, index) => String(265 - index)).join(','),
    `length=${batchResult.items.length}; first=${ids(batchResult.items).slice(0, 3)} last=${ids(batchResult.items).slice(-3)}`
  )
  expectMonotonicNewestFirst('batch gap merge is monotonic', batchResult.items)

  const deletedOrFiltered = new Set(['210', '240'])
  const visibleAfterFilter = mergeTimelineItems(batchResult.items, [], {
    direction: 'newest-first',
    visible: item => !deletedOrFiltered.has(item.id)
  })
  check(
    'deleted/filtered rows leave a sparse but monotonic sequence',
    visibleAfterFilter.length === 63 && !visibleAfterFilter.some(item => deletedOrFiltered.has(item.id)),
    ids(visibleAfterFilter).slice(0, 8).join(',')
  )
  expectMonotonicNewestFirst('filtered DM sequence has no order inversion', visibleAfterFilter)

  // ---------------------------------------------------------------------------
  // 3. Normal scroll-to-top queue promotion must not duplicate gap/stream rows.
  // ---------------------------------------------------------------------------
  const topCurrent = currentDmItems
  const topQueue = sortTimelineItems(
    [
      message('133', 'STREAM_TOP_133'),
      message('132', 'STREAM_TOP_132'),
      message('131', 'FLOW_MIDDLE_GAP_MESSAGE'),
      message('130', 'BASE_DM_130')
    ],
    'newest-first'
  )
  const topResult = prependQueuedTimelineItems(topCurrent, topQueue, { limit: 30, direction: 'newest-first' })
  check(
    'top promotion counts only genuinely new rows',
    topResult.addedCount === 2 && topResult.duplicateIds.includes('131') && topResult.duplicateIds.includes('130'),
    JSON.stringify({ added: topResult.addedCount, duplicates: topResult.duplicateIds })
  )
  check(
    'top promotion merges queued rows without duplicates',
    topResult.items.length === 33 &&
      new Set(ids(topResult.items)).size === 33 &&
      ids(topResult.items).slice(0, 5).join(',') === '133,132,131,130,129',
    ids(topResult.items).slice(0, 8).join(',')
  )

  const largeQueue = sortTimelineItems(
    Array.from({ length: 35 }, (_, index) => message(String(300 + index), `QUEUE_${300 + index}`)),
    'newest-first'
  )
  const firstBatch = prependQueuedTimelineItems(topResult.items, largeQueue, { limit: 30, direction: 'newest-first' })
  check(
    'large unread queue promotes only the latest 30',
    firstBatch.addedCount === 30 &&
      firstBatch.remaining.length === 5 &&
      firstBatch.batch[0]?.id === '334' &&
      firstBatch.batch.at(-1)?.id === '305',
    `added=${firstBatch.addedCount}; remaining=${ids(firstBatch.remaining).join(',')}`
  )
  const secondBatch = prependQueuedTimelineItems(firstBatch.items, firstBatch.remaining, { limit: 30, direction: 'newest-first' })
  check(
    'remaining queue promotes once on the next top event without duplicates',
    secondBatch.addedCount === 5 &&
      secondBatch.items.length === firstBatch.items.length + 5 &&
      new Set(ids(secondBatch.items)).size === secondBatch.items.length
  )

  // ---------------------------------------------------------------------------
  // 4. Personal status thread: two context cursors overlap the same anchor.
  // ---------------------------------------------------------------------------
  const threadAnchor: Message = { ...middleGapMessage }
  const threadAncestors: Message[] = [
    message('128', 'THREAD_FILTERED_PARENT'),
    message('129', 'THREAD_ANCESTOR_129'),
    message('130', 'THREAD_ANCESTOR_130'),
    message('131', 'FLOW_MIDDLE_GAP_MESSAGE') // repeated by ancestor cursor
  ]
  const threadDescendants: Message[] = [
    message('132', 'THREAD_REPLY_132'),
    message('133', 'THREAD_REPLY_133'),
    message('131', 'FLOW_MIDDLE_GAP_MESSAGE') // repeated by descendant cursor
  ]
  const threadItems = buildThreadTimeline<Message>({
    anchor: threadAnchor,
    ancestors: threadAncestors,
    descendants: threadDescendants,
    anchorId: '131'
  })
  check(
    'thread merges two cursors and keeps the anchor exactly once',
    ids(threadItems).join(',') === '128,129,130,131,132,133' && threadItems.filter(item => item.id === '131').length === 1,
    ids(threadItems).join(',')
  )
  check(
    'thread anchor resolves to stable central index 3',
    resolveThreadAnchorIndex(threadItems, '131') === 3,
    String(resolveThreadAnchorIndex(threadItems, '131'))
  )

  const threadStorage = new MemoryStorage()
  const threadStoreA = new LocalStorageTimelinePositionStore(threadStorage)
  await threadStoreA.set({
    version: 1,
    scope: 'thread:69060:131',
    anchorId: '131',
    lastConfirmedId: '131',
    newestConfirmedId: '133',
    oldestConfirmedId: '128',
    confirmedAt: new Date().toISOString()
  })
  const threadStoreAfterRefresh = new LocalStorageTimelinePositionStore(threadStorage)
  const persistedThreadPosition = await threadStoreAfterRefresh.get('thread:69060:131')
  check(
    'thread confirmed position survives a refresh via persistent storage',
    persistedThreadPosition?.anchorId === '131' && persistedThreadPosition.oldestConfirmedId === '128',
    JSON.stringify(persistedThreadPosition)
  )

  const refreshedThread = buildThreadTimeline<Message>({
    anchor: threadAnchor,
    ancestors: [...threadAncestors, message('127', 'THREAD_GAP_ANCESTOR_127')],
    descendants: [...threadDescendants, message('134', 'THREAD_NEW_REPLY_134')],
    anchorId: '131'
  })
  const refreshedAnchorIndex = resolveThreadAnchorIndex(refreshedThread, '131')
  check(
    'after refresh the same anchor is still unique and its restored index follows the merged sequence',
    ids(refreshedThread).join(',') === '127,128,129,130,131,132,133,134' &&
      refreshedThread.filter(item => item.id === '131').length === 1 &&
      refreshedAnchorIndex === 4,
    `index=${refreshedAnchorIndex}; ids=${ids(refreshedThread).join(',')}`
  )
  check(
    'thread sequence remains oldest-first and monotonic after refresh',
    refreshedThread.every((item, index) => index === 0 || compareTimelineIds(refreshedThread[index - 1].id, item.id) < 0),
    ids(refreshedThread).join(',')
  )

  const threadVisible = refreshedThread.filter(item => item.content !== 'THREAD_FILTERED_PARENT')
  check(
    'filtered thread parent is represented by a stable monotonic placeholder sequence',
    ids(threadVisible).join(',') === '127,129,130,131,132,133,134',
    ids(threadVisible).join(',')
  )

  // ---------------------------------------------------------------------------
  // 5. Source wiring checks for the actual renderer components.
  // ---------------------------------------------------------------------------
  const directSource = readFileSync(join(ROOT, 'renderer/components/timelines/DirectMessages.tsx'), 'utf8')
  const threadSource = readFileSync(join(ROOT, 'renderer/components/detail/Thread.tsx'), 'utf8')
  const detailSource = readFileSync(join(ROOT, 'renderer/components/detail/Detail.tsx'), 'utf8')
  check(
    'DirectMessages uses the gap reconciler and resumable stream',
    directSource.includes('new TimelineGapReconciler') &&
      directSource.includes('new ResumableTimelineStream') &&
      directSource.includes('reconciler.reconnect')
  )
  check(
    'DirectMessages promotes top queue through dedupe helper and only fires on atTop=true',
    directSource.includes('prependQueuedTimelineItems') && directSource.includes('if (atTop) prependUnreads()')
  )
  check(
    'Thread uses unified monotonic sequence and restores anchor index',
    threadSource.includes('buildThreadTimeline') &&
      threadSource.includes('scrollToIndex') &&
      threadSource.includes('initialTopMostItemIndex={anchorIndex}')
  )
  check(
    'Detail remounts Thread per status id so refresh/cursor state cannot reuse another anchor',
    detailSource.includes('<Thread') && detailSource.includes('key={router.query.status_id as string}')
  )

  const passed = checks.filter(check => check.passed).length
  const result = {
    flow: '流式时间线缺口补齐与顺序',
    uid: '69060',
    finishedAt: new Date().toISOString(),
    result: passed === checks.length ? 'PASS' : 'FAIL',
    passed,
    total: checks.length,
    events,
    dmFlow: {
      initialIds: ids(initialItems),
      afterReconnectIds: ids(currentDmItems),
      reconnectCalls,
      position: dmPosition
    },
    batchGap: {
      naiveLatestIds: ids(naiveLatest),
      reconcilerRequests: batchResult.requests,
      recoveredIds: ids(batchResult.items)
    },
    thread: {
      initialIds: ids(threadItems),
      refreshedIds: ids(refreshedThread),
      initialAnchorIndex: 3,
      refreshedAnchorIndex
    },
    checks
  }
  writeFileSync(join(OUTPUT_DIR, 'flow_result.json'), JSON.stringify(result, null, 2) + '\n', 'utf8')
  const summary = [
    '# 流式时间线缺口补齐与顺序 — 流程核对',
    '',
    `结果：${passed}/${checks.length} 项通过（${result.result}）`,
    '',
    '## 实际流程',
    ...events.map((item, index) => `${index + 1}. ${item}`),
    '',
    '## 核对语义',
    '- 私信流首次加载 30 条并记录最后确认位置 `130`。',
    '- 断开 Mock 私信流后发送 `131 / FLOW_MIDDLE_GAP_MESSAGE`。',
    '- 重连使用 `since_id=130` 补齐缺口，而不是无游标重拉最新 30 条。',
    '- DM 合并后为 `131..101`，31 个 ID 唯一且严格单调。',
    '- 35 条断线批次中，旧版最新 30 条遗漏 `233`；游标分页两次补齐 `201..265`。',
    '- 删除/过滤 `210/240` 后剩余序列仍单调；顶部队列提升按 ID 去重，不重复。',
    '- 线程两个上下文游标重复携带锚点 `131`，合并后仅保留一次；刷新增加前后缺口后锚点索引动态恢复。',
    '',
    '## 断言',
    ...checks.map(check => `- ${check.passed ? '✅' : '❌'} ${check.name}${check.detail ? ` — \`${check.detail}\`` : ''}`),
    ''
  ].join('\n')
  writeFileSync(join(OUTPUT_DIR, 'flow_summary.md'), summary, 'utf8')

  console.log(`FLOW_OK: ${passed}/${checks.length} checks passed`)
  console.log(`Evidence: ${OUTPUT_DIR}`)
  if (passed !== checks.length) process.exitCode = 1
}

main().catch(error => {
  console.error('FLOW_FAIL', error)
  process.exit(1)
})
