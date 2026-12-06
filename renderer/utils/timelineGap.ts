/**
 * Gap-safe, monotonic timeline ordering.
 *
 * The DM stream and the status thread both receive sparse pages: a reconnect can
 * miss events, filters/deletions remove rows, and thread context overlaps the
 * anchor status from its ancestor/descendant cursors. These helpers keep one
 * stable identity order and make the last confirmed position explicit.
 */

export const TIMELINE_PAGE_LIMIT = 30
export const TIMELINE_POSITION_STORAGE_KEY = 'whalebird:timeline-positions:v1'

export type TimelineItemLike = {
  id: string | number
  created_at?: string | null
}

export type TimelineOrderDirection = 'newest-first' | 'oldest-first'

export type TimelinePageParams = {
  limit: number
  sinceId?: string
  maxId?: string
  minId?: string
}

export type TimelinePosition = {
  version: 1
  scope: string
  anchorId: string | null
  /** Newest stream/REST position already accepted into the timeline. */
  lastConfirmedId: string | null
  newestConfirmedId: string | null
  oldestConfirmedId: string | null
  confirmedAt: string
}

export interface TimelinePositionStore {
  get(scope: string): Promise<TimelinePosition | null> | TimelinePosition | null
  set(position: TimelinePosition): Promise<void> | void
}

export type TimelineGapSource<T extends TimelineItemLike> = (params: TimelinePageParams) => Promise<ReadonlyArray<T>> | ReadonlyArray<T>

export function timelineItemId(item: TimelineItemLike): string {
  return String(item.id)
}

function numericId(value: string | number): bigint | null {
  const text = String(value).trim()
  if (!/^-?\d+$/.test(text)) return null
  try {
    return BigInt(text)
  } catch {
    return null
  }
}

/** Compare stable timeline IDs. Numeric Fediverse snowflake IDs are ordered numerically. */
export function compareTimelineIds(a: string | number, b: string | number): -1 | 0 | 1 {
  const left = String(a)
  const right = String(b)
  const leftNumber = numericId(left)
  const rightNumber = numericId(right)
  if (leftNumber !== null && rightNumber !== null) {
    if (leftNumber === rightNumber) return 0
    return leftNumber < rightNumber ? -1 : 1
  }
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function parseTimestamp(value?: string | null): number | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : null
}

export function compareTimelineItems(a: TimelineItemLike, b: TimelineItemLike): -1 | 0 | 1 {
  const byId = compareTimelineIds(a.id, b.id)
  if (byId !== 0) return byId
  const aTime = parseTimestamp(a.created_at)
  const bTime = parseTimestamp(b.created_at)
  if (aTime !== null && bTime !== null && aTime !== bTime) {
    return aTime < bTime ? -1 : 1
  }
  return String(a.id).localeCompare(String(b.id)) === 0 ? 0 : String(a.id).localeCompare(String(b.id)) < 0 ? -1 : 1
}

export function sortTimelineItems<T extends TimelineItemLike>(
  items: ReadonlyArray<T>,
  direction: TimelineOrderDirection = 'newest-first'
): Array<T> {
  return [...items].sort((a, b) => {
    const comparison = compareTimelineItems(a, b)
    return direction === 'oldest-first' ? comparison : -comparison
  })
}

/**
 * Merge pages/events by stable ID. Later incoming values replace current values,
 * which also applies status edits/updates. Filtered/deleted rows are simply absent;
 * sorting the survivors leaves sparse IDs in the same monotonic order.
 */
export function mergeTimelineItems<T extends TimelineItemLike>(
  current: ReadonlyArray<T>,
  incoming: ReadonlyArray<T>,
  options: {
    direction?: TimelineOrderDirection
    visible?: (item: T) => boolean
  } = {}
): Array<T> {
  const direction = options.direction ?? 'newest-first'
  const byId = new Map<string, T>()
  const add = (item: T) => {
    if (options.visible && !options.visible(item)) return
    byId.set(timelineItemId(item), item)
  }
  current.forEach(add)
  incoming.forEach(add)
  return sortTimelineItems([...byId.values()], direction)
}

