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
  ChatSetup,
  ChatSummary,
  ChatWaiting,
  ChatWhere,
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
import { startOptions } from '../git/branches'
import { sessionSourcePresentation } from '../lib/provider-presentation'
import { createCheckpoints } from './checkpoints'
import {
  foldSetupChanges,
  isQueuedMoveError,
  isTurnBusyMoveError,
  resolvePendingMoveMode,
  runnableModeFor,
  sourceHasModel,
  sourceSupportsMode,
  type AccountMove,
  type PendingMove,
} from './access'
import { createChecks } from './checks'
import { createEndings } from './endings'
import { createUntil } from './until'
import { marksOf, type ShownPart } from './items'
import { keptFailedStarts } from './failed-starts'
import {
  createPendingQueue,
  keptOutbox,
  NOT_SENT_BEFORE_CLOSE,
  NOT_SENT_BEFORE_CLOSE_MOVE,
  planOutboxRecovery,
  reconcileThreadEntries,
  type OutboxEntry,
  type PendingItem,
} from './outbox'
import { fenced } from './fenced'
import { createLocal, LOCAL_KEYS } from './local'
import { blankInfo, ChatMirror, type Entry, type ProviderNotice } from './mirror'
import { createQueue } from './queue'
import { createReview } from './review'
import type { PlacesService } from './places'
import { commandHoldsUntil } from '../shell/background'
import {
  answered,
  atRest,
  renewed,
  saysState,
  sending,
  stopping,
  summaryOf,
  touchesActivity,
  track,
  type Live,
} from './summary'
import { commandAskKey, commandEcho, resolveCommandTarget, type CommandsAsk } from './commands-ask'
import { collectSearchHits } from './search-hits'
import { createWaiting } from './waiting'
import {
  ACCOUNT_LATER,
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
  NOT_READ,
  notRead,
  notSent,
  notStopped,
  SECRET_ANSWER,
  tooBig,
  switchedTo,
  switchingTo,
} from './words'

/** What happens in a chat goes to the window together, this often (the host's `FLUSH_MS`). */
export const FLUSH_MS = 24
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
/** What the server turned down about a chat, said in the sidebar's foot (`engine.notice`). */
export const NOT_PINNED = 'Couldn’t pin that chat.'
export const NOT_UNPINNED = 'Couldn’t unpin that chat.'
export const NOT_ARCHIVED = 'Couldn’t archive that chat.'
export const NOT_UNARCHIVED = 'Couldn’t bring that chat back.'
export const DISK_FULL = 'Your disk is full. Chats can’t be saved until there is space again.'
export const NOT_DELETED = 'Couldn’t delete that chat.'
export const NOT_DELETED_WORK =
  'That chat wasn’t deleted: its own checkout has changes that aren’t committed.'
export const NOT_DELETED_UNCHECKED =
  'That chat wasn’t deleted: its own checkout couldn’t be checked for changes that aren’t committed.'

/** Without the places service (a test): only a chat you put away is put away. */
const ARCHIVED_BY_YOU: Pick<PlacesService, 'archived' | 'subscribe'> = {
  archived: (session) =>
    session.lifecycle?.state === 'settled' && session.lifecycle.reason === 'manual',
  subscribe: () => () => {},
}

/** A waiting message that left the server's list becomes an item about now, or was taken back. */
const LEFT_QUEUE_MS = 1500

/** A message the server took without queueing it has its turn by now, and one it queued while no
    turn runs and no Stop holds the queue gets it next. The chat counts as working until that
    turn starts; this often the server is asked whether it still comes (`starts`). */
export const STARTED_MS = 10_000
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
  /** Monotonic id and count for in-flight `thread.setApproval` requests. */
  approvalSeq: number
  approvalPending: number
  /** Serialized permission changes, independent of `chain` so they are never blocked behind a move. */
  approvalChain: Promise<void>
  /** Another source picked for it: it moves there with the next message. */
  move: PendingMove | undefined
  /** The move currently being awaited/executed inside `moveIfAsked`. */
  movingMove: PendingMove | undefined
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
  /** The number of the newest message a Stop was pressed for before the server had the chat, or
      while it was on its way with no turn running: the Stop goes right behind the message. One
      written after it isn't stopped. */
  stopTo: number
  /** The server was asked to take a message and hasn't answered yet. */
  asking: boolean
  /** That Stop, once the server was asked for it: done when it answered. */
  stopAsked?: Promise<void> | undefined
  /** How many messages to it are on their way: sent from the window, not yet answered by the
      server. */
  onTheWay: number
  /** A waiting message was asked to go now, and the server hasn't answered yet. */
  picking?: boolean
  /** Setup changes made before the server had the chat, or while its log was being read. */
  later: Partial<ChatSetup>[]
  /** Messages whose sending may or may not have reached the server. */
  unsure: Map<string, ChatPart[]>
  /** Those of them that were handed back to the box, by their id: the server may still have
      been starting the chat's agent for one, which then comes after all. */
  returned: Set<string>
  /** A turn runs outside TasteCode: it can't be stopped from here. */
  elsewhere: boolean
  /** Messages that wait for the turn under way to end before the chat moves (moveIfAsked). */
  atRest: Array<() => void>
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
  pendingMove?: PendingMove | undefined
}

