/**
 * Choosing which saved chats to bring in (the owner: "i woudlnt want to import everything ...
 * make it better so i can import certain things"). One component, used by Settings › Import
 * chats (settings/ImportChats.tsx), which the sidebar's first-start card opens, and by the
 * first-start flow as one of its steps.
 *
 * What was found, by agent with counts and inside an agent by folder with its count and the
 * day of its newest chat; a folder opens to its single chats. A search, and a time window
 * (last 7 days, last 30 days, this year, everything). Ticks on an agent, a folder or a chat;
 * a running total; nothing is brought in until Bring in is pressed. The list is virtual, so a
 * history of hundreds of folders stays fast. Progress while it runs, a done state, and Bring
 * in more. The list logic lives in picker.ts.
 *
 * Styles: styles/features/import-picker.css; the field, buttons and segments are Settings'.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { Agent, ImportJob } from '@yolren/contracts'
import { logoFor, useAgents } from '../../agents'
import { RunningIcon, SearchIcon } from '../../icons'
import { CheckIcon, ChevronIcon } from '../../pages/NavIcons'
import { possessive } from '../../possessive'
import { PRODUCT_NAME } from '../../product'
import { ProviderLogo } from '../../ProviderLogo'
import { Segments } from '../../Settings'
import { scanImports, startImport, stopImport, useImports } from './imports'
import {
  dayOf,
  firstBelow,
  flipped,
  groupsOf,
  idsIn,
  newestOf,
  offsetsOf,
  placeOf,
  ROW_HEIGHT,
  spanHasChats,
  SPANS,
  windowOf,
  type Mark,
  type Row,
  type Span,
} from './picker'
import '../../styles/features/import-picker.css'

/**
 * What is ticked when the list first opens. The owner's call (see the report):
 * `none` nothing (the default: the owner did not want everything brought in; the quick picks tick
 * with one click), `recent` the last 30 days of every agent, `all` everything.
 */
export type ImportPreset = 'recent' | 'none' | 'all'

export type ImportPickerProps = {
  /** What is ticked at first. Default `none`. */
  preset?: ImportPreset
  /** A second button beside Bring in, such as the first-start flow's "Skip". */
  onSkip?: () => void
  /** Its words. Default "Not now". */
  skipLabel?: string
  /** Once an import this picker started has finished. */
  onFinished?: (job: ImportJob) => void
  /** The list's height in pixels. Default 360. */
  listHeight?: number
  /** For a host that draws the main action itself (the first-start flow): the picker leaves
      out its own buttons and tells the host what Bring in would do, whenever that changes. */
  onActions?: (actions: PickerActions) => void
}

