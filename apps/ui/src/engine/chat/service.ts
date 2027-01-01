/**
 * The `chat.*` messages (the sidebar's chats, a chat's items as they happen, sending,
 * stopping, answering), answered from TasteCode's server. It does for the window what the
 * desktop host's chat service does (apps/desktop/src/host/chat), with the server doing the
 * work: every provider's chats run there, are kept there, and are the same in every client.
 *
 * - The list is the server's projects with their chats (`projects.list`), plus what has
 *   happened in each since (the server sends every chat's events to every client).
 * - An opened chat is a `ChatMirror`: the chat's log read once, then its live events, told to
 *   the window a few at a time (every `FLUSH_MS`, as the host does).
 * - A new chat gets its id from the window, to be shown at once; the server gives it another
 *   (`thread.start`), and `local` remembers which is which.
 */
import type {
  ChatCan,
  ChatCommand,
  ChatHit,
  ChatInfo,
  ChatMode,
  ChatPart,
  ChatQuestionWaitMessage,
  ChatSetup,
  ChatSummary,
  ChatWaiting,
} from '@yolren/contracts'
import { CREATIFY_MESSAGE_PREFIX, CREATIFY_PATH } from '@yolren/contracts'
import {
  ATTACHED_FILES_HEADING,
  isIndeterminate,
  FORM_REPLY_PREFIX,
  PASSED_ON_PREFIX,
  type ApprovalMode,
  type ProviderId,
  type ParamsOf,
  type QuestionSettings,
  type ResultOf,
  type ThreadSettings,
} from '../core/dev'
import { isLegacySource, parseSourceId, sourceId } from '../core/sources'
import type {
  ChatClientMessage,
  Connection,
  Emit,
  Kept,
  ProjectsStore,
  RosterStore,
  SessionEntry,
  Source,
  SourceId,
} from '../core/types'
import { readImage } from './images'
import { readVoice, titleWithout, VOICE_MESSAGE } from './voice-messages'
import { startOptions } from '../git/branches'
import { sessionSourcePresentation } from '../lib/provider-presentation'
import { createCheckpoints } from './checkpoints'
import {
  holdsBack,
  foldSetupChanges,
  isQueuedMoveError,
  isTurnBusyMoveError,
  resolvePendingMoveMode,
  refusalOf,
  runnableModeFor,
  afterRefusal,
  sourceHasModel,
  sourceSupportsMode,
  type AccountMove,
  type ModeChange,
  type PendingMove,
} from './access'
import { createChecks } from './checks'
import { createEndings } from './endings'
import { createUntil } from './until'
import { marksOf, type ShownPart } from './items'
import { keptFailedStarts, type FailedStart } from './failed-starts'
import {
  createPendingQueue,
  keptOutbox,
  LINE_WAIT_MS,
  NOT_SENT_BEFORE_CLOSE,
  NOT_SENT_BEFORE_CLOSE_MOVE,
  planOutboxRecovery,
  reconcileThreadEntries,
  type OutboxEntry,
  type OutboxStart,
  type PendingItem,
  type ReorderResult,
} from './outbox'
import { fenced } from './fenced'
import { keepStorageNow } from '../lib/keep-storage'
import { patience } from '../lib/patience'
import { createLocal, LOCAL_KEYS } from './local'
import { blankInfo, ChatMirror, type Entry, type ProviderNotice } from './mirror'
import { createQueue } from './queue'
import { answerWait, questionsIn } from './questions'
import { createReview } from './review'
import { snoozedUntil, type PlacesService } from './places'
import { commandHoldsUntil } from '../shell/background'
import {
  answered,
  atRest,
  atWork,
  renewed,
  saysState,
  sending,
  stopping,
  summaryOf,
  touchesActivity,
  track,
  type Live,
} from './summary'
import { cleanName } from '../../names'
import { commandAskKey, commandEcho, resolveCommandTarget, type CommandsAsk } from './commands-ask'
import { collectSearchHits } from './search-hits'
import { createWaiting } from './waiting'
import {
  FILE_NOT_ATTACHED,
  IMAGE_NOT_ATTACHED,
  MAYBE_NOT_SENT,
  newSession,
  NEW_CHAT,
  NO_MOVE_TO_CONNECTION,
  NO_EDIT,
  NO_REASON,
  notAnswered,
  notChanged,
  FAILED_START,
  NOT_READ,
  notRead,
  notSent,
  startingUp,
  STOPPED_AT_START,
  NO_LINE,
  WAITS_FOR_LINE,
  notStopped,
  SECRET_ANSWER,
  tooBig,
  SWITCHED_ACCOUNT,
  switchedTo,
  switchingTo,
} from './words'

/** What happens in a chat goes to the window together, this often (the host's `FLUSH_MS`). */
export const FLUSH_MS = 24
/** Streamed text of a chat nothing on screen shows goes to the window this often: each time the
    window takes some in, it copies the chat's rows and asks all it shows whether they changed. */
export const AWAY_MS = 1_000
/** How long the line of a move stays when the server's own line doesn't come to replace it. */
const MOVE_SIGN_MS = 10_000
/** How many of a chat's newest turns come when it's opened, and how many more per ask. */
export const NEWEST_TURNS = 30
export const OLDER_TURNS = 30
/** The most turns the server gives in one page. */
const PAGE_MAX = 100
/** How long a chat being opened is read back for something to read before it's shown. */
const READ_BACK_MS = 6000
const TITLE_MAX = 64
/** A chat's first name, until it gets its own: whole words of the message's start. */
export function firstWords(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  if (line.length <= TITLE_MAX) return line
  // One more, so a word that ends at the limit is whole.
  const space = line.slice(0, TITLE_MAX + 1).lastIndexOf(' ')
  // An address or a path as long as that has no words to cut at.
  return line
    .slice(0, space > TITLE_MAX / 2 ? space : TITLE_MAX)
    .replace(/[\s,;:\uD800-\uDBFF]+$/, '')
}

/** What the server turned down about a chat, said in the sidebar's foot (`engine.notice`). */
export const NOT_PINNED = 'Couldn’t pin that chat.'
export const NOT_UNPINNED = 'Couldn’t unpin that chat.'
export const NOT_ARCHIVED = 'Couldn’t archive that chat.'
export const NOT_UNARCHIVED = 'Couldn’t bring that chat back.'
export const NOT_SNOOZED = 'Couldn’t snooze that chat.'
export const DISK_FULL = 'Your disk is full. Chats can’t be saved until there is space again.'
export const NOT_DELETED = 'Couldn’t delete that chat.'
export const NOT_DELETED_WORK =
  'That chat wasn’t deleted: its own checkout has changes that aren’t committed.'
export const NOT_DELETED_UNCHECKED =
  'That chat wasn’t deleted: its own checkout couldn’t be checked for changes that aren’t committed.'
/** Why a chat deleted with others was kept, where the window says it for all of them. */
export const KEPT_WORK = 'Work in its own folder isn’t committed.'
export const KEPT_UNCHECKED = 'Its own folder couldn’t be checked for work that isn’t committed.'

/** Without the places service (a test): only a chat you put away is put away. */
const ARCHIVED_BY_YOU: Pick<PlacesService, 'archived' | 'subscribe'> = {
  archived: (session) =>
    session.lifecycle?.state === 'settled' && session.lifecycle.reason === 'manual',
  subscribe: () => () => {},
}

/** A waiting message that left the server's list becomes an item about now, or was taken back. */
const LEFT_QUEUE_MS = 1500
/** How long an agent may take before the chat says that it is starting. */
const SLOW_START_MS = 4000

/** A message the server took without queueing it has its turn by now, and one it queued while no
    turn runs and no Stop holds the queue gets it next. The chat counts as working until that
    turn starts; this often the server is asked whether it still comes (`starts`). */
export const STARTED_MS = 10_000
/** How often a message from before a reload is looked for while the server starts its turn. */
const RESTORE_LOOKS = 12
/** The most of a pasted file sent as text (the host's limit). */
const PASTED_MAX = 200_000

/** A new chat's agent, account, model, effort and approval mode, as `thread.start` takes them. */
export type RunSetup = Pick<
  ParamsOf<'thread.start'>,
  'provider' | 'agent' | 'connectionId' | 'accountId' | 'model' | 'effort' | 'serviceTier'
> & { approval: ApprovalMode }

const MODES: Record<ChatMode, ApprovalMode> = {
  ask: 'ask',
  auto: 'auto',
  review: 'auto-review',
  full: 'full',
}
const modeOf = (approval: ApprovalMode | undefined): ChatMode =>
  approval === 'auto'
    ? 'auto'
    : approval === 'auto-review'
      ? 'review'
      : approval === 'full'
        ? 'full'
        : 'ask'

/** Why a delete stopped short: the chat's own checkout has work in it. */
const UNCOMMITTED = 'uncommitted work in its checkout'
const UNCHECKED = 'its checkout could not be checked'

const why = (error: unknown) =>
  (error instanceof Error ? error.message : typeof error === 'string' ? error : '') || NO_REASON

const DEFAULT_SETUP: ChatSetup = { agent: '', model: '', effort: '', mode: 'ask' }

/** An agent's proper name while the agents' list hasn't come (or doesn't have it): from the
    window's own table of agents; a provider it has no name for, by its id. */
function properName(provider: ProviderId, agent: string | undefined): string {
  try {
    return sessionSourcePresentation(provider, agent).label || agent || provider
  } catch {
    return agent ?? provider
  }
}

/** A list of a chat's waiting messages as the server gave it, numbered in the order the
    window heard such lists (`heard`): the higher one is the newer. */
type Heard = ResultOf<'thread.queue'> & { heard: number }
/** A chat's settings as the server gave them, numbered so a stale read never overwrites a push. */
type HeardSettings = { settings: ThreadSettings; heard: number }

/** A chat the window has opened (or is starting). */
type Open = {
  /** The id the window knows it by. */
  ui: string
  /** The server's id for it; none while it's being started. */
  thread: string | undefined
  mirror: ChatMirror
  /** The folder it works in as the window names it ('' for none). */
  cwd: string
  /** The folder its agent works in, also for a chat with no project; its rows read paths
      from it ("in src", "outside the chat's folder"). */
  folder: string
  /** Its log is being read: live events wait in `buffer`. */
  loading: boolean
  /** That read, while it's under way: a read that has to come after it waits for it. */
  reading?: Promise<void>
  buffer: Entry[]
  /** The server's newest list of its waiting messages heard while its log was read, and when
      (`heardQueue`): the read's own answer may be older. */
  queueWhileRead?: Heard
  /** The newest `thread.settings` push heard while the chat's log was read. */
  settingsWhileRead?: HeardSettings
  /** The last read of its log failed, and why: what's here is what was read before and what
      came since. It is read again when the window opens it, and after a reconnect. */
  unread: string | undefined
  /** The window has it (`chat.history` went out): events may follow. */
  sent: boolean
  /** The window asked for it (`chat.open`). */
  wanted: boolean
  /** Something on screen shows it (`chat.shown`). */
  shown: boolean
  /** The server has more of it than is here (`behind`): its new rows are to be read, or, once
      later events were put on top of what's here, the whole of it. */
  stale: false | 'tail' | 'whole'
  /** The window left it because the server kept stopping with it in front, or the server went as
      it was read ahead: no reconnect reads it again, only the window does. */
  left?: boolean
  /** Read before anyone opened it (`chat.open` with `ahead`), and nothing has shown it since. */
  ahead?: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  /** The same for text that streams while nothing shows the chat (`AWAY_MS`). */
  awayTimer?: ReturnType<typeof setTimeout>
  /** When the server is asked next whether the turn that is to start still comes. */
  due?: ReturnType<typeof setTimeout>
  /** Where its earlier turns start, when not all of them are here. */
  older: string | null
  /** Earlier turns are being read. */
  paging: boolean
  /** The steps being read whole (`chat.whole`). */
  readingWhole: Set<string>
  /** All of its earlier turns were asked for and aren't here yet. */
  wantAll: boolean
  /** The source it runs on. */
  source: SourceId
  /** The last source and account reported for this thread by `projects.list` / `projects.changed`. */
  lastListedSource: SourceId | undefined
  lastListedAccount: string | undefined
  /** True after a local `changeProvider` succeeded until the server's list reflects the new source. */
  movedLocally: boolean
  /** Its setup as the server keeps it. */
  settings: ThreadSettings
  /** Confirmed permission mode of `source` (separate from pending cross-agent moves). */
  confirmedMode: ChatMode
  /** Optimistic mode while an explicit `thread.setApproval` request is in flight. */
  targetMode: ChatMode | undefined
  /** The same for `thread.setQuestions`. */
  targetQuestions?: QuestionSettings | undefined
  /** Monotonic id and count for in-flight `thread.setApproval` requests. */
  approvalSeq: number
  approvalPending: number
  /** The newest permission change in flight. */
  modeChange: ModeChange | undefined
  /** Serialized permission changes, independent of `chain` so they are never blocked behind a move. */
  approvalChain: Promise<void>
  /** Another source picked for it: it moves there with the next message. */
  move: PendingMove | undefined
  /** The move currently being awaited/executed inside `moveIfAsked`. */
  movingMove: PendingMove | undefined
  /** The account picked for the agent it goes to next. It outlasts a message that was taken back or
      a move that was refused, as the box does, until the chat is there or another agent is picked. */
  accountThere: { agent: SourceId; account: string } | undefined
  /** Another account of its agent picked for it: it moves there next. */
  account: string | undefined
  /** An account move in flight from `chat.setup { account }`: sends behind it abort on failure. */
  accountMove: AccountMove | undefined
  /** What it's sent goes in order, one at a time. */
  chain: Promise<void>
  /** Number of prompts last reported on the server's queue for this chat. */
  serverQueueCount: number
  /** How many messages the window has sent to it: the newest one's number. */
  written: number
  /** The number of the newest message a Stop was pressed for while it was on its way with no turn
      running: the Stop goes right behind the message. One written after it isn't stopped. */
  stopTo: number
  /** The server was asked to start the chat and hasn't answered yet. */
  starting?: Promise<unknown> | undefined
  /** The server was asked to move the chat and hasn't answered yet. */
  changing?: boolean
  /** The server was asked to take a message and hasn't answered yet. */
  asking: boolean
  /** That Stop, once the server was asked for it: done when it answered. */
  stopAsked?: Promise<void> | undefined
  /** The last Stop the server was asked for, until it answers. */
  stopSent?: Promise<unknown> | undefined
  /** A moment after a Stop: whether the chat, shown stopped, still runs on the server. */
  stopCheck?: ReturnType<typeof setTimeout> | undefined
  /** How many messages to it are on their way: sent from the window, not yet answered by the
      server. */
  onTheWay: number
  /** How many waiting messages were asked to go now and have no answer of the server yet. */
  picking: number
  /** Setup changes made before the server had the chat, or while its log was being read. */
  later: Partial<ChatSetup>[]
  /** The newest access change and account move among them: a message written after them is held
      back, as any other, when the server refuses them. */
  laterMode?: ModeChange | undefined
  laterAccount?: AccountMove | undefined
  /** Messages whose sending may or may not have reached the server. */
  unsure: Map<string, ChatPart[]>
  /** Those of them that were handed back to the box, by their id: the server may still have
      been starting the chat's agent for one, which then comes after all. */
  returned: Set<string>
  /** A turn runs outside TasteCode: it can't be stopped from here. */
  elsewhere: boolean
  /** Messages that wait for the turn under way to end before the chat moves (moveIfAsked). */
  atRest: Array<() => void>
  /** Stop was pressed while such a message waited: it and those behind it stay until you send
      again (`stopped`), or until the turn starts of a waiting one you sent (`picked`). */
  held?: 'stopped' | 'picked' | undefined
  /** The connection did not come back in time for a message: those behind it wait no longer. */
  lineGone?: boolean
  /** Stop ended the turn under way here, and the server has not said yet that it has ended. */
  cutting?: boolean
  /** This window asked for the end of the turn under way, by Stop or by Send now. */
  endsTurn?: boolean
  /** Called after the voice message it began with, until an answer names it (`nameFromAnswer`). */
  unnamed?: boolean
  /** That request, until a turn starts or ends: a message sent on it waits for this one. */
  ending?: Promise<unknown> | undefined
  /** How often a Stop was heard, here or from elsewhere: one calls off what was picked before. */
  stops: number
  /** The move under way, while a message waits for it. */
  moving?: Promise<void> | undefined
  /** Whether the local pending-send pump is currently running for this chat. */
  pumping?: boolean
  /** Deleted here, perhaps while it was still being started: nothing more is sent to it. */
  removed?: boolean
}

type PendingSendData = {
  parts: ChatPart[]
  setup: ChatSetup
  number: number
  steer: boolean
  ahead: boolean
  waitAccount?: AccountMove | undefined
  waitMode?: ModeChange | undefined
  pendingMove?: PendingMove | undefined
  /** The message named its agent (`setup` has the chat's, where it did not). */
  named: boolean
  /** Written before the server had the chat. */
  early: boolean
}

/** How long after a Stop the window makes sure that the server runs nothing in the chat. */
export const STOP_CHECK_MS = 4_000
/** How often it asks again for a turn that runs on, before the chat shows it running. */
const STOP_AGAIN = 3

/** How long a message left over for a chat that isn't listed is kept in case the chat comes back. */
export const HIDDEN_KEPT_MS = 90 * 24 * 60 * 60 * 1_000