export function chooseNewerId(a: string | null | undefined, b: string | null | undefined): string | null {
  if (a === null || a === undefined || a === '') return b ?? null
  if (b === null || b === undefined || b === '') return a
  return compareTimelineIds(a, b) >= 0 ? a : b
}

export function chooseOlderId(a: string | null | undefined, b: string | null | undefined): string | null {
  if (a === null || a === undefined || a === '') return b ?? null
  if (b === null || b === undefined || b === '') return a
  return compareTimelineIds(a, b) <= 0 ? a : b
}

export function newestTimelineId<T extends TimelineItemLike>(items: ReadonlyArray<T>): string | null {
  return items.reduce<string | null>((acc, item) => chooseNewerId(acc, timelineItemId(item)), null)
}

export function oldestTimelineId<T extends TimelineItemLike>(items: ReadonlyArray<T>): string | null {
  return items.reduce<string | null>((acc, item) => chooseOlderId(acc, timelineItemId(item)), null)
}

export function createTimelinePosition<T extends TimelineItemLike>(
  scope: string,
  items: ReadonlyArray<T>,
  options: {
    anchorId?: string | number | null
    lastConfirmedId?: string | number | null
    direction?: TimelineOrderDirection
    confirmedAt?: string
  } = {}
): TimelinePosition {
  const direction = options.direction ?? 'newest-first'
  const sorted = sortTimelineItems(items, direction)
  const newest = newestTimelineId(sorted)
  const oldest = oldestTimelineId(sorted)
  const explicitLast = options.lastConfirmedId === null || options.lastConfirmedId === undefined ? null : String(options.lastConfirmedId)
  return {
    version: 1,
    scope,
    anchorId: options.anchorId === null || options.anchorId === undefined ? null : String(options.anchorId),
    lastConfirmedId: chooseNewerId(newest, explicitLast),
    newestConfirmedId: chooseNewerId(newest, explicitLast),
    oldestConfirmedId: oldest,
    confirmedAt: options.confirmedAt ?? new Date().toISOString()
  }
}

/** A stale reload/page must never move the confirmed cursor backwards. */
export function mergeTimelinePositions(previous: TimelinePosition | null | undefined, next: TimelinePosition): TimelinePosition {
  return {
    version: 1,
    scope: next.scope,
    anchorId: next.anchorId ?? previous?.anchorId ?? null,
    lastConfirmedId: chooseNewerId(previous?.lastConfirmedId, next.lastConfirmedId),
    newestConfirmedId: chooseNewerId(previous?.newestConfirmedId, next.newestConfirmedId),
    oldestConfirmedId: chooseOlderId(previous?.oldestConfirmedId, next.oldestConfirmedId),
    confirmedAt: next.confirmedAt
  }
}

export class MemoryTimelinePositionStore implements TimelinePositionStore {
  private readonly positions = new Map<string, TimelinePosition>()

  async get(scope: string): Promise<TimelinePosition | null> {
    return this.positions.get(scope) ?? null
  }

  async set(position: TimelinePosition): Promise<void> {
    this.positions.set(position.scope, { ...position })
  }

  snapshot(): Record<string, TimelinePosition> {
    return Object.fromEntries([...this.positions.entries()].map(([scope, position]) => [scope, { ...position }]))
  }
}

function getLocalStorage(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : null
  } catch {
    return null
  }
}

export class LocalStorageTimelinePositionStore implements TimelinePositionStore {
  private readonly storage: Storage | null

  constructor(storage?: Storage | null) {
    this.storage = storage === undefined ? getLocalStorage() : storage
  }

  private readAll(): Record<string, TimelinePosition> {
    if (!this.storage) return {}
    try {
      const raw = this.storage.getItem(TIMELINE_POSITION_STORAGE_KEY)
      return raw ? (JSON.parse(raw) as Record<string, TimelinePosition>) : {}
    } catch {
      return {}
    }
  }

  async get(scope: string): Promise<TimelinePosition | null> {
    return this.readAll()[scope] ?? null
  }

