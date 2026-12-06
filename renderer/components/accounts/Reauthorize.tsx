import generator, { MegalodonInterface, OAuth } from 'megalodon'
import { useState } from 'react'
import { Account, db } from '@/db'
import { FormattedMessage, useIntl } from 'react-intl'
import { Alert, Button, Dialog, DialogBody, DialogHeader, IconButton, Input, Spinner, Typography } from '@material-tailwind/react'
import { invoke } from '@/utils/invoke'
import { FaClipboard } from 'react-icons/fa6'
import { useSessions } from '@/provider/sessions'
import { useAccounts } from '@/provider/accounts'

type Props = {
  account: Account
  opened: boolean
  close: () => void
}

/**
 * Re-authorization flow for an existing, possibly frozen account. On success
 * the session generation is incremented so every streaming connection is
 * rebound to the new identity.
 */
export default function Reauthorize(props: Props) {
  const [client, setClient] = useState<MegalodonInterface>()
  const [appData, setAppData] = useState<OAuth.AppData>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const { formatMessage } = useIntl()
  const { reauthorize } = useSessions()
  const { addAccount } = useAccounts()

  const start = async () => {
    setError('')
    setLoading(true)
    const account = props.account
    // Register an OAuth application for the instance. The previously stored
    // client credentials are kept on the account and continue to be used for
    // token refreshes.
    const cli = generator(account.sns, account.url, account.access_token, 'Whalebird')
    setClient(cli)
    try {
      const data = await cli.registerApp('Whalebird', {})
      setAppData(data)
      invoke('open-browser', data.url)
      setLoading(false)
    } catch (err) {
      console.error(err)
      setError(formatMessage({ id: 'accounts.reauthorize.register_error' }))
      setLoading(false)
    }
  }

  const authorize = async () => {
    setError('')
    setLoading(true)
    if (!client || !appData) return
    const input = document.getElementById(`reauth-authorization-${props.account.id}`) as HTMLInputElement
    let authorizationCode = null
    if (appData.session_token) {
      authorizationCode = appData.session_token
    } else {
      authorizationCode = input?.value
    }
    const tokenData = await client
      .fetchAccessToken(appData.client_id, appData.client_secret, authorizationCode)
      .catch(() => {
        setError(formatMessage({ id: 'accounts.new.token_error' }))
        return undefined
      })
    if (!tokenData) {
      setLoading(false)
      return
    }
    const verifyClient = generator(props.account.sns, props.account.url, tokenData.access_token, 'Whalebird')
    const acct = await verifyClient.verifyAccountCredentials().catch(() => {
      setError(formatMessage({ id: 'accounts.new.credential_error' }))
      return undefined
    })
    if (!acct) {
      setLoading(false)
      return
    }
    const updated: Account = Object.assign({}, props.account, {
      username: acct.data.username,
      account_id: acct.data.id,
      avatar: acct.data.avatar,
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token
    })
    if (updated.id !== undefined) {
      await db.accounts.update(updated.id, {
        username: updated.username,
        account_id: updated.account_id,
        avatar: updated.avatar,
        access_token: updated.access_token,
        refresh_token: updated.refresh_token
      })
    }
    // Bump the session generation and rebind streaming to the new identity.
    await reauthorize(updated, tokenData.access_token, tokenData.refresh_token)
    // Restart the user (notification) streaming socket for the new generation.
    addAccount(updated)
    setLoading(false)
    close()
  }

  const close = () => {
    setClient(undefined)
    setAppData(undefined)
    setError('')
    setLoading(false)
    props.close()
  }

  return (
    <Dialog open={props.opened} handler={close} size="xs">
      <DialogHeader>
        <FormattedMessage id="accounts.reauthorize.title" />
      </DialogHeader>
      <DialogBody>
        {error && (
          <Alert color="red">
            <span>{error}</span>
          </Alert>
        )}
        {!appData ? (
          <div className="flex flex-col gap-3">
            <Typography>
              <FormattedMessage id="accounts.reauthorize.description" values={{ domain: props.account.domain }} />
            </Typography>
            <Button onClick={start} loading={loading} color="blue">
              <FormattedMessage id="accounts.reauthorize.start" />
            </Button>
          </div>
        ) : (
          <form className="flex max-w-md flex-col gap-2">
            <div>
              <Typography>
                <FormattedMessage id="accounts.new.authorization_url" />
              </Typography>
            </div>
            <div className="w-full px-1 flex justify-between">
              <span className="whitespace-nowrap overflow-x-auto w-11/12 p-1 bg-gray-200 dark:bg-gray-800 no-scroll">
                {appData.url}
              </span>
              <IconButton
                size="sm"
                variant="text"
                color="blue"
                title={formatMessage({ id: 'accounts.new.copy_authorization_url' })}
                onClick={() => navigator.clipboard.writeText(appData.url)}
              >
                <FaClipboard className="text-xl" />
              </IconButton>
            </div>
            {!appData.session_token && (
              <>
                <div className="block">
                  <Typography>
                    <FormattedMessage id="accounts.new.authorization_code" />
                  </Typography>
                </div>
                <Input id={`reauth-authorization-${props.account.id}`} color="blue-gray" type="text" />
              </>
            )}
            {loading ? (
              <div className="text-center pt-2">
                <Spinner className="m-auto" />
              </div>
            ) : (
              <Button onClick={authorize} color="blue">
                <FormattedMessage id="accounts.new.authorize" />
              </Button>
            )}
          </form>
        )}
      </DialogBody>
    </Dialog>
  )
}
