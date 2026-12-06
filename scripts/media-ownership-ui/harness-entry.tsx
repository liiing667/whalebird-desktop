import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import MediaAttachmentPanel from '../../renderer/components/compose/MediaAttachmentPanel'
import {
  buildMediaPanelItems,
  MediaDraftOwnershipManager,
  MemoryMediaArtifactStore,
  MemoryMediaOwnershipStore,
  type MediaUploadDriver
} from '../../renderer/utils/mediaDraftOwnership'

const draftA = { draft_id: 'ui-draft-alpha', account_id: '1', in_reply_to_id: null }
const draftB = { draft_id: 'ui-draft-beta-reply', account_id: '1', in_reply_to_id: 'status-77' }

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

class UiLateUploadDriver implements MediaUploadDriver {
  calls: Array<Record<string, unknown>> = []

  async upload(request: Parameters<MediaUploadDriver['upload']>[0]) {
    const { task, onProgress } = request
    this.calls.push({ task_id: task.task_id, draft_id: task.draft_id, account_id: task.account_id })
    onProgress({ loaded: 200, total: 1000 })
    await wait(20)
    onProgress({ loaded: 450, total: 1000 })
    await wait(180)
    return {
      id: 'ui-late-media-A',
      type: 'image',
      preview_url: 'https://example.invalid/ui-late.png',
      description: 'UI_LATE_RESULT_MUST_NOT_ATTACH'
    }
  }
}

class UiResumeDriver implements MediaUploadDriver {
  async upload(request: Parameters<MediaUploadDriver['upload']>[0]) {
    const { task, onProgress } = request
    onProgress({ loaded: task.uploaded_bytes || 450, total: task.total_bytes || 1000 })
    await wait(20)
    onProgress({ loaded: task.total_bytes || 1000, total: task.total_bytes || 1000 })
    return {
      id: 'ui-resume-media-A',
      type: 'image',
      preview_url: 'https://example.invalid/ui-resume.png',
      description: 'UI_RESUMED_OWNED_BY_A'
    }
  }
}

const ownershipStore = new MemoryMediaOwnershipStore()
const artifactStore = new MemoryMediaArtifactStore()
const manager = new MediaDraftOwnershipManager({ store: ownershipStore, artifacts: artifactStore })
let lateDriver = new UiLateUploadDriver()

function Harness() {
  const [snapshot, setSnapshot] = useState(manager.getSnapshot())
  const [currentDraft, setCurrentDraft] = useState(draftA)

  useEffect(() => manager.subscribe(() => setSnapshot(manager.getSnapshot())), [])

  const items = buildMediaPanelItems(snapshot, currentDraft)

  const startUploadA = async () => {
    lateDriver = new UiLateUploadDriver()
    await manager.startUpload({
      draft: draftA,
      file: { name: 'ui-media-ownership-a.png', type: 'image/png', size: 1000, data: new Uint8Array(1000).fill(7) },
      driver: lateDriver
    })
  }

  const resumeCurrent = async (item: { task_id?: string }) => {
    if (!item.task_id) return
    await manager.resumeTask(item.task_id, currentDraft, new UiResumeDriver())
  }

  const deleteDraftA = async () => {
    await manager.deleteDraft(draftA)
  }

  return (
    <div data-testid="media-ownership-ui-harness">
      <div className="controls">
        <button type="button" data-testid="start-upload-a" onClick={() => void startUploadA()}>
          start A upload
        </button>
        <button type="button" data-testid="switch-to-a" onClick={() => setCurrentDraft(draftA)}>
          switch A
        </button>
        <button type="button" data-testid="switch-to-b" onClick={() => setCurrentDraft(draftB)}>
          switch B
        </button>
        <button type="button" data-testid="delete-draft-a" onClick={() => void deleteDraftA()}>
          delete A
        </button>
      </div>
      <div data-testid="current-draft">{currentDraft.draft_id}</div>
      <div data-testid="current-account">{currentDraft.account_id}</div>
      <div data-testid="panel-zone">
        <MediaAttachmentPanel
          items={items}
          onCancel={item => void manager.cancelTask(item.task_id as string, currentDraft)}
          onResume={item => void resumeCurrent(item)}
          onRetry={item => void resumeCurrent(item)}
          onRemove={() => undefined}
          onEdit={() => undefined}
        />
        {items.length === 0 && <div data-testid="panel-empty">PANEL_EMPTY</div>}
      </div>
      <pre data-testid="ownership-snapshot">{JSON.stringify(snapshot, null, 2)}</pre>
    </div>
  )
}

const rootElement = document.getElementById('root')
if (rootElement) {
  createRoot(rootElement).render(<Harness />)
}

;(globalThis as unknown as { __MEDIA_UI_FLOW__?: unknown }).__MEDIA_UI_FLOW__ = {
  manager,
  draftA,
  draftB,
  getLateDriver: () => lateDriver
}