export function createChatService(deps: {
  connection: Connection
  projects: ProjectsStore
  roster: RosterStore
  emit: Emit
  kept: Kept
  /** False in a window beside the main one (the popped-out side chat): both share the outbox,
      so what it finds there may be the main window's message on its way, not a leftover. */
  recovers?: boolean
  /** Which chats are put away (places.ts). */
  places?: Pick<PlacesService, 'archived' | 'subscribe'>
  /** A turn of an open chat failed: its source and account, for the agents to read the sign-in
      again (a signed-out agent's turn fails, and the chat then offers the way to sign in). */
  onTurnFailed?: (source: SourceId, account: string | undefined) => void
}): {
  handle(message: ChatClientMessage): void
  /** The server's id for a chat the window names, once the server has it. */
  threadOf(ui: string): string | undefined
  /** The id the window knows a chat of the server's by: its own for one it made. */
  uiOf(thread: string): string
  /** Told when a chat the window started gets the server's id. */
  onThread(listener: (ui: string, thread: string) => void): () => void
  /** What the server starts a chat with for a window's setup, as `thread.start` gets it
      here; undefined when no agent is set up to run it. */
  serverSetup(setup: ChatSetup): ServerChatSetup | undefined
  /**
   * What `thread.start` would be told for a chat box setup: the agent, account, model, effort
   * and approval mode, the way a new chat starts. Absent when no agent can run it.
   */
  runSetup(setup: ChatSetup): RunSetup | undefined
  /** How many chats of a provider work now, as the list shows it. The server's own list does not
      tell: nothing is announced in it when a turn begins or ends. */
  working(provider: ProviderId): number
  /** Told whenever that may have changed. */
  onWork(listener: () => void): () => void
} {
  const { connection, projects, roster, emit } = deps
  const places = deps.places ?? ARCHIVED_BY_YOU
  const local = createLocal(deps.kept)
  const failedStarts = keptFailedStarts(deps.kept)
  const outbox = keptOutbox(deps.kept)
  const pending = createPendingQueue<PendingSendData>()
  /** Leftover outbox entries from a previous window run, reconciled once the list is known. */
  const restoring = new Map<string, OutboxEntry>(
    deps.recovers === false ? [] : outbox.all().map((entry) => [entry.id, entry]),
  )
  /** Threads currently reconciling leftover outbox entries against server history and queue. */
  const reconciling = new Set<string>()
  /** Chats to look at once more, and how often each of those messages was looked for. */
  const relooks = new Set<string>()
  const looks = new Map<string, number>()
  /** Those the server is starting an agent for, which this window did not see sent. */
  const coming = new Set<string>()
  const request = connection.request
  /** What the messages written after a change of `later` wait for, by that change. */
  const laterWaits = new WeakMap<
    Partial<ChatSetup>,
    { mode?: ModeChange | undefined; account?: AccountMove | undefined }
  >()

  /** By the window's id, and by the server's. */
  const chats = new Map<string, Open>()
  const threads = new Map<string, Open>()
  const lives = new Map<string, Live>()
  /** Latest live turn start/finish timestamp per thread, kept separate from transient `lives`. */
  const activityAt = new Map<string, number>()
  /** Chats whose note in `lives` is from before a reconnect, and how many lists had come then.
      The first list read after it says how they stand; until then they show as noted, since
      the rows held are older still (a working chat's row can say it rests). */
  const missed = new Set<string>()
  let missedAt = 0
  /** Chats the window made that the server's list doesn't have yet, by the window's id. */
  const fresh = new Map<string, OutboxStart & { thread?: string }>()
  /** Lifecycle changes of ours under way, by chat: an answer that comes after a newer one
      is left alone. */
  const shelving = new Map<string, number>()
  /** Chats started without an account named: the server picked one, which its list says. */
  const accountOwed = new Map<string, Open>()
  /** Who is told when a chat the window started gets the server's id. */
  const started = new Set<(ui: string, thread: string) => void>()
  /** Chats asked for before the list was known. */
  const wanted = new Set<string>()
  let watching = false
  let listOwed = false

  /** How each chat's last turn ended (endings.ts), for its notification. */
  const endings = createEndings()
  /** What waits for you in each chat (waiting.ts), for the overview of all of them. */
  const waiting = createWaiting({
    kept: deps.kept,
    cwdOf: (threadId) => {
      const entry = projects.session(threadId)
      return entry && !entry.project.chat ? entry.project.path : ''
    },
  })
  /** Chats whose newest page is being read for what waits in them. `ended`: asks and
      questions that ended meanwhile; `stale`: a turn began or ended meanwhile (read again). */
  const reading = new Map<string, { ended: Set<string>; stale: boolean }>()
  /** An ask or question of the chat's own agent: not a plan, and not a helper's. */
  const ownAsk = (one: ChatWaiting) => one.kind !== 'plan' && one.helper === undefined
  /** Chats read for the ask or question the server lists them waiting on, while it does. */
  const readForStatus = new Set<string>()

  function readWaiting(threadId: string) {
    if (reading.has(threadId)) return
    const run = { ended: new Set<string>(), stale: false }
    reading.set(threadId, run)
    request('thread.history', { threadId, peek: true, page: { turnLimit: 1 } })
      .then((history) => {
        reading.delete(threadId)
        if (run.stale) return readWaiting(threadId)
        if (
          waiting.read(
            threadId,
            history.events.map((entry) => entry.event),
            run.ended,
          )
        )
          tellList()
      })
      .catch(() => {
        // Not read (the line went, or the chat did): the next list or reconnect asks again.
        reading.delete(threadId)
        readForStatus.delete(threadId)
      })
  }

  /** Chats whose helpers are known: one at work when it is first listed (after a start, or a
      reconnect) is asked for them once, and from then on its own events say it. While that is
      read: the helpers whose row came meanwhile, which is newer. */
  const helpersRead = new Map<string, Set<string> | null>()

  function readHelpers(threadId: string) {
    const heard = new Set<string>()
    helpersRead.set(threadId, heard)
    request('thread.subagents', { threadId })
      .then(({ subagents }) => {
        // Asked again meanwhile, or the chat went.
        if (helpersRead.get(threadId) !== heard) return
        helpersRead.set(threadId, null)
        if (waiting.readHelpers(threadId, subagents, heard)) tellList()
      })
      .catch(() => {
        // A server without the list, or the line went: the next reconnect asks again.
      })
  }

  /** Reads what waits in the chats the list says wait on you and nothing here explains, and
      in those last seen with a plan waiting; forgets what waited in chats that are gone. */
  function readWaitingAll() {
    if (!projects.known) return
    const listed = new Set<string>()
    /** The list was read after the last reconnect. */
    const since = projects.shownHeard() > missedAt
    let gone = false
    for (const project of projects.projects())
      for (const session of project.sessions) {
        listed.add(session.id)
        // At rest with nothing going on, a chat has no helper that could wait.
        const helping = session.running || !!session.background?.agents
        if (!helping && since && waiting.helpersRest(session.id)) gone = true
        if (!helpersRead.has(session.id)) {
          if (helping) readHelpers(session.id)
          else helpersRead.set(session.id, null)
        }
        const asks = session.status === 'approval' || session.status === 'input'
        if (!asks) {
          readForStatus.delete(session.id)
          continue
        }
        if (readForStatus.has(session.id)) continue
        if (waiting.of(session.id)?.some(ownAsk)) continue
        readForStatus.add(session.id)
        readWaiting(session.id)
      }
    for (const id of waiting.keptPlans())
      if (listed.has(id)) readWaiting(id)
      else waiting.forget(id)
    for (const id of helpersRead.keys()) if (!listed.has(id)) helpersRead.delete(id)
    for (const id of waiting.ids()) if (!listed.has(id) && waiting.forget(id)) gone = true
    if (gone) tellList()
  }

  /* ---------- The list ---------- */

  let aging: ReturnType<typeof setTimeout> | undefined

  function summaries(): ChatSummary[] {
    const list: ChatSummary[] = []
    const now = Date.now()
    /** When the next background command grows too old to count as its chat's work. */
    let ages: number | undefined
    for (const project of projects.projects())
      for (const session of project.sessions) {
        const kind = local.kind(session.id)
        // A side chat's or the editor's asks are answered where they were asked.
        const waits = kind ? undefined : waiting.of(session.id)
        const until = session.background && commandHoldsUntil(session.background, now)
        if (until !== undefined) ages = Math.min(ages ?? until, until)
        // A side chat's end is told as a chat's is (features/notify).
        const ended = kind === 'inline' ? undefined : endings.of(session.id)
        const liveUpdated = activityAt.get(session.id)
        const snoozed = snoozedUntil(session)
        list.push(
          summaryOf(project, session, {
            id: local.uiId(session.id),
            live: lives.get(session.id),
            unread: local.unread(session.id),
            kind,
            archived: places.archived(session),
            ...(snoozed === undefined ? {} : { snoozed }),
            ...(ended ? { ended } : {}),
            ...(waits ? { waiting: waits } : {}),
            ...(session.writingBeside ? { beside: session.writingBeside.map(local.uiId) } : {}),
            ...(liveUpdated !== undefined ? { updated: liveUpdated } : {}),
            now,
          }),
        )
      }
    for (const [ui, row] of fresh) {
      if (row.thread && projects.session(row.thread)) fresh.delete(ui)
      else list.push(row.summary)
    }
    clearTimeout(aging)
    // Nothing the server sends says so: the list is told again as that happens.
    aging = ages === undefined ? undefined : setTimeout(tellList, ages - now + 50)
    return list.sort((a, b) => b.updated - a.updated)
  }

  /** Who waits for chats to stop working (`onWork`). */
  const workHeard = new Set<() => void>()

  /** Tells the window the list, once for however many changes came together. */
  function tellList() {
    if ((!watching && workHeard.size === 0) || !projects.known || listOwed) return
    listOwed = true
    queueMicrotask(() => {
      listOwed = false
      if (watching) emit({ type: 'chat.list', chats: summaries() })
      for (const listener of workHeard) listener()
    })
  }

  /** A message of yours on its way to a chat's thread, or no longer: the list says so. */
  function working(threadId: string, on: boolean) {
    if (sending(lives, threadId, on)) tellList()
  }

  /** Chats whose agent takes long to start: the line said "Thinking" while nothing had started
      that could think. An agent that is up answers well within this. */
  const slowStarts = new Map<string, ReturnType<typeof setTimeout>>()
  function startsBy(chat: Open) {
    clearTimeout(slowStarts.get(chat.ui))
    const timer = setTimeout(() => {
      slowStarts.delete(chat.ui)
      const name = sourceOf(chat.source)?.name
      const doing = connection.state !== 'open' ? WAITS_FOR_LINE : name && startingUp(name)
      if (chat.onTheWay === 0 || chat.held || chat.mirror.running || !doing) return
      chat.mirror.patchInfo({ doing })
      schedule(chat)
    }, SLOW_START_MS)
    slowStarts.set(chat.ui, timer)
  }
  /** It started, or won't for this message. */
  function startDone(chat: Open) {
    clearTimeout(slowStarts.get(chat.ui))
    slowStarts.delete(chat.ui)
    const name = sourceOf(chat.source)?.name
    const { doing } = chat.mirror.info
    if (doing !== WAITS_FOR_LINE && !(name && doing === startingUp(name))) return
    chat.mirror.patchInfo({ doing: '' })
    schedule(chat)
  }

  /** The connection went, or is back: what the line of a message on its way says is no longer so. */
  let wasOpen = connection.state === 'open'
  connection.onState((state) => {
    if ((state === 'open') === wasOpen) return
    wasOpen = state === 'open'
    for (const chat of chats.values()) {
      if (chat.onTheWay === 0 || chat.held) continue
      if (wasOpen) startDone(chat)
      startsBy(chat)
    }
  })

  // Another window started a side chat, or read or marked a chat: this one's list says so too.
  deps.kept.onWritten?.((key) => {
    if (key !== null && !LOCAL_KEYS.has(key)) return
    local.reload()
    tellList()
  })

  // Settled chats by themselves count as put away, or not (the sidebar's mode changed).
  places.subscribe(tellList)

  projects.subscribe(() => {
    // The server's list is newer than what was noted from events for chats at rest, unless
    // it came before their last event: a list announced while a turn ran still says it runs,
    // and nothing is announced when it ends.
    // Per chat: a change about another chat says nothing new about this one.
    const shown = projects.shownHeard()
    if (missed.size > 0 && shown > missedAt) {
      for (const id of missed) {
        const live = lives.get(id)
        if (live?.starting || live?.stopping) lives.set(id, renewed(live))
        else lives.delete(id)
      }
      missed.clear()
    }
    for (const [id, live] of lives)
      if (
        atRest(live) &&
        (live.heard === undefined || live.heard < (projects.arrived(id) ?? shown))
      )
        lives.delete(id)
    for (const [id, at] of activityAt) {
      const entry = projects.session(id)
      if (!entry || (entry.session.lastActiveAt ?? 0) >= at) activityAt.delete(id)
    }
    for (const [threadId, chat] of accountOwed) {
      const entry = projects.session(threadId)
      if (!entry) continue
      accountOwed.delete(threadId)
      const listedAccount = entry.session.accountId ?? 'default'
      chat.lastListedAccount = listedAccount
      chat.mirror.patchInfo({ account: listedAccount })
    }
    for (const chat of threads.values()) reconcileFromSession(chat, projects.session(chat.thread!))
    readWaitingAll()
    reconcileOutbox()
    tellList()
    if (projects.known && wanted.size > 0) {
      const asked = [...wanted]
      wanted.clear()
      for (const chat of asked) open(chat)
    }
    replayPendingCommands()
  })

  /* ---------- A chat's setup ---------- */

  const sourceOf = (id: SourceId): Source | undefined => roster.source(id)

  function canOf(source: Source | undefined, elsewhere: boolean): ChatCan {
    const can = source?.capabilities
    // Whether it takes images: left out while that isn't known (the agents' list comes after
    // the chats after a start), since "not known yet" is not "no"; the chat is told again
    // when the list comes. An agent the list doesn't have takes none.
    const images = can
      ? can.imageFiles === true || can.images === true
      : roster.known && !source
        ? false
        : undefined
    return {
      // Going back to an earlier message, and forking, have nothing behind them on the
      // server yet.
      edit: false,
      fork: false,
      stop: !elsewhere && can?.interrupt !== false,
      // Only an agent that asks has questions to turn off.
      questions: can?.userInput === true,
      ...(images === undefined ? {} : { images }),
    }
  }

  const sameCan = (a: ChatCan, b: ChatCan) =>
    Object.keys(a).length === Object.keys(b).length &&
    (Object.keys(b) as (keyof ChatCan)[]).every((key) => a[key] === b[key])

  function setupOf(
    chat: Open,
    entry: SessionEntry | undefined,
    change?: Partial<ChatSetup>,
  ): ChatSetup {
    const before = chat.mirror.info.setup
    const { approval, model, effort, serviceTier } = chat.settings
    const confirmed = approval ? modeOf(approval) : chat.confirmedMode
    const move = chat.move ?? chat.movingMove
    const tier = move?.tier || serviceTier
    const { plan = before.plan } = change ?? {}
    const { ask, waitMinutes } = { ...questionsOf(chat), ...questionsIn(change) }
    return {
      agent: move?.agent ?? chat.source,
      model: move?.model ?? model ?? entry?.session.model ?? '',
      effort: move?.effort ?? effort ?? '',
      ...(tier ? { tier } : {}),
      mode: move?.mode || (chat.targetMode ?? confirmed),
      ...(plan ? { plan: true } : {}),
      ...(ask ? {} : { questions: false }),
      ...(waitMinutes === null ? {} : { wait: waitMinutes }),
    }
  }

  /** What becomes of the chat's questions: what was picked and is on its way to the server, else
      what the server has, else (a chat it was not asked about yet) what the box shows. */
  function questionsOf(chat: Open): QuestionSettings {
    const { questions, wait } = chat.mirror.info.setup
    return (
      chat.targetQuestions ??
      chat.settings.questions ?? { ask: questions !== false, waitMinutes: wait ?? null }
    )
  }

  function applySettings(chat: Open, threadId: string, settings: ThreadSettings) {
    chat.settings = settings
    if (settings.approval) chat.confirmedMode = modeOf(settings.approval)
    chat.mirror.patchInfo({
      setup: setupOf(chat, projects.session(threadId)),
      ...nextAccountOf(chat),
    })
    schedule(chat)
  }

  /** The account picked for the chat that it is not on yet, as the server has it, where that is
      not what the window shows. A pick on its way to the server stays as it was picked. */
  function nextAccountOf(
    chat: Open,
    setup: ChatSetup = chat.mirror.info.setup,
  ): Pick<ChatInfo, 'nextAccount'> {
    if (chat.account || chat.accountMove) return {}
    // One picked together with another agent goes along with the next message, as that agent does.
    const to = (chat.move ?? chat.movingMove)?.agent ?? shownIn(setup)
    const away = to !== undefined && to !== chat.source
    const next = (away ? thereOf(chat, to).account : chat.settings.nextAccountId) ?? null
    return (chat.mirror.info.nextAccount ?? null) === next ? {} : { nextAccount: next }
  }

  /** The agent a box shows by its own setup; none for a chat that could not be read. */
  const shownIn = (setup: ChatSetup): SourceId | undefined => {
    const ref = parseSourceId(setup.agent)
    return ref && sourceId(ref)
  }

  /** The account picked for `agent`, where the chat is not on that agent yet. */
  const thereOf = ({ accountThere }: Open, agent: SourceId): { account?: string } =>
    accountThere?.agent === agent ? { account: accountThere.account } : {}

  /** Reconciles an open chat when another client (or a lost-reply move) moved it on the server. */
  function applyRemoteSourceChange(
    chat: Open,
    nextSource: SourceId,
    nextAccount: string,
    hintModel: string | undefined,
    entry: SessionEntry | undefined,
    fetchSettings: boolean,
  ) {
    chat.source = nextSource
    chat.movedLocally = false
    chat.accountThere = undefined
    if (chat.move?.agent === nextSource) chat.move = undefined
    const nextModel =
      hintModel ??
      (sourceHasModel(sourceOf(nextSource), chat.settings.model) ? chat.settings.model : undefined)
    chat.settings = {
      ...(chat.settings.approval ? { approval: chat.settings.approval } : {}),
      ...(chat.settings.questions ? { questions: chat.settings.questions } : {}),
      ...(nextModel ? { model: nextModel } : {}),
    }
    chat.mirror.patchInfo({
      setup: setupOf(chat, entry),
      can: canOf(sourceOf(nextSource), chat.elsewhere),
      account: nextAccount,
    })
    schedule(chat)
    if (fetchSettings && chat.thread) {
      const threadId = chat.thread
      const at = heardSettings
      void request('thread.settings', { threadId })
        .then((settings) => {
          if (threads.get(threadId) !== chat || chat.loading || chat.source !== nextSource) return
          if (heardSettings > at) return
          applySettings(chat, threadId, settings)
        })
        .catch(() => undefined)
    }
  }

  /** Checks a session entry from the server's list against an open chat's source and account. */
  function reconcileFromSession(
    chat: Open,
    entry: SessionEntry | undefined,
    read?: 'load' | 'recover',
  ) {
    if (!entry || !chat.thread || chat.moving) return
    const listedSource = sourceId(entry.session)
    const listedAccount = entry.session.accountId ?? 'default'
    const sourceChangedInList =
      chat.lastListedSource !== undefined && listedSource !== chat.lastListedSource
    const accountChangedInList =
      chat.lastListedAccount !== undefined && listedAccount !== chat.lastListedAccount
    chat.lastListedSource = listedSource
    chat.lastListedAccount = listedAccount
    if (listedSource === chat.source) chat.movedLocally = false
    const settling = read !== undefined && !chat.movedLocally
    if (listedSource !== chat.source && (sourceChangedInList || settling)) {
      applyRemoteSourceChange(
        chat,
        listedSource,
        listedAccount,
        entry.session.model,
        entry,
        read !== 'load',
      )
      return
    }
    if (listedAccount !== chat.mirror.info.account && (accountChangedInList || settling)) {
      chat.mirror.patchInfo({ account: listedAccount })
      schedule(chat)
    }
  }

  /** A "moved to another agent" line names the agent and the model as the model menu does:
      the agent's listed name and the model's display name, never their ids (the owner read
      "Switched to Claude Code · fable"). Until the agents' list has come, the agent's proper
      name and the model's id; `renameNotices` words the line again when the list comes. */
  function noticeText(notice: ProviderNotice): string {
    if (notice.accountOnly) return SWITCHED_ACCOUNT
    const where = whereOf(notice)
    return notice.reason === 'session_missing' ? newSession(where) : switchedTo(where)
  }

  function whereOf(notice: Pick<ProviderNotice, 'provider' | 'agent' | 'model'>): string {
    const source =
      sourceOf(sourceId({ provider: notice.provider, agent: notice.agent })) ??
      (notice.agent ? undefined : sourceOf(notice.provider))
    const name = source?.name ?? properName(notice.provider, notice.agent)
    const model = notice.model
      ? (source?.models.find((one) => one.id === notice.model)?.displayName ?? notice.model)
      : undefined
    return [name, model].filter(Boolean).join(' · ')
  }

  /** `folder`: the folder the chat's agent works in, when `cwd` (a chat with no project: '')
      does not name it; the chat's rows read paths from it. */
  function make(
    ui: string,
    thread: string | undefined,
    cwd: string,
    setup: ChatSetup,
    folder = cwd,
  ): Open {
    const entry = thread ? projects.session(thread) : undefined
    const chat: Open = {
      ui,
      thread,
      mirror: new ChatMirror({ cwd: folder, setup, noticeText }),
      cwd,
      folder,
      loading: false,
      buffer: [],
      unread: undefined,
      sent: false,
      wanted: false,
      shown: true,
      stale: false,
      timer: undefined,
      older: null,
      paging: false,
      readingWhole: new Set(),
      wantAll: false,
      source: setup.agent,
      lastListedSource: entry ? sourceId(entry.session) : undefined,
      lastListedAccount: entry ? (entry.session.accountId ?? 'default') : undefined,
      movedLocally: false,
      settings: {},
      confirmedMode: setup.mode,
      targetMode: undefined,
      approvalSeq: 0,
      approvalPending: 0,
      modeChange: undefined,
      approvalChain: Promise.resolve(),
      move: undefined,
      movingMove: undefined,
      accountThere: undefined,
      account: undefined,
      accountMove: undefined,
      chain: Promise.resolve(),
      serverQueueCount: 0,
      written: 0,
      stopTo: 0,
      asking: false,
      onTheWay: 0,
      picking: 0,
      stops: 0,
      later: [],
      unsure: new Map(),
      returned: new Set(),
      elsewhere: false,
      atRest: [],
    }
    chats.set(ui, chat)
    if (thread) threads.set(thread, chat)
    return chat
  }

  /** The server's id for a chat the window names, if the server has it. */
  function threadOf(ui: string): string | undefined {
    const known = chats.get(ui)?.thread ?? local.aliased(ui)
    if (known) return known
    return projects.session(ui) ? ui : undefined
  }

  /* ---------- Telling the window ---------- */

  function unschedule(chat: Open) {
    clearTimeout(chat.timer)
    clearTimeout(chat.awayTimer)
    chat.timer = chat.awayTimer = undefined
  }

  function sendHistory(chat: Open) {
    unschedule(chat)
    // What's queued is in the history itself.
    chat.mirror.drain()
    chat.sent = true
    emit({
      type: 'chat.history',
      chat: chat.ui,
      ...chat.mirror.history(),
      ...(chat.unread === undefined ? {} : { failed: chat.unread }),
    })
  }

  function flush(chat: Open) {
    unschedule(chat)
    // Not shown yet: what's queued goes with the history when it does.
    if (!chat.sent || chat.loading) return
    const { events, reset } = chat.mirror.drain()
    if (reset) sendHistory(chat)
    else if (events.length > 0) emit({ type: 'chat.events', chat: chat.ui, events })
    // A long output and a think are told in steps (mirror.ts): the rest follows, also when
    // nothing more comes.
    if (chat.mirror.pending) scheduleText(chat)
  }

  const schedule = (chat: Open) => {
    chat.timer ??= setTimeout(() => flush(chat), FLUSH_MS)
  }
  /** For streamed text: what else happens in a chat is told at once, shown or not. */
  const scheduleText = (chat: Open) => {
    if (chat.shown) schedule(chat)
    else chat.awayTimer ??= setTimeout(() => flush(chat), AWAY_MS)
  }

  const note = (chat: Open, text: string) => {
    chat.mirror.note(`note:${crypto.randomUUID()}`, text)
    schedule(chat)
  }

  // The agents' list came or changed: what each open chat's agent can do is read again. A
  // chat opened before the list came was told only what was known then.
  roster.subscribe(() => {
    for (const chat of chats.values()) {
      // Its "Switched to" lines name the agent and model as the list has them.
      if (chat.mirror.renameNotices()) schedule(chat)
      const before = chat.mirror.info.can
      if (!before) continue
      const can = canOf(sourceOf(chat.source), chat.elsewhere)
      if (sameCan(before, can)) continue
      chat.mirror.patchInfo({ can })
      schedule(chat)
    }
    replayPendingCommands()
  })

  /* ---------- Waiting messages, and going back (queue.ts, checkpoints.ts) ---------- */

  const chatOf = (ui: string) => chats.get(ui)
  const waitList = createQueue({
    request,
    emit,
    chatOf,
    flush,
    note,
    why,
    localItems: (chat) => pending.queuedIds(chat.ui),
    holds: (chat) => chat.held !== undefined,
  })
  const points = createCheckpoints({
    request,
    emit,
    on: connection.on,
    chatOf,
    byThread: (thread) => threads.get(thread),
    reload: reread,
    why,
  })
  const checks = createChecks({ request, emit, threadOf, why })
  const until = createUntil({
    request,
    on: connection.on,
    threadOf,
    chatOf,
    byThread: (thread) => threads.get(thread),
    tell: schedule,
    note,
    why,
  })
  const review = createReview({ request, emit, threadOf, why })

  /* ---------- Events ---------- */

  connection.on('thread.event', ({ threadId, event, seq }) => {
    const chat = threads.get(threadId)
    if (event.type === 'item.delta') {
      // The hot path: streamed text, hundreds of pieces a second. A chat that isn't open
      // has nothing to do with it; the sidebar's state doesn't change with it.
      if (!chat) return
      if (chat.stale) chat.stale = 'whole'
      if (chat.loading) chat.buffer.push({ seq, event })
      else {
        chat.mirror.delta(event.itemId, event.turnId, event.textDelta, seq)
        scheduleText(chat)
      }
      return
    }
    const read = reading.get(threadId)
    if (read) {
      if (event.type === 'approval.resolved' || event.type === 'user_input.resolved')
        read.ended.add(event.id)
      else if (
        event.type === 'turn.started' ||
        event.type === 'turn.completed' ||
        event.type === 'thread.error'
      )
        read.stale = true
    }
    if ((event.type === 'item.started' || event.type === 'item.completed') && event.item.subagent)
      helpersRead.get(threadId)?.add(event.item.id)
    endings.heard(threadId, event)
    const waited = waiting.heard(threadId, event)
    if (missed.has(threadId) && saysState(event)) {
      missed.delete(threadId)
      const before = lives.get(threadId)
      lives.set(threadId, renewed(before, before?.running))
    }
    const eventAt = Date.now()
    if (touchesActivity(event)) activityAt.set(threadId, eventAt)
    // Stopped here before it ended: a message sent since is still on its way.
    const sentSince =
      event.type === 'turn.completed' &&
      event.turnId === chat?.mirror.cutting &&
      lives.get(threadId)?.starting === true
    let changed = track(lives, threadId, event, eventAt)
    if (sentSince) sending(lives, threadId, true)
    if (event.type === 'turn.completed' && chat) chat.cutting = false
    if (
      event.type === 'approval.resolved' &&
      waited &&
      !lives.has(threadId) &&
      projects.session(threadId)?.session.status === 'approval' &&
      !waiting.of(threadId)?.some(ownAsk)
    )
      changed = answered(lives, threadId)
    if (waited && !changed) tellList()
    if (changed) {
      lives.get(threadId)!.heard = projects.heard()
      // Finished while nobody may have been looking: unread, until the window says it's seen.
      if (changed.ended && !local.kind(threadId)) local.setUnread(threadId, true)
      tellList()
    }
    if (!chat) return
    if (event.type === 'turn.started') {
      startDone(chat)
      chat.ending = undefined
      settleLater(chat, waitList.began(chat))
    }
    if (event.type === 'turn.started' && chat.held === 'picked') release(chat)
    if (event.type === 'thread.error') {
      notPicked(chat)
      settleLater(chat, waitList.away(chat))
    }
    // Also while its history is still read: a new chat's first turn can fail that soon.
    if (event.type === 'turn.completed' && event.status === 'failed')
      deps.onTurnFailed?.(chat.source, projects.session(threadId)?.session.accountId)
    if (chat.stale) chat.stale = 'whole'
    if (chat.loading) chat.buffer.push({ seq, event })
    else {
      chat.mirror.apply(event, seq)
      if (
        !chat.moving &&
        event.type === 'item.completed' &&
        event.item.type === 'notice' &&
        event.item.notice?.kind === 'provider'
      ) {
        const notice = event.item.notice
        const noticedSource = sourceId({ provider: notice.provider, agent: notice.agent })
        const noticedAccount = notice.accountId ?? 'default'
        if (noticedSource !== chat.source) {
          applyRemoteSourceChange(
            chat,
            noticedSource,
            noticedAccount,
            notice.model,
            projects.session(threadId),
            true,
          )
          void projects.refresh()
        } else if (noticedAccount !== chat.mirror.info.account) {
          chat.mirror.patchInfo({ account: noticedAccount })
          void projects.refresh()
        }
      }
      if (chat.returned.size > 0) arrived(chat)
      // Stop was pressed for the message this turn is for: it ends here as it starts.
      if (event.type === 'turn.started' && lives.get(threadId)?.stopping) cut(chat)
      if (event.type === 'turn.completed' || event.type === 'thread.error') {
        clearTimeout(chat.stopCheck)
        // Read again once somebody looks at it anew: nothing is added under the eye.
        if (chat.mirror.short) chat.stale = 'whole'
        chat.elsewhere = false
        // Stopped from the phone, another window or before an update: what waits here stays too.
        turnEnded(chat, event)
        rested(chat)
        nameFromAnswer(chat, threadId)
      }
      schedule(chat)
    }
  })

  /** How many lists of waiting messages the window has heard (`Heard`). */
  let heardQueues = 0
  const heardQueue = (queue: ResultOf<'thread.queue'>): Heard => ({
    ...queue,
    heard: ++heardQueues,
  })
  /** The newer of the list a read of the chat asked for and one heard while it ran. A message
      sent as the read began may be on the second only: with the first, its row would miss the
      paths of its pictures (and so its Edit) until the next list, which may never come. */
  function newestQueue(chat: Open, read: Heard | undefined): Heard | undefined {
    const heard = chat.queueWhileRead
    chat.queueWhileRead = undefined
    if (!heard || (read && heard.heard < read.heard)) return read
    // What an agent is started for is said to a question only.
    return read?.starting ? { ...heard, starting: read.starting } : heard
  }

  /** How many settings snapshots the window has heard (`HeardSettings`). */
  let heardSettings = 0
  const heardSetting = (settings: ThreadSettings): HeardSettings => ({
    settings,
    heard: ++heardSettings,
  })
  function takeSettingsWhileRead(chat: Open): HeardSettings | undefined {
    const heard = chat.settingsWhileRead
    chat.settingsWhileRead = undefined
    return heard
  }
  function newestSettings(chat: Open, read: HeardSettings | undefined): ThreadSettings {
    const heard = takeSettingsWhileRead(chat)
    if (heard && (!read || heard.heard > read.heard)) return heard.settings
    return read?.settings ?? {}
  }

  connection.on('thread.queue', ({ threadId, items, canSteer, held }) => {
    const chat = threads.get(threadId)
    if (chat && !chat.loading) queued(chat, items)
    // Being read: the read applies it when it ends, if it's newer than what the read asked.
    else if (chat)
      chat.queueWhileRead = heardQueue({ items, canSteer, ...(held === undefined ? {} : { held }) })
    if (!chat) return
    chat.serverQueueCount = items.length
    waitList.tell(chat, items, canSteer, held)
    rested(chat)
    // Held by a Stop, or back because the agent did not take it: nothing starts any more.
    if ((chat.onTheWay === 0 || chat.held) && !chat.picking && waitList.rests(chat)) {
      notPicked(chat)
      working(threadId, false)
    }
  })

  connection.on('thread.settings', ({ threadId, settings }) => {
    const chat = threads.get(threadId)
    if (!chat) return
    const snapshot = heardSetting(settings)
    if (chat.loading) chat.settingsWhileRead = snapshot
    else applySettings(chat, threadId, settings)
  })

  connection.on('storage.full', () => emit({ type: 'engine.notice', text: DISK_FULL }))

  // A provider's own app wrote to a chat's saved conversation: what's here may be behind.
  connection.on('providerHistory.changed', ({ threadIds }) => {
    for (const id of threadIds) {
      const chat = threads.get(id)
      if (chat) behind(chat)
    }
  })

  connection.onResync(() => {
    // What was noted from events may have missed some: the list (read again) says, once it
    // is here. Telling the window now would show the rows from before the reconnect, and a
    // chat that works would count as finished.
    missedAt = projects.heard()
    for (const id of lives.keys()) missed.add(id)
    endings.clear()
    // So may what waits: it is read again with the list. A helper that waits stays until then.
    waiting.reconnected()
    helpersRead.clear()
    readForStatus.clear()
    for (const run of reading.values()) run.stale = true
    readWaitingAll()
    // At rest in the list from before the line went says nothing: the next one is asked.
    for (const [id, read] of helpersRead) if (read === null) helpersRead.delete(id)
    for (const chat of chats.values()) {
      if (!chat.thread) continue
      // It shows what runs there from here on, which may have been started elsewhere since a Stop
      // that the server has answered.
      if (!chat.stopSent && !chat.cutting) clearTimeout(chat.stopCheck)
      // The read under way may be past what was missed, and shows only its end: once more, whole.
      if (chat.loading) chat.stale = 'whole'
      void recover(chat)
    }
    reconcileOutbox()
  })

  /** A chat shows those of its messages from before this window that its agent is started for. */
  function showComing(chat: Open) {
    if (coming.size === 0 || chat.loading) return
    for (const { id, chat: ui, thread, parts, at } of restoring.values()) {
      if (!coming.has(id) || chat.mirror.has(id)) continue
      if (ui !== chat.ui && (thread ?? threadOf(ui)) !== chat.thread) continue
      chat.mirror.addUser(id, shownParts(parts), at, false)
      schedule(chat)
    }
  }

  function forgetRestored({ id }: OutboxEntry, handsBack = false) {
    coming.delete(id)
    restoring.delete(id)
    looks.delete(id)
    if (handsBack) outbox.handBack(id)
    else outbox.forget(id)
  }

  function restoreDraft(entry: OutboxEntry, thread?: string, kind?: ChatSummary['kind']) {
    const { chat, id, parts } = entry
    const asked = thread !== undefined && entry.asked
    const open = chats.get(chat) ?? (thread === undefined ? undefined : threads.get(thread))
    if (asked) open?.returned.add(id)
    if (open && coming.has(id)) {
      open.mirror.removeItem(id)
      schedule(open)
    }
    forgetRestored(entry, true)
    emit({
      type: 'chat.draft',
      chat,
      parts,
      why: thread && entry.move ? NOT_SENT_BEFORE_CLOSE_MOVE : NOT_SENT_BEFORE_CLOSE,
      earlier: true,
      ...(asked ? { item: id } : {}),
      ...(kind ? { gone: true, kind } : {}),
    })
  }

  function reconcileOutbox() {
    if (!projects.known || restoring.size === 0) return
    const plan = planOutboxRecovery([...restoring.values()], {
      threadOf,
      hasSession: (threadId) => projects.session(threadId) !== undefined,
    })
    for (const entry of plan.orphans) {
      // A chat that isn't listed may only be hidden (its project was taken out of the sidebar):
      // its message is looked at again when the chat is back.
      const hidden = (entry.thread ?? threadOf(entry.chat)) !== undefined
      if (!hidden || Date.now() - entry.at > HIDDEN_KEPT_MS) forgetRestored(entry)
    }
    for (const { entries, start } of plan.unstarted)
      for (const entry of entries) restoreDraft(entry, undefined, start.summary.kind)
    if (connection.state !== 'open') return
    for (const { thread: threadId, entries } of plan.reconcile) {
      if (reconciling.has(threadId) || relooks.has(threadId)) continue
      reconciling.add(threadId)
      void Promise.all([
        request('thread.history', { threadId, peek: true, page: { turnLimit: NEWEST_TURNS } }),
        request('thread.queue', { threadId }),
      ])
        .then(([history, queue]) => {
          const still = entries.filter((entry) => restoring.has(entry.id))
          const events = [...(history.page?.opening ?? []), ...history.events]
          const { owned, missing } = reconcileThreadEntries(still, events, queue.items)
          for (const entry of owned) forgetRestored(entry)
          // The server lists a message only once its agent has it: while a turn is being
          // started, one it was asked to take may be the one that starts it. Its agent comes back
          // first after a start of the app: no turn runs then, and the list says that it starts.
          const comes = history.running || projects.session(threadId)?.session.status === 'starting'
          for (const entry of missing) {
            // The server says itself that this one is on its way: then however long it takes.
            if (queue.starting?.includes(entry.id)) coming.add(entry.id)
            else {
              const count = (looks.get(entry.id) ?? 0) + 1
              if (!entry.asked || !comes || count > RESTORE_LOOKS) {
                restoreDraft(entry, threadId)
                continue
              }
              looks.set(entry.id, count)
            }
            if (relooks.has(threadId)) continue
            relooks.add(threadId)
            setTimeout(() => {
              relooks.delete(threadId)
              reconcileOutbox()
            }, STARTED_MS)
          }
          const chat = threads.get(threadId)
          if (chat) showComing(chat)
        })
        .catch(() => {
          // Keep the entries for the next resync.
        })
        .finally(() => reconciling.delete(threadId))
    }
  }

  /** The server's list of a chat's waiting messages. */
  function queued(chat: Open, items: ResultOf<'thread.queue'>['items']) {
    const left = chat.mirror.setQueue(items)
    if (chat.returned.size > 0)
      arrived(
        chat,
        items.map((item) => item.id),
      )
    schedule(chat)
    settleLater(chat, left)
  }

  /** Whether a turn of the chat runs or is being started, as the server has it. While it can't
      be asked, that stays as it was: the next time says. */
  const turnComes = (threadId: string): Promise<boolean> =>
    request('thread.history', { threadId, peek: true, afterSeq: Number.MAX_SAFE_INTEGER }).then(
      (history) => history.running,
      () => connection.state !== 'open' || projects.session(threadId) !== undefined,
    )

  /**
   * A turn is to start for what was sent. The server takes a restore point first (23 s on a busy
   * computer) and says nothing until the agent has the message. So the chat works until the turn
   * starts, the message is back in the server's list, a Stop holds it, or the server, asked every
   * so often, says that no turn is being started.
   */
  function starts(chat: Open, threadId: string, round = 0) {
    clearTimeout(chat.due)
    const waits = () => lives.get(threadId)?.starting === true
    chat.due = setTimeout(async () => {
      if (!waits()) return notPicked(chat)
      const comes = await turnComes(threadId)
      if (!waits()) return notPicked(chat)
      // One sent or picked meanwhile is on its way itself, unless it waits for this very rest.
      const onTheWay = chat.onTheWay > 0
      if (comes || chat.picking || (onTheWay && chat.atRest.length === 0 && !chat.held))
        return starts(chat, threadId)
      // The one picked goes once the agent has ended the stopped turn, for which the server gives
      // it half a minute and then starts it anew.
      if (chat.held === 'picked' && firstListed(chat) && waitList.goes(chat) && round < 6)
        return starts(chat, threadId, round + 1)
      if (!onTheWay || chat.held) working(threadId, false)
      nothingStarts(chat, waitList.away(chat))
    }, STARTED_MS)
  }

  /** No turn comes for what left the server's list: its rows go. */
  function nothingStarts(chat: Open, left: readonly string[]) {
    notPicked(chat)
    chat.endsTurn = false
    dropLeft(chat, left)
    waitList.nothingStarts(chat)
    rested(chat)
  }

  /** The waiting message you sent did not start: what waits behind it stays until you send again.
      Left as picked it would wait for a turn that never comes, and so would all sent later. */
  function notPicked(chat: Open) {
    if (chat.held === 'picked' && !chat.picking) chat.held = 'stopped'
  }

  /** Those that left the server's list and still stand here as waiting. */
  const stillWaiting = (chat: Open, left: readonly string[]) =>
    left.filter(
      (id) =>
        chat.mirror.userRow(id)?.queued && !chat.mirror.confirmed(id) && !waitList.lists(chat, id),
    )

  /** What was sent or picked does not go: the chat rests, unless another message is on its way. */
  function restsUnlessStarting(chat: Open, threadId: string) {
    if (stillWaiting(chat, waitList.away(chat)).length > 0) starts(chat, threadId)
    else working(threadId, false)
  }

  function dropLeft(chat: Open, left: readonly string[]) {
    for (const id of stillWaiting(chat, left)) chat.mirror.removeItem(id)
    flush(chat)
  }

  function settleLater(chat: Open, left: readonly string[]) {
    if (left.length > 0) setTimeout(() => void settleLeft(chat, left), LEFT_QUEUE_MS)
  }

  /** Each message that left the server's list either went to the agent, and comes as an item with
      the same id once its turn starts, or was taken back in another window: then it's still
      waiting here, and goes. */
  async function settleLeft(chat: Open, left: readonly string[]): Promise<void> {
    const threadId = chat.thread
    const waiting = stillWaiting(chat, left)
    if (waiting.length > 0 && (!threadId || chat.mirror.running)) dropLeft(chat, left)
    // Handed to the turn under way, or taken back elsewhere: no turn starts for it, so nothing
    // may go on waiting for one (a message that moves the chat waited for good).
    if (waiting.length === 0 || !threadId || chat.mirror.running) {
      waitList.settled(chat, left)
      return rested(chat)
    }
    // Something sent from here is being started: `starts` says what becomes of it. One that waits
    // for the chat to rest is not: it would wait for good. Nor is one a Stop holds.
    const sends = chat.atRest.length === 0 && chat.held !== 'stopped'
    if (chat.picking || (lives.get(threadId)?.starting === true && sends)) return
    const comes = await turnComes(threadId)
    if (stillWaiting(chat, left).length === 0) return
    if (!comes) return nothingStarts(chat, left)
    if (chat.mirror.running) return dropLeft(chat, left)
    working(threadId, true)
    starts(chat, threadId)
  }

  /* ---------- Opening ---------- */

  function open(ui: string, ahead = false) {
    const known = chats.get(ui)
    if (known) {
      known.wanted = true
      known.ahead = ahead
      const { left } = known
      known.left = false
      // Being read, or being started: it's sent when there's something to send.
      if (!known.loading) {
        if (known.unread !== undefined || (left && known.thread)) void load(known)
        else sendHistory(known)
      }
      looked(known, !ahead)
      return
    }
    const thread = threadOf(ui)
    const entry = thread ? projects.session(thread) : undefined
    if (!entry) {
      if (!projects.known) wanted.add(ui)
      else
        emit({
          type: 'chat.history',
          chat: ui,
          items: [],
          info: blankInfo(DEFAULT_SETUP),
          missing: true,
        })
      return
    }
    const chat = make(
      ui,
      entry.session.id,
      entry.project.chat ? '' : entry.project.path,
      { ...DEFAULT_SETUP, agent: sourceId(entry.session), model: entry.session.model ?? '' },
      entry.project.path,
    )
    chat.wanted = true
    chat.ahead = ahead
    chat.shown = !ahead
    void load(chat)
  }

  /** What's known beside the items once a chat's log has been read. */
  function finishRead(
    chat: Open,
    history: Pick<ResultOf<'thread.history'>, 'running' | 'runningElsewhere' | 'approval'>,
    queue: Heard | undefined,
    read: 'load' | 'recover',
  ) {
    const entry = chat.thread ? projects.session(chat.thread) : undefined
    const recovering = read === 'recover'
    reconcileFromSession(chat, entry, read)
    if (history.approval && !chat.settings.approval)
      chat.settings = { ...chat.settings, approval: history.approval }
    if (chat.settings.approval) chat.confirmedMode = modeOf(chat.settings.approval)
    chat.elsewhere = !history.running && history.runningElsewhere === true
    // Still the turn that Stop ended here: the server is at it, or never heard of that Stop.
    const cutHere = history.running && chat.mirror.cutting !== undefined
    if (cutHere) {
      // One it has yet to answer is that Stop: a second would be for what was sent since.
      if (!chat.stopSent) {
        chat.stopAsked = undefined
        void askStop(chat, chat.thread!)
      }
    } else cutDone(chat, history.running)
    const under = (history.running && !cutHere) || chat.elsewhere
    // The log can end mid-turn with nothing under way (the app was closed on it).
    if (!under && chat.mirror.running) chat.mirror.stopped()
    const info: Partial<ChatInfo> = {
      setup: setupOf(chat, entry),
      can: canOf(sourceOf(chat.source), chat.elsewhere),
      older: chat.older !== null,
      ...nextAccountOf(chat),
    }
    if (!chat.movedLocally) info.account = entry?.session.accountId || 'default'
    if (under && !chat.mirror.info.since) info.since = Date.now()
    chat.mirror.patchInfo(info)
    void until.read(chat)
    if (queue) {
      chat.serverQueueCount = queue.items.length
      if (recovering) queued(chat, queue.items)
      else chat.mirror.setQueue(queue.items)
    }
    confirm(
      chat,
      queue?.items.map((item) => item.id),
      queue?.starting,
    )
    if (!recovering) chat.loading = false
    showComing(chat)
    applyDeferredSetup(chat, true)
    if (recovering) flush(chat)
    else sendHistory(chat)
    if (queue) waitList.tell(chat, queue.items, queue.canSteer, queue.held)
    // The turn that took one of them may have started while nobody listened.
    settleLater(chat, waitList.away(chat))
    if (chat.held === 'picked' && !chat.picking && history.running) release(chat)
    else if (waitList.rests(chat)) notPicked(chat)
    rested(chat)
    if (chat.stale) behind(chat)
    // A turn that Stop cut short ended in what was read: as after its end heard live.
    else if (chat.mirror.short) chat.stale = 'whole'
    if (chat.wantAll) askOlder(chat, true)
  }

  /**
   * Runs a read of a chat's log (`load`, `recover`) and, when it starts one, keeps it as the
   * read under way, so a read that has to come after it can wait for it (`reread`).
   */
  function tracked(chat: Open, read: (chat: Open) => Promise<void>): Promise<void> {
    const idle = !chat.loading
    const done = read(chat)
    if (idle && chat.loading) chat.reading = done
    return done
  }

  /**
   * Reads a chat again after something changed it on the server (a restore and its undo).
   * A read already under way may have asked before the change, and `load` does nothing while
   * one is: this one waits for it to end and then reads, so what the window has afterwards is
   * the chat as it now stands. (The server tells every window to read the chat again before it
   * answers a restore, so that read is usually under way here.)
   */
  async function reread(chat: Open): Promise<void> {
    while (chat.loading && chat.reading) {
      const reading = chat.reading
      await reading.catch(() => undefined)
      if (chat.reading === reading) break
    }
    await load(chat)
  }

  /** A chat nothing on screen shows stays unread on the server, however often it is read. */
  const unseen = (chat: Open): { peek?: true } => (chat.shown ? {} : { peek: true })

  /** Reads a chat's newest turns and what waits in it, then shows it. */
  function load(chat: Open): Promise<void> {
    return tracked(chat, loadNow)
  }

  async function loadNow(chat: Open): Promise<void> {
    const threadId = chat.thread
    if (!threadId || chat.loading) return
    chat.loading = true
    chat.stale = false
    chat.queueWhileRead = undefined
    chat.settingsWhileRead = undefined
    const settingsRead = request('thread.settings', { threadId }).then(
      heardSetting,
      () => undefined,
    )
    try {
      const [history, askedSettings, asked] = await Promise.all([
        request('thread.history', {
          threadId,
          ...unseen(chat),
          page: { turnLimit: NEWEST_TURNS },
        }),
        settingsRead,
        request('thread.queue', { threadId }).then(heardQueue, () => undefined),
      ])
      const queue = newestQueue(chat, asked)
      // Read anew: what was here (a reload after a reconnect) is replaced.
      const mirror = new ChatMirror({
        cwd: chat.folder,
        setup: chat.mirror.info.setup,
        noticeText,
      })
      mirror.replay(history.events, history.page?.opening)
      if (history.page) mirror.cursor = Math.max(mirror.cursor ?? 0, history.page.snapshotSeq)
      const olderCursor = await readBack(chat, mirror, history.page?.olderCursor ?? null)
      // What happened while the log was read: only what's after it counts.
      mirror.replay(chat.buffer)
      const before = chat.mirror.cursor
      const missed = [...history.events, ...chat.buffer].filter(
        ({ seq }) => before !== undefined && (seq ?? 0) > before,
      )
      chat.buffer = []
      // Your messages still on their way stay where they were shown, and those that wait on
      // the server too when it didn't say its queue just now.
      for (const said of chat.mirror.unsaid(!queue))
        if (!mirror.has(said.id)) mirror.addUser(said.id, said.parts, said.at, said.queued === true)
      const cutHere = chat.mirror.cutting !== undefined && mirror.goesOn(chat.mirror.cutting)
      chat.mirror = mirror
      if (cutHere) mirror.cutTurn()
      chat.unread = undefined
      chat.settings = newestSettings(chat, askedSettings)
      chat.older = olderCursor
      endedUnheard(chat, missed)
      finishRead(chat, history, queue, 'load')
    } catch (error) {
      chat.loading = false
      chat.buffer = []
      chat.settingsWhileRead = undefined
      // The connection went: the reconnect reads it again.
      if (connection.state !== 'open') return giveUpAhead(chat, error)
      // The server has no such chat any more (deleted elsewhere while it was asked for):
      // gone. Anything else: the chat is shown with what went wrong, not left waiting.
      await projects.refresh()
      if (projects.known && !projects.session(threadId)) {
        forget(chat)
        return emit({
          type: 'chat.history',
          chat: chat.ui,
          items: [],
          info: blankInfo(DEFAULT_SETUP),
          missing: true,
        })
      }
      // What was read before stays, with a line that the rest couldn't be. With nothing here
      // that line is all there is, until something new comes in under it.
      chat.unread = why(error)
      chat.mirror.note(NOT_READ, notRead(chat.unread))
      sendHistory(chat)
      // Its access is not what an unread chat starts out showing: say what the server has.
      void settingsRead.then((read) => {
        if (chat.loading || chats.get(chat.ui) !== chat) return
        if (read && !chat.settings.approval) {
          chat.settings = read.settings
          if (read.settings.approval) chat.confirmedMode = modeOf(read.settings.approval)
          const setup = setupOf(chat, projects.session(threadId))
          chat.mirror.patchInfo({ setup: foldSetupChanges(setup, chat.later, sourceOf) })
          schedule(chat)
        }
        // What was picked while it was read is told to the server now, as after a read that
        // went well: a turn that runs would go on with the access from before.
        applyDeferredSetup(chat, true)
      })
    }
  }

  /**
   * Older pages of a chat, until there is a message of yours and words of the agent in it: the
   * newest page of a turn of thousands of steps can hold nothing but steps. Gives where what's
   * older than that starts. A chat that takes too long is shown with what came; the window asks
   * for more as usual.
   */
  async function readBack(chat: Open, mirror: ChatMirror, from: string | null) {
    const until = Date.now() + READ_BACK_MS
    let older = from
    try {
      while (older !== null && !mirror.readable && Date.now() < until) {
        const page: ResultOf<'thread.history'> = await request('thread.history', {
          threadId: chat.thread!,
          page: { before: older, turnLimit: OLDER_TURNS },
        })
        // Changed meanwhile: what's here still reads right, and the next page asked for says so.
        if (page.reset) break
        older = join(chat, mirror, page)
      }
    } catch {
      // The newest page is here, and is shown.
    }
    return older
  }

  /** Puts an older page before what a mirror has. Gives where the page before that starts. */
  function join(chat: Open, mirror: ChatMirror, page: ResultOf<'thread.history'>): string | null {
    const part = new ChatMirror({ cwd: chat.folder, setup: mirror.info.setup, noticeText })
    part.replay(page.events, page.page?.opening)
    mirror.join(part)
    return page.page?.olderCursor ?? null
  }

  /**
   * The server has more of a chat than is here. It's read now if the chat is looked at (or
   * something waits for its turn to end), else once it is: a chat that ran on in its agent's own
   * app was read again every few seconds for the rest of the day, looked at or not. A read under
   * way may have asked before the change, so another one follows it.
   */
  function behind(chat: Open): void {
    // Events that wait for that read go on top of what it brings, and past what's new.
    chat.stale ||= chat.buffer.length > 0 ? 'whole' : 'tail'
    if (chat.loading || (!chat.shown && chat.atRest.length === 0)) return
    void recover(chat)
  }

  /**
   * The connection went while a chat was read that nobody had opened. Reading it may be what
   * stopped the server, so no reconnect asks for it again: the window hears that it could not be
   * read, and lets go of it.
   */
  function giveUpAhead(chat: Open, error: unknown): void {
    if (!chat.ahead) return
    chat.left = true
    chat.unread = why(error)
    chat.mirror.note(NOT_READ, notRead(chat.unread))
    sendHistory(chat)
  }

  /** Something on screen shows the chat, or nothing does any more. */
  function looked(chat: Open, shown: boolean): void {
    chat.shown = shown
    if (shown) chat.ahead = false
    if (shown && chat.awayTimer) flush(chat)
    if (chat.stale) behind(chat)
  }

  /** After a reconnect: what the chat missed, or the chat read again. */
  function recover(chat: Open): Promise<void> {
    return tracked(chat, recoverNow)
  }

  async function recoverNow(chat: Open): Promise<void> {
    const threadId = chat.thread
    if (!threadId || chat.loading || chat.left) return
    const { cursor, lost } = chat.mirror
    if (cursor === undefined || lost || chat.unread !== undefined || chat.stale === 'whole')
      return load(chat)
    chat.loading = true
    chat.stale = false
    chat.queueWhileRead = undefined
    chat.settingsWhileRead = undefined
    try {
      const [tail, asked, settings] = await Promise.all([
        request('thread.history', { threadId, ...unseen(chat), afterSeq: cursor }),
        request('thread.queue', { threadId }).then(heardQueue, () => undefined),
        // The chat may have moved to another account meanwhile, or have one picked: by itself
        // after its turn, or in another window.
        request('thread.settings', { threadId }).catch(() => undefined),
      ])
      const queue = newestQueue(chat, asked)
      const pushedSettings = takeSettingsWhileRead(chat)
      chat.loading = false
      // The server found the conversation changed under it: what's here is no longer it.
      if (tail.reset) return load(chat)
      if (pushedSettings) chat.settings = pushedSettings.settings
      else if (settings) chat.settings = settings
      const missed = [...tail.events, ...chat.buffer.splice(0)]
      for (const { seq, event } of missed) chat.mirror.apply(event, seq)
      endedUnheard(chat, missed)
      finishRead(chat, tail, queue, 'recover')
    } catch (error) {
      // Still no connection: the next one tries again.
      chat.loading = false
      chat.buffer = []
      chat.settingsWhileRead = undefined
      if (connection.state !== 'open') giveUpAhead(chat, error)
    }
  }

  /** Messages sent as the connection went: there by now, or not sent after all, and then what
      was written goes back to its box. `waiting`: the server's queue, if it could be read. */
  function confirm(chat: Open, waiting: string[] | undefined, starting: string[] = []) {
    arrived(chat, waiting)
    for (const [id, parts] of chat.unsure) {
      const there = chat.mirror.confirmed(id) || waiting?.includes(id)
      // Its agent is still being started: what comes of that is asked for a little later.
      if (!there && starting.includes(id)) {
        setTimeout(() => {
          if (chats.get(chat.ui) === chat && chat.unsure.has(id)) void recover(chat)
        }, STARTED_MS)
        continue
      }
      // The connection went again before the queue was read: the next read says.
      if (!there && !waiting && connection.state !== 'open') continue
      chat.unsure.delete(id)
      if (there) {
        outbox.forget(id)
        continue
      }
      outbox.handBack(id)
      chat.mirror.removeItem(id)
      chat.mirror.note(`note:${id}`, MAYBE_NOT_SENT)
      chat.returned.add(id)
      emit({ type: 'chat.draft', chat: chat.ui, parts, why: MAYBE_NOT_SENT, item: id })
    }
  }

  /** A message handed back is in the chat after all, or waits in it: the box lets go of it. */
  function arrived(chat: Open, waiting: readonly string[] = []) {
    for (const id of chat.returned) {
      if (!chat.mirror.confirmed(id) && !waiting.includes(id)) continue
      chat.returned.delete(id)
      chat.mirror.removeItem(`note:${id}`)
      schedule(chat)
      emit({ type: 'chat.draftSent', chat: chat.ui, item: id })
    }
  }

  /** Asks for more of a chat's earlier turns, or for all of them. */
  function askOlder(chat: Open, all: boolean) {
    // Kept until they are here: asked for while a page is on its way or the chat is read, all
    // of them come after that.
    if (all) chat.wantAll = true
    older(chat).catch(() => {
      // The page could not be read. After a reconnect the rest comes; else it's asked for again.
      if (connection.state === 'open') chat.wantAll = false
    })
  }

  async function older(chat: Open): Promise<void> {
    const threadId = chat.thread
    if (!threadId || chat.loading || chat.paging) return
    chat.paging = true
    try {
      while (chat.older !== null) {
        const { mirror } = chat
        const all = chat.wantAll
        const page = await request('thread.history', {
          threadId,
          page: { before: chat.older, turnLimit: all ? PAGE_MAX : OLDER_TURNS },
        })
        // Read again while the page was on its way: it goes before rows that are gone. The end
        // of a read still under way asks for the rest.
        if (chat.loading) return
        if (chat.mirror !== mirror) continue
        // The conversation changed under the paging: read it again from its end.
        if (page.reset) return void load(chat)
        chat.older = join(chat, chat.mirror, page)
        if (!chat.wantAll) break
      }
      if (chat.older === null) chat.wantAll = false
      chat.mirror.patchInfo({ older: chat.older !== null })
      flush(chat)
    } finally {
      chat.paging = false
    }
  }

  /** Nothing about it is only here: reading it again shows the same chat. */
  const settled = (chat: Open) =>
    chat.thread !== undefined &&
    !chat.loading &&
    !chat.paging &&
    chat.readingWhole.size === 0 &&
    !chat.mirror.running &&
    chat.mirror.unsaid(true).length === 0 &&
    chat.onTheWay === 0 &&
    chat.unsure.size === 0 &&
    !pending.hasPending(chat.ui) &&
    chat.atRest.length === 0 &&
    // A Stop the server has not answered: refused, the chat says why.
    lives.get(chat.thread)?.stopping !== true &&
    chat.approvalPending === 0 &&
    !(
      chat.moving ||
      chat.move ||
      chat.movingMove ||
      chat.account ||
      chat.accountMove ||
      chat.later.length > 0
    )

  /** Reads the steps behind a row that was opened, where the log gave only a part of them. */
  async function whole(chat: Open, id: string, file: string | undefined): Promise<void> {
    const threadId = chat.thread
    if (!threadId) return
    for (const { row, item } of chat.mirror.shortened(id, file)) {
      if (chat.readingWhole.has(item)) continue
      chat.readingWhole.add(item)
      try {
        const step = await request('thread.item', { threadId, itemId: item })
        chat.mirror.whole(row, step.item)
        flush(chat)
      } catch {
        // The row keeps the part it has, and asks again the next time it's opened.
      } finally {
        chat.readingWhole.delete(item)
      }
    }
  }

  function forget(chat: Open) {
    unschedule(chat)
    rested(chat, true)
    chats.delete(chat.ui)
    if (chat.thread) threads.delete(chat.thread)
  }

  /* ---------- Sending ---------- */

  /** The longest picture of a message of yours kept to show it (a 560px thumbnail, which
      opens bigger on hover and full size on a click), as the designer's host keeps it. */
  const THUMB_MAX = 400_000

  const shownPart = (part: ChatPart): ShownPart =>
    'text' in part
      ? { text: part.text }
      : 'image' in part
        ? {
            image: part.image.name,
            ...(part.image.thumb?.startsWith('data:image/') && part.image.thumb.length < THUMB_MAX
              ? { thumb: part.image.thumb }
              : {}),
          }
        : // Creatify's marker is no file.
          part.file.path === CREATIFY_PATH
          ? { text: '' }
          : {
              file: part.file.name,
              ...(part.file.path
                ? { path: part.file.path }
                : part.file.text
                  ? { pasted: part.file.text }
                  : {}),
            }

  const shownParts = (parts: ChatPart[]): ShownPart[] =>
    // The message doesn't show Creatify's marker (nor does its history).
    parts.filter((part) => !('file' in part && part.file.path === CREATIFY_PATH)).map(shownPart)

  const titleOf = (parts: ChatPart[]) =>
    firstWords(parts.map((part) => ('text' in part ? part.text : '')).join(' ')) ||
    titleWithout(parts)

  /** The most of a picture the server takes: 25 MB, as base64 (protocol, attachments.saveImage). */
  const IMAGE_MOST = 34_952_536

  /** A message as the server takes it: its words, and what's attached by its path. */
  async function outgoing(chat: Open, parts: ChatPart[]) {
    const images = chat.mirror.info.can?.images !== false
    // One over the server's limit is refused here: its frame could end the connection.
    const big = parts.find((part) => 'image' in part && part.image.data.length > IMAGE_MOST)
    if (images && big && 'image' in big) throw new Error(tooBig(big.image.name))
    let text = ''
    const attachments: string[] = []
    const pasted: string[] = []
    const marks = marksOf(parts.map(shownPart))
    for (const [at, part] of parts.entries()) {
      if ('text' in part) {
        text += part.text
        continue
      }
      // Where it stands among the words, by the name the box shows it under.
      if (images || 'file' in part) text += marks[at]
      if ('image' in part) {
        if (!images) {
          // Where it is on disk, if it is there: the agent may open it itself.
          const { name, path } = part.image
          text += ` [${path ? `${name}: ${path}` : name}] ${IMAGE_NOT_ATTACHED} `
          continue
        }
        // The agent reads an image from disk: the server puts it where it can.
        const { path } = await request('attachments.saveImage', {
          mimeType: part.image.mime,
          data: part.image.data,
        })
        attachments.push(path)
      } else if (part.file.path) attachments.push(part.file.path)
      else if (part.file.voice)
        // Kept by the server as a picture is, and its path says that it is a recording.
        attachments.push((await request('attachments.saveVoice', { data: part.file.voice })).path)
      else if (part.file.text)
        pasted.push(
          `- ${part.file.name}, its text:\n${fenced(part.file.text.slice(0, PASTED_MAX))}`,
        )
      else pasted.push(`- ${part.file.name}: ${FILE_NOT_ATTACHED}`)
    }
    if (pasted.length > 0) text += `${ATTACHED_FILES_HEADING}${pasted.join('\n')}`
    return { text, attachments }
  }

  /** The source a setup names, if the server has it; else the one new chats fall back on. */
  function sourceFor(setup: ChatSetup): SourceId | undefined {
    const ref = parseSourceId(setup.agent)
    const id = ref ? sourceId(ref) : undefined
    if (id && (!roster.known || sourceOf(id))) return id
    return roster.defaults()?.source ?? id
  }

  /** The model, effort and tier to send: a setup's own, where they're the chosen source's. */
  function choice(setup: ChatSetup, source: SourceId) {
    const models = sourceOf(source)?.models ?? []
    const model = models.find((one) => one.id === setup.model)
    // A model the source doesn't list isn't sent (its default runs); one whose list isn't
    // known yet is sent as named.
    const named = models.length > 0 && !model ? '' : setup.model
    const effort = model && !model.reasoningEfforts.includes(setup.effort) ? '' : setup.effort
    // A tier only where the model declares it.
    const tier = model?.serviceTiers.some((one) => one.id === setup.tier) ? setup.tier : ''
    return {
      ...(named ? { model: named } : {}),
      ...(effort ? { effort } : {}),
      ...(tier ? { serviceTier: tier } : {}),
    }
  }

  /** Makes the chat on the server: its folder first, then the chat itself. Nothing for a chat
      deleted meanwhile, which goes from the server too should it have been made there, and for
      a message taken back (`calledOff`) before the server was asked. */
  async function start(
    chat: Open,
    setup: ChatSetup,
    parts: ChatPart[],
    calledOff: () => boolean,
  ): Promise<{ threadId: string; setup: ChatSetup } | undefined> {
    function pickStart() {
      const merged = foldSetupChanges(setup, chat.later, sourceOf)
      const source = sourceFor(merged)
      const ref = source ? parseSourceId(source) : undefined
      if (!source || !ref) throw new Error('No agent is set up to run this chat.')
      return { merged, source, ref }
    }
    chat.source = pickStart().source
    let workspacePath = chat.cwd
    if (chat.cwd === '') workspacePath = (await request('projects.createChatFolder', {})).path
    if (!chat.folder) {
      chat.folder = workspacePath
      chat.mirror.useFolder(workspacePath)
    } else if (
      // A chat's own checkout, for a side chat beside it, is no project of its own.
      !projects
        .projects()
        .some(
          (project) =>
            project.path === chat.cwd ||
            project.sessions.some((session) => session.worktreePath === chat.cwd),
        )
    )
      workspacePath = (await request('projects.add', { path: chat.cwd })).path
    if (chat.removed || calledOff()) {
      dropFolder(chat)
      return undefined
    }
    const appliedCount = chat.later.length
    const options = fresh.get(chat.ui)
    const picked = chat.later.some((change) => change.account)
    const { merged, source, ref } = pickStart()
    chat.source = source
    // Carrying on an earlier chat: the server gives the new one its conversation.
    const earlier = options?.from !== undefined ? threadOf(options.from) : undefined
    // The account named on chat.send (ChatSendExtras) or picked on the chat box (ChatSetup). The
    // first is one of the agent it was sent for, and says nothing once another is picked.
    const named = !picked && merged.agent === setup.agent ? options?.account : undefined
    const account = named || merged.account
    const approval = MODES[merged.mode] ?? 'ask'
    const chosen = choice(merged, source)
    // Nothing said is the server's own answer: the agent asks, and waits.
    const questions =
      merged.questions === false || merged.wait
        ? { ask: merged.questions !== false, waitMinutes: merged.wait ?? null }
        : undefined
    const asked = request(
      'thread.start',
      {
        provider: ref.provider,
        ...(ref.agent ? { agent: ref.agent } : {}),
        ...(ref.connectionId ? { connectionId: ref.connectionId } : {}),
        ...(account ? { accountId: account } : {}),
        workspacePath,
        approval,
        ...(questions ? { questions } : {}),
        ...chosen,
        ...startOptions(options?.where),
        ...(earlier ? { continueFrom: earlier } : {}),
      },
      // By this name a Stop calls the start off (callOff).
      chat.ui,
    )
    chat.starting = asked
    const { threadId, earlierChanges } = await asked.finally(() => (chat.starting = undefined))
    chat.later.splice(0, appliedCount)
    if (chat.later.length === 0) chat.laterMode = chat.laterAccount = undefined
    if (chat.removed) {
      // Should the server keep it, it comes back as the chat it was here, with its draft.
      local.alias(chat.ui, threadId)
      await deleteThread(threadId)
      return undefined
    }
    chat.thread = threadId
    if (earlierChanges && !earlierChanges.carried) {
      note(
        chat,
        `The earlier chat’s uncommitted changes are still in ${earlierChanges.keptIn}. They could not be copied here.`,
      )
    }
    threads.set(threadId, chat)
    chat.lastListedSource = source
    chat.confirmedMode = modeOf(approval)
    chat.settings = { approval, ...(questions ? { questions } : {}), ...chosen }
    local.alias(chat.ui, threadId)
    outbox.attachThread(chat.ui, threadId)
    for (const listener of started) listener(chat.ui, threadId)
    const row = fresh.get(chat.ui)
    failedStarts.forget(chat.ui)
    if (row) {
      fresh.set(chat.ui, { summary: row.summary, thread: threadId })
      if (row.summary.kind) local.setKind(threadId, row.summary.kind)
      // Pinned while it was being started: shown here only, until now.
      if (row.summary.pinned) {
        projects.patch(threadId, { pinned: true })
        void request('thread.pin', { threadId, pinned: true }).catch(() => {
          projects.unpatch(threadId, 'pinned')
          emit({ type: 'engine.notice', text: NOT_PINNED })
        })
      }
    }
    chat.mirror.patchInfo({
      setup: { ...merged, agent: source },
      can: canOf(sourceOf(source), false),
      ...(account ? { account } : {}),
    })
    // Without one named, the server took the account made active there: its list says.
    if (!account) {
      const listed = projects.session(threadId)
      if (listed) {
        const listedAccount = listed.session.accountId ?? 'default'
        chat.lastListedAccount = listedAccount
        chat.mirror.patchInfo({ account: listedAccount })
      } else accountOwed.set(threadId, chat)
    } else {
      chat.lastListedAccount = account
    }
    // Apply any setup changes picked while thread.start was in flight.
    applyDeferredSetup(chat)
    // Named from its first words at once, then by the server's small model if it has one. A name
    // given to it while it was being started stays.
    const given = row?.named ? row.summary.title : undefined
    const title = given ?? titleOf(parts)
    const prompt = parts
      .map((part) => ('text' in part ? part.text : ''))
      .join(' ')
      .trim()
    chat.unnamed = !given && !prompt && title === VOICE_MESSAGE
    void request('thread.rename', { threadId, title })
      .then(() =>
        prompt && !given
          ? request('backgroundModel.generateTitle', {
              threadId,
              prompt: prompt.slice(0, 40_000),
              expectedTitle: title,
            })
          : undefined,
      )
      .catch(() => undefined)
      .then(() => projects.refresh())
    return { threadId, setup: chat.mirror.info.setup }
  }

  /** Whether prompts on the server's queue are actively draining (not held by Stop or a limit). */
  const draining = (chat: Open) =>
    (chat.serverQueueCount > 0 && !waitList.rests(chat)) || waitList.away(chat).length > 0

  function waitForRest(
    chat: Open,
    item?: PendingItem<PendingSendData>,
    timeout?: number,
  ): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer)
        const at = chat.atRest.indexOf(wake)
        if (at >= 0) chat.atRest.splice(at, 1)
        if (item?.wake === wake) item.wake = undefined
        resolve()
      }
      const timer = timeout === undefined ? undefined : setTimeout(wake, timeout)
      chat.atRest.push(wake)
      if (item) item.wake = wake
    })
  }

  /** Rechecks server session state after a lost `thread.changeProvider` reply. */
  async function reconcileAfterUncertainMove(chat: Open, threadId: string): Promise<void> {
    if (connection.state !== 'open') return
    await projects.refresh()
    if (threads.get(threadId) !== chat) return
    reconcileFromSession(chat, projects.session(threadId))
    flush(chat)
  }

  /** Moves a chat to the source picked for it, or to another account of its agent, before
      its next message goes. A move to another source starts on that source's own account. */
  async function moveIfAsked(
    chat: Open,
    threadId: string,
    setup: ChatSetup,
    pendingItem?: PendingItem<PendingSendData>,
  ): Promise<void> {
    // A message sent while an earlier one moves the chat goes after it, to where it moved.
    while (chat.moving) await chat.moving.catch(() => undefined)
    if (pendingItem?.cancelled || pendingItem?.yielded) return
    const before = chat.move
    const pendingMove = before?.agent !== chat.source ? before : undefined
    const account = pendingMove ? pendingMove.account : chat.account
    const now = chat.accountMove?.now
    chat.account = undefined
    chat.move = undefined
    if (before && !pendingMove) keepPick(chat, before)
    if (!pendingMove && !account) return
    const to = pendingMove?.agent ?? chat.source
    const ref = parseSourceId(to)
    if (!ref) return
    // The server has no way to move a chat there: said, rather than the message going to the
    // agent the person had just left without a word.
    if (ref.connectionId) throw new Error(NO_MOVE_TO_CONNECTION)
    const activeMove: PendingMove | undefined = pendingMove
      ? {
          ...pendingMove,
          model: pendingMove.model || setup.model,
          effort: pendingMove.effort || setup.effort,
          tier: pendingMove.tier ?? setup.tier,
        }
      : undefined
    const moveSetup = activeMove
      ? {
          ...setup,
          model: activeMove.model,
          effort: activeMove.effort,
          tier: activeMove.tier || setup.tier,
        }
      : setup
    // A move to another agent says so at once, above the message it is for: starting the next
    // agent can take seconds, and a turn under way longer. The server's "Switched to" line
    // takes its place.
    const row = pendingItem?.id
    const sign = pendingMove ? `move:${row ?? crypto.randomUUID()}` : undefined
    if (pendingItem) pendingItem.moveSign = sign
    const targetWhere = whereOf({
      provider: ref.provider,
      agent: ref.agent,
      model: choice(moveSetup, to).model,
    })
    const show = (afterTurn: boolean) => {
      if (!sign) return
      chat.mirror.startMove(sign, switchingTo(targetWhere, afterTurn), row)
      schedule(chat)
    }
    const isBusy = () => chat.mirror.running || draining(chat)
    chat.movingMove = activeMove
    let uncertain = false
    const move = (async () => {
      let effectiveMode: ChatMode
      let chosen: ReturnType<typeof choice>
      let gapRetries = 0
      const abortIfNeeded = () => {
        if (!pendingItem) return false
        pendingItem.wake = undefined
        // Stopped meanwhile: it goes back to its place among those that wait.
        if (chat.held) pendingItem.yielded = true
        if (!pendingItem.cancelled && !pendingItem.yielded) return false
        if (pendingItem.yielded && activeMove) pendingItem.data.pendingMove = activeMove
        // The box goes on showing where it goes, and what is changed there is for it.
        if (chat.held && activeMove) chat.move ??= activeMove
        if (sign) {
          chat.mirror.endMove(sign)
          schedule(chat)
        }
        pendingItem.moveSign = undefined
        return true
      }
      for (;;) {
        // Sent while a turn runs or an unheld queue drains: wait for them to finish, then move.
        if (pendingMove) {
          if (isBusy()) show(true)
          while (
            isBusy() &&
            chats.get(chat.ui) === chat &&
            !(pendingItem && chat.held) &&
            !pendingItem?.cancelled &&
            !pendingItem?.yielded
          )
            await waitForRest(chat, pendingItem)
          if (abortIfNeeded()) return
          if (chats.get(chat.ui) !== chat) return
        }
        // Apply any explicit approval change before sending changeProvider.
        await chat.approvalChain
        if (abortIfNeeded()) return
        show(false)
        const mode = chat.targetMode ?? chat.confirmedMode
        effectiveMode = activeMove ? runnableModeFor(sourceOf(to), activeMove.mode ?? mode) : mode
        chosen = choice(moveSetup, to)
        try {
          chat.changing = true
          const { waiting } = await request('thread.changeProvider', {
            threadId,
            provider: ref.provider,
            ...(ref.agent ? { agent: ref.agent } : {}),
            ...(account ? { accountId: account } : {}),
            approval: MODES[effectiveMode] ?? 'ask',
            ...chosen,
            // Another account waits for the turn under way on the server, which says when the
            // chat has moved.
            ...(pendingMove ? {} : { when: now ? ('stop' as const) : ('afterTurn' as const) }),
          }).finally(() => (chat.changing = false))
          if (waiting) return
          break
        } catch (error) {
          uncertain = isIndeterminate(error)
          if (
            uncertain ||
            !pendingMove ||
            (!isTurnBusyMoveError(error) && !isQueuedMoveError(error))
          )
            throw error

          // Never wait on a held queue: the user must send or remove it first.
          if (waitList.rests(chat)) throw error
          if (isBusy()) continue
          const queue = await request('thread.queue', { threadId }).catch(() => undefined)
          if (queue) {
            chat.serverQueueCount = queue.items.length
            waitList.tell(chat, queue.items, queue.canSteer, queue.held)
            if (waitList.rests(chat)) throw error
            if (isBusy()) continue
          }
          if (!(await turnComes(threadId)) || gapRetries >= 5 || chats.get(chat.ui) !== chat)
            throw error
          gapRetries++
          show(true)
          await waitForRest(chat, undefined, 100)
          if (abortIfNeeded()) return
        }
      }
      // Its line came with the move; should it not, this one doesn't stay.
      if (sign)
        setTimeout(() => {
          chat.mirror.endMove(sign)
          schedule(chat)
        }, MOVE_SIGN_MS)
      if (pendingItem) pendingItem.moveSign = undefined
      chat.source = to
      if (chat.accountThere?.agent === to) chat.accountThere = undefined
      chat.movedLocally = true
      const next = chat.move?.agent === to ? chat.move : undefined
      if (next) chat.move = undefined
      chat.movingMove = undefined
      chat.confirmedMode = effectiveMode
      chat.settings = {
        approval: MODES[effectiveMode] ?? 'ask',
        ...(chat.settings.questions ? { questions: chat.settings.questions } : {}),
        ...chosen,
      }
      const nextAccount =
        account ?? (pendingMove ? (roster.activeAccount(ref.provider) ?? 'default') : undefined)
      chat.mirror.patchInfo({
        setup: setupOf(chat, projects.session(threadId)),
        can: canOf(sourceOf(to), chat.elsewhere),
        ...(nextAccount ? { account: nextAccount } : {}),
        ...(pendingMove ? nextAccountOf(chat) : {}),
      })
      if (next) keepPick(chat, next)
      void projects.refresh()
    })()
    chat.moving = move
    try {
      await move
    } catch (error) {
      if (sign) chat.mirror.endMove(sign)
      throw error
    } finally {
      if (chat.moving === move) {
        chat.moving = undefined
        chat.movingMove = undefined
      }
      if (uncertain) void reconcileAfterUncertainMove(chat, threadId)
    }
  }

  /** The turn under way ended (or the chat is gone): what waited for it to move the chat goes. */
  function rested(chat: Open, gone = false) {
    if (chat.atRest.length === 0 || (!gone && (chat.mirror.running || draining(chat)))) return
    for (const go of chat.atRest.splice(0)) go()
  }

  /** A chat that began with a voice message has no words to be named from (`start`): it is named
      from the first thing its agent answers, or every one of them would be called the same. */
  function nameFromAnswer(chat: Open, threadId: string) {
    const said = endings.of(threadId)?.said
    if (!chat.unnamed || !said) return
    chat.unnamed = false
    void request('backgroundModel.generateTitle', {
      threadId,
      prompt: said,
      expectedTitle: VOICE_MESSAGE,
    })
      .catch(() => undefined)
      .then(() => projects.refresh())
  }

  /** A turn ended. Stopped from the phone or another window, what waits here stays too. */
  function turnEnded(chat: Open, event: Entry['event']) {
    if (event.type === 'turn.completed' && event.stoppedByUser && !chat.endsTurn) {
      chat.stops++
      hold(chat)
    }
    chat.endsTurn = false
    chat.ending = undefined
  }

  /** The same for a turn that ended while the chat was read or the connection was away. A Stop
      before another turn started since holds nothing any more. */
  function endedUnheard(chat: Open, entries: readonly Entry[]) {
    const turns = entries.filter(({ event: { type } }) =>
      ['turn.started', 'turn.completed', 'thread.error'].includes(type),
    )
    const last = turns.at(-1)
    if (
      turns.some(({ event }) => event.type !== 'turn.started') &&
      last?.event.type === 'turn.started'
    )
      chat.endsTurn = false
    if (last?.event.type === 'turn.started') chat.ending = undefined
    else if (last) turnEnded(chat, last.event)
  }

  /** Shown stopped here, with nothing on its way that would start a turn. */
  function showsStopped(chat: Open): boolean {
    if (chat.removed || chat.elsewhere || chat.loading || chats.get(chat.ui) !== chat) return false
    const live = lives.get(chat.thread ?? '')
    return chat.mirror.cutting !== undefined || !(live && (live.running || live.starting))
  }

  /** A Stop can be lost: the chat then said that it had stopped, over an agent that worked on and
      whose words were hidden here. A moment later the server is asked, and told again. */
  function checkStop(chat: Open, again = 0) {
    clearTimeout(chat.stopCheck)
    chat.stopCheck = setTimeout(() => void madeSure(chat, again), STOP_CHECK_MS)
  }

  async function madeSure(chat: Open, again: number): Promise<void> {
    const threadId = chat.thread
    if (!threadId || !showsStopped(chat)) return
    // The server is still at that Stop, or cannot be asked now. A message sent since is on its
    // way: a Stop would be for that one.
    const since = () => chat.onTheWay > 0 && chat.written > chat.stopTo && !chat.held
    if (chat.stopSent || since() || connection.state !== 'open') return checkStop(chat, again)
    const now = await request('thread.history', {
      threadId,
      afterSeq: Number.MAX_SAFE_INTEGER,
      peek: true,
    }).catch(() => undefined)
    if (!showsStopped(chat)) return
    if (!now || chat.stopSent || since()) return checkStop(chat, again)
    if (!now.running) return cutDone(chat)
    if (again < STOP_AGAIN) {
      chat.stopAsked = undefined
      void askStop(chat, threadId)
      return checkStop(chat, again + 1)
    }
    // It cannot be stopped: the chat shows what runs in it, and Stop can be pressed again.
    restsNow(threadId)
    stopOver(threadId, true)
    chat.cutting = false
    chat.mirror.cutOver()
    await reread(chat)
  }

  function sendStop(chat: Open, threadId: string): Promise<unknown> {
    const sent = request('thread.interrupt', { threadId })
    chat.stopSent = sent
    checkStop(chat)
    const answered = () => {
      if (chat.stopSent === sent) chat.stopSent = undefined
    }
    sent.then(answered, answered)
    return sent
  }

  /** Asks the server to end the turn under way. */
  function endTurn(chat: Open, threadId: string): Promise<unknown> {
    const asked = sendStop(chat, threadId)
    chat.endsTurn = true
    chat.ending = asked
    // Not taken: the next one asks anew.
    asked.catch((error: unknown) => {
      if (chat.ending !== asked) return
      chat.ending = undefined
      if (!isIndeterminate(error)) chat.endsTurn = false
    })
    return asked
  }

  /** Stop ends the turn in the window from the press on: the server hears of it only as soon as
      it gets to it, seconds later on a busy computer, and words went on coming until then. */
  function cut(chat: Open) {
    if (!chat.thread || chat.elsewhere) return
    const runs = chat.mirror.cutTurn() || lives.get(chat.thread)?.running === true
    if (!runs) return
    chat.cutting = true
    checkStop(chat)
    restsNow(chat.thread)
    flush(chat)
  }

  /** The list shows a chat whose turn runs at rest from the press on. */
  function restsNow(threadId: string) {
    if (!lives.has(threadId)) lives.set(threadId, renewed(undefined, true))
    if (stopping(lives, threadId, true)) tellList()
  }

  /** The server is done with that Stop: the chat stands as it says from here. `runs`: its turn
      goes on after all. */
  function stopOver(threadId: string, runs: boolean) {
    const live = lives.get(threadId)
    if (!live?.stopping) return
    Object.assign(live, { stopping: false, running: runs, heard: projects.heard() })
    tellList()
  }

  function cutDone(chat: Open, runs = false) {
    if (!chat.cutting) return
    chat.cutting = false
    chat.mirror.cutOver()
    if (chat.thread) stopOver(chat.thread, runs)
    schedule(chat)
  }

  /** Stop holds what waits here as the server holds its own queue. A message under way to
      another agent steps back, so the chat's chain is free for one you send now. */
  function hold(chat: Open) {
    const holds = chat.atRest.length > 0 || pending.hasMove(chat.ui) || waitsForLine(chat)
    if (!chat.held && !holds) return
    chat.held = 'stopped'
    startDone(chat)
    // Also one written before the turn had started, which did not count as waiting yet.
    for (const id of pending.queueAll(chat.ui)) chat.mirror.setQueued(id, true)
    for (const go of chat.atRest.splice(0)) go()
    for (const { wake } of pending.waiting(chat.ui)) wake?.()
    // Nothing of these is on its way any more. The end of the turn may never be heard: between
    // two turns there is none, and a lost connection does not bring it later.
    if (chat.thread) working(chat.thread, false)
    schedule(chat)
    waitList.refreshLocal(chat)
  }

  /** You sent again: what a Stop held goes, in its order. */
  function release(chat: Open) {
    if (!chat.held) return
    chat.held = undefined
    waitList.refreshLocal(chat)
    if (!pending.hasPending(chat.ui)) return
    const row = chat.thread ? undefined : fresh.get(chat.ui)
    if (row && row.summary.state !== 'running') {
      row.summary = { ...row.summary, state: 'running' }
      tellList()
    }
    chat.lineGone = false
    if (connection.state !== 'open') startsBy(chat)
    pump(chat)
  }

  /** A new message sends on what a Stop held, in the order it is shown. The server moves no chat
      while messages wait there: the first of those goes now, and what waits here once they went. */
  function goOn(chat: Open) {
    if (chat.held !== 'stopped') return
    const first = waitList.rests(chat) ? firstListed(chat) : undefined
    if (first !== undefined) pickWaiting(chat, first)
    else release(chat)
  }

  /** The first of those that wait on the server, while it waits. */
  function firstListed(chat: Open): string | undefined {
    const first = waitList.first(chat)
    return first !== undefined && chat.mirror.userRow(first)?.queued ? first : undefined
  }

  function pump(chat: Open) {
    if (chat.pumping || chat.held) return
    chat.pumping = true
    chat.chain = chat.chain
      .then(async () => {
        const next = pending.next(chat.ui)
        if (next) await deliver(chat, next)
      })
      .finally(() => {
        chat.pumping = false
        if (pending.hasPending(chat.ui)) pump(chat)
      })
  }

  /**
   * Waits for the connection while it is down. Until then the message can be taken back, changed
   * or moved like any other that waits here; false when that happened. Fails when it does not come
   * back in time.
   */
  async function lineIsUp(chat: Open, item: PendingItem<PendingSendData>): Promise<boolean> {
    const steps = () => item.cancelled || item.yielded || chat.held !== undefined
    while (connection.state !== 'open' && !chat.lineGone && !steps())
      await new Promise<void>((resolve) => {
        const go = () => {
          stop()
          calledOff()
          item.wake = undefined
          resolve()
        }
        const stop = connection.onState((state) => state === 'open' && go())
        const calledOff = patience(LINE_WAIT_MS, () => {
          chat.lineGone = true
          go()
        })
        item.wake = go
      })
    // A Stop that the server never heard goes before it, once the chat is read again
    // (finishRead): behind it, it would hold this one too.
    if (chat.cutting && !chat.stopSent && chat.loading && !steps()) {
      await chat.reading?.catch(() => undefined)
      if (connection.state !== 'open') return lineIsUp(chat, item)
    }
    // Held by a Stop, now or while something else was asked for it: it stays with the others.
    if (chat.held) item.yielded = true
    if (steps()) return false
    if (connection.state !== 'open') throw new Error(NO_LINE)
    return true
  }

  /** Something written in it has not left this window, as the connection is down. */
  const waitsForLine = (chat: Open) => connection.state !== 'open' && pending.hasPending(chat.ui)

  async function deliver(chat: Open, item: PendingItem<PendingSendData>) {
    const { id } = item
    const { parts, setup, number, steer, ahead, waitAccount, waitMode } = item.data
    let started: string | undefined = chat.thread
    // Written before the server had the chat, which did not know yet that it moves.
    const early = item.data.early && item.data.named && started !== undefined
    let owed = true
    // Whether the server was asked to take it: before that (its pictures, a move) a lost
    // connection leaves it certainly not sent.
    let asked = false
    if (item.cancelled || (chat.removed && !chat.thread)) {
      pending.finish(chat.ui, id)
      return
    }
    const finishPending = () => {
      pending.finish(chat.ui, id)
      stays(chat)
      waitList.refreshLocal(chat)
    }
    /** Taken back while it waited for the line, or another one goes before it. */
    const stepsBack = () => {
      if (!item.cancelled) return pending.yieldActive(chat.ui, id)
      finishPending()
      notMade(chat)
    }
    try {
      if (!(await lineIsUp(chat, item))) return stepsBack()
      const begun = chat.thread
        ? { threadId: chat.thread, setup }
        : await start(chat, setup, parts, () => item.cancelled)
      if (!begun || item.cancelled) {
        finishPending()
        return notMade(chat)
      }
      const { threadId, setup: sendSetup } = begun
      // A new chat counted as working from its own row; from here its thread does. A later
      // message waited for the one before it, whose end put the chat at rest.
      if (chat.written > chat.stopTo) working(threadId, true)
      // Stopped while it was being made, or waited: at rest, and its turn stopped as it starts.
      else if (stopping(lives, threadId, true)) tellList()
      started = threadId
      // Pending setup choices made while the chat's log loaded apply before any send, also when
      // it could not be read.
      if (chat.later.length > 0) {
        if (chat.loading && chat.reading) await chat.reading.catch(() => undefined)
        if (!chat.loading) applyDeferredSetup(chat)
        // Taken back meanwhile: it is not handed back a second time.
        if (item.cancelled) return finishPending()
      }
      // An account move requested right before this message was refused, maybe only now that the log
      // is read: never send on the old account.
      const refusal = refusalOf(waitAccount)
      if (refusal !== undefined) {
        owed = false
        chat.onTheWay--
        outbox.handBack(id)
        finishPending()
        if (chat.onTheWay === 0) restsUnlessStarting(chat, threadId)
        if (number >= chat.stopTo && stopping(lives, threadId, false)) tellList()
        if (chat.removed) return
        return returnDraft(chat, id, parts, notSent(why(refusal)), false)
      }
      const modeChange = chat.modeChange ?? waitMode
      await chat.approvalChain
      const has = chat.settings.approval ? chat.confirmedMode : undefined
      if (modeChange && holdsBack(modeChange, has)) throw modeChange.failed
      if (item.cancelled) return finishPending()
      // The interface's own two agents (before its pickers knew the server's): its setup
      // says nothing about a chat that runs on something else.
      const says =
        !isLegacySource(sendSetup.agent) || parseSourceId(sendSetup.agent)?.provider === chat.source
      if (says) {
        // Its own agent, also where another one was picked since: that is for the next message.
        const wanted = early ? sourceFor(sendSetup) : undefined
        const moves = wanted !== undefined && wanted !== chat.source
        const own =
          item.data.pendingMove ??
          (moves
            ? { ...moveTo(wanted, sendSetup), ...thereOf(chat, wanted), mode: undefined }
            : undefined)
        const target = own?.agent ?? (item.data.named ? sendSetup.agent : undefined)
        const shown = chat.mirror.info
        const picked =
          chat.move ??
          (moves && shown.setup.agent === chat.source
            ? { ...moveTo(chat.source, shown.setup), mode: undefined, account: shown.account }
            : undefined)
        const aside = picked && target !== undefined && picked.agent !== target
        if (aside || (own && !picked))
          chat.move = own && own.agent !== chat.source ? { ...own } : undefined
        // An account picked while the log was read: this message moves the chat to it, for those
        // behind it too.
        const accountMove = chat.account ? chat.accountMove : undefined
        try {
          const moved = moveIfAsked(chat, threadId, sendSetup, item)
          // It has taken its own by now: the box shows the pick meanwhile, and can change it.
          if (aside) chat.move ??= picked
          await moved
        } catch (error) {
          if (accountMove) accountMove.failed = error
          throw error
        } finally {
          if (accountMove && chat.accountMove === accountMove) chat.accountMove = undefined
          if (accountMove) accountSettled(chat)
        }
        if (item.yielded) return pending.yieldActive(chat.ui, id)
        if (item.cancelled) return finishPending()
      }
      await chat.approvalChain
      const { text, attachments } = await outgoing(chat, parts)
      if (item.cancelled) return finishPending()
      if (!(await lineIsUp(chat, item))) return stepsBack()
      pending.markDispatched(chat.ui, id)
      outbox.markAsked(id)
      waitList.refreshLocal(chat)
      asked = true
      const sent = request('thread.sendTurn', {
        threadId,
        text,
        clientSubmissionId: id,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(says ? choice(sendSetup, chat.source) : {}),
        // Plan mode goes as asked: the server refuses it for a source that can't plan, rather
        // than the message running as one that may change files.
        ...(sendSetup.plan ? { plan: true } : {}),
        ...(ahead ? { ahead: true } : {}),
      })
      chat.asking = true
      chat.stopAsked = undefined
      if (number <= chat.stopTo) void askStop(chat, threadId)
      const result = await sent
      chat.asking = false
      owed = false
      chat.onTheWay--
      startDone(chat)
      outbox.forget(id)
      pending.finish(chat.ui, id)
      chat.mirror.setQueued(id, result.queued)
      // Waiting in the queue: the turn under way says whether the chat works. Started, or next in
      // a queue that goes by itself (Continue, before what waited over a restart): it works until
      // that turn starts.
      const next = lives.get(threadId)?.running !== true && waitList.goes(chat)
      if (result.queued && !next) working(threadId, false)
      else starts(chat, threadId)
      // Sent to steer: it waits only until the agent is handed it (where it can be; else it
      // waits its turn, as the classic client's).
      if (steer && result.queued && waitList.canSteer(chat))
        await waitList.steer(chat, result.queuedTurn.id)
      if (number <= chat.stopTo) {
        // The server ends the stopped turn before it answers (Stopped by you); refused, the
        // chat shows its turn running again and says why.
        await askStop(chat, threadId)
        // Stopped too, the next one keeps the chat at rest. So does its turn, until the server has
        // ended it: the list would say that a chat works that is shown stopped.
        const ended = number === chat.stopTo && chat.mirror.cutting === undefined
        if (ended && stopping(lives, threadId, false)) tellList()
      }
      schedule(chat)
    } catch (error) {
      finishPending()
      if (owed && !item.cancelled) {
        chat.asking = false
        chat.onTheWay--
        startDone(chat)
        // Not sent (or not known to be): nothing starts for it, and a Stop pressed for it has
        // nothing to stop. One written behind it is on its way still.
        if (started) {
          if (chat.onTheWay === 0) restsUnlessStarting(chat, started)
          if (number >= chat.stopTo && stopping(lives, started, false)) tellList()
        }
      }
      if (item.cancelled && !chat.removed) {
        if (!chat.thread && !isIndeterminate(error)) dropFolder(chat)
        return notMade(chat)
      }
      // Deleted meanwhile, so the server refused it: there is no box for it to go back to.
      if (chat.removed && chat.thread) {
        outbox.forget(id)
        return
      }
      // It may have got there: the reconnect (or next start via outbox) says.
      if (isIndeterminate(error) && asked) {
        chat.unsure.set(id, parts)
        // An answer that couldn't be read, with the connection still up: no reconnect comes.
        if (connection.state === 'open') void recover(chat)
        return
      }
      outbox.handBack(id)
      // Not sent: what was written goes back to its box, and why is said.
      const said = isIndeterminate(error) && !chat.thread ? MAYBE_NOT_SENT : notSent(why(error))
      if (!chat.thread)
        return failedStart(
          chat,
          id,
          parts,
          said,
          !isIndeterminate(error),
          foldSetupChanges(setup, chat.later, sourceOf),
        )
      returnDraft(chat, id, parts, said)
    }
  }

  /** Its message was taken back and the chat not made on the server: nothing works in it. */
  function notMade(chat: Open) {
    const row = fresh.get(chat.ui)
    if (chat.removed || !row || chat.thread || (chat.onTheWay > 0 && !chat.held)) return
    row.summary = { ...row.summary, state: 'idle' }
    tellList()
  }

  function returnDraft(
    chat: Open,
    id: string,
    parts: ChatPart[],
    said: string,
    showNote = true,
    note = `note:${id}`,
  ) {
    startDone(chat)
    chat.mirror.removeItem(id)
    if (showNote) chat.mirror.note(note, said)
    flush(chat)
    emit({ type: 'chat.draft', chat: chat.ui, parts, why: said })
  }

  /** The folder made for a chat of no folder that did not start: no chat is in it, so it goes (an
      empty project was left behind for every refused start). */
  function dropFolder(chat: Open) {
    if (chat.cwd !== '' || !chat.folder) return
    void request('projects.remove', { path: chat.folder }).catch(() => {})
    chat.folder = ''
  }

  /** Ends a start on the server. The start is sent again when the connection went, however long
      that takes, and a Stop only for a moment: one that ran out meanwhile goes right behind it. */
  function endStart(chat: Open, start: Promise<unknown>) {
    request('thread.interrupt', { threadId: chat.ui }).catch(() => {
      if (connection.state === 'open') return
      const heard = connection.onState((state) => {
        if (state !== 'open') return
        heard()
        if (chat.starting === start) endStart(chat, start)
      })
    })
  }

  /** Stop before the server has the chat: from the press on it is at rest, with what was written
      back in its box, and its start is called off there. What is sent next starts it anew. */
  function callOff(chat: Open) {
    const items = pending.cancelAll(chat.ui)
    // A side chat's goes with the first of them; the others are its words too.
    const row = fresh.get(chat.ui)
    chat.onTheWay = Math.max(0, chat.onTheWay - items.length)
    // One that was not asked for yet is not made (`start`).
    if (chat.starting) endStart(chat, chat.starting)
    for (const { id, data } of items) {
      outbox.handBack(id)
      const setup = foldSetupChanges(data.setup, chat.later, sourceOf)
      failedStart(chat, id, data.parts, notSent(STOPPED_AT_START), false, setup, 'idle', row)
    }
    // A side chat's has gone from the window: made after all, it goes from the server too.
    if (chats.get(chat.ui) !== chat) chat.removed = true
  }

  /** A new chat the server didn't make. It stays in the list, marked failed, with what was
      written back in its own box and why above it: sending again starts it anew. It used to go
      from the window and hand its message to New chat's box, where a second failed start's
      message was joined to the first's and both landed in whichever New chat was in view. A
      side chat's or the editor's has no box of its own to wait in: it goes as before. */
  function failedStart(
    chat: Open,
    id: string,
    parts: ChatPart[],
    said: string,
    refused: boolean,
    setup: ChatSetup,
    state: 'failed' | 'idle' = 'failed',
    row = fresh.get(chat.ui),
  ) {
    // A start that may have got there keeps its folder: the chat may be in it.
    if (refused) dropFolder(chat)
    // Deleted while it was being started: it doesn't come back, and neither do its words.
    if (chat.removed) return
    if (row && !row.summary.kind) {
      row.summary = { ...row.summary, state, updated: Date.now() }
      failedStarts.keep({ ...row, setup, why: said })
      returnDraft(chat, id, parts, said, true, FAILED_START)
      // It has just left the outbox, and stands nowhere else.
      keepStorageNow()
      return tellList()
    }
    const kind = row?.summary.kind
    forget(chat)
    fresh.delete(chat.ui)
    emit({
      type: 'chat.draft',
      chat: chat.ui,
      parts,
      why: said,
      gone: true,
      ...(kind ? { kind } : {}),
    })
    emit({
      type: 'chat.history',
      chat: chat.ui,
      items: [],
      info: blankInfo(DEFAULT_SETUP),
      missing: true,
    })
    tellList()
  }

  /** Words sent here that are not the user's own (`passedOn`), or not all of them are
      (`formReply`), by what they say. A box knows no such mark: words that go back into one,
      because they could not be sent or to be changed, are marked again as they are sent
      unchanged. */
  const marks = new Map<string, 'passedOn' | 'formReply'>()

  function marked(parts: ChatPart[]): ChatPart[] {
    return parts.map((part) => {
      const words = 'text' in part && part.text.trim()
      if (!words) return part
      const mark = part.passedOn ? 'passedOn' : part.formReply ? 'formReply' : marks.get(words)
      if (!mark) return part
      marks.set(words, mark)
      return { ...part, [mark]: true }
    })
  }

  function send(message: Extract<ChatClientMessage, { type: 'chat.send' }>) {
    const parts = marked(Array.isArray(message.parts) ? message.parts : [])
    if (parts.length === 0 || typeof message.chat !== 'string') return
    const setup: ChatSetup = { ...DEFAULT_SETUP, ...message.setup }
    let chat = chats.get(message.chat)
    if (message.edit !== undefined) {
      // In place of an earlier message: the server can't take a chat back to there. The
      // window (which has shown it done) gets the chat as it stands.
      if (!chat) return
      chat.mirror.note(`note:${crypto.randomUUID()}`, NO_EDIT)
      return sendHistory(chat)
    }
    if (!chat) {
      const thread = threadOf(message.chat)
      const entry = thread ? projects.session(thread) : undefined
      if (entry) {
        // Sent to a chat that isn't open here yet: read it, then send.
        chat = make(
          message.chat,
          entry.session.id,
          entry.project.chat ? '' : entry.project.path,
          { ...DEFAULT_SETUP, agent: sourceId(entry.session) },
          entry.project.path,
        )
        void load(chat)
      } else {
        // A new chat says where it works: a folder, or (empty) none of its own.
        if (typeof message.cwd !== 'string') return
        const now = Date.now()
        const alone = projects
          .projects()
          .some((project) => project.chat && project.path === message.cwd)
        chat = make(message.chat, undefined, message.cwd, setup)
        const account = typeof message.account === 'string' ? message.account : undefined
        chat.mirror.patchInfo({
          since: now,
          can: canOf(sourceOf(sourceFor(setup) ?? ''), false),
          ...(account ? { account } : {}),
        })
        fresh.set(message.chat, {
          where: message.cwd ? message.where : undefined,
          from: typeof message.from === 'string' ? message.from : undefined,
          account,
          summary: {
            id: message.chat,
            title: titleOf(parts),
            cwd: alone ? '' : message.cwd,
            ...(alone ? { work: message.cwd } : {}),
            agent: sourceFor(setup) ?? setup.agent,
            created: now,
            updated: now,
            state: 'running',
            unread: false,
            pinned: false,
            archived: false,
            ...(message.kind === 'side' || message.kind === 'inline' ? { kind: message.kind } : {}),
          },
        })
        tellList()
      }
    } else if (message.setup?.agent && !isLegacySource(message.setup.agent)) {
      // The window sends its picker's agent with every message: another one moves the chat,
      // its own agent calls an earlier pick off. Written for its own agent while an earlier
      // message still moves it away, it moves the chat back.
      const { agent } = message.setup
      // Its tier is this message's: none, where it names none.
      const before = chat.move && { ...chat.move, tier: undefined }
      const back = agent === chat.source
      chat.move =
        back && !leaves(chat)
          ? undefined
          : {
              ...moveTo(agent, message.setup, before),
              // It names the account the chat is on, which is none of another agent's: what was
              // picked there says that one, for each message that waits to go there.
              ...(back
                ? { account: message.setup.account ?? chat.mirror.info.account }
                : thereOf(chat, agent)),
            }
    }
    // The tier the chat ran on last is not picked again: a message names its own, or none.
    const { tier: _lastTier, ...chatSetup } = chat.mirror.info.setup
    const effectiveSetup: ChatSetup = chat.thread
      ? message.setup?.agent
        ? { ...chatSetup, ...message.setup }
        : {
            ...chat.mirror.info.setup,
            ...(message.setup?.model ? { model: message.setup.model } : {}),
            ...(message.setup?.effort ? { effort: message.setup.effort } : {}),
            ...(message.setup?.tier ? { tier: message.setup.tier } : {}),
            ...(message.setup?.plan !== undefined ? { plan: message.setup.plan } : {}),
          }
      : setup
    const waitAccount = chat.laterAccount ?? chat.accountMove
    const waitMode = chat.laterMode ?? chat.modeChange
    // The server reads what the user asked for out of their messages, not out of these words
    // or out of the labels of an agent's form.
    const has = (mark: 'passedOn' | 'formReply') =>
      parts.some((part) => 'text' in part && part[mark])
    const creatify = parts.some((part) => 'file' in part && part.file.path === CREATIFY_PATH)
    const from = has('passedOn')
      ? PASSED_ON_PREFIX
      : has('formReply')
        ? FORM_REPLY_PREFIX
        : creatify
          ? CREATIFY_MESSAGE_PREFIX
          : 'local:'
    const id = `${from}${crypto.randomUUID()}`
    const target = chat
    // Sent again in a chat whose start failed: it starts anew, and the list says so. So does the
    // chat: it works from now, and that its message was not sent is no longer true.
    // It was made after all when the Stop of its start came too late.
    target.mirror.removeItem(FAILED_START)
    const start = target.thread ? undefined : fresh.get(target.ui)
    if (start && start.summary.state !== 'running') {
      start.summary = { ...start.summary, state: 'running', updated: Date.now() }
      target.mirror.patchInfo({ since: Date.now() })
      tellList()
    }
    // A turn that Stop ended is none to wait for: this one goes next, and looks it.
    const live = lives.get(target.thread ?? '')
    const waits =
      target.mirror.running ||
      (live?.running === true && !live.stopping) ||
      connection.state !== 'open' ||
      target.held !== undefined
    const at = Date.now()
    const agent = message.setup?.agent
    const pendingMove = target.thread && target.move ? { ...target.move } : undefined
    const submission = { id, chat: target.ui, ...(pendingMove ? { move: pendingMove.agent } : {}) }
    // Persist before async delivery so reloads keep the prompt and its start options.
    outbox.keep({ ...submission, thread: target.thread, parts, setup: effectiveSetup, at, start })
    target.mirror.addUser(id, shownParts(parts), at, waits)
    schedule(target)
    target.onTheWay++
    target.lineGone = false
    if (!waits || connection.state !== 'open') startsBy(target)
    const number = ++target.written
    // Working from now: the agent may take seconds to start (a new chat's own row says so).
    // Also behind a message that is being stopped, whose Stop isn't for this one.
    if (target.thread) {
      if (stopping(lives, target.thread, false)) tellList()
      working(target.thread, true)
    }
    pending.enqueue(target.ui, {
      ...submission,
      queued: waits,
      data: {
        parts,
        setup: effectiveSetup,
        number,
        steer: message.steer === true,
        ahead: message.ahead === true,
        waitAccount,
        waitMode,
        pendingMove,
        named: agent !== undefined,
        early: !target.thread,
      },
    })
    if (waits) waitList.refreshLocal(target)
    goOn(target)
    pump(target)
  }

  /* ---------- What else the window asks ---------- */

  /** Sends the Stop pressed for a message on its way, once. The server lets it wait for the
      messages it got before, and ends an agent that never answers one. */
  function askStop(chat: Open, threadId: string): Promise<void> {
    // Asked before: that turn may have ended since, and the next one's end is not this Stop's.
    if (!chat.stopAsked) chat.endsTurn = true
    const { stops } = chat
    chat.stopAsked ??= sendStop(chat, threadId).then(
      () => {
        if (chat.stops === stops) cutDone(chat)
      },
      (error: unknown) => {
        // The message it was for may still go: then it is asked for once more.
        chat.stopAsked = undefined
        return stopFailed(chat, error)
      },
    )
    return chat.stopAsked
  }

  /** The Stop was refused: the turn runs on, and the chat shows it again as the server has it.
      With the connection gone the reconnect asks for the Stop once more (finishRead). */
  async function stopFailed(chat: Open, error: unknown): Promise<void> {
    const refused = !isIndeterminate(error)
    if (refused && chat.cutting) {
      cutDone(chat, true)
      await reread(chat)
    }
    if (refused && chat.mirror.running) release(chat)
    waitList.stopRefused(chat)
    note(chat, notStopped(why(error)))
  }

  function stop(ui: string, keep = false) {
    const chat = chats.get(ui)
    // A message on its way with no turn running: the Stop goes right behind the message. Sent
    // before it, it could find nothing to stop (the agent still starting) and be lost, and the
    // turn would run. Kept until the server has answered the message, it would never go to an
    // agent that doesn't answer.
    const busy = chat?.thread
      ? lives.get(chat.thread)?.running === true ||
        chat.mirror.running ||
        // Between two turns of the server's queue, with one that waits here for its end.
        chat.atRest.length > 0
      : false
    if (chat) chat.stops++
    // What waits for the connection stays here, as what a Stop holds does. One sent before it is
    // with the server, or was when the connection went, and is stopped there.
    if (
      chat &&
      !busy &&
      !chat.held &&
      waitsForLine(chat) &&
      // Not in a new chat the server was asked for already: that start is called off.
      (chat.thread || pending.waiting(chat.ui)[0]?.wake)
    ) {
      // So is a move under way: the start of the chat's next agent ends there.
      if (chat.thread && (chat.asking || chat.changing)) {
        chat.stopTo = chat.written - pending.waiting(chat.ui).length
        void askStop(chat, chat.thread)
      }
      hold(chat)
      return notMade(chat)
    }
    if (chat && !chat.thread) {
      if (chat.held) return
      // Its Stop goes right behind what was sent, once the chat is made.
      if (keep) chat.stopTo = chat.written
      else callOff(chat)
      return
    }
    if (chat?.thread && chat.onTheWay > 0 && !busy && !chat.held) {
      chat.stopTo = chat.written
      // At rest from the click, as a Stop of a running turn is (its line and Stop go now).
      if (stopping(lives, chat.thread, true)) tellList()
      // Also one that waits for the chat's move: the start of its next agent ends there.
      if (chat.asking || chat.changing) void askStop(chat, chat.thread)
      return
    }
    const threadId = chat?.thread ?? threadOf(ui)
    if (!threadId) return
    // Also one that is only being started: the server ends it as soon as it runs.
    const ends =
      chat &&
      (busy ||
        chat.picking > 0 ||
        lives.get(threadId)?.starting === true ||
        waitList.away(chat).length > 0)
    if (chat) {
      hold(chat)
      waitList.stopping(chat)
      cut(chat)
    }
    // One that is not open here: only the list shows it.
    if (!chat && projects.session(threadId)?.session.running) restsNow(threadId)
    const stops = chat?.stops
    const asked = chat && ends ? endTurn(chat, threadId) : request('thread.interrupt', { threadId })
    asked.then(
      () => {
        if (!chat) stopOver(threadId, false)
        // The server ends a stopped turn before it answers.
        else if (chat.stops === stops) cutDone(chat)
      },
      (error: unknown) => {
        if (chat) void stopFailed(chat, error)
        else stopOver(threadId, true)
      },
    )
  }

  /**
   * A waiting message goes now: the turn under way stops, and this one goes first. A Stop
   * holds the server's queue, and a held message picked by its id is sent as a turn of its
   * own (`thread.steerQueuedTurn`), before the rest. After the message's own delivery, so the
   * server knows it by then.
   */
  function sendNow(ui: string, item: string) {
    const chat = chats.get(ui)
    if (!chat) return
    // Held locally (waiting to move or chained behind an earlier unsent message): promote it to
    // the front and interrupt the running turn immediately so it goes next.
    if (applyPendingOrder(chat, pending.promote(ui, item))) {
      if (chat.held === 'picked') return
      const first = firstListed(chat)
      // The server moves no chat while messages wait there: the first of them goes now, and this
      // one right after them. Sent before them, it came back into the box.
      if (chat.mirror.running && first !== undefined) return pickBefore(chat, first)
      goOn(chat)
      if (chat.thread && chat.mirror.running)
        endTurn(chat, chat.thread).catch((error: unknown) => note(chat, notStopped(why(error))))
      return
    }
    if (chat.mirror.running) pickBefore(chat, item)
    else pickWaiting(chat, item)
  }

  /** One the server holds goes before what waits here for the turn's end, which steps back: the
      press would wait behind it. Does it not go, that waits for the turn's end again. */
  function pickBefore(chat: Open, item: string) {
    const own = !chat.held
    hold(chat)
    pickWaiting(chat, item, own)
  }

  /** One the server holds goes now. What waits here goes on once its turn has started. */
  function pickWaiting(chat: Open, item: string, ownHold = false) {
    if (chat.held) chat.held = 'picked'
    // From the press on: the hold a Stop brings meanwhile says nothing about this one.
    chat.picking++
    const { stops } = chat
    const back = () => {
      chat.picking--
      const stopped = chat.stops !== stops || waitList.rests(chat)
      if (ownHold && !stopped && !chat.picking) release(chat)
      else notPicked(chat)
    }
    chat.chain = chat.chain.then(async () => {
      const threadId = chat.thread
      // A Stop pressed since then holds it with the others.
      const goes = () => chat.stops === stops && chat.mirror.userRow(item)?.queued
      if (!threadId || !goes()) return back()
      try {
        if (chat.mirror.running) {
          await (chat.endsTurn && chat.ending ? chat.ending : endTurn(chat, threadId))
          if (!goes()) return back()
        }
        // Its agent may have to start for it: the chat works from the press on.
        working(threadId, true)
        await request('thread.steerQueuedTurn', { threadId, queuedTurnId: item })
        // Back in the list by now: the agent did not take it.
        if (waitList.rests(chat)) {
          back()
          working(threadId, false)
        } else {
          chat.picking--
          starts(chat, threadId)
        }
      } catch (error) {
        back()
        restsUnlessStarting(chat, threadId)
        note(chat, notSent(why(error)))
      }
    })
  }

  /** Your answer to an ask whose chat is not open here: only the server is told, and the ask goes
      from the list when it says so. One that has ended meanwhile is not answered. */
  function answerUnopened(ui: string, approvalId: string, allow: boolean) {
    const threadId = threadOf(ui)
    if (!threadId || !waiting.of(threadId)?.some((one) => one.id === approvalId && !one.helper))
      return
    request('thread.respondToApproval', {
      threadId,
      approvalId,
      decision: allow ? 'approve' : 'deny',
    })
      .then((result) => {
        if (result?.alreadyAnswered) readWaiting(threadId)
      })
      .catch((error: unknown) => emit({ type: 'engine.notice', text: notAnswered(why(error)) }))
  }

  function answer(message: Extract<ChatClientMessage, { type: 'chat.answer' }>) {
    const chat = chats.get(message.chat)
    const own = message.ask === undefined ? undefined : chat?.mirror.rowOfApproval(message.ask)
    if (message.ask !== undefined && own === undefined)
      return answerUnopened(message.chat, message.ask, message.allow === true)
    const threadId = chat?.thread
    if (!chat || !threadId) return
    const row = own ?? String(message.item)
    const allow = message.allow === true
    const approvalId = chat.mirror.approvalOf(row)
    if (approvalId !== undefined) {
      chat.mirror.settleApproval(row, allow)
      schedule(chat)
      request('thread.respondToApproval', {
        threadId,
        approvalId,
        decision: !allow ? 'deny' : message.always === true ? 'approve-session' : 'approve',
      })
        .then((result) => {
          if (result?.alreadyAnswered) return reread(chat)
        })
        .catch((error: unknown) => {
          // Not answered after all: it asks again.
          chat.mirror.settleApproval(row, null)
          note(chat, notAnswered(why(error)))
        })
      return
    }
    const asked = chat.mirror.questionOf(row)
    if (!asked) return
    const picked = allow && message.answers ? message.answers : {}
    const answers: Record<string, string[]> = {}
    // What the answered question shows: what was given, a hidden one hidden.
    const shown: Record<string, string> = {}
    for (const question of asked.questions) {
      const said = picked[question.question]
      if (typeof said !== 'string' || !said.trim()) continue
      const text = said.trim().slice(0, 2000)
      // One choice is one answer, whatever its words; only a multiple choice was joined.
      answers[question.id] =
        question.multiSelect === true
          ? picks(
              text,
              question.options?.map((one) => one.label),
            )
          : [text]
      shown[question.question] = question.secret ? SECRET_ANSWER : text
    }
    // Skipped: no answers at all, which ends the wait in every agent as "none given" (Codex
    // answers a question it can't show, or one open as its turn stops, the same way; OpenCode
    // gives each question an empty answer; Claude Code's tool takes an empty set).
    const skipped = Object.keys(answers).length === 0
    chat.mirror.settleQuestion(row, skipped ? null : shown)
    schedule(chat)
    request('thread.respondToUserInput', { threadId, requestId: asked.id, answers })
      .then((result) => {
        if (result?.alreadyAnswered) return reread(chat)
      })
      .catch((error: unknown) => {
        chat.mirror.settleQuestion(row, undefined)
        note(chat, notAnswered(why(error)))
      })
  }

  /** How much longer an open question may stand unanswered (`chat.questionWait`). */
  function questionWait(message: ChatQuestionWaitMessage) {
    const chat = chats.get(message.chat)
    const asked = chat?.mirror.questionOf(String(message.item))
    void answerWait({ request, emit }, message, chat?.thread, asked?.id)
  }

  function setup(message: Extract<ChatClientMessage, { type: 'chat.setup' }>) {
    const chat = chats.get(message.chat)
    if (!chat || !message.setup) return
    // An account picked before the chat has started is one of the agent the box shows then: another
    // agent picked after it does not start on it.
    const change =
      !chat.thread && message.setup.account && !message.setup.agent
        ? { ...message.setup, agent: chat.mirror.info.setup.agent }
        : message.setup
    if (!chat.thread || chat.loading) {
      // Not started yet, or its log is still being read: keep the pick until the server's
      // real setup is here so placeholder values never swallow or overwrite it.
      chat.later.push(change)
      const { mode, account } = change
      // The same picked again is one change: only its first is told to the server.
      if (mode && MODES[mode] && chat.laterMode?.mode !== mode) chat.laterMode = { mode }
      if (account && chat.laterAccount?.target !== account) chat.laterAccount = { target: account }
      laterWaits.set(change, {
        mode: chat.laterMode?.mode === mode ? chat.laterMode : undefined,
        account: chat.laterAccount?.target === account ? chat.laterAccount : undefined,
      })
      const next = foldSetupChanges(chat.mirror.info.setup, [change], sourceOf)
      // One that didn't start has no account yet: the box shows the one it will start on.
      const starts = !chat.thread && (change.account || change.agent)
      chat.mirror.patchInfo({
        setup: next,
        ...(starts ? { nextAccount: next.account ?? null } : {}),
      })
      schedule(chat)
      return
    }
    // What was picked before goes first, or it would win over this.
    applyDeferredSetup(chat)
    applySetup(chat, change)
  }

  function applyDeferredSetup(chat: Open, fromLoad = false) {
    chat.laterMode = undefined
    chat.laterAccount = undefined
    for (const change of chat.later.splice(0)) applySetup(chat, change, fromLoad)
  }

  function moveTo(
    agent: SourceId,
    change: Partial<ChatSetup>,
    previous?: PendingMove,
  ): PendingMove {
    const same = previous?.agent === agent ? previous : undefined
    return {
      agent,
      model: change.model ?? same?.model ?? '',
      effort: change.effort ?? same?.effort ?? '',
      tier: change.tier ?? same?.tier,
      mode: change.mode ?? same?.mode,
      explicitMode: same ? same.explicitMode : false,
    }
  }

  /** Whether an earlier message moves the chat away from its agent still: what is picked or written
      for that agent meanwhile brings the chat back to it. */
  const leaves = (chat: Open) =>
    chat.movingMove !== undefined ||
    pending.waiting(chat.ui).some(({ move }) => move !== undefined && move !== chat.source)

  /** The model picked for the next message while the chat was moved, for the agent it is on now:
      told to the server as any other pick. */
  function keepPick(chat: Open, pick: PendingMove) {
    if (!chat.thread) return
    const { model, effort } = setupOf(chat, projects.session(chat.thread))
    if ((pick.model && pick.model !== model) || (pick.effort && pick.effort !== effort))
      applySetup(chat, {
        model: pick.model || model,
        ...(pick.effort ? { effort: pick.effort } : {}),
      })
    if (pick.account && pick.account !== (chat.mirror.info.account || 'default'))
      applySetup(chat, { account: pick.account })
  }

  /** The chat stays with its agent after all, which was picked again meanwhile. */
  function stays(chat: Open) {
    const pick = chat.move
    if (!chat.thread || !pick || pick.agent !== chat.source || leaves(chat)) return
    chat.move = undefined
    chat.accountThere = undefined
    const setup = setupOf(chat, projects.session(chat.thread))
    chat.mirror.patchInfo({ setup, ...nextAccountOf(chat, setup) })
    schedule(chat)
    keepPick(chat, pick)
  }

  /** A picked account is with the server, or was refused: the box shows what the server has. */
  function accountSettled(chat: Open) {
    const next = nextAccountOf(chat)
    if (next.nextAccount === undefined) return
    chat.mirror.patchInfo(next)
    flush(chat)
  }

  function applyChoice(target: ChatSetup | PendingMove, change: Partial<ChatSetup>) {
    if (change.model !== undefined) target.model = change.model
    if (change.effort !== undefined) target.effort = change.effort
    if (change.tier !== undefined) target.tier = change.tier
  }

  function applySetup(chat: Open, change: Partial<ChatSetup>, fromLoad = false) {
    const threadId = chat.thread
    if (!threadId) return
    const entry = projects.session(threadId)
    const before = chat.mirror.info.setup
    const { agent, mode } = change
    const hasAgent = typeof agent === 'string' && agent.length > 0 && !isLegacySource(agent)
    // The box still shows the agent of a move that was refused or taken back: an account picked
    // there is one of that agent's, not of the one the chat is on.
    const shows = !hasAgent && !chat.move && !chat.movingMove ? shownIn(before) : undefined
    if (change.account && shows !== undefined && shows !== chat.source) {
      const { model, effort, tier } = before
      const box = { agent: shows, model, effort, ...(tier === undefined ? {} : { tier }) }
      return applySetup(chat, { ...box, ...change }, fromLoad)
    }
    // Another model of the agent a message moves the chat to right now: for the next message.
    const chooses = [change.model, change.effort, change.tier, change.account].some(
      (one) => one !== undefined,
    )
    if (!hasAgent && chooses && !chat.move && chat.movingMove) chat.move = { ...chat.movingMove }
    const hadMove = chat.move
    const autoModeFromMove = hasAgent && (agent !== chat.source || hadMove !== undefined)
    const currentMode = chat.targetMode ?? chat.confirmedMode
    const editingMove = !hasAgent && mode && MODES[mode] ? (hadMove ?? chat.movingMove) : undefined
    const previousMode = editingMove?.mode
    const previousExplicit = editingMove?.explicitMode

    // Every message that waits to move the chat carries the access it was sent with: it runs with
    // what is picked now, too.
    // Also the message that moves the chat right now, to another agent than the pick.
    const waitingMoves =
      !hasAgent && mode && MODES[mode]
        ? [
            ...pending.waiting(chat.ui).flatMap(({ data }) => data.pendingMove ?? []),
            ...(chat.movingMove && chat.movingMove !== editingMove ? [chat.movingMove] : []),
          ]
        : []
    const waitingBefore = waitingMoves.map((move) => move.mode)
    if (mode) for (const move of waitingMoves) move.mode = mode

    const goesTo = hasAgent ? agent : hadMove?.agent
    if (goesTo === chat.source) chat.accountThere = undefined
    else if (goesTo && change.account)
      chat.accountThere = { agent: goesTo, account: change.account }
    else if (goesTo && chat.accountThere?.agent !== goesTo) chat.accountThere = undefined

    if (hasAgent && (agent !== chat.source || leaves(chat))) {
      chat.move = {
        ...moveTo(agent, change, hadMove),
        ...(agent === chat.source
          ? { account: change.account ?? chat.mirror.info.account }
          : thereOf(chat, agent)),
        ...resolvePendingMoveMode({
          changeMode: mode,
          confirmedMode: currentMode,
          hadMove,
          targetSource: sourceOf(agent),
        }),
      }
    } else if (hasAgent) {
      chat.move = undefined
    } else {
      if (hadMove) applyChoice(hadMove, change)
      // Another account of the agent it is about to move to.
      if (hadMove && change.account) hadMove.account = change.account
      if (editingMove) {
        editingMove.mode = mode
        editingMove.explicitMode = true
      }
    }

    // What the server has is not known yet (its log could not be read): a pick is told to it
    // even where it is what the box already showed.
    const modeUnknown = chat.settings.approval === undefined && chat.targetMode === undefined
    const sendApproval =
      !autoModeFromMove &&
      mode !== undefined &&
      Boolean(MODES[mode]) &&
      (mode !== currentMode || (modeUnknown && !hasAgent)) &&
      sourceSupportsMode(sourceOf(chat.source), mode)
    if (sendApproval) chat.targetMode = mode
    const next = setupOf(chat, entry, change)
    if (!chat.move) applyChoice(next, change)
    chat.mirror.patchInfo({ setup: next, ...nextAccountOf(chat, next) })
    if (fromLoad) schedule(chat)
    else flush(chat)

    const back = (error: unknown) => {
      chat.mirror.patchInfo({ setup: setupOf(chat, projects.session(threadId)) })
      note(chat, notChanged(why(error)))
      flush(chat)
    }

    // Another account of its agent: the chat moves there now, or by itself once the turn under
    // way has ended (`accountWhen`: that turn is stopped for it). The account it is on takes such
    // a pick back. Any message queued behind a refused move aborts.
    const goingTo = chat.account ?? chat.accountMove?.target ?? chat.settings.nextAccountId
    if (
      change.account &&
      !chat.move &&
      (change.account !== (goingTo ?? chat.mirror.info.account) || (goingTo && change.accountWhen))
    ) {
      const now = change.accountWhen === 'now' ? { now: true as const } : {}
      chat.mirror.patchInfo({ nextAccount: change.account })
      schedule(chat)
      if (fromLoad && chat.onTheWay > 0) {
        // A send is already waiting in chat.chain behind chat.reading: let deliver()'s own
        // moveIfAsked() perform the account move before thread.sendTurn.
        chat.account = change.account
        const accountMove = laterWaits.get(change)?.account ?? { target: change.account, ...now }
        // A message can wait for the pick before this one, which is not made any more.
        if (chat.accountMove && chat.accountMove !== accountMove) chat.accountMove.by = accountMove
        chat.accountMove = accountMove
      } else {
        chat.account = change.account
        const accountMove = laterWaits.get(change)?.account ?? { target: change.account, ...now }
        chat.accountMove = accountMove
        const go = () => {
          // It moves to the newest pick, and is refused for that one too.
          const newest = chat.accountMove
          return moveIfAsked(chat, threadId, next)
            .catch((error) => {
              accountMove.failed = error
              if (newest) newest.failed = error
              back(error)
            })
            .finally(() => {
              if (chat.accountMove === accountMove) chat.accountMove = undefined
              accountSettled(chat)
            })
        }
        // The server may be starting an agent for a message, for minutes, before it answers that:
        // the pick is for this message too, so it does not wait for the answer.
        if (chat.asking) void go()
        else chat.chain = chat.chain.then(go)
      }
    }

    // Explicit permission changes run immediately on their own serialized chain so they are
    // never blocked behind a pending move waiting for a running turn to finish.
    if (sendApproval) {
      const approval = MODES[mode]
      const reqId = ++chat.approvalSeq
      chat.approvalPending++
      const modeChange = laterWaits.get(change)?.mode ?? { mode }
      chat.modeChange = modeChange
      chat.approvalChain = chat.approvalChain.then(() =>
        request('thread.setApproval', { threadId, approval })
          .then(() => {
            chat.settings = { ...chat.settings, approval }
            chat.confirmedMode = mode
            if (chat.approvalSeq === reqId) chat.targetMode = undefined
          })
          .catch((error) => {
            modeChange.failed = error
            if (chat.approvalSeq === reqId) chat.targetMode = undefined
            if (editingMove && editingMove.mode === mode) {
              editingMove.mode = previousMode
              editingMove.explicitMode = previousExplicit
            }
            waitingMoves.forEach((move, at) => {
              if (move.mode === mode) move.mode = afterRefusal(mode, waitingBefore[at])
            })
            back(error)
          })
          .finally(() => {
            chat.approvalPending--
            if (chat.modeChange === modeChange) chat.modeChange = undefined
          }),
      )
    }

    // What becomes of the agent's questions holds from now on, also for one that is open.
    const asks = questionsIn(change)
    if (asks) {
      const questions = { ...questionsOf(chat), ...asks }
      chat.targetQuestions = questions
      chat.approvalChain = chat.approvalChain.then(() =>
        request('thread.setQuestions', { threadId, questions }).then(
          (settings) => {
            chat.settings = { ...chat.settings, questions: settings.questions ?? questions }
            if (chat.targetQuestions === questions) chat.targetQuestions = undefined
          },
          (error: unknown) => {
            if (chat.targetQuestions === questions) chat.targetQuestions = undefined
            back(error)
          },
        ),
      )
    }

    // The model and effort go with the next message. The server takes all three of a chat's
    // settings at once: one left out goes back to its default.
    const legacy =
      isLegacySource(before.agent) || (change.agent ? isLegacySource(change.agent) : false)
    // A model of the agent the chat moves to goes with the move: told to the agent it leaves,
    // it was dropped for that agent's default, and the box showed that one again.
    if ((change.model !== undefined || change.effort !== undefined) && !legacy && !chat.move) {
      const chosen = choice(next, chat.source)
      chat.chain = chat.chain.then(() =>
        request('thread.setSettings', {
          threadId,
          ...chosen,
          ...(chat.settings.serviceTier ? { serviceTier: chat.settings.serviceTier } : {}),
        })
          .then((settings) => {
            chat.settings = { ...settings, approval: chat.settings.approval }
          })
          .catch(back),
      )
    }
  }

  function cancelLocalPending(id: string, ui: string, item: string): boolean {
    const chat = chats.get(ui)
    if (!chat) return false
    const cancelled = pending.cancel(ui, item)
    if (!cancelled.ok) return false
    outbox.handBack(item)
    if (cancelled.moveSign) chat.mirror.endMove(cancelled.moveSign)
    chat.mirror.removeItem(item)
    chat.onTheWay = Math.max(0, chat.onTheWay - 1)
    // The pick for the next message stays, where it is another than the one taken back.
    if (chat.move && chat.move.agent === cancelled.item.move && !pending.hasMove(ui))
      chat.move = undefined
    stays(chat)
    if (chat.onTheWay === 0) startDone(chat)
    if (!pending.hasPending(ui)) chat.held = undefined
    if (chat.onTheWay === 0 && chat.thread) restsUnlessStarting(chat, chat.thread)
    flush(chat)
    waitList.refreshLocal(chat)
    emit({ type: 'chat.unqueued', id, ok: true })
    return true
  }

  function applyPendingOrder(chat: Open, moved: ReorderResult): boolean {
    if (!moved.ok) return false
    if (moved.yieldedSign) {
      chat.mirror.endMove(moved.yieldedSign)
      schedule(chat)
    }
    if (moved.changed) {
      outbox.reorder(chat.ui, moved.order)
      waitList.refreshLocal(chat)
    }
    return true
  }

  function rename(ui: string, name: string) {
    const title = cleanName(String(name))
    const threadId = threadOf(ui)
    if (!title) return
    if (!threadId) {
      const row = fresh.get(ui)
      if (row) {
        row.summary = { ...row.summary, title }
        row.named = true
      }
      failedStarts.retitle(ui, title)
      outbox.retitle(ui, title)
      return tellList()
    }
    projects.patch(threadId, { title })
    request('thread.rename', { threadId, title }).catch(() => void projects.refresh())
  }

  function read(ui: string, unread: boolean) {
    const threadId = threadOf(ui)
    if (!threadId) return
    // A turn that ended since the list was read left the chat unread on the server too (it
    // counts every turn's end), though the list here does not say so yet.
    const ended = local.unread(threadId)
    local.setUnread(threadId, unread)
    if (unread) return tellList()
    const session = projects.session(threadId)?.session
    if (session?.unread || session?.status === 'ready')
      projects.patch(threadId, {
        unread: false,
        ...(session.status === 'ready' ? { status: 'idle' as const } : {}),
      })
    else tellList()
    // Reading a chat's log is how the server counts it read; nothing past its end is asked.
    if (ended || session?.unread || session?.status === 'ready')
      request('thread.history', { threadId, afterSeq: Number.MAX_SAFE_INTEGER }).catch(() => {})
  }

  async function remove(ui: string, quiet: boolean) {
    const chat = chats.get(ui)
    const threadId = chat?.thread ?? threadOf(ui)
    const unsent = pending.cancelAll(ui)
    for (const item of unsent) {
      if (chat) chat.onTheWay = Math.max(0, chat.onTheWay - 1)
      outbox.forget(item.id)
    }
    outbox.forgetChat(ui)
    for (const [id, entry] of restoring) if (entry.chat === ui) restoring.delete(id)
    if (chat) {
      chat.removed = true
      forget(chat)
    }
    fresh.delete(ui)
    failedStarts.forget(ui)
    let gone: boolean
    let kept: string | undefined
    if (threadId) {
      kept = await deleteThread(threadId, quiet)
      gone = kept === undefined
      if (!gone && chat) chat.removed = false
    } else {
      tellList()
      // Still being started: `start` sees that it was deleted, and only a chat the server then
      // refused to delete has an id there.
      await chat?.chain
      gone = local.aliased(ui) === undefined
    }
    const lost = unanswered.delete(threadId ?? local.aliased(ui) ?? '')
    emit({
      type: 'chat.deleted',
      chat: ui,
      gone,
      ...(lost ? { lost } : {}),
      ...(quiet && kept !== undefined ? { why: kept } : {}),
    })
    // The chat is still there, and so is what was written in it.
    if (!gone)
      for (const { data } of unsent)
        emit({ type: 'chat.draft', chat: ui, parts: data.parts, why: '' })
  }

  /** Chats whose deletion got no answer (the line went), until `remove` has said so. */
  const unanswered = new Set<string>()

  /** Deletes a chat the server has; why it is still there, if it is. `quiet`: that is not said in
      the sidebar, it is one of several (`chat.delete`). */
  async function deleteThread(threadId: string, quiet = false): Promise<string | undefined> {
    projects.remove(threadId)
    lives.delete(threadId)
    activityAt.delete(threadId)
    endings.forget(threadId)
    try {
      // A chat with a checkout of its own can only go once that's gone, and that only goes
      // by itself when nothing in it is uncommitted: your work is never thrown away from here.
      const work = await request('thread.unsavedWork', { threadId })
      if (work.isolated) {
        if (work.unchecked) throw new Error(UNCHECKED)
        if (work.uncommitted) throw new Error(UNCOMMITTED)
        await request('thread.discardWorktree', { threadId })
      }
      await request('thread.delete', { threadId })
      local.forget(threadId)
    } catch (error) {
      // Not deleted: it comes back, and the sidebar says why.
      if (isIndeterminate(error) || connection.state !== 'open') unanswered.add(threadId)
      projects.remove(threadId, true)
      const reason = why(error)
      if (!quiet)
        emit({
          type: 'engine.notice',
          text:
            reason === UNCOMMITTED
              ? NOT_DELETED_WORK
              : reason === UNCHECKED
                ? NOT_DELETED_UNCHECKED
                : `${NOT_DELETED} ${reason}`,
        })
      void projects.refresh()
      return reason === UNCOMMITTED ? KEPT_WORK : reason === UNCHECKED ? KEPT_UNCHECKED : reason
    }
    // The server tells every list what changed. Two hundred deleted together would each have the
    // whole list read once more.
    if (!quiet) void projects.refresh()
    return undefined
  }

  /** Pins a chat on the server (every client shows it), or takes its pin away. */
  function pin(ui: string, pinned: boolean) {
    const threadId = threadOf(ui)
    if (!threadId) {
      // Being started: pinned here, and on the server once it has the chat.
      const row = fresh.get(ui)
      if (row) row.summary = { ...row.summary, pinned }
      return tellList()
    }
    if ((projects.session(threadId)?.session.pinned === true) === pinned) return
    projects.patch(threadId, { pinned })
    request('thread.pin', { threadId, pinned }).catch(() => {
      projects.unpatch(threadId, 'pinned')
      emit({ type: 'engine.notice', text: pinned ? NOT_PINNED : NOT_UNPINNED })
      void projects.refresh()
    })
  }

  /** Puts a chat away (the server settles it), or brings it back. */
  function archive(ui: string, archived: boolean, undo: boolean) {
    const threadId = threadOf(ui)
    const entry = threadId ? projects.session(threadId) : undefined
    if (!threadId || !entry) return
    if (places.archived(entry.session) === archived) return
    shelve(
      threadId,
      archived
        ? { state: 'settled', settledAt: Date.now(), reason: 'manual' }
        : { state: 'active', keepActive: false },
      archived
        ? request('thread.settle', { threadId })
        : request('thread.unsettle', { threadId, ...(undo ? { undo } : {}) }),
      archived ? NOT_ARCHIVED : NOT_UNARCHIVED,
    )
  }

  /** Puts a chat away until a time, when the server brings it back; null: brings it back now. */
  function snooze(ui: string, until: number | null, undo: boolean) {
    const threadId = threadOf(ui)
    const entry = threadId ? projects.session(threadId) : undefined
    if (!threadId || !entry) return
    if ((snoozedUntil(entry.session) ?? null) === until) return
    shelve(
      threadId,
      until === null
        ? { state: 'active', keepActive: false }
        : { state: 'snoozed', snoozedAt: Date.now(), wakeAt: until },
      until === null
        ? request('thread.unsnooze', { threadId, ...(undo ? { undo } : {}) })
        : request('thread.snooze', { threadId, wakeAt: until }),
      until === null ? NOT_UNARCHIVED : NOT_SNOOZED,
    )
  }

  /** Shows a chat's new lifecycle at once; the server's own takes its place when it answers,
      and one it refused goes back, saying `refused`. */
  function shelve(
    threadId: string,
    lifecycle: ResultOf<'thread.settle'>['lifecycle'],
    asked: Promise<ResultOf<'thread.settle'>>,
    refused: string,
  ) {
    const turn = (shelving.get(threadId) ?? 0) + 1
    shelving.set(threadId, turn)
    projects.patch(threadId, { lifecycle })
    asked
      .then(({ lifecycle }) => {
        if (shelving.get(threadId) === turn) projects.patch(threadId, { lifecycle })
      })
      .catch(() => {
        if (shelving.get(threadId) !== turn) return
        projects.unpatch(threadId, 'lifecycle')
        emit({ type: 'engine.notice', text: refused })
        void projects.refresh()
      })
      .finally(() => {
        if (shelving.get(threadId) === turn) shelving.delete(threadId)
      })
  }

  let searchSeq = 0

  async function search(id: string, query: string) {
    const words = String(query).trim().slice(0, 200)
    if (words.length < 2) {
      emit({ type: 'chat.found', id, hits: [] })
      return
    }
    const seq = ++searchSeq
    let hits: ChatHit[] = []
    try {
      const collected = await collectSearchHits({
        query: words,
        fetchPage: (cursor) =>
          request('search.sessions', {
            query: words,
            limit: PAGE_MAX,
            ...(cursor ? { cursor } : {}),
          }),
        isCurrent: () => seq === searchSeq,
        skipThread: (threadId) => Boolean(local.kind(threadId)),
        toHit: (result) => {
          const text = result.snippet.map((part) => part.text).join('')
          const found = threads.get(result.threadId)?.mirror.find(text, result.turnId)
          return {
            chat: local.uiId(result.threadId),
            item: found?.id ?? '',
            who: found?.who ?? 'agent',
            text: text.replace(/\s+/g, ' ').trim(),
            turn: result.turnId,
            ...(result.resultId ? { result: result.resultId } : {}),
          }
        },
      })
      hits = collected.stale ? [] : collected.hits
    } catch {
      hits = []
    }
    emit({ type: 'chat.found', id, hits })
  }

  /** Command lists asked for, keyed by folder, agent, account and chat. */
  const commandsOf = new Map<string, { ask: CommandsAsk; provider: ProviderId }>()
  /** Startup asks parked until projects and roster are known; `empty`: answered with none so far, as
      no chat of its agent was there to ask. */
  const pendingCommands = new Map<string, { ask: CommandsAsk; empty?: boolean }>()
  const commandReads = new Map<string, number>()

  function replayPendingCommands() {
    if (!projects.known || !roster.known || pendingCommands.size === 0) return
    for (const [key, { ask, empty }] of [...pendingCommands]) {
      if (empty && commandTarget(ask).status !== 'ready') continue
      pendingCommands.delete(key)
      void commands(ask)
    }
  }

  const commandTarget = (ask: CommandsAsk) =>
    resolveCommandTarget(ask, {
      projectsKnown: projects.known,
      rosterKnown: roster.known,
      projects: projects.projects(),
      sessionByUiId: (chatId) => {
        const threadId = threadOf(chatId)
        return threadId ? projects.session(threadId)?.session : undefined
      },
      defaultSource: roster.defaults()?.source,
    })

  async function commands(ask: CommandsAsk) {
    const key = commandAskKey(ask)
    const echo = commandEcho(ask)
    const target = commandTarget(ask)
    if (target.status === 'pending') {
      pendingCommands.set(key, { ask })
      return
    }
    if (target.status === 'none' && target.provider) pendingCommands.set(key, { ask, empty: true })
    else pendingCommands.delete(key)
    let list: ChatCommand[] = []
    const seq = (commandReads.get(key) ?? 0) + 1
    commandReads.set(key, seq)
    if (target.status === 'ready') {
      commandsOf.set(key, { ask, provider: target.provider })
      try {
        const answer = await request('commands.list', {
          provider: target.provider,
          projectPath: ask.cwd,
          ...(target.threadId ? { threadId: target.threadId } : {}),
        })
        if (commandReads.get(key) !== seq) return
        list = answer.commands.map((one) => ({
          name: one.name,
          description: one.description,
          ...(one.argumentHint ? { hint: one.argumentHint } : {}),
          ...(one.source === 'custom' ? { own: true } : {}),
          ...(one.kind === 'skill' ? { skill: true as const } : {}),
          ...(one.aliases?.length ? { aliases: one.aliases } : {}),
        }))
      } catch {
        if (commandReads.get(key) !== seq) return
        // A server that has no such list, or an agent that can't say: none.
      }
    }
    emit({ type: 'chat.commands', ...echo, commands: list })
  }

  connection.on('commands.changed', ({ provider, projectPath }) => {
    for (const entry of commandsOf.values()) {
      if (entry.ask.cwd === projectPath && entry.provider === provider) void commands(entry.ask)
    }
  })

  function handle(message: ChatClientMessage) {
    switch (message.type) {
      case 'chat.watch':
        watching = true
        return tellList()
      case 'chat.open':
        return open(message.chat, message.ahead === true)
      case 'chat.older': {
        const chat = chats.get(message.chat)
        if (chat) askOlder(chat, message.all === true)
        return
      }
      case 'chat.close': {
        const chat = chats.get(message.chat)
        if (chat && settled(chat)) forget(chat)
        // Kept for what is only here, such as a message on its way.
        else if (chat && message.crashed) chat.left = true
        return
      }
      case 'chat.whole': {
        const chat = chats.get(message.chat)
        if (chat) void whole(chat, message.item, message.file)
        return
      }
      case 'chat.shown': {
        const chat = chats.get(message.chat)
        if (chat) looked(chat, message.shown)
        return
      }
      case 'chat.send':
        return send(message)
      case 'chat.fork':
        // Not there on the server: the copy the window listed goes again.
        return emit({
          type: 'chat.history',
          chat: message.to,
          items: [],
          info: blankInfo(DEFAULT_SETUP),
          missing: true,
        })
      case 'chat.prepare': {
        const threadId = threadOf(message.chat)
        // A server from before this has no such request; the chat then starts as it did.
        if (threadId) void request('thread.prepare', { threadId }).catch(() => undefined)
        return
      }
      case 'chat.stop':
        return stop(message.chat, message.keep)
      case 'chat.queued':
        return sendNow(message.chat, String(message.item))
      case 'chat.answer':
        return answer(message)
      case 'chat.questionWait':
        return questionWait(message)
      case 'chat.setup':
        return setup(message)
      case 'chat.dismiss':
        // The end-of-turn box: the server has none, so none is ever shown.
        return
      case 'chat.rename':
        return rename(message.chat, message.title)
      case 'chat.read':
        return read(message.chat, message.unread === true)
      case 'chat.delete':
        return void remove(message.chat, message.quiet === true)
      case 'chat.pin':
        return pin(message.chat, message.pinned === true)
      case 'chat.archive':
        return archive(message.chat, message.archived === true, message.undo === true)
      case 'chat.snooze': {
        const { until } = message
        if (until !== null && !Number.isSafeInteger(until)) return
        return snooze(message.chat, until, message.undo === true)
      }
      case 'chat.commands': {
        const ask: CommandsAsk = message
        return void commands({
          cwd: String(ask.cwd),
          ...(typeof ask.agent === 'string' && ask.agent ? { agent: ask.agent } : {}),
          ...(typeof ask.account === 'string' && ask.account ? { account: ask.account } : {}),
          ...(typeof ask.chat === 'string' && ask.chat ? { chat: ask.chat } : {}),
        })
      }
      case 'chat.search':
        return void search(String(message.id), message.query)
      case 'chat.image':
        return void readImage(request, threadOf(message.chat), message).then(emit)
      case 'chat.voice':
        return void readVoice(request, threadOf(message.chat), message).then(emit)
      case 'chat.unqueue':
        if (cancelLocalPending(String(message.id), message.chat, String(message.item))) return
        return waitList.handle(message)
      case 'chat.moveQueued': {
        const chat = chats.get(message.chat)
        const direction = message.direction === 'up' ? 'up' : 'down'
        if (chat && applyPendingOrder(chat, pending.move(chat.ui, String(message.item), direction)))
          return
        return waitList.handle(message)
      }
      case 'chat.steer':
        if (pending.hasPending(message.chat, String(message.item)))
          return sendNow(message.chat, String(message.item))
        return waitList.handle(message)
      case 'chat.checkpoints':
      case 'chat.changedSince':
      case 'chat.restore':
      case 'chat.undoRestore':
      case 'chat.undoTurn':
      case 'chat.putBackTurn':
        return points.handle(message)
      case 'chat.check':
      case 'chat.stopCheck':
        return checks.handle(message)
      case 'chat.setUntil':
      case 'chat.stopUntil':
        return until.handle(message)
      case 'chat.diff':
      case 'chat.reviewHunk':
      case 'chat.reviewFile':
      case 'chat.undoReview':
      case 'chat.seen':
      case 'chat.markSeen':
      case 'chat.since':
        return review.handle(message)
    }
  }

  function runSetup(setup: ChatSetup): RunSetup | undefined {
    const source = sourceFor(setup)
    const ref = source ? parseSourceId(source) : undefined
    if (!source || !ref) return undefined
    return {
      provider: ref.provider,
      ...(ref.agent ? { agent: ref.agent } : {}),
      ...(ref.connectionId ? { connectionId: ref.connectionId } : {}),
      ...(setup.account ? { accountId: setup.account } : {}),
      approval: MODES[setup.mode] ?? 'ask',
      ...choice(setup, source),
    }
  }

  function restoreStart({ summary, setup, why, where, from, account, named }: FailedStart) {
    const cwd = summary.cwd || summary.work || ''
    const chat = make(summary.id, undefined, cwd, setup)
    chat.mirror.patchInfo({ since: summary.created, ...(account ? { account } : {}) })
    chat.mirror.note(FAILED_START, why)
    fresh.set(summary.id, { summary, where: cwd ? where : undefined, from, account, named })
  }

  for (const failed of failedStarts.all()) {
    const { id } = failed.summary
    if (chats.has(id) || local.aliased(id)) failedStarts.forget(id)
    else restoreStart(failed)
  }

  // Restore new chats before opening a tab can report them missing.
  for (const { thread, chat, start, setup } of restoring.values()) {
    if (thread || local.aliased(chat) || !start || start.summary.kind || chats.has(chat)) continue
    const failed: FailedStart = {
      ...start,
      summary: { ...start.summary, state: 'failed' },
      setup,
      why: NOT_SENT_BEFORE_CLOSE,
    }
    restoreStart(failed)
    failedStarts.keep(failed)
  }

  if (projects.known && restoring.size > 0) queueMicrotask(reconcileOutbox)

  return {
    handle,
    threadOf,
    uiOf: local.uiId,
    runSetup,
    onThread(listener) {
      started.add(listener)
      return () => void started.delete(listener)
    },
    working(provider) {
      const now = Date.now()
      return projects
        .projects()
        .flatMap((project) => project.sessions)
        .filter((one) => one.provider === provider && atWork(one, lives.get(one.id), now)).length
    },
    onWork(listener) {
      workHeard.add(listener)
      return () => void workHeard.delete(listener)
    },
    serverSetup(setup) {
      const source = sourceFor(setup)
      const ref = source ? parseSourceId(source) : undefined
      if (!source || !ref) return undefined
      return {
        provider: ref.provider,
        ...(ref.agent ? { agent: ref.agent } : {}),
        ...(ref.connectionId ? { connectionId: ref.connectionId } : {}),
        ...(setup.account ? { accountId: setup.account } : {}),
        approval: MODES[setup.mode] ?? 'ask',
        ...choice(setup, source),
      }
    },
  }
}

