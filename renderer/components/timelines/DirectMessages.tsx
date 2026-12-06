import { Account } from '@/db'
import { Entity, MegalodonInterface } from 'megalodon'
import { useEffect, useState, useCallback, useRef } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Virtuoso } from 'react-virtuoso'
import Conversation from './status/Conversation'
import { Spinner } from '@material-tailwind/react'
import { useRouter } from 'next/router'
import Detail from '../detail/Detail'
import { FaRotateRight } from 'react-icons/fa6'
import {
  LocalStorageTimelinePositionStore,
  ResumableTimelineStream,
  TimelineGapReconciler,
  mergeTimelineItems,
  prependQueuedTimelineItems
} from '@/utils/timelineGap'

const TIMELINE_STATUSES_COUNT = 30
const TIMELINE_MAX_STATUSES = 2147483647
const directMessagePositionStore = new LocalStorageTimelinePositionStore()

const directMessageScope = (account: Account) => `direct_messages:${account.id ?? account.account_id}`

type Props = {
  account: Account
  client: MegalodonInterface
  openMedia: (media: Array<Entity.Attachment>, index: number) => void
}

export default function DirectMessages(props: Props) {
  const [directMessages, setDirectMessages] = useState<Array<Entity.Status>>([])
  const [unreadDirectMessages, setUnreadDirectMessages] = useState<Array<Entity.Status>>([])
  const [firstItemIndex, setFirstItemIndex] = useState(TIMELINE_MAX_STATUSES)
  const [filters, setFilters] = useState<Array<Entity.Filter>>([])
  const [reached, setReached] = useState(false)

  const scrollerRef = useRef<HTMLElement | null>(null)
  const streamControllerRef = useRef<ResumableTimelineStream<Entity.Status> | null>(null)
  const reconcilerRef = useRef<TimelineGapReconciler<Entity.Status> | null>(null)
  const directMessagesRef = useRef<Array<Entity.Status>>([])
  const unreadDirectMessagesRef = useRef<Array<Entity.Status>>([])
  const router = useRouter()
  const { formatMessage } = useIntl()

  useEffect(() => {
    let cancelled = false
    const f = async () => {
      const f = await loadFilter(props.client)
      if (cancelled) return
      setFilters(f)
      const scope = directMessageScope(props.account)
      const fetchConversationPage = async (params: {
        limit: number
        sinceId?: string
        maxId?: string
        minId?: string
      }): Promise<Array<Entity.Status>> => {
        const options: { limit: number; since_id?: string; max_id?: string; min_id?: string } = {
          limit: params.limit
        }
        if (params.sinceId) options.since_id = params.sinceId
        if (params.maxId) options.max_id = params.maxId
        if (params.minId) options.min_id = params.minId
        const res = await props.client.getConversationTimeline(options)
        return res.data.map(conversation => conversation.last_status).filter(status => status !== null) as Array<Entity.Status>
      }

      const reconciler = new TimelineGapReconciler<Entity.Status>({
        scope,
        source: fetchConversationPage,
        store: directMessagePositionStore,
        limit: TIMELINE_STATUSES_COUNT,
        direction: 'newest-first'
      })
      reconcilerRef.current = reconciler

      const res = await fetchConversationPage({ limit: TIMELINE_STATUSES_COUNT })
      if (cancelled) return
      setDirectMessages(res)
      directMessagesRef.current = res
      await reconciler.record(res)

      const applyStreamStatus = (status: Entity.Status) => {
        if (status.visibility === 'direct') {
          void reconciler.record([...directMessagesRef.current, status])
          if (scrollerRef.current && scrollerRef.current.scrollTop > 10) {
            const nextUnread = mergeTimelineItems(unreadDirectMessagesRef.current, [status], {
              direction: 'newest-first'
            })
            unreadDirectMessagesRef.current = nextUnread
            setUnreadDirectMessages(nextUnread)
          } else {
            const nextMessages = mergeTimelineItems(directMessagesRef.current, [status], {
              direction: 'newest-first'
            })
            directMessagesRef.current = nextMessages
            setDirectMessages(nextMessages)
          }
        }
      }

      const backfillGapAfterReconnect = async () => {
        if (cancelled) return
        const result = await reconciler.reconnect(directMessagesRef.current, {
          extraKnown: unreadDirectMessagesRef.current
        })
        if (cancelled) return
        const nextMessages = mergeTimelineItems(directMessagesRef.current, result.added, {
          direction: 'newest-first'
        })
        directMessagesRef.current = nextMessages
        setDirectMessages(nextMessages)
        console.log(`direct message gap backfill: ${result.added.length} missing status(es), requests=${result.requests.length}`)
      }

      const controller = new ResumableTimelineStream<Entity.Status>({
        createStream: () => props.client.userStreaming(),
        onItem: applyStreamStatus,
        onReconnectGap: backfillGapAfterReconnect,
        reconnectDelayMs: 1000,
        maxReconnectDelayMs: 15000
      })
      streamControllerRef.current = controller
      await controller.start()
      if (!cancelled) console.log('connected to direct messages')
    }
    f()

    return () => {
      cancelled = true
      setUnreadDirectMessages([])
      setFirstItemIndex(TIMELINE_MAX_STATUSES)
      setDirectMessages([])
      directMessagesRef.current = []
      unreadDirectMessagesRef.current = []
      streamControllerRef.current?.stop()
      streamControllerRef.current = null
      reconcilerRef.current = null
      console.log('closed direct messages')
    }
  }, [props.client, props.account])

  const loadFilter = async (client: MegalodonInterface): Promise<Array<Entity.Filter>> => {
    const res = await client.getFilters()
    return res.data.filter(f => f.context.includes('home'))
  }

  const loadDirectMessages = async (client: MegalodonInterface, maxId?: string): Promise<Array<Entity.Status>> => {
    let options = { limit: 30 }
    if (maxId) {
      options = Object.assign({}, options, { max_id: maxId })
    }
    const res = await client.getConversationTimeline(options)
    return res.data.map(conversation => conversation.last_status).filter(status => status !== null)
  }

  const updateStatus = (status: Entity.Status) => {
    const renew = directMessagesRef.current.map(s => {
      if (s.id === status.id) {
        return status
      } else if (s.reblog && s.reblog.id === status.id) {
        return Object.assign({}, s, { reblog: status })
      }
      return s
    })
    directMessagesRef.current = renew
    setDirectMessages(renew)
  }

  const reload = useCallback(async () => {
    const res = await loadDirectMessages(props.client)
    directMessagesRef.current = res
    setDirectMessages(res)
    await reconcilerRef.current?.record(res)
  }, [props.client])

  const loadMore = useCallback(async () => {
    if (reached) return
    console.debug('appending')
    try {
      const oldest = directMessagesRef.current[directMessagesRef.current.length - 1]
      if (!oldest) return
      const append = await loadDirectMessages(props.client, oldest.id)
      if (append.length === 0) {
        setReached(true)
      }
      setDirectMessages(last => {
        const merged = mergeTimelineItems(last, append, { direction: 'newest-first' })
        directMessagesRef.current = merged
        return merged
      })
    } catch (err) {
      console.error(err)
    }
  }, [props.client, reached, setReached])

  const prependUnreads = useCallback(() => {
    console.debug('prepending')
    const result = prependQueuedTimelineItems(directMessagesRef.current, unreadDirectMessagesRef.current, {
      limit: TIMELINE_STATUSES_COUNT,
      direction: 'newest-first'
    })
    unreadDirectMessagesRef.current = result.remaining
    setUnreadDirectMessages(result.remaining)
    if (result.addedCount > 0) {
      setFirstItemIndex(index => index - result.addedCount)
    }
    directMessagesRef.current = result.items
    setDirectMessages(result.items)
  }, [])

  const handleAtTopStateChange = useCallback(
    (atTop: boolean) => {
      if (atTop) prependUnreads()
    },
    [prependUnreads]
  )

  const timelineClass = () => {
    if (router.query.detail) {
      return 'timeline-with-drawer'
    }
    return 'timeline'
  }

  const backToTop = () => {
    scrollerRef.current.scrollTo({
      top: 0,
      behavior: 'smooth'
    })
  }

  return (
    <div className="flex timeline-wrapper">
      <section className={`h-full ${timelineClass()}`}>
        <div className="w-full theme-bg theme-text-primary p-2 flex justify-between">
          <div className="text-lg font-bold cursor-pointer" onClick={() => backToTop()}>
            <FormattedMessage id="timeline.direct_messages" />
          </div>
          <div className="w-64 text-xs text-right">
            <button className="text-gray-400 text-base py-1 px-2" title={formatMessage({ id: 'timeline.reload' })} onClick={reload}>
              <FaRotateRight />
            </button>
          </div>
        </div>
        <div className="timeline overflow-y-auto w-full overflow-x-hidden" style={{ height: 'calc(100% - 44px)' }}>
          {directMessages.length > 0 ? (
            <Virtuoso
              style={{ height: '100%' }}
              scrollerRef={ref => {
                scrollerRef.current = ref as HTMLElement
              }}
              firstItemIndex={firstItemIndex}
              atTopStateChange={handleAtTopStateChange}
              className="timeline-scrollable"
              data={directMessages}
              endReached={loadMore}
              itemContent={(_, status) => (
                <Conversation
                  client={props.client}
                  account={props.account}
                  status={status}
                  onRefresh={updateStatus}
                  key={status.id}
                  openMedia={props.openMedia}
                  filters={filters}
                />
              )}
            />
          ) : (
            <div className="w-full pt-6" style={{ height: '100%' }}>
              <Spinner className="m-auto" />
            </div>
          )}
        </div>
      </section>
      <Detail client={props.client} account={props.account} className="detail" openMedia={props.openMedia} />
    </div>
  )
}