export function createChatService(deps: {
  connection: Connection
  projects: ProjectsStore
  roster: RosterStore
  emit: Emit
  kept: Kept
  /** Which chats are put away (places.ts). */
  places?: Pick<PlacesService, 'archived' | 'subscribe'>
  /** A turn of an open chat failed: its source and account, for the agents to read the sign-in
      again (a signed-out agent's turn fails, and the chat then offers the way to sign in). */
  onTurnFailed?: (source: SourceId, account: string | undefined) => void
}): {
  handle(message: ChatClientMessage): void
  /** The server's id for a chat the window names, once the server has it. */
  threadOf(ui: string): string | undefined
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
} {
  const { connection, projects, roster, emit } = deps
  const places = deps.places ?? ARCHIVED_BY_YOU
  const local = createLocal(deps.kept)
  const failedStarts = keptFailedStarts(deps.kept)
  const outbox = keptOutbox(deps.kept)
  const pending = createPendingQueue<PendingSendData>()
  /** Leftover outbox entries from a previous window run, reconciled once the list is known. */
  const restoring = new Map<string, OutboxEntry>(outbox.all().map((entry) => [entry.id, entry]))
  /** Threads currently reconciling leftover outbox entries against server history and queue. */
  const reconciling = new Set<string>()
  const request = connection.request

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
  const fresh = new Map<string, { summary: ChatSummary; thread?: string }>()
  /** Lifecycle changes of ours under way, by chat: an answer that comes after a newer one
      is left alone. */
  const shelving = new Map<string, number>()
  /** New chats that carry on an earlier one: the earlier one's window id, by the new one's. */
  const continuing = new Map<string, string>()
  /** New chats the window names an account for (`chat.send`'s `account`), by the window's id. */
  const asAccount = new Map<string, string>()
  /** Chats started without an account named: the server picked one, which its list says. */
  const accountOwed = new Map<string, Open>()
  /** Who is told when a chat the window started gets the server's id. */
  const started = new Set<(ui: string, thread: string) => void>()
  /** Chats asked for before the list was known. */
  const wanted = new Set<string>()
  /** Where new chats start (a private checkout), by the window's id, until they're made. */
  const where = new Map<string, ChatWhere>()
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
    for (const project of projects.projects())
      for (const session of project.sessions) {
        listed.add(session.id)
        if (!helpersRead.has(session.id)) {
          // At rest with nothing going on, a chat has no helper that could wait.
          if (session.running || session.background?.agents) readHelpers(session.id)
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
    let gone = false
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
        const ended = kind ? undefined : endings.of(session.id)
        const liveUpdated = activityAt.get(session.id)
        list.push(
          summaryOf(project, session, {
            id: local.uiId(session.id),
            live: lives.get(session.id),
            unread: local.unread(session.id),
            kind,
            archived: places.archived(session),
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

  /** Tells the window the list, once for however many changes came together. */
  function tellList() {
    if (!watching || !projects.known || listOwed) return
    listOwed = true
    queueMicrotask(() => {
      listOwed = false
      emit({ type: 'chat.list', chats: summaries() })
    })
  }

  /** A message of yours on its way to a chat's thread, or no longer: the list says so. */
  function working(threadId: string, on: boolean) {
    if (sending(lives, threadId, on)) tellList()
  }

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
    for (const chat of threads.values())
      reconcileFromSession(chat, projects.session(chat.thread!), { fetchSettings: true })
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
      // No agent's questions can be turned off per chat on the server.
      questions: false,
      ...(images === undefined ? {} : { images }),
    }
  }

  const sameCan = (a: ChatCan, b: ChatCan) =>
    Object.keys(a).length === Object.keys(b).length &&
    (Object.keys(b) as (keyof ChatCan)[]).every((key) => a[key] === b[key])

  function setupOf(chat: Open, entry: SessionEntry | undefined): ChatSetup {
    const before = chat.mirror.info.setup
    const confirmedMode = chat.settings.approval
      ? modeOf(chat.settings.approval)
      : chat.confirmedMode
    const activeMove = chat.move ?? chat.movingMove
    const base: ChatSetup = {
      agent: chat.source,
      model: chat.settings.model ?? entry?.session.model ?? '',
      effort: chat.settings.effort ?? '',
      ...(chat.settings.serviceTier ? { tier: chat.settings.serviceTier } : {}),
      mode: chat.targetMode ?? confirmedMode,
      // Plan mode is the window's and the chat's turns' (ChatMirror), not a server setting.
      ...(before.plan ? { plan: true } : {}),
      ...(before.questions === false ? { questions: false } : {}),
    }
    if (!activeMove) return base
    return {
      ...base,
      agent: activeMove.agent,
      model: activeMove.model,
      effort: activeMove.effort,
      ...(activeMove.tier ? { tier: activeMove.tier } : {}),
      ...(activeMove.mode ? { mode: activeMove.mode } : {}),
    }
  }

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
    if (chat.move?.agent === nextSource) chat.move = undefined
    const nextModel =
      hintModel ??
      (sourceHasModel(sourceOf(nextSource), chat.settings.model) ? chat.settings.model : undefined)
    chat.settings = {
      ...(chat.settings.approval ? { approval: chat.settings.approval } : {}),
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
          chat.settings = settings
          if (settings.approval) chat.confirmedMode = modeOf(settings.approval)
          chat.mirror.patchInfo({ setup: setupOf(chat, projects.session(threadId)) })
          schedule(chat)
        })
        .catch(() => undefined)
    }
  }

  /** Checks a session entry from the server's list against an open chat's source and account. */
  function reconcileFromSession(
    chat: Open,
    entry: SessionEntry | undefined,
    options?: { fetchSettings?: boolean; fromSettle?: boolean },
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
    const shouldReconcileSource =
      listedSource !== chat.source &&
      (sourceChangedInList || (options?.fromSettle === true && !chat.movedLocally))
    if (shouldReconcileSource) {
      applyRemoteSourceChange(
        chat,
        listedSource,
        listedAccount,
        entry.session.model,
        entry,
        options?.fetchSettings !== false,
      )
      return
    }
    if (
      listedAccount !== chat.mirror.info.account &&
      (accountChangedInList || (options?.fromSettle === true && !chat.movedLocally))
    ) {
      chat.mirror.patchInfo({ account: listedAccount })
      schedule(chat)
    }
  }

  /** A "moved to another agent" line names the agent and the model as the model menu does:
      the agent's listed name and the model's display name, never their ids (the owner read
      "Switched to Claude Code · fable"). Until the agents' list has come, the agent's proper
      name and the model's id; `renameNotices` words the line again when the list comes. */
  function noticeText(notice: ProviderNotice): string {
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
      approvalChain: Promise.resolve(),
      move: undefined,
      movingMove: undefined,
      account: undefined,
      accountMove: undefined,
      chain: Promise.resolve(),
      serverQueueCount: 0,
      written: 0,
      stopTo: 0,
      asking: false,
      onTheWay: 0,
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

  function sendHistory(chat: Open) {
    clearTimeout(chat.timer)
    chat.timer = undefined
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
    clearTimeout(chat.timer)
    chat.timer = undefined
    // Not shown yet: what's queued goes with the history when it does.
    if (!chat.sent || chat.loading) return
    const { events, reset } = chat.mirror.drain()
    if (reset) sendHistory(chat)
    else if (events.length > 0) emit({ type: 'chat.events', chat: chat.ui, events })
    // A long output and a think are told in steps (mirror.ts): the rest follows, also when
    // nothing more comes.
    if (chat.mirror.pending) schedule(chat)
  }

  const schedule = (chat: Open) => {
    chat.timer ??= setTimeout(() => flush(chat), FLUSH_MS)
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
        schedule(chat)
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
    let changed = track(lives, threadId, event, eventAt)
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
    if (event.type === 'turn.started') settleLater(chat, waitList.began(chat))
    if (event.type === 'thread.error') settleLater(chat, waitList.away(chat))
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
      if (event.type === 'turn.completed' || event.type === 'thread.error') {
        chat.elsewhere = false
        rested(chat)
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
    return heard && (!read || heard.heard > read.heard) ? heard : read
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
    if (chat.onTheWay === 0 && !chat.picking && waitList.rests(chat)) working(threadId, false)
  })

  connection.on('thread.settings', ({ threadId, settings }) => {
    const chat = threads.get(threadId)
    if (!chat) return
    const heard = ++heardSettings
    if (chat.loading) {
      chat.settingsWhileRead = { settings, heard }
      return
    }
    chat.settings = settings
    if (settings.approval) chat.confirmedMode = modeOf(settings.approval)
    chat.mirror.patchInfo({ setup: setupOf(chat, projects.session(threadId)) })
    schedule(chat)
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
    // So may what waits: it is read again with the list.
    waiting.clear()
    helpersRead.clear()
    readForStatus.clear()
    for (const run of reading.values()) run.stale = true
    readWaitingAll()
    // At rest in the list from before the line went says nothing: the next one is asked.
    for (const [id, read] of helpersRead) if (read === null) helpersRead.delete(id)
    for (const chat of chats.values()) if (chat.thread) void recover(chat)
    reconcileOutbox()
  })

  /**
   * Reconciles leftover outbox submissions from a previous window run against server history and
   * queue (S024 / S026). Never auto-sends, never duplicates server-owned turns, and never routes
   * orphaned entries to a different chat.
   */
  function reconcileOutbox() {
    if (!projects.known || restoring.size === 0) return
    const plan = planOutboxRecovery([...restoring.values()], {
      threadOf,
      hasSession: (threadId) => projects.session(threadId) !== undefined,
    })
    for (const entry of plan.orphans) {
      restoring.delete(entry.id)
      outbox.forget(entry.id)
    }
    for (const group of plan.unstarted) {
      const kind = group.start.summary.kind
      for (const entry of group.entries) {
        restoring.delete(entry.id)
        outbox.forget(entry.id)
        emit({
          type: 'chat.draft',
          chat: entry.chat,
          parts: entry.parts,
          why: NOT_SENT_BEFORE_CLOSE,
          ...(kind ? { gone: true, kind } : {}),
        })
      }
    }
    if (connection.state !== 'open') return
    for (const group of plan.reconcile) {
      if (reconciling.has(group.thread)) continue
      reconciling.add(group.thread)
      void Promise.all([
        request('thread.history', {
          threadId: group.thread,
          peek: true,
          page: { turnLimit: NEWEST_TURNS },
        }),
        request('thread.queue', { threadId: group.thread }),
      ])
        .then(([history, queue]) => {
          const still = group.entries.filter((entry) => restoring.has(entry.id))
          const { owned, missing } = reconcileThreadEntries(still, history.events, queue.items)
          for (const entry of owned) {
            restoring.delete(entry.id)
            outbox.forget(entry.id)
          }
          for (const entry of missing) {
            restoring.delete(entry.id)
            outbox.forget(entry.id)
            const reason = entry.move ? NOT_SENT_BEFORE_CLOSE_MOVE : NOT_SENT_BEFORE_CLOSE
            if (entry.asked) {
              const openChat = chats.get(entry.chat) ?? threads.get(group.thread)
              if (openChat) openChat.returned.add(entry.id)
            }
            emit({
              type: 'chat.draft',
              chat: entry.chat,
              parts: entry.parts,
              why: reason,
              ...(entry.asked ? { item: entry.id } : {}),
            })
          }
        })
        .catch(() => {
          // Transient error or offline: keep in restoring & outbox and retry on next resync.
        })
        .finally(() => {
          reconciling.delete(group.thread)
        })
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
  function starts(chat: Open, threadId: string) {
    clearTimeout(chat.due)
    const waits = () => lives.get(threadId)?.starting === true
    chat.due = setTimeout(async () => {
      if (!waits()) return
      const comes = await turnComes(threadId)
      if (!waits()) return
      // One sent or picked meanwhile is on its way itself.
      if (comes || chat.onTheWay > 0 || chat.picking) return starts(chat, threadId)
      working(threadId, false)
      nothingStarts(chat, waitList.away(chat))
    }, STARTED_MS)
  }

  /** No turn comes for what left the server's list: its rows go. */
  function nothingStarts(chat: Open, left: readonly string[]) {
    dropLeft(chat, left)
    waitList.nothingStarts(chat)
    rested(chat)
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
    if (stillWaiting(chat, left).length === 0) return
    const threadId = chat.thread
    if (!threadId || chat.mirror.running) return dropLeft(chat, left)
    // Something sent from here is being started: `starts` says what becomes of it.
    if (lives.get(threadId)?.starting === true) return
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
  function settle(
    chat: Open,
    history: Pick<ResultOf<'thread.history'>, 'running' | 'runningElsewhere' | 'approval'>,
    fetchSettingsOnMove = false,
  ) {
    const entry = chat.thread ? projects.session(chat.thread) : undefined
    reconcileFromSession(chat, entry, { fetchSettings: fetchSettingsOnMove, fromSettle: true })
    if (history.approval && !chat.settings.approval)
      chat.settings = { ...chat.settings, approval: history.approval }
    if (chat.settings.approval) chat.confirmedMode = modeOf(chat.settings.approval)
    chat.elsewhere = !history.running && history.runningElsewhere === true
    const under = history.running || chat.elsewhere
    // The log can end mid-turn with nothing under way (the app was closed on it).
    if (!under && chat.mirror.running) chat.mirror.stopped()
    const info: Partial<ChatInfo> = {
      setup: setupOf(chat, entry),
      can: canOf(sourceOf(chat.source), chat.elsewhere),
      older: chat.older !== null,
    }
    if (!chat.movedLocally) {
      if (entry?.session.accountId) info.account = entry.session.accountId
      else info.account = 'default'
    }
    if (under && !chat.mirror.info.since) info.since = Date.now()
    chat.mirror.patchInfo(info)
    void until.read(chat)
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
    try {
      const [history, askedSettings, asked] = await Promise.all([
        request('thread.history', {
          threadId,
          ...unseen(chat),
          page: { turnLimit: NEWEST_TURNS },
        }),
        request('thread.settings', { threadId }).then(heardSetting, () => undefined),
        request('thread.queue', { threadId }).then(heardQueue, () => undefined),
      ])
      const queue = newestQueue(chat, asked)
      // Read anew: what was here (a reload after a reconnect) is replaced.
      const mirror = new ChatMirror({
        cwd: chat.folder,
        setup: chat.mirror.info.setup,
        noticeText,
      })
      // Plan mode switched off (or on) in this window since the last turn stays as picked:
      // the newest turn's plan doesn't turn it back on (the tester saw the chip go back to
      // Plan after a switch to Full access in a plan turn).
      if (chat.mirror.planWasChosen) mirror.keepPlanChoice()
      mirror.replay(history.events, history.page?.opening)
      if (history.page) mirror.cursor = Math.max(mirror.cursor ?? 0, history.page.snapshotSeq)
      const olderCursor = await readBack(chat, mirror, history.page?.olderCursor ?? null)
      // What happened while the log was read: only what's after it counts.
      mirror.replay(chat.buffer)
      chat.buffer = []
      // Your messages still on their way stay where they were shown, and those that wait on
      // the server too when it didn't say its queue just now.
      for (const said of chat.mirror.unsaid(!queue))
        if (!mirror.has(said.id)) mirror.addUser(said.id, said.parts, said.at, said.queued === true)
      chat.mirror = mirror
      chat.unread = undefined
      chat.settings = newestSettings(chat, askedSettings)
      chat.older = olderCursor
      settle(chat, history, false)
      if (queue) {
        chat.serverQueueCount = queue.items.length
        chat.mirror.setQueue(queue.items)
      }
      confirm(
        chat,
        queue?.items.map((item) => item.id),
      )
      chat.loading = false
      // Apply setup picks made while the log was loading against the real server settings.
      const pending = chat.later.splice(0)
      for (const change of pending) applySetup(chat, change, { flush: false, fromLoad: true })
      sendHistory(chat)
      if (queue) waitList.tell(chat, queue.items, queue.canSteer, queue.held)
      rested(chat)
      if (chat.stale) behind(chat)
      if (chat.wantAll) askOlder(chat, true)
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
      const [tail, asked] = await Promise.all([
        request('thread.history', { threadId, ...unseen(chat), afterSeq: cursor }),
        request('thread.queue', { threadId }).then(heardQueue, () => undefined),
      ])
      const queue = newestQueue(chat, asked)
      const pushedSettings = takeSettingsWhileRead(chat)
      chat.loading = false
      // The server found the conversation changed under it: what's here is no longer it.
      if (tail.reset) return load(chat)
      if (pushedSettings) {
        chat.settings = pushedSettings.settings
        if (pushedSettings.settings.approval)
          chat.confirmedMode = modeOf(pushedSettings.settings.approval)
      }
      for (const { seq, event } of tail.events) chat.mirror.apply(event, seq)
      for (const { seq, event } of chat.buffer.splice(0)) chat.mirror.apply(event, seq)
      settle(chat, tail, true)
      if (queue) {
        chat.serverQueueCount = queue.items.length
        queued(chat, queue.items)
      }
      confirm(
        chat,
        queue?.items.map((item) => item.id),
      )
      const pending = chat.later.splice(0)
      for (const change of pending) applySetup(chat, change, { flush: false, fromLoad: true })
      flush(chat)
      if (queue) waitList.tell(chat, queue.items, queue.canSteer, queue.held)
      rested(chat)
      if (chat.stale) behind(chat)
      if (chat.wantAll) askOlder(chat, true)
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
  function confirm(chat: Open, waiting: string[] | undefined) {
    arrived(chat, waiting)
    for (const [id, parts] of chat.unsure) {
      const there = chat.mirror.confirmed(id) || waiting?.includes(id)
      // The connection went again before the queue was read: the next read says.
      if (!there && !waiting && connection.state !== 'open') continue
      chat.unsure.delete(id)
      outbox.forget(id)
      if (there) continue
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
    !chat.mirror.planWasChosen &&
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
    clearTimeout(chat.timer)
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
    parts
      .map((part) => ('text' in part ? part.text : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, TITLE_MAX) || NEW_CHAT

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
      deleted meanwhile, which goes from the server too should it have been made there. */
  async function start(
    chat: Open,
    setup: ChatSetup,
    parts: ChatPart[],
  ): Promise<{ threadId: string; setup: ChatSetup } | undefined> {
    const initialMerged = foldSetupChanges(setup, chat.later, sourceOf)
    const initialSource = sourceFor(initialMerged)
    if (!initialSource || !parseSourceId(initialSource))
      throw new Error('No agent is set up to run this chat.')
    chat.source = initialSource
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
    if (chat.removed) {
      if (chat.cwd === '') void request('projects.remove', { path: workspacePath }).catch(() => {})
      return undefined
    }
    const appliedCount = chat.later.length
    let pickedAccount: string | undefined
    for (const change of chat.later) {
      if (change.account) pickedAccount = change.account
    }
    const merged = foldSetupChanges(setup, chat.later, sourceOf)
    const source = sourceFor(merged)
    const ref = source ? parseSourceId(source) : undefined
    if (!source || !ref) throw new Error('No agent is set up to run this chat.')
    chat.source = source
    // Carrying on an earlier chat: the server gives the new one its conversation.
    const earlier = continuing.has(chat.ui) ? threadOf(continuing.get(chat.ui)!) : undefined
    // The account named on chat.send (ChatSendExtras) or picked on the chat box (ChatSetup).
    const account = pickedAccount || asAccount.get(chat.ui) || merged.account
    const approval = MODES[merged.mode] ?? 'ask'
    const chosen = choice(merged, source)
    const { threadId, earlierChanges } = await request('thread.start', {
      provider: ref.provider,
      ...(ref.agent ? { agent: ref.agent } : {}),
      ...(ref.connectionId ? { connectionId: ref.connectionId } : {}),
      ...(account ? { accountId: account } : {}),
      workspacePath,
      approval,
      ...chosen,
      ...startOptions(where.get(chat.ui)),
      ...(earlier ? { continueFrom: earlier } : {}),
    })
    // Consume start options only after thread.start succeeds so failed starts keep them (incl. Ask / S032 / S034).
    chat.later.splice(0, appliedCount)
    continuing.delete(chat.ui)
    asAccount.delete(chat.ui)
    where.delete(chat.ui)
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
        `The earlier chat's uncommitted changes are still in ${earlierChanges.keptIn}. They could not be copied here.`,
      )
    }
    threads.set(threadId, chat)
    chat.lastListedSource = source
    chat.confirmedMode = modeOf(approval)
    chat.settings = { approval, ...chosen }
    local.alias(chat.ui, threadId)
    outbox.attachThread(chat.ui, threadId)
    for (const listener of started) listener(chat.ui, threadId)
    const row = fresh.get(chat.ui)
    failedStarts.forget(chat.ui)
    if (row) {
      row.thread = threadId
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
    const duringStart = chat.later.splice(0)
    for (const pending of duringStart) applySetup(chat, pending)
    // Named from its first words at once, then by the server's small model if it has one.
    const title = titleOf(parts)
    const prompt = parts
      .map((part) => ('text' in part ? part.text : ''))
      .join(' ')
      .trim()
    void request('thread.rename', { threadId, title })
      .then(() =>
        prompt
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

  /** Waits for `rested(chat)` or a short fallback tick during a server dequeue-to-turn-start gap. */
  function waitForRestOrTick(chat: Open, ms: number): Promise<void> {
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(finish, ms)
      chat.atRest.push(finish)
    })
  }

  /** Rechecks server session state after a lost `thread.changeProvider` reply. */
  async function reconcileAfterUncertainMove(chat: Open, threadId: string): Promise<void> {
    if (connection.state !== 'open') return
    await projects.refresh()
    if (threads.get(threadId) !== chat) return
    reconcileFromSession(chat, projects.session(threadId), { fetchSettings: true })
    flush(chat)
  }

  /** Moves a chat to the source picked for it, or to another account of its agent, before
      its next message goes. A move to another source starts on that source's own account. */
  async function moveIfAsked(
    chat: Open,
    threadId: string,
    setup: ChatSetup,
    row?: string,
    pendingItem?: PendingItem<PendingSendData>,
  ): Promise<'aborted' | void> {
    // A message sent while an earlier one moves the chat goes after it, to where it moved.
    while (chat.moving) await chat.moving.catch(() => undefined)
    if (pendingItem?.cancelled || pendingItem?.yielded) return 'aborted'
    if (chat.move && chat.move.agent === chat.source) chat.move = undefined
    const pendingMove = chat.move && chat.move.agent !== chat.source ? chat.move : undefined
    const account = pendingMove ? undefined : chat.account
    chat.account = undefined
    if (!pendingMove && !account) return
    chat.move = undefined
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
          ...(pendingMove.tier !== undefined
            ? { tier: pendingMove.tier }
            : setup.tier !== undefined
              ? { tier: setup.tier }
              : {}),
        }
      : undefined
    const moveSetup = (): ChatSetup =>
      activeMove
        ? {
            ...setup,
            agent: to,
            model: activeMove.model,
            effort: activeMove.effort,
            ...(activeMove.tier ? { tier: activeMove.tier } : {}),
            mode:
              activeMove.mode ??
              runnableModeFor(sourceOf(to), chat.targetMode ?? chat.confirmedMode),
          }
        : {
            ...setup,
            agent: to,
            mode: chat.targetMode ?? chat.confirmedMode,
          }
    // A move to another agent says so at once, above the message it is for: starting the next
    // agent can take seconds, and a turn under way longer. The server's "Switched to" line
    // takes its place.
    const sign = pendingMove ? `move:${row ?? crypto.randomUUID()}` : undefined
    if (pendingItem) pendingItem.moveSign = sign
    const targetWhere = whereOf({
      provider: ref.provider,
      agent: ref.agent,
      model: choice(moveSetup(), to).model,
    })
    const show = (afterTurn: boolean) => {
      if (!sign) return
      chat.mirror.startMove(sign, switchingTo(targetWhere, afterTurn), row)
      schedule(chat)
    }
    const isBusy = () => chat.mirror.running || draining(chat)
    chat.movingMove = activeMove
    let uncertain = false
    let aborted = false
    const move = (async () => {
      let effectiveMode: ChatMode = moveSetup().mode
      let chosen = choice(moveSetup(), to)
      let gapRetries = 0
      const abortIfNeeded = () => {
        if (!pendingItem) return false
        pendingItem.wake = undefined
        if (!pendingItem.cancelled && !pendingItem.yielded) return false
        aborted = true
        if (pendingItem.yielded && activeMove) pendingItem.data.pendingMove = activeMove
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
            !pendingItem?.cancelled &&
            !pendingItem?.yielded
          ) {
            await new Promise<void>((resolve) => {
              const wake = () => {
                const at = chat.atRest.indexOf(wake)
                if (at >= 0) chat.atRest.splice(at, 1)
                if (pendingItem && pendingItem.wake === wake) pendingItem.wake = undefined
                resolve()
              }
              chat.atRest.push(wake)
              if (pendingItem) pendingItem.wake = wake
            })
          }
          if (abortIfNeeded()) return
          if (chats.get(chat.ui) !== chat) return
        }
        // Apply any explicit approval change before sending changeProvider.
        await chat.approvalChain
        if (abortIfNeeded()) return
        show(false)
        const currentSetup = moveSetup()
        effectiveMode = currentSetup.mode
        chosen = choice(currentSetup, to)
        try {
          await request('thread.changeProvider', {
            threadId,
            provider: ref.provider,
            ...(ref.agent ? { agent: ref.agent } : {}),
            ...(account ? { accountId: account } : {}),
            approval: MODES[effectiveMode] ?? 'ask',
            ...chosen,
          })
          break
        } catch (error) {
          if (isIndeterminate(error)) {
            uncertain = true
            if (sign) chat.mirror.endMove(sign)
            throw error
          }
          if (pendingMove && (isTurnBusyMoveError(error) || isQueuedMoveError(error))) {
            // Never wait forever on a held queue: the user must send or remove it first.
            if (waitList.rests(chat)) {
              if (sign) chat.mirror.endMove(sign)
              throw error
            }
            if (isBusy()) continue
            const serverQueue = await request('thread.queue', { threadId }).catch(() => undefined)
            if (serverQueue) {
              chat.serverQueueCount = serverQueue.items.length
              waitList.tell(chat, serverQueue.items, serverQueue.canSteer, serverQueue.held)
              if (waitList.rests(chat)) {
                if (sign) chat.mirror.endMove(sign)
                throw error
              }
              if (isBusy()) continue
            }
            const serverRunning = await turnComes(threadId)
            if (serverRunning && gapRetries < 5 && chats.get(chat.ui) === chat) {
              gapRetries++
              show(true)
              await waitForRestOrTick(chat, 100)
              if (abortIfNeeded()) return
              continue
            }
          }
          // Not moved: the message's own note says why.
          if (sign) chat.mirror.endMove(sign)
          throw error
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
      chat.movedLocally = true
      if (chat.move?.agent === to) chat.move = undefined
      chat.movingMove = undefined
      chat.confirmedMode = effectiveMode
      chat.settings = {
        approval: MODES[effectiveMode] ?? 'ask',
        ...chosen,
      }
      const nextAccount =
        account ?? (pendingMove ? (roster.activeAccount(ref.provider) ?? 'default') : undefined)
      chat.mirror.patchInfo({
        setup: setupOf(chat, projects.session(threadId)),
        can: canOf(sourceOf(to), chat.elsewhere),
        ...(nextAccount ? { account: nextAccount } : {}),
      })
      void projects.refresh()
    })()
    chat.moving = move
    try {
      await move
    } finally {
      if (chat.moving === move) {
        chat.moving = undefined
        chat.movingMove = undefined
      }
      if (uncertain) void reconcileAfterUncertainMove(chat, threadId)
    }
    if (aborted) return 'aborted'
  }

  /** The turn under way ended (or the chat is gone): what waited for it to move the chat goes. */
  function rested(chat: Open, gone = false) {
    if (chat.atRest.length === 0 || (!gone && (chat.mirror.running || draining(chat)))) return
    for (const go of chat.atRest.splice(0)) go()
  }

  function pump(chat: Open) {
    if (chat.pumping) return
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

  async function deliver(chat: Open, item: PendingItem<PendingSendData>) {
    const { id } = item
    const { parts, setup, number, steer, ahead, waitAccount } = item.data
    let started: string | undefined = chat.thread
    let owed = true
    // Whether the server was asked to take it: before that (its pictures, a move) a lost
    // connection leaves it certainly not sent.
    let asked = false
    if (item.cancelled || (chat.removed && !chat.thread)) {
      pending.finish(chat.ui, id)
      return
    }
    let sendSetup = setup
    try {
      let threadId = chat.thread
      if (!threadId) {
        const begun = await start(chat, setup, parts)
        if (!begun) {
          pending.finish(chat.ui, id)
          waitList.refreshLocal(chat)
          return
        }
        threadId = begun.threadId
        sendSetup = begun.setup
      }
      if (item.cancelled) {
        pending.finish(chat.ui, id)
        waitList.refreshLocal(chat)
        return
      }
      // A new chat counted as working from its own row; from here its thread does. A later
      // message waited for the one before it, whose end put the chat at rest.
      if (chat.written > chat.stopTo) working(threadId, true)
      // Stopped while it was being made, or waited: at rest, and its turn stopped as it starts.
      else if (stopping(lives, threadId, true)) tellList()
      started = threadId
      // An account move requested right before this message was refused: never send on the old account.
      if (waitAccount?.failed !== undefined) {
        owed = false
        chat.onTheWay--
        outbox.forget(id)
        pending.finish(chat.ui, id)
        waitList.refreshLocal(chat)
        if (chat.onTheWay === 0) restsUnlessStarting(chat, threadId)
        if (number >= chat.stopTo && stopping(lives, threadId, false)) tellList()
        if (chat.removed) return
        const said = notSent(why(waitAccount.failed))
        chat.mirror.removeItem(id)
        flush(chat)
        emit({ type: 'chat.draft', chat: chat.ui, parts, why: said })
        return
      }
      // Pending setup choices made while the chat's log loaded apply before any send.
      if (chat.loading && chat.reading && chat.later.length > 0) {
        await chat.reading.catch(() => undefined)
        if (chat.later.length > 0 && !chat.loading) {
          const remaining = chat.later.splice(0)
          for (const pendingChange of remaining) applySetup(chat, pendingChange)
        }
      }
      await chat.approvalChain
      if (item.cancelled) {
        pending.finish(chat.ui, id)
        waitList.refreshLocal(chat)
        return
      }
      // The interface's own two agents (before its pickers knew the server's): its setup
      // says nothing about a chat that runs on something else.
      const says =
        !isLegacySource(sendSetup.agent) || parseSourceId(sendSetup.agent)?.provider === chat.source
      if (says) {
        if (!chat.move && item.data.pendingMove && item.data.pendingMove.agent !== chat.source) {
          chat.move = { ...item.data.pendingMove }
        }
        const moved = await moveIfAsked(chat, threadId, sendSetup, id, item)
        if (item.yielded) {
          pending.yieldActive(chat.ui, id)
          return
        }
        if (item.cancelled || moved === 'aborted') {
          pending.finish(chat.ui, id)
          waitList.refreshLocal(chat)
          return
        }
      }
      await chat.approvalChain
      const { text, attachments } = await outgoing(chat, parts)
      if (item.cancelled) {
        pending.finish(chat.ui, id)
        waitList.refreshLocal(chat)
        return
      }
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
        // Stopped too, the next one keeps the chat at rest.
        if (number === chat.stopTo && stopping(lives, threadId, false)) tellList()
      }
      schedule(chat)
    } catch (error) {
      pending.finish(chat.ui, id)
      waitList.refreshLocal(chat)
      if (owed && !item.cancelled) {
        chat.asking = false
        chat.onTheWay--
        // Not sent (or not known to be): nothing starts for it, and a Stop pressed for it has
        // nothing to stop. One written behind it is on its way still.
        if (started) {
          if (chat.onTheWay === 0) restsUnlessStarting(chat, started)
          if (number >= chat.stopTo && stopping(lives, started, false)) tellList()
        }
      }
      if (item.cancelled && !chat.removed) return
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
      outbox.forget(id)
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
      chat.mirror.removeItem(id)
      chat.mirror.note(`note:${id}`, said)
      flush(chat)
      emit({ type: 'chat.draft', chat: chat.ui, parts, why: said })
    }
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
  ) {
    // The folder made for a chat of no folder, for a start the server refused: no chat is in
    // it, so it goes (an empty project was left behind for every refused start). A start
    // that may have got there keeps it: the chat may be in it.
    if (refused && chat.cwd === '' && chat.folder) {
      void request('projects.remove', { path: chat.folder }).catch(() => {})
      chat.folder = ''
    }
    // Deleted while it was being started: it doesn't come back, and neither do its words.
    if (chat.removed) return
    const row = fresh.get(chat.ui)
    if (row && !row.summary.kind) {
      row.summary = { ...row.summary, state: 'failed', updated: Date.now() }
      // Kept past a restart with its start options so retries stay isolated / on account (S031 / S032 / S034).
      const chatWhere = where.get(chat.ui)
      const chatFrom = continuing.get(chat.ui)
      const chatAccount = asAccount.get(chat.ui)
      failedStarts.keep({
        summary: row.summary,
        setup,
        why: said,
        ...(chatWhere ? { where: chatWhere } : {}),
        ...(chatFrom ? { from: chatFrom } : {}),
        ...(chatAccount ? { account: chatAccount } : {}),
      })
      chat.mirror.removeItem(id)
      chat.mirror.note(`note:${id}`, said)
      flush(chat)
      emit({ type: 'chat.draft', chat: chat.ui, parts, why: said })
      return tellList()
    }
    const kind = row?.summary.kind
    forget(chat)
    fresh.delete(chat.ui)
    where.delete(chat.ui)
    continuing.delete(chat.ui)
    asAccount.delete(chat.ui)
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
        if (message.where && message.cwd) where.set(message.chat, message.where)
        if (typeof message.from === 'string') continuing.set(message.chat, message.from)
        if (typeof message.account === 'string') asAccount.set(message.chat, message.account)
        chat.mirror.patchInfo({
          since: now,
          can: canOf(sourceOf(sourceFor(setup) ?? ''), false),
          ...(typeof message.account === 'string' && message.account
            ? { account: message.account }
            : {}),
        })
        fresh.set(message.chat, {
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
      // its own agent calls an earlier pick off.
      if (message.setup.agent !== chat.source) {
        const sameTarget = chat.move?.agent === message.setup.agent
        chat.move = {
          agent: message.setup.agent,
          model: message.setup.model ?? (sameTarget ? chat.move!.model : ''),
          effort: message.setup.effort ?? (sameTarget ? chat.move!.effort : ''),
          ...(message.setup.tier !== undefined
            ? { tier: message.setup.tier }
            : sameTarget && chat.move?.tier !== undefined
              ? { tier: chat.move.tier }
              : {}),
          mode: message.setup.mode ?? (sameTarget ? chat.move!.mode : undefined),
          explicitMode: sameTarget ? chat.move?.explicitMode : false,
        }
      } else {
        chat.move = undefined
      }
    }
    const effectiveSetup: ChatSetup = chat.thread
      ? message.setup?.agent
        ? { ...chat.mirror.info.setup, ...message.setup }
        : {
            ...chat.mirror.info.setup,
            ...(message.setup?.model ? { model: message.setup.model } : {}),
            ...(message.setup?.effort ? { effort: message.setup.effort } : {}),
            ...(message.setup?.tier ? { tier: message.setup.tier } : {}),
            ...(message.setup?.plan !== undefined ? { plan: message.setup.plan } : {}),
          }
      : setup
    const waitAccount = chat.accountMove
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
    // Sent again in a chat whose start failed: it starts anew, and the list says so.
    const again = fresh.get(target.ui)
    if (!target.thread && again?.summary.state === 'failed') {
      again.summary = { ...again.summary, state: 'running', updated: Date.now() }
      tellList()
    }
    const waits =
      target.mirror.running ||
      lives.get(target.thread ?? '')?.running === true ||
      connection.state !== 'open'
    const at = Date.now()
    const pendingMove = target.thread && target.move ? { ...target.move } : undefined
    const moveTarget = pendingMove?.agent
    const freshRow = fresh.get(target.ui)
    const startMeta =
      !target.thread && freshRow
        ? {
            summary: freshRow.summary,
            ...(where.get(target.ui) ? { where: where.get(target.ui)! } : {}),
            ...(continuing.get(target.ui) ? { from: continuing.get(target.ui)! } : {}),
            ...(asAccount.get(target.ui) ? { account: asAccount.get(target.ui)! } : {}),
          }
        : undefined
    // Persist before async delivery so reloads/crashes while offline, starting, or waiting to move
    // never lose the prompt or its start options (S024 / S026).
    outbox.keep({
      id,
      chat: target.ui,
      ...(target.thread ? { thread: target.thread } : {}),
      parts,
      setup: effectiveSetup,
      at,
      ...(moveTarget ? { move: moveTarget } : {}),
      ...(startMeta ? { start: startMeta } : {}),
    })
    target.mirror.addUser(id, shownParts(parts), at, waits)
    schedule(target)
    target.onTheWay++
    const number = ++target.written
    // Working from now: the agent may take seconds to start (a new chat's own row says so).
    // Also behind a message that is being stopped, whose Stop isn't for this one.
    if (target.thread) {
      if (stopping(lives, target.thread, false)) tellList()
      working(target.thread, true)
    }
    const steer = message.steer === true
    const ahead = message.ahead === true
    pending.enqueue(target.ui, {
      id,
      chat: target.ui,
      queued: waits,
      ...(moveTarget ? { move: moveTarget } : {}),
      data: {
        parts,
        setup: effectiveSetup,
        number,
        steer,
        ahead,
        ...(waitAccount ? { waitAccount } : {}),
        ...(pendingMove ? { pendingMove } : {}),
      },
    })
    if (waits) waitList.refreshLocal(target)
    pump(target)
  }

  /* ---------- What else the window asks ---------- */

  /** Sends the Stop pressed for a message on its way, once. The server lets it wait for the
      messages it got before, and ends an agent that never answers one. */
  function askStop(chat: Open, threadId: string): Promise<void> {
    chat.stopAsked ??= request('thread.interrupt', { threadId }).then(
      () => undefined,
      (error: unknown) => note(chat, notStopped(why(error))),
    )
    return chat.stopAsked
  }

  function stop(ui: string) {
    const chat = chats.get(ui)
    // Not made on the server yet, or a message on its way with no turn running: the Stop goes
    // right behind the message. Sent before it, it could find nothing to stop (the agent still
    // starting) and be lost, and the turn would run. Kept until the server has answered the
    // message, it would never go to an agent that doesn't answer.
    const busy = chat?.thread
      ? lives.get(chat.thread)?.running === true || chat.mirror.running
      : false
    if (chat && (!chat.thread || (chat.onTheWay > 0 && !busy))) {
      chat.stopTo = chat.written
      // At rest from the click, as a Stop of a running turn is (its line and Stop go now).
      if (chat.thread && stopping(lives, chat.thread, true)) tellList()
      if (chat.thread && chat.asking) void askStop(chat, chat.thread)
      return
    }
    const threadId = chat?.thread ?? threadOf(ui)
    if (!threadId) return
    if (chat) {
      waitList.stopping(chat)
      chat.mirror.stopAsked()
    }
    request('thread.interrupt', { threadId }).catch((error: unknown) => {
      if (!chat) return
      waitList.stopRefused(chat)
      note(chat, notStopped(why(error)))
    })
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
    // the front and interrupt the running turn immediately so it goes next (S026).
    const promoted = pending.promote(ui, item)
    if (promoted.ok) {
      if (promoted.yieldedSign) {
        chat.mirror.endMove(promoted.yieldedSign)
        schedule(chat)
      }
      if (promoted.changed) {
        outbox.reorder(ui, promoted.order)
        waitList.refreshLocal(chat)
      }
      if (chat.thread && chat.mirror.running)
        request('thread.interrupt', { threadId: chat.thread }).catch((error: unknown) =>
          note(chat, notStopped(why(error))),
        )
      return
    }
    chat.chain = chat.chain.then(async () => {
      const threadId = chat.thread
      if (!threadId || !chat.mirror.userRow(item)?.queued) return
      try {
        if (chat.mirror.running) await request('thread.interrupt', { threadId })
        // Its agent may have to start for it: the chat works from the press on.
        chat.picking = true
        working(threadId, true)
        await request('thread.steerQueuedTurn', { threadId, queuedTurnId: item })
        chat.picking = false
        // Back in the list by now: the agent did not take it.
        if (waitList.rests(chat)) working(threadId, false)
        else starts(chat, threadId)
      } catch (error) {
        chat.picking = false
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
    }).catch((error: unknown) => emit({ type: 'engine.notice', text: notAnswered(why(error)) }))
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
      }).catch((error: unknown) => {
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
    request('thread.respondToUserInput', { threadId, requestId: asked.id, answers }).catch(
      (error: unknown) => {
        chat.mirror.settleQuestion(row, undefined)
        note(chat, notAnswered(why(error)))
      },
    )
  }

  function setup(message: Extract<ChatClientMessage, { type: 'chat.setup' }>) {
    const chat = chats.get(message.chat)
    if (!chat || !message.setup) return
    const change = message.setup
    if (!chat.thread || chat.loading) {
      // Not started yet, or its log is still being read: keep the pick until the server's
      // real setup is here so placeholder values never swallow or overwrite it.
      chat.later.push(change)
      const next = foldSetupChanges(chat.mirror.info.setup, [change], sourceOf)
      chat.mirror.patchInfo({ setup: next })
      schedule(chat)
      return
    }
    applySetup(chat, change, { flush: true })
  }

  function applySetup(
    chat: Open,
    change: Partial<ChatSetup>,
    options: { flush?: boolean; fromLoad?: boolean } = {},
  ) {
    const threadId = chat.thread
    if (!threadId) return
    const entry = projects.session(threadId)
    const before = chat.mirror.info.setup
    const hadMove = chat.move
    const hasAgent =
      typeof change.agent === 'string' && change.agent.length > 0 && !isLegacySource(change.agent)
    const autoModeFromMove = hasAgent && (change.agent !== chat.source || hadMove !== undefined)
    let explicitModeForMove: {
      move: PendingMove
      prevMode: ChatMode | undefined
      prevExplicit: boolean | undefined
    } | null = null

    if (hasAgent && change.agent !== chat.source) {
      // Moving to another agent: hold model, effort, tier and automatic mode on chat.move
      // instead of sending them to the active agent.
      const resolved = resolvePendingMoveMode({
        changeMode: change.mode,
        confirmedMode: chat.targetMode ?? chat.confirmedMode,
        hadMove,
        targetSource: sourceOf(change.agent!),
      })
      const sameTarget = hadMove?.agent === change.agent
      chat.move = {
        agent: change.agent!,
        model: change.model ?? (sameTarget ? hadMove!.model : ''),
        effort: change.effort ?? (sameTarget ? hadMove!.effort : ''),
        ...(change.tier !== undefined
          ? { tier: change.tier }
          : sameTarget && hadMove?.tier !== undefined
            ? { tier: hadMove.tier }
            : {}),
        mode: resolved.mode,
        explicitMode: resolved.explicitMode,
      }
    } else if (hasAgent && change.agent === chat.source) {
      // Picking the active agent again calls off the pending move and restores its own mode.
      chat.move = undefined
    } else if (chat.move) {
      if (change.model !== undefined) chat.move.model = change.model
      if (change.effort !== undefined) chat.move.effort = change.effort
      if (change.tier !== undefined) chat.move.tier = change.tier
      if (change.mode && MODES[change.mode]) {
        explicitModeForMove = {
          move: chat.move,
          prevMode: chat.move.mode,
          prevExplicit: chat.move.explicitMode,
        }
        chat.move.mode = change.mode
        chat.move.explicitMode = true
      }
    } else if (chat.movingMove && change.mode && MODES[change.mode] && !autoModeFromMove) {
      // Explicit permission change while a cross-agent move is waiting for the running turn:
      // carry the new mode into changeProvider once the turn finishes.
      explicitModeForMove = {
        move: chat.movingMove,
        prevMode: chat.movingMove.mode,
        prevExplicit: chat.movingMove.explicitMode,
      }
      chat.movingMove.mode = change.mode
      chat.movingMove.explicitMode = true
    }

    // Apply non-server UI flags (plan, questions) before computing setupOf.
    if (change.plan !== undefined || change.questions !== undefined) {
      chat.mirror.patchInfo({
        setup: {
          ...before,
          ...(change.plan !== undefined ? (change.plan ? { plan: true } : { plan: false }) : {}),
          ...(change.questions !== undefined ? { questions: change.questions } : {}),
        },
      })
    }

    const wantExplicitMode =
      !autoModeFromMove && change.mode !== undefined && Boolean(MODES[change.mode])
    const currentEffectiveMode = chat.targetMode ?? chat.confirmedMode
    const sendApproval =
      wantExplicitMode &&
      change.mode !== currentEffectiveMode &&
      sourceSupportsMode(sourceOf(chat.source), change.mode!)

    if (sendApproval) chat.targetMode = change.mode

    const baseSetup = setupOf(chat, entry)
    const next: ChatSetup = chat.move
      ? baseSetup
      : {
          ...baseSetup,
          ...(change.model !== undefined ? { model: change.model } : {}),
          ...(change.effort !== undefined ? { effort: change.effort } : {}),
          ...(change.tier !== undefined ? { tier: change.tier } : {}),
        }
    chat.mirror.patchInfo({ setup: next })
    if (options.flush !== false) flush(chat)
    else schedule(chat)

    const back = (error: unknown) => {
      chat.mirror.patchInfo({ setup: setupOf(chat, projects.session(threadId)) })
      note(chat, notChanged(why(error)))
      flush(chat)
    }

    // Another account of its agent: the chat moves there now. The server refuses while a
    // turn runs or messages wait; any message queued behind a failed move aborts.
    if (change.account && change.account !== chat.mirror.info.account && !chat.move) {
      if (chat.mirror.running) note(chat, ACCOUNT_LATER)
      else if (options.fromLoad && chat.onTheWay > 0) {
        // A send is already waiting in chat.chain behind chat.reading: let deliver()'s own
        // moveIfAsked() perform the account move before thread.sendTurn.
        chat.account = change.account
      } else {
        chat.account = change.account
        const accountMove: AccountMove = { target: change.account }
        chat.accountMove = accountMove
        chat.chain = chat.chain.then(() =>
          moveIfAsked(chat, threadId, next)
            .then(() => undefined)
            .catch((error) => {
              accountMove.failed = error
              back(error)
            })
            .finally(() => {
              if (chat.accountMove === accountMove) chat.accountMove = undefined
            }),
        )
      }
    }

    // Explicit permission changes run immediately on their own serialized chain so they are
    // never blocked behind a pending move waiting for a running turn to finish.
    if (sendApproval) {
      const requestedMode = change.mode!
      const reqId = ++chat.approvalSeq
      chat.approvalPending++
      chat.approvalChain = chat.approvalChain.then(() =>
        request('thread.setApproval', { threadId, approval: MODES[requestedMode] })
          .then(() => {
            chat.settings = { ...chat.settings, approval: MODES[requestedMode] }
            chat.confirmedMode = requestedMode
            if (chat.approvalSeq === reqId) chat.targetMode = undefined
          })
          .catch((error) => {
            if (chat.approvalSeq === reqId) chat.targetMode = undefined
            if (explicitModeForMove && explicitModeForMove.move.mode === requestedMode) {
              explicitModeForMove.move.mode = explicitModeForMove.prevMode
              explicitModeForMove.move.explicitMode = explicitModeForMove.prevExplicit
            }
            back(error)
          })
          .finally(() => {
            chat.approvalPending--
          }),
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

  /** Cancels a locally pending unsent message before server dispatch (`chat.unqueue`, S026). */
  function cancelLocalPending(id: string, ui: string, item: string): boolean {
    const chat = chats.get(ui)
    if (!chat) return false
    const cancelled = pending.cancel(ui, item)
    if (!cancelled.ok) return false
    outbox.forget(item)
    if (cancelled.moveSign) chat.mirror.endMove(cancelled.moveSign)
    chat.mirror.removeItem(item)
    chat.onTheWay = Math.max(0, chat.onTheWay - 1)
    if (cancelled.item.move && !pending.hasMove(ui)) chat.move = undefined
    if (chat.onTheWay === 0 && chat.thread) restsUnlessStarting(chat, chat.thread)
    flush(chat)
    waitList.refreshLocal(chat)
    emit({ type: 'chat.unqueued', id, ok: true })
    return true
  }

  /** Reorders locally pending unsent messages before server dispatch (`chat.moveQueued`, S026). */
  function moveLocalPending(ui: string, item: string, direction: 'up' | 'down'): boolean {
    const chat = chats.get(ui)
    if (!chat) return false
    const moved = pending.move(ui, item, direction)
    if (!moved.ok) return false
    if (moved.yieldedSign) {
      chat.mirror.endMove(moved.yieldedSign)
      schedule(chat)
    }
    if (moved.changed) {
      outbox.reorder(ui, moved.order)
      waitList.refreshLocal(chat)
    }
    return true
  }

  function rename(ui: string, name: string) {
    const title = String(name).replace(/\s+/g, ' ').trim().slice(0, 120)
    const threadId = threadOf(ui)
    if (!title) return
    if (!threadId) {
      const row = fresh.get(ui)
      if (row) row.summary = { ...row.summary, title }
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

  async function remove(ui: string) {
    const chat = chats.get(ui)
    const threadId = chat?.thread ?? threadOf(ui)
    for (const item of pending.cancelAll(ui)) {
      if (chat) chat.onTheWay = Math.max(0, chat.onTheWay - 1)
      outbox.forget(item.id)
    }
    outbox.forgetChat(ui)
    for (const [id, entry] of restoring) if (entry.chat === ui) restoring.delete(id)
    where.delete(ui)
    continuing.delete(ui)
    asAccount.delete(ui)
    if (chat) {
      chat.removed = true
      forget(chat)
    }
    fresh.delete(ui)
    failedStarts.forget(ui)
    let gone: boolean
    if (threadId) {
      gone = await deleteThread(threadId)
      if (!gone && chat) chat.removed = false
    } else {
      tellList()
      // Still being started: `start` sees that it was deleted, and only a chat the server then
      // refused to delete has an id there.
      await chat?.chain
      gone = local.aliased(ui) === undefined
    }
    emit({ type: 'chat.deleted', chat: ui, gone })
  }

  /** Deletes a chat the server has; whether it is gone. */
  async function deleteThread(threadId: string): Promise<boolean> {
    let gone = true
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
      gone = false
      projects.remove(threadId, true)
      const reason = why(error)
      emit({
        type: 'engine.notice',
        text:
          reason === UNCOMMITTED
            ? NOT_DELETED_WORK
            : reason === UNCHECKED
              ? NOT_DELETED_UNCHECKED
              : `${NOT_DELETED} ${reason}`,
      })
    }
    void projects.refresh()
    return gone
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
  function archive(ui: string, archived: boolean) {
    const threadId = threadOf(ui)
    const entry = threadId ? projects.session(threadId) : undefined
    if (!threadId || !entry) return
    if (places.archived(entry.session) === archived) return
    const turn = (shelving.get(threadId) ?? 0) + 1
    shelving.set(threadId, turn)
    // Shown at once; the server's own lifecycle takes its place when it answers.
    projects.patch(threadId, {
      lifecycle: archived
        ? { state: 'settled', settledAt: Date.now(), reason: 'manual' }
        : { state: 'active', keepActive: false },
    })
    const asked: Promise<ResultOf<'thread.settle'>> = archived
      ? request('thread.settle', { threadId })
      : request('thread.unsettle', { threadId })
    asked
      .then(({ lifecycle }) => {
        if (shelving.get(threadId) === turn) projects.patch(threadId, { lifecycle })
      })
      .catch(() => {
        if (shelving.get(threadId) !== turn) return
        projects.unpatch(threadId, 'lifecycle')
        emit({ type: 'engine.notice', text: archived ? NOT_ARCHIVED : NOT_UNARCHIVED })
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
  /** Startup asks parked until projects and roster are known. */
  const pendingCommands = new Map<string, CommandsAsk>()
  const commandReads = new Map<string, number>()

  function replayPendingCommands() {
    if (!projects.known || !roster.known || pendingCommands.size === 0) return
    const queued = [...pendingCommands.values()]
    pendingCommands.clear()
    for (const ask of queued) void commands(ask)
  }

  async function commands(ask: CommandsAsk) {
    const key = commandAskKey(ask)
    const echo = commandEcho(ask)
    const target = resolveCommandTarget(ask, {
      projectsKnown: projects.known,
      rosterKnown: roster.known,
      projects: projects.projects(),
      sessionByUiId: (chatId) => {
        const threadId = threadOf(chatId)
        return threadId ? projects.session(threadId)?.session : undefined
      },
      defaultSource: roster.defaults()?.source,
    })
    if (target.status === 'pending') {
      pendingCommands.set(key, ask)
      return
    }
    pendingCommands.delete(key)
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
      case 'chat.stop':
        return stop(message.chat)
      case 'chat.queued':
        return sendNow(message.chat, String(message.item))
      case 'chat.answer':
        return answer(message)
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
        return void remove(message.chat)
      case 'chat.pin':
        return pin(message.chat, message.pinned === true)
      case 'chat.archive':
        return archive(message.chat, message.archived === true)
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
      case 'chat.unqueue':
        if (cancelLocalPending(String(message.id), message.chat, String(message.item))) return
        return waitList.handle(message)
      case 'chat.moveQueued':
        if (
          moveLocalPending(
            message.chat,
            String(message.item),
            message.direction === 'up' ? 'up' : 'down',
          )
        )
          return
        return waitList.handle(message)
      case 'chat.steer':
        if (pending.hasPending(message.chat, String(message.item)))
          return sendNow(message.chat, String(message.item))
        return waitList.handle(message)
      case 'chat.checkpoints':
      case 'chat.changedSince':
      case 'chat.restore':
      case 'chat.undoRestore':
      case 'chat.undoTurn':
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

  // New chats whose start failed before the window last closed: back in the list, marked
  // failed, with why above their box (their words are the box's kept draft) and their start
  // options (`where`, `from`, `account`) restored so retries stay isolated / on account (S031 / S032 / S034).
  for (const { summary, setup, why, where: savedWhere, from, account } of failedStarts.all()) {
    if (chats.has(summary.id) || local.aliased(summary.id)) {
      failedStarts.forget(summary.id)
      continue
    }
    const startCwd = summary.cwd || summary.work || ''
    const chat = make(summary.id, undefined, startCwd, setup)
    if (savedWhere && startCwd) where.set(summary.id, savedWhere)
    if (from) continuing.set(summary.id, from)
    if (account) asAccount.set(summary.id, account)
    chat.mirror.patchInfo({
      since: summary.created,
      ...(account ? { account } : {}),
    })
    chat.mirror.note(`note:failed-start`, why)
    fresh.set(summary.id, { summary })
  }

  // Unstarted new chats left in the outbox from a previous run: restore their row and start
  // options immediately so opening their tab never shows "missing" before reconciliation runs.
  for (const entry of restoring.values()) {
    if (entry.thread || local.aliased(entry.chat) || !entry.start || entry.start.summary.kind)
      continue
    if (chats.has(entry.chat)) continue
    const summary = { ...entry.start.summary, state: 'failed' as const }
    const startCwd = summary.cwd || summary.work || ''
    const chat = make(summary.id, undefined, startCwd, entry.setup)
    if (entry.start.where && startCwd) where.set(summary.id, entry.start.where)
    if (entry.start.from) continuing.set(summary.id, entry.start.from)
    if (entry.start.account) asAccount.set(summary.id, entry.start.account)
    chat.mirror.patchInfo({
      since: summary.created,
      ...(entry.start.account ? { account: entry.start.account } : {}),
    })
    chat.mirror.note(`note:failed-start`, NOT_SENT_BEFORE_CLOSE)
    fresh.set(summary.id, { summary })
    failedStarts.keep({
      summary,
      setup: entry.setup,
      why: NOT_SENT_BEFORE_CLOSE,
      ...(entry.start.where ? { where: entry.start.where } : {}),
      ...(entry.start.from ? { from: entry.start.from } : {}),
      ...(entry.start.account ? { account: entry.start.account } : {}),
    })
  }

  if (projects.known && restoring.size > 0) queueMicrotask(() => reconcileOutbox())

  return {
    handle,
    threadOf,
    runSetup,
    onThread(listener) {
      started.add(listener)
      return () => void started.delete(listener)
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
