/**
 * A chat, on the dashboard card: its title over a column of what was said and done (your
 * messages, the agent's steps and answers, the files a turn changed, the end-of-turn box:
 * items.tsx), and at the foot what's going on now (the step under way and how long it's
 * been, the agent's task list) over the chat box, which replies.
 *
 * The column follows what's new while you're at its end; scrolled away it keeps still, and
 * a button brings the latest back. Escape stops the agent. The state is the chat store's
 * (store.ts), which the host keeps current. Styles: chat.css.
 *
 * What's opened in it (a step, a folded run, a changed file) is kept here (`Folds`), and
 * once a few are open the header offers Collapse all, the Files tool's button.
 *
 * After the title, where it runs: its folder and its branch, a chip each with its icon
 * (pressed, the folder shows in Finder and the branch opens the panel's Changes), or
 * No folder.
 */
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { isVoiceMessage } from '@harness/contracts/voice-message'
import type { ChatFile, ChatHunk, ChatInfo, ChatItem, ChatTask } from '@yolren/contracts'
import { PickedWords } from '../features/composer/pick-chip'
import { VoiceChip } from '../features/voice/VoiceMessage'
import { Composer } from '../Composer'
import { FilesRoot } from '../features/links/ChatLinks'
import { GoalCard, keepGoal, useGoal } from '../OverCards'
import { host } from '../host'
import {
  BranchIcon,
  CollapseIcon,
  InfoIcon,
  NoFolderIcon,
  ChangesIcon,
  RunningIcon,
  SearchIcon,
  WaitingIcon,
  HistoryIcon,
} from '../icons'
import { ChevronIcon, FolderIcon } from '../pages/NavIcons'
import { SwapText } from '../pages/SwapText'
import { typesText } from '../pages/focusReturn'
import { Tool as HeadTool, ToolFold } from '../panel/parts'
import { runningLook } from '../chats'
import { Tip } from '../Tip'
import { WorkingChip } from '../WorkingMark'
import { backToBox } from './backToBox'
import { BesideRow } from './BesideRow'
import { freeEscape, looseEscape } from './escape'
import { FindBar } from './FindBar'
import { GoesOn } from './GoesOn'
import { canStop } from './background-words'
import { useHeldChat } from './heldChat'
import { FindLeaves, whenFindLeft } from './folds'
import { TaskList, taskAt } from './TaskList'
import { bringStep, stepAt } from './to-step'
import { warmCode } from './highlight'
import { useLast } from './last'
import { NO_INTERNET, useOffline } from './offline'
import { followEnd, PUT, readFrom, readsRun, type Follower } from './follow'
import { Compacting } from './Compacting'
import { Counts } from './Counts'
import {
  Folds,
  imageNumber,
  isFoldOf,
  isPromptFold,
  Notice,
  Question,
  Steps,
  Turn,
  workedFor,
  UserMessage,
  Work,
  WrapBox,
} from './items'
import type { Say } from './Cards'
import { PlanCard } from './PlanCard'
import { chatflow } from './chatflow'
import { QueueRowActs, unqueue, useQueue, useWaiting, type Queue } from './Queued'
import { Restored, useCheckpoints, type Points } from './Restore'
import { asOneTurn, changesOf, partsBefore } from './one-turn'
import { CONTINUE } from './resume'
import { useRunsLong } from './StepSays'
import { chatFolder } from './folder'
import { ContextChip } from '../features/context/ContextChip'
import { FolderChip } from '../features/editors/FolderChip'
import { FoldEach } from '../Fold'
import { Quote } from '../features/quote/Quote'
import { useKeys } from '../features/shortcuts/keys'
import {
  chatNow,
  doneFind,
  forkChat,
  isBlank,
  olderChat,
  rewindable,
  sendMessage,
  sendQueuedNow,
  stopChat,
  takeSent,
  took,
  useChatsKnown,
  useFindAsk,
  useSummary,
} from './store'
import '../styles/chat.css'
import { ContinueRow } from './ErrorActions'
import { markedAs, tryAgain } from './again'
import { ComputerRow } from '../features/computer/ComputerRow'
import { ChatFleetJobs } from '../features/fleet/FleetJobs'
import { Earlier, leadToLine, useSight } from './Earlier'
import {
  chatRowsKeeper,
  foldEarlier,
  lineAfter,
  lineOver,
  sightOf,
  TURN_TOP,
  turnKey,
  type ChatRowOf,
  type EarlierRow,
  type Row,
  type WorkRow,
} from './rows'
import { KeepPlace } from './KeepPlace'
import { chunksOf, FEW, LongRows } from './LongRows'
import { Nothing } from './Nothing'
import { useTurnWindow } from './window'
import { stopUntil, UntilCard } from './Until'
import {
  doneJump,
  keysWelcome,
  marksOf,
  navKey,
  openIndex,
  stepFrom,
  useJumpAsk,
  type Mark,
} from './navigator'
import { ChatRail } from './ChatRail'
import { ChatTitle } from './ChatTitle'
import { SayRow } from './smooth'
import { useThoughtsShown } from './thoughts'
import { VisualAnswer, type VisualReply } from './visualKit'
import { awaited, grouped, namedSince, nowWord, stepsSaid } from './words'
import { useLineGlide } from './lineGlide'
import { usePlaceName } from '../workspace'

/**
 * How far the chat box's notes (.yl-chat__note: why it can't send, a message taken back, a
 * dictation error) reach up over the box. They hang over it out of its layout, and the rows
 * the dock stacks over the box (what the agent is doing, the goal, the tasks, the offer to
 * carry a failed chat on, the queue) were drawn in the same place: "Carry this chat on in
 * another agent" and "… which you're not signed in to" on top of each other. The dock takes
 * this as `--yl-note-room` (chat.css): the box keeps its place, and the rows and the column's
 * end stand above the note while one shows. Set on the dock itself from the observers, which
 * run before the frame is drawn, so no frame shows the two on top of each other. Watched by
 * observers on the dock, which nothing on the streaming path changes. `key` starts it again
 * (another chat, the dock drawn).
 */
export function useNoteRoom(dock: RefObject<HTMLDivElement | null>, key: string) {
  useLayoutEffect(() => {
    const box = dock.current
    if (!box) return
    let notes: Element[] = []
    const measure = () => {
      const form = box.querySelector(':scope > .yl-chat')
      const top = (form ?? box).getBoundingClientRect().top
      let reach = 0
      for (const note of notes) {
        const r = note.getBoundingClientRect()
        if (r.height > 0) reach = Math.max(reach, top - r.top)
      }
      const room = Math.max(0, Math.ceil(reach))
      if (room > 0) box.style.setProperty('--yl-note-room', `${room}px`)
      else box.style.removeProperty('--yl-note-room')
    }
    const sizes = new ResizeObserver(measure)
    const find = () => {
      const now = [...box.querySelectorAll('.yl-chat__note')]
      if (now.length === notes.length && now.every((note, at) => note === notes[at])) return
      notes = now
      sizes.disconnect()
      sizes.observe(box)
      for (const note of notes) sizes.observe(note)
      measure()
    }
    const changes = new MutationObserver(find)
    changes.observe(box, { childList: true, subtree: true })
    sizes.observe(box)
    find()
    return () => {
      changes.disconnect()
      sizes.disconnect()
      box.style.removeProperty('--yl-note-room')
    }
  }, [dock, key])
}

function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="yl-now__time">{took(Math.max(0, now - since))}</span>
}

/**
 * What the agent is doing, as words that drop whole from the end when the column is too
 * narrow for all of them, the last one shown then ending in an ellipsis: the line is never two
 * lines and never cut inside a word, its seconds right after the last word. A word that does
 * not fit wraps onto a line that is never shown (CSS); the words on the first line are counted
 * and only those drawn. Measured when the words change (a step starts or ends; the caller keys
 * it by its text), when the line's width changes and when something comes in beside them or goes
 * ("Past its time limit", the steps: `beside`), never per streamed piece.
 */
