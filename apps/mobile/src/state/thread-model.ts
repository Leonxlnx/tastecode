import type {
  ApprovalMode,
  ApprovalRequest,
  DomainEvent,
  Item,
  PlanStep,
  Usage,
  UserInputRequest,
} from '@harness/contracts'

/** What a chat screen renders. Rebuilt at most a few times a second while a reply streams. */
export type ThreadView = {
  items: readonly Item[]
  running: boolean
  activeTurnId: string | undefined
  /** When each turn started and ended, in server time. */
  turnStarted: Readonly<Record<string, number>>
  turnEnded: Readonly<Record<string, number>>
  plan: readonly PlanStep[]
  approvals: readonly ApprovalRequest[]
  userInputs: readonly UserInputRequest[]
  usage: Usage | undefined
  /** The model the provider last reported working with. */
  model: string | undefined
  error: string | undefined
}

export const LOCAL_PREFIX = 'local:'

/**
 * Folds the server's event log into a transcript, the same rules as the
 * desktop's reducer: an item is identified by its id, deltas append to the item
 * that is still streaming, and a completed item is never reopened.
 */
export class ThreadModel {
  #items: Item[] = []
  #index = new Map<string, number>()
  #running = false
  #activeTurnId: string | undefined
  #turnStarted: Record<string, number> = {}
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
      case 'turn.started':
        this.#running = true
        this.#activeTurnId = event.turn.id
        this.#turnStarted = { ...this.#turnStarted, [event.turn.id]: event.turn.createdAt }
        this.#plan = []
        this.#error = undefined
        return
      case 'turn.completed':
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
        return
      case 'item.delta':
        this.#delta(event.itemId, event.turnId, event.textDelta)
        return
      case 'item.completed':
        this.#complete(event.item)
        if (event.item.type === 'error') this.#error = event.item.text
        return
      case 'thread.error':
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
        }
        return
      case 'approval.resolved':
        this.#approvals = this.#approvals.filter((request) => request.id !== event.id)
        return
      case 'user_input.requested':
        if (!this.#userInputs.some((request) => request.id === event.request.id)) {
          this.#userInputs = [...this.#userInputs, event.request]
        }
        return
      case 'user_input.resolved':
        this.#userInputs = this.#userInputs.filter((request) => request.id !== event.id)
        return
      default:
        return
    }
  }

  /**
   * An older page, placed before everything already shown. A turn can be on both: its prompt
   * then has its place on the older one, and what that one left open ended with the turn. So
   * has a prompt shown at once whose turn ran without the phone hearing of it.
   */
  prepend(older: ThreadModel): void {
    this.#view = undefined
    const items = this.#items.filter((item) => {
      if (!older.#index.has(item.id)) return true
      const unconfirmed = item.id.startsWith(LOCAL_PREFIX) && !this.recorded(item.id)
      return !unconfirmed && !this.#above.has(item.id)
    })
    const known = new Set(items.map((item) => item.id))
    const before = older.#items
      .filter((item) => !known.has(item.id))
      .map((item) =>
        item.status === 'started' && item.turnId !== this.#activeTurnId
          ? { ...item, status: 'completed' as const }
          : item,
      )
    this.#items = [...before, ...items]
    this.#above = older.#above
    this.#reindex()
    this.#turnStarted = { ...older.#turnStarted, ...this.#turnStarted }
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

  /** Whether the computer's transcript has this item; a prompt still on its way is not there. */
  recorded(id: string): boolean {
    const index = this.#index.get(id)
    return index !== undefined && this.#items[index]!.turnId !== ''
  }

  removeLocalMessage(id: string): void {
    const index = this.#index.get(id)
    if (index === undefined || !id.startsWith(LOCAL_PREFIX) || this.recorded(id)) return
    this.#view = undefined
    this.#items = this.#items.filter((item) => item.id !== id)
    this.#reindex()
  }

  /** Accepts the server's running flag after a history read. */
  setRunning(running: boolean): void {
    if (this.#running === running) return
    this.#view = undefined
    this.#running = running
    if (!running) this.#activeTurnId = undefined
  }

  view(): ThreadView {
    this.#view ??= {
      items: this.#items.slice(),
      running: this.#running,
      activeTurnId: this.#activeTurnId,
      turnStarted: this.#turnStarted,
      turnEnded: this.#turnEnded,
      plan: this.#plan,
      approvals: this.#approvals,
      userInputs: this.#userInputs,
      usage: this.#usage,
      model: this.#model,
      error: this.#error,
    }
    return this.#view
  }

  #append(item: Item): void {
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