  async set(position: TimelinePosition): Promise<void> {
    try {
      if (!this.storage) return
      const all = this.readAll()
      all[position.scope] = position
      this.storage.setItem(TIMELINE_POSITION_STORAGE_KEY, JSON.stringify(all))
    } catch (error) {
      // A private mode or quota failure must not interrupt the live timeline.
      console.warn('Unable to persist timeline position', error)
    }
  }
}

export type QueuedPrependResult<T extends TimelineItemLike> = {
  items: Array<T>
  batch: Array<T>
  remaining: Array<T>
  fresh: Array<T>
  duplicateIds: Array<string>
  addedCount: number
}

/**
 * Move queued unread events to the top without creating duplicate rows. The
 * returned addedCount is the number of genuinely new rendered items; callers use
 * it for Virtuoso's firstItemIndex adjustment.
 */
export function prependQueuedTimelineItems<T extends TimelineItemLike>(
  current: ReadonlyArray<T>,
  queue: ReadonlyArray<T>,
  options: {
    limit?: number
    direction?: TimelineOrderDirection
  } = {}
): QueuedPrependResult<T> {
  const direction = options.direction ?? 'newest-first'
  const limit = options.limit ?? TIMELINE_PAGE_LIMIT
  const orderedQueue = sortTimelineItems(queue, direction)
  const batch = orderedQueue.slice(0, limit)
  const remaining = orderedQueue.slice(limit)
  const existingIds = new Set(current.map(timelineItemId))
  const fresh: Array<T> = []
  const duplicateIds: Array<string> = []

  for (const item of batch) {
    const id = timelineItemId(item)
    if (existingIds.has(id)) {
      duplicateIds.push(id)
    } else {
      fresh.push(item)
      existingIds.add(id)
    }
  }

  return {
    items: mergeTimelineItems(current, fresh, { direction }),
    batch,
    remaining,
    fresh,
    duplicateIds,
    addedCount: fresh.length
  }
}

export type ThreadTimelineInput<T extends TimelineItemLike> = {
  anchor?: T | null
  ancestors?: ReadonlyArray<T | null | undefined>
  descendants?: ReadonlyArray<T | null | undefined>
  anchorId?: string | number | null
}

/**
 * Combine the two thread cursors around one anchor. The anchor is kept exactly
 * once even when the context API repeats it in ancestors/descendants, and the
 * result is ordered oldest-to-newest so deleted/filtered holes remain monotonic.
 */
export function buildThreadTimeline<T extends TimelineItemLike>(input: ThreadTimelineInput<T>): Array<T> {
  type Entry = { item: T; role: 'ancestor' | 'anchor' | 'descendant' }
  const entries: Array<Entry> = []

  for (const item of input.ancestors ?? []) {
    if (item) entries.push({ item, role: 'ancestor' })
  }
  if (input.anchor) entries.push({ item: input.anchor, role: 'anchor' })
  for (const item of input.descendants ?? []) {
    if (item) entries.push({ item, role: 'descendant' })
  }

  const canonicalById = new Map<string, Entry>()
  for (const entry of entries) {
    const id = timelineItemId(entry.item)
    const current = canonicalById.get(id)
    if (!current || (entry.role === 'anchor' && current.role !== 'anchor')) {
      canonicalById.set(id, entry)
    }
  }

  return sortTimelineItems(
    [...canonicalById.values()].map(entry => entry.item),
    'oldest-first'
  )
}

export function resolveThreadAnchorIndex<T extends TimelineItemLike>(
  items: ReadonlyArray<T>,
  anchorId: string | number | null | undefined
): number {
  if (anchorId === null || anchorId === undefined) return 0
  const target = String(anchorId)
  const index = items.findIndex(item => timelineItemId(item) === target)
  return index >= 0 ? index : 0
}

export type TimelineGapReconcilerOptions<T extends TimelineItemLike> = {
  scope: string
  source: TimelineGapSource<T>
  store?: TimelinePositionStore
  limit?: number
  maxPages?: number
  direction?: TimelineOrderDirection
  visible?: (item: T) => boolean
  now?: () => string
}