const DoingWords = memo(function DoingWords({ text, beside }: { text: string; beside: string }) {
  const words = text.split(' ')
  const box = useRef<HTMLSpanElement>(null)
  const [fit, setFit] = useState(words.length)
  const [pass, setPass] = useState(0)
  const [had, setHad] = useState(beside)
  if (had !== beside) {
    setHad(beside)
    setFit(words.length)
    setPass(pass + 1)
  }
  useLayoutEffect(() => {
    const kids = [...(box.current?.children ?? [])] as HTMLElement[]
    const top = kids[0]?.offsetTop ?? 0
    const shown = kids.filter((kid) => kid.offsetTop === top).length
    // Fewer each time (the ellipsis can push one more word out), never under one word.
    if (shown < fit) setFit(Math.max(1, shown))
  }, [fit, pass])
  useEffect(() => {
    const line = box.current?.closest('.yl-now')
    if (!line || typeof ResizeObserver === 'undefined') return
    // From all the words again: there may be room for more of them now.
    const again = () => {
      setFit(words.length)
      setPass((n) => n + 1)
    }
    let width = -1
    const sizes = new ResizeObserver(([entry]) => {
      const now = Math.round(entry?.contentRect.width ?? 0)
      if (now === width) return
      width = now
      again()
    })
    sizes.observe(line)
    // The line's own parts only: the seconds and these words change further in.
    const beside = new MutationObserver(again)
    beside.observe(line, { childList: true })
    return () => {
      sizes.disconnect()
      beside.disconnect()
    }
  }, [words.length])
  return (
    <span className="yl-now__words" ref={box}>
      {/* The space inside each word keeps the text whole for a reader and a copy; at the start
          of its own box it takes no room (the gap is the flex gap). */}
      {words.slice(0, fit).map((word, i) => (
        <span key={i} data-cut={i === fit - 1 && fit < words.length ? '' : undefined}>
          {i > 0 ? ` ${word}` : word}
        </span>
      ))}
    </span>
  )
})

/** The least the line shows one step's words, and how long the last ones stay when nothing new
    has begun: quick steps in a row read as words, not as a line that flickers. */
const HOLD_MS = 900

/** What the agent does now: `doing` while something runs, else `word` (Thinking, Writing). `since`:
    when that began. Once it has run for a while it stands in a row of its own at the end of the
    column, with its own time (Steps in items.tsx): said here as well, it read as if all of the
    turn's time were its. */
function NowWords({
  doing: runs,
  word: between,
  since,
  beside,
}: {
  doing: string
  word: string
  since: number | undefined
  /** What the line says of the steps, after the time. */
  beside: string
}) {
  const long = useRunsLong(since)
  const doing = long ? '' : runs
  const word = long ? 'Working' : between
  const [held, setHeld] = useState(() => ({ doing, at: Date.now() }))
  useEffect(() => {
    if (doing === held.doing) return
    const now = Date.now()
    // From Thinking to a step's words at once.
    const wait = held.doing ? (doing ? held.at + HOLD_MS - now : HOLD_MS) : 0
    const timer = setTimeout(() => setHeld({ doing, at: Date.now() }), Math.max(0, wait))
    return () => clearTimeout(timer)
  }, [doing, held])
  const words = held.doing || doing
  // `still`: a new word mid-turn (the agent's text arrived) swapped letter by letter, the old
  // word's letters flying out over the new one's: the line read "Th" doubled and blurred for
  // most of a second.
  return words ? (
    <DoingWords key={words} text={words} beside={beside} />
  ) : (
    <SwapText text={word} still />
  )
}

/** How long a command past its time limit may print nothing before the line says so. */
const LATE_MS = 60_000

const sameSteps = (a: readonly ChatItem[], b: readonly ChatItem[]) =>
  a.length === b.length && a.every((step, at) => step === b[at])

/** That a command is past the time limit its agent gave it (`limit`: since when) and still there,
    with the way out beside it. Nothing else of a turn under way is called out: a model can think
    for many minutes without a word, so silence alone says nothing about an agent at work, and what
    is known for certain has words of its own (its service is asked again, its program ended). While
    the command prints (`steps`: what the agent waits for) it is left alone. */
function Late({ limit, steps, onStop }: { limit: number; steps: ChatItem[]; onStop: () => void }) {
  const [heard, setHeard] = useState(() => ({ steps, at: Date.now() }))
  const changed = !sameSteps(heard.steps, steps)
  useEffect(() => {
    if (changed) setHeard({ steps, at: Date.now() })
  }, [changed, steps])
  const from = Math.max(heard.at + LATE_MS, limit)
  const [now, setNow] = useState(() => Date.now())
  const late = now >= from
  useEffect(() => {
    if (late) return
    // A limit can be weeks away ("no limit", to some): longer than a timer can wait, it would go off
    // at once, and again and again.
    const wait = Math.min(Math.max(0, from - Date.now()) + 20, LONGEST_WAIT)
    const timer = window.setTimeout(() => setNow(Date.now()), wait)
    return () => clearTimeout(timer)
    // `now`: looked at too early (the computer's clock was set back), it looks again.
  }, [late, from, now])
  // `changed`: it has just been heard from (a tab that comes back in front, say).
  if (!late || changed) return null
  return (
    <span className="yl-now__late">
      <span title="The command had a time limit, which is over, and it prints nothing.">
        Past its time limit
      </span>
      <button
        type="button"
        className="yl-set__btn"
        title="Stops the agent, and the command with it"
        onClick={onStop}
      >
        Stop
      </button>
    </span>
  )
}

/** The most a browser's timer can wait (ms). */
const LONGEST_WAIT = 2 ** 31 - 1

const TASKS_KEY = 'yolren.chat.tasks'
const MAC = navigator.userAgent.includes('Mac')
const INFO_KEYS = MAC ? '⌘I' : 'Ctrl I'
const CHANGES_KEYS = MAC ? '⇧⌘D' : 'Ctrl Shift D'
const FIND_KEYS = MAC ? '⌘F' : 'Ctrl F'
/** How near a long chat's top (in px) its earlier turns are asked for. */
const OLDER_NEAR = 600
/** How long a tab further back waits before its rows rest (a switch never pays for it). */
export const REST_MS = 1000
/** What in a row keeps the rows drawn: a box being typed in (a message edited in place), an
    open menu. */
const KEEPS_ROWS =
  'textarea, input, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], .yl-dd:not([data-warm]), .nd-menu'
const px = (value: string) => parseFloat(value) || 0

/** Where Ctrl+F is not this chat's: the right panel and sheets have their own. */
const OWN_FIND = '.yl-panel, dialog, [role="dialog"]'

function Tasks({ tasks }: { tasks: ChatTask[] }) {
  const [open, setOpen] = useState(() => localStorage.getItem(TASKS_KEY) !== 'folded')
  const done = tasks.filter((task) => task.state === 'done').length
  const current = tasks[taskAt(tasks)]
  return (
    <section className="yl-plan" aria-label="Tasks">
      <button
        className="yl-plan__head yl-hov"
        aria-expanded={open}
        onClick={() => {
          localStorage.setItem(TASKS_KEY, open ? 'folded' : 'open')
          setOpen(!open)
        }}
      >
        <span className="yl-plan__title">Tasks</span>
        <span className="yl-plan__count">
          {done} of {tasks.length}
        </span>
        <span className="yl-plan__current" data-shown={(!open && current) || undefined}>
          {current?.text}
        </span>
        <ChevronIcon className="yl-tl__chev" size={14} />
      </button>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <TaskList tasks={tasks} shown={open} />
        </div>
      </div>
    </section>
  )
}

const queueKey = (item: ChatItem) => item.id
const rowKey = (row: ChatRowOf) => (row.kind === 'item' ? row.item.id : row.id)

/** About how many steps' height a row inside a finished turn's work takes. */
const heftOf = (row: Row) =>
  row.kind === 'steps'
    ? row.items.length
    : 1 + Math.floor((row.item.kind === 'text' ? row.item.text.length : 0) / 200)

/** One row inside a finished turn's work: a stretch of its steps, or one of its short texts.
    `stood`: as it stood in the column, while it folds up in front of the reader. */
function WorkRowView({ row, chat, stood }: { row: Row; chat: string; stood?: boolean }) {
  if (row.kind === 'steps') return <Steps chat={chat} items={row.items} live={false} />
  const item = row.item
  if (item.kind === 'question') return <Question chat={chat} item={item} />
  if (item.kind === 'notice') return <Notice item={item} />
  if (item.kind === 'compact') return <Compacting chat={chat} item={item} live={false} />
  if (item.kind !== 'text') return null
  if (stood) return <SayRow item={item} chat={chat} />
  return (
    <div className="yl-work__said">
      <SayRow item={item} chat={chat} />
    </div>
  )
}

const rowViews = (rows: Row[], chat: string, stood = false) =>
  rows.map((one) => <WorkRowView key={rowKey(one)} row={one} chat={chat} stood={stood} />)

function rowHasItem(row: Row, item: string): boolean {
  return row.kind === 'item' ? row.item.id === item : row.items.some((step) => step.id === item)
}

