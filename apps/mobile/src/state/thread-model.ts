import type {
  ApprovalMode,
  ApprovalRequest,
  DomainEvent,
  Item,
  PlanStep,
  Usage,
  UserInputRequest,
} from '@harness/contracts'

import { Doing } from '../../../ui/src/engine/chat/doing'
import { leadOf } from '../../../ui/src/engine/chat/lead'
import { samePath, toolRows } from '../../../ui/src/engine/chat/items'
import { doingOf } from '../../../ui/src/engine/chat/words'

/** What a chat screen renders. Rebuilt at most a few times a second while a reply streams. */
export type ThreadView = {
  items: readonly Item[]
  running: boolean
  activeTurnId: string | undefined
  doing?: string
  waitingSteps?: ReadonlySet<string>
  /** When each turn started and ended, in server time. */
  turnStarted: Readonly<Record<string, number>>
  latestTurn?: string
  lastDiff?: { turnId: string; changed: boolean }
  turnStatus: Readonly<Record<string, TurnStatus>>
  turnEnded: Readonly<Record<string, number>>
  plan: readonly PlanStep[]
  approvals: readonly ApprovalRequest[]
  userInputs: readonly UserInputRequest[]
  usage: Usage | undefined
  /** The model the provider last reported working with. */
  model: string | undefined
  error: string | undefined
}

type TurnStatus = Extract<DomainEvent, { type: 'turn.completed' }>['status']

export const LOCAL_PREFIX = 'local:'

type Split = { history: readonly Item[]; active: readonly Item[] }
// Only snapshots produced here have a known boundary. A spread with replacement
// items (side chats, saved history) must not inherit another snapshot's split.
const parts = new WeakMap<ThreadView, Split>()
export const threadParts = (view: ThreadView) => parts.get(view)

/**
 * Folds the server's event log into a transcript, the same rules as the
 * desktop's reducer: an item is identified by its id, deltas append to the item
 * that is still streaming, and a completed item is never reopened.
 */
export class ThreadModel {
  #history?: readonly Item[]
  #touch(index: number) {
    if (this.#history && index < this.#history.length) this.#history = undefined
  }
  #doing = new Doing()
  #workWords = ''
  #waiting = new Map<string, string>()
  #waitingSteps = new Set<string>()
  #items: Item[] = []
  #index = new Map<string, number>()
  #running = false
  #activeTurnId: string | undefined
  #turnStarted: Record<string, number> = {}
  #latestTurn?: string
  #lastDiff: ThreadView['lastDiff']
  #turnStatus: Record<string, TurnStatus> = {}
  #turnEnded: Record<string, number> = {}
  #plan: PlanStep[] = []
  #approvals: ApprovalRequest[] = []
  #userInputs: UserInputRequest[] = []
  #usage: Usage | undefined
  #model: string | undefined
  #error: string | undefined
  /** The prompt of a turn that began on an older page: above everything until that page is read. */
  #above = new Set<string>()
  #view: ThreadView | undefined

  /** The prompt of the turn a page begins inside of; its own place is on an older page. */
  open(prompt: readonly HistoryEntry[]): void {
    for (const { event } of prompt) this.apply(event)
    this.#above = new Set(this.#items.map((item) => item.id))
  }