export type TimelineGapReconcileResult<T extends TimelineItemLike> = {
  items: Array<T>
  added: Array<T>
  requests: Array<TimelinePageParams>
  position: TimelinePosition
  previous: TimelinePosition | null
}

/**
 * Reconnect reconciliation. The first catch-up request is anchored at the last
 * confirmed ID rather than resetting to an unconstrained latest page. Full pages
 * continue through the sparse range until the gap is exhausted.
 */
export class TimelineGapReconciler<T extends TimelineItemLike> {
  private readonly scope: string
  private readonly source: TimelineGapSource<T>
  private readonly store?: TimelinePositionStore
  private readonly limit: number
  private readonly maxPages: number
  private readonly direction: TimelineOrderDirection
  private readonly visible?: (item: T) => boolean
  private readonly now?: () => string

  constructor(options: TimelineGapReconcilerOptions<T>) {
    this.scope = options.scope
    this.source = options.source
    this.store = options.store
    this.limit = options.limit ?? TIMELINE_PAGE_LIMIT
    this.maxPages = options.maxPages ?? 5
    this.direction = options.direction ?? 'newest-first'
    this.visible = options.visible
    this.now = options.now
  }

  getScope(): string {
    return this.scope
  }

  async getPosition(): Promise<TimelinePosition | null> {
    return (await this.store?.get(this.scope)) ?? null
  }

  async record(
    items: ReadonlyArray<T>,
    options: { anchorId?: string | number | null; lastConfirmedId?: string | number | null } = {}
  ): Promise<TimelinePosition> {
    const position = createTimelinePosition(this.scope, items, {
      anchorId: options.anchorId,
      lastConfirmedId: options.lastConfirmedId,
      direction: this.direction,
      confirmedAt: this.now?.()
    })
    const previous = await this.getPosition()
    const merged = mergeTimelinePositions(previous, position)
    await this.store?.set(merged)
    return merged
  }

  async fetchGap(
    sinceId: string | null | undefined,
    known: ReadonlyArray<T> = []
  ): Promise<{ fetched: Array<T>; requests: Array<TimelinePageParams> }> {
    const requests: Array<TimelinePageParams> = []
    const fetched: Array<T> = []
    const seen = new Set(known.map(timelineItemId))
    const lowerCursor = sinceId === null || sinceId === undefined || sinceId === '' ? null : String(sinceId)
    let upperCursor: string | null = null

    for (let page = 0; page < this.maxPages; page += 1) {
      const params: TimelinePageParams = { limit: this.limit }
      if (upperCursor) {
        params.maxId = upperCursor
        if (lowerCursor) params.minId = lowerCursor
      } else if (lowerCursor) {
        params.sinceId = lowerCursor
      }
      requests.push(params)

      const pageItems = await this.source(params)
      if (pageItems.length === 0) break

      let newCount = 0
      for (const item of pageItems) {
        const id = timelineItemId(item)
        if (!seen.has(id)) {
          seen.add(id)
          fetched.push(item)
          newCount += 1
        }
      }

      const orderedPage = sortTimelineItems(pageItems, this.direction)
      const boundaryItem = this.direction === 'newest-first' ? orderedPage[orderedPage.length - 1] : orderedPage[0]
      const nextUpper = boundaryItem ? timelineItemId(boundaryItem) : null

      if (pageItems.length < this.limit || newCount === 0 || !nextUpper || nextUpper === upperCursor) break
      upperCursor = nextUpper
    }

    return { fetched, requests }
  }

