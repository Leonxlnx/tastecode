/**
 * One chat as the window knows it (its items and what's known beside them), kept current
 * from the server's events: the same events whether they come from the chat's saved log
 * (`replay`, when a chat is opened) or live (`apply` and `delta`), so a chat reads the same
 * after a reload as it did while it happened.
 *
 * The server's model and the window's differ in a few ways this makes up for:
 * - A turn's end is an event there and a row here (how it went, how long, what it changed).
 * - A permission ask is a request of its own there, tied to no item; here it's the tool's own
 *   row, asking. The request takes the row of the step it's about when there is one, and a
 *   row of its own otherwise, which the step then takes over when it starts.
 * - Thinking streams its text there; here its row is told a few times a second at most
 *   (thoughts.ts), and the line over the chat box takes its newest heading.
 *
 * Pure: no server, no timers, no page. What it gives out (`history`, `drain`) are copies; its
 * own items are changed in place (a text grows as it streams), so they're never handed over.
 *
 * Streamed text is the hot path: hundreds of pieces a second. `delta` is one lookup and one
 * string append; nothing is scanned or copied per piece.
 */
import type {
  ChatCheck,
  ChatEvent,
  ChatFile,
  ChatInfo,
  ChatItem,
  ChatQuestion,
  ChatSetup,
} from '@yolren/contracts'
import type {
  ApprovalMode,
  ApprovalRequest,
  ApprovalReview,
  DomainEvent,
  Item,
  PlanMode,
  QueuedTurn,
  Usage,
  UserInputRequest,
} from '../core/dev'
import { PRODUCT_NAME } from '../../product'
import { dropFiles, filesOf, headerPaths, mergeFiles, parseDiff } from './diff'
import { Doing } from './doing'
import { CutTurn } from './cut'
import { leadOf } from './lead'
import { withPaths } from './images'
import { endedWithTurn, yetToStart } from './helpers'
import { checkOf, withCheck } from './checks'
import { joinedWaits, parseToolCall, saysNotCompacted, waitKind } from '../core/dev'
import { sourceId } from '../core/sources'
import { memoryOf } from '../memories/service'
import {
  askedTool,
  askedWith,
  brokenScript,
  clip,
  keepsQuietly,
  keptOutput,
  commandWords,
  describe,
  oneLine,
  samePath,
  sentWords,
  shown,
  startedBy,
  toolRow,
  toolRows,
  userParts,
  type QuestionRow,
  type ShownPart,
  type ToolRow,
  type TurnRow,
  type UserRow,
} from './items'
import { isPoll, sawNothing } from './known-tools'
import { servedPage } from './served'
import { keptThought, THOUGHT_MAX, THOUGHT_MS, thoughtAbout } from './thoughts'
import { ToDo } from './to-do'
import {
  allowedBy,
  ALWAYS,
  doingOf,
  EXTRA_ACCESS,
  INPUT_CUT,
  risk,
  TOOL,
  turnScoped,
  turnSiteOf,
} from './words'

export type Entry = { seq?: number | undefined; event: DomainEvent }

/** The tool call a request for access is about, when its words name one (items.ts). */
const askedCall = (request: ApprovalRequest) =>
  request.kind === 'permissions' ? askedTool(request.reason) : undefined

/**
 * A card whose yes the server extends to the turn's further looking steps on a site (the ask's
 * last line names it): it says "Allow this turn" and names the site when its detail doesn't.
 */
