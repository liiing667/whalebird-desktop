import { Avatar, Button, Spinner } from '@material-tailwind/react'
import { Entity, MegalodonInterface } from 'megalodon'
import emojify from '@/utils/emojify'
import { useRouter } from 'next/router'
import { MouseEvent, useEffect, useState } from 'react'
import { FaCheck, FaUserPlus } from 'react-icons/fa6'
import { FormattedMessage, useIntl } from 'react-intl'

type Props = {
  users: Array<Entity.Account>
  loading: boolean
  client: MegalodonInterface
  scopeKey: string
}

export default function Accounts(props: Props) {
  const router = useRouter()

  const openUser = (id: string) => {
    router.push({ query: { id: router.query.id, timeline: router.query.timeline, user_id: id, detail: true } })
  }

  return (
    <>
      <div className="overflow-x-hidden h-full w-full">
        {props.users.length > 0 ? (
          <>
            {props.users.map(user => (
              <User key={`${props.scopeKey}:${user.id}`} user={user} client={props.client} openUser={openUser} />
            ))}
          </>
        ) : (
          <>
            {props.loading && (
              <div className="py-4">
                <Spinner className="m-auto" />
              </div>
            )}
          </>
        )}
      </div>
    </>
  )
}

type UserProps = {
  user: Entity.Account
  client: MegalodonInterface
  openUser: (id: string) => void
}

function User(props: UserProps) {
  const { formatMessage } = useIntl()
  const [relationship, setRelationship] = useState<Entity.Relationship | null>(null)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    let active = true
    setRelationship(null)
    props.client
      .getRelationship(props.user.id)
      .then(res => {
        if (active) setRelationship(res.data)
      })
      .catch(() => {
        if (active) setRelationship(null)
      })
    return () => {
      active = false
    }
  }, [props.client, props.user.id])

  const toggleFollow = async (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (pending) return
    setPending(true)
    try {
      const res = relationship?.following
        ? await props.client.unfollowAccount(props.user.id)
        : await props.client.followAccount(props.user.id)
      setRelationship(res.data)
    } catch (error) {
      console.error('Failed to update search account relationship', error)
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="border-b border-gray-200 dark:border-gray-700 mr-2 py-1">
      <div className="flex items-center" onClick={() => props.openUser(props.user.id)}>
        <div className="p2 cursor-pointer" style={{ width: '56px' }}>
          <Avatar src={props.user.avatar} />
        </div>
        <div className="min-w-0 flex-1">
          <p
            className="text-gray-800 dark:text-gray-200"
            dangerouslySetInnerHTML={{ __html: emojify(props.user.display_name, props.user.emojis) }}
          />
          <p className="text-gray-500">@{props.user.acct}</p>
        </div>
        <div className="shrink-0 pl-2" onClick={event => event.stopPropagation()}>
          <Button
            size="sm"
            color={relationship?.following ? 'red' : 'blue'}
            variant={relationship?.following ? 'outlined' : 'filled'}
            loading={pending}
            onClick={toggleFollow}
            data-testid={`search-follow-button-${props.user.id}`}
            aria-label={formatMessage(relationship?.following ? { id: 'profile.unfollow' } : { id: 'profile.follow' }, {
              user: props.user.acct
            })}
          >
            {relationship?.following ? (
              <>
                <FaCheck className="mr-1" />
                <FormattedMessage id="profile.unfollow" />
              </>
            ) : (
              <>
                <FaUserPlus className="mr-1" />
                <FormattedMessage id="profile.follow" />
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  )
}
