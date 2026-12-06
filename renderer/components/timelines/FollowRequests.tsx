import { Entity, MegalodonInterface } from 'megalodon'
import { useRouter } from 'next/router'
import { useEffect, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import User from './followRequests/User'
import Detail from '../detail/Detail'
import { Account } from '@/db'
import { useUnreads } from '@/provider/unreads'
import { FOLLOW_REQUEST_STATE_CHANGED_EVENT, loadPendingFollowRequests } from '@/utils/followRequests'

type Props = {
  client: MegalodonInterface
  account: Account
  openMedia: (media: Array<Entity.Attachment>, index: number) => void
}

export default function FollowRequests(props: Props) {
  const router = useRouter()
  const { setUnreads } = useUnreads()
  const [requests, setRequests] = useState<Array<Entity.FollowRequest | Entity.Account>>([])

  useEffect(() => {
    refreshRequests()
  }, [])

  const refreshRequests = async () => {
    const data = await loadPendingFollowRequests(props.account, props.client)
    setRequests(data)
    updateUnreads(data.length)
    return data
  }

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail
      if (!detail || String(detail.accountId) !== String(props.account.id)) return
      refreshRequests()
    }
    window.addEventListener(FOLLOW_REQUEST_STATE_CHANGED_EVENT, handler)
    return () => window.removeEventListener(FOLLOW_REQUEST_STATE_CHANGED_EVENT, handler)
  }, [props.account, props.client])

  const updateUnreads = (length: number) => {
    setUnreads(current =>
      Object.assign({}, current, {
        [`${props.account.id?.toString()}_follow_requests`]: length
      })
    )
  }

  const timelineClass = () => {
    if (router.query.detail) {
      return 'timeline-with-drawer'
    }
    return 'timeline'
  }

  return (
    <>
      <div className="flex timeline-wrapper">
        <section className={`h-full ${timelineClass()}`}>
          <div className="w-full theme-bg theme-text-primary p-2 flex justify-between">
            <div className="text-lg font-bold cursor-pointer">
              <FormattedMessage id="timeline.follow_requests" />
            </div>
          </div>
          <div className="timeline overflow-y-auto w-full overflow-x-hidden" style={{ height: 'calc(100% - 44px)' }}>
            {requests.map(r => (
              <User
                key={r.id}
                user={r}
                account={props.account}
                client={props.client}
                refresh={async () => {
                  await refreshRequests()
                }}
              />
            ))}
          </div>
        </section>
        <Detail client={props.client} account={props.account} className="detail" openMedia={props.openMedia} />
      </div>
    </>
  )
}