  async reconnect(
    currentItems: ReadonlyArray<T>,
    options: { extraKnown?: ReadonlyArray<T>; sinceId?: string | number | null } = {}
  ): Promise<TimelineGapReconcileResult<T>> {
    const previous = await this.getPosition()
    const known = mergeTimelineItems([...currentItems, ...(options.extraKnown ?? [])], [], {
      direction: this.direction,
      visible: this.visible
    })
    const orderedKnown = sortTimelineItems(known, this.direction)
    const fallbackCursor = this.direction === 'newest-first' ? orderedKnown[0]?.id : orderedKnown[orderedKnown.length - 1]?.id
    const sinceId =
      options.sinceId === undefined
        ? (previous?.lastConfirmedId ?? previous?.newestConfirmedId ?? (fallbackCursor === undefined ? null : String(fallbackCursor)))
        : options.sinceId === null
          ? null
          : String(options.sinceId)

    const gap = await this.fetchGap(sinceId, known)
    const items = mergeTimelineItems(known, gap.fetched, { direction: this.direction, visible: this.visible })
    const position = await this.record(items, {
      lastConfirmedId: chooseNewerId(previous?.lastConfirmedId, newestTimelineId(items))
    })

    return {
      items,
      added: gap.fetched,
      requests: gap.requests,
      position,
      previous
    }
  }
}

export type TimelineStreamLike = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): unknown
  removeAllListeners?(): unknown
  stop?(): void
}

export type ResumableTimelineStreamOptions<T> = {
  createStream: () => Promise<TimelineStreamLike> | TimelineStreamLike
  onItem: (item: T) => void | Promise<void>
  onReconnectGap?: (context: { attempt: number }) => void | Promise<void>
  onStateChange?: (state: 'connecting' | 'connected' | 'disconnected' | 'stopped', detail?: string) => void
  reconnectDelayMs?: number
  maxReconnectDelayMs?: number
  timers?: {
    setTimeout: (handler: () => void, timeout: number) => ReturnType<typeof setTimeout>
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => void
  }
}

/** Small reconnect wrapper used by the DM stream; every successful reconnect triggers gap backfill. */
export class ResumableTimelineStream<T> {
  private readonly options: ResumableTimelineStreamOptions<T>
  private readonly timers: NonNullable<ResumableTimelineStreamOptions<T>['timers']>
  private stream: TimelineStreamLike | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private hasConnected = false
  private attempt = 0

  constructor(options: ResumableTimelineStreamOptions<T>) {
    this.options = options
    this.timers = options.timers ?? { setTimeout, clearTimeout }
  }

  async start(): Promise<void> {
    await this.connect()
  }

  stop(): void {
    this.stopped = true
    if (this.reconnectTimer !== null) {
      this.timers.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.teardownStream()
    this.options.onStateChange?.('stopped')
  }

  async reconnectNow(): Promise<void> {
    if (this.reconnectTimer !== null) {
      this.timers.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    await this.connect()
  }

  private async connect(): Promise<void> {
    if (this.stopped) return
    this.options.onStateChange?.('connecting')
    try {
      this.teardownStream()
      const stream = await this.options.createStream()
      if (this.stopped) {
        stream.stop?.()
        return
      }
      this.stream = stream
      stream.on('connect', () => {
        const reconnected = this.hasConnected
        this.hasConnected = true
        this.attempt = 0
        this.options.onStateChange?.('connected')
        if (reconnected) {
          void this.options.onReconnectGap?.({ attempt: this.attempt })
        }
      })
      stream.on('update', (item: T) => {
        void this.options.onItem(item)
      })
      const handleDrop = () => this.scheduleReconnect()
      stream.on('close', handleDrop)
      stream.on('error', handleDrop)
    } catch (error) {
      console.error('Failed to open timeline stream', error)
      this.scheduleReconnect()
    }
  }

  private teardownStream(): void {
    const stream = this.stream
    this.stream = null
    if (!stream) return
    try {
      stream.removeAllListeners?.()
    } catch {
      // The underlying socket may already be closed.
    }
    try {
      stream.stop?.()
    } catch {
      // The underlying socket may already be closed.
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return
    this.attempt += 1
    this.options.onStateChange?.('disconnected', `attempt=${this.attempt}`)
    const baseDelay = this.options.reconnectDelayMs ?? 1000
    const maxDelay = this.options.maxReconnectDelayMs ?? 30000
    const delay = Math.min(maxDelay, baseDelay * 2 ** Math.min(this.attempt - 1, 10))
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = null
      void this.connect()
    }, delay)
  }
}