/** A chat's setup as the server takes it (`thread.start`, `schedules.save`). */
export type ServerChatSetup = {
  provider: ProviderId
  agent?: string
  connectionId?: string
  accountId?: string
  approval: ApprovalMode
  model?: string
  effort?: string
  serviceTier?: string
}

/** The window's access level for the server's. */
export const chatModeOf = (approval: ApprovalMode): ChatMode => modeOf(approval)

/** The server's approval mode for a permission mode of the window. */
export const approvalOf = (mode: ChatMode): ApprovalMode => MODES[mode] ?? 'ask'

/**
 * What was picked for a question, as the server takes it: one string per pick. The window
 * joins several picks with ", ", so they're taken apart again by the options' own labels
 * (longest first, so a label that holds another's words isn't cut); what's left is one more.
 */
export function picks(said: string, labels: string[] = []): string[] {
  const found = new Set<string>()
  let rest = said
  for (const label of [...labels].sort((a, b) => b.length - a.length)) {
    if (!label || found.has(label)) continue
    const without = taken(rest, label)
    if (without === undefined) continue
    found.add(label)
    rest = without
  }
  const order = labels.filter((label) => found.has(label))
  const other = rest.trim()
  const all = other ? [...order, other] : order
  return all.length > 0 ? all : [said.trim()].filter(Boolean)
}

/** A list of picks joined with ", " without one of them, or undefined if it isn't in it. */
function taken(list: string, label: string): string | undefined {
  if (list === label) return ''
  if (list.startsWith(`${label}, `)) return list.slice(label.length + 2)
  if (list.endsWith(`, ${label}`)) return list.slice(0, -label.length - 2)
  const at = list.indexOf(`, ${label}, `)
  return at < 0 ? undefined : list.slice(0, at) + list.slice(at + label.length + 2)
}