/** If `item` sits in a middle chunk of a long work list (not mounted initially by LongRows),
    returns that chunk's `[from, to)` slice so WorkView renders it immediately. */
function keepChunkOf(rows: Row[], item: string | undefined): { from: number; to: number } | null {
  if (!item) return null
  const at = rows.findIndex((row) => rowHasItem(row, item))
  if (at < 0) return null
  const chunks = chunksOf(rows.length, (i) => heftOf(rows[i]!))
  if (chunks.reduce((sum, chunk) => sum + chunk.weight, 0) <= FEW) return null
  const index = chunks.findIndex((chunk) => at >= chunk.from && at < chunk.to)
  if (index <= 0 || index >= chunks.length - 1) return null
  return chunks[index]!
}

/** The most useful things about a finished turn's work, for its line: the files it changed and the
    subagents it had, else how many steps it took. */
function factsOf(row: WorkRow) {
  const files = row.end.files.length
  const helpers = row.from.reduce(
    (sum, one) =>
      one.kind === 'steps'
        ? sum +
          one.items.filter(
            (step) =>
              step.kind === 'tool' &&
              step.tool === 'agent' &&
              step.name !== 'Workflow' &&
              !step.parent &&
              step.state !== 'denied',
          ).length
        : sum,
    0,
  )
  const facts = [
    files > 0 && `${grouped(files)} ${files === 1 ? 'file' : 'files'} changed`,
    helpers > 0 && `${grouped(helpers)} ${helpers === 1 ? 'subagent' : 'subagents'}`,
  ].filter(Boolean)
  return facts.length > 0 ? facts.join(' · ') : row.steps > 0 ? stepsSaid(row.steps) : ''
}

type Line = WorkRow | EarlierRow | undefined
const sameLine = (one: Line, other: Line) => one?.id === other?.id && one?.turn === other?.turn

/** What is open once the line `was` of a turn is called `is`: that is as the other one was. */
function renamed(opened: ReadonlySet<string>, was: string, is: string): ReadonlySet<string> {
  if (opened.has(was) === opened.has(is)) return opened
  const next = new Set(opened)
  if (next.delete(was)) next.add(is)
  else next.delete(is)
  return next
}

/** What a turn that ended without an answer did after its last words, which stay in sight. */
const afterWords = (row: WorkRow) =>
  new Set(row.words ? row.from.slice(row.from.indexOf(row.words)) : [])

/** A finished turn's work. It folds up from what the reader had of the turn as it ended: what
    had folded by then (`under`) stays away. Taken once: the next turn may begin while they still
    read here. */
function WorkView({
  row,
  chat,
  gather,
  under,
  keep,
}: {
  row: WorkRow
  chat: string
  gather: boolean
  under: EarlierRow | undefined
  keep?: string | undefined
}) {
  const [away] = useState(() => new Set(under?.rows.map(rowKey)))
  const [pinned, setPinned] = useState(keep)
  if (keep && pinned !== keep) setPinned(keep)
  // What stood under the turn's last words leaves from there: put over them to fold up with the rest,
  // it pushed them down for a moment. Whoever reads in it has it until they are back at the end.
  const after = afterWords(row)
  const [reads] = useState(
    () => gather && [...after].some((one) => one.kind === 'steps' && readsRun(one.id)),
  )
  const stood = row.rows.filter((one) => !away.has(rowKey(one)) && (reads || !after.has(one)))
  const kept = keepChunkOf(row.rows, pinned)
  return (
    <Work
      id={row.id}
      end={row.end}
      did={factsOf(row)}
      gather={gather}
      stood={rowViews(stood, chat, true)}
    >
      {row.rows.length > 0 &&
        (kept ? (
          <>
            {kept.from > 0 && (
              <LongRows key="before" count={kept.from} weigh={(at) => heftOf(row.rows[at]!)}>
                {(at) => (
                  <WorkRowView key={rowKey(row.rows[at]!)} row={row.rows[at]!} chat={chat} />
                )}
              </LongRows>
            )}
            {row.rows.slice(kept.from, kept.to).map((one) => (
              <WorkRowView key={rowKey(one)} row={one} chat={chat} />
            ))}
            {kept.to < row.rows.length && (
              <LongRows
                key="after"
                count={row.rows.length - kept.to}
                weigh={(at) => heftOf(row.rows[kept.to + at]!)}
              >
                {(at) => (
                  <WorkRowView
                    key={rowKey(row.rows[kept.to + at]!)}
                    row={row.rows[kept.to + at]!}
                    chat={chat}
                  />
                )}
              </LongRows>
            )}
          </>
        ) : (
          <LongRows key="all" count={row.rows.length} weigh={(at) => heftOf(row.rows[at]!)}>
            {(at) => <WorkRowView key={rowKey(row.rows[at]!)} row={row.rows[at]!} chat={chat} />}
          </LongRows>
        ))}
    </Work>
  )
}

/**
 * One row of the column, drawn again only when what it shows changed: while an answer
 * streams, a batch redraws the row it went into, not every row of a long chat (a 430-turn
 * chat drawn whole spent most of a stream redrawing rows that hadn't changed). It gets only
 * what stays the same while nothing about it changes: the chat's own values (Restore's and
 * the queue's state, not the flow made from them, which would be new each time) and, worked
 * out from the whole chat, what it needs for itself (`back`, `last`, …).
 */
const ChatRow = memo(function ChatRow({
  row,
  id,
  working,
  info,
  queue,
  points,
  say,
  again,
  fork,
  onChanges,
  live,
  back,
  last,
  past,
  forkable,
  patches,
  said,
  early,
  answer,
  folded,
  gather,
  alone,
  under,
  keep,
}: {
  row: ChatRowOf
  id: string
  working: boolean
  info: ChatInfo | null
  queue: Queue
  points: Points
  say: Say
  /** Try again, under a turn that failed. */
  again: (turn: string) => void
  fork: (at: { before: string } | { after: string }) => void
  onChanges: () => void
  /** A run of steps: the one the agent is in now. A compaction: it runs, and this chat is up. */
  live: boolean
  /** A message of yours: one the agent can go back to before. */
  back: boolean
  /** A turn: the chat's newest that has ended. */
  last: boolean
  /** A turn: another has begun since. */
  past: boolean
  /** A turn: the chat can be forked from its end. */
  forkable: boolean
  /** A turn: its changes, by file. */
  patches: Map<string, ChatHunk[]> | undefined
  /** A turn: what the agent wrote in it. */
  said: string | undefined
  /** A wrap-up box: you've said something since. A plan: not the one to build now. */
  early: boolean
  /** A reply with visuals: your next message after it (undefined: none yet). */
  answer: string | undefined
  /** A turn: its work is folded over its answer. */
  folded: boolean
  /** A turn's work: it has just ended in front of the reader (Work folds it up). A turn's earlier
      work: the reader saw it done (Earlier). */
  gather: boolean
  /** A turn's earlier work: what its line says, where the working line is not over it. */
  alone: string | undefined
  /** With `gather`, a turn's work: what of it had folded for the reader as it ended. */
  under: EarlierRow | undefined
  /** Item to render immediately inside a long work row so KeepPlace can anchor on it. */
  keep?: string | undefined
}) {
  const flow = chatflow({ chat: id, working, queue, points })
  if (row.kind === 'steps') return <Steps chat={id} items={row.items} live={live} out />
  if (row.kind === 'work')
    return <WorkView row={row} chat={id} gather={gather} under={under} keep={keep} />
  if (row.kind === 'earlier')
    return (
      <Earlier id={row.id} head={alone} gather={gather} stood={rowViews(row.rows, id, true)}>
        {rowViews(row.rows, id)}
      </Earlier>
    )
  const item = row.item
  switch (item.kind) {
    case 'user':
      return (
        <UserMessage
          chat={id}
          item={item}
          canEdit={back && !working && Boolean(info) && info?.can?.edit !== false}
          canFork={back && info?.can?.fork !== false}
          onEdit={(text) => {
            if (info) sendMessage(id, markedAs([item], [{ text }]), info.setup, undefined, item.id)
          }}
          onFork={() => fork({ before: item.id })}
          more={flow.more(item.id, 'message')}
          waits={flow.waits(item)}
        />
      )
    case 'text':
      // TasteCode's: a plan the agent handed over, to build or change (PlanCard.tsx).
      if (item.plan)
        return <PlanCard chat={id} item={item} info={info} ready={!early && !working} />
      return (
        <VisualAnswer value={answer}>
          <SayRow item={item} chat={id} />
        </VisualAnswer>
      )
    case 'question':
      return <Question chat={id} item={item} />
    case 'notice':
      return <Notice item={item} />
    case 'compact':
      return (
        <Compacting chat={id} item={item} live={live}>
          {info?.since ? <Clock since={info.since} /> : null}
        </Compacting>
      )
    case 'turn':
      return (
        <Turn
          chat={id}
          setup={info?.setup}
          agent={info?.setup.agent}
          account={info?.account}
          item={item}
          patches={patches ?? new Map()}
          last={last}
          past={past}
          busy={working}
          pr={info?.pr}
          said={said ?? ''}
          onFork={forkable ? () => fork({ after: item.id }) : null}
          onChanges={onChanges}
          onSay={say}
          onAgain={() => again(item.id)}
          more={flow.turn(item, info?.setup.agent)}
          undo={flow.undo(item)}
          undone={points.undone !== undefined && points.undone === changesOf(item)?.id}
          checks={flow.checks(item, (text) => say(text, { passedOn: true }))}
          folded={folded}
        />
      )
    case 'wrap':
      // The newest one only, until it's put away or you've said something since.
      return item.closed || working || early ? null : <WrapBox chat={id} item={item} onSay={say} />
  }
})

