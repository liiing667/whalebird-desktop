import { Input, Tab, TabPanel, Tabs, TabsBody, TabsHeader } from '@material-tailwind/react'
import { Entity, MegalodonInterface } from 'megalodon'
import { useRouter } from 'next/router'
import { FormEvent, useEffect, useMemo, useState } from 'react'
import { FaClockRotateLeft, FaMagnifyingGlass } from 'react-icons/fa6'
import { FormattedMessage, useIntl } from 'react-intl'
import Statuses from './search/Statuses'
import { Account } from '@/db'
import Accounts from './search/Accounts'
import Hashtags from './search/Hashtags'
import Detail from '../detail/Detail'
import SearchHistoryDrawer from './SearchHistoryDrawer'
import { suggestionsForHistory } from '@/utils/searchIsolation'
import { useSearchController } from '@/utils/useSearchController'
import type { SearchHistoryStore } from '@/utils/searchController'

type Props = {
  client: MegalodonInterface
  account: Account
  openMedia: (media: Array<Entity.Attachment>, index: number) => void
  historyStore?: SearchHistoryStore
}

export default function Search(props: Props) {
  const router = useRouter()
  const { formatMessage } = useIntl()

  const [inputValue, setInputValue] = useState('')
  const [activeTab, setActiveTab] = useState('statuses')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [autocompleteOpen, setAutocompleteOpen] = useState(false)

  const { scope, controller, state } = useSearchController(props.account, props.client, props.historyStore)
  const suggestions = useMemo(() => suggestionsForHistory(state.history, inputValue), [state.history, inputValue])
  const showSuggestions = autocompleteOpen && suggestions.length > 0 && !historyOpen

  useEffect(() => {
    if (router.query.q) {
      const word = router.query.q as string
      setInputValue(word)
      void controller.search(word)
    } else {
      setInputValue('')
      controller.reset()
    }
  }, [router.query.q, controller])

  const navigateToQuery = (word: string) => {
    const normalized = word.trim()
    if (normalized.length === 0) return
    setAutocompleteOpen(false)
    if (router.query.q === normalized) {
      void controller.search(normalized)
      return
    }
    router.push({
      query: Object.assign({}, router.query, {
        timeline: 'search',
        q: normalized
      })
    })
  }

  const submit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault()
    navigateToQuery(inputValue)
  }

  const selectHistory = (query: string) => {
    setInputValue(query)
    setHistoryOpen(false)
    navigateToQuery(query)
  }

  const clearHistory = async () => {
    await controller.clearHistory()
    setAutocompleteOpen(false)
  }

  const removeHistory = async (id: number | string) => {
    await controller.removeHistory(id)
  }

  const timelineClass = () => {
    if (router.query.detail) {
      return 'timeline-with-drawer'
    }
    return 'timeline'
  }

  return (
    <>
      <div className="flex timeline-wrapper">
        <section className={`h-full ${timelineClass()}`}>
          <div className="w-full theme-text-primary p-2 flex justify-center" style={{ height: '56px' }}>
            <form className="relative w-full max-w-xl" onSubmit={ev => submit(ev)} autoComplete="off">
              <Input
                type="text"
                color="blue-gray"
                placeholder={formatMessage({ id: 'timeline.search' })}
                className="placeholder:opacity-100"
                value={inputValue}
                onChange={e => {
                  setInputValue(e.target.value)
                  setAutocompleteOpen(true)
                }}
                onFocus={() => setAutocompleteOpen(true)}
                onBlur={() => setAutocompleteOpen(false)}
                aria-label={formatMessage({ id: 'timeline.search' })}
                data-testid="search-input"
                icon={<FaMagnifyingGlass />}
              />
              {showSuggestions && (
                <ul
                  role="listbox"
                  aria-label={formatMessage({ id: 'search.history.title', defaultMessage: 'Search history' })}
                  data-testid="search-autocomplete"
                  className="absolute left-0 right-0 top-full z-40 mt-1 max-h-72 overflow-y-auto rounded-lg border border-gray-200 bg-white py-1 shadow-xl dark:border-gray-700 dark:bg-gray-900"
                >
                  {suggestions.map(suggestion => (
                    <li role="option" aria-selected={false} key={suggestion} data-testid="search-autocomplete-item">
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-800 hover:bg-blue-50 dark:text-gray-200 dark:hover:bg-gray-800"
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => selectHistory(suggestion)}
                      >
                        <FaClockRotateLeft className="shrink-0 text-xs text-gray-400" />
                        <span className="truncate">{suggestion}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </form>
            <button
              type="button"
              className="ml-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-blue-100 hover:bg-blue-900/60"
              title={formatMessage({ id: 'search.history.title', defaultMessage: 'Search history' })}
              aria-label={formatMessage({ id: 'search.history.title', defaultMessage: 'Search history' })}
              onClick={() => setHistoryOpen(true)}
              data-testid="search-history-button"
            >
              <FaClockRotateLeft className="text-lg" />
            </button>
          </div>
          <Tabs value={activeTab} style={{ height: 'calc(100% - 56px)' }}>
            <TabsHeader
              indicatorProps={{
                className: 'bg-blue-gray-50 dark:bg-blue-gray-900 border-b-2 border-blue-400 dark:border-blue-600 shadow-none rounded-none'
              }}
            >
              <Tab value="statuses" onClick={() => setActiveTab('statuses')}>
                <FormattedMessage id="search.statuses" />
              </Tab>
              <Tab value="accounts" onClick={() => setActiveTab('accounts')}>
                <FormattedMessage id="search.accounts" />
              </Tab>
              <Tab value="hashtags" onClick={() => setActiveTab('hashtags')}>
                <FormattedMessage id="search.hashtags" />
              </Tab>
            </TabsHeader>
            <TabsBody style={{ height: 'calc(100% - 35px)' }}>
              <TabPanel value="statuses" className="h-full p-0">
                <Statuses
                  statuses={state.results.statuses}
                  client={props.client}
                  account={props.account}
                  openMedia={props.openMedia}
                  loading={state.loading}
                />
              </TabPanel>
              <TabPanel value="accounts">
                <Accounts users={state.results.accounts} loading={state.loading} client={props.client} scopeKey={scope.scopeKey} />
              </TabPanel>
              <TabPanel value="hashtags">
                <Hashtags hashtags={state.results.hashtags} loading={state.loading} />
              </TabPanel>
            </TabsBody>
          </Tabs>
        </section>
        <Detail client={props.client} account={props.account} className="detail" openMedia={props.openMedia} />
      </div>
      <SearchHistoryDrawer
        open={historyOpen}
        account={props.account}
        entries={state.history}
        onClose={() => setHistoryOpen(false)}
        onSelect={selectHistory}
        onClear={clearHistory}
        onRemove={removeHistory}
      />
    </>
  )
}
