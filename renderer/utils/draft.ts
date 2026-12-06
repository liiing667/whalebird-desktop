import type { Entity } from 'megalodon'
import type { MediaTaskState } from './mediaDraftOwnership'

export type Visibility = 'public' | 'unlisted' | 'private' | 'direct' | 'local'

export type ComposePoll = {
  options: Array<string>
  expires_in: number
  multiple: boolean
}

export type ComposeUploadStatus = MediaTaskState | 'uploaded'

export type LocalComposeAttachment = {
  id: ''
  type: 'image' | 'video' | string
  url: ''
  preview_url: string
  description: string
  local_id?: string
  task_id?: string
  upload_status?: ComposeUploadStatus
  upload_error?: string
  progress?: number
}

export type ComposeAttachment =
  | (
      | Entity.Attachment
      | (Entity.AsyncAttachment & {
          task_id?: string
          local_id?: string
          upload_status?: ComposeUploadStatus
          upload_error?: string
          progress?: number
        })
    )
  | LocalComposeAttachment

export type ComposeDraft = {
  draft_id: string
  account_id: string
  account_domain?: string
  in_reply_to_id: string | null
  body: string
  visibility: Visibility
  cw: boolean
  spoiler: string
  attachments: Array<ComposeAttachment>
  poll: ComposePoll | null
  sensitive: boolean
  updated_at: number
}

export type DraftInput = Omit<ComposeDraft, 'updated_at'>

const DRAFT_PREFIX = 'whalebird:draft:v2'

export function composeDraftId(accountId: string | number | null | undefined, inReplyToId: string | null | undefined): string {
  const account = accountId === null || accountId === undefined || `${accountId}`.length === 0 ? 'unknown' : `${accountId}`
  return `draft-${account}-${inReplyToId === null || inReplyToId === undefined ? 'new' : inReplyToId}`
}

export function draftStorageKey(draftId: string): string {
  return `${DRAFT_PREFIX}:${draftId}`
}

function getStorage(): Storage | null {
  if (typeof localStorage === 'undefined') return null
  return localStorage
}

export function isUploadFailed(attachment: ComposeAttachment): boolean {
  return attachment.upload_status === 'failed'
}

export function isUploadPending(attachment: ComposeAttachment): boolean {
  return attachment.upload_status === 'uploading' || attachment.upload_status === 'queued'
}

export function isUploadCanceled(attachment: ComposeAttachment): boolean {
  return attachment.upload_status === 'cancelled'
}

export function isUploaded(attachment: ComposeAttachment): attachment is ComposeAttachment & { id: string } {
  return (
    !isUploadFailed(attachment) &&
    !isUploadPending(attachment) &&
    !isUploadCanceled(attachment) &&
    typeof attachment.id === 'string' &&
    attachment.id.length > 0
  )
}

export function hasUploadFailure(attachments: Array<ComposeAttachment>): boolean {
  return attachments.some(isUploadFailed)
}

export function hasBlockingUpload(attachments: Array<ComposeAttachment>): boolean {
  return attachments.some(attachment => isUploadPending(attachment) || isUploadCanceled(attachment) || isUploadFailed(attachment))
}

export function mediaIds(attachments: Array<ComposeAttachment>): Array<string> {
  return attachments.filter(isUploaded).map(attachment => attachment.id)
}

export function isEmptyDraft(draft: DraftInput): boolean {
  return (
    draft.body.length === 0 &&
    draft.spoiler.length === 0 &&
    draft.attachments.length === 0 &&
    draft.poll === null &&
    !draft.sensitive &&
    !draft.cw
  )
}

export function canPublish(sns: string, body: string, attachments: Array<ComposeAttachment>, loading = false): boolean {
  if (loading) return false
  if (hasBlockingUpload(attachments)) return false
  if (sns === 'pixelfed') return attachments.filter(isUploaded).length > 0
  return body.trim().length > 0
}

export function loadDraft(draftId: string): ComposeDraft | null {
  const key = draftStorageKey(draftId)
  const storage = getStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    const draft = JSON.parse(raw) as Partial<ComposeDraft>
    return {
      draft_id: typeof draft.draft_id === 'string' ? draft.draft_id : draftId,
      account_id: typeof draft.account_id === 'string' ? draft.account_id : '',
      account_domain: draft.account_domain,
      in_reply_to_id: draft.in_reply_to_id ?? null,
      body: typeof draft.body === 'string' ? draft.body : '',
      visibility: draft.visibility ?? 'public',
      cw: Boolean(draft.cw),
      spoiler: typeof draft.spoiler === 'string' ? draft.spoiler : '',
      attachments: Array.isArray(draft.attachments) ? (draft.attachments as Array<ComposeAttachment>) : [],
      poll: draft.poll ?? null,
      sensitive: Boolean(draft.sensitive),
      updated_at: typeof draft.updated_at === 'number' ? draft.updated_at : Date.now()
    }
  } catch (error) {
    console.error('Failed to load compose draft', error)
    return null
  }
}

export function saveDraft(input: DraftInput): void {
  const storage = getStorage()
  if (!storage) return
  const key = draftStorageKey(input.draft_id)
  try {
    if (isEmptyDraft(input)) {
      storage.removeItem(key)
      return
    }
    const draft: ComposeDraft = { ...input, updated_at: Date.now() }
    storage.setItem(key, JSON.stringify(draft))
  } catch (error) {
    console.error('Failed to save compose draft', error)
  }
}

export function deleteDraftContent(draftId: string): void {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.removeItem(draftStorageKey(draftId))
  } catch (error) {
    console.error('Failed to delete compose draft content', error)
  }
}
