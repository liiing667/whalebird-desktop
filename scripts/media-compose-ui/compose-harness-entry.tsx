import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import Compose from '../../renderer/components/compose/Compose'

const account = {
  id: 1,
  username: 'alice',
  account_id: '1',
  avatar: '',
  client_id: 'client-id',
  client_secret: 'client-secret',
  access_token: 'access-token',
  refresh_token: null,
  url: 'https://a.example',
  domain: 'a.example',
  sns: 'mastodon' as const
}

const replyB = {
  id: 'status-42',
  visibility: 'public' as const,
  account: { acct: 'bob@b.example' },
  mentions: []
}

function createMockClient() {
  const uploads: Array<Record<string, unknown>> = []
  const client: Record<string, unknown> = {
    async getInstance() {
      return { data: { configuration: { statuses: { max_characters: 500 } } } }
    },
    async verifyAccountCredentials() {
      return { data: { username: 'alice' } }
    },
    async postStatus() {
      return { data: { id: 'posted-status-69090' } }
    },
    async getMedia(id: string) {
      return { data: { id, description: 'server description' } }
    },
    async updateMedia() {
      return { data: {} }
    },
    uploadMedia(file: File) {
      const call: Record<string, unknown> = { file }
      uploads.push(call)
      if (uploads.length === 1) {
        call.promise = new Promise((resolve, reject) => {
          call.resolve = resolve
          call.reject = reject
        })
        return call.promise
      }
      return new Promise(resolve =>
        setTimeout(
          () =>
            resolve({
              data: {
                id: `compose-resume-media-${uploads.length}`,
                type: 'image',
                url: 'https://media.example/resume',
                preview_url: 'https://media.example/resume.png',
                description: 'COMPOSE_RESUMED_MEDIA'
              }
            }),
          30
        )
      )
    }
  }
  return { client, uploads }
}

const mock = createMockClient()
;(globalThis as unknown as { __COMPOSE_UI__?: unknown }).__COMPOSE_UI__ = mock

function ComposeHarness() {
  const [reply, setReply] = useState<typeof replyB | null>(null)
  return (
    <div data-testid="compose-harness">
      <button type="button" data-testid="compose-switch-a" onClick={() => setReply(null)}>
        Draft A
      </button>
      <button type="button" data-testid="compose-switch-b" onClick={() => setReply(replyB)}>
        Draft B
      </button>
      <Compose client={mock.client as never} account={account as never} in_reply_to={reply ?? undefined} />
    </div>
  )
}

const rootElement = document.getElementById('root')
if (rootElement) {
  createRoot(rootElement).render(<ComposeHarness />)
}