/**
 * What the chat's turns changed, together, in its head; a press opens Changes. The turns are read
 * only as one ends, rows come or go, or a turn's real changes arrive after its end (its row is
 * written again and the chat's own list of files is a new one), never while an answer streams.
 */
const HeadChanges = memo(
  function HeadChanges({
    items,
    onChanges,
  }: {
    chat: string
    /** The last turn's row, as it was written last. */
    ended: ChatItem | undefined
    /** The chat's own list, for an earlier turn's changes. */
    files: ChatFile[] | undefined
    count: number
    items: ChatItem[]
    onChanges: () => void
  }) {
    const keys = useKeys()
    const paths = new Set<string>()
    let [added, removed] = [0, 0]
    for (const item of items) {
      if (item.kind !== 'turn' || item.undone) continue
      for (const file of item.files) {
        paths.add(file.path)
        added += file.added
        removed += file.removed
      }
    }
    if (paths.size === 0) return null
    const files = `${paths.size} ${paths.size === 1 ? 'file' : 'files'}`
    return (
      <button
        className="yl-thread__chip yl-hov"
        aria-label={`Changes: ${files}`}
        onClick={onChanges}
      >
        <ChangesIcon size={14} />
        <span className="yl-thread__name">{files}</span>
        <Counts file={{ added, removed }} />
        <Tip label="Changes" keys={keys('tool:changes', CHANGES_KEYS)} />
      </button>
    )
  },
  (was, now) =>
    was.chat === now.chat &&
    was.ended === now.ended &&
    was.files === now.files &&
    was.count === now.count &&
    was.onChanges === now.onChanges,
)

