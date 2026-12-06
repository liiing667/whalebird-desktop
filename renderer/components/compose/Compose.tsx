import { ChangeEvent, Dispatch, SetStateAction, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import {
  FaEnvelope,
  FaFaceLaughBeam,
  FaGlobe,
  FaListCheck,
  FaLock,
  FaLockOpen,
  FaPaperPlane,
  FaPaperclip,
  FaXmark,
  FaUsers,
  FaTrash
} from 'react-icons/fa6'
import { Entity, MegalodonInterface } from 'megalodon'
import { useToast } from '@/provider/toast'
import Picker from '@emoji-mart/react'
import { data } from '@/utils/emojiData'
import EditMedia from './EditMedia'
import {
  Button,
  Checkbox,
  IconButton,
  Input,
  List,
  ListItem,
  Option,
  Popover,
  PopoverContent,
  PopoverHandler,
  Radio,
  Select,
  Switch,
  Textarea
} from '@material-tailwind/react'
import { Account } from '@/db'
import MediaAttachmentPanel from './MediaAttachmentPanel'
import {
  canPublish,
  composeDraftId,
  deleteDraftContent,
  loadDraft,
  saveDraft,
  type ComposeAttachment,
  type ComposePoll,
  type Visibility
} from '@/utils/draft'
import {
  createMediaTaskId,
  getMediaDraftOwnershipManager,
  type MediaAttachmentReference,
  type MediaOwnershipSnapshot,
  type MediaPanelItem,
  type MediaUploadTask,
  type MediaUploadDriver
} from '@/utils/mediaDraftOwnership'

type Props = {
  client: MegalodonInterface
  in_reply_to?: Entity.Status
  account: Account
}

type Poll = ComposePoll

const EMPTY_OWNERSHIP: MediaOwnershipSnapshot = { version: 1, tasks: {}, drafts: {} }

export default function Compose(props: Props) {
  const [body, setBody] = useState('')
  const [visibility, setVisibility] = useState<Visibility>('public')
  const [cw, setCW] = useState(false)
  const [spoiler, setSpoiler] = useState('')
  const [attachments, setAttachments] = useState<Array<ComposeAttachment>>([])
  const [poll, setPoll] = useState<Poll | null>(null)
  const [sensitive, setSensitive] = useState(false)
  const [loading, setLoading] = useState(false)
  const [editMedia, setEditMedia] = useState<ComposeAttachment | undefined>()
  const [maxCharacters, setMaxCharacters] = useState<number | null>(null)
  const [remaining, setRemaining] = useState<number | null>(null)
  const [popoverVisibility, setPopoverVisibility] = useState(false)
  const [popoverEmoji, setPopoverEmoji] = useState(false)
  const [hydratedDraftId, setHydratedDraftId] = useState<string | null>(null)
  const [ownershipSnapshot, setOwnershipSnapshot] = useState<MediaOwnershipSnapshot>(EMPTY_OWNERSHIP)

  const { formatMessage } = useIntl()
  const uploaderRef = useRef(null)
  const showToast = useToast()
  const textareaRef = useRef<HTMLDivElement>(null)
  const managerRef = useRef<ReturnType<typeof getMediaDraftOwnershipManager> | null>(null)
  if (managerRef.current === null) {
    managerRef.current = getMediaDraftOwnershipManager()
  }
  const manager = managerRef.current
  const fileByTaskRef = useRef(new Map<string, File>())
  const failedToastTasksRef = useRef(new Set<string>())
  const hydratedDraftIdRef = useRef<string | null>(null)
  hydratedDraftIdRef.current = hydratedDraftId

  const accountId = props.account.id ?? 0
  const accountIdText = `${accountId}`
  const replyToId = props.in_reply_to?.id ?? null
  const draftId = useMemo(() => composeDraftId(accountIdText, replyToId), [accountIdText, replyToId])
  const draftRef = useRef({
    draft_id: draftId,
    account_id: accountIdText,
    in_reply_to_id: replyToId
  })
  draftRef.current = { draft_id: draftId, account_id: accountIdText, in_reply_to_id: replyToId }

  const currentDraftInput = {
    draft_id: draftId,
    account_id: accountIdText,
    account_domain: props.account.domain,
    in_reply_to_id: replyToId,
    body,
    visibility,
    cw,
    spoiler,
    attachments,
    poll,
    sensitive
  }
  const draftStateRef = useRef(currentDraftInput)
  draftStateRef.current = currentDraftInput

  useEffect(() => {
    let active = true
    void manager.init().then(() => {
      if (active) setOwnershipSnapshot(manager.getSnapshot())
    })
    const unsubscribe = manager.subscribe(() => {
      if (active) setOwnershipSnapshot(manager.getSnapshot())
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [manager])

  const draftTasks = useMemo(
    () =>
      Object.values(ownershipSnapshot.tasks)
        .filter(task => task.draft_id === draftId && task.account_id === accountIdText)
        .sort((a, b) => a.created_at - b.created_at),
    [ownershipSnapshot, draftId, accountIdText]
  )

  useEffect(() => {
    if (!props.client) return
    const f = async () => {
      const instance = await props.client.getInstance()
      if (instance.data.configuration.statuses.max_characters) {
        setMaxCharacters(instance.data.configuration.statuses.max_characters)
      }
    }
    f()
  }, [props.client])

  useEffect(() => {
    if (!cw) {
      setSpoiler('')
    }
  }, [cw])

  const persistedDraftRef = useRef<typeof currentDraftInput | null>(null)

  useEffect(() => {
    let cancelled = false
    setHydratedDraftId(null)
    setEditMedia(undefined)
    setLoading(false)
    setBody('')
    setVisibility('public')
    setCW(false)
    setSpoiler('')
    setAttachments([])
    setPoll(null)
    setSensitive(false)
    failedToastTasksRef.current.clear()

    const saved = loadDraft(draftId)
    if (saved) {
      setBody(saved.body)
      setVisibility(saved.visibility)
      setCW(saved.cw)
      setSpoiler(saved.spoiler)
      setAttachments(saved.attachments)
      setPoll(saved.poll)
      setSensitive(saved.sensitive)
      setHydratedDraftId(draftId)
    } else if (props.in_reply_to) {
      setVisibility(props.in_reply_to.visibility)
      const f = async () => {
        try {
          const myself = await props.client.verifyAccountCredentials()
          if (cancelled) return
          const mentionAccounts = [props.in_reply_to!.account.acct, ...props.in_reply_to!.mentions.map(a => a.acct)]
            .filter((a, i, self) => self.indexOf(a) === i)
            .filter(a => a !== myself.data.username)
          setBody(`${mentionAccounts.map(m => `@${m}`).join(' ')} `)
        } catch (error) {
          console.error(error)
        }
      }
      void f()
      setHydratedDraftId(draftId)
    } else {
      setHydratedDraftId(draftId)
    }

    return () => {
      cancelled = true
      const latest = persistedDraftRef.current
      if (latest && latest.draft_id === draftId) {
        saveDraft(latest)
      }
    }
  }, [draftId, props.in_reply_to])

  useLayoutEffect(() => {
    if (hydratedDraftId !== draftId) return
    saveDraft(currentDraftInput)
    persistedDraftRef.current = currentDraftInput
  }, [draftId, hydratedDraftId, currentDraftInput, body, visibility, cw, spoiler, attachments, poll, sensitive])

  useEffect(() => {
    const flush = () => {
      const latest = persistedDraftRef.current
      if (latest && latest.draft_id === draftId) saveDraft(latest)
    }
    window.addEventListener('beforeunload', flush)
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('beforeunload', flush)
      window.removeEventListener('pagehide', flush)
    }
  }, [draftId])

  useEffect(() => {
    setAttachments(current => reconcileComposeAttachments(current, draftTasks))
  }, [draftTasks])

  useEffect(() => {
    draftTasks.forEach(task => {
      if (task.state === 'failed' && !failedToastTasksRef.current.has(task.task_id)) {
        failedToastTasksRef.current.add(task.task_id)
        showToast({ text: formatMessage({ id: 'alert.upload_error' }), type: 'failure' })
      }
    })
  }, [draftTasks, formatMessage, showToast])

  const panelItems = useMemo<Array<MediaPanelItem>>(() => {
    return attachments.map((attachment, index) => {
      const taskId = 'task_id' in attachment ? attachment.task_id : undefined
      const localId = 'local_id' in attachment ? attachment.local_id : undefined
      const uploadedId = typeof attachment.id === 'string' && attachment.id.length > 0 ? attachment.id : undefined
      const status = attachment.upload_status ?? (uploadedId ? 'uploaded' : 'uploading')
      return {
        key: taskId || localId || uploadedId || `attachment-${index}`,
        task_id: taskId,
        media_id: uploadedId,
        name: attachment.description || `media-${index + 1}`,
        description: attachment.description,
        preview_url: attachment.preview_url || undefined,
        state:
          status === 'uploading' || status === 'queued'
            ? 'uploading'
            : status === 'cancelled'
            ? 'cancelled'
            : status === 'failed'
            ? 'failed'
            : 'uploaded',
        progress: typeof attachment.progress === 'number' ? attachment.progress : 0,
        account_id: accountIdText,
        draft_id: draftId,
        can_cancel: status === 'uploading' || status === 'queued',
        can_resume: status === 'cancelled' || status === 'failed',
        can_edit: Boolean(uploadedId)
      }
    })
  }, [attachments, accountIdText, draftId])

  useEffect(() => {
    if (maxCharacters) {
      setRemaining(maxCharacters - body.length - spoiler.length)
    }
  }, [maxCharacters, body, spoiler])

  const post = async () => {
    if (!canPublish(props.account.sns, body, attachments, loading)) {
      if (attachments.some(attachment => attachment.upload_status === 'failed')) {
        showToast({ text: formatMessage({ id: 'alert.upload_error' }), type: 'failure' })
      }
      return
    }
    if (props.account.sns !== 'pixelfed' && body.length === 0) return
    if (props.account.sns === 'pixelfed' && attachments.length === 0) {
      showToast({ text: formatMessage({ id: 'alert.validation.attachment_required' }), type: 'failure' })
      return
    }
    let options = { visibility: visibility }
    if (props.in_reply_to) {
      options = Object.assign({}, options, {
        in_reply_to_id: props.in_reply_to.id
      })
    }
    if (cw) {
      options = Object.assign({}, options, {
        spoiler_text: spoiler
      })
    }
    if (attachments.length > 0) {
      options = Object.assign({}, options, {
        media_ids: attachments
          .filter(attachment => typeof attachment.id === 'string' && attachment.id.length > 0)
          .map(attachment => attachment.id)
      })
    }
    if (sensitive) {
      options = Object.assign({}, options, {
        sensitive: true
      })
    }
    if (poll && poll.options.length > 0) {
      options = Object.assign({}, options, {
        poll: poll
      })
    }
    setLoading(true)
    try {
      await props.client.postStatus(body, options)
      deleteDraftContent(draftId)
      await manager.deleteDraft(draftRef.current)
      reset()
    } catch (err) {
      console.error(err)
      showToast({ text: formatMessage({ id: 'alert.compose.post_failed' }), type: 'failure' })
    } finally {
      setLoading(false)
    }
  }

  const reset = () => {
    setBody('')
    setSpoiler('')
    setCW(false)
    setAttachments([])
    setPoll(null)
    setSensitive(false)
    setMaxCharacters(null)
    fileByTaskRef.current.clear()
  }

  const handleKeyPress = useCallback(
    (event: KeyboardEvent) => {
      if ((event.ctrlKey === true && event.key === 'Enter') || (event.metaKey === true && event.key === 'Enter')) {
        post()
      }
    },
    [post]
  )

  useEffect(() => {
    textareaRef.current?.addEventListener('keydown', handleKeyPress)

    return () => {
      textareaRef.current?.removeEventListener('keydown', handleKeyPress)
    }
  }, [handleKeyPress])

  const selectFile = () => {
    if (uploaderRef.current) {
      uploaderRef.current.click()
    }
  }

  const fileChanged = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target
    const file = input.files?.item(0)
    if (file === null || file === undefined) {
      return
    }
    // Reset the input so selecting the same file again retries/selects it.
    input.value = ''
    if (attachments.length >= 4) {
      showToast({ text: formatMessage({ id: 'alert.validation.attachment_length' }, { limit: 4 }), type: 'failure' })
      return
    }
    if (!file.type.includes('image') && !file.type.includes('video')) {
      showToast({ text: formatMessage({ id: 'alert.validation.attachment_type' }), type: 'failure' })
      return
    }

    const taskId = createMediaTaskId()
    const localId = `local-${taskId}`
    let previewUrl = ''
    try {
      previewUrl = URL.createObjectURL(file)
    } catch (previewError) {
      console.error(previewError)
    }

    const pending: ComposeAttachment = {
      id: '',
      type: file.type.includes('video') ? 'video' : 'image',
      url: '',
      preview_url: previewUrl,
      description: file.name,
      local_id: localId,
      task_id: taskId,
      upload_status: 'uploading',
      progress: 0
    }
    setAttachments(current => [...current, pending])
    fileByTaskRef.current.set(taskId, file)

    const driver = createMegalodonMediaDriver(props.client, file)
    try {
      await manager.startUpload({
        draft: draftRef.current,
        task_id: taskId,
        file: {
          name: file.name,
          type: file.type,
          size: file.size,
          lastModified: file.lastModified,
          data: file
        },
        driver
      })
    } catch (err) {
      console.error(err)
      setAttachments(current =>
        current.map(attachment =>
          'task_id' in attachment && attachment.task_id === taskId
            ? { ...attachment, upload_status: 'failed' as const, upload_error: `${err}` }
            : attachment
        )
      )
      showToast({ text: formatMessage({ id: 'alert.upload_error' }), type: 'failure' })
    }
  }

  const removePanelItem = async (item: MediaPanelItem) => {
    const index = attachments.findIndex(
      attachment =>
        ('task_id' in attachment && attachment.task_id === item.key) ||
        attachment.id === item.key ||
        ('local_id' in attachment && attachment.local_id === item.key)
    )
    if (item.task_id) {
      const task = ownershipSnapshot.tasks[item.task_id]
      if (task && (task.state === 'uploading' || task.state === 'queued')) {
        await manager.cancelTask(item.task_id, draftRef.current)
      }
      await manager.removeTask(item.task_id, draftRef.current)
      fileByTaskRef.current.delete(item.task_id)
    }
    setAttachments(current => current.filter((_, i) => i !== index))
  }

  const cancelPanelUpload = async (item: MediaPanelItem) => {
    if (!item.task_id) return
    try {
      await manager.cancelTask(item.task_id, draftRef.current)
    } catch (error) {
      console.error(error)
      showToast({ text: formatMessage({ id: 'alert.upload_error' }), type: 'failure' })
    }
  }

  const resumePanelUpload = async (item: MediaPanelItem) => {
    if (!item.task_id) return
    try {
      let file = fileByTaskRef.current.get(item.task_id)
      if (!file) {
        const artifact = await manager.readTaskArtifact(item.task_id, draftRef.current)
        if (artifact) {
          const sourceBytes =
            artifact instanceof Blob
              ? new Uint8Array(await artifact.arrayBuffer())
              : artifact instanceof Uint8Array
              ? artifact
              : new Uint8Array(artifact)
          const fileBuffer = new ArrayBuffer(sourceBytes.byteLength)
          new Uint8Array(fileBuffer).set(sourceBytes)
          const task = ownershipSnapshot.tasks[item.task_id]
          file = new File([fileBuffer], task?.file_name ?? item.name, { type: task?.file_type ?? '' })
        }
      }
      if (!file) {
        showToast({ text: formatMessage({ id: 'alert.upload_error' }), type: 'failure' })
        return
      }
      fileByTaskRef.current.set(item.task_id, file)
      await manager.resumeTask(item.task_id, draftRef.current, createMegalodonMediaDriver(props.client, file))
    } catch (error) {
      console.error(error)
      showToast({ text: formatMessage({ id: 'alert.upload_error' }), type: 'failure' })
    }
  }

  const openDescription = (index: number) => {
    const attachment = attachments[index]
    if (!attachment || typeof attachment.id !== 'string' || attachment.id.length === 0) return
    setEditMedia(attachment)
  }

  const closeDescription = () => {
    setEditMedia(undefined)
  }

  const updateDescription = (description: string) => {
    const target = editMedia
    if (!target) return
    setAttachments(current =>
      current.map(attachment => {
        const same =
          attachment === target ||
          (typeof target.id === 'string' && target.id.length > 0 && attachment.id === target.id) ||
          ('task_id' in target && 'task_id' in attachment && Boolean(target.task_id) && target.task_id === attachment.task_id)
        return same ? { ...attachment, description } : attachment
      })
    )
    setEditMedia(current => (current ? { ...current, description } : current))
  }

  const discardDraft = async () => {
    const message = formatMessage({
      id: 'compose.actions.delete_draft_confirm',
      defaultMessage: 'Delete this draft and clean its unfinished upload ownership?'
    })
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(message)) {
      return
    }
    deleteDraftContent(draftId)
    await manager.deleteDraft(draftRef.current)
    fileByTaskRef.current.clear()
    reset()
    setHydratedDraftId(draftId)
    showToast({
      text: formatMessage({ id: 'alert.draft_deleted', defaultMessage: 'Draft deleted' }),
      type: 'success'
    })
  }

  const togglePoll = () => {
    if (poll) {
      setPoll(null)
    } else {
      setPoll(defaultPoll())
    }
  }

  const onEmojiSelect = emoji => {
    const textarea = document.getElementById('body') as HTMLTextAreaElement
    const cursor = textarea.selectionStart
    if (emoji.native) {
      setBody(current => `${current.slice(0, cursor)}${emoji.native} ${current.slice(cursor)}`)
    } else if (emoji.shortcodes) {
      setBody(current => `${current.slice(0, cursor)}${emoji.shortcodes} ${current.slice(cursor)}`)
    }
    setPopoverEmoji(false)
  }

  return (
    <div className="px-4 pb-4">
      <form id="form">
        {cw && (
          <Input
            id="spoiler"
            type="text"
            color="blue-gray"
            containerProps={{ className: 'mb-2' }}
            value={spoiler}
            className="placeholder:opacity-100"
            onChange={ev => setSpoiler(ev.target.value)}
            placeholder={formatMessage({ id: 'compose.spoiler.placeholder' })}
          />
        )}
        <div className="relative">
          <Textarea
            id="body"
            color="blue-gray"
            className="resize-none focus:ring-0"
            placeholder={formatMessage({ id: 'compose.placeholder' })}
            rows={3}
            value={body}
            onChange={ev => setBody(ev.target.value)}
            ref={textareaRef}
          />
          <Popover open={popoverEmoji} handler={setPopoverEmoji}>
            <PopoverHandler>
              <button
                className="absolute top-1 right-1 text-gray-600 cursor-pointer"
                type="button"
                title={formatMessage({ id: 'compose.emoji' })}
              >
                <FaFaceLaughBeam />
              </button>
            </PopoverHandler>
            <PopoverContent>
              <Picker data={data} onEmojiSelect={onEmojiSelect} previewPosition="none" set="native" perLine="7" theme="light" />
            </PopoverContent>
          </Popover>
        </div>
      </form>
      {poll && <PollForm poll={poll} setPoll={setPoll} />}
      <MediaAttachmentPanel
        items={panelItems}
        onCancel={cancelPanelUpload}
        onResume={resumePanelUpload}
        onRetry={resumePanelUpload}
        onRemove={removePanelItem}
        onEdit={(_item, index) => openDescription(index)}
      />

      {attachments.length > 0 && (
        <div>
          <Checkbox
            id="sensitive"
            checked={sensitive}
            onChange={() => setSensitive(current => !current)}
            label={formatMessage({ id: 'compose.nsfw' })}
          />
        </div>
      )}

      <div className="w-full flex justify-between mt-1 items-center h-5">
        <div className="ml-1 flex gap-3">
          <input type="file" id="file" className="hidden" ref={uploaderRef} onChange={fileChanged} />
          <IconButton
            variant="text"
            size="sm"
            onClick={selectFile}
            className="text-gray-400 hover:text-gray-600 text-base"
            title={formatMessage({ id: 'compose.actions.attachment' })}
          >
            <FaPaperclip />
          </IconButton>
          <IconButton
            variant="text"
            size="sm"
            onClick={togglePoll}
            className="text-gray-400 hover:text-gray-600 text-base"
            title={formatMessage({ id: 'compose.actions.poll' })}
          >
            <FaListCheck />
          </IconButton>
          <Popover open={popoverVisibility} handler={setPopoverVisibility}>
            <PopoverHandler>{visibilityIcon(visibility, formatMessage({ id: 'compose.actions.visibility' }))}</PopoverHandler>
            <PopoverContent>
              <List>
                <ListItem
                  onClick={() => {
                    setVisibility('public')
                    setPopoverVisibility(false)
                  }}
                >
                  <FormattedMessage id="compose.visibility.public" />
                </ListItem>
                <ListItem
                  onClick={() => {
                    setVisibility('local')
                    setPopoverVisibility(false)
                  }}
                >
                  <FormattedMessage id="compose.visibility.local" />
                </ListItem>
                <ListItem
                  onClick={() => {
                    setVisibility('unlisted')
                    setPopoverVisibility(false)
                  }}
                >
                  <FormattedMessage id="compose.visibility.unlisted" />
                </ListItem>
                <ListItem
                  onClick={() => {
                    setVisibility('private')
                    setPopoverVisibility(false)
                  }}
                >
                  <FormattedMessage id="compose.visibility.private" />
                </ListItem>
                <ListItem
                  onClick={() => {
                    setVisibility('direct')
                    setPopoverVisibility(false)
                  }}
                >
                  <FormattedMessage id="compose.visibility.direct" />
                </ListItem>
              </List>
            </PopoverContent>
          </Popover>

          {cw ? (
            <IconButton variant="text" size="sm" className="theme-enabled leading-4 text-base" onClick={() => setCW(false)}>
              CW
            </IconButton>
          ) : (
            <IconButton
              variant="text"
              size="sm"
              className="text-gray-400 hover:text-gray-600 leading-4 text-base"
              onClick={() => setCW(true)}
              title={formatMessage({ id: 'compose.actions.cw' })}
            >
              CW
            </IconButton>
          )}
          <IconButton
            variant="text"
            size="sm"
            onClick={discardDraft}
            className="text-gray-400 hover:text-red-600 text-base"
            title={formatMessage({ id: 'compose.actions.delete_draft', defaultMessage: 'Delete draft' })}
            aria-label={formatMessage({ id: 'compose.actions.delete_draft', defaultMessage: 'Delete draft' })}
            data-testid="discard-draft"
          >
            <FaTrash />
          </IconButton>
        </div>
        <div className="mr-1 flex items-center gap-2">
          <span className="text-gray-400">{remaining}</span>
          <IconButton
            disabled={loading || !canPublish(props.account.sns, body, attachments, loading)}
            onClick={post}
            variant="text"
            size="sm"
            title={formatMessage({ id: 'compose.actions.post' })}
            data-testid="post-compose"
          >
            <FaPaperPlane className="text-base text-gray-600" />
          </IconButton>
        </div>
      </div>
      <EditMedia
        media={editMedia as Entity.Attachment | undefined}
        close={closeDescription}
        client={props.client}
        onSaved={updateDescription}
      />
    </div>
  )
}

function reconcileComposeAttachments(current: Array<ComposeAttachment>, tasks: Array<MediaUploadTask>): Array<ComposeAttachment> {
  const taskById = new Map(tasks.map(task => [task.task_id, task]))
  let changed = false

  const reconciled = current.map(attachment => {
    const taskId = 'task_id' in attachment ? attachment.task_id : undefined
    if (!taskId) return attachment
    const task = taskById.get(taskId)
    if (!task) {
      changed = true
      return null
    }
    if (task.state === 'completed' && task.media?.id) {
      changed = true
      return {
        ...(task.media as unknown as Entity.Attachment),
        task_id: task.task_id,
        local_id: 'local_id' in attachment ? attachment.local_id : undefined,
        upload_status: 'uploaded' as const,
        progress: 1,
        description: task.media.description || attachment.description || task.file_name,
        preview_url: task.media.preview_url || attachment.preview_url
      } satisfies ComposeAttachment
    }
    const nextStatus =
      task.state === 'uploading' ? ('uploading' as const) : task.state === 'cancelled' ? ('cancelled' as const) : ('failed' as const)
    if (
      attachment.upload_status !== nextStatus ||
      attachment.progress !== task.progress ||
      attachment.upload_error !== (task.error ?? undefined)
    ) {
      changed = true
      return {
        ...attachment,
        upload_status: nextStatus,
        progress: task.progress,
        upload_error: task.error ?? undefined
      }
    }
    return attachment
  })

  const result = reconciled.filter((attachment): attachment is ComposeAttachment => attachment !== null)
  const existingTaskIds = new Set(result.map(attachment => ('task_id' in attachment && attachment.task_id) || '').filter(Boolean))
  tasks.forEach(task => {
    if (existingTaskIds.has(task.task_id)) return
    changed = true
    result.push({
      id: task.state === 'completed' ? task.media?.id ?? '' : '',
      type: task.file_type.includes('video') ? 'video' : 'image',
      url: task.media?.url ?? '',
      preview_url: task.media?.preview_url ?? '',
      description: task.media?.description || task.file_name,
      task_id: task.task_id,
      upload_status:
        task.state === 'completed'
          ? 'uploaded'
          : task.state === 'cancelled'
          ? 'cancelled'
          : task.state === 'failed'
          ? 'failed'
          : 'uploading',
      progress: task.progress,
      upload_error: task.error ?? undefined
    })
  })

  return changed ? result : current
}

function createMegalodonMediaDriver(client: MegalodonInterface, file: File): MediaUploadDriver {
  return {
    async upload({ signal }) {
      // Megalodon 10.3's uploadMedia does not expose progress or an abort
      // signal. The ownership manager still generations every run and ignores
      // a late resolution after cancellation or a draft switch.
      const response = await client.uploadMedia(file)
      if (signal.aborted) {
        throw new DOMException('Media upload was cancelled', 'AbortError')
      }
      const media = response.data as Entity.Attachment | Entity.AsyncAttachment
      const reference: MediaAttachmentReference = {
        id: media.id,
        type: media.type,
        url: media.url,
        preview_url: media.preview_url,
        description: media.description
      }
      return reference
    }
  }
}

const visibilityIcon = (visibility: Visibility, title: string) => {
  switch (visibility) {
    case 'public':
      return (
        <IconButton variant="text" size="sm" className="text-gray-400 hover:text-gray-600  text-base" title={title}>
          <FaGlobe />
        </IconButton>
      )
    case 'unlisted':
      return (
        <IconButton variant="text" size="sm" className="text-gray-400 hover:text-gray-600 text-base" title={title}>
          <FaLockOpen />
        </IconButton>
      )
    case 'private':
      return (
        <IconButton variant="text" size="sm" className="text-gray-400 hover:text-gray-600  text-base" title={title}>
          <FaLock />
        </IconButton>
      )
    case 'direct':
      return (
        <IconButton variant="text" size="sm" className="text-gray-400 hover:text-gray-600 text-base" title={title}>
          <FaEnvelope />
        </IconButton>
      )
    case 'local':
      return (
        <IconButton variant="text" size="sm" className="text-gray-400 hover:text-gray-600 text-base" title={title}>
          <FaUsers />
        </IconButton>
      )
  }
}

const defaultPoll = () => ({
  options: ['', ''],
  expires_in: 86400,
  multiple: false
})

type PollProps = {
  poll: Poll
  setPoll: Dispatch<SetStateAction<Poll>>
}

const PollForm = (props: PollProps) => {
  const { formatMessage } = useIntl()

  const expiresList = [
    { label: formatMessage({ id: 'compose.poll.5min' }), value: 300 },
    { label: formatMessage({ id: 'compose.poll.30min' }), value: 1800 },
    { label: formatMessage({ id: 'compose.poll.1h' }), value: 3600 },
    { label: formatMessage({ id: 'compose.poll.6h' }), value: 21600 },
    { label: formatMessage({ id: 'compose.poll.1d' }), value: 86400 },
    { label: formatMessage({ id: 'compose.poll.3d' }), value: 259200 },
    { label: formatMessage({ id: 'compose.poll.7d' }), value: 604800 }
  ]

  const addOption = () => {
    props.setPoll(current =>
      Object.assign({}, current, {
        options: [...current.options, '']
      })
    )
  }

  const removeOption = (index: number) => {
    props.setPoll(current =>
      Object.assign({}, current, {
        options: current.options.filter((_, i) => i !== index)
      })
    )
  }

  const updateOption = (index: number, value: string) => {
    props.setPoll(current =>
      Object.assign({}, current, {
        options: current.options.map((original, i) => (i === index ? value : original))
      })
    )
  }

  const changeMultiple = (ev: ChangeEvent<HTMLInputElement>) => {
    console.log(ev)
    props.setPoll(current =>
      Object.assign({}, current, {
        multiple: ev.target.checked
      })
    )
  }

  const changeExpire = (value: number) => {
    props.setPoll(current =>
      Object.assign({}, current, {
        expires_in: value
      })
    )
  }

  return (
    <div className="pt-1">
      {props.poll.options.map((option, index) => (
        <div className="flex items-center gap-3 py-1" key={index}>
          {props.poll.multiple ? (
            <Checkbox disabled containerProps={{ className: 'p-1' }} />
          ) : (
            <Radio disabled containerProps={{ className: 'p-1' }} />
          )}
          <Input
            type="text"
            color="blue-gray"
            value={option}
            onChange={ev => updateOption(index, ev.target.value)}
            containerProps={{ className: 'h-8' }}
          />
          <FaXmark className="text-gray-400 cursor-pointer" onClick={() => removeOption(index)} />
        </div>
      ))}
      <div className="flex gap-3 pt-2">
        <Button onClick={addOption} size="sm" color="indigo" variant="outlined">
          <FormattedMessage id="compose.poll.add" />
        </Button>
        <Select
          id="expires"
          color="blue-gray"
          value={`${props.poll.expires_in}`}
          onChange={e => changeExpire(parseInt(e))}
          containerProps={{ className: 'h-8' }}
        >
          {expiresList.map((expire, index) => (
            <Option value={`${expire.value}`} key={index}>
              {expire.label}
            </Option>
          ))}
        </Select>
      </div>
      <div className="mt-2">
        <Switch checked={props.poll.multiple} onChange={v => changeMultiple(v)} label={formatMessage({ id: 'compose.poll.multiple' })} />
      </div>
    </div>
  )
}
