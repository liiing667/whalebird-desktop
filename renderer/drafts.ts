import { composeDraftScopeKey, db, WindowDraftRow } from '@/db'
import { getWindowId, notifyDraftSummary } from '@/window-identity'

export type ComposeDraft = {
  body: string
  spoiler: string
  spoilerEnabled: boolean
  visibility: 'public' | 'unlisted' | 'private' | 'direct' | 'local'
}

export const emptyComposeDraft: ComposeDraft = {
  body: '',
  spoiler: '',
  spoilerEnabled: false,
  visibility: 'public'
}

export const getComposeDraftScopeKey = (accountId?: number | null, replyTargetId?: string | null): string => {
  return composeDraftScopeKey(accountId, replyTargetId)
}

export const loadComposeDraft = async (accountId?: number | null, replyTargetId?: string | null): Promise<WindowDraftRow | null> => {
  const windowId = getWindowId()
  const scopeKey = getComposeDraftScopeKey(accountId, replyTargetId)
  const draft = await db.windowDrafts.get([windowId, scopeKey])
  if (draft) {
    // The main process keeps draft summaries only in memory so the Window
    // menu can show them. Announce the restored row as soon as a renderer
    // window mounts, instead of waiting for the next user edit.
    notifyDraftSummary(draft.body, draft.body.length, draft.updatedAt)
  }
  return draft ?? null
}

export const saveComposeDraft = async (
  accountId: number | null,
  replyTargetId: string | null,
  draft: ComposeDraft
): Promise<WindowDraftRow> => {
  const windowId = getWindowId()
  const scopeKey = getComposeDraftScopeKey(accountId, replyTargetId)
  const updatedAt = Date.now()
  const row: WindowDraftRow = {
    windowId,
    scopeKey,
    body: draft.body,
    spoiler: draft.spoiler,
    spoilerEnabled: draft.spoilerEnabled,
    visibility: draft.visibility,
    updatedAt
  }
  await db.windowDrafts.put(row)
  notifyDraftSummary(draft.body, draft.body.length, updatedAt)
  return row
}

export const clearComposeDraft = async (accountId?: number | null, replyTargetId?: string | null): Promise<void> => {
  const windowId = getWindowId()
  const scopeKey = getComposeDraftScopeKey(accountId, replyTargetId)
  await db.windowDrafts.delete([windowId, scopeKey])
  notifyDraftSummary('', 0, Date.now())
}

export const listWindowDrafts = async (windowId?: string): Promise<Array<WindowDraftRow>> => {
  const effectiveWindowId = windowId ?? getWindowId()
  return db.windowDrafts.where('windowId').equals(effectiveWindowId).toArray()
}

export const listAllWindowDrafts = async (): Promise<Array<WindowDraftRow>> => {
  return db.windowDrafts.toArray()
}
