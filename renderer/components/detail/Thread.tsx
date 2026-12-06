import { Entity, MegalodonInterface } from 'megalodon'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import Status from '../timelines/status/Status'
import { Account } from '@/db'
import { LocalStorageTimelinePositionStore, buildThreadTimeline, resolveThreadAnchorIndex } from '@/utils/timelineGap'

const threadPositionStore = new LocalStorageTimelinePositionStore()

type Props = {
  client: MegalodonInterface
  account: Account
  status_id: string
  openMedia: (media: Array<Entity.Attachment>, index: number) => void
}

export default function Thread(props: Props) {
  const [ancestors, setAncestors] = useState<Array<Entity.Status>>([])
  const [descendants, setDescendants] = useState<Array<Entity.Status>>([])
  const [status, setStatus] = useState<Entity.Status | null>(null)
  const virtuosoRef = useRef<VirtuosoHandle | null>(null)
  const scope = `thread:${props.account.id ?? props.account.account_id}:${props.status_id}`

  const threadItems = useMemo(
    () =>
      buildThreadTimeline<Entity.Status>({
        anchor: status,
        ancestors,
        descendants,
        anchorId: props.status_id
      }),
    [ancestors, descendants, status, props.status_id]
  )

  const anchorIndex = resolveThreadAnchorIndex(threadItems, props.status_id)

  useEffect(() => {
    if (props.status_id) {
      const f = async () => {
        const s = await props.client.getStatus(props.status_id)
        setStatus(s.data)
        const res = await props.client.getStatusContext(props.status_id)
        setAncestors(res.data.ancestors)
        setDescendants(res.data.descendants)
      }
      f()
    }
  }, [props.status_id])

  useEffect(() => {
    if (threadItems.length === 0) return
    void threadPositionStore.set({
      version: 1,
      scope,
      anchorId: props.status_id,
      lastConfirmedId: props.status_id,
      newestConfirmedId: threadItems[threadItems.length - 1]?.id ?? props.status_id,
      oldestConfirmedId: threadItems[0]?.id ?? props.status_id,
      confirmedAt: new Date().toISOString()
    })
    const timer = window.setTimeout(() => {
      virtuosoRef.current?.scrollToIndex({
        index: resolveThreadAnchorIndex(threadItems, props.status_id),
        align: 'center',
        behavior: 'auto'
      })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [threadItems, scope, props.status_id])

  return (
    <>
      <Virtuoso
        ref={virtuosoRef}
        style={{ height: 'calc(100% - 50px)' }}
        className="timeline-scrollable"
        initialTopMostItemIndex={anchorIndex}
        data={threadItems}
        itemContent={(_, status) => (
          <Status
            client={props.client}
            account={props.account}
            status={status}
            key={status.id}
            onRefresh={() => {}}
            openMedia={props.openMedia}
            filters={[]}
          />
        )}
      />
    </>
  )
}