function turnWide(row: ToolRow, request: ApprovalRequest): ToolRow {
  const site = turnSiteOf(request.reason)
  if (!site) {
    turnScoped.delete(row.id)
    return row
  }
  turnScoped.add(row.id)
  const host = site.replace(/^https?:\/\//, '')
  if (row.detail?.includes(host)) return row
  return { ...row, detail: row.detail ? `${row.detail} · on ${host}` : `on ${host}` }
}

/** Whether a tool call is the one an ask names: the same tool, and the same input when both
    carry it (a streamed call starts with none), or the start of it where the ask's was cut. */
function sameCall(item: Item, call: NonNullable<ReturnType<typeof askedTool>>): boolean {
  if (item.type !== 'tool_call' || item.subagent) return false
  const own = parseToolCall(item.text)
  if (own.name !== call.name) return false
  if (!own.args) return true
  const input = JSON.stringify(own.args)
  return call.args ? input === JSON.stringify(call.args) : input.startsWith(call.cut ?? '')
}

/** Every approval id the app asks with for itself starts with this (app-asks.ts): it outlives
    the turn and ends only when explicitly resolved. */
const APP_ASK_PREFIX = 'app-ask-'
const isAppAsk = (id: string) => id.startsWith(APP_ASK_PREFIX)

/** The approval request id behind an asking tool row, so Waiting pairs each row with its own card. */
const askRowIds = new WeakMap<ChatItem, string>()
const markAskRow = (row: ChatItem, id: string) => {
  askRowIds.set(row, id)
}
export const askIdOf = (item: ChatItem): string | undefined => askRowIds.get(item)

/** Whether an ask is about a step by what both name (`call`: the tool call it names, if any). */
function asksFor(request: ApprovalRequest, item: Item, call: ReturnType<typeof askedCall>) {
  if (request.kind === 'command' && item.type === 'command')
    return !!request.command && item.command?.trim() === request.command.trim()
  if (request.kind === 'file_change' && item.type === 'file_change')
    return !!request.path && !!item.path && samePath(item.path, request.path)
  return !!call && sameCall(item, call)
}

const matchesApprovalKind = (request: ApprovalRequest, item: Item): boolean =>
  request.kind === 'command'
    ? item.type === 'command'
    : request.kind === 'file_change'
      ? item.type === 'file_change'
      : item.type === 'tool_call' || item.type === 'command' || item.type === 'file_change'

/** A file path still absolute once shown: outside the chat's folder (items.ts, `shown`). */
const OUTSIDE = /^(?:[a-zA-Z]:[\\/]|[\\/])/
export type ProviderNotice = NonNullable<Item['notice']>

/** How often a running command's row is told once its output is longer than what's kept: its
    whole end goes out each time, and a build prints thousands of lines a second. */
export const OUTPUT_MS = 250

/** One of the server's items, and the row it's drawn as. */
type Dev = {
  row: string
  /** All rows this item owns when it spans several (e.g. a multi-file change). */
  rows?: string[] | undefined
  /** As last heard; a tool's text grows here as its output streams, a think's as it thinks. */
  item: Item
  /** When this window first heard of it. */
  seen: number
  /** It began while this window watched (not read from a log): its time can be told. */
  watched?: boolean
  /** Its output is past what's kept: more of it changes nothing. */
  full?: boolean
  /** When a long output's or a think's row was last told. */
  told?: number
  /** Its change is in the turn's files already. */
  counted?: boolean
  /** The page a command serves, as its output said it. */
  page?: string | undefined
  /** It has no row any more: it says nothing that the rows beside it don't say. */
  inside?: boolean
  /** For a line that is drawn once it is over: the last row there was when it began, and which
      of such lines it was. */
  after?: string | undefined
  nth?: number
}

/** How the server names a turn it read from a chat another app saved (provider-history.ts). */
const readElsewhere = (turn: string) => turn.startsWith('import:')

type TurnDiff = Extract<DomainEvent, { type: 'diff.updated' }>

/** The files of a turn's whole change, also where the log gave only a part of it. */
const filesOfTurn = (event: TurnDiff): ChatFile[] => event.shortened?.files ?? filesOf(event.diff)

/** A plan turn writes only the agent's own plan file, outside the chat's folder (Claude
    Code's plans folder, Grok's session): no change of the project to review or commit. */
const written = (turn: Turn): ChatFile[] =>
  turn.plan ? turn.files.filter((file) => !OUTSIDE.test(file.path)) : turn.files

type Turn = {
  id: string
  startedAt?: number
  /** The first and last times its items carry, for a turn whose start or end says none. */
  firstAt?: number
  lastAt?: number
  /** The output tokens used before it. */
  out: number
  files: ChatFile[]
  diff?: TurnDiff
  error?: string
  /** The note its last error was shown as, until the turn ends. */
  errorRow?: string
  /** It only planned (the server says so on its start), and how. */
  plan?: PlanMode
  /** Its plan came as an item of its own. */
  planned?: boolean
  /** The row of the last words it wrote: the plan, when none came on its own. */
  said?: string
  /** The steps that ended failed with nothing heard after them: on a Stop, an agent ends
      what still runs as failed just before the turn's end, so these were stopped. */
  lastFailed?: string[]
  /** The steps that had already failed when the user pressed Stop in this window: real
      failures (a command that exited 1 before a silent model call), not cut off by it. */
  failedBeforeStop?: string[]
}

type Ask = {
  request: ApprovalRequest
  /** None while a log is replayed: an ask answered long ago gets no row. */
  row?: string
  /** The row is the ask's own, not a step's. */
  own: boolean
  state: 'open' | 'allowed' | 'denied' | 'resolved'
}

type Question = { request: UserInputRequest; row?: string }

type NoticeRow = Extract<ChatItem, { kind: 'notice' }>

/** What one item says of a line that several tell together. */
type WaitPart = { item: string; text: string }

/** A line the server stores in its first words for good, as people read it now
    (SUBAGENTS_FINISHED_LINE in apps/server/src/provider-session.ts). */
const inWordsOfNow = (text: string) =>
  text === 'Sub-agents finished' ? 'Subagents finished' : text

/** Which of the lines a long turn can have many of the words are. */
function kindOf(text: string): Pick<NoticeRow, 'of'> {
  const of = saysNotCompacted(text) ? 'failed' : waitKind(text)
  return of ? { of } : {}
}

/** What else the window knows of an agent's or the server's own line. What was kept in memory is the
    person's sentence: its words say nothing about the chat. */
const marksOfLine = (item: Item, text: string): Pick<NoticeRow, 'of' | 'memory'> =>
  item.memory ? { memory: memoryOf(item.memory) } : kindOf(text)

/** How a question ended that nobody answered (`user_input.resolved`). */
function letGoOf(
  event: Extract<DomainEvent, { type: 'user_input.resolved' }>,
): QuestionRow['letGo'] | undefined {
  if (event.by === 'wait' && event.waitedMinutes)
    return { by: 'wait', minutes: event.waitedMinutes }
  return event.by === 'off' ? { by: 'off' } : undefined
}

export function blankInfo(setup: ChatSetup): ChatInfo {
  return {
    setup,
    tasks: [],
    files: [],
    turns: 0,
    worked: 0,
    tokens: { in: 0, out: 0, cached: 0 },
    cost: 0,
  }
}

const copy = <T extends object>(value: T): T => ({ ...value })

/** All that the server writes from closing over the first open question to the end of the turn the
    app's closing cut off (apps/server/src/store.ts, interruptedLifecycleEvents). */
const CLOSES_OVER = new Set<DomainEvent['type']>([
  'approval.resolved',
  'user_input.resolved',
  'approval.review.completed',
  'turn.completed',
  'thread.error',
])

/** Whether a step says that it ran: it printed something, or ended by itself. */
const ran = (item: Item) =>
  item.exitCode !== undefined ||
  item.durationMs !== undefined ||
  (item.type === 'command' && !!item.text?.trim())

/**
 * What the server says, as it starts again, of a turn its last run left open (its
 * `RESTART_INTERRUPTION_MESSAGE`, right after it ends that turn as stopped), in the wording of
 * the current product name and of the earlier one a stored chat may still hold. Nothing else
 * marks such a turn; should the words change, the turn just reads as stopped again.
 */
const RESTART_NOTICES = new Set(
  [PRODUCT_NAME, 'TasteCode'].map(
    (name) => `Turn interrupted: ${name} restarted. Send a new message to continue.`,
  ),
)

export class ChatMirror {
  /** The chat's rows, in order. Private to the mirror: take `history()` for a copy. */
  readonly items: ChatItem[] = []
  readonly info: ChatInfo
  /** The place in the chat's log of the last event taken in. */
  cursor: number | undefined
  /** An event came with no place in the log: a later read can't ask for "what's after". */
  lost = false
  /** The log has more of a stopped turn than is shown here: what came after the press. */
  short = false
  /** The checks of turns whose end isn't among the rows (yet), by its row. */
  private readonly checks = new Map<string, ChatCheck[]>()
  /** The newest change a turn reported (a patch; empty once undone), for its Undo. `whole`:
      the log gave only its first and last part, and this is how long all of it is. */
  lastDiff: { turnId: string; diff: string; whole?: number } | undefined

  private cwd: string
  private readonly now: () => number
  private readonly noticeText: (notice: ProviderNotice) => string
  private at = new Map<string, number>()
  /** The copy of each row last handed to the window, while the row is as it was then. */
  private readonly given = new Map<string, ChatItem>()
  private readonly devs = new Map<string, Dev>()
  /** The "moved to another agent" lines, by item (`renameNotices`). */
  private readonly notices = new Set<string>()
  /** The lines of moves under way (`startMove`). */
  private readonly moves = new Set<string>()
  /** Rows still being written or run, with the server's item behind each. */
  private readonly open = new Map<string, string | undefined>()
  /** Tools and thinks whose text grew since their row was last told. */
  private readonly dirty = new Set<string>()
  private out: ChatEvent[] = []
  private resetOwed = false
  /** Replaying a log: nothing is queued for the window. */
  private quiet = false
  /** While a log is replayed, the place in it read before (what's at or before it is in). */
  private replayFrom: number | undefined | null = null
  private turn: Turn | undefined
  /** The turn a Stop ended here (`cutTurn`), until the server says it has ended too. */
  private cut: CutTurn | undefined
  private readonly asks = new Map<string, Ask>()
  private readonly askRows = new Map<string, string>()
  private readonly questions = new Map<string, Question>()
  private readonly questionRows = new Map<string, string>()
  /** Your messages shown as this window sent them, until the server says them (`unsaid`). */
  private readonly sent = new Set<string>()
  /** Your messages waiting for the turn under way to end, by row. */
  private readonly waiting = new Set<string>()
  /** Those of them the server's own list had, the last time it said. */
  private listed = new Set<string>()
  private queuedText = new Map<string, string>()
  /** The server's item behind a tool's row. */
  private readonly steps = new Map<string, string>()
  /** What each line of a compaction or a retry tells: two of a kind with nothing to see between
      them are one row, and either can be told again. */
  private readonly waits = new Map<string, WaitPart[]>()
  private lines = 0
  private errors = 0
  /** The row of a turn that ended on a stop just now: the server's restart notice, if it
      comes next, marks it cut off. */
  private endedOnStop: string | undefined
  /** The turn a read log ended on the chat's error, until its own end says when that was. */
  private untimed: { rowId: string; from: number } | undefined
  /** The turn the oldest rows here are from the middle of: it began on an older page. */
  private inside: string | undefined
  /** That turn's prompt, shown above everything until the page with its own place is read. */
  private above: string[] = []
  /** Which of the agent's tasks are about your newest message. */
  private readonly toDo = new ToDo()
  /** The list is still the one the turn before this one left: who began this one is not known. */
  private tasksLeft = false
  /** The turns that ended with the files their steps changed, the agent having told none. */
  private readonly countedBySteps = new Set<string>()

  constructor(options: {
    cwd: string
    setup: ChatSetup
    now?: () => number
    /** What a "moved to another provider" line says. */
    noticeText?: (notice: ProviderNotice) => string
  }) {
    this.cwd = options.cwd
    this.info = blankInfo(options.setup)
    this.now = options.now ?? Date.now
    this.noticeText = options.noticeText ?? ((notice) => notice.provider)
  }

  /* ---------- In ---------- */

  /**
   * Takes in a chat's log. Nothing is queued: the window gets the result whole. A page of it
   * can begin inside a turn; it then says which prompt that turn answers (`opening`).
   */
  replay(entries: readonly Entry[], opening?: readonly Entry[]): void {
    this.quiet = true
    // A log comes in the order it's shown, which isn't always the order of its places: the
    // server puts a provider's turns found later among the earlier ones by when they ran.
    // Everything after the place read before counts, whatever its order.
    this.replayFrom = this.cursor
    try {
      if (opening) {
        for (const { event } of entries)
          if (event.type === 'turn.started') this.inside ??= event.turn.id
        for (const { seq, event } of opening) this.fold(event, seq)
        this.above = this.items.map((item) => item.id)
      }
      for (const { seq, event } of entries) this.fold(event, seq)
      this.rebuildDirty()
      this.showOpenAsks()
    } finally {
      this.quiet = false
      this.replayFrom = null
    }
  }

  /** Takes in one live event, and queues what the window is to hear of it. */
  apply(event: DomainEvent, seq?: number): void {
    this.fold(event, seq)
  }

  /** A piece of streamed text for an item. */
  delta(itemId: string, turnId: string, text: string, seq?: number): void {
    if (!this.fresh(seq)) return
    if (this.cut?.id === turnId) {
      this.cut.missed = true
      return
    }
    let dev = this.devs.get(itemId)
    if (dev?.inside) return
    if (!dev) {
      // Text for an item that hasn't been announced: an answer the agent began writing.
      // Not one for another turn than the one under way (a late piece of an old one).
      if (this.turn && turnId !== this.turn.id) return
      dev = {
        row: itemId,
        seen: this.now(),
        item: {
          id: itemId,
          turnId: this.turn?.id ?? '',
          type: 'message',
          role: 'assistant',
          status: 'started',
          createdAt: this.now(),
        },
      }
      this.devs.set(itemId, dev)
      this.open.set(itemId, itemId)
      this.movesOn()
      this.put({ id: itemId, kind: 'text', text: '', live: true })
    }
    const row = this.items[this.at.get(dev.row) ?? -1]
    if (row?.kind === 'text') {
      row.text += text
      this.given.delete(row.id)
      if (this.quiet) return
      const last = this.out[this.out.length - 1]
      if (last && 'add' in last && last.add === row.id) last.text += text
      else this.out.push({ add: row.id, text })
    } else if (row?.kind === 'tool') {
      const grown = (dev.item.text ?? '') + text
      const command = dev.item.type === 'command'
      dev.item.text = command ? keptOutput(grown) : grown
      if (command) this.serves(dev, text)
      if (!dev.full) this.dirty.add(itemId)
    } else if (row?.kind === 'thinking' && !dev.full) {
      dev.item.text = (dev.item.text ?? '') + text
      dev.full = dev.item.text.length > THOUGHT_MAX
      this.dirty.add(itemId)
    }
  }

  /** Notes the page a new piece of a command's output names. Only the piece is read: a log full
      of addresses must not bring all that is kept along each time. */
  private serves(dev: Dev, text: string): void {
    const page = servedPage(dev.item.command, text)
    if (page && (!dev.page || new URL(page).host !== new URL(dev.page).host)) dev.page = page
  }

  /** A step's rows (one per file for a multi-file change). A command's has the page it serves,
      also when what said so is gone from the end of its output that is kept. */
  private stepRows(dev: Dev): ToolRow[] {
    const rows = toolRows(dev.row, dev.item, this.cwd)
    const first = rows[0]
    if (first) {
      dev.page ??= first.page
      if (dev.page && first.state !== 'failed') rows[0] = { ...first, page: dev.page }
      if (dev.row !== dev.item.id) rows[0] = { ...rows[0]!, step: dev.item.id }
    }
    return rows
  }

  /** Whether an event at this place in the log is new, noting the place. */
  private fresh(seq: number | undefined): boolean {
    if (seq === undefined) {
      this.lost = true
      return true
    }
    if (this.replayFrom !== null) {
      if (this.replayFrom !== undefined && seq <= this.replayFrom) return false
      if (this.cursor === undefined || seq > this.cursor) this.cursor = seq
      return true
    }
    if (this.cursor !== undefined && seq <= this.cursor) return false
    this.cursor = seq
    return true
  }

  private fold(event: DomainEvent, seq: number | undefined): void {
    if (event.type === 'item.delta')
      return this.delta(event.itemId, event.turnId, event.textDelta, seq)
    if (!this.fresh(seq)) return
    const { cut } = this
    if (cut?.late(event, this.devs, (id) => this.rowAt(id))) return
    if (cut?.endedBy(event)) this.cut = undefined
    const ended = this.endedOnStop
    this.endedOnStop = undefined
    if (this.unanswered.length > 0 && !CLOSES_OVER.has(event.type)) this.unanswered = []
    switch (event.type) {
      case 'turn.started': {
        this.endUnended(event.turn.id)
        const startedAt = event.turn.createdAt
        const plan = event.turn.plan
        this.turn = {
          id: event.turn.id,
          startedAt,
          out: this.info.tokens.out,
          files: [],
          ...(plan ? { plan } : {}),
        }
        this.tasksLeft = this.info.tasks.length > 0
        this.tell({ since: startedAt, ...this.atRest() })
        break
      }
      case 'turn.completed':
        // The server ended it on a Stop and kept nothing the agent sent after: whatever
        // failed before failed on its own, read back from the log as well as live.
        if (event.stoppedByUser) this.stopAsked()
        this.endTurn(event.turnId, event.status, event.completedAt)
        if (event.status === 'interrupted') this.endedOnStop = `turn:${event.turnId}`
        break
      case 'item.started':
        this.heard(event.item, false)
        break
      case 'item.completed':
        this.heard(event.item, true)
        break
      case 'thread.error':
        if (ended && RESTART_NOTICES.has(event.message)) this.cutOff(ended)
        else this.failed(event.message, seq)
        break
      case 'plan.updated': {
        const tasks = event.steps.map((step) => ({ text: step.text, state: step.status }))
        // Before all else in a log: the list as the newest message found it (apps/server,
        // history-tail.ts). It is of a turn that isn't here.
        if (this.quiet && !this.turn && this.items.length === this.above.length)
          this.toDo.stood(tasks)
        else {
          this.tasksLeft = false
          this.tell({ tasks: this.toDo.told(tasks) })
        }
        break
      }
      case 'usage.updated':
        this.used(event.usage)
        break
      case 'diff.updated':
        this.lastDiff = {
          turnId: event.turnId,
          diff: event.diff,
          ...(event.shortened ? { whole: event.shortened.diff } : {}),
        }
        // A turn that has ended (its changes undone since) isn't under way again.
        if (this.turn?.id === event.turnId || !this.at.has(`turn:${event.turnId}`))
          this.turnFor(event.turnId).diff = event
        else this.diffAfterEnd(event)
        break
      case 'approval.requested':
        this.asked(event.request)
        break
      case 'approval.resolved':
        this.askResolved(
          event.id,
          event.resolvedAt,
          event.by === 'mode' ? (event.mode ?? null) : undefined,
        )
        break
      case 'user_input.requested':
        this.questioned(event.request)
        break
      case 'user_input.resolved':
        this.questionResolved(event.id, letGoOf(event))
        break
      case 'approval.review.started':
      case 'approval.review.completed':
        this.reviewed(event.review)
        break
      case 'thread.started':
        break
    }
    if (cut && !this.cut) this.cutEnds(cut)
  }

  /* ---------- Rows ---------- */

  private rowAt(id: string): ChatItem | undefined {
    const index = this.at.get(id)
    return index === undefined ? undefined : this.items[index]
  }

  /** Adds a row, or puts it in place of the one with its id; the window hears of it. */
  private put(item: ChatItem): void {
    const index = this.at.get(item.id)
    if (index === undefined) {
      this.at.set(item.id, this.items.length)
      this.items.push(item)
    } else this.items[index] = item
    this.given.delete(item.id)
    if (this.quiet) return
    const out = this.handed(item)
    const last = this.out[this.out.length - 1]
    // The same row told twice in one breath goes once, as it last stood.
    if (last && 'item' in last && last.item.id === item.id) last.item = out
    else this.out.push({ item: out })
  }

  /** The copy of a row the window gets: the same one for as long as the row doesn't change,
      so a chat sent whole again redraws only the rows that did. */
  private handed(item: ChatItem): ChatItem {
    let out = this.given.get(item.id)
    if (!out) {
      out = copy(item)
      const askId =
        askRowIds.get(item) ??
        (item.kind === 'tool' && item.state === 'asking' ? this.askRows.get(item.id) : undefined)
      if (askId !== undefined) markAskRow(out, askId)
      this.given.set(item.id, out)
    }
    return out
  }

  /** Changes what's known beside the items. */
  private tell(info: Partial<ChatInfo>): void {
    Object.assign(this.info, info)
    if (this.quiet) return
    const last = this.out[this.out.length - 1]
    if (last && 'info' in last) Object.assign(last.info, info)
    else this.out.push({ info: { ...info } })
  }

  /** The turn an event belongs to: the one under way, or one whose start wasn't heard. */
  private turnFor(id: string): Turn {
    if (this.turn?.id !== id) this.turn = { id, out: this.info.tokens.out, files: [] }
    return this.turn
  }

  private heard(item: Item, done: boolean): void {
    if (item.subagent?.check)
      return this.checked(checkOf(item, item.subagent, this.cwd), item.turnId)
    const was = this.devs.get(item.id)
    // Finished is finished: a start that arrives late (again, after a reconnect) changes nothing.
    if (was && !done && was.item.status !== 'started') return
    if (item.turnId && this.turn?.id === item.turnId) {
      this.turn.firstAt ??= item.createdAt
      this.turn.lastAt = Math.max(this.turn.lastAt ?? 0, item.createdAt)
    }
    if (item.type === 'message' && item.role === 'user') return this.said(item)
    if (item.turnId === this.turn?.id && item.type !== 'notice') this.goesOnWithTasks()
    if (item.type === 'message' || item.type === 'plan') return this.wrote(item, was)
    if (item.type === 'reasoning') return this.thought(item, was)
    if (item.type === 'error') {
      if (this.turn) {
        this.turn.error = item.text ?? ''
        this.turn.errorRow = item.id
      }
      this.devs.set(item.id, { row: item.id, item, seen: was?.seen ?? this.now() })
      return this.put({ id: item.id, kind: 'notice', text: item.text ?? '', tone: 'warn' })
    }
    if (item.type === 'notice') {
      const notice = item.notice
      // An agent's own line in its words (a session that started without some of its tools).
      if (!notice && (item.text || was)) {
        const row = was?.row ?? item.id
        const after = was ? was.after : this.items[this.lastShown()]?.id
        const nth = was?.nth ?? ++this.lines
        this.devs.set(item.id, { row, item, seen: was?.seen ?? this.now(), after, nth })
        // One still open is something the agent waits for by itself: the line of the turn under
        // way says it, and the chat keeps a line of its own once it knows how it went. One the
        // turn ended in leaves none: the turn says how it ended.
        const waits = item.status === 'started' && this.turn?.id === item.turnId
        if (waits && item.text) this.doing.waits(item.id, item.text)
        else this.doing.ended(item.id)
        this.tellDoing()
        if (item.status === 'completed' && item.text) this.lineOf(item, inWordsOfNow(item.text))
        else if (item.status !== 'started') this.unsay(item.id, row)
        return
      }
      if (!notice) return
      // Moved on at once: one line, of where the chat is now.
      const before = this.lineBefore(this.unsentFrom(this.items.length))
      const earlier = before && this.devs.get(before.id)?.item.notice
      const joins = before && earlier && earlier.reason === notice.reason
      const row = was?.row ?? (joins ? before.id : item.id)
      const fresh = !this.at.has(row)
      const dev: Dev = { row, item, seen: was?.seen ?? this.now() }
      this.devs.set(row, dev).set(item.id, dev)
      this.notices.add(row)
      this.put({
        id: row,
        kind: 'notice',
        text: this.noticeText(notice),
        ...(notice.reason === 'session_missing' ? { tone: 'warn' as const } : {}),
        // The window has the accounts' names: the line says it with the one it has now.
        ...(notice.accountOnly
          ? {
              account: {
                agent: sourceId({ provider: notice.provider, agent: notice.agent }),
                id: notice.accountId ?? 'default',
              },
            }
          : {}),
      })
      if (fresh) this.aboveUnsent(row)
      // The server's line takes the place of the one shown while the move ran.
      for (const move of this.moves) this.endMove(move)
      return
    }
    this.did(item, was)
  }

  /** An agent's own line, where what it tells of began (there it stands in a log too), or in the
      line before it that tells the same. */
  private lineOf(item: Item, text: string): void {
    const dev = this.devs.get(item.id)!
    if (this.at.has(dev.row)) {
      const told = this.waits.get(dev.row)
      // One read from an older page stands by itself.
      if (!told) return this.put({ id: dev.row, kind: 'notice', text, ...marksOfLine(item, text) })
      return this.sayWaits(
        dev.row,
        told.map((one) => (one.item === item.id ? { ...one, text } : one)),
      )
    }
    let place = (this.at.get(dev.after ?? '') ?? this.items.length - 1) + 1
    // One that began before it at the same place, and was over first, stays above it.
    const above = (row: ChatItem | undefined) => {
      const other = row && this.devs.get(row.id)
      return other?.nth !== undefined && other.after === dev.after && other.nth < dev.nth!
    }
    while (dev.after !== undefined && above(this.items[place])) place++
    const waits = !item.memory && waitKind(text) !== undefined
    const part = { item: item.id, text }
    const before = waits ? this.lineBefore(place) : undefined
    const told = before && this.waits.get(before.id)
    if (told && this.devs.get(before.id)?.item.turnId === item.turnId)
      return this.sayWaits(before.id, [...told, part])
    this.putAt({ id: item.id, kind: 'notice', text, ...marksOfLine(item, text) }, place)
    this.aboveUnsent(item.id)
    if (waits) this.sayWaits(item.id, [part])
  }

  /** What a line about waits tells now. It is worded anew with those of its turn it stands among,
      as the server words them from a log: each two that say it together are one, under the first
      one's id, and what turns out not to belong to the others is a line of its own again. */
  private sayWaits(row: string, parts: WaitPart[]): void {
    this.waits.set(row, parts)
    const turn = this.devs.get(parts[0]!.item)?.item.turnId
    const joins = (one: NoticeRow | undefined) =>
      one && this.waits.has(one.id) && this.devs.get(one.id)?.item.turnId === turn ? one : undefined
    const rows = [row]
    for (let one = joins(this.lineBefore(this.at.get(row)!)); one;) {
      rows.unshift(one.id)
      one = joins(this.lineBefore(this.at.get(one.id)!))
    }
    for (let one = joins(this.lineAfter(this.at.get(row)!)); one;) {
      rows.push(one.id)
      one = joins(this.lineAfter(this.at.get(one.id)!))
    }
    // In a log they stand in the order they began in.
    const nth = (part: WaitPart) => this.devs.get(part.item)!.nth!
    const all = rows.flatMap((id) => this.waits.get(id)!).sort((a, b) => nth(a) - nth(b))
    const lines: { text: string; parts: WaitPart[] }[] = []
    for (const part of all) {
      let line = { text: part.text, parts: [part] }
      for (let above = lines.at(-1); above; above = lines.at(-1)) {
        const text = joinedWaits(above.text, line.text)
        if (text === undefined) break
        line = { text, parts: [...above.parts, ...line.parts] }
        lines.pop()
      }
      lines.push(line)
    }
    let place = this.at.get(rows[0]!)!
    const ids = new Set(lines.map((line) => line.parts[0]!.item))
    for (const id of rows) {
      this.waits.delete(id)
      if (!ids.has(id) && this.drop(id) && !this.quiet) this.resetOwed = true
    }
    for (const { text, parts: told } of lines) {
      const id = told[0]!.item
      this.waits.set(id, told)
      for (const one of told) this.devs.get(one.item)!.row = id
      const shown = this.rowAt(id)
      const line = { id, kind: 'notice' as const, text, ...kindOf(text) }
      if (!shown) this.putAt(line, place)
      else if (shown.kind !== 'notice' || shown.text !== text) this.put(line)
      place = this.at.get(id)! + 1
    }
  }

  /** What an item said is taken back: it was stopped after all. */
  private unsay(item: string, row: string): void {
    const place = this.at.get(row)
    if (place === undefined) return
    this.devs.get(item)!.row = item
    const left = (this.waits.get(row) ?? []).filter((one) => one.item !== item)
    if (left.length > 0) return this.sayWaits(row, left)
    this.waits.delete(row)
    if (this.drop(row) && !this.quiet) this.resetOwed = true
    // The two it stood between can be one line now.
    const above = this.lineBefore(place)
    const told = above && this.waits.get(above.id)
    if (told) this.sayWaits(above.id, told)
  }

  /** Puts a new row at a place among the others. */
  private putAt(row: ChatItem, place: number): void {
    this.put(row)
    if (place >= this.items.length - 1) return
    this.items.splice(place, 0, ...this.items.splice(this.items.length - 1, 1))
    this.reindex()
    if (!this.quiet) this.resetOwed = true
  }

  /** The place of the last row that is drawn, and stays where it is. */
  private lastShown(): number {
    let index = this.items.length - 1
    while (index >= 0) {
      if (!this.staysElsewhere(this.items[index]!.id)) break
      index -= 1
    }
    return index
  }

  /** A message that waits for the turn to end, and the line of a move under way: neither is where
      it stays. */
  private staysElsewhere(id: string): boolean {
    return this.waiting.has(id) || this.moves.has(id)
  }

  /** The line over a place, with nothing to see between the two. */
  private lineBefore(place: number): NoticeRow | undefined {
    return this.lineNext(place, -1)
  }

  /** The line under the row at a place, with nothing to see between the two. */
  private lineAfter(place: number): NoticeRow | undefined {
    return this.lineNext(place, 1)
  }

  private lineNext(place: number, step: 1 | -1): NoticeRow | undefined {
    for (let at = place + step; ; at += step) {
      const row = this.items[at]
      if (row && this.staysElsewhere(row.id)) continue
      if (row?.kind === 'notice') return row
      if (row?.kind !== 'thinking' && row?.kind !== 'text') return undefined
      if (row.live || row.text?.trim()) return undefined
    }
  }

  /** Another agent's check of a turn: part of that turn's end, wherever the chat is by now. */
  private checked(check: ChatCheck, turnId: string): void {
    const rowId = `turn:${turnId}`
    const row = this.rowAt(rowId)
    if (row?.kind === 'turn') this.put({ ...row, checks: withCheck(row.checks, check) })
    else this.checks.set(rowId, withCheck(this.checks.get(rowId), check))
  }

  /** A turn's end with the checks of it that were heard before it. */
  private withChecks(row: Extract<ChatItem, { kind: 'turn' }>): ChatItem {
    const waiting = this.checks.get(row.id)
    if (!waiting) return row
    this.checks.delete(row.id)
    return { ...row, checks: waiting.reduce(withCheck, row.checks ?? []) }
  }

  /** The agent does something in a turn no message began: it went on by itself, and what it was on
      in its list it is on still. Told anew, for the window to know. */
  private goesOnWithTasks(): void {
    if (!this.tasksLeft) return
    this.tasksLeft = false
    const on = this.info.tasks.some((task) => task.state === 'running')
    this.tell({ tasks: on ? [...this.info.tasks] : [] })
  }

  /** A message of yours: in place of the one shown when it was sent, if it was sent here. */
  private said(item: Item): void {
    // Once, as it is first heard of: what was finished by then was about the messages before it.
    // A turn it begins starts with none: the last one's described work that's done.
    if (!this.devs.has(item.id)) {
      this.toDo.asked()
      const into = this.turn && !this.tasksLeft
      this.tasksLeft = false
      const open = into ? this.info.tasks.filter((task) => task.state !== 'done') : []
      if (open.length !== this.info.tasks.length) this.tell({ tasks: open })
    }
    // One that waited goes where the server says it: after what the agent did meanwhile.
    if (this.waiting.has(item.id)) this.toEnd(item.id)
    const shown = this.rowAt(item.id)
    this.devs.set(item.id, { row: item.id, item, seen: this.now() })
    this.waiting.delete(item.id)
    this.sent.delete(item.id)
    this.put({
      id: item.id,
      kind: 'user',
      at: item.createdAt,
      // What was shown as it was sent keeps its order and its previews; the server's copy
      // has the attachments first, by their paths, then the words (userParts).
      parts: shown?.kind === 'user' ? withPaths(shown.parts, item) : userParts(item),
    })
  }

  private wrote(item: Item, was: Dev | undefined): void {
    const row = was?.row ?? item.id
    const shown = this.rowAt(row)
    // What streamed stays when the event itself carries no text.
    const text = item.text || (shown?.kind === 'text' ? shown.text : '')
    // The row has the words; the item is kept without a second copy of them.
    this.devs.set(item.id, { row, item: { ...item, text: undefined }, seen: this.now() })
    const live = item.status === 'started'
    if (live) this.open.set(row, item.id)
    else this.open.delete(row)
    if (live && !was) this.movesOn()
    else if (!live && item.type === 'message' && this.turn?.id === item.turnId)
      this.doing.announces(leadOf(text))
    // A plan the agent's own plan mode handed back. A plan turn's last words become its plan
    // only when the turn ends with none (endTurn).
    // A plan that ended with no words isn't drawn as one (the turn's last words stand in).
    const plan = item.type === 'plan' && (live || text.trim()) ? ('native' as const) : undefined
    const turn = this.turn?.id === item.turnId ? this.turn : undefined
    // The agent went on after a failed step: that step was not cut off by a Stop.
    if (turn && item.status !== 'failed') delete turn.lastFailed
    if (turn?.plan && plan && !live) turn.planned = true
    else if (turn?.plan && item.role === 'assistant') turn.said = row
    this.put({ id: row, kind: 'text', text, ...(live ? { live } : {}), ...(plan ? { plan } : {}) })
  }

  private thought(item: Item, was: Dev | undefined): void {
    const row = was?.row ?? item.id
    const seen = was?.seen ?? this.now()
    const watched = was ? was.watched === true : !this.quiet
    const live = item.status === 'started'
    // What streamed stays when the event itself carries no text; a finished think's words are
    // in its row alone.
    const text = item.text || was?.item.text
    this.devs.set(item.id, {
      row,
      item: { ...item, text: live ? text : undefined },
      seen,
      watched,
      told: this.now(),
    })
    this.dirty.delete(item.id)
    if (live) this.open.set(row, item.id)
    else this.open.delete(row)
    if (live && !was) this.movesOn()
    if (this.turn?.id === item.turnId && item.status !== 'failed') delete this.turn.lastFailed
    // How long it thought: what the agent says, else what this window watched (not a log's).
    const ms = live ? 0 : (item.durationMs ?? (was?.watched ? this.now() - seen : 0))
    this.put({
      id: row,
      kind: 'thinking',
      ...(live ? { live } : {}),
      ...(ms > 0 ? { ms } : {}),
      ...keptThought(text),
    })
    this.aboutNow(row, live, text)
  }

  /** The line over the chat box says what a think is about, while it thinks and no step runs:
      the newest heading of what it wrote, when it writes any. */
  private aboutNow(row: string, live: boolean, text: string | undefined): void {
    if (!live) this.doing.ended(row)
    else {
      const about = text ? thoughtAbout(text) : ''
      if (!about) return
      this.doing.thinks(row, about)
    }
    this.tellDoing()
  }

  /** The last script the agent ran its tools from, while none of what it started has come. */
  private script?:
    { item: string; row: string; turn: string; started: (step: Item) => boolean } | undefined

  /** The row of a step that a new one says all of: the script that started it, or the last look
      at work under way when this is the next one and that saw nothing. The new step stands in
      it, so nothing of the chat has to be told again. */
  private takesOver(item: Item): string | undefined {
    const now = item.type === 'tool_call' ? toolRow(item.id, item, this.cwd) : undefined
    if (now && isPoll(now)) {
      const last = this.items.at(-1)
      if (last?.kind !== 'tool' || last.state !== 'done' || last.title !== now.title)
        return undefined
      if (!isPoll(last) || !sawNothing(last.output)) return undefined
      return this.leaves(this.steps.get(last.id) ?? last.id, last.id)
    }
    const { script } = this
    const own = script?.turn === item.turnId && script.started(item)
    // Another command beside it leaves it waiting for its own.
    if (own || item.type !== 'command') this.script = undefined
    return script && own ? this.leaves(script.item, script.row) : undefined
  }

  /** A step without a row from now on: what is still told of it changes none. */
  private leaves(step: string, row: string): string | undefined {
    const dev = this.devs.get(step)
    if (!dev || !this.at.has(row)) return undefined
    dev.inside = true
    this.dirty.delete(step)
    return row
  }

  /** The row of a new step: the one its question has, else that of a step it takes over. */
  private rowOfNew(item: Item): string {
    const asked = this.rowOfAsk(item)
    const taken = this.takesOver(item)
    if (!asked || !taken || asked === taken) return asked ?? taken ?? item.id
    this.doing.ended(taken)
    if (this.drop(taken) && !this.quiet) this.resetOwed = true
    return asked
  }

  /** A command, a change, a tool call. */
  private did(item: Item, was: Dev | undefined): void {
    if (was?.inside) {
      was.item = { ...was.item, status: item.status }
      // A script that broke after the step that has its row now: no other row says so.
      const now = this.rowAt(was.row)
      const broken =
        now?.kind === 'tool' && now.state !== 'failed' && now.state !== 'denied'
          ? brokenScript(item)
          : undefined
      if (broken) this.did(broken, this.devs.get(broken.id))
      return
    }
    const row = was?.row ?? this.rowOfNew(item)
    // A tool's event without text keeps what streamed (its output so far).
    const { shortened } = was?.item ?? {}
    const said =
      !item.text && was?.item.text
        ? { ...item, text: was.item.text, ...(shortened ? { shortened } : {}) }
        : item
    // It began when it was first heard of, whatever an update of it says. Only a helper that
    // had to wait for its start began later, and the server's row of it says when.
    const kept = {
      ...said,
      ...(was && !yetToStart(was.item.subagent) ? { createdAt: was.item.createdAt } : {}),
      // Nor does an end that no longer names the command take it from the row.
      ...(item.type === 'command' && !item.command && was?.item.command
        ? { command: was.item.command }
        : {}),
    }
    const dev: Dev = { row, item: kept, seen: was?.seen ?? this.now() }
    // Only one that is asked about has a row, until it is done.
    if (keepsQuietly(kept) && !(kept.status === 'started' && this.at.has(row))) {
      this.devs.set(item.id, dev)
      this.dirty.delete(item.id)
      if (this.drop(row) && !this.quiet) this.resetOwed = true
      this.doingNow(toolRow(row, kept, this.cwd))
      return
    }
    if (was?.counted) dev.counted = true
    if (was?.page) dev.page = was.page
    // One pass for both: an edit's diff is read once (mergeFiles copies what it keeps).
    const madeRows = this.stepRows(dev)
    const nextIds = new Set(madeRows.map((one) => one.id))
    for (const oldId of was?.rows ?? []) {
      if (oldId === row || nextIds.has(oldId)) continue
      if (this.drop(oldId) && !this.quiet) this.resetOwed = true
      this.steps.delete(oldId)
    }
    dev.rows = madeRows.length > 1 ? madeRows.map((one) => one.id) : undefined
    this.devs.set(item.id, dev)
    for (const one of madeRows) this.steps.set(one.id, item.id)
    this.dirty.delete(item.id)
    if (kept.status === 'started') this.open.set(row, item.id)
    else this.open.delete(row)
    const turn = this.turn?.id === item.turnId ? this.turn : undefined
    if (turn) {
      if (kept.status !== 'failed') delete turn.lastFailed
      else
        for (const one of madeRows)
          if (!turn.lastFailed?.includes(one.id)) (turn.lastFailed ??= []).push(one.id)
    }
    if (kept.type === 'file_change' && kept.status === 'completed' && !dev.counted) {
      dev.counted = true
      const files = madeRows.flatMap((one) => (one.file ? [one.file] : []))
      if (files.length > 0 && this.turn) this.turn.files = mergeFiles(this.turn.files, files)
    }
    const primary = this.asking(madeRows[0]!)
    const started = startedBy(kept)
    if (started && (!was || !startedBy(was.item)))
      this.script = { item: item.id, row, turn: item.turnId, started }
    this.put(primary)
    for (const extra of madeRows.slice(1))
      this.put(primary.state === 'denied' ? { ...extra, state: 'denied' } : extra)
    this.doingNow(primary, kept.timeoutMs)
    if (kept.subagent && kept.subagent.state !== 'running') this.closeAllowed()
  }

  /** Helpers can go on after their turn. With the last of them, what they were allowed is over,
      too: no step of the chat shows it, and there is no turn whose end would close it. */
  private closeAllowed(): void {
    if (this.turn || this.asks.size === 0) return
    if (this.items.some((one) => one.kind === 'tool' && one.helper?.state === 'running')) return
    for (const [id, ask] of this.asks) {
      const item = ask.own && ask.row ? this.rowAt(ask.row) : undefined
      if (item?.kind !== 'tool' || item.state !== 'running') continue
      this.put({ ...item, state: 'done' })
      this.doing.ended(item.id)
      this.asks.delete(id)
      this.askRows.delete(item.id)
    }
    this.tellDoing()
  }

  /** What the line of the turn under way names (doing.ts). Told only when a step starts or
      ends or the agent begins to write or think, never per streamed piece. */
  private readonly doing = new Doing()
  private doingNow(shown: ToolRow, limit?: number): void {
    if (shown.state === 'running')
      this.doing.runs(shown.id, {
        words: doingOf(shown, this.cwd),
        helper: shown.helper !== undefined,
        ...(shown.tool === 'run' && shown.at !== undefined && limit !== undefined
          ? { began: shown.at, limit }
          : {}),
      })
    else {
      const { at, ms, state } = shown
      const end = at !== undefined && ms !== undefined ? at + ms : this.now()
      this.doing.ended(shown.id, state === 'asking' ? undefined : end)
    }
    this.tellDoing()
  }

  private movesOn(): void {
    this.doing.movesOn()
    this.tellDoing()
  }

  private tellDoing(): void {
    const { words: doing, overdue } = this.doing
    const late = (this.info.overdue ?? 0) !== overdue
    if (late || (this.info.doing ?? '') !== doing)
      this.tell({ doing, ...(late ? { overdue } : {}) })
  }

  /** Nothing runs: a turn starts, or ended. */
  private atRest(): Pick<ChatInfo, 'doing' | 'overdue'> {
    this.doing.clear()
    return { doing: '', ...(this.info.overdue ? { overdue: 0 } : {}) }
  }

  /** A row as it stands while an ask about it is open: asking, with all that it wants to be
      allowed and "don't ask again". Every way a row is told again goes through here, so what
      stands over Allow doesn't change with what the step says meanwhile. */
  private asking(row: ToolRow): ToolRow {
    const ask = this.asks.get(this.askRows.get(row.id) ?? '')
    if (!ask) return row
    if (ask.state === 'open') {
      const { request } = ask
      const all = this.wants(request, row)
      const outsideDetail =
        row.tool === 'edit' && row.file?.path && OUTSIDE.test(row.file.path)
          ? { detail: row.file.path }
          : {}
      const shownRow = turnWide(
        { ...row, ...outsideDetail, ...all, state: 'asking', always: ALWAYS },
        request,
      )
      markAskRow(shownRow, request.id)
      return shownRow
    }
    if (ask.state === 'denied') return { ...row, state: 'denied' }
    return row
  }

  /** What an ask about a tool call wants to be allowed, as far as its row doesn't say it: the
      call's input, from the ask or, where that came without it or cut, from the call's own
      step. With neither whole, the ask's text as it came, and that there is more. For a
      multi-file edit, lists every affected file so the approval card names them all. A step
      told before its ask may say less than that (only its tool's name, or no folder that is to
      be allowed): then the ask's own command or place. */
  private wants(request: ApprovalRequest, row: ToolRow): { detail?: string; full?: string } {
    const own = this.devs.get(this.steps.get(row.id) ?? '')?.item
    if (request.kind === 'command' && own?.type === 'command') {
      const command = request.command?.trim()
      if (!command || command === own.command?.trim()) return {}
      return { ...commandWords(command, this.cwd), full: command }
    }
    if (request.kind === 'file_change') return this.wantsFiles(request, own)
    const call = askedCall(request)
    if (!call) return {}
    const input = own?.type === 'tool_call' ? parseToolCall(own.text).args : undefined
    const args = call.args ?? (Array.isArray(input) ? undefined : input)
    if (args) return askedWith(args, row.detail, this.cwd)
    const full = [call.rest, call.cut ? INPUT_CUT : '', request.command?.trim() ?? '']
      .filter(Boolean)
      .join('\n')
    return full ? { full } : {}
  }

  /** Every file of an edit's step, and what its ask names besides them. */
  private wantsFiles(
    request: ApprovalRequest,
    step: Item | undefined,
  ): { detail?: string; full?: string } {
    if (step?.type !== 'file_change') return {}
    const paths = new Map<string, string>()
    const keyOf = (path: string) => shown(path, this.cwd).replace(/\\/g, '/').toLowerCase()
    const add = (path: string) => {
      const key = keyOf(path)
      if (key && !paths.has(key)) paths.set(key, shown(path, this.cwd))
    }
    if (step.text) {
      headerPaths(step.text).forEach(add)
      parseDiff(step.text, false).forEach((file) => add(file.path))
    }
    // Of one file the step's own path: a diff's header can lack the "/" one outside starts with.
    if (paths.size < 2 && step.path) {
      paths.clear()
      add(step.path)
    }
    const asked = request.path?.trim() ?? ''
    // An ask can name several files at once ("a.ts, b.ts"), or say what is done to one.
    const list = asked.split(', ')
    const held = (one: string) => paths.has(keyOf(one))
    const more =
      !asked || held(asked) ? [] : list.some(held) ? list.filter((one) => !held(one)) : [asked]
    const all = [...paths.values(), ...more.map((one) => shown(one, this.cwd))].filter(Boolean)
    return {
      // The step names none: its row would say that a file changes, and not which.
      ...(paths.size === 0 && all[0] ? { detail: all[0] } : {}),
      ...(all.length > 1 ? { full: all.join('\n') } : {}),
    }
  }

  /** Tools and thinks whose text streamed since they were last told: told again, once each.
      `soon`: a long output told less than OUTPUT_MS ago, or a think told less than THOUGHT_MS
      ago, waits for a later call. */
  private rebuildDirty(soon = false): void {
    if (this.dirty.size === 0) return
    for (const id of this.dirty) {
      const dev = this.devs.get(id)
      const shown = dev && this.rowAt(dev.row)
      const now = this.now()
      if (dev && shown?.kind === 'thinking') {
        if (soon && now - (dev.told ?? 0) < THOUGHT_MS) continue
        dev.told = now
        this.put({ ...shown, ...keptThought(dev.item.text) })
        this.aboutNow(dev.row, shown.live === true, dev.item.text)
      } else if (dev) {
        if (soon && dev.told !== undefined && now - dev.told < OUTPUT_MS) continue
        const madeRows = this.stepRows(dev)
        const row = this.asking(madeRows[0]!)
        // A command keeps its end, which goes on changing; anything else keeps its start.
        if (row.cut && dev.item.type === 'command') dev.told = now
        else if (row.cut) dev.full = true
        this.put(row)
        for (const extra of madeRows.slice(1))
          this.put(row.state === 'denied' ? { ...extra, state: 'denied' } : extra)
      }
      this.dirty.delete(id)
    }
  }

  /* ---------- Turns ---------- */

  private endTurn(
    id: string,
    status: 'completed' | 'interrupted' | 'failed',
    completedAt: number | undefined,
    error?: string,
  ): void {
    const rowId = `turn:${id}`
    // Said already (a chat's error ended it): the end itself adds nothing.
    if (this.at.has(rowId)) {
      if (this.turn?.id === id) this.turn = undefined
      this.lengthOf(rowId, completedAt)
      return
    }
    const turn = this.turnFor(id)
    this.rebuildDirty()
    const state = status === 'completed' ? 'done' : status === 'interrupted' ? 'stopped' : 'failed'

    const from = turn.startedAt ?? turn.firstAt
    const to = completedAt ?? (this.quiet ? turn.lastAt : this.now())
    this.closeOpen(state, to)
    // A step a Stop cut off did not fail: it ends with no note, and the turn's line says it
    // was stopped. A row has no stopped state of its own (host-contracts ChatItem).
    if (state === 'stopped') {
      for (const row of turn.lastFailed ?? []) {
        if (turn.failedBeforeStop?.includes(row)) continue
        const item = this.rowAt(row)
        if (item?.kind !== 'tool' || item.state !== 'failed') continue
        const helper = item.helper ? { helper: endedWithTurn(item.helper, 'stopped', to) } : {}
        this.put({ ...item, state: 'done', ...helper })
      }
    }
    this.closeAsks(state === 'done', state === 'stopped')
    // A plan turn that ended well with no plan of its own: its last words are the plan, a
    // plain one where the agent has no plan mode and was only told to plan.
    if (turn.plan && !turn.planned && state === 'done' && turn.said) {
      const said = this.rowAt(turn.said)
      if (said?.kind === 'text')
        this.put({ ...said, plan: turn.plan === 'instructed' ? 'plain' : 'native' })
    }

    const ms = from !== undefined && to !== undefined ? Math.max(0, to - from) : 0
    const files = turn.diff?.diff ? this.shownFiles(filesOfTurn(turn.diff)) : written(turn)
    if (!turn.diff?.diff) this.countedBySteps.add(id)
    // What a turn that began on an older page used before this one isn't known here.
    const tokens = this.inside === id ? 0 : this.info.tokens.out - turn.out
    const why = error ?? turn.error
    // The error a turn ends on is said once, on the turn's line with its Try again, not also
    // as the note it first came as. A log being replayed reaches the window whole anyway.
    if (state === 'failed' && why && turn.errorRow) {
      const note = this.rowAt(turn.errorRow)
      if (note?.kind === 'notice' && note.text === why && this.drop(turn.errorRow) && !this.quiet)
        this.resetOwed = true
    }
    this.put(
      this.withChecks({
        id: rowId,
        kind: 'turn',
        state,
        ms,
        ...(to !== undefined ? { ended: to } : {}),
        ...(tokens > 0 ? { tokens } : {}),
        files,
        ...(state === 'failed' && why ? { error: why } : {}),
        ...(readElsewhere(id) ? { elsewhere: true } : {}),
      }),
    )
    this.turn = undefined
    this.untimed =
      this.quiet && completedAt === undefined && from !== undefined ? { rowId, from } : undefined
    this.tell({
      ...this.atRest(),
      since: 0,
      turns: this.info.turns + 1,
      worked: this.info.worked + ms,
      files: mergeFiles(this.info.files, files),
    })
  }

  /** Read back from its log, a turn that ended on the chat's error learns how long it ran only
      from the end that follows: live, the clock said it. */
  private lengthOf(rowId: string, completedAt: number | undefined): void {
    const ended = this.untimed
    if (ended?.rowId !== rowId || completedAt === undefined) return
    this.untimed = undefined
    const row = this.rowAt(rowId)
    if (row?.kind !== 'turn') return
    const ms = Math.max(0, completedAt - ended.from)
    this.put({ ...row, ms, ended: completedAt })
    this.tell({ worked: this.info.worked + ms - row.ms })
  }

  /**
   * A saved chat says nothing of the end of a turn its app was closed on. The rows of one saved
   * turn stand together, so it is over where another turn (`next`) begins, or its page ends.
   */
  private endUnended(next?: string): void {
    const turn = this.turn
    if (!turn || turn.id === next || !readElsewhere(turn.id)) return
    this.endTurn(turn.id, 'interrupted', turn.lastAt)
  }

  /** What a turn left open is closed: nothing is written, thought or run any more. */
  private closeOpen(state: TurnRow['state'], at?: number): void {
    for (const [row, itemId] of this.open) {
      const targets = (itemId !== undefined ? this.devs.get(itemId)?.rows : undefined) ?? [row]
      for (const target of targets) {
        const item = this.rowAt(target)
        if (!item) continue
        if (item.kind === 'text' || item.kind === 'thinking') {
          const { live: _live, ...rest } = item
          this.put(rest)
        } else if (item.kind === 'tool' && item.state === 'running') {
          // A helper whose call was still open doesn't run on either.
          const how = state === 'stopped' ? 'stopped' : 'failed'
          const helper = item.helper ? { helper: endedWithTurn(item.helper, how, at) } : {}
          this.put({ ...item, state: state === 'stopped' ? 'done' : 'failed', ...helper })
        }
      }
    }
    this.open.clear()
  }

  /**
   * The asks are over with their turn: one nobody answered can't be answered now (the host
   * marks it denied too); one that was allowed, and whose step never showed as an item of its
   * own, went the way the turn did. App asks (`app-ask-`) intentionally outlive their turn and
   * stay open until explicitly resolved.
   */
  private closeAsks(well: boolean, stopped = false): void {
    for (const [id, ask] of [...this.asks]) {
      if (isAppAsk(id) && ask.state === 'open') continue
      const item = ask.row ? this.rowAt(ask.row) : undefined
      if (item?.kind === 'tool') {
        const { always: _always, ...rest } = item
        if (item.state === 'asking') {
          this.put({ ...rest, state: 'denied' })
          const step = ask.own ? undefined : this.devs.get(this.steps.get(item.id) ?? '')
          for (const extraId of step?.rows ?? []) {
            if (extraId === item.id) continue
            const extra = this.rowAt(extraId)
            if (extra?.kind === 'tool' && extra.state === 'running')
              this.put({ ...extra, state: 'denied' })
          }
        } else if (ask.own && item.state === 'running')
          this.put({ ...rest, state: well || stopped ? 'done' : 'failed' })
      }
      this.asks.delete(id)
      if (ask.row !== undefined && this.askRows.get(ask.row) === id) this.askRows.delete(ask.row)
    }
  }

  /**
   * A turn's change that came after its end: the server works it out from the turn's
   * checkpoint then, for an agent that reports none of its own. It knows which files were
   * there before, which the agent's own items may not (a whole-file Write reads as a new
   * file), so the turn's card and the chat's count go by it. An empty one (the change was
   * undone since) leaves the files on the card, which then no longer count for the chat;
   * one put back counts again.
   */
  private diffAfterEnd(event: TurnDiff): void {
    const { turnId, diff } = event
    const rowId = `turn:${turnId}`
    const row = this.rowAt(rowId)
    if (row?.kind !== 'turn') return
    if (!diff) {
      if (row.undone) return
      this.put({ ...row, undone: true })
      this.tell({ files: dropFiles(this.info.files, row.files) })
      return
    }
    const files = this.shownFiles(filesOfTurn(event))
    if (files.length === 0) return
    this.countedBySteps.delete(turnId)
    const { undone, ...was } = row
    this.put({ ...was, files })
    // Undone, the ones on its card are out of the chat's count already.
    const others = undone ? this.info.files : dropFiles(this.info.files, row.files)
    this.tell({ files: mergeFiles(others, files) })
    this.countRows(turnId, files)
  }

  /**
   * The turn's file rows say the same as its card once the checkpoint's change is known.
   * Only a file with one row in the turn: with several, the checkpoint's counts belong to
   * all of them together and no one row can take them.
   */
  private countRows(turnId: string, files: ChatFile[]): void {
    const rows = new Map<string, string[]>()
    for (const dev of this.devs.values()) {
      if (dev.item.turnId !== turnId || dev.item.type !== 'file_change') continue
      for (const rowId of dev.rows ?? [dev.row]) {
        const row = this.rowAt(rowId)
        if (row?.kind !== 'tool' || !row.file) continue
        const at = files.find((file) => samePath(file.path, row.file!.path))
        if (at) rows.set(at.path, [...(rows.get(at.path) ?? []), rowId])
      }
    }
    for (const [path, ids] of rows) {
      const file = files.find((one) => one.path === path)
      const row = ids.length === 1 ? this.rowAt(ids[0]!) : undefined
      if (!file || row?.kind !== 'tool' || !row.file) continue
      const { created: _created, ...was } = row.file
      this.put({
        ...row,
        file: {
          ...was,
          added: file.added,
          removed: file.removed,
          ...(file.created ? { created: true } : {}),
        },
      })
    }
  }

  private shownFiles(files: ChatFile[]): ChatFile[] {
    return files.map((file) => ({ ...file, path: shown(file.path, this.cwd) }))
  }

  /** A turn the app's closing cut off: marked so (its card offers to go on), in place of the
      server's notice, which says the same. */
  private cutOff(rowId: string): void {
    const row = this.rowAt(rowId)
    if (row?.kind === 'turn') this.put({ ...row, cut: true })
    this.neverAllowed(rowId.slice('turn:'.length))
  }

  /** The chat failed: it says so, what was open is closed, and the turn ends on it. A turn
      under way says it on its own line (endTurn); with none, a note does. */
  private failed(message: string, seq: number | undefined): void {
    const underWay = this.turn !== undefined && !this.at.has(`turn:${this.turn.id}`)
    // Said right above already, as a note or as how the turn ended: once is enough.
    const last = this.items[this.lastShown()]
    const told =
      this.lineBefore(this.items.length)?.text === message ||
      (last?.kind === 'turn' && last.error === message)
    // Named by its place in the log: an older page has notes of its own (`prepend`).
    if (!underWay && !told) {
      const id = `error:${seq ?? `n${++this.errors}`}`
      this.put({ id, kind: 'notice', text: message, tone: 'warn' })
    }
    for (const [id, question] of this.questions) {
      const item = question.row ? this.rowAt(question.row) : undefined
      if (item?.kind === 'question' && item.state === 'open')
        this.put({ ...item, state: 'skipped' })
      this.questions.delete(id)
    }
    this.questionRows.clear()
    if (this.turn) this.endTurn(this.turn.id, 'failed', undefined, message)
    else this.closeAsks(false)
  }

  private used(usage: Usage): void {
    const counted =
      usage.inputTokens !== 0 ||
      usage.cachedInputTokens !== 0 ||
      usage.outputTokens !== 0 ||
      usage.reasoningTokens !== 0
    const info: Partial<ChatInfo> = {}
    // A report with a window says how full the context is, unless its numbers are the
    // session's running totals (or more than the window holds): those are spend, not context.
    // The classic client reads it the same way (thread-store.ts).
    const window = usage.contextWindow
    if (window !== undefined && usage.totalTokens <= window && !(usage.cumulative && counted))
      info.context = { used: usage.totalTokens, max: window }
    if (counted) {
      const { tokens } = this.info
      info.tokens = usage.cumulative
        ? { in: usage.inputTokens, out: usage.outputTokens, cached: usage.cachedInputTokens }
        : {
            in: tokens.in + usage.inputTokens,
            out: tokens.out + usage.outputTokens,
            cached: tokens.cached + usage.cachedInputTokens,
          }
    }
    if (usage.costUsd !== undefined)
      info.cost = usage.cumulative ? usage.costUsd : this.info.cost + usage.costUsd
    if (usage.model) info.model = usage.model
    if (Object.keys(info).length > 0) this.tell(info)
  }

  /* ---------- Asks ---------- */

  /** The running step an ask is about, if it shows as an item already. Matches by item ID first
      (Codex approvals carry the item's id without a file path), then by command/path/call. */
  private stepOf(request: ApprovalRequest): string | undefined {
    for (const [row, id] of this.open) {
      if (id !== request.id || this.askRows.has(row)) continue
      const item = this.devs.get(id)?.item
      if (item && matchesApprovalKind(request, item)) return row
    }
    const call = askedCall(request)
    for (const [row, id] of this.open) {
      const item = id === undefined ? undefined : this.devs.get(id)?.item
      if (item && !this.askRows.has(row) && asksFor(request, item, call)) return row
    }
    return undefined
  }

  /** The steps the app's closing cut off while they were still asked about: nobody said yes, so
      they did not run, and must not look like ones that did. */
  private neverAllowed(turn: string): void {
    const taken = new Set<string>()
    for (const { request, row } of this.unanswered) {
      const call = askedCall(request)
      const about = ([id, { item }]: [string, Dev]) =>
        item.turnId === turn &&
        item.status === 'failed' &&
        !ran(item) &&
        !taken.has(id) &&
        ((id === request.id && matchesApprovalKind(request, item)) || asksFor(request, item, call))
      const step = [...this.devs].find(about)
      if (step) taken.add(step[0])
      const rows = step ? (step[1].rows ?? [step[1].row]) : row === undefined ? [] : [row]
      for (const one of rows) {
        const item = this.rowAt(one)
        if (item?.kind === 'tool') this.put({ ...item, state: 'denied' })
      }
    }
    this.unanswered = []
  }

  /** An ask's own row that a step now starting is about: the step takes the row over. Matches by
      item ID first, then by command/path/call. */
  private rowOfAsk(item: Item): string | undefined {
    if (item.type !== 'command' && item.type !== 'file_change' && item.type !== 'tool_call')
      return undefined
    const byId = this.asks.get(item.id)
    if (
      byId &&
      byId.own &&
      byId.row &&
      byId.state !== 'denied' &&
      matchesApprovalKind(byId.request, item)
    ) {
      byId.own = false
      return byId.row
    }
    for (const ask of this.asks.values()) {
      if (!ask.own || !ask.row || ask.state === 'denied') continue
      const { request } = ask
      const call = item.type === 'tool_call' ? askedCall(request) : undefined
      const same =
        item.type === 'command'
          ? request.kind === 'command' &&
            !!request.command &&
            item.command?.trim() === request.command.trim()
          : item.type === 'file_change'
            ? request.kind === 'file_change' &&
              !!request.path &&
              !!item.path &&
              samePath(item.path, request.path)
            : !!call && sameCall(item, call)
      if (!same) continue
      ask.own = false
      return ask.row
    }
    return undefined
  }

  private ownRow(id: string, request: ApprovalRequest): ToolRow {
    // An ask about one tool call reads as that call's row will: what it does, to what.
    const call = askedCall(request)
    if (call) {
      return {
        id,
        kind: 'tool',
        name: call.name,
        ...describe(call.name, call.args, this.cwd),
        state: 'asking',
        always: ALWAYS,
      }
    }
    const detail =
      request.kind === 'file_change'
        ? shown(request.path ?? '', this.cwd)
        : oneLine(request.reason ?? '') || shown(request.path ?? '', this.cwd)
    return {
      id,
      kind: 'tool',
      tool: request.kind === 'command' ? 'run' : request.kind === 'file_change' ? 'edit' : 'other',
      name: request.kind,
      title:
        request.kind === 'command'
          ? TOOL.run
          : request.kind === 'file_change'
            ? TOOL.edit
            : EXTRA_ACCESS,
      ...(request.kind === 'command'
        ? commandWords(request.command, this.cwd)
        : {
            ...(detail ? { detail } : {}),
            // All that a request for more access asks for, and its reason when that was cut.
            ...(request.kind === 'permissions' ? this.accessOf(request, detail) : {}),
          }),
      state: 'asking',
      always: ALWAYS,
      // Why the agent says it needs it, in its words. Claude Code gives the command itself for one
      // that nobody described: once is enough.
      ...(request.kind !== 'permissions' && request.reason?.trim() !== request.command?.trim()
        ? clip(request.reason)
        : {}),
    }
  }

  /** All that a request for more access says: what it asks for, after its reason when the row
      shows only the reason's start. */
  private accessOf(request: ApprovalRequest, detail: string): { full?: string } {
    const reason = request.reason?.trim() ?? ''
    const full = [reason === detail ? '' : reason, request.command?.trim() ?? '']
      .filter(Boolean)
      .join('\n')
    return full ? { full } : {}
  }

  /** The folder a new chat's agent works in, once the server made it (a chat with no project
      starts without one): its rows read paths from it from then on. */
  useFolder(folder: string): void {
    if (!this.cwd) this.cwd = folder
  }

  private asked(request: ApprovalRequest): void {
    const existing = this.asks.get(request.id)
    if (existing) {
      // Ignore duplicates only while the same question is still open; a retried command
      // reusing its itemId after an answer is a new question.
      if (existing.state === 'open') return
      this.asks.delete(request.id)
    }
    // Drop any prior row binding left behind by an earlier answered/replayed ask with this id.
    for (const [askRow, askId] of [...this.askRows]) {
      if (askId === request.id) this.askRows.delete(askRow)
    }
    // In a log the ask is only noted: most were answered long ago, and how isn't recorded.
    // Those still open when the log ends get their rows then (showOpenAsks).
    if (this.quiet) {
      this.asks.set(request.id, { request, own: true, state: 'open' })
      return
    }
    this.showAsk(request)
  }

  private showAsk(request: ApprovalRequest): void {
    const step = this.stepOf(request)
    const row = step ?? `ask:${request.id}`
    const existingAt = step === undefined ? this.at.get(row) : undefined
    const behindTurn =
      existingAt !== undefined &&
      this.items.slice(existingAt + 1).some((one) => one.kind === 'turn')
    this.asks.set(request.id, { request, row, own: step === undefined, state: 'open' })
    this.askRows.set(row, request.id)
    const item = step === undefined ? undefined : this.rowAt(step)
    this.put(this.asking(item?.kind === 'tool' ? item : this.ownRow(row, request)))
    // A standalone ask re-announced after its turn ended (e.g. a background sub-agent) moves to
    // the chat's end so live matches replay and the card stays in sight after the turn's answer.
    if (behindTurn) this.toEnd(row)
  }

  /** Asks that ended without an answer, as far as the log tells, until it says why. Servers
      before 22 December wrote no time for an answer either: anything the turn did after one
      (CLOSES_OVER) says that it was answered. */
  private unanswered: Ask[] = []

  private showOpenAsks(): void {
    for (const [id, ask] of [...this.asks]) {
      if (ask.row || ask.state !== 'open') continue
      this.asks.delete(id)
      this.showAsk(ask.request)
    }
    for (const question of this.questions.values()) if (!question.row) this.showQuestion(question)
  }

  /** The row an answered ask goes back to: the step's own state, or running for its own row.
      `at`: when it was answered. */
  private afterAsk(ask: Ask, allow: boolean, at = this.now()): void {
    const item = ask.row ? this.rowAt(ask.row) : undefined
    if (item?.kind !== 'tool') return
    const { always: _always, ...rest } = item
    const step = ask.own ? undefined : this.devs.get(this.steps.get(item.id) ?? '')
    if (!allow) {
      this.doing.ended(item.id)
      this.tellDoing()
      this.put({ ...rest, state: 'denied' })
      for (const extraId of step?.rows ?? []) {
        if (extraId === item.id) continue
        const extra = this.rowAt(extraId)
        if (extra?.kind === 'tool') this.put({ ...extra, state: 'denied' })
      }
      return
    }
    // More access was all it asked for: it has it, and nothing runs by that.
    if (ask.own && ask.request.kind === 'permissions' && !askedCall(ask.request)) {
      this.put({ ...rest, state: 'done' })
      return
    }
    // It runs from then on: the time it waited for the answer is none of its own.
    if (step) {
      step.item = { ...step.item, createdAt: at }
      const madeRows = this.stepRows(step)
      for (const one of madeRows) this.put(one)
      this.doingNow(madeRows[0]!, step.item.timeoutMs)
      return
    }
    const running: ToolRow = { ...rest, state: 'running', at }
    this.put(running)
    this.doingNow(running)
  }

  /** `at`: when, where the server says it. `by`: the mode that allowed it (`null`: one the
      server didn't name), not the person. */
  private askResolved(id: string, at: number | undefined, by?: ApprovalMode | null): void {
    const ask = this.asks.get(id)
    if (!ask) return
    // An answer has its time (contracts): without one, the server closed over the question.
    if (at === undefined && by === undefined && ask.state === 'open') this.unanswered.push(ask)
    // Allowed by the mode the person chose, not by their own Allow: a quiet line says so, in
    // a log too, where it stands after the step it allowed.
    if (by !== undefined) {
      const text = allowedBy(by ?? undefined)
      // Every ask that was open when the mode was chosen is answered at once: said once.
      if (this.lineBefore(this.items.length)?.text !== text)
        this.put({ id: `mode:${id}`, kind: 'notice', text, of: 'allowed' })
    }
    if (!ask.row) {
      this.asks.delete(id)
      // In a log: the step it was about, if that runs, does so from the answer on.
      const row = at === undefined ? undefined : this.stepOf(ask.request)
      if (row === undefined) return
      this.askRows.set(row, id)
      this.afterAsk({ ...ask, row, own: false }, true, at)
      return
    }
    // Answered here: the row says so already. Answered elsewhere: how isn't said, so the
    // step is taken to go on, and what it then does shows.
    if (ask.state === 'open') {
      ask.state = 'resolved'
      this.afterAsk(ask, true, at)
    }
    // A Stop takes back what its helpers still ask for, which can be told after their end.
    this.closeAllowed()
  }

  private reviewed(review: ApprovalReview): void {
    const state: ToolRow['state'] =
      review.status === 'in_progress'
        ? 'running'
        : review.status === 'approved'
          ? 'done'
          : review.status === 'denied'
            ? 'denied'
            : 'failed'
    const said = [review.riskLevel ? risk(review.riskLevel) : '', review.rationale ?? '']
      .filter(Boolean)
      .join('\n')
    this.put({
      id: `review:${review.id}`,
      kind: 'tool',
      tool: 'other',
      name: 'review',
      title: TOOL.review,
      ...(review.description ? { detail: oneLine(review.description) } : {}),
      state,
      ...clip(said),
    })
  }

  /* ---------- Questions ---------- */

  private questioned(request: UserInputRequest): void {
    if (this.questions.has(request.id)) return
    const question: Question = { request }
    this.questions.set(request.id, question)
    if (!this.quiet) this.showQuestion(question)
  }

  private showQuestion(question: Question): void {
    const { request } = question
    const row = `q:${request.id}`
    question.row = row
    this.questionRows.set(row, request.id)
    const questions: ChatQuestion[] = request.questions.map((one) => ({
      question: one.question,
      ...(one.header ? { header: one.header } : {}),
      multi: one.multiSelect === true,
      options: (one.options ?? []).map((option) => ({
        label: option.label,
        ...(option.description && option.description !== option.label
          ? { detail: option.description }
          : {}),
      })),
      // Words of your own: where the agent takes them, and always where there's nothing to pick.
      ...(one.allowOther || !one.options?.length ? { other: true } : {}),
      ...(one.secret ? { secret: true } : {}),
    }))
    this.put({ id: row, kind: 'question', questions, state: 'open' })
  }

  /** `letGo`: nobody answered it, and the agent went on by itself. That stays in the chat, also
      when it is read back: what the agent decided is in its next words. */
  private questionResolved(id: string, letGo?: QuestionRow['letGo']): void {
    const question = this.questions.get(id)
    if (!question) return
    this.questions.delete(id)
    if (letGo && !question.row) this.showQuestion(question)
    if (!question.row) return
    this.questionRows.delete(question.row)
    const item = this.rowAt(question.row)
    // Answered here it says how already; answered elsewhere, what was picked isn't told.
    if (item?.kind === 'question' && item.state === 'open')
      this.put({ ...item, state: 'answered', answers: {}, ...(letGo ? { letGo } : {}) })
  }

  /* ---------- Out ---------- */

  /** What's queued for the window since the last time. `reset`: rows went, which events
      can't say, so the window gets the chat whole (`history`). */
  drain(): { events: ChatEvent[]; reset: boolean } {
    this.rebuildDirty(true)
    const events = this.out
    const reset = this.resetOwed
    this.out = []
    this.resetOwed = false
    return { events, reset }
  }

  /** Whether anything is queued. */
  get pending(): boolean {
    return this.out.length > 0 || this.resetOwed || this.dirty.size > 0
  }

  /** The chat as it stands, as copies. */
  history(): { items: ChatItem[]; info: ChatInfo } {
    this.rebuildDirty()
    return { items: this.items.map((item) => this.handed(item)), info: { ...this.info } }
  }

  /* ---------- What the window does ---------- */

  /** A message of yours, shown at once; the server's copy takes its place under the same id. */
  addUser(id: string, parts: ShownPart[], at: number, queued: boolean): void {
    if (!this.devs.has(id)) this.sent.add(id)
    if (queued) this.waiting.add(id)
    this.put({ id, kind: 'user', at, parts, ...(queued ? { queued } : {}) })
  }

  /** Whether one of your messages is (still) waiting for the turn under way. */
  setQueued(id: string, queued: boolean): void {
    const item = this.rowAt(id)
    if (item?.kind !== 'user' || Boolean(item.queued) === queued) return
    if (queued) this.waiting.add(id)
    else this.waiting.delete(id)
    const { queued: _queued, ...rest } = item
    this.put(queued ? { ...rest, queued } : rest)
  }

  /**
   * The messages waiting on the server for the turn under way, as it lists them. One the
   * window doesn't have yet (sent from another window) is shown waiting. Returns the rows
   * that wait here and aren't in the list any more: each either went to the agent (its copy
   * comes as an item with the same id) or was taken back elsewhere.
   */
  setQueue(queue: readonly QueuedTurn[]): string[] {
    const listed = new Set<string>()
    for (const turn of queue) {
      listed.add(turn.id)
      const item = this.rowAt(turn.id)
      if (!item) {
        this.waiting.add(turn.id)
        this.put({
          id: turn.id,
          kind: 'user',
          at: turn.createdAt,
          parts: userParts(turn),
          queued: true,
        })
      } else if (item.kind === 'user' && !this.devs.has(turn.id)) {
        if (!item.queued) this.setQueued(turn.id, true)
        // Shown as it was sent, its pictures have no path yet: the server's copy names where
        // each was saved, so Edit can put them back in the box (chat/Queued.tsx).
        const row = this.rowAt(turn.id)
        if (row?.kind === 'user') {
          // A phone can change the text in place while the same id waits.
          // Preserve local image previews until the computer sees a text edit.
          const edited = this.queuedText.has(turn.id) && this.queuedText.get(turn.id) !== turn.text
          const parts = edited ? userParts(turn) : withPaths(row.parts, turn)
          if (parts.some((part, at) => part !== row.parts[at])) this.put({ ...row, parts })
        }
      }
    }
    const left = [...this.listed].filter((id) => !listed.has(id) && this.waiting.has(id))
    this.queuedText = new Map(queue.map((turn) => [turn.id, turn.text]))
    this.listed = listed
    return left
  }

  /** Takes a row out. Events can't say that: the window gets the chat whole next. */
  removeItem(id: string): void {
    if (this.drop(id)) this.resetOwed = true
  }

  /** Takes a row out of the mirror's own rows; whether it was there. */
  private drop(id: string): boolean {
    const index = this.at.get(id)
    if (index === undefined) return false
    this.items.splice(index, 1)
    this.given.delete(id)
    this.waiting.delete(id)
    this.sent.delete(id)
    this.open.delete(id)
    this.reindex()
    return true
  }

  /** Moves a row to the chat's end. Events can't say that: the window gets the chat whole. */
  /**
   * A move to another agent is recorded before the message that asked for it reaches the
   * server, but that message is already shown: the line goes above it, where reading the chat
   * again puts it (the switch line stood under the message it was for while it happened).
   */
  private aboveUnsent(id: string): void {
    const index = this.at.get(id)
    if (index === undefined) return
    const start = this.unsentFrom(index)
    if (start === index) return
    this.items.splice(start, 0, ...this.items.splice(index, 1))
    this.reindex()
    this.resetOwed = true
  }

  /** Where the messages that end at `end` begin which are shown but not said by the server yet. */
  private unsentFrom(end: number): number {
    let start = end
    while (start > 0) {
      const before = this.items[start - 1]!
      if (!this.sent.has(before.id) || this.waiting.has(before.id)) break
      start -= 1
    }
    return start
  }

  private toEnd(id: string): void {
    const index = this.at.get(id)
    if (index === undefined || index === this.items.length - 1) return
    this.items.push(...this.items.splice(index, 1))
    this.reindex()
    this.resetOwed = true
  }

  private reindex(): void {
    this.at = new Map(this.items.map((item, index) => [item.id, index]))
  }

  /** Earlier rows of the chat (an older page of its log, already made into rows), put
      before what's here, with what they add to the chat's totals. The page's `checks` of
      turns that are further back still wait here for the page that has them. */
  prepend(
    items: ChatItem[],
    totals: Pick<ChatInfo, 'turns' | 'worked' | 'files'>,
    checks: ReadonlyMap<string, ChatCheck[]> = new Map(),
  ): void {
    // What's here is newer than the page: of the same check, this is how it stands.
    for (const [row, earlier] of checks)
      this.checks.set(row, (this.checks.get(row) ?? []).reduce(withCheck, earlier))
    const fresh = items
      .filter((item) => !this.at.has(item.id))
      .map((item) => (item.kind === 'turn' ? this.withChecks(item) : item))
    if (fresh.length > 0) {
      const all = fresh.concat(this.items)
      this.items.length = 0
      for (const item of all) this.items.push(item)
      this.reindex()
    }
    Object.assign(this.info, {
      turns: this.info.turns + totals.turns,
      worked: this.info.worked + totals.worked,
      files: mergeFiles(totals.files, this.info.files),
    })
    this.resetOwed = true
  }

  /**
   * An older page of the chat's log, read into a mirror of its own, goes before what's here.
   * A turn this began inside of goes on in it: its prompt has its place there, and the files
   * and open steps of that part are the turn's as well.
   */
  join(older: ChatMirror): void {
    const begun = older.turn
    if (begun && begun.id === this.inside) {
      const end = this.rowAt(`turn:${begun.id}`)
      if (end?.kind === 'turn') {
        older.closeOpen(end.state, end.ended)
        const files = this.countedBySteps.has(begun.id) ? written(begun) : []
        if (files.length > 0) {
          this.put({ ...end, files: mergeFiles(files, end.files) })
          if (!end.undone) this.info.files = mergeFiles(files, this.info.files)
        }
      } else if (this.turn?.id === begun.id) {
        this.turn.files = mergeFiles(begun.files, this.turn.files)
        for (const [row, item] of older.open) {
          const dev = item === undefined ? undefined : older.devs.get(item)
          if (item === undefined || !dev || this.at.has(row)) continue
          this.open.set(row, item)
          this.devs.set(item, dev)
        }
      }
    } else older.endUnended()
    for (const id of this.above) if (older.at.has(id)) this.drop(id)
    this.above = older.above
    this.inside = older.inside
    for (const [row, item] of older.steps) if (!this.steps.has(row)) this.steps.set(row, item)
    this.prepend(older.items, older.info, older.checks)
  }

  /**
   * The server's items behind a row whose text came shortened. For a turn's line and one of
   * its files, those of the steps that changed it.
   */
  shortened(id: string, file?: string): Array<{ row: string; item: string }> {
    const found: Array<{ row: string; item: string }> = []
    const add = (row: ChatItem | undefined) => {
      if (row?.kind === 'tool' && row.more)
        found.push({ row: row.id, item: this.steps.get(row.id) ?? row.id })
    }
    if (file === undefined) add(this.rowAt(id))
    else
      for (let index = (this.at.get(id) ?? 0) - 1; index >= 0; index -= 1) {
        const row = this.items[index]!
        if (row.kind === 'turn') break
        if (row.kind === 'tool' && row.file?.path === file) add(row)
      }
    return found
  }

  /** A step's whole text, in place of the part its row has. */
  whole(id: string, item: Item): void {
    const row = this.rowAt(id)
    if (row?.kind !== 'tool' || !row.more) return
    const itemId = this.steps.get(id) ?? id
    const dev = this.devs.get(itemId)
    const rebuilt = toolRows(dev?.row ?? itemId, item, this.cwd)
    if (rebuilt.length > 1) return this.wholePatch(itemId, rebuilt)
    const { more: _more, output: _output, cut: _cut, hunks: _hunks, full: _full, ...rest } = row
    const { output, cut, hunks, full } = rebuilt[0] ?? toolRow(id, item, this.cwd)
    this.put({
      ...rest,
      ...(full === undefined ? {} : { full }),
      ...(output === undefined ? {} : { output }),
      ...(cut === undefined ? {} : { cut }),
      ...(hunks === undefined ? {} : { hunks }),
    })
  }

  /** The same for a patch of several files. The log may have named only some of them, so each row
      is found by its file, not by its place, and the files without a row get theirs. */
  private wholePatch(itemId: string, rebuilt: ToolRow[]): void {
    const own = this.items.filter(
      (one): one is ToolRow => one.kind === 'tool' && (this.steps.get(one.id) ?? one.id) === itemId,
    )
    const ids: string[] = []
    for (const next of rebuilt) {
      const was = own.find((one) => one.file?.path === next.file?.path)
      if (was) {
        const { more: _more, output: _output, cut: _cut, hunks: _hunks, full: _full, ...rest } = was
        const { file, output, cut, hunks, full } = next
        this.put({
          ...rest,
          ...(file === undefined ? {} : { file }),
          ...(full === undefined ? {} : { full }),
          ...(output === undefined ? {} : { output }),
          ...(cut === undefined ? {} : { cut }),
          ...(hunks === undefined ? {} : { hunks }),
        })
        ids.push(was.id)
        continue
      }
      const id = this.at.has(next.id) ? `${next.id}:${next.file?.path ?? ''}` : next.id
      this.put({ ...next, id, state: own[0]?.state ?? next.state })
      this.steps.set(id, itemId)
      const before = this.at.get(ids.at(-1) ?? '')
      const place = before === undefined ? this.at.get(own[0]?.id ?? id)! : before + 1
      this.items.splice(place, 0, ...this.items.splice(this.at.get(id)!, 1))
      this.reindex()
      this.resetOwed = true
      ids.push(id)
    }
    const dev = this.devs.get(itemId)
    if (dev) dev.rows = ids
  }

  /** A line of the engine's own in the chat (a message that couldn't be sent, say). */
  note(id: string, text: string): void {
    this.put({ id, kind: 'notice', text, tone: 'warn' })
  }

  /** The line a move shows while it runs, above the message it is for; the server's own line
      takes its place when it comes (`apply`), or `endMove` takes it away. */
  startMove(id: string, text: string, above: string | undefined): void {
    this.moves.add(id)
    this.put({ id, kind: 'notice', text })
    const index = this.at.get(id)
    const target = above === undefined ? undefined : this.at.get(above)
    if (index === undefined || target === undefined || target > index) return
    this.items.splice(target, 0, ...this.items.splice(index, 1))
    this.reindex()
    this.resetOwed = true
  }

  endMove(id: string): void {
    if (this.moves.delete(id)) this.removeItem(id)
  }

  /** Words each "moved to another agent" line again, as `noticeText` says it now (the agents'
      list came after the chat was read). True when a line changed. */
  renameNotices(): boolean {
    let changed = false
    for (const id of this.notices) {
      const dev = this.devs.get(id)
      const notice = dev?.item.type === 'notice' ? dev.item.notice : undefined
      if (!dev || !notice) continue
      const index = this.at.get(dev.row)
      const row = index === undefined ? undefined : this.items[index]
      if (!row || row.kind !== 'notice') continue
      const text = this.noticeText(notice)
      if (row.text === text) continue
      this.put({ ...row, text })
      changed = true
    }
    return changed
  }

  patchInfo(info: Partial<ChatInfo>): void {
    this.tell(info)
  }

  /** The open ask a row stands for. */
  approvalOf(row: string): string | undefined {
    const id = this.askRows.get(row)
    return id !== undefined && this.asks.get(id)?.state === 'open' ? id : undefined
  }

  /** The row an open ask is on, by the request's own id. */
  rowOfApproval(id: string): string | undefined {
    if (this.asks.get(id)?.state !== 'open') return undefined
    for (const [row, ask] of this.askRows) if (ask === id) return row
    return undefined
  }

  questionOf(row: string): UserInputRequest | undefined {
    return this.questions.get(this.questionRows.get(row) ?? '')?.request
  }

  /** Your answer to an ask, shown at once. `null` puts the ask back (the answer didn't go). */
  settleApproval(row: string, allow: boolean | null): void {
    const ask = this.asks.get(this.askRows.get(row) ?? '')
    if (!ask) return
    if (allow === null) {
      ask.state = 'open'
      const item = this.rowAt(row)
      if (item?.kind !== 'tool') return
      const asking = this.asking(item)
      this.put(asking)
      const step = ask.own ? undefined : this.devs.get(this.steps.get(item.id) ?? '')
      if (step?.rows && step.rows.length > 1) {
        const rebuilt = this.stepRows(step)
        for (const extra of rebuilt.slice(1)) this.put(extra)
      }
      this.doingNow(asking)
      return
    }
    ask.state = allow ? 'allowed' : 'denied'
    this.afterAsk(ask, allow)
  }

  /** Your answer to a question, shown at once: what you picked, or `null` for skipped.
      `undefined` puts the question back (the answer didn't go). */
  settleQuestion(row: string, answers: Record<string, string> | null | undefined): void {
    const item = this.rowAt(row)
    if (item?.kind !== 'question') return
    const { answers: _answers, ...rest } = item
    const next: QuestionRow =
      answers === undefined
        ? { ...rest, state: 'open' }
        : answers === null
          ? { ...rest, state: 'skipped' }
          : { ...rest, state: 'answered', answers }
    this.put(next)
  }

  /** Whether a turn is under way, as far as the events say. */
  get running(): boolean {
    return this.turn !== undefined
  }

  /**
   * The user pressed Stop in this window. What had failed by then failed on its own and keeps
   * saying so when the turn ends stopped; only what fails from now on was cut off by the Stop.
   * A turn stopped elsewhere, or read back from its log, has no such mark and is judged by
   * what came after each failure alone.
   */
  stopAsked(): void {
    if (this.turn && !this.turn.failedBeforeStop)
      this.turn.failedBeforeStop = [...(this.turn.lastFailed ?? [])]
  }

  /**
   * The user pressed Stop in this window: the turn under way ends in it now. The server takes
   * its own time to hear that (seconds on a busy computer), and until it says the turn has ended,
   * what its agent still wrote and did changes nothing on screen (cut.ts). Whether a turn was
   * under way.
   */
  cutTurn(): boolean {
    const { turn } = this
    if (!turn) return false
    this.stopAsked()
    const running = new Set([...this.open.values()].flatMap((item) => (item ? [item] : [])))
    // A script whose row its command took over is none of the open rows, and runs all the same.
    for (const [item, dev] of this.devs)
      if (dev.inside && dev.item.turnId === turn.id && dev.item.status === 'started')
        running.add(item)
    this.endTurn(turn.id, 'interrupted', this.now())
    this.cut = new CutTurn(turn.id, running)
    return true
  }

  /** Whether this turn is the one under way. */
  goesOn(id: string): boolean {
    return this.turn?.id === id
  }

  /** The turn a Stop ended here that the server has not said the end of. */
  get cutting(): string | undefined {
    return this.cut?.id
  }

  /** That Stop is over, though the server said no end of the turn. */
  cutOver(): void {
    const { cut } = this
    this.cut = undefined
    if (cut) this.cutEnds(cut)
  }

  private cutEnds(cut: CutTurn): void {
    if (cut.missed) this.short = true
    for (const late of cut.asked.values())
      if (late.type === 'approval.requested') this.asked(late.request)
      else this.questioned(late.request)
  }

  /** Nothing is under way after all (the server says so), though the log ends mid-turn. It
      worked until its last step, not until now: the log can be days old. */
  stopped(): void {
    if (this.turn) this.endTurn(this.turn.id, 'interrupted', this.turn.lastAt)
  }

  /** Whether the server has said a row's item (a message of yours it took). */
  confirmed(id: string): boolean {
    return this.devs.has(id)
  }

  /** The message of a turn that holds some found words: one of yours or the agent's, for
      search, whose words come with an ellipsis where they were cut. */
  find(words: string, turnId: string): { id: string; who: 'you' | 'agent' } | undefined {
    const needle = words
      .replace(/\s+/g, ' ')
      .replace(/^ ?… | … ?$/g, '')
      .trim()
      .slice(0, 60)
      .toLowerCase()
    if (!needle) return undefined
    // A turn's rows end with its own; the turn under way has none yet.
    const end = this.at.get(`turn:${turnId}`) ?? this.items.length
    const before = this.items.findLastIndex((item, at) => at < end && item.kind === 'turn')
    for (const item of this.items.slice(before + 1, end)) {
      const text =
        item.kind === 'text' ? item.text : item.kind === 'user' ? sentWords(item.parts) : ''
      if (text && text.replace(/\s+/g, ' ').toLowerCase().includes(needle))
        return { id: item.id, who: item.kind === 'user' ? 'you' : 'agent' }
    }
    return undefined
  }

  /** Your messages this window sent that the server hasn't said yet (on their way). Not one of
      an earlier page (`prepend`), and one of the server's queue only when asked for: those are
      the server's own to say. */
  unsaid(queued = false): UserRow[] {
    return this.items.filter(
      (item): item is UserRow =>
        item.kind === 'user' && (this.sent.has(item.id) || (queued && this.waiting.has(item.id))),
    )
  }

  /** Whether there is something to read: a message of yours, and words of the agent. */
  get readable(): boolean {
    return (
      this.items.some((item) => item.kind === 'user') &&
      this.items.some((item) => item.kind === 'text' && item.text.trim() !== '')
    )
  }

  /** One of your messages by its row, if it's there. */
  userRow(id: string): UserRow | undefined {
    const item = this.rowAt(id)
    return item?.kind === 'user' ? item : undefined
  }

  has(id: string): boolean {
    return this.at.has(id)
  }
}
