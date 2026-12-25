/**
 * Choosing which saved chats to bring in (the owner: "i woudlnt want to import everything ...
 * make it better so i can import certain things"). One component, used by Settings › Import
 * chats (settings/ImportChats.tsx), which the sidebar's first-start card opens, and by the
 * first-start flow as one of its steps.
 *
 * Built as the designer builds his cards (the turn's "files changed" card, the composer): a
 * paper card on a tray. On the paper one row per agent that has chats to bring (its mark, its
 * name, its count, the switch); above it the time span as a quiet line of pills with one sliding
 * thumb; in the tray "Choose chats", which opens the folders and single chats under itself, and
 * (in Settings) Import. Agents with nothing to bring are one quiet line of marks under the card.
 *
 * Import sends the chats agent by agent in the rows' order, and the server brings them in in
 * the order sent, so its done count says which row is under way: that row shows the working
 * sign and its own count, and each row turns into a check the moment its chats are in. The tray
 * says the total once. The list logic lives in picker.ts.
 *
 * Motion (styles/features/import-picker.css): counts cross-fade with the plural of their final
 * value, the thumb slides, the tray's words hand over (out first, then in). Transform and
 * opacity only; none with reduced motion.
 */
import { Fold } from '../../Fold'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import type { Agent, ImportJob, ImportsState } from '@yolren/contracts'
import { logoFor, useAgents } from '../../agents'
import { RunningIcon, SearchIcon } from '../../icons'
import { ChoiceMenu } from '../../ChoiceMenu'
import { CheckIcon, ChevronIcon } from '../../pages/NavIcons'
import { possessive } from '../../possessive'
import { ProviderLogo } from '../../ProviderLogo'
import {
  importT3Workspace,
  scanImports,
  startImport,
  stillLooking,
  stopImport,
  t3Workspace,
  useImports,
} from './imports'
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
  sinceOf,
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
  /** Agents (by id) whose chats start ticked, on top of the preset: the first start passes the
      agents the person just signed in to, so its main action is there at first sight. Nothing
      starts until Import is pressed. */
  prefer?: readonly string[]
  /** A second button beside Import, such as the first-start flow's "Skip". */
  onSkip?: () => void
  /** Its words. Default "Not now". */
  skipLabel?: string
  /** Once an import this picker started has finished. */
  onFinished?: (job: ImportJob) => void
  /** The list's height in pixels. Default 360. Opening "Choose chats" grows the picker by this
      plus the search field (48px); the card carries `data-open` while it is open. */
  listHeight?: number
  /** For a host that draws the main action itself (the first-start flow): the picker leaves
      out its own buttons and tells the host what Import would do, whenever that changes. */
  onActions?: (actions: PickerActions) => void
  /** `card` (default, Settings): the picker draws its own card. `bare`: no fill, stroke or radius
      of its own; the head and rows sit directly on the host's surface (the first start's panel). */
  surface?: 'card' | 'bare'
}

export type PickerActions = {
  /** The main action's words: "Import 12 chats", or "Import" with nothing chosen. */
  label: string
  /** Off while it looks, while it runs and with nothing chosen. */
  disabled: boolean
  bring: () => void
  /** An import this picker started (or found running) has finished. */
  done: boolean
}

const grouped = (count: number) => count.toLocaleString('en-US')
const plural = (count: number, one: string, many = `${one}s`) =>
  `${grouped(count)} ${count === 1 ? one : many}`

const OVERSCAN = 6

/** How often the card's counts may step while an import runs. */
const PACE_MS = 600

/** The marks of the agents the picker offers, for an agent the roster has not listed yet. */
const MARK_OF: Record<string, string> = {
  'claude-code': 'anthropic',
  codex: 'openai',
  grok: 'grok',
  cursor: 'cursor',
  opencode: 'opencode',
  antigravity: 'antigravity',
}

/** The time choice, short. */
const SHORT_SPAN: Record<Span, string> = {
  week: 'Last 7 days',
  month: 'Last 30 days',
  year: 'This year',
  all: 'All time',
}

