/**
 * Account/draft ownership for desktop media uploads.
 *
 * The upload manager is intentionally platform-agnostic. The renderer supplies
 * a metadata store (localStorage/Dexie/JSON file in acceptance harnesses) and
 * an artifact store (Electron filesystem, IndexedDB or an in-memory test
 * double). Every task carries both `account_id` and `draft_id`; completion
 * callbacks are accepted only while the same run is still current and the task
 * has not been cancelled or deleted.
 */

export const MEDIA_OWNERSHIP_STORE_KEY = 'whalebird:media-draft-ownership:v1'
export const MEDIA_OWNERSHIP_VERSION = 1 as const

export type MediaTaskState = 'queued' | 'uploading' | 'cancelled' | 'completed' | 'failed'
export type MediaPanelState = 'uploading' | 'cancelled' | 'failed' | 'uploaded'

export type DraftRef = {
  draft_id: string
  account_id: string
  in_reply_to_id?: string | null
}

export type MediaAttachmentReference = {
  id: string
  type?: string
  url?: string
  preview_url?: string
  description?: string
}

export type MediaUploadTask = {
  task_id: string
  account_id: string
  draft_id: string
  in_reply_to_id: string | null
  file_name: string
  file_type: string
  file_size: number
  artifact_key: string
  state: MediaTaskState
  progress: number
  uploaded_bytes: number
  total_bytes: number
  resumable: boolean
  resume_token: string | null
  run_id: string
  media: MediaAttachmentReference | null
  error: string | null
  cancel_requested: boolean
  late_result_ignored: boolean
  created_at: number
  updated_at: number
  cancelled_at: number | null
  completed_at: number | null
}

export type DraftOwnershipRecord = {
  draft_id: string
  account_id: string
  in_reply_to_id: string | null
  task_ids: string[]
  media_ids: string[]
  created_at: number
  updated_at: number
}

export type MediaOwnershipSnapshot = {
  version: typeof MEDIA_OWNERSHIP_VERSION
  tasks: Record<string, MediaUploadTask>
  drafts: Record<string, DraftOwnershipRecord>
}

export type MediaOwnershipStore = {
  load(): Promise<MediaOwnershipSnapshot> | MediaOwnershipSnapshot
  save(snapshot: MediaOwnershipSnapshot): Promise<void> | void
}

export type ArtifactPutResult = {
  size: number
  location?: string
}

export type MediaArtifactStore = {
  put(
    key: string,
    data: Uint8Array | ArrayBuffer | Blob | File,
    meta?: { file_name?: string; file_type?: string }
  ): Promise<ArtifactPutResult>
  read?(key: string): Promise<Uint8Array | ArrayBuffer | Blob | null>
  delete(key: string): Promise<void>
  deletePrefix?(prefix: string): Promise<void>
  exists?(key: string): Promise<boolean>
}

export type UploadProgressEvent = {
  loaded: number
  total: number
}

export type MediaUploadDriverRequest = {
  task: MediaUploadTask
  signal: AbortSignal
  onProgress: (event: UploadProgressEvent) => void
}

export type MediaUploadDriver = {
  upload(request: MediaUploadDriverRequest): Promise<MediaAttachmentReference>
}

export type StartMediaUploadInput = {
  draft: DraftRef
  file: {
    name: string
    type: string
    size: number
    lastModified?: number
    data?: Uint8Array | ArrayBuffer | Blob | File
  }
  driver: MediaUploadDriver
  task_id?: string
  artifact_key?: string
}

export type DeleteDraftOwnershipResult = {
  draft_id: string
  account_id: string
  removed_task_ids: string[]
  released_media_ids: string[]
  deleted_artifact_keys: string[]
  deleted_artifact_prefixes: string[]
  bytes_freed: number
  artifact_errors: string[]
}

export type MediaPanelItem = {
  key: string
  task_id?: string
  media_id?: string
  name: string
  description?: string
  preview_url?: string
  state: MediaPanelState
  progress: number
  account_id: string
  draft_id: string
  can_cancel: boolean
  can_resume: boolean
  can_edit: boolean
}