export type PickerActions = {
  /** The main action's words: "Bring in 12 chats", or "Bring in" with nothing chosen. */
  label: string
  /** Off while it looks, while it runs and with nothing chosen. */
  disabled: boolean
  bring: () => void
  /** An import this picker started (or found running) has finished. */
  done: boolean
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`

const OVERSCAN = 6

/** The time choice reads after "From". */
const SHORT_SPAN: Record<Span, string> = {
  week: '7 days',
  month: '30 days',
  year: 'This year',
  all: 'All time',
}

/** "Couldn’t read Claude Code’s chats yet. Trying again." The engine asks again by itself. */
export function unreadLine(names: readonly string[]): string {
  const whose =
    names.length === 1
      ? `${possessive(names[0]!)} chats`
      : `the chats of ${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  return `Couldn’t read ${whose} yet. Trying again.`
}
export function ImportPicker({
  preset = 'none',
  onSkip,
  skipLabel = 'Not now',
  onFinished,
  listHeight = 360,
  onActions,
}: ImportPickerProps) {
  const imports = useImports()
  const groups = useMemo(() => groupsOf(imports), [imports])
  const [now] = useState(() => Date.now())
  // The window asked for; none at first: the list opens on the narrowest window with chats.
  const [asked, setSpan] = useState<Span | null>(preset === 'recent' ? 'month' : null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  // Ids ticked; filled once with the preset as soon as the scan has finished.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set())
  // Per source, once its listing is in: a source that could not be read at first and lists
  // later gets the preset too.
  const seeded = useRef<ReadonlySet<string>>(new Set())
  const looking = !imports.known || imports.scanning
  if (!looking) {
    const fresh = groups.filter(
      (agent) => agent.source.state === 'ready' && !seeded.current.has(agent.source.id),
    )
    if (fresh.length) {
      seeded.current = new Set([...seeded.current, ...fresh.map((agent) => agent.source.id)])
      if (preset !== 'none') setChosen((was) => flipped(was, idsIn(fresh, -Infinity), true))
    }
  }
  const unread = imports.sources.filter((source) => source.state === 'failed')

  // Opened again: look again, so what came in elsewhere drops out of the list.
  const rescanned = useRef(false)
  useEffect(() => {
    if (rescanned.current) return
    rescanned.current = true
    if (imports.known && !imports.scanning) scanImports()
  }, [imports.known, imports.scanning])

  const newestAt = useMemo(() => newestOf(groups), [groups])
  const spans = useMemo(
    () =>
      SPANS.map((one) => ({
        id: one.id,
        label: SHORT_SPAN[one.id],
        disabled: !spanHasChats(one.id, newestAt, now),
      })),
    [newestAt, now],
  )
  // The folders and chats one by one: only for whoever opens them.
  const [detail, setDetail] = useState(false)
  const { span, listing } = useMemo(
    () => windowOf(groups, { span: asked, now, query, chosen, open }),
    [groups, asked, now, query, chosen, open],
  )
  // Each agent's switch reads its row; the list below draws folders and chats only, each
  // folder with its agent's mark.
  const { agentRows, listRows } = useMemo(() => {
    const agentRows = new Map<string, Extract<Row, { kind: 'agent' }>>()
    const listRows: Row[] = []
    for (const row of listing.rows)
      if (row.kind === 'agent') agentRows.set(row.key, row)
      else listRows.push(row)
    return { agentRows, listRows }
  }, [listing])
  const agents = useAgents()
  // The agent's own entry carries its logo key; an agent not listed gets its mark by id.
  const logoOf = (id: string) =>
    logoFor(agents.agents.find((agent) => agent.id === id) ?? { id: id as Agent['id'] })

  const job = imports.job
  const running = job?.state === 'running'
  // A run seen here (started here, or already under way when the list opened) ends on its done state.
  const [started, setStarted] = useState(false)
  if (running && !started) setStarted(true)
  const finished = started && job?.state === 'finished' ? job : undefined
  const told = useRef<ImportJob | undefined>(undefined)
  useEffect(() => {
    if (!finished || told.current === finished) return
    told.current = finished
    onFinished?.(finished)
  }, [finished, onFinished])

  // What the last Bring in sent, so a stopped import can bring in the rest (the server skips what came in).
  const sent = useRef<string[]>([])
  const bring = (ids = listing.chosen) => {
    if (!ids.length) return
    setStarted(true)
    told.current = undefined
    sent.current = ids
    startImport(ids)
  }
  const more = () => {
    setStarted(false)
    setChosen(new Set())
    scanImports()
  }

  const bringLabel = listing.chosen.length
    ? `Bring in ${plural(listing.chosen.length, 'chat')}`
    : 'Bring in'
  const bringOff = looking || running || listing.chosen.length === 0
  const bringNow = useRef(bring)
  bringNow.current = bring
  const toldActions = useRef('')
  useEffect(() => {
    if (!onActions) return
    const key = `${bringLabel}|${bringOff}|${!!finished}`
    if (toldActions.current === key) return
    toldActions.current = key
    onActions({
      label: bringLabel,
      disabled: bringOff,
      bring: () => bringNow.current(),
      done: !!finished,
    })
  })

  const total = groups.reduce((sum, agent) => sum + agent.chats, 0)
  const found = `${plural(total, 'chat')} found`

  if (finished) {
    return (
      <div className="yl-ip" data-state="done">
        <p className="yl-ip__done" aria-live="polite">
          {finished.stopped ? 'Stopped. ' : ''}
          Brought in {plural(finished.imported, 'chat')}
          {finished.projects.length > 0
            ? `, with ${plural(finished.projects.length, 'new project')}`
            : ''}
          . They are in your chat list.
        </p>
        {finished.failed > 0 && (
          <p className="yl-set__note yl-set__note--error">
            {plural(finished.failed, 'chat')} could not be read
            {finished.failedChats?.length
              ? `: ${finished.failedChats.map((one) => one.title).join(', ')}${finished.failed > finished.failedChats.length ? ' and more' : ''}`
              : ''}
            .
          </p>
        )}
        {!onActions && (
          <div className="yl-ip__foot">
            <span className="yl-ip__total" />
            {onSkip && (
              <button className="yl-set__btn" onClick={onSkip}>
                {skipLabel}
              </button>
            )}
            {finished.stopped ? (
              // One way on after a stop: the chats it did not reach, still listed.
              <button
                className="yl-set__btn"
                data-ink=""
                onClick={() => {
                  const left = new Set(
                    imports.chats.filter((chat) => !chat.imported).map((chat) => chat.id),
                  )
                  bring(sent.current.filter((id) => left.has(id)))
                }}
              >
                Bring in the rest
              </button>
            ) : (
              <button className="yl-set__btn" onClick={more}>
                Bring in more
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="yl-ip" data-state={running ? 'running' : looking ? 'looking' : 'ready'}>
      <p className="yl-ip__about">
        {PRODUCT_NAME} only reads them. Nothing changes where they are.
      </p>
      {groups.length > 0 && (
        <div className="yl-ip__agents" role="group" aria-label="Agents" inert={running}>
          {groups.map((agent) => {
            const row = agentRows.get(agent.source.id)
            const shown = row?.shown ?? 0
            const mark = row?.mark ?? 'none'
            const on = mark !== 'none'
            const picked = row ? row.ids.filter((id) => chosen.has(id)).length : 0
            return (
              <button
                key={agent.source.id}
                className="yl-ip__agent yl-hov"
                role="switch"
                aria-checked={on}
                disabled={shown === 0}
                onClick={() => setChosen((was) => flipped(was, idsIn([agent], -Infinity), !on))}
              >
                <span className="yl-ip__logo">
                  <ProviderLogo src={logoOf(agent.source.agent ?? agent.source.id)} />
                </span>
                <span className="yl-ip__name">{agent.source.name}</span>
                <span className="yl-ip__count" data-none={shown === 0 ? '' : undefined}>
                  {shown === 0
                    ? 'None in this time'
                    : mark === 'some'
                      ? `${picked.toLocaleString('en-US')} of ${plural(shown, 'chat')}`
                      : plural(shown, 'chat')}
                </span>
                <span className="yl-switch" data-on={on ? '' : undefined} aria-hidden />
              </button>
            )
          })}
        </div>
      )}
      {groups.length > 0 && (
        <div className="yl-ip__when" inert={running}>
          <span className="yl-ip__when-label">From</span>
          <Segments value={span} options={spans} onChange={setSpan} label="Time" />
        </div>
      )}
      {groups.length > 0 && (
        <button
          className="yl-ip__more yl-hov"
          aria-expanded={detail}
          onClick={() => {
            if (detail) setQuery('')
            setDetail(!detail)
          }}
        >
          Choose folders and chats
          <ChevronIcon size={14} />
        </button>
      )}
      {detail && (
        <label className="yl-ip__find" inert={running}>
          <SearchIcon size={14} />
          <input
            className="yl-ip__query"
            type="search"
            value={query}
            placeholder="Search folders and chats"
            aria-label="Search folders and chats"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      )}
      {(detail || (groups.length === 0 && !looking)) && (
        <VirtualRows
          rows={listRows}
          height={groups.length === 0 ? undefined : listHeight}
          now={now}
          inert={running}
          logoOf={logoOf}
          empty={
            looking
              ? null
              : total === 0
                ? // "Left" only once something was brought in; on a first start nothing ever was.
                  job || imports.chats.some((one) => one.imported)
                  ? 'No chats left to bring in.'
                  : 'No chats found on this computer.'
                : query.trim()
                  ? 'Nothing matches the search.'
                  : 'No chats in this time.'
          }
          onProject={(row, on) => setChosen((was) => flipped(was, row.ids, on))}
          onChat={(id, on) => setChosen((was) => flipped(was, [id], on))}
          onOpen={(key) =>
            setOpen((was) => {
              const next = new Set(was)
              if (!next.delete(key)) next.add(key)
              return next
            })
          }
        />
      )}

      {imports.failed && <p className="yl-set__note yl-set__note--error">{imports.failed}</p>}
      {unread.length > 0 && (
        <p className="yl-ip__unread" aria-live="polite">
          <RunningIcon kind="chase" /> {unreadLine(unread.map((source) => source.name))}
        </p>
      )}

      {running && job ? (
        <div className="yl-ip__run" aria-live="polite">
          <div className="yl-limit">
            <div className="yl-limit__top">
              <span>Bringing in chats</span>
              <span className="yl-limit__value">
                {job.done.toLocaleString('en-US')} of {job.total.toLocaleString('en-US')}
              </span>
            </div>
            <span
              className="yl-limit__track"
              role="progressbar"
              aria-label="Bringing in chats"
              aria-valuenow={job.done}
              aria-valuemin={0}
              aria-valuemax={job.total}
            >
              <span
                className="yl-limit__fill"
                style={{ width: `${job.total ? (job.done / job.total) * 100 : 0}%` }}
              />
            </span>
          </div>
          <div className="yl-ip__foot">
            <span className="yl-ip__total">You can stop and bring in the rest later.</span>
            <button className="yl-set__btn" onClick={stopImport}>
              Stop
            </button>
          </div>
        </div>
      ) : (
        <div className="yl-ip__foot">
          <span className="yl-ip__total" aria-live="polite">
            {looking ? (
              <>
                <RunningIcon kind="chase" /> Looking for chats… {total > 0 ? `${found} so far` : ''}
              </>
            ) : listing.chosen.length ? (
              `${plural(listing.chosen.length, 'chat')} from ${plural(listing.folders, 'project')}`
            ) : (
              'Nothing chosen'
            )}
          </span>
          {!onActions && onSkip && (
            <button className="yl-set__btn" onClick={onSkip}>
              {skipLabel}
            </button>
          )}
          {!onActions && (
            <button
              className="yl-set__btn"
              data-ink=""
              disabled={looking || running || listing.chosen.length === 0}
              onClick={() => bring()}
            >
              {listing.chosen.length
                ? `Bring in ${plural(listing.chosen.length, 'chat')}`
                : 'Bring in'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function Tick({ mark }: { mark: Mark }) {
  return (
    <span className="yl-ip__tick" data-mark={mark} aria-hidden>
      {mark === 'all' ? (
        <CheckIcon size={12} />
      ) : mark === 'some' ? (
        <span className="yl-ip__dash" />
      ) : null}
    </span>
  )
}

const ariaChecked = (mark: Mark) => (mark === 'some' ? 'mixed' : mark === 'all')

function VirtualRows({
  rows,
  height,
  now,
  inert,
  empty,
  logoOf,
  onProject,
  onChat,
  onOpen,
}: {
  rows: Row[]
  /** Absent: as tall as its words (only the empty line). */
  height: number | undefined
  now: number
  inert: boolean
  empty: string | null
  logoOf: (agent: string) => string
  onProject: (row: Extract<Row, { kind: 'project' }>, on: boolean) => void
  onChat: (id: string, on: boolean) => void
  onOpen: (key: string) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const frame = useRef(0)
  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  const { tops, height: whole } = useMemo(() => offsetsOf(rows), [rows])
  const first = Math.max(0, firstBelow(tops, rows, top) - OVERSCAN)
  let last = first
  while (last < rows.length && tops[last]! < top + (height ?? 0)) last++
  last = Math.min(rows.length, last + OVERSCAN)

  const onScroll = () => {
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      setTop(box.current?.scrollTop ?? 0)
    })
  }

  const drawn = []
  for (let i = first; i < last; i++) {
    const row = rows[i]!
    const style: CSSProperties = {
      transform: `translateY(${tops[i]}px)`,
      height: ROW_HEIGHT[row.kind],
    }
    if (row.kind === 'agent') continue
    if (row.kind === 'project') {
      const { folder } = row.project
      const { name, place } = placeOf(row.project)
      const source = row.agent.source
      drawn.push(
        <div key={`p:${row.key}`} className="yl-ip__row yl-ip__row--project" style={style}>
          <button
            className="yl-ip__hit yl-hov"
            role="checkbox"
            aria-checked={ariaChecked(row.mark)}
            onClick={() => onProject(row, row.mark !== 'all')}
          >
            <Tick mark={row.mark} />
            <span className="yl-ip__logo" title={source.name}>
              <ProviderLogo src={logoOf(source.agent ?? source.id)} />
            </span>
            <span className="yl-ip__words">
              <span className="yl-ip__name">{name}</span>
              <span className="yl-ip__about-row" title={folder.label}>
                {place}
                {folder.missing
                  ? ' · Folder not found'
                  : folder.isProject
                    ? ' · Already a project'
                    : ''}
              </span>
            </span>
            <span className="yl-ip__count">
              {row.chosen > 0 && row.chosen < row.shown
                ? `${row.chosen} of ${row.shown}`
                : plural(row.shown, 'chat')}
              <span className="yl-ip__day">{dayOf(row.project.updatedAt, now)}</span>
            </span>
          </button>
          <button
            className="yl-ip__fold yl-hov"
            aria-expanded={row.open}
            aria-label={row.open ? `Hide the chats in ${name}` : `Show the chats in ${name}`}
            onClick={() => onOpen(row.key)}
          >
            <ChevronIcon size={14} />
          </button>
        </div>,
      )
    } else {
      drawn.push(
        <div key={`c:${row.key}`} className="yl-ip__row yl-ip__row--chat" style={style}>
          <button
            className="yl-ip__hit yl-hov"
            role="checkbox"
            aria-checked={row.chosen}
            onClick={() => onChat(row.chat.id, !row.chosen)}
          >
            <Tick mark={row.chosen ? 'all' : 'none'} />
            <span className="yl-ip__name yl-ip__name--chat">
              {row.chat.title || 'Untitled chat'}
            </span>
            <span className="yl-ip__day">{dayOf(row.chat.updatedAt, now)}</span>
          </button>
        </div>,
      )
    }
  }

  if (height === undefined) return empty ? <p className="yl-ip__empty">{empty}</p> : null
  return (
    <div
      ref={box}
      className="yl-ip__list"
      style={{ height }}
      onScroll={onScroll}
      inert={inert}
      role="group"
      aria-label="Chats found"
    >
      {rows.length === 0 ? (
        empty && <p className="yl-ip__empty">{empty}</p>
      ) : (
        <div className="yl-ip__rows" style={{ height: whole }}>
          {drawn}
        </div>
      )}
    </div>
  )
}
