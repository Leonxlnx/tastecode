import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ProviderId,
  ResultOf,
  SearchSnippetPart,
  SessionSearchResult,
} from '@harness/contracts'
import { IconLoader2 as LoaderCircle, IconSearch as Search, IconX as X } from '@tabler/icons-react'
import '../styles/command-palette.css'
import '../styles/session-search.css'
import {
  agentPresentation,
  providerDisplayName,
  sourcePresentation,
  type ProviderPresentation,
} from '../../../ui/src/engine/lib/provider-presentation.js'
import type { Transport } from '../../../ui/src/engine/lib/transport.js'
import { SourceIdentity } from './SourceIdentity.js'
import { isComposingKey, isConfirmEnter } from '../shortcuts.js'
import { AppSelect } from './AppSelect.js'
import { Skeleton, SkeletonStatus } from './Skeleton.js'
import {
  createSessionTitleIndexer,
  createSessionTitleSearcher,
  type SessionSearchProject,
  type SessionTitleIndexEntry,
} from '../session-title-index.js'

const SEARCH_DEBOUNCE_MS = 80
const MAX_TITLE_RESULTS = 6
const SEARCH_TOKEN = /[\p{L}\p{N}][\p{L}\p{N}\p{M}_]*/gu
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const PROVIDERS: ProviderId[] = [
  'claude-code',
  'codex',
  'grok',
  'cursor',
  'opencode',
  'antigravity',
  'pi',
  'acp',
  'api',
]

type DisplaySearchResult = {
  key: string
  kind: 'title' | 'content'
  projectName: string
  threadId: string
  threadTitle: string
  provider: ProviderId
  source?: ProviderPresentation | undefined
  createdAt: number
  turnId: string | undefined
  titleParts: SearchSnippetPart[]
  snippet: SearchSnippetPart[] | undefined
}

/** Only a listed hit disappearing or crossing an active filter invalidates a message page. */
function withdrewHit(
  id: string,
  before: ReadonlyMap<string, SessionTitleIndexEntry>,
  after: ReadonlyMap<string, SessionTitleIndexEntry>,
  projectPath: string,
  provider: string,
): boolean {
  if (before === after) return false
  const previous = before.get(id)
  const current = after.get(id)
  if (!current) return previous !== undefined
  return Boolean(
    (projectPath &&
      current.projectPath !== projectPath &&
      (!previous || previous.projectPath === projectPath)) ||
    (provider && current.provider !== provider && (!previous || previous.provider === provider)),
  )
}

const SKELETON_RESULT_TITLES = ['58%', '42%', '66%']

/** Result-shaped rows: a title, the project and source line, two lines of snippet. */
function SessionSearchSkeleton() {
  return (
    <SkeletonStatus label="Searching…">
      <Skeleton className="session-search__skeleton-group" width={38} height={8} />
      {SKELETON_RESULT_TITLES.map((width, index) => (
        <div className="session-search__skeleton-result" key={index}>
          <Skeleton width={width} height={10} />
          <span className="session-search__skeleton-meta">
            <Skeleton width={64} height={7} />
            <Skeleton width={44} height={7} />
            <Skeleton width={36} height={7} />
          </span>
          <Skeleton width="96%" height={8} />
          <Skeleton width={index === 1 ? '54%' : '78%'} height={8} />
        </div>
      ))}
    </SkeletonStatus>
  )
}