export class MediaOwnershipError extends Error {
  code: string

  constructor(message: string, code = 'MEDIA_OWNERSHIP_ERROR') {
    super(message)
    this.name = 'MediaOwnershipError'
    this.code = code
  }
}

export function createMediaTaskId(): string {
  const random =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replaceAll('-', '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
  return `media-task-${Date.now().toString(36)}-${random.slice(0, 16)}`
}

function createRunId(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function emptyOwnershipSnapshot(): MediaOwnershipSnapshot {
  return { version: MEDIA_OWNERSHIP_VERSION, tasks: {}, drafts: {} }
}

function cloneSnapshot(snapshot: MediaOwnershipSnapshot): MediaOwnershipSnapshot {
  return JSON.parse(JSON.stringify(snapshot)) as MediaOwnershipSnapshot
}

export function safeArtifactSegment(value: string | number | null | undefined): string {
  const cleaned = String(value ?? 'unknown')
    .normalize('NFKC')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120)
  return cleaned.length > 0 ? cleaned : 'media'
}

export function mediaArtifactKey(accountId: string | number, draftId: string, taskId: string, fileName: string): string {
  return [
    safeArtifactSegment(accountId),
    safeArtifactSegment(draftId),
    'tasks',
    safeArtifactSegment(taskId),
    safeArtifactSegment(fileName)
  ].join('/')
}

export function draftOwnershipPrefix(accountId: string | number, draftId: string): string {
  return [safeArtifactSegment(accountId), safeArtifactSegment(draftId)].join('/')
}

export function isSameDraftOwner(task: Pick<MediaUploadTask, 'account_id' | 'draft_id'>, draft: DraftRef): boolean {
  return task.account_id === String(draft.account_id) && task.draft_id === draft.draft_id
}

export function selectDraftTasks(snapshot: MediaOwnershipSnapshot, draft: DraftRef): MediaUploadTask[] {
  return Object.values(snapshot.tasks)
    .filter(task => isSameDraftOwner(task, draft))
    .sort((a, b) => a.created_at - b.created_at || a.task_id.localeCompare(b.task_id))
}

export function taskToPanelItem(task: MediaUploadTask, previewUrl?: string): MediaPanelItem {
  const state: MediaPanelState =
    task.state === 'completed' ? 'uploaded' : task.state === 'failed' ? 'failed' : task.state === 'cancelled' ? 'cancelled' : 'uploading'
  return {
    key: task.task_id,
    task_id: task.task_id,
    media_id: task.media?.id || undefined,
    name: task.file_name,
    description: task.media?.description || task.file_name,
    preview_url: task.media?.preview_url || previewUrl,
    state,
    progress: task.progress,
    account_id: task.account_id,
    draft_id: task.draft_id,
    can_cancel: task.state === 'uploading' || task.state === 'queued',
    can_resume: task.state === 'cancelled' || task.state === 'failed',
    can_edit: task.state === 'completed' && Boolean(task.media?.id)
  }
}

export function buildMediaPanelItems(
  snapshot: MediaOwnershipSnapshot,
  draft: DraftRef,
  previewUrls?: Record<string, string>
): MediaPanelItem[] {
  return selectDraftTasks(snapshot, draft).map(task => taskToPanelItem(task, previewUrls?.[task.task_id]))
}

export class MemoryMediaOwnershipStore implements MediaOwnershipStore {
  private snapshot = emptyOwnershipSnapshot()

  async load(): Promise<MediaOwnershipSnapshot> {
    return cloneSnapshot(this.snapshot)
  }

  async save(snapshot: MediaOwnershipSnapshot): Promise<void> {
    this.snapshot = cloneSnapshot(snapshot)
  }
}

export class LocalStorageMediaOwnershipStore implements MediaOwnershipStore {
  private readonly storage: Storage | undefined
  private readonly key: string

  constructor(key: string = MEDIA_OWNERSHIP_STORE_KEY) {
    this.key = key
    this.storage = typeof localStorage === 'undefined' ? undefined : localStorage
  }

  async load(): Promise<MediaOwnershipSnapshot> {
    if (!this.storage) return emptyOwnershipSnapshot()
    const raw = this.storage.getItem(this.key)
    if (!raw) return emptyOwnershipSnapshot()
    try {
      const parsed = JSON.parse(raw) as Partial<MediaOwnershipSnapshot>
      return {
        version: MEDIA_OWNERSHIP_VERSION,
        tasks: parsed.tasks ?? {},
        drafts: parsed.drafts ?? {}
      }
    } catch (error) {
      console.error('Failed to parse media draft ownership store', error)
      return emptyOwnershipSnapshot()
    }
  }

  async save(snapshot: MediaOwnershipSnapshot): Promise<void> {
    this.storage?.setItem(this.key, JSON.stringify(snapshot))
  }
}

export class MemoryMediaArtifactStore implements MediaArtifactStore {
  private readonly files = new Map<string, Uint8Array>()

  async put(key: string, data: Uint8Array | ArrayBuffer | Blob | File): Promise<ArtifactPutResult> {
    const bytes = await toUint8Array(data)
    this.files.set(key, bytes)
    return { size: bytes.byteLength, location: key }
  }

  async read(key: string): Promise<Uint8Array | null> {
    return this.files.get(key) ?? null
  }

  async delete(key: string): Promise<void> {
    this.files.delete(key)
  }

  async deletePrefix(prefix: string): Promise<void> {
    for (const key of this.files.keys()) {
      if (key === prefix || key.startsWith(`${prefix}/`)) this.files.delete(key)
    }
  }

  async exists(key: string): Promise<boolean> {
    return this.files.has(key)
  }
}

type IpcLike = {
  invoke(channel: string, payload: unknown): Promise<unknown>
}

export class IpcMediaArtifactStore implements MediaArtifactStore {
  private readonly ipc: IpcLike | undefined

  constructor(ipc?: IpcLike) {
    this.ipc = ipc ?? ((globalThis as { ipc?: IpcLike }).ipc as IpcLike | undefined)
  }

  async put(key: string, data: Uint8Array | ArrayBuffer | Blob | File): Promise<ArtifactPutResult> {
    if (!this.ipc) throw new MediaOwnershipError('Electron media artifact IPC is unavailable', 'IPC_UNAVAILABLE')
    const buffer: ArrayBuffer =
      data instanceof Uint8Array
        ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
        : data instanceof ArrayBuffer
        ? data
        : await data.arrayBuffer()
    const result = (await this.ipc.invoke('media-artifact:put', { key, data: buffer })) as ArtifactPutResult | undefined
    const size = result?.size ?? buffer.byteLength
    return { size, location: result?.location ?? key }
  }

  async read(key: string): Promise<Uint8Array | null> {
    if (!this.ipc) return null
    const result = (await this.ipc.invoke('media-artifact:read', { key })) as { data?: Uint8Array | ArrayBuffer } | undefined
    if (!result?.data) return null
    return result.data instanceof Uint8Array ? result.data : new Uint8Array(result.data)
  }

  async delete(key: string): Promise<void> {
    await this.ipc?.invoke('media-artifact:delete', { key })
  }

  async deletePrefix(prefix: string): Promise<void> {
    await this.ipc?.invoke('media-artifact:delete-prefix', { prefix })
  }

  async exists(key: string): Promise<boolean> {
    if (!this.ipc) return false
    const result = (await this.ipc.invoke('media-artifact:exists', { key })) as { exists?: boolean } | undefined
    return Boolean(result?.exists)
  }
}

export function createDesktopMediaArtifactStore(): MediaArtifactStore {
  const ipc = (globalThis as { ipc?: IpcLike }).ipc
  return ipc ? new IpcMediaArtifactStore(ipc) : new MemoryMediaArtifactStore()
}

async function toUint8Array(data: Uint8Array | ArrayBuffer | Blob | File): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  const buffer = await data.arrayBuffer()
  return new Uint8Array(buffer)
}

