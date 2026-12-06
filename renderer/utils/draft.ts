import type { Entity } from 'megalodon'

export type Visibility = 'public' | 'unlisted' | 'private' | 'direct' | 'local'

export type ComposePoll = {
  options: Array<string>
  expires_in: number
  multiple: boolean
}

export type UploadStatus = 'uploading' | 'uploaded' | 'failed'

/**
 * Attachments are kept as a reference to an already uploaded media object.
 * The media id is the stable reference which can be used again after the
 * application is restarted, while description is stored locally as well so a
 * draft can be restored even when the server does not return it immediately.
 */
export type FailedAttachment = {
  id: ''
  type: 'image' | 'video'
  url: ''
  preview_url: string
  description: string
  upload_status: 'failed'
  upload_error?: string
}

export type ComposeAttachment = (Entity.Attachment | Entity.AsyncAttachment | FailedAttachment) & {
  upload_status?: UploadStatus
  upload_error?: string
  local_id?: string
}

export type ComposeDraft = {
  account_id: string
  account_domain?: string
  in_reply_to_id: string | null
  media_ids: Array<string>
  body: string
  visibility: Visibility
  cw: boolean
  spoiler: string
  attachments: Array<ComposeAttachment>
  poll: ComposePoll | null
  sensitive: boolean
  updated_at: number
}

export type DraftInput = Omit<ComposeDraft, 'updated_at' | 'media_ids'>

const DRAFT_PREFIX = 'whalebird:draft'

/**
 * A draft belongs to one account and one reply target. Media ids are part of
 * the draft payload, rather than part of the identity, because attachments can
 * be added and removed while editing the same draft.
 */
export const draftStorageKey = (accountId: string | number | null | undefined, inReplyToId: string | null | undefined) => {
  if (accountId === null || accountId === undefined || `${accountId}`.length === 0) {
    return null
  }
  return `${DRAFT_PREFIX}:${accountId}:${inReplyToId === null || inReplyToId === undefined ? 'new' : inReplyToId}`
}

const storage = () => {
  if (typeof localStorage === 'undefined') return null
  return localStorage
}

export const isUploadFailed = (attachment: ComposeAttachment) => attachment.upload_status === 'failed'

export const isUploadPending = (attachment: ComposeAttachment) => attachment.upload_status === 'uploading'

export const isUploaded = (attachment: ComposeAttachment): attachment is ComposeAttachment & { id: string } =>
  !isUploadFailed(attachment) && !isUploadPending(attachment) && typeof attachment.id === 'string' && attachment.id.length > 0

export const hasUploadFailure = (attachments: Array<ComposeAttachment>) => attachments.some(isUploadFailed)

export const hasPendingUpload = (attachments: Array<ComposeAttachment>) => attachments.some(isUploadPending)

export const mediaIds = (attachments: Array<ComposeAttachment>): Array<string> =>
  attachments.filter(isUploaded).map(attachment => attachment.id)

export const isEmptyDraft = (draft: DraftInput) =>
  draft.body.length === 0 &&
  draft.spoiler.length === 0 &&
  draft.attachments.length === 0 &&
  draft.poll === null &&
  !draft.sensitive &&
  !draft.cw

export const canPublish = (sns: string, body: string, attachments: Array<ComposeAttachment>, loading = false) => {
  if (loading) return false
  if (hasUploadFailure(attachments) || hasPendingUpload(attachments)) return false
  if (sns === 'pixelfed') return attachments.filter(isUploaded).length > 0
  return body.trim().length > 0
}

export const loadDraft = (accountId: string | number | null | undefined, inReplyToId: string | null | undefined): ComposeDraft | null => {
  const key = draftStorageKey(accountId, inReplyToId)
  const s = storage()
  if (!key || !s) return null
  try {
    const raw = s.getItem(key)
    if (!raw) return null
    const draft = JSON.parse(raw) as ComposeDraft
    // Be defensive: old or manually edited values must not break the editor.
    return {
      ...draft,
      account_id: `${draft.account_id ?? accountId}`,
      in_reply_to_id: draft.in_reply_to_id ?? (inReplyToId === null || inReplyToId === undefined ? null : inReplyToId),
      media_ids: Array.isArray(draft.media_ids) ? draft.media_ids : mediaIds(draft.attachments ?? []),
      body: typeof draft.body === 'string' ? draft.body : '',
      attachments: Array.isArray(draft.attachments)
        ? draft.attachments.map(attachment =>
            attachment.upload_status === 'uploading'
              ? { ...attachment, upload_status: 'failed' as const, upload_error: attachment.upload_error ?? 'upload interrupted' }
              : attachment
          )
        : [],
      poll: draft.poll ?? null,
      sensitive: Boolean(draft.sensitive),
      cw: Boolean(draft.cw),
      spoiler: typeof draft.spoiler === 'string' ? draft.spoiler : '',
      visibility: draft.visibility ?? 'public',
      updated_at: typeof draft.updated_at === 'number' ? draft.updated_at : Date.now()
    }
  } catch (err) {
    console.error('Failed to load draft', err)
    return null
  }
}

export const saveDraft = (input: DraftInput) => {
  const key = draftStorageKey(input.account_id, input.in_reply_to_id)
  const s = storage()
  if (!key || !s) return
  try {
    if (isEmptyDraft(input)) {
      s.removeItem(key)
      return
    }
    const draft: ComposeDraft = {
      ...input,
      media_ids: mediaIds(input.attachments),
      updated_at: Date.now()
    }
    s.setItem(key, JSON.stringify(draft))
  } catch (err) {
    console.error('Failed to save draft', err)
  }
}

export const deleteDraft = (accountId: string | number | null | undefined, inReplyToId: string | null | undefined) => {
  const key = draftStorageKey(accountId, inReplyToId)
  const s = storage()
  if (!key || !s) return
  try {
    s.removeItem(key)
  } catch (err) {
    console.error('Failed to delete draft', err)
  }
}
