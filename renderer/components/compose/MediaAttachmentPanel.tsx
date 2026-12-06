import { FaPencil, FaXmark } from 'react-icons/fa6'
import { useIntl } from 'react-intl'
import type { MediaPanelItem } from '@/utils/mediaDraftOwnership'

type Props = {
  items: Array<MediaPanelItem>
  onCancel?: (item: MediaPanelItem) => void
  onResume?: (item: MediaPanelItem) => void
  onRetry?: (item: MediaPanelItem) => void
  onRemove?: (item: MediaPanelItem) => void
  onEdit?: (item: MediaPanelItem, index: number) => void
}

export default function MediaAttachmentPanel(props: Props) {
  const { formatMessage } = useIntl()
  const { items } = props

  if (items.length === 0) return null

  const cancelLabel = formatMessage({ id: 'compose.upload.cancel', defaultMessage: 'Cancel upload' })
  const resumeLabel = formatMessage({ id: 'compose.upload.resume', defaultMessage: 'Resume upload' })
  const retryLabel = formatMessage({ id: 'compose.upload.retry', defaultMessage: 'Retry upload' })
  const uploadingLabel = formatMessage({ id: 'compose.upload.uploading', defaultMessage: 'Uploading…' })
  const removeLabel = formatMessage({ id: 'compose.actions.remove_attachment', defaultMessage: 'Remove attachment' })
  const editLabel = formatMessage({ id: 'compose.actions.edit_media', defaultMessage: 'Edit media description' })
  const canceledLabel = formatMessage({ id: 'compose.upload.canceled', defaultMessage: 'Canceled · local file kept' })
  const failedLabel = formatMessage({ id: 'alert.upload_error', defaultMessage: 'Upload failed' })

  return (
    <div className="attachments flex flex-wrap gap-2" data-testid="media-attachment-panel" aria-label={cancelLabel}>
      {items.map((item, index) => {
        const testId = `media-attachment-${item.key}`
        const percent = Math.round(Math.max(0, Math.min(1, item.progress)) * 100)
        return (
          <div
            key={item.key}
            className="py-2 relative"
            data-testid={testId}
            data-state={item.state}
            data-account-id={item.account_id}
            data-draft-id={item.draft_id}
            data-task-id={item.task_id ?? ''}
          >
            <button
              type="button"
              className="absolute z-10 bg-gray-600 rounded-full w-5 h-5 flex items-center justify-center"
              aria-label={removeLabel}
              title={removeLabel}
              data-testid={`remove-attachment-${item.key}`}
              onClick={() => props.onRemove?.(item)}
            >
              <FaXmark className="text-gray-200 text-xs" />
            </button>
            {item.can_edit && (
              <button
                type="button"
                className="absolute right-0 z-10 bg-gray-600 rounded-full w-5 h-5 flex items-center justify-center"
                aria-label={editLabel}
                title={editLabel}
                data-testid={`edit-media-${item.key}`}
                onClick={() => props.onEdit?.(item, index)}
              >
                <FaPencil className="text-gray-200 text-xs" />
              </button>
            )}

            {item.preview_url ? (
              <img
                src={item.preview_url}
                alt={item.description || item.name}
                title={item.description || item.name}
                style={{ width: '80px', height: '80px' }}
                className="rounded-md object-cover"
              />
            ) : (
              <div
                className="w-20 h-20 rounded-md bg-gray-200 dark:bg-gray-700 text-[10px] p-1 flex items-center justify-center text-center break-all text-gray-700 dark:text-gray-200"
                title={item.name}
              >
                {item.name}
              </div>
            )}

            {item.state === 'uploading' && (
              <div
                className="absolute inset-x-0 bottom-0 bg-black/70 text-white text-[10px] px-1 py-0.5 rounded-b-md"
                data-testid={`upload-progress-${item.key}`}
              >
                <progress
                  {...(item.progress > 0 ? { value: item.progress, max: 1 } : {})}
                  aria-label={`${percent}%`}
                  className="w-full h-1 accent-blue-500"
                  data-testid={`progress-bar-${item.key}`}
                />
                <div className="flex items-center justify-between gap-1 mt-0.5">
                  <span data-testid={`progress-percent-${item.key}`}>{item.progress > 0 ? `${percent}%` : uploadingLabel}</span>
                  {item.can_cancel && (
                    <button
                      type="button"
                      className="text-red-200 hover:text-white underline"
                      data-testid={`cancel-upload-${item.key}`}
                      onClick={() => props.onCancel?.(item)}
                    >
                      {cancelLabel}
                    </button>
                  )}
                </div>
              </div>
            )}

            {item.state === 'cancelled' && (
              <div
                className="absolute inset-x-0 bottom-0 bg-amber-600/95 text-white text-[10px] px-1 py-1 rounded-b-md flex flex-col gap-0.5"
                data-testid={`canceled-state-${item.key}`}
              >
                <span title={canceledLabel} data-testid={`canceled-label-${item.key}`}>
                  {canceledLabel}
                  {item.progress > 0 ? ` · ${percent}%` : ''}
                </span>
                {item.can_resume && (
                  <button
                    type="button"
                    className="underline text-white font-semibold"
                    data-testid={`resume-upload-${item.key}`}
                    onClick={() => props.onResume?.(item)}
                  >
                    {resumeLabel}
                  </button>
                )}
              </div>
            )}

            {item.state === 'failed' && (
              <div
                className="absolute inset-x-0 bottom-0 bg-red-700/95 text-white text-[10px] px-1 py-1 rounded-b-md flex flex-col gap-0.5"
                data-testid={`failed-state-${item.key}`}
              >
                <span>{failedLabel}</span>
                {item.can_resume && (
                  <button
                    type="button"
                    className="underline text-white font-semibold"
                    data-testid={`retry-upload-${item.key}`}
                    onClick={() => props.onRetry?.(item)}
                  >
                    {retryLabel}
                  </button>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