type ActiveRun = {
  run_id: string
  controller: AbortController
}

export type MediaDraftOwnershipManagerOptions = {
  store?: MediaOwnershipStore
  artifacts?: MediaArtifactStore
  now?: () => number
}

type RunOutcome = { attached: true; media: MediaAttachmentReference } | { attached: false; reason: string; error?: unknown }

export class MediaDraftOwnershipManager {
  private readonly store: MediaOwnershipStore
  private readonly artifacts: MediaArtifactStore
  private readonly now: () => number
  private snapshot: MediaOwnershipSnapshot = emptyOwnershipSnapshot()
  private initialized = false
  private readonly listeners = new Set<() => void>()
  private readonly activeRuns = new Map<string, ActiveRun>()
  private saveChain: Promise<void> = Promise.resolve()

  constructor(options: MediaDraftOwnershipManagerOptions = {}) {
    this.store = options.store ?? new LocalStorageMediaOwnershipStore()
    this.artifacts = options.artifacts ?? createDesktopMediaArtifactStore()
    this.now = options.now ?? (() => Date.now())
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot(): MediaOwnershipSnapshot {
    return this.snapshot
  }

  getArtifactStore(): MediaArtifactStore {
    return this.artifacts
  }

  async init(): Promise<void> {
    if (this.initialized) return
    this.snapshot = await this.store.load()
    this.recoverInterruptedTasks()
    this.initialized = true
    await this.flushSave()
    this.emit()
  }

  private recoverInterruptedTasks(): void {
    let changed = false
    for (const task of Object.values(this.snapshot.tasks)) {
      if (task.state === 'queued' || task.state === 'uploading') {
        task.state = 'cancelled'
        task.cancel_requested = true
        task.resumable = true
        task.cancelled_at = task.cancelled_at ?? this.now()
        task.error = task.error ?? 'Upload was interrupted before completion'
        task.updated_at = this.now()
        changed = true
      }
    }
    if (changed) this.enqueueSave()
  }

  private emit(): void {
    this.listeners.forEach(listener => {
      try {
        listener()
      } catch (error) {
        console.error('Media ownership listener failed', error)
      }
    })
  }

  private enqueueSave(): Promise<void> {
    this.saveChain = this.saveChain
      .then(() => this.store.save(this.snapshot))
      .catch(error => {
        console.error('Failed to persist media draft ownership', error)
      })
    return this.saveChain
  }

  async flushSave(): Promise<void> {
    await this.saveChain
  }

  private mutate<T>(mutator: (snapshot: MediaOwnershipSnapshot) => T): T {
    const next = cloneSnapshot(this.snapshot)
    const result = mutator(next)
    this.snapshot = next
    this.emit()
    void this.enqueueSave()
    return result
  }

  private ensureDraftRecord(snapshot: MediaOwnershipSnapshot, draft: DraftRef): DraftOwnershipRecord {
    let record = snapshot.drafts[draft.draft_id]
    if (record && record.account_id !== String(draft.account_id)) {
      throw new MediaOwnershipError(
        `Draft ${draft.draft_id} belongs to account ${record.account_id}, not ${draft.account_id}`,
        'DRAFT_ACCOUNT_MISMATCH'
      )
    }
    if (!record) {
      record = {
        draft_id: draft.draft_id,
        account_id: String(draft.account_id),
        in_reply_to_id: draft.in_reply_to_id ?? null,
        task_ids: [],
        media_ids: [],
        created_at: this.now(),
        updated_at: this.now()
      }
      snapshot.drafts[draft.draft_id] = record
    }
    if (draft.in_reply_to_id !== undefined && record.in_reply_to_id !== (draft.in_reply_to_id ?? null)) {
      throw new MediaOwnershipError('Draft id is bound to a different reply target', 'DRAFT_SCOPE_MISMATCH')
    }
    return record
  }

  async ensureDraft(draft: DraftRef): Promise<DraftOwnershipRecord> {
    await this.init()
    return this.mutate(snapshot => this.ensureDraftRecord(snapshot, draft))
  }

  private requireOwnedTask(taskId: string, draft: DraftRef): MediaUploadTask {
    const task = this.snapshot.tasks[taskId]
    if (!task) throw new MediaOwnershipError(`Unknown media upload task ${taskId}`, 'TASK_NOT_FOUND')
    if (!isSameDraftOwner(task, draft)) {
      throw new MediaOwnershipError(
        `Media task ${taskId} is owned by ${task.account_id}/${task.draft_id}, not ${draft.account_id}/${draft.draft_id}`,
        'TASK_OWNERSHIP_MISMATCH'
      )
    }
    return task
  }

  async startUpload(input: StartMediaUploadInput): Promise<MediaUploadTask> {
    await this.init()
    const draft = input.draft
    const taskId = input.task_id ?? createMediaTaskId()
    const artifactKey = input.artifact_key ?? mediaArtifactKey(draft.account_id, draft.draft_id, taskId, input.file.name)

    if (input.file.data) {
      await this.artifacts.put(artifactKey, input.file.data, {
        file_name: input.file.name,
        file_type: input.file.type
      })
    }

    const timestamp = this.now()
    const task: MediaUploadTask = {
      task_id: taskId,
      account_id: String(draft.account_id),
      draft_id: draft.draft_id,
      in_reply_to_id: draft.in_reply_to_id ?? null,
      file_name: input.file.name,
      file_type: input.file.type,
      file_size: input.file.size,
      artifact_key: artifactKey,
      state: 'uploading',
      progress: 0,
      uploaded_bytes: 0,
      total_bytes: input.file.size,
      resumable: false,
      resume_token: null,
      run_id: createRunId(),
      media: null,
      error: null,
      cancel_requested: false,
      late_result_ignored: false,
      created_at: timestamp,
      updated_at: timestamp,
      cancelled_at: null,
      completed_at: null
    }

    this.mutate(snapshot => {
      snapshot.tasks[taskId] = task
      const record = this.ensureDraftRecord(snapshot, draft)
      if (!record.task_ids.includes(taskId)) record.task_ids.push(taskId)
      record.updated_at = timestamp
    })
    await this.flushSave()

    const controller = new AbortController()
    this.activeRuns.set(taskId, { run_id: task.run_id, controller })
    void this.runUpload(taskId, input.driver, task.run_id)
    return this.snapshot.tasks[taskId]
  }

  private updateProgress(taskId: string, runId: string, loaded: number, total: number): void {
    this.mutate(snapshot => {
      const task = snapshot.tasks[taskId]
      if (!task || task.run_id !== runId || task.state !== 'uploading' || task.cancel_requested) return
      task.uploaded_bytes = Math.max(0, Math.min(loaded, total > 0 ? total : task.total_bytes || loaded))
      task.total_bytes = total > 0 ? total : task.total_bytes
      task.progress = task.total_bytes > 0 ? Math.min(1, task.uploaded_bytes / task.total_bytes) : 0
      task.updated_at = this.now()
    })
  }

  private async runUpload(taskId: string, driver: MediaUploadDriver, runId: string): Promise<RunOutcome> {
    const activeRun = this.activeRuns.get(taskId)
    const signal = activeRun?.controller.signal ?? new AbortController().signal
    try {
      const media = await driver.upload({
        task: this.snapshot.tasks[taskId] ?? ({} as MediaUploadTask),
        signal,
        onProgress: event => this.updateProgress(taskId, runId, event.loaded, event.total)
      })

      const current = this.snapshot.tasks[taskId]
      if (!current || current.run_id !== runId || current.state !== 'uploading' || current.cancel_requested || signal.aborted) {
        this.mutate(snapshot => {
          const task = snapshot.tasks[taskId]
          if (!task || task.run_id !== runId) return
          task.late_result_ignored = true
          if (task.state === 'uploading') {
            task.state = 'cancelled'
            task.cancel_requested = true
            task.resumable = true
            task.cancelled_at = task.cancelled_at ?? this.now()
          }
          task.updated_at = this.now()
        })
        await this.flushSave()
        return { attached: false, reason: 'ownership-generation-or-cancellation' }
      }

      const completedAt = this.now()
      this.mutate(snapshot => {
        const task = snapshot.tasks[taskId]
        if (!task) return
        task.state = 'completed'
        task.progress = 1
        task.uploaded_bytes = task.total_bytes || task.uploaded_bytes
        task.media = media
        task.completed_at = completedAt
        task.updated_at = completedAt
        const record = snapshot.drafts[task.draft_id]
        if (record && record.account_id === task.account_id && media.id && !record.media_ids.includes(media.id)) {
          record.media_ids.push(media.id)
        }
        if (record) record.updated_at = completedAt
      })
      await this.flushSave()
      return { attached: true, media }
    } catch (error) {
      const current = this.snapshot.tasks[taskId]
      const aborted = signal.aborted || Boolean(current?.cancel_requested)
      this.mutate(snapshot => {
        const task = snapshot.tasks[taskId]
        if (!task || task.run_id !== runId) return
        task.error = error instanceof Error ? error.message : String(error)
        task.updated_at = this.now()
        if (aborted) {
          task.state = 'cancelled'
          task.cancel_requested = true
          task.resumable = true
          task.cancelled_at = task.cancelled_at ?? this.now()
        } else {
          task.state = 'failed'
          task.resumable = true
        }
      })
      await this.flushSave()
      return { attached: false, reason: aborted ? 'cancelled' : 'upload-failed', error }
    } finally {
      if (this.activeRuns.get(taskId)?.run_id === runId) {
        this.activeRuns.delete(taskId)
      }
    }
  }

  async cancelTask(taskId: string, draft: DraftRef): Promise<MediaUploadTask> {
    await this.init()
    this.requireOwnedTask(taskId, draft)
    const timestamp = this.now()
    this.mutate(snapshot => {
      const task = snapshot.tasks[taskId]
      if (!task) return
      if (task.state === 'completed') return
      task.state = 'cancelled'
      task.cancel_requested = true
      task.resumable = true
      task.cancelled_at = task.cancelled_at ?? timestamp
      task.updated_at = timestamp
    })
    this.activeRuns.get(taskId)?.controller.abort()
    await this.flushSave()
    return this.snapshot.tasks[taskId]
  }

  async resumeTask(taskId: string, draft: DraftRef, driver: MediaUploadDriver): Promise<MediaUploadTask> {
    await this.init()
    const task = this.requireOwnedTask(taskId, draft)
    if (task.state === 'completed' && task.media?.id) return task
    if (task.state !== 'cancelled' && task.state !== 'failed') {
      throw new MediaOwnershipError(`Task ${taskId} is not resumable from state ${task.state}`, 'TASK_NOT_RESUMABLE')
    }

    const runId = createRunId()
    const timestamp = this.now()
    this.mutate(snapshot => {
      const current = snapshot.tasks[taskId]
      if (!current) return
      current.run_id = runId
      current.state = 'uploading'
      current.cancel_requested = false
      current.late_result_ignored = false
      current.error = null
      current.updated_at = timestamp
      this.ensureDraftRecord(snapshot, draft)
    })
    await this.flushSave()

    const controller = new AbortController()
    this.activeRuns.set(taskId, { run_id: runId, controller })
    void this.runUpload(taskId, driver, runId)
    return this.snapshot.tasks[taskId]
  }

  async readTaskArtifact(taskId: string, draft: DraftRef): Promise<Uint8Array | ArrayBuffer | Blob | null> {
    await this.init()
    const task = this.requireOwnedTask(taskId, draft)
    if (!this.artifacts.read) return null
    return this.artifacts.read(task.artifact_key)
  }

  async removeTask(taskId: string, draft: DraftRef): Promise<void> {
    await this.init()
    const task = this.requireOwnedTask(taskId, draft)
    this.activeRuns.get(taskId)?.controller.abort()
    try {
      await this.artifacts.delete(task.artifact_key)
    } catch (error) {
      console.error('Failed to delete media artifact', error)
    }
    this.mutate(snapshot => {
      delete snapshot.tasks[taskId]
      const record = snapshot.drafts[draft.draft_id]
      if (record) record.task_ids = record.task_ids.filter(id => id !== taskId)
    })
    await this.flushSave()
  }

  async syncPublishedMedia(draft: DraftRef, mediaIds: string[]): Promise<void> {
    await this.init()
    const ids = Array.from(new Set(mediaIds.map(id => String(id).trim()).filter(Boolean)))
    this.mutate(snapshot => {
      const record = this.ensureDraftRecord(snapshot, draft)
      record.media_ids = ids
      record.updated_at = this.now()
    })
    await this.flushSave()
  }

  async deleteDraft(draft: DraftRef, options: { deleteArtifacts?: boolean } = {}): Promise<DeleteDraftOwnershipResult> {
    await this.init()
    const deleteArtifacts = options.deleteArtifacts ?? true
    const record = this.snapshot.drafts[draft.draft_id]
    if (record && record.account_id !== String(draft.account_id)) {
      throw new MediaOwnershipError(
        `Draft ${draft.draft_id} belongs to account ${record.account_id}, not ${draft.account_id}`,
        'DRAFT_ACCOUNT_MISMATCH'
      )
    }

    const taskIds = new Set<string>(record?.task_ids ?? [])
    for (const task of Object.values(this.snapshot.tasks)) {
      if (task.draft_id === draft.draft_id && task.account_id === String(draft.account_id)) taskIds.add(task.task_id)
    }
    const releasedMediaIds = Array.from(new Set(record?.media_ids ?? []))
    const deletedArtifactKeys: string[] = []
    const deletedPrefixes: string[] = []
    const artifactErrors: string[] = []
    let bytesFreed = 0

    for (const taskId of taskIds) {
      const task = this.snapshot.tasks[taskId]
      if (!task) continue
      this.activeRuns.get(taskId)?.controller.abort()
      bytesFreed += task.file_size
      if (!deleteArtifacts) continue
      try {
        await this.artifacts.delete(task.artifact_key)
        deletedArtifactKeys.push(task.artifact_key)
      } catch (error) {
        artifactErrors.push(`${task.artifact_key}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    if (deleteArtifacts && this.artifacts.deletePrefix) {
      const prefix = draftOwnershipPrefix(draft.account_id, draft.draft_id)
      try {
        await this.artifacts.deletePrefix(prefix)
        deletedPrefixes.push(prefix)
      } catch (error) {
        artifactErrors.push(`${prefix}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    this.mutate(snapshot => {
      for (const taskId of taskIds) delete snapshot.tasks[taskId]
      delete snapshot.drafts[draft.draft_id]
    })
    await this.flushSave()

    return {
      draft_id: draft.draft_id,
      account_id: String(draft.account_id),
      removed_task_ids: Array.from(taskIds),
      released_media_ids: releasedMediaIds,
      deleted_artifact_keys: deletedArtifactKeys,
      deleted_artifact_prefixes: deletedPrefixes,
      bytes_freed: bytesFreed,
      artifact_errors: artifactErrors
    }
  }
}

let defaultManager: MediaDraftOwnershipManager | null = null

export function getMediaDraftOwnershipManager(): MediaDraftOwnershipManager {
  if (!defaultManager) {
    defaultManager = new MediaDraftOwnershipManager()
  }
  return defaultManager
}