function SessionSearchComponent(props: {
  transport: Transport
  projects: SessionSearchProject[]
  /** Chats whose deletion is still pending; the server can still find them. */
  hiddenThreadIds?: readonly string[] | undefined
  initialProjectPath?: string | undefined
  onSelect: (threadId: string, turnId?: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [projectPath, setProjectPath] = useState(props.initialProjectPath ?? '')
  const [provider, setProvider] = useState<ProviderId | ''>('')
  const [results, setResults] = useState<SessionSearchResult[]>([])
  const [resultScope, setResultScope] = useState<string>()
  const [pageCursor, setNextCursor] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string>()
  const [retry, setRetry] = useState(0)
  const [selectedKey, setSelectedKey] = useState<string>()
  const revision = useRef(0)
  const input = useRef<HTMLInputElement>(null)
  const resultList = useRef<HTMLDivElement>(null)
  const term = query.trim()
  const terms = useMemo(() => searchTerms(term), [term])
  const searchable = terms.length > 0
  const indexTitles = useMemo(createSessionTitleIndexer, [])
  const titleIndex = useMemo(() => indexTitles(props.projects), [indexTitles, props.projects])
  const library = useMemo(
    () => new Map(titleIndex.map((entry) => [entry.threadId, entry])),
    [titleIndex],
  )
  const scope = JSON.stringify([term, projectPath, provider])
  const currentPage = resultScope === scope
  const nextCursor = currentPage ? pageCursor : null
  // Typing one more character searches only the previous matches.
  const searchTitles = useMemo(createSessionTitleSearcher, [])

  // The project list is replaced on every chat status change. The choices depend only on
  // each project's path and name, in order, so they are kept while those are the same.
  const projectChoices = useRef<{ value: string; label: string }[]>([])
  const projectOptions = useMemo(() => {
    if (!sameProjectChoices(projectChoices.current, props.projects)) {
      projectChoices.current = [
        { value: '', label: 'All projects' },
        ...props.projects.map((project) => ({
          value: project.path,
          label: projectLabel(project),
        })),
      ]
    }
    return projectChoices.current
  }, [props.projects])
  const projectFilter = useMemo(
    () => (
      <AppSelect
        ariaLabel="Project"
        value={projectPath}
        onChange={setProjectPath}
        options={projectOptions}
      />
    ),
    [projectPath, projectOptions],
  )

  const availableProviders = useMemo(() => {
    const present = new Set(titleIndex.map((entry) => entry.provider))
    return PROVIDERS.filter((id) => present.has(id)).map((id) => ({
      id,
      label: providerDisplayName(id),
    }))
  }, [titleIndex])

  const sources = useMemo(() => {
    const presentations = new Map<string, ProviderPresentation>()
    for (const entry of titleIndex) {
      if (entry.provider === 'acp' && entry.agent) {
        presentations.set(`${entry.projectPath}\0${entry.threadId}`, agentPresentation(entry.agent))
      }
    }
    return presentations
  }, [titleIndex])

  const titleResults = useMemo<DisplaySearchResult[]>(() => {
    if (!searchable) {
      // An empty box holds on to nothing: the searcher drops the last query's index and matches.
      searchTitles(titleIndex, [])
      return []
    }
    return searchTitles(titleIndex, terms, {
      ...(projectPath ? { projectPath } : {}),
      ...(provider ? { provider } : {}),
      limit: MAX_TITLE_RESULTS,
    }).map((entry) => ({
      key: `title:${JSON.stringify([entry.projectPath, entry.threadId])}`,
      kind: 'title',
      projectName: entry.projectName,
      threadId: entry.threadId,
      threadTitle: entry.threadTitle,
      provider: entry.provider,
      source: sources.get(`${entry.projectPath}\0${entry.threadId}`),
      createdAt: entry.createdAt,
      turnId: undefined,
      titleParts: highlightText(entry.threadTitle, terms),
      snippet: undefined,
    }))
  }, [projectPath, provider, searchTitles, searchable, sources, terms, titleIndex])

  const { hiddenThreadIds } = props
  const displayResults = useMemo<DisplaySearchResult[]>(() => {
    const legacyOccurrences = new Map<string, number>()
    const hidden = new Set(hiddenThreadIds)
    const content: DisplaySearchResult[] = []
    for (const result of results) {
      if (hidden.has(result.threadId)) continue
      const entry = library.get(result.threadId)
      if (
        entry &&
        ((provider && provider !== entry.provider) ||
          (projectPath && projectPath !== entry.projectPath))
      )
        continue
      const title = entry?.threadTitle ?? result.threadTitle
      content.push({
        key: contentResultKey(result, legacyOccurrences),
        kind: 'content',
        projectName: entry?.projectName ?? result.projectName,
        threadId: result.threadId,
        threadTitle: title,
        provider: entry?.provider ?? result.provider,
        source: sources.get(`${entry?.projectPath ?? result.projectPath}\0${result.threadId}`),
        createdAt: result.createdAt,
        turnId: result.turnId,
        titleParts: [{ text: title, highlighted: false }],
        snippet: result.snippet,
      })
    }
    return [...titleResults, ...content]
  }, [hiddenThreadIds, results, sources, titleResults, library, provider, projectPath])
  const selected = useMemo(() => {
    if (displayResults.length === 0) return -1
    const index = displayResults.findIndex((result) => result.key === selectedKey)
    return index >= 0 ? index : 0
  }, [displayResults, selectedKey])

  const pageSize = useRef(20)
  const lastView = useRef({ library, titleResults, scope })
  useLayoutEffect(() => {
    const previous = lastView.current
    lastView.current = { library, titleResults, scope }
    if (previous.scope !== scope || previous.library === library) return
    const withdrawn = ({ threadId }: { threadId: string }) =>
      withdrewHit(threadId, previous.library, library, projectPath, provider)
    const retained = currentPage ? results.filter((hit) => !withdrawn(hit)) : results
    if (retained.length === results.length && !previous.titleResults.some(withdrawn)) return
    revision.current += 1
    if (currentPage) {
      pageSize.current = Math.max(pageSize.current, results.length)
      if (retained.length !== results.length) setResults(retained)
    }
    setRetry((value) => value + 1)
  }, [scope, library, titleResults, projectPath, provider, currentPage, results])

  useEffect(() => {
    pageSize.current = 20
    setSelectedKey(undefined)
  }, [scope])

  useEffect(() => input.current?.focus(), [])

  useEffect(() => {
    if (provider && !availableProviders.some((entry) => entry.id === provider)) setProvider('')
  }, [availableProviders, provider])

  // A project removed while search is open (in another window, for one) takes its filter with
  // it: the picker no longer lists it, and nothing would match under it. A path that has not
  // been listed yet is left alone.
  const listedProjectFilter = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!projectPath) return
    if (props.projects.some((project) => project.path === projectPath)) {
      listedProjectFilter.current = projectPath
    } else if (listedProjectFilter.current === projectPath) {
      listedProjectFilter.current = undefined
      setProjectPath('')
    }
  }, [projectPath, props.projects])

  // The search below while it is scheduled or waiting for its answer. Reading on waits for it:
  // the render that schedules a refresh still shows the old page's cursor as current.
  const pendingSearch = useRef<number | undefined>(undefined)
  useEffect(() => {
    const current = ++revision.current
    readOnFrom.current = undefined
    setError(undefined)
    setLoadingMore(false)
    if (!term || !searchable) {
      setResultScope(undefined)
      setResults([])
      setSearching(false)
      return
    }

    setSearching(true)
    pendingSearch.current = current
    const timer = window.setTimeout(async () => {
      const libraryAtRequest = lastView.current.library
      const hits: SessionSearchResult[] = []
      let cursor: string | null = null
      try {
        // Refresh as much as the reader loaded, within the server's 100-row request limit.
        for (let remaining = pageSize.current; remaining > 0; remaining -= 100) {
          const page: ResultOf<'search.sessions'> = await props.transport.request(
            'search.sessions',
            {
              query: term,
              limit: Math.min(remaining, 100),
              ...(cursor ? { cursor } : {}),
              ...(projectPath ? { projectPath } : {}),
              ...(provider ? { provider } : {}),
            },
          )
          if (revision.current !== current) return
          hits.push(...page.results)
          cursor = page.nextCursor
          if (!cursor) break
        }
        if (
          hits.some(({ threadId }) =>
            withdrewHit(
              threadId,
              libraryAtRequest,
              lastView.current.library,
              projectPath,
              provider,
            ),
          )
        ) {
          setRetry((value) => value + 1)
          return
        }
        setResultScope(scope)
        setResults(hits)
        setNextCursor(cursor)
      } catch (cause) {
        if (revision.current === current) {
          setResultScope(undefined)
          setResults([])
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      } finally {
        if (pendingSearch.current === current) pendingSearch.current = undefined
        if (revision.current === current) setSearching(false)
      }
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      if (pendingSearch.current === current) pendingSearch.current = undefined
      if (revision.current === current) revision.current += 1
    }
  }, [props.transport, term, searchable, projectPath, provider, retry, scope])

  useEffect(() => {
    if (selectedKey && !displayResults.some((result) => result.key === selectedKey)) {
      setSelectedKey(displayResults[0]?.key)
    }
  }, [displayResults, selectedKey])

  useEffect(() => {
    resultList.current
      ?.querySelector<HTMLElement>(`[data-search-index="${selected}"]`)
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [displayResults.length, selected])

  // A click and reading on can both start from one render, before either has shown Loading.
  const pageRequest = useRef<number | undefined>(undefined)
  const loadMore = async (limit = 20) => {
    if (!nextCursor || loadingMore || searching) return
    const libraryAtRequest = library
    const current = revision.current
    if (pageRequest.current === current) return
    pageRequest.current = current
    setLoadingMore(true)
    setError(undefined)
    try {
      const page = await props.transport.request('search.sessions', {
        query: term,
        cursor: nextCursor,
        limit,
        ...(projectPath ? { projectPath } : {}),
        ...(provider || undefined ? { provider: provider || undefined } : {}),
      })
      if (revision.current !== current) return
      if (
        page.results.some(({ threadId }) =>
          withdrewHit(threadId, libraryAtRequest, lastView.current.library, projectPath, provider),
        )
      ) {
        pageSize.current = Math.max(20, results.length + page.results.length)
        setRetry((value) => value + 1)
        return
      }
      setResults((existing) => [...existing, ...page.results])
      setNextCursor(page.nextCursor)
    } catch (cause) {
      if (revision.current === current)
        setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (pageRequest.current === current) pageRequest.current = undefined
      if (revision.current === current) setLoadingMore(false)
    }
  }

  // A page can hold nothing but chats that wait for Undo. More results follow it, so nothing
  // is claimed about them yet: the next pages are read until a row shows or the results end.
  // Each cursor is read on from once, so a server repeating a cursor cannot loop.
  const readOnFrom = useRef<string | undefined>(undefined)
  const readOn = useRef(loadMore)
  readOn.current = loadMore
  const nothingShown = displayResults.length === 0
  useEffect(() => {
    if (!nothingShown || !nextCursor || searching || loadingMore || error) return
    if (pendingSearch.current !== undefined || readOnFrom.current === nextCursor) return
    readOnFrom.current = nextCursor
    void readOn.current(100)
  }, [nothingShown, nextCursor, searching, loadingMore, error])

  const choose = (result: DisplaySearchResult | undefined) => {
    if (!result) return
    if (result.kind === 'content' && !currentPage) return
    props.onSelect(result.threadId, result.turnId)
  }

  return (
    <div
      className="command-palette session-search"
      role="dialog"
      aria-modal="true"
      aria-label="Search all chats"
      onKeyDown={(event) => {
        if (isComposingKey(event)) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          props.onClose()
          return
        }
        if (event.key !== 'Tab') return

        const focusable = focusableElements(event.currentTarget)
        const currentIndex = focusable.findIndex((element) => element === document.activeElement)
        const atBoundary =
          currentIndex < 0 ||
          (event.shiftKey ? currentIndex === 0 : currentIndex === focusable.length - 1)
        if (!atBoundary) return
        event.preventDefault()
        ;(focusable[event.shiftKey ? focusable.length - 1 : 0] ?? event.currentTarget).focus()
      }}
    >
      <button
        className="command-palette__scrim"
        onClick={props.onClose}
        aria-label="Close search"
        tabIndex={-1}
      />
      <div className="command-palette__panel session-search__panel">
        <div className="command-palette__search">
          <Search size={15} aria-hidden />
          <input
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (isComposingKey(event)) return
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                if (displayResults.length === 0) return
                const direction = event.key === 'ArrowDown' ? 1 : -1
                const next = (selected + direction + displayResults.length) % displayResults.length
                setSelectedKey(displayResults[next]?.key)
              } else if (event.key === 'Home' && displayResults.length > 0) {
                event.preventDefault()
                setSelectedKey(displayResults[0]?.key)
              } else if (event.key === 'End' && displayResults.length > 0) {
                event.preventDefault()
                setSelectedKey(displayResults.at(-1)?.key)
              } else if (isConfirmEnter(event)) {
                event.preventDefault()
                choose(displayResults[selected])
              }
            }}
            placeholder="Search every chat…"
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-label="Search every chat"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="session-search-results"
            aria-activedescendant={
              displayResults[selected] ? `session-search-result-${selected}` : undefined
            }
          />
          {searching ? <LoaderCircle className="session-search__spinner" aria-hidden /> : null}
          <button className="icon-btn icon-btn--always" onClick={props.onClose} aria-label="Close">
            <X size={13} aria-hidden />
          </button>
        </div>
        <div className="session-search__filters">
          <label>
            <span>Project</span>
            {projectFilter}
          </label>
          <label>
            <span>Agent</span>
            <AppSelect
              ariaLabel="Agent"
              value={provider}
              onChange={setProvider}
              options={[
                { value: '', label: 'All agents' },
                ...availableProviders.map((entry) => ({
                  value: entry.id,
                  label: entry.label,
                })),
              ]}
            />
          </label>
        </div>
        <div
          ref={resultList}
          className="session-search__results"
          id="session-search-results"
          role="listbox"
          aria-label="Search results"
          aria-busy={searching}
        >
          {error ? (
            <div className="session-search__state" role="alert">
              <span>{error}</span>
              <button className="ghost" onClick={() => setRetry((value) => value + 1)}>
                Retry
              </button>
            </div>
          ) : null}
          {!term ? (
            <div className="session-search__intro">
              <Search size={28} strokeWidth={1.5} aria-hidden />
              <h2>Find a past conversation</h2>
              <p>Search chat titles, messages, commands, and tool output across projects.</p>
            </div>
          ) : !searchable ? (
            <p className="command-palette__empty">Type a letter or number to search.</p>
          ) : (
            <>
              {displayResults.map((result, index) => {
                const startsGroup = index === 0 || displayResults[index - 1]?.kind !== result.kind
                return (
                  <div key={result.key} role="presentation">
                    {startsGroup ? (
                      <p className="session-search__group">
                        {result.kind === 'title' ? 'Chats' : 'Messages and output'}
                      </p>
                    ) : null}
                    <button
                      id={`session-search-result-${index}`}
                      data-search-index={index}
                      className={`session-search__result ${index === selected ? 'is-selected' : ''}`}
                      onClick={() => choose(result)}
                      onMouseEnter={() => setSelectedKey(result.key)}
                      onFocus={() => setSelectedKey(result.key)}
                      role="option"
                      aria-selected={index === selected}
                      aria-label={`${result.threadTitle}, ${result.kind === 'title' ? 'title match, ' : ''}${result.projectName}, ${resultProviderLabel(result)}`}
                    >
                      <span className="session-search__title">
                        {renderHighlightedParts(result.titleParts)}
                      </span>
                      <span className="session-search__meta">
                        {result.kind === 'title' ? (
                          <span className="session-search__match-kind">Title match</span>
                        ) : null}
                        <span>{result.projectName}</span>
                        <span aria-hidden>·</span>
                        <SourceIdentity
                          presentation={resultSourcePresentation(result)}
                          density="compact"
                        />
                        <time
                          dateTime={new Date(result.createdAt).toISOString()}
                          title={new Date(result.createdAt).toLocaleString()}
                        >
                          {formatResultDate(result.createdAt)}
                        </time>
                      </span>
                      {result.snippet ? (
                        <span className="session-search__snippet">
                          {renderHighlightedParts(result.snippet)}
                        </span>
                      ) : null}
                    </button>
                  </div>
                )
              })}
              {searching && displayResults.length === 0 ? <SessionSearchSkeleton /> : null}
              {!searching && !loadingMore && !error && !nextCursor && nothingShown ? (
                <p className="command-palette__empty" role="status">
                  No matches found.
                </p>
              ) : null}
              {nextCursor ? (
                <button
                  className="ghost session-search__more"
                  disabled={loadingMore || searching}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? 'Loading…' : 'Load more results'}
                </button>
              ) : null}
            </>
          )}
        </div>
        {searchable && displayResults.length > 0 ? (
          <div className="session-search__footer" role="status">
            <span>
              {searching ? 'Updating…' : `${displayResults.length}${nextCursor ? '+' : ''} shown`}
            </span>
            <span className="session-search__keys">
              <kbd>↑</kbd>
              <kbd>↓</kbd> navigate <kbd>↵</kbd> open
            </span>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function focusableElements(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !element.closest('[hidden], [inert], [aria-hidden="true"]'),
  )
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function projectLabel(project: SessionSearchProject): string {
  return project.name ?? basename(project.path)
}

/** Whether the choices already list exactly these projects, by path and name, in this order. */
function sameProjectChoices(
  choices: readonly { value: string; label: string }[],
  projects: readonly SessionSearchProject[],
): boolean {
  if (choices.length !== projects.length + 1) return false
  for (let index = 0; index < projects.length; index += 1) {
    const choice = choices[index + 1]!
    const project = projects[index]!
    if (choice.value !== project.path || choice.label !== projectLabel(project)) return false
  }
  return true
}

function contentResultKey(
  result: SessionSearchResult,
  legacyOccurrences: Map<string, number>,
): string {
  if (result.resultId) return `content:id:${result.resultId}`

  const identity = JSON.stringify([
    result.projectPath,
    result.projectName,
    result.threadId,
    result.threadTitle,
    result.turnId,
    result.provider,
    result.createdAt,
    result.snippet.map((part) => [part.text, part.highlighted]),
  ])
  const occurrence = legacyOccurrences.get(identity) ?? 0
  legacyOccurrences.set(identity, occurrence + 1)
  return `content:legacy:${JSON.stringify([identity, occurrence])}`
}

function resultSourcePresentation(result: DisplaySearchResult): ProviderPresentation {
  if (result.source) return result.source
  return sourcePresentation({
    provider: result.provider,
  })
}

function resultProviderLabel(result: DisplaySearchResult): string {
  return resultSourcePresentation(result).label
}

function searchTerms(query: string): string[] {
  return [...new Set(query.normalize('NFKC').toLowerCase().match(SEARCH_TOKEN) ?? [])]
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * Folds `text` the way the title index does and maps each folded code unit
 * back to the grapheme it came from. Folding can change the length ("İ"
 * lowercases to two code units, fullwidth letters fold to ASCII), so folded
 * offsets cannot slice the original title directly.
 */
function foldWithSourceOffsets(text: string) {
  let folded = ''
  const starts: number[] = []
  const ends: number[] = []
  for (const { segment, index } of GRAPHEMES.segment(text)) {
    const piece = segment.normalize('NFKC').toLowerCase()
    folded += piece
    for (let offset = 0; offset < piece.length; offset += 1) {
      starts.push(index)
      ends.push(index + segment.length)
    }
  }
  return { folded: matchEitherSigma(folded), starts, ends }
}

/**
 * Lowercasing one grapheme at a time cannot see where a word ends, so "Σ"
 * always becomes "σ" where the whole title would give final "ς".
 */
function matchEitherSigma(value: string): string {
  return value.replaceAll('ς', 'σ')
}

function highlightText(text: string, terms: string[]): SearchSnippetPart[] {
  const { folded, starts, ends } = foldWithSourceOffsets(text)
  const ranges: Array<{ start: number; end: number }> = []
  for (const term of terms) {
    const needle = matchEitherSigma(term)
    let from = 0
    for (;;) {
      const start = folded.indexOf(needle, from)
      if (start < 0) break
      ranges.push({ start: starts[start]!, end: ends[start + needle.length - 1]! })
      from = start + needle.length
    }
  }
  if (ranges.length === 0) return [{ text, highlighted: false }]

  ranges.sort((left, right) => left.start - right.start || left.end - right.end)
  const merged: Array<{ start: number; end: number }> = []
  for (const range of ranges) {
    const previous = merged.at(-1)
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end)
    else merged.push({ ...range })
  }

  const parts: SearchSnippetPart[] = []
  let cursor = 0
  for (const range of merged) {
    if (range.start > cursor)
      parts.push({ text: text.slice(cursor, range.start), highlighted: false })
    parts.push({ text: text.slice(range.start, range.end), highlighted: true })
    cursor = range.end
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), highlighted: false })
  return parts
}

function renderHighlightedParts(parts: SearchSnippetPart[]) {
  return parts.map((part, index) =>
    part.highlighted ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
  )
}

function formatResultDate(timestamp: number): string {
  const date = new Date(timestamp)
  const today = new Date()
  if (sameDate(date, today)) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  }
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (sameDate(date, yesterday)) return 'Yesterday'
  return date.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(!(date.getFullYear() === today.getFullYear()) ? { year: 'numeric' } : {}),
  })
}

function sameDate(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  )
}

export const SessionSearch = memo(SessionSearchComponent)