  apply(event: DomainEvent): void {
    this.#view = undefined
    switch (event.type) {
      case 'diff.updated':
        this.#lastDiff = { turnId: event.turnId, changed: Boolean(event.diff) }
        return
      case 'turn.started':
        this.#history = undefined
        this.#doing.clear()
        this.#workWords = ''
        this.#waiting.clear()
        this.#waitingSteps = new Set()
        this.#latestTurn = event.turn.id
        this.#running = true
        this.#activeTurnId = event.turn.id
        this.#turnStarted = { ...this.#turnStarted, [event.turn.id]: event.turn.createdAt }
        this.#plan = []
        this.#error = undefined
        return
      case 'turn.completed':
        this.#history = undefined
        this.#turnStatus = { ...this.#turnStatus, [event.turnId]: event.status }
        this.#running = false
        this.#activeTurnId = undefined
        this.#approvals = []
        if (event.completedAt !== undefined) {
          this.#turnEnded = { ...this.#turnEnded, [event.turnId]: event.completedAt }
        }
        this.#settleStreaming(event.turnId)
        return
      case 'item.started':
        this.#start(event.item)
        this.#track(this.item(event.item.id)!)
        return
      case 'item.delta':
        this.#delta(event.itemId, event.turnId, event.textDelta)
        return
      case 'item.completed':
        this.#complete(event.item)
        this.#track(this.item(event.item.id)!)
        if (event.item.type === 'error') this.#error = event.item.text
        return
      case 'thread.error':
        this.#history = undefined
        this.#running = false
        this.#activeTurnId = undefined
        this.#approvals = []
        this.#userInputs = []
        this.#error = event.message
        this.#append({
          id: `error:${this.#items.length}:${event.message.length}`,
          turnId: '',
          type: 'error',
          status: 'completed',
          text: event.message,
          createdAt: Date.now(),
        })
        return
      case 'plan.updated':
        this.#plan = event.steps
        return
      case 'usage.updated':
        this.#usage = event.usage
        if (event.usage.model) this.#model = event.usage.model
        return
      case 'approval.requested':
        if (!this.#approvals.some((request) => request.id === event.request.id)) {
          this.#approvals = [...this.#approvals, event.request]
          this.#bind(event.request)
        }
        return
      case 'approval.resolved':
        this.#resume(event.id, event.resolvedAt)
        this.#approvals = this.#approvals.filter((request) => request.id !== event.id)
        return
      case 'user_input.requested':
        if (!this.#userInputs.some((request) => request.id === event.request.id)) {
          this.#userInputs = [...this.#userInputs, event.request]
          this.#bind(event.request)
        }
        return
      case 'user_input.resolved':
        this.#resume(event.id)
        this.#userInputs = this.#userInputs.filter((request) => request.id !== event.id)
        return
      default:
        return
    }
  }

  /**
   * An older page, placed before everything already shown. A turn can be on both: its prompt
   * then has its place on the older one, and what that one left open ended with the turn.
   */
  prepend(older: ThreadModel): void {
    this.#view = undefined
    const items = this.#items.filter(
      (item) => !this.#above.has(item.id) || !older.#index.has(item.id),
    )
    const known = new Set(items.map((item) => item.id))
    const before = older.#items
      .filter((item) => !known.has(item.id))
      .map((item) =>
        item.status === 'started' && item.turnId !== this.#activeTurnId
          ? { ...item, status: 'completed' as const }
          : item,
      )
    this.#history = undefined
    this.#items = [...before, ...items]
    this.#above = older.#above
    this.#reindex()
    this.#turnStarted = { ...older.#turnStarted, ...this.#turnStarted }
    this.#latestTurn ??= older.#latestTurn
    this.#lastDiff ??= older.#lastDiff
    this.#turnStatus = { ...older.#turnStatus, ...this.#turnStatus }
    this.#turnEnded = { ...older.#turnEnded, ...this.#turnEnded }
    this.#model ??= older.#model
  }

  item(id: string): Item | undefined {
    const index = this.#index.get(id)
    return index === undefined ? undefined : this.#items[index]
  }

  /** A step read whole, in place of the part of it that history sent. */
  showWhole(whole: Item): void {
    const index = this.#index.get(whole.id)
    if (index === undefined || !this.#items[index]!.shortened) return
    const { shortened: _part, ...known } = this.#items[index]!
    const { shortened: _cut, ...rest } = whole
    this.#view = undefined
    // A step its turn ended without completing stays settled.
    this.#touch(index)
    this.#items[index] = { ...known, ...rest, status: known.status }
  }

  /** The prompt the phone just sent, shown before the computer confirms it. */
  addLocalMessage(id: string, text: string, attachments: string[]): void {
    this.#view = undefined
    this.#append({
      id,
      turnId: '',
      type: 'message',
      role: 'user',
      status: 'completed',
      text,
      ...(attachments.length > 0 ? { attachments } : {}),
      createdAt: Date.now(),
    })
  }

  removeLocalMessage(id: string): void {
    const index = this.#index.get(id)
    if (index === undefined || !id.startsWith(LOCAL_PREFIX) || this.#items[index]!.turnId !== '')
      return
    this.#view = undefined
    this.#history = undefined
    this.#items = this.#items.filter((item) => item.id !== id)
    this.#reindex()
  }

  /** Accepts the server's running flag after a history read. */
  setRunning(running: boolean): void {
    if (this.#running === running) return
    this.#view = undefined
    this.#history = undefined
    this.#running = running
    if (!running) this.#activeTurnId = undefined
  }

  view(): ThreadView {
    if (this.#view) return this.#view
    // Keep an immutable prefix, and only snapshot the part that can still change.
    // The full array is assembled only for consumers that explicitly request it.
    if (!this.#history) {
      // A late background check or local prompt may follow a still-streaming
      // answer. Find the first live item once, not the last contiguous run.
      const id = this.#activeTurnId
      const start = this.#items.findIndex((item) =>
        id !== undefined ? item.turnId === id : item.status === 'started',
      )
      this.#history = this.#items.slice(0, start < 0 ? this.#items.length : start)
    }
    const history = this.#history
    const active = this.#items.slice(history.length)
    let all: readonly Item[] | undefined
    this.#view = {
      get items() {
        return (all ??= active.length ? history.concat(active) : history)
      },
      running: this.#running,
      activeTurnId: this.#activeTurnId,
      doing: this.#workWords,
      waitingSteps: this.#waitingSteps,
      turnStarted: this.#turnStarted,
      latestTurn: this.#latestTurn,
      lastDiff: this.#lastDiff,
      turnStatus: this.#turnStatus,
      turnEnded: this.#turnEnded,
      plan: this.#plan,
      approvals: this.#approvals,
      userInputs: this.#userInputs,
      usage: this.#usage,
      model: this.#model,
      error: this.#error,
    }
    parts.set(this.#view, { history, active })
    return this.#view
  }

  // The desktop names parallel work on starts and completions, never on a text delta.
  #track(item: Item) {
    if (item.turnId !== this.#activeTurnId || item.subagent?.check) return
    if (item.type === 'message' || item.type === 'reasoning' || item.type === 'plan') {
      if (item.role === 'user') return
      this.#doing.movesOn()
      if (item.type === 'message' && item.status === 'completed')
        this.#doing.announces(leadOf(item.text ?? ''))
    } else if (item.status !== 'started') this.#doing.ended(item.id)
    else if (item.type === 'notice') this.#doing.waits(item.id, item.text ?? '')
    else {
      const row = toolRows(item.id, item, '')[0]
      if (row) this.#doing.runs(item.id, { words: doingOf(row), helper: !!row.helper })
      for (const request of [...this.#approvals, ...this.#userInputs]) this.#bind(request)
    }
    this.#workWords = this.#doing.words
  }

  // Bind by id first. Some adapters give the request an id of its own.
  #bind(request: ApprovalRequest | UserInputRequest) {
    if (this.#waiting.has(request.id)) return
    const question = 'questions' in request
    const matches = (item: Item) => {
      if (item.status !== 'started' || this.#waitingSteps.has(item.id)) return false
      if (question)
        return (
          item.turnId === request.turnId &&
          item.type === 'tool_call' &&
          (item.id === request.id ||
            /^(AskUserQuestion|request_user_input)\b/i.test(item.text ?? ''))
        )
      if (item.turnId !== this.#activeTurnId) return false
      if (request.kind === 'command')
        return (
          item.type === 'command' &&
          (item.id === request.id ||
            (!!request.command && item.command?.trim() === request.command.trim()))
        )
      if (request.kind === 'file_change')
        return (
          item.type === 'file_change' &&
          (item.id === request.id ||
            (!!item.path && !!request.path && samePath(item.path, request.path)))
        )
      return item.id === request.id
    }
    const exact = this.item(request.id)
    const step = exact && matches(exact) ? exact : this.#items.findLast(matches)
    if (!step) return
    this.#waiting.set(request.id, step.id)
    this.#waitingSteps = new Set(this.#waiting.values())
  }

  #resume(id: string, at = Date.now()) {
    const step = this.#waiting.get(id)
    if (!step) return
    this.#waiting.delete(id)
    this.#waitingSteps = new Set(this.#waiting.values())
    const index = this.#index.get(step)
    if (index === undefined) return
    const item = this.#items[index]!
    this.#touch(index)
    if (item.status === 'started') this.#items[index] = { ...item, createdAt: at }
  }

  #append(item: Item): void {
    // A check can arrive after another turn started. Keep it on the history
    // side of the split so later deltas never have to revisit that history.
    if (item.subagent?.check && this.#activeTurnId && item.turnId !== this.#activeTurnId) {
      const first = this.#items.findIndex((entry) => entry.turnId === this.#activeTurnId)
      if (first >= 0) {
        this.#history = undefined
        this.#items.splice(first, 0, item)
        this.#reindex()
        return
      }
    }
    if (!this.#activeTurnId || item.turnId !== this.#activeTurnId) this.#history = undefined
    this.#index.set(item.id, this.#items.length)
    this.#items.push(item)
  }

  #start(item: Item): void {
    const index = this.#index.get(item.id)
    if (index === undefined) {
      this.#append(item)
      return
    }
    const existing = this.#items[index]!
    const local = existing.id.startsWith(LOCAL_PREFIX) && existing.turnId === ''
    // Completion is final; a late or replayed start never reopens finished work.
    if (!local && existing.status !== 'started') return
    this.#touch(index)
    this.#items[index] = {
      ...item,
      ...(!item.text && existing.text ? { text: existing.text } : {}),
    }
  }

  #delta(itemId: string, turnId: string, text: string): void {
    const index = this.#index.get(itemId)
    if (index === undefined) {
      if (this.#activeTurnId && turnId !== this.#activeTurnId) return
      this.#append({
        id: itemId,
        turnId: this.#activeTurnId ?? turnId,
        type: 'message',
        status: 'started',
        role: 'assistant',
        text,
        createdAt: Date.now(),
      })
      return
    }
    const existing = this.#items[index]!
    if (existing.status !== 'started') return
    this.#touch(index)
    this.#items[index] = { ...existing, text: (existing.text ?? '') + text }
  }

  #complete(item: Item): void {
    const index = this.#index.get(item.id)
    if (index === undefined) {
      this.#append(item)
      return
    }
    const { text, shortened } = this.#items[index]!
    // A completion without text keeps what streamed in.
    this.#touch(index)
    this.#items[index] = {
      ...item,
      ...(!item.text && text ? { text, ...(shortened ? { shortened } : {}) } : {}),
    }
  }

  /** Items a provider never completed stop looking live once their turn ends. A notice still open
      is something the agent waited for (it compacted the conversation): that did not work out. */
  #settleStreaming(turnId: string): void {
    for (let index = 0; index < this.#items.length; index += 1) {
      const item = this.#items[index]!
      if (item.status === 'started' && item.turnId === turnId) {
        this.#touch(index)
        this.#items[index] = { ...item, status: item.type === 'notice' ? 'failed' : 'completed' }
      }
    }
  }

  #reindex(): void {
    this.#index = new Map(this.#items.map((item, position) => [item.id, position]))
  }
}

/** Whether a step read whole is still the one that history sends this part of. */
export function isWholeOf(whole: Item, part: Item): boolean {
  const lengths: NonNullable<Item['shortened']> = {
    text: whole.text?.length,
    command: whole.command?.length,
    description: whole.subagent?.description?.length,
    summary: whole.subagent?.summary?.length,
    ...whole.shortened,
  }
  const { text, command, description, summary } = part.shortened ?? {}
  return (
    (text === undefined || text === lengths.text) &&
    (command === undefined || command === lengths.command) &&
    (description === undefined || description === lengths.description) &&
    (summary === undefined || summary === lengths.summary)
  )
}

export type HistoryEntry = { seq: number; event: DomainEvent }

/** A page of a chat's log. One that begins inside a turn comes with that turn's prompt. */
export function modelFrom(
  entries: readonly HistoryEntry[],
  opening: readonly HistoryEntry[] = [],
): ThreadModel {
  const model = new ThreadModel()
  model.open(opening)
  for (const entry of entries) model.apply(entry.event)
  return model
}

export function approvalModeOr(mode: ApprovalMode | undefined): ApprovalMode {
  return mode ?? 'ask'
}