/** "Grok, Cursor or Pi". */
const eitherOf = (names: readonly string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`

/** "Couldn’t read Claude Code’s chats yet. Trying again." The engine asks again by itself. */
export function unreadLine(names: readonly string[]): string {
  const whose =
    names.length === 1
      ? `${possessive(names[0]!)} chats`
      : `the chats of ${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  return `Couldn’t read ${whose} yet. Trying again.`
}

/**
 * Words that change cross-fade: the old ones leave first, the new ones (already with the plural
 * of their final value) come in. The words a screen reader or a copy gets are the current ones
 * once; the faces are drawn from their attribute.
 */
export function Swap({ text, align = 'end' }: { text: string; align?: 'start' | 'end' }) {
  const [seen, setSeen] = useState({ now: text, was: text, turn: 0 })
  if (seen.now !== text) setSeen({ now: text, was: seen.now, turn: seen.turn + 1 })
  return (
    <span className="yl-swap" data-align={align}>
      <span className="yl-swap__sr">{seen.now}</span>
      <span
        key={`in${seen.turn}`}
        className="yl-swap__face"
        data-in={seen.turn > 0 || undefined}
        data-t={seen.now}
        aria-hidden
      />
      {seen.turn > 0 && (
        <span
          key={`out${seen.turn}`}
          className="yl-swap__face yl-swap__out"
          data-t={seen.was}
          aria-hidden
        />
      )}
    </span>
  )
}

/** Arrow keys move between the controls of a group, as in a list (Tab enters and leaves it). */
function arrows(selector: string, axis: 'x' | 'y', choose = false) {
  return (event: KeyboardEvent<HTMLElement>) => {
    const back = axis === 'y' ? 'ArrowUp' : 'ArrowLeft'
    const on = axis === 'y' ? 'ArrowDown' : 'ArrowRight'
    if (event.key !== back && event.key !== on && event.key !== 'Home' && event.key !== 'End')
      return
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(selector)].filter(
      (one) => !one.disabled,
    )
    if (!items.length) return
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (at + (event.key === on ? 1 : -1) + items.length) % items.length
    event.preventDefault()
    items[next]!.focus()
    if (choose) items[next]!.click()
  }
}

/**
 * From when: one quiet trigger in the composer's own language (as its model picker: the label
 * and a small chevron), opening the designer's menu (ChoiceMenu). Spans with nothing in them are
 * left out of the menu.
 */
function SpanTrigger({
  value,
  options,
  onChange,
}: {
  value: Span
  options: { id: Span; label: string; disabled: boolean }[]
  onChange: (span: Span) => void
}) {
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [fromKeys, setFromKeys] = useState(false)
  const label = options.find((one) => one.id === value)?.label ?? ''
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="yl-ip__when"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`From when: ${label}`}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown')
            setFromKeys(true)
        }}
        onPointerDown={() => setFromKeys(false)}
        onClick={() => setOpen(!open)}
      >
        <Swap text={label} align="start" />
        <ChevronIcon size={14} />
      </button>
      <ChoiceMenu
        open={open}
        fromKeys={fromKeys}
        anchor={anchor}
        label="From when"
        width={168}
        choices={options
          .filter((one) => !one.disabled)
          .map((one) => ({ id: one.id, label: one.label, icon: null }))}
        value={value}
        onPick={(id) => {
          onChange(id as Span)
          setOpen(false)
        }}
        onClose={(returnFocus) => {
          setOpen(false)
          if (returnFocus) anchor.current?.focus()
        }}
      />
    </>
  )
}

/** One agent as the card shows it; kept from the moment Import was pressed while it runs. */
type AgentLine = {
  id: string
  name: string
  logo: string
  /** Chats in the time span. */
  shown: number
  /** Of those, chosen. */
  picked: number
  mark: Mark
}

/** Where a row stands while it brings in and after. */
type RunState = { kind: 'queued' | 'active' | 'in'; done: number; of: number } | null

