import { FaClockRotateLeft, FaTrash, FaXmark } from 'react-icons/fa6'
import { FormattedMessage, useIntl } from 'react-intl'
import type { Account } from '@/db'
import type { SearchHistoryRecord } from '@/utils/searchIsolation'

type Props = {
  open: boolean
  account: Account
  entries: Array<SearchHistoryRecord>
  onClose: () => void
  onSelect: (query: string) => void
  onClear: () => void | Promise<void>
  onRemove: (id: number | string) => void | Promise<void>
}

export default function SearchHistoryDrawer(props: Props) {
  const { formatMessage } = useIntl()

  if (!props.open) {
    return null
  }

  return (
    <div className="fixed inset-0 z-50" data-testid="search-history-overlay">
      <div className="absolute inset-0 bg-black/30" data-testid="search-history-backdrop" onClick={props.onClose} aria-hidden="true" />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={formatMessage({ id: 'search.history.title', defaultMessage: 'Search history' })}
        data-testid="search-history-drawer"
        className="absolute right-0 top-0 flex h-full w-80 max-w-[92vw] flex-col border-l border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900"
      >
        <header className="flex items-start justify-between gap-3 border-b border-gray-200 p-4 dark:border-gray-700">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold text-gray-900 dark:text-gray-100">
              <FaClockRotateLeft className="text-blue-500" />
              <FormattedMessage id="search.history.title" defaultMessage="Search history" />
            </h2>
            <p
              className="mt-1 truncate text-xs text-gray-500 dark:text-gray-400"
              data-testid="search-history-scope"
              title={`${props.account.username}@${props.account.domain}`}
            >
              {props.account.username}@{props.account.domain}
            </p>
            <p className="mt-0.5 text-[11px] text-gray-400 dark:text-gray-500">
              <FormattedMessage id="search.history.scope_hint" defaultMessage="Isolated by account and instance" />
            </p>
          </div>
          <button
            type="button"
            className="rounded p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white"
            onClick={props.onClose}
            aria-label={formatMessage({ id: 'search.history.close', defaultMessage: 'Close' })}
            data-testid="search-history-close"
          >
            <FaXmark />
          </button>
        </header>

        <div className="flex justify-end border-b border-gray-200 px-3 py-2 dark:border-gray-700">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40 dark:text-red-400 dark:hover:bg-red-950/40"
            onClick={props.onClear}
            disabled={props.entries.length === 0}
            data-testid="clear-search-history"
          >
            <FaTrash />
            <FormattedMessage id="search.history.clear" defaultMessage="Clear history" />
          </button>
        </div>

        <div className="timeline-scrollable flex-1 overflow-y-auto p-2">
          {props.entries.length === 0 ? (
            <div
              className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-gray-500 dark:text-gray-400"
              data-testid="search-history-empty"
            >
              <FaClockRotateLeft className="text-2xl opacity-40" />
              <FormattedMessage id="search.history.empty" defaultMessage="No search history for this account and instance" />
            </div>
          ) : (
            <ul className="space-y-1" data-testid="search-history-list">
              {props.entries.map(entry => {
                const key = String(entry.id ?? `${entry.scopeKey}:${entry.normalizedQuery}`)
                return (
                  <li
                    key={key}
                    className="group flex items-center gap-1 rounded-lg border border-transparent hover:border-gray-200 hover:bg-gray-50 dark:hover:border-gray-700 dark:hover:bg-gray-800/60"
                    data-testid="search-history-item-row"
                  >
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left"
                      onClick={() => props.onSelect(entry.query)}
                      data-testid={`search-history-item-${encodeURIComponent(entry.query)}`}
                      aria-label={formatMessage(
                        { id: 'search.history.select', defaultMessage: 'Search “{query}”' },
                        { query: entry.query }
                      )}
                    >
                      <FaClockRotateLeft className="shrink-0 text-xs text-gray-400" />
                      <span className="min-w-0 flex-1 truncate text-sm text-gray-800 dark:text-gray-200">{entry.query}</span>
                      <time className="shrink-0 text-[10px] text-gray-400" dateTime={new Date(entry.updatedAt).toISOString()}>
                        {new Date(entry.updatedAt).toLocaleString()}
                      </time>
                    </button>
                    {entry.id != null && (
                      <button
                        type="button"
                        className="mr-1 rounded p-1.5 text-gray-400 opacity-0 hover:bg-gray-200 hover:text-red-600 focus:opacity-100 group-hover:opacity-100 dark:hover:bg-gray-700"
                        onClick={() => void props.onRemove(entry.id as number | string)}
                        aria-label={formatMessage({
                          id: 'search.history.remove',
                          defaultMessage: 'Remove history item'
                        })}
                        data-testid="remove-search-history-item"
                      >
                        <FaXmark className="text-xs" />
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  )
}