export function ChatView({
  id,
  active,
  fading,
  onInfo,
  onChanges,
  onNew,
  onFork,
  resting,
}: {
  id: string
  /** In a tab further back than the one just left (pages/rest.ts): its rows may rest. */
  resting?: boolean
  /** Whether its tab is the one that's up: its chat box then takes the keyboard. */
  active?: boolean
  /** Its tab was left a moment ago and the page still fades: its marks go on until it is out. */
  fading?: boolean
  onInfo: () => void
  onChanges: () => void
  onNew: () => void
  onFork: (fork: string) => void
}) {
  const known = useChatsKnown()
  const keys = useKeys()
  const summary = useSummary(id)
  const where = usePlaceName(summary?.cwd ?? '')
  const working = summary?.state === 'running' || summary?.state === 'waiting'
  const stops = canStop(summary)
  // In a tab out of sight the answer is not drawn as it streams (heldChat.ts), and the working
  // line has no moving mark and no clock.
  const follows = active !== false || !working
  const moves = active !== false || fading === true
  const data = useHeldChat(id, active !== false, working)
  const info = data.info
  // A turn that went on after a restart is one turn (one-turn.ts). `soon`: the app opened again, and
  // the turn that was cut goes on by itself in a moment.
  const soon = summary?.goesOnSoon === true && !working
  const { items, worked } = asOneTurn(data.items, working || soon)
  // A turn seen working here: its work folds up in front of the reader when it ends (Work).
  const [sawWorking, setSawWorking] = useState<string | null>(null)
  if (working && sawWorking !== id) setSawWorking(id)
  // What the agent thought leaves the rows with its setting: a turn that only thought has
  // nothing to open then.
  const thoughts = useThoughtsShown()
  const [rowsNow] = useState(chatRowsKeeper)
  const {
    rows: every,
    patches,
    said,
    starts,
  } = rowsNow(
    items.filter((item) =>
      item.kind === 'user' ? !item.queued : thoughts || item.kind !== 'thinking',
    ),
    working,
  )
  const column = useRef<HTMLDivElement>(null)
  const newest = starts.at(-1) ?? 0
  const { sight, moved } = useSight(id, sightOf(every, newest), data.loaded, column)
  const rows = foldEarlier(every, newest, sight)
  // What of the turn under way has folded for the reader, kept as it ends: its work folds up
  // from there (WorkView).
  const line = lineOver(rows, newest)
  const [under, setUnder] = useState<EarlierRow>()
  if (line?.kind !== 'work' && line !== under) setUnder(line)
  // TasteCode's: where the chat can go back to (Restore.tsx). Its waiting-messages queue (Queued.tsx:
  // Edit, Move, Remove in the thread) stays wired but draws nothing while the designer's card over
  // the chat box shows them; each of the card's rows has Edit and Remove (QueueRowActs).
  const queue = useQueue(id)
  const { queued, held, goesOn } = useWaiting(data.items, queue, working)
  const points = useCheckpoints(id, working, data.items[0]?.id)
  const lastEnd = items.findLast((item) => item.kind === 'turn')
  const lastTurn = lastEnd?.id
  // Whether a turn has begun since the last one that ended: stops at the first sign of one.
  let begun = false
  for (let at = lastEnd ? items.lastIndexOf(lastEnd) + 1 : items.length; at < items.length; at++) {
    const item = items[at]!
    if (item.kind === 'notice' || item.kind === 'wrap') continue
    // One that still waits has begun nothing yet.
    if (item.kind === 'user' && item.queued) continue
    begun = true
    break
  }
  const lastUser = data.items.findLast((item) => item.kind === 'user')?.id
  const lastUserAt = items.findLastIndex((item) => item.kind === 'user')
  const look = runningLook(id)
  const last = items[items.length - 1]
  const overdue = info?.overdue ?? 0
  // The row the working line stood under last (it stays a moment past the turn's end).
  const [lineFor, setLineFor] = useState<string | null>(null)
  // What the agent is doing now, in the column right under the message it answers (rows.ts): the
  // page is never empty while it works. A turn that began with no message of yours has it over its
  // rows.
  // Between the turn's state ending and its last item arriving the line stays (at most a moment):
  // it gives its place to the turn's own line in the same frame, so the answer does not jump.
  const nowAfter =
    (working || soon || lineFor !== null) && last && last.kind !== 'turn'
      ? lineAfter(rows, starts.at(-1) ?? 0)
      : undefined
  useEffect(() => {
    if (working || lineFor === null) return
    const timer = setTimeout(() => setLineFor(null), 1500)
    return () => clearTimeout(timer)
  }, [working, lineFor])
  const goal = useGoal(id)
  // The cards over the box, as they were last while they fold away (last.ts).
  const goalShown = useLast(goal)
  const untilShown = useLast(info?.until)
  const queueShown = useLast(queued)
  const queueNote = useLast(
    queued.length === 0
      ? null
      : !held
        ? `${queued.length > 1 ? `${queued.length} messages send` : 'Sends'} when the agent finishes`
        : `${queued.length > 1 ? `${queued.length} messages wait` : 'Waits'} until you send again`,
  )
  useEffect(warmCode, [])
  const tasks = info?.tasks ?? []
  const tasksKey = JSON.stringify(tasks)
  const [turnTasks, setTurnTasks] = useState({ working, key: tasksKey, touched: false })
  if (turnTasks.working !== working || turnTasks.key !== tasksKey)
    setTurnTasks({
      working,
      key: tasksKey,
      touched: !working
        ? turnTasks.touched
        : turnTasks.working
          ? turnTasks.touched || turnTasks.key !== tasksKey
          : turnTasks.key !== tasksKey,
    })
  const fresh = tasks.length > 0 && turnTasks.touched
  const [lingering, setLingering] = useState(false)
  const [planShown, setPlanShown] = useState(working && fresh)
  if (planShown !== (working && fresh)) {
    setPlanShown(working && fresh)
    setLingering(!working && fresh)
  }
  useEffect(() => {
    if (!lingering) return
    const timer = setTimeout(() => setLingering(false), 1600)
    return () => clearTimeout(timer)
  }, [lingering])
  const plan = (working && fresh) || lingering
  const offline = useOffline(info?.setup.agent, data.loaded ? data.items : null)
  const between = nowWord(data.items, thoughts)
  const word = offline && between !== 'Writing' ? NO_INTERNET : between

  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [length, setLength] = useState(data.items.length)
  if (length !== data.items.length) {
    setLength(data.items.length)
    // Rows went (the chat went back, a waiting message was taken out): what was opened in
    // those that are still here stays open.
    if (data.items.length < length && opened.size)
      setOpened(
        new Set([...opened].filter((fold) => data.items.some((item) => isFoldOf(fold, item.id)))),
      )
  }
  // A turn has one line: the working line has its earlier work, "Worked for" all of it, and the
  // first takes that one's place again where the agent goes on by itself. What the reader opened or
  // closed there stays so under the next one's name.
  const [over, setOver] = useState(line)
  if (!sameLine(line, over)) {
    setOver(line)
    if (line && over && over.turn === line.turn) setOpened((was) => renamed(was, over.id, line.id))
  }
  const [searching, setSearching] = useState(false)
  // Find has no words any more: what was drawn for it goes over some frames, then the folds.
  const [leaving, setLeaving] = useState(false)
  const follower = useRef<Follower | null>(null)
  const folds = {
    opened,
    searching,
    set: (key: string, open: boolean) => {
      // What is opened in a chat at rest is read from its start: the view stays at its line
      // instead of following the end, which can be thousands of steps further down.
      if (open && !working) follower.current?.hold()
      setOpened((was) => {
        if (was.has(key) === open) return was
        const next = new Set(was)
        if (open) next.add(key)
        else next.delete(key)
        return next
      })
    },
  }

  const [finding, setFinding] = useState(false)
  // Find has had words since it opened: only then are all turns of a long chat drawn for it.
  const [sought, setSought] = useState(false)
  const findAsk = useFindAsk(id)
  const [askSeen, setAskSeen] = useState(0)
  if (findAsk && findAsk.run !== askSeen) {
    setAskSeen(findAsk.run)
    setFinding(true)
  }
  const scroller = useRef<HTMLDivElement>(null)
  const turnLine = useRef<HTMLDivElement>(null)
  useLineGlide(column, nowAfter)
  useEffect(() => {
    if (!leaving) return
    return whenFindLeft(column, () => {
      setSearching(false)
      setLeaving(false)
    })
  }, [leaving])
  const [away, setAway] = useState(false)
  // What `away` was last set to. The follower says how far the end is on every frame it
  // scrolls, and the same value again would still draw the chat once more after each batch.
  const awayNow = useRef(false)
  useEffect(() => {
    const box = scroller.current
    const inner = column.current
    if (!box || !inner) return
    const following = followEnd(box, inner, (px) => {
      const far = px > 280
      if (far === awayNow.current) return
      awayNow.current = far
      setAway(far)
    })
    follower.current = following
    return () => {
      following.stop()
      follower.current = null
    }
  }, [id, data.loaded])
  // A message sent here is gone to from wherever you are; the newest one changing otherwise (a
  // waiting one taken out, one sent from another window) moves only a view at the end.
  useLayoutEffect(() => {
    const sent = takeSent(id)
    if (lastUser) follower.current?.toEnd(sent)
  }, [id, lastUser])
  // The box's notes reach up over it: the dock makes that much room above the box while one
  // shows (the column, a smaller scroller then, stays at its end if it was there: follow.ts).
  const dock = useRef<HTMLDivElement>(null)
  useNoteRoom(dock, `${id}:${summary ? 'on' : 'off'}`)
  // A tab out of sight gives its rows back once it has waited REST_MS: the column holds one
  // empty block as tall as they were, so the scroll place stays where it was and nothing that
  // watches the column's size sees a change. Not while the agent works or waits for you, with
  // find open, or with a box or a menu open in a row; any of those, or the tab coming to the
  // front, draws the rows again in the same render.
  const [rest, setRest] = useState<number | null>(null)
  const restable = resting === true && !working && !finding
  if (!restable && rest !== null) setRest(null)
  const narrowRef = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    if (!restable) return
    const timer = window.setTimeout(() => {
      const col = column.current
      if (!col || col.querySelector(KEEPS_ROWS)) return
      // Only the turns on the screen are drawn again when it comes back.
      narrowRef.current?.()
      const style = getComputedStyle(col)
      const edges =
        px(style.paddingTop) +
        px(style.paddingBottom) +
        px(style.borderTopWidth) +
        px(style.borderBottomWidth)
      setRest(Math.max(0, col.getBoundingClientRect().height - edges))
    }, REST_MS)
    return () => clearTimeout(timer)
  }, [restable])
  const rested = rest !== null
  // A long chat's turns are drawn near where you are only (window.ts); after the follower,
  // so a chat opening is already at its end when the window looks where you are.
  const keyOf = (turn: number) => turnKey(rows, starts[turn]!)
  const span = useTurnWindow({
    count: starts.length,
    keyOf,
    more: info?.older === true,
    finding: finding && sought,
    scroller,
    column,
    resting: rested,
  })
  useLayoutEffect(() => {
    if (!rested && follows) follower.current?.redrawn()
  }, [rested, follows])
  useLayoutEffect(() => {
    narrowRef.current = span.narrow
  })
  // What a step to one of your messages reads when a key is pressed (navigator.ts): nothing
  // about it is worked out while the chat renders.
  const nav = useRef({ rows, starts, more: false, show: span.show })
  useLayoutEffect(() => {
    nav.current = { rows, starts, more: info?.older === true, show: span.show }
  })
  // Steps up past the earliest message here asked for earlier turns: taken (as many as were
  // pressed meanwhile) when they come in; or a jump to a message that wasn't here yet.
  const pending = useRef<{ item: string | null; steps: number; at: number } | null>(null)
  const atTop = span.from === 0
  // A long chat comes with its newest turns only (TasteCode's chats can be very long, and
  // every item here is drawn): the earlier ones are asked for as you near its top. They go in
  // above, so what you were reading is put back where it was.
  const more = info?.older === true
  const count = data.items.length
  useEffect(() => {
    const box = scroller.current
    if (!box || !more || !atTop) return
    const near = () => {
      if (box.scrollTop < OLDER_NEAR) olderChat(id)
    }
    box.addEventListener('scroll', near, { passive: true })
    // A chat too short to scroll has no top to near: more comes at once.
    near()
    return () => box.removeEventListener('scroll', near)
  }, [id, more, count, atTop])
  const first = data.items[0]?.id
  useEffect(() => {
    if (findAsk) doneFind(findAsk.run)
  }, [findAsk])
  // Find looks through what's in the column: with the bar up, all of a long chat is there.
  useEffect(() => {
    if (finding && more) olderChat(id, true)
  }, [finding, more, id])
  useEffect(() => {
    const box = scroller.current
    if (!box || !info) return
    const take = (e: Event) => {
      const said = (e as CustomEvent<VisualReply>).detail
      if (said.text) sendMessage(id, [said], info.setup)
    }
    box.addEventListener('yl-visual-reply', take)
    return () => box.removeEventListener('yl-visual-reply', take)
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.shiftKey) return
      if (!(MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey) || e.key.toLowerCase() !== 'f') return
      const box = scroller.current
      if (!box?.closest('.yl-page[data-on]') || box.closest('[inert]')) return
      // From the sidebar and the tabs too: the row just clicked to open this chat has the focus.
      const focus = document.activeElement
      if (focus && !focus.closest('.nd-main') && (focus.closest(OWN_FIND) || typesText(focus)))
        return
      e.preventDefault()
      setFinding(true)
      box.closest('.yl-thread')?.querySelector<HTMLInputElement>('.yl-find__field')?.select()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  // Escape stops the agent from inside the chat (the thread's own onKeyDown) and with the focus
  // nowhere, as a click into the text leaves it. With Find open that key closes Find (FindBar).
  useEffect(() => {
    if (!stops || finding) return
    const onKey = (e: KeyboardEvent) => {
      if (!looseEscape(e, scroller.current)) return
      e.preventDefault()
      stopChat(id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [id, stops, finding])

  // Where the view's top is for a step: below the fade at the column's top, where the chat's
  // first message sits when it's scrolled to the top.
  const lineOf = (box: HTMLElement, col: HTMLElement) => {
    const edge = box.querySelector(':scope > .yl-edge')?.getBoundingClientRect().height ?? 0
    return box.getBoundingClientRect().top + Math.max(edge, px(getComputedStyle(col).paddingTop))
  }
  const itemEl = (col: HTMLElement, item: string) =>
    col.querySelector<HTMLElement>(`[data-item="${CSS.escape(item)}"]`)
  // What a hit of the palette is in: its message, or (a command, a chat that wasn't open when it
  // was found) its turn, which ends in the row the engine names after it. The turn under way has
  // none yet.
  const boxOf = (hit: { item: string; turn?: string }) => {
    const col = column.current
    if (!col) return null
    const said = hit.item ? itemEl(col, hit.item) : null
    if (said || !hit.turn) return said
    const { rows: all, starts: firsts } = nav.current
    // One that went on after a restart ends in its last part's row, whichever part the hit is in.
    const name = `turn:${hit.turn}`
    const end = all.find(
      (row) =>
        row.kind === 'item' &&
        row.item.kind === 'turn' &&
        (row.item.id === name || partsBefore(row.item).includes(name)),
    )
    const first = end ? firsts[end.turn] : working ? firsts.at(-1) : undefined
    return first === undefined
      ? null
      : col.querySelector(`[data-turn="${CSS.escape(turnKey(all, first))}"]`)
  }
  // Whether that message may still come: Find's rows are only just asked for, or those of its
  // turn come in some with each frame (LongRows).
  const comes = (hit: { item: string; turn?: string }) => {
    const col = column.current
    if (!col || (hit.item && itemEl(col, hit.item))) return false
    return !searching || leaving || Boolean((boxOf(hit) ?? col).querySelector('[data-filling]'))
  }
  // Puts one of your messages at the view's top, drawing its turn first if it isn't drawn.
  const land = (item: string, turn: number) => {
    const box = scroller.current
    const col = column.current
    if (!box || !col) return
    nav.current.show?.(turn, () => {
      const el = itemEl(col, item)
      if (!el) return
      follower.current?.hold()
      box.scrollTop += el.getBoundingClientRect().top - lineOf(box, col)
    })
  }
  const yours = () => {
    const order: string[] = []
    const turnOf = new Map<string, number>()
    for (const row of nav.current.rows)
      if (row.kind === 'item' && row.item.kind === 'user') {
        order.push(row.item.id)
        turnOf.set(row.item.id, row.turn)
      }
    return { order, turnOf }
  }
  const step = (by: -1 | 1) => {
    const box = scroller.current
    const col = column.current
    if (!box || !col) return
    const { rows: all, starts: firsts } = nav.current
    const { order, turnOf } = yours()
    const line = lineOf(box, col)
    // The turn at the view's top: the last drawn one that starts at or above it.
    const turns = new Map<string, number>()
    firsts.forEach((at, turn) => turns.set(turnKey(all, at), turn))
    let topTurn = -1
    let firstDrawn = -1
    for (const wrap of col.querySelectorAll<HTMLElement>(':scope > [data-turn]')) {
      const turn = turns.get(wrap.dataset.turn!)
      const shown = [...wrap.children].find((one) => one.getClientRects().length)
      if (turn === undefined || !shown) continue
      if (firstDrawn < 0) firstDrawn = turn
      if (shown.getBoundingClientRect().top <= line + 2) topTurn = turn
    }
    if (topTurn < 0) topTurn = firstDrawn - 1
    const at = stepFrom(
      order,
      (one) => turnOf.get(one) ?? -1,
      {
        turn: topTurn,
        offset: (one) => {
          const el = itemEl(col, one)
          return el ? el.getBoundingClientRect().top - line : null
        },
      },
      by,
    )
    if (at < 0) {
      // Past the earliest message here: earlier turns are asked for, as scrolling up does.
      if (nav.current.more) {
        const was = pending.current
        // Asked again if nothing came for a while (a page that failed).
        const ask = !was || Date.now() - was.at > 5000
        pending.current = {
          item: null,
          steps: (was?.item === null ? was.steps : 0) + 1,
          at: ask ? Date.now() : was.at,
        }
        if (ask) olderChat(id)
      }
      return
    }
    if (at >= order.length) {
      // Past your last message: the end, which is followed again.
      follower.current?.toEnd(true)
      return
    }
    land(order[at]!, turnOf.get(order[at]!)!)
  }
  const jumpTo = (item: string) => {
    const { order, turnOf } = yours()
    if (order.includes(item)) return land(item, turnOf.get(item)!)
    // A step of the agent's: a helper's row or a task's command, asked for from the panel.
    const place = stepAt(nav.current.rows, item)
    if (place)
      return nav.current.show?.(place.turn, () => {
        const box = scroller.current
        const col = column.current
        if (!box || !col) return
        follower.current?.hold()
        const open = (fold: string) => folds.set(fold, true)
        bringStep({ box, column: col, place, open, line: () => lineOf(box, col) })
      })
    if (!nav.current.more) return
    pending.current = { item, steps: 0, at: Date.now() }
    olderChat(id, true)
  }
  const navRef = useRef({ step, jumpTo })
  useLayoutEffect(() => {
    navRef.current = { step, jumpTo }
  })
  // The rail's marks: worked out again when the number of items or the state changes, not on
  // each streamed piece of an answer (ChatRail.tsx).
  const pick = useRef((item: string) => navRef.current.jumpTo(item))
  const marksKey = `${data.items.length}:${working}`
  const [kept, setKept] = useState<{ key: string; marks: Mark[] } | null>(null)
  let marks = kept?.marks ?? []
  if (kept?.key !== marksKey) {
    marks = marksOf(data.items, working)
    setKept({ key: marksKey, marks })
  }
  // Both out of React's commit (a microtask): a turn far away is drawn at once (flushSync).
  useEffect(() => {
    const p = pending.current
    if (!p) return
    pending.current = null
    queueMicrotask(() => {
      if (p.item) return navRef.current.jumpTo(p.item)
      for (let i = 0; i < p.steps; i++) navRef.current.step(-1)
    })
  }, [first, more])
  // Asked for from outside, a chat may only be opening: it is gone to once its rows are here.
  const jumpAsk = useJumpAsk(data.loaded ? id : '')
  useEffect(() => {
    if (!jumpAsk) return
    doneJump(jumpAsk.run)
    queueMicrotask(() => navRef.current.jumpTo(jumpAsk.item))
  }, [jumpAsk])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = navKey(e)
      if (key === null) return
      const box = scroller.current
      if (!box?.closest('.yl-page[data-on]') || box.closest('[inert]')) return
      if (!keysWelcome(document.activeElement, key !== 'index')) return
      e.preventDefault()
      if (key === 'index') openIndex(id)
      else navRef.current.step(key)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [id])

  const [keptItem, setKeptItem] = useState<{ chat: string; turn: string; item: string } | null>(
    null,
  )
  const onKeep = useCallback((item: string, turn: string | undefined, chat: string) => {
    if (turn) setKeptItem({ chat, turn, item })
  }, [])
  const activeKeep = keptItem?.chat === id ? keptItem : null

  const toLatest = () => {
    if (follower.current) {
      follower.current.toEnd(true)
      return
    }
    const box = scroller.current
    if (!box) return
    box.dispatchEvent(new Event(PUT))
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' })
  }

  if (!summary) {
    if (!known) return null
    return (
      <div className="yl-thread" data-empty="">
        <div className="yl-empty">
          <p className="yl-empty__title">{!host.demo ? 'This chat is gone' : 'An example chat'}</p>
          <p className="yl-empty__detail">
            {!host.demo
              ? 'It was deleted, here or in another window.'
              : 'It’s here to show how the list looks. Start a new chat to work with an agent.'}
          </p>
          <button className="yl-button yl-hov" onClick={onNew}>
            New chat
          </button>
        </div>
      </div>
    )
  }

  const say: Say = (text, { passedOn, setup } = {}) => {
    // One waits already, so no second is sent: that one goes now.
    if (text === CONTINUE && goesOn !== undefined) {
      if (!setup) return void (!working && sendQueuedNow(id, goesOn))
      // It would go to the agent the chat leaves, and the server moves no chat with a message waiting.
      return void unqueue(id, goesOn).then(
        (gone) => gone && sendMessage(id, [{ text }], setup),
        () => {},
      )
    }
    if (info) sendMessage(id, [{ text, ...(passedOn ? { passedOn } : {}) }], setup ?? info.setup)
  }
  // The items as they are when you ask: held here, every streamed piece would make this a new
  // function and draw every row of the chat again.
  const again = (turn: string) => {
    if (info) void tryAgain(id, chatNow(id).data?.items ?? [], turn, info)
  }
  const fork = (at: { before: string } | { after: string }) => {
    const made = forkChat(id, at)
    if (made) onFork(made)
    return made ?? undefined
  }
  const placeOf = (item: ChatItem) => items.indexOf(item)
  const forkable = (turn: Extract<ChatItem, { kind: 'turn' }>) =>
    (turn.state === 'done' && Boolean(turn.point)) ||
    (turn.id === lastTurn &&
      !working &&
      Boolean(info?.session) &&
      items.slice(placeOf(turn) + 1).every((one) => one.kind === 'notice' || one.kind === 'wrap'))
  // The chat box's fork: from the newest turn. Worked out here, so the box keeps the same
  // handler while an answer streams and isn't drawn again with every batch.
  const forkLast = lastEnd && forkable(lastEnd) ? lastEnd.id : undefined
  const waiting = summary.state === 'waiting'
  const lastWork = rows.findLast(
    (row) =>
      row.kind === 'steps' ||
      (row.kind === 'item' && (row.item.kind === 'text' || row.item.kind === 'turn')),
  )
  const flow = chatflow({ chat: id, working, queue, points })
  if (working && nowAfter && lineFor !== nowAfter) setLineFor(nowAfter)
  if (!working && lineFor !== null && nowAfter !== lineFor) setLineFor(null)
  const lined = working || soon || nowAfter === lineFor
  // The line says how many of its steps have folded, and opens to them: "Worked for" takes its
  // place when the turn ends, with the same words in the same place (Earlier.tsx).
  const earlier = line?.kind === 'earlier' ? line : undefined
  const taken = earlier && earlier.steps > 0 ? stepsSaid(earlier.steps) : ''
  const unfold = (fold: string) => {
    const [box, el] = [scroller.current, turnLine.current]
    const open = !opened.has(fold)
    const leads = box && el && (open || readFrom(el))
    folds.set(fold, open)
    // What opens is read from its start, and nothing that comes in meanwhile takes it away.
    if (!leads) return
    follower.current?.hold(true)
    leadToLine(box, el)
  }
  const stands = lined && nowAfter !== undefined
  /** What the line of such work says where the turn has its card and no working line. */
  const earlierHead = (did: string) =>
    (!begun && lastEnd && lastEnd.ms > 0 ? workedFor({ ms: lastEnd.ms }, did) : did) ||
    'Earlier work'
  const nowLine = lined ? (
    <div key="now" className="yl-thread__now" ref={turnLine}>
      <div className="yl-now">
        <span className="yl-now__mark">
          {waiting ? <WaitingIcon /> : moves && <RunningIcon {...look} />}
        </span>
        <span className="yl-now__doing" role="status">
          {soon ? (
            'Going on in a moment'
          ) : waiting ? (
            'Waiting for you'
          ) : (
            <NowWords
              doing={info?.doing ?? ''}
              word={word}
              since={namedSince(data.items, info?.doing ?? '')}
              beside={taken}
            />
          )}
        </span>
        {/* The time at work, all of the turn's: none of it while the app was closed. */}
        {soon ? (
          <span className="yl-now__time">{took(worked)}</span>
        ) : info?.since && moves ? (
          <Clock since={info.since - worked} />
        ) : null}
        {/* All of the line is its button (turn-story.css), but for Stop. */}
        {earlier && (
          <button
            type="button"
            className="yl-now__did"
            aria-expanded={opened.has(earlier.id)}
            aria-label={taken || 'Earlier work'}
            onClick={() => unfold(earlier.id)}
          >
            {taken && `· ${taken}`}
            <ChevronIcon className="yl-tl__chev" size={14} />
          </button>
        )}
        {working && !waiting && stops && overdue > 0 && (
          <Late limit={overdue} steps={awaited(data.items)} onStop={() => stopChat(id)} />
        )}
      </div>
    </div>
  ) : null
  // TasteCode's: the plan that can be built or changed, the newest with nothing said since.
  // Looked for only at rest, among the rows after your last message: nothing while it streams.
  let readyPlan: string | undefined
  for (let at = items.length - 1; !working && at > lastUserAt; at--) {
    const one = items[at]!
    if (one.kind === 'text' && one.plan) {
      readyPlan = one.id
      break
    }
  }

  // A reply's choices answer only until you say something after it (Visual.tsx).
  const answerTo = (item: ChatItem) => {
    if (item.kind !== 'text' || !item.text.includes('```visual')) return undefined
    const at = placeOf(item)
    if (at < 0 || at > lastUserAt) return undefined
    const next = items.slice(at + 1).find((one) => one.kind === 'user')
    return next?.kind === 'user'
      ? next.parts.map((part) => ('text' in part ? part.text : '')).join('')
      : undefined
  }
  const drawRow = (row: ChatRowOf, folded: boolean) => {
    const item = row.kind === 'item' ? row.item : undefined
    const drawn = (
      <ChatRow
        key={rowKey(row)}
        row={row}
        id={id}
        working={working}
        info={info}
        queue={queue}
        points={points}
        say={say}
        again={again}
        fork={fork}
        onChanges={onChanges}
        live={
          (row.kind === 'steps' && working && row === lastWork) ||
          (item?.kind === 'compact' && item.state === 'running' && working && moves)
        }
        // Where the agent can go back to before it: sent again in other words (not
        // while it works), or forked from.
        back={item?.kind === 'user' && !item.queued && rewindable(items, placeOf(item))}
        last={item?.kind === 'turn' && item.id === lastTurn}
        past={item?.kind === 'turn' && begun}
        forkable={item?.kind === 'turn' && forkable(item)}
        patches={item?.kind === 'turn' ? patches.get(item.id) : undefined}
        said={item?.kind === 'turn' ? said.get(item.id) : undefined}
        early={
          item?.kind === 'wrap'
            ? placeOf(item) < lastUserAt
            : item?.kind === 'text' && !!item.plan && item.id !== readyPlan
        }
        answer={item?.kind === 'text' ? answerTo(item) : undefined}
        folded={item?.kind === 'turn' && folded && item.state !== 'failed'}
        gather={
          sawWorking === id &&
          (row.kind === 'work'
            ? row.end.id === lastTurn
            : row.kind === 'earlier' && row.turn === starts.length - 1 && moved)
        }
        alone={row.kind === 'earlier' && !stands ? earlierHead(taken) : undefined}
        under={
          row.kind === 'work' && sawWorking === id && row.end.id === lastTurn ? under : undefined
        }
        keep={
          row.kind === 'work' && activeKeep && row.end.id === activeKeep.turn
            ? activeKeep.item
            : undefined
        }
      />
    )
    // Restore's card goes under a message of yours or a turn's line; the working line under
    // the row it stands under now. Each keeps its key in the turn's one list: a line that moves
    // leaves the rows it moves past as they are.
    const own: ReactNode[] = [drawn]
    if (item?.kind === 'user' || item?.kind === 'turn') own.push(flow.card(item.id))
    // A compaction under way is its own line.
    if (item && item.id === nowAfter && !(item.kind === 'compact' && item.state === 'running'))
      own.push(nowLine)
    return own
  }
  // The drawn turns (window.ts), each in a box of its own that lays out as if it weren't there.
  const drawTurn = (turn: number) => {
    const key = keyOf(turn)
    const at = starts[turn]!
    const own = rows.slice(at, starts[turn + 1] ?? rows.length)
    const folded = own.some((row) => row.kind === 'work')
    return (
      <div
        key={key}
        data-turn={key}
        data-newest={turn === starts.length - 1 || undefined}
        style={{ display: 'contents' }}
      >
        {[
          nowAfter === TURN_TOP && turn === starts.length - 1 ? nowLine : null,
          ...own.flatMap((row) => drawRow(row, folded)),
        ]}
      </div>
    )
  }
  const drawnTurns = []
  for (let turn = span.from; !rested && turn < Math.min(span.to, starts.length); turn++)
    drawnTurns.push(drawTurn(turn))
  if (!rested && span.between !== null)
    drawnTurns.push(<div key="between" data-space="between" style={{ height: span.between }} />)
  for (let turn = Math.max(span.to, span.tail); !rested && turn < starts.length; turn++)
    drawnTurns.push(drawTurn(turn))

  return (
    <div
      className="yl-thread"
      onKeyDown={(e) => {
        if (!stops || !freeEscape(e.nativeEvent)) return
        // Pressed in the text (a step just clicked) with Find open, it closes Find first.
        if (finding && scroller.current?.contains(e.target as Node)) return
        e.preventDefault()
        stopChat(id)
      }}
    >
      <header className="yl-thread__head">
        <ChatTitle key={id} chat={id} title={summary.title} />
        <div className="yl-thread__where">
          {!summary.cwd ? (
            <span className="yl-thread__chip">
              <NoFolderIcon size={14} />
              <span className="yl-thread__name">No folder</span>
            </span>
          ) : host.available ? (
            <FolderChip name={where} folder={chatFolder(summary) ?? summary.cwd} />
          ) : (
            <span className="yl-thread__chip">
              <FolderIcon size={14} />
              <span className="yl-thread__name">{where}</span>
            </span>
          )}
          {summary.branch && (
            <button
              className="yl-thread__chip yl-hov"
              aria-label={`Branch: ${summary.branch}`}
              onClick={onChanges}
            >
              <BranchIcon size={14} />
              <span className="yl-thread__name">{summary.branch}</span>
              <Tip label="Changes" keys={keys('tool:changes', CHANGES_KEYS)} />
            </button>
          )}
          <HeadChanges
            chat={id}
            ended={lastEnd}
            files={info?.files}
            count={data.items.length}
            items={data.items}
            onChanges={onChanges}
          />
          <ContextChip context={info?.context} onInfo={onInfo} />
          {/* Which agent works right now, last so nothing moves; gone when the turn ends
              (WorkingMark.tsx). */}
          {summary.state === 'running' && summary.agent && <WorkingChip agent={summary.agent} />}
        </div>
        <span className="yl-thread__gap" />
        <ToolFold shown={[...opened].filter((key) => !isPromptFold(key)).length > 1}>
          <HeadTool
            label="Collapse all"
            onClick={() => setOpened((was) => new Set([...was].filter(isPromptFold)))}
          >
            <CollapseIcon />
          </HeadTool>
        </ToolFold>
        {!finding && (
          <HeadTool label="Find in chat" keys={FIND_KEYS} onClick={() => setFinding(true)}>
            <SearchIcon />
          </HeadTool>
        )}
        {finding && (
          <FindBar
            column={column}
            scroller={scroller}
            whole={data.loaded && !more && span.from === 0 && span.to === starts.length}
            live={working}
            boxOf={boxOf}
            comes={comes}
            onSearch={(on) => {
              if (on) {
                setSearching(true)
                setSought(true)
              }
              setLeaving(!on)
            }}
            onReveal={(keys) => {
              follower.current?.hold()
              for (const key of keys) folds.set(key, true)
            }}
            ask={findAsk}
            onClose={() => {
              setFinding(false)
              setSought(false)
              scroller.current
                ?.closest('.yl-thread')
                ?.querySelector<HTMLElement>('.yl-chat__field')
                ?.focus({ preventScroll: true })
            }}
          />
        )}
        <HeadTool label="Chat info" keys={keys('tool:info', INFO_KEYS)} onClick={onInfo}>
          <InfoIcon />
        </HeadTool>
      </header>

      <KeepPlace
        chat={id}
        first={first}
        ended={lastTurn}
        keep={activeKeep ? `${activeKeep.turn}:${activeKeep.item}` : undefined}
        onKeep={onKeep}
        box={scroller}
      />
      <div
        className="yl-thread__scroll"
        ref={scroller}
        data-stacked={plan || queued.length > 0 || undefined}
      >
        <div className="yl-edge" aria-hidden />
        <div className="yl-thread__col" ref={column}>
          <Folds value={folds}>
            <FindLeaves value={leaving}>
              <FilesRoot value={summary ? chatFolder(summary) : null}>
                {rested ? (
                  <div aria-hidden data-space="rest" style={{ height: rest }} />
                ) : (
                  <>
                    {span.above !== null && (
                      <div data-space="above" style={{ height: span.above }} />
                    )}
                    {isBlank(data) && !nowLine ? <Nothing chat={id} data={data} /> : drawnTurns}
                    {nowAfter === undefined && nowLine}
                    <GoesOn chat={summary} items={data.items} onSay={say} />
                    <Restored
                      chat={id}
                      loaded={data.loaded}
                      working={working}
                      lastUser={lastUser}
                    />
                  </>
                )}
              </FilesRoot>
            </FindLeaves>
          </Folds>
        </div>
      </div>
      <Quote />
      {!rested && (
        <ChatRail
          marks={marks}
          drawn={`${span.from}:${span.to}:${span.tail}:${starts.length}`}
          scroller={scroller}
          column={column}
          onPick={pick}
        />
      )}

      <div className="yl-thread__dock" ref={dock}>
        <button
          className="yl-thread__jump"
          data-shown={away || undefined}
          inert={!away}
          onClick={(e) => {
            toLatest()
            backToBox(e.currentTarget)
          }}
        >
          <ChevronIcon size={14} />
          Latest
        </button>
        <ComputerRow chat={id} />
        <BesideRow chat={summary} onOpen={onFork} />
        <ChatFleetJobs chat={id} />
        <div className="yl-acc yl-thread__goal" data-open={goal ? '' : undefined} inert={!goal}>
          <div className="yl-acc__inner">
            {goalShown && <GoalCard goal={goalShown} onClear={() => keepGoal(id, null)} />}
          </div>
        </div>
        <div
          className="yl-acc yl-thread__goal"
          data-open={info?.until ? '' : undefined}
          inert={!info?.until}
        >
          <div className="yl-acc__inner">
            {untilShown && <UntilCard until={untilShown} onStop={() => stopUntil(id)} />}
          </div>
        </div>
        <div className="yl-acc yl-thread__plan" data-open={plan || undefined} inert={!plan}>
          <div className="yl-acc__inner">
            <Tasks tasks={tasks} />
          </div>
        </div>
        <ContinueRow chat={summary} info={info} items={data.items} onSay={say} onOpen={onFork} />
        <div
          className="yl-acc yl-thread__queue"
          data-open={queued.length > 0 || undefined}
          inert={queued.length === 0}
        >
          <div className="yl-acc__inner">
            <div className="yl-queue">
              <div className="yl-queue__card">
                {queueShown.length > 0 && (
                  <FoldEach items={queueShown} keyOf={queueKey}>
                    {(item) =>
                      item.kind === 'user' && (
                        <div className="yl-queue__row">
                          <span className="yl-queue__mark">
                            <HistoryIcon size={14} />
                          </span>
                          <span className="yl-queue__words">
                            {(() => {
                              return item.parts.map((part, i) =>
                                'text' in part ? (
                                  <span key={i}>
                                    <PickedWords text={part.text} />
                                  </span>
                                ) : 'image' in part ? (
                                  <span
                                    key={i}
                                    className="yl-msg__chip"
                                    title={part.image}
                                    data-peek={part.thumb}
                                  >
                                    {part.thumb && <img src={part.thumb} alt="" />}
                                    Image {imageNumber(item.parts, i)}
                                  </span>
                                ) : isVoiceMessage(part.file) ? (
                                  <VoiceChip key={i} file={part.file} />
                                ) : (
                                  <span key={i} className="yl-msg__chip" title={part.file}>
                                    <span className="yl-msg__name">{part.file}</span>
                                  </span>
                                ),
                              )
                            })()}
                          </span>
                          {item !== queueShown[0] && (
                            <button
                              className="yl-queue__one yl-hov"
                              onClick={(e) => {
                                sendQueuedNow(id, item.id)
                                backToBox(e.currentTarget)
                              }}
                            >
                              Send now
                            </button>
                          )}
                          <QueueRowActs chat={id} item={item} />
                        </div>
                      )
                    }
                  </FoldEach>
                )}
              </div>
              <div className="yl-queue__tray">
                <span className="yl-queue__note">{queueNote}</span>
                <button
                  className="yl-np__btn yl-queue__now"
                  onClick={(e) => {
                    if (queued[0]) sendQueuedNow(id, queued[0].id)
                    backToBox(e.currentTarget)
                  }}
                >
                  {queueShown.length > 1 ? 'Send next now' : 'Send now'}
                </button>
              </div>
            </div>
          </div>
        </div>
        <Composer
          chat={summary}
          info={info}
          canSteer={queue.steer}
          autoFocus={active && !finding}
          onCommand={(name) => {
            if (name === 'clear') {
              onNew()
              return null
            }
            return forkLast ? fork({ after: forkLast }) : undefined
          }}
        />
      </div>
    </div>
  )
}