export function ImportPicker({
  preset = 'none',
  prefer,
  onSkip,
  skipLabel = 'Not now',
  onFinished,
  listHeight = 360,
  onActions,
  surface = 'card',
}: ImportPickerProps) {
  const imports = useImports()
  const groups = useMemo(() => groupsOf(imports), [imports])
  const [now] = useState(() => Date.now())
  // The window asked for; none at first: the list opens on the narrowest window in which every
  // agent with chats has some (so no agent opens on "none"), set once the scan is in.
  const [asked, setSpan] = useState<Span | null>(preset === 'recent' ? 'month' : null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  // Ids ticked; filled once with the preset as soon as the scan has finished.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set())
  // Per source, once its listing is in: a source that could not be read at first and lists
  // later gets the preset too.
  const seeded = useRef<ReadonlySet<string>>(new Set())
  const looking = stillLooking(imports)
  if (!looking && imports.known) {
    const fresh = groups.filter(
      (agent) => agent.source.state === 'ready' && !seeded.current.has(agent.source.id),
    )
    if (fresh.length) {
      seeded.current = new Set([...seeded.current, ...fresh.map((agent) => agent.source.id)])
      if (preset !== 'none') setChosen((was) => flipped(was, idsIn(fresh, -Infinity), true))
      else if (prefer?.length) {
        const mine = fresh.filter((agent) => prefer.includes(agent.source.agent ?? agent.source.id))
        if (mine.length) setChosen((was) => flipped(was, idsIn(mine, -Infinity), true))
      }
      if (asked === null && groups.length) {
        const every = SPANS.find((one) =>
          groups.every((agent) => agent.updatedAt >= sinceOf(one.id, now)),
        )
        if (every) setSpan(every.id)
      }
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
  // The agent's own entry carries its logo key; an agent not listed (yet) gets its own mark by id.
  const logoOf = (id: string) =>
    logoFor(
      agents.agents.find((agent) => agent.id === id) ?? {
        id: id as Agent['id'],
        ...(MARK_OF[id] ? { logo: MARK_OF[id] } : {}),
      },
    )

  const lines: AgentLine[] = groups.map((agent) => {
    const row = agentRows.get(agent.source.id)
    return {
      id: agent.source.id,
      name: agent.source.name,
      logo: logoOf(agent.source.agent ?? agent.source.id),
      shown: row?.shown ?? 0,
      picked: row ? row.ids.filter((id) => chosen.has(id)).length : 0,
      mark: row?.mark ?? 'none',
    }
  })
  // The agents found with nothing to bring: one quiet line of their marks.
  const workspace = t3Workspace(imports)
  const empty = imports.sources.filter(
    (source) =>
      !source.workspace &&
      source.state === 'ready' &&
      !groups.some((one) => one.source.id === source.id) &&
      // What another app saved for an agent is listed under that agent.
      !imports.chats.some((chat) => chat.source === source.id && !chat.imported && !chat.archived),
  )

  // What was known when Import was pressed: an older import's result isn't the new one's.
  const [startedOn, setStartedOn] = useState<ImportsState | null>(null)
  const job = imports.job && imports.job !== startedOn?.job ? imports.job : undefined
  const running = job?.state === 'running'
  // A run seen here (started here, or already under way when the list opened) ends on its done state.
  const [started, setStarted] = useState(false)
  const [whole, setWhole] = useState(false)
  if (running && !started) setStarted(true)
  const finished = started && job?.state === 'finished' ? job : undefined
  const told = useRef<ImportJob | undefined>(undefined)
  useEffect(() => {
    if (!finished || told.current === finished) return
    told.current = finished
    onFinished?.(finished)
  }, [finished, onFinished])

  // What the last Import sent, agent by agent in the rows' order, and the rows as they stood
  // then: while it runs and once it is done the card keeps those rows.
  const [sent, setSent] = useState<{
    ids: string[]
    shares: Map<string, number>
    rows: Map<string, string>
  }>({
    ids: [],
    shares: new Map(),
    rows: new Map(),
  })
  const [kept, setKept] = useState<AgentLine[] | null>(null)
  const bring = (ids = listing.chosen) => {
    if (!ids.length) return
    setWhole(false)
    const order = new Map(groups.map((agent, i) => [agent.source.id, i]))
    // By the row a chat sits under (a chat another app saved sits under the agent that continues it).
    const agentOf = new Map(
      groups.flatMap((agent) =>
        agent.projects.flatMap((project) =>
          project.chats.map((chat) => [chat.id, agent.source.id] as const),
        ),
      ),
    )
    const ranked = (id: string) => order.get(agentOf.get(id) ?? '') ?? groups.length
    // Within a row the newest first, so the chats in use are there while the rest still come in.
    const dates = new Map(imports.chats.map((chat) => [chat.id, chat.updatedAt]))
    const ordered = [...ids].sort(
      (a, b) => ranked(a) - ranked(b) || (dates.get(b) ?? 0) - (dates.get(a) ?? 0),
    )
    const shares = new Map<string, number>()
    for (const id of ordered) {
      const agent = agentOf.get(id) ?? ''
      shares.set(agent, (shares.get(agent) ?? 0) + 1)
    }
    setStarted(true)
    setStartedOn(imports)
    setKept(lines)
    setDetail(false)
    setSent({ ids: ordered, shares, rows: agentOf })
    reached.current = new Map()
    told.current = undefined
    startImport(ordered)
  }
  const bringWorkspace = () => {
    if (!workspace || looking || running) return
    setStartedOn(imports)
    setStarted(true)
    setWhole(true)
    setDetail(false)
    setKept([])
    told.current = undefined
    importT3Workspace()
  }
  const more = () => {
    setStarted(false)
    setWhole(false)
    setKept(null)
    setChosen(new Set())
    scanImports()
  }
  // Refused: nothing runs, so the card goes back to choosing, with the reason under it.
  if (started && !job && imports.failed && imports !== startedOn) {
    setStarted(false)
    setKept(null)
  }
  // A run that was already under way when the list opened keeps the rows as they are now.
  if (running && !kept && lines.length) setKept(lines)

  // T3 Code's projects are in, and other agents still have chats: those can be chosen now, under
  // the line that says what came in.
  const others =
    !!finished &&
    !finished.stopped &&
    lines.length > 0 &&
    (whole || finished.workspace === 't3-code')
  const phase = others
    ? looking
      ? 'looking'
      : 'ready'
    : finished
      ? 'done'
      : started || running
        ? 'running'
        : looking
          ? 'looking'
          : 'ready'
  // While it runs and once it is done the choice stands still; while it looks it can already be made.
  const busy = phase === 'running' || phase === 'done'
  const workspaceJob = (busy || others) && (whole || job?.workspace === 't3-code')
  const shownLines = busy && kept ? kept : lines

  // The engine reports every 120 ms; the card moves at a calm pace instead (at most one step
  // every 600 ms), and lands at once when the import ends.
  const reported = job?.state === 'running' ? job.done : 0
  const [paced, setPaced] = useState(0)
  const pacedAt = useRef(0)
  useEffect(() => {
    if (reported === paced) return
    const wait = Math.max(0, pacedAt.current + PACE_MS - Date.now())
    const timer = setTimeout(() => {
      pacedAt.current = Date.now()
      setPaced(reported)
    }, wait)
    return () => clearTimeout(timer)
  }, [reported, paced])
  const shownDone = finished ? (job?.total ?? 0) : paced

  // Each row's part of the run, from the engine's done count and the order the chats were sent.
  const runOf = useMemo(() => {
    const states = new Map<string, RunState>()
    if (!busy) return states
    let done = shownDone
    let activeGiven = false
    for (const line of shownLines) {
      const of = sent.shares.get(line.id) ?? 0
      if (!of) continue
      const mine = Math.max(0, Math.min(of, done))
      done -= mine
      if (mine >= of) states.set(line.id, { kind: 'in', done: of, of })
      else if (!activeGiven) {
        activeGiven = true
        states.set(line.id, { kind: 'active', done: mine, of })
      } else states.set(line.id, { kind: 'queued', done: 0, of })
    }
    return states
  }, [busy, shownDone, shownLines, sent])

  // A row's state only moves forward within a run: waiting, working, done, never back.
  const reached = useRef(new Map<string, number>())
  const forward = (id: string, run: RunState): RunState => {
    if (!run) return run
    const rank = { queued: 0, active: 1, in: 2 }[run.kind]
    const was = reached.current.get(id) ?? -1
    if (rank >= was) {
      reached.current.set(id, rank)
      return run
    }
    return was === 2 ? { ...run, kind: 'in', done: run.of } : { ...run, kind: 'active' }
  }

  // Once done, what came in per agent: the chats sent that the list now has as imported.
  const cameIn = useMemo(() => {
    const counts = new Map<string, number>()
    if (!finished) return counts
    const sentIds = new Set(sent.ids)
    let any = false
    for (const chat of imports.chats)
      if (chat.imported && sentIds.has(chat.id)) {
        any = true
        {
          const row = sent.rows.get(chat.id) ?? chat.source
          counts.set(row, (counts.get(row) ?? 0) + 1)
        }
      }
    return any ? counts : null
  }, [finished, imports.chats, sent])

  const bringLabel = listing.chosen.length
    ? `Import ${plural(listing.chosen.length, 'chat')}`
    : 'Import'
  const bringOff = looking || busy || listing.chosen.length === 0
  const bringNow = useRef(bring)
  bringNow.current = bring
  const toldActions = useRef('')
  useEffect(() => {
    if (!onActions) return
    const key = `${bringLabel}|${bringOff}|${phase === 'done'}`
    if (toldActions.current === key) return
    toldActions.current = key
    onActions({
      label: bringLabel,
      disabled: bringOff,
      bring: () => bringNow.current(),
      done: phase === 'done',
    })
  })

  // Focus shows only for keyboard use: a pointer press clears it, a key sets it.
  const [keys, setKeys] = useState(false)

  const total = groups.reduce((sum, agent) => sum + agent.chats, 0)
  const nothing =
    total === 0 && !kept
      ? // "Left" only once something was brought in; on a first start nothing ever was.
        job || imports.chats.some((one) => one.imported)
        ? 'No chats left to bring in.'
        : 'No chats found on this computer.'
      : null
  // The search failed before it listed anything: whether there are any isn't known.
  const unlisted = !!imports.failed && !looking && !finished && shownLines.length === 0

  const left = () => {
    if (workspaceJob) return bringWorkspace()
    const still = new Set(imports.chats.filter((chat) => !chat.imported).map((chat) => chat.id))
    const rest = sent.ids.filter((id) => still.has(id))
    // None known to be left (a run that was under way before this list opened): choose again.
    if (rest.length) bring(rest)
    else more()
  }

  const doneWords = finished
    ? `${finished.stopped ? 'Stopped. ' : ''}${plural(finished.imported, 'chat')} ${finished.imported === 1 ? 'is' : 'are'} in your chat list`
    : ''
  const runWords = shownDone
    ? `Importing ${grouped(shownDone)} of ${grouped(job?.total ?? 0)}`
    : 'Importing'

  const Room = surface === 'card' ? Fold : Plain

  return (
    <div
      className="yl-ip"
      data-state={phase}
      data-surface={surface}
      data-keys={keys || undefined}
      onKeyDown={() => setKeys(true)}
      onPointerDown={() => setKeys(false)}
    >
      <Room>
        {workspace && !busy && !others && (
          <div className="yl-ip__workspace">
            <div className="yl-ip__words">
              <span className="yl-ip__name">T3 Code</span>
              <span className="yl-ip__about-row">
                {plural(workspace.projects, 'project')} · {plural(workspace.chats, 'chat')} ·{' '}
                {grouped(workspace.pinned)} pinned · {grouped(workspace.archived)} archived
              </span>
              <span className="yl-ip__about-row">
                Includes empty projects and restores pins on existing chats.
                {workspace.unavailable > 0 &&
                  ` ${plural(workspace.unavailable, 'chat')} can only be read in this build.`}
              </span>
            </div>
            <button
              type="button"
              className="yl-set__btn"
              data-ink=""
              disabled={looking}
              onClick={bringWorkspace}
            >
              Import all from T3 Code
            </button>
          </div>
        )}
      </Room>
      {workspaceJob && (
        <div className="yl-ip__workspace" role="status" aria-live="polite">
          {!finished && <RunningIcon kind="chase" />}
          <span>
            {finished
              ? `${finished.stopped ? 'Stopped. ' : ''}T3 Code · ${plural(finished.projects.length, 'new project')} · ${plural(finished.imported, 'new chat')}${finished.matched ? ` · ${grouped(finished.matched)} already here` : ''}${finished.duplicates ? ` · ${plural(finished.duplicates, 'duplicate')} removed` : ''}`
              : `Importing T3 Code · ${grouped(shownDone)} of ${plural(job?.total ?? workspace?.chats ?? 0, 'chat')}`}
          </span>
        </div>
      )}
      {workspaceJob && !others ? null : shownLines.length > 0 ? (
        <div className="yl-ip__card" data-open={(detail && phase === 'ready') || undefined}>
          {/* The head: from when and single chats while choosing; the same place then says how
              the import goes and what came in, as the card's primary text. */}
          <div className="yl-ip__head">
            <div className="yl-ip__face" data-face="choose" inert={busy} aria-hidden={busy}>
              <SpanTrigger value={span} options={spans} onChange={setSpan} />
              {looking ? (
                // The counts below are what was found so far: never shown as final.
                <span className="yl-ip__still yl-arrive" role="status">
                  Looking for more
                </span>
              ) : (
                <button
                  className="yl-ip__more yl-arrive"
                  aria-expanded={detail}
                  onClick={() => {
                    if (detail) setQuery('')
                    setDetail(!detail)
                  }}
                >
                  Pick single chats
                  <ChevronIcon size={14} />
                </button>
              )}
            </div>
            <div className="yl-ip__face" data-face="status" inert={!busy} aria-hidden={!busy}>
              <span
                className="yl-ip__said"
                role={phase === 'running' ? 'progressbar' : 'status'}
                aria-label={phase === 'running' ? 'Importing chats' : undefined}
                aria-valuenow={phase === 'running' ? shownDone : undefined}
                aria-valuemin={phase === 'running' ? 0 : undefined}
                aria-valuemax={phase === 'running' ? (job?.total ?? 0) : undefined}
              >
                <Swap
                  align="start"
                  text={phase === 'done' ? doneWords : phase === 'running' ? runWords : ''}
                />
              </span>
            </div>
          </div>

          <div
            className="yl-ip__rows-box"
            role="group"
            aria-label="Agents"
            inert={busy}
            onKeyDown={arrows('[role=switch]', 'y')}
          >
            {shownLines.map((line) => {
              const on = line.mark !== 'none'
              const run = forward(line.id, runOf.get(line.id) ?? null)
              const none = line.shown === 0 && !run
              const brought = run?.kind === 'in' ? (cameIn?.get(line.id) ?? run.of) : 0
              const count = run
                ? run.kind === 'active' && run.done > 0
                  ? `${grouped(run.done)} of ${grouped(run.of)}`
                  : plural(run.kind === 'in' ? brought : run.of, 'chat')
                : none
                  ? 'None in this time'
                  : line.mark === 'some'
                    ? `${grouped(line.picked)} of ${plural(line.shown, 'chat')}`
                    : plural(line.shown, 'chat')
              const state = run?.kind ?? (busy ? 'left' : none ? 'none' : on ? 'on' : 'off')
              return (
                <button
                  key={line.id}
                  className="yl-ip__agent"
                  role="switch"
                  aria-checked={on}
                  aria-label={`${line.name}, ${count}`}
                  disabled={none}
                  data-run={state}
                  onClick={() => {
                    const agent = groups.find((one) => one.source.id === line.id)
                    if (agent) setChosen((was) => flipped(was, idsIn([agent], -Infinity), !on))
                  }}
                >
                  {/* The row fills with light by its real share as its chats come in. */}
                  {run && (
                    <span
                      className="yl-ip__fill"
                      aria-hidden
                      style={{
                        transform: `scaleX(${run.kind === 'in' ? 1 : run.of > 0 ? run.done / run.of : 0})`,
                      }}
                    />
                  )}
                  <span className="yl-ip__logo">
                    <ProviderLogo src={line.logo} />
                  </span>
                  <span className="yl-ip__name">{line.name}</span>
                  <span className="yl-ip__count">
                    <Swap text={count} align="start" />
                  </span>
                  {/* One slot, one size, in every state: the switch; a dim ring before its turn;
                      the turning ring while its chats come in; a check once they are in. */}
                  <span className="yl-ip__slot" aria-hidden>
                    {/* Only the sign that is due is drawn: a state can never show an earlier sign. */}
                    {(state === 'on' || state === 'off') && (
                      <span className="yl-switch" data-on={on ? '' : undefined} />
                    )}
                    {state === 'queued' && <span className="yl-ip__wait" />}
                    {state === 'active' && <span className="yl-ip__ring" />}
                    {state === 'in' && (
                      <span className="yl-ip__tick-done">
                        <CheckIcon size={16} />
                      </span>
                    )}
                  </span>
                </button>
              )
            })}
          </div>

          <Room>
            {detail && phase === 'ready' && (
              <div className="yl-ip__detail">
                <label className="yl-ip__find">
                  <SearchIcon size={14} />
                  <input
                    className="yl-ip__query"
                    type="search"
                    value={query}
                    placeholder="Search"
                    aria-label="Search folders and chats"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
                <VirtualRows
                  rows={listRows}
                  height={listHeight}
                  now={now}
                  inert={false}
                  logoOf={logoOf}
                  empty={query.trim() ? 'Nothing matches the search.' : 'No chats in this time.'}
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
              </div>
            )}
          </Room>
        </div>
      ) : unlisted ? (
        // Nothing to choose from: what went wrong and the way on, in one line.
        <div className="yl-ip__lost">
          <p className="yl-set__note yl-set__note--error" role="alert">
            {imports.failed}
          </p>
          <button className="yl-set__btn" onClick={scanImports}>
            Try again
          </button>
        </div>
      ) : looking ? (
        <p className="yl-ip__looking yl-arrive" role="status">
          <RunningIcon kind="chase" /> Looking for chats
        </p>
      ) : (
        nothing &&
        !workspace &&
        imports.known && <p className="yl-ip__empty yl-arrive">{nothing}</p>
      )}

      <Room>
        {empty.length > 0 && shownLines.length > 0 && !busy && (
          <p className="yl-ip__nothing">
            Nothing to import from {eitherOf(empty.map((source) => source.name))}.
          </p>
        )}
      </Room>
      {/* While it looks again with nothing listed yet, the last failure is not the news. */}
      <Fold>
        {imports.failed && !unlisted && (!looking || shownLines.length > 0) && (
          <p className="yl-ip__note yl-set__note yl-set__note--error">{imports.failed}</p>
        )}
      </Fold>
      <Fold>
        {finished && finished.failed > 0 && (
          <p className="yl-ip__note yl-set__note yl-set__note--error">
            {plural(finished.failed, 'chat')} could not be read
            {finished.failedChats?.length
              ? `: ${finished.failedChats.map((one) => one.title).join(', ')}${finished.failed > finished.failedChats.length ? ' and more' : ''}`
              : ''}
            .
          </p>
        )}
      </Fold>
      <Room>
        {unread.length > 0 && (
          <p className="yl-ip__unread" aria-live="polite">
            <RunningIcon kind="chase" /> {unreadLine(unread.map((source) => source.name))}
          </p>
        )}
      </Room>

      {/* Settings' own actions under the card (the first start draws its own). */}
      <Room>
        {!onActions && (shownLines.length > 0 || finished || workspaceJob) && (
          <div className="yl-ip__foot">
            {phase === 'running' ? (
              <button className="yl-set__btn" onClick={stopImport}>
                Stop
              </button>
            ) : phase === 'done' ? (
              finished?.stopped ? (
                // One way on after a stop: the chats it did not reach, still listed.
                <button className="yl-set__btn" data-ink="" disabled={looking} onClick={left}>
                  Import the rest
                </button>
              ) : (
                <button className="yl-set__btn" onClick={more}>
                  Import more
                </button>
              )
            ) : (
              <>
                {onSkip && (
                  <button className="yl-set__btn" onClick={onSkip}>
                    {skipLabel}
                  </button>
                )}
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={bringOff}
                  onClick={() => bring()}
                >
                  <Swap text={bringLabel} />
                </button>
              </>
            )}
          </div>
        )}
      </Room>
    </div>
  )
}

/** In the first start the step itself moves with what is in it (Onboarding.tsx). */
function Plain({ children }: { children?: ReactNode }) {
  return children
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
  height: number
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
  while (last < rows.length && tops[last]! < top + height) last++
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
            <span className="yl-ip__tally">
              {row.chosen > 0 && row.chosen < row.shown
                ? `${row.chosen} of ${row.shown}`
                : plural(row.shown, 'chat')}
            </span>
            <span className="yl-ip__day">{dayOf(row.project.updatedAt, now)}</span>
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
            <span className="yl-ip__day">
              {row.chat.pinned && 'Pinned · '}
              {dayOf(row.chat.updatedAt, now)}
            </span>
          </button>
        </div>,
      )
    }
  }

  return (
    <div
      ref={box}
      className="yl-ip__list"
      style={{ height: rows.length === 0 ? undefined : Math.min(height, whole + 8) }}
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
