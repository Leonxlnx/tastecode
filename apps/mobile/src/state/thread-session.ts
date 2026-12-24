import type {
  ApprovalDecision,
  ApprovalMode,
  DomainEvent,
  Item,
  QueuedTurn,
  ResultOf,
} from '@harness/contracts'
import type { Connection } from '../link/connection'
import { IndeterminateError, ServerError } from '../link/errors'
import { Store } from '../store'
import {
  isWholeOf,
  LOCAL_PREFIX,
  modelFrom,
  ThreadModel,
  type HistoryEntry,
  type ThreadView,
} from './thread-model'

export type ThreadScreenState = {
  status: 'loading' | 'ready' | 'error'
  error: string | undefined
  view: ThreadView
  /** The access level the chat resumes with. */
  approval: ApprovalMode
  /** Absent once the whole history is loaded. */
  olderCursor: string | undefined
  loadingOlder: boolean
  queue: readonly QueuedTurn[]
  /** Queued prompts the computer has not confirmed yet; they show but cannot be acted on. */
  unconfirmed: ReadonlySet<string>
  canSteer: boolean
  /** The running turn runs in the provider's CLI or app, outside TasteCode. */
  elsewhere: boolean
}

/** The turns of the first page, which also ends at a size; older ones load when asked. */
const NEWEST_TURNS = 12
const OLDER_TURNS = 20
/** Streamed text reaches the screen at most this often. */
const DELTA_FRAME_MS = 60
/** A turn is confirmed once its agent runs, and a cold start can take over a minute. */
export const START_TIMEOUT_MS = 120_000
/** How often the computer is asked again about a prompt whose answer was lost. */
const ASK_AGAIN_MS = 2_000

export type TurnOptions = { model?: string; effort?: string; serviceTier?: string }

/**
 * What the computer did with a prompt: its turn runs or ran, it waits in the queue, its turn is
 * starting, or it is nowhere. Unknown while nothing answers.
 */
type Fate = 'started' | 'queued' | 'starting' | 'gone' | 'unknown'

/** The chat's turn runs in its provider's CLI or app, not in TasteCode. */
function runsElsewhere(result: ResultOf<'thread.history'>): boolean {
  return !result.running && result.runningElsewhere === true
}

/**
 * One open chat: its transcript as the computer has it, kept current from the
 * live event stream and caught up after any gap. Both the phone and the
 * desktop write to the same server-side chat, so what either sends shows up
 * here in order.
 */
export class ThreadSession {
  readonly state: Store<ThreadScreenState>
  #model = new ThreadModel()
  /** Prompts queued from here that the computer has not confirmed yet. */
  #sending = new Map<string, QueuedTurn>()
  /** Prompts on their way to the computer, or back from its queue. */
  #underWay = 0
  #disposed = false
  #lastSeq = 0
  /** Live events that arrive while a read is in flight; they follow its answer. */
  #buffer: HistoryEntry[] | undefined
  #frame: ReturnType<typeof setTimeout> | undefined
  #subscriptions: Array<() => void> = []
  #reading: Promise<boolean> | undefined
  /** What is shown cannot be caught up, so the next read replaces it. */
  #stale = true
  /** Pushes were missed during a read, so another follows it. */
  #again = false
  /** Off for a chat only kept in memory: its reads do not count it as read. */
  #shown = true
  /** The computer has more than is here, not read while no screen shows the chat: its new
      rows, or the whole chat once live events went on top of what is here. */
  #behind: 'tail' | 'whole' | undefined
  /** The long steps opened here, whole: history sends only a part of them. */
  #whole = new Map<string, Item>()
  #readingWhole = new Set<string>()

  constructor(
    readonly threadId: string,
    private readonly connection: Connection,
  ) {
    this.state = new Store<ThreadScreenState>({
      status: 'loading',
      error: undefined,
      view: this.#model.view(),
      approval: 'ask',
      olderCursor: undefined,
      loadingOlder: false,
      queue: [],
      unconfirmed: new Set(),
      canSteer: false,
      elsewhere: false,
    })
    this.#subscriptions.push(
      connection.on('thread.event', ({ threadId, event, seq }) => {
        if (threadId !== this.threadId) return
        this.#receive(event, seq)
        // The computer marks a chat unread when its turn ends, also one in front of the reader.
        if (this.#shown && (event.type === 'turn.completed' || event.type === 'thread.error')) {
          this.#markRead()
        }
      }),
      connection.on('thread.queue', ({ threadId, items, canSteer }) => {
        if (threadId === this.threadId) this.#listQueue(items, canSteer)
      }),
      connection.on('providerHistory.changed', ({ threadIds }) => {
        if (threadIds.includes(this.threadId)) this.#changed()
      }),
      connection.onOpen(() => void this.resync()),
      connection.onGap(() => void this.resync()),
    )
    void this.load()
  }

  /** Whether the session must be kept until what became of a prompt is known. */
  get busy(): boolean {
    return this.#underWay > 0
  }

  dispose(): void {
    this.#disposed = true
    clearTimeout(this.#frame)
    for (const unsubscribe of this.#subscriptions) unsubscribe()
    this.#subscriptions = []
  }

  /** Reads the newest turns, replacing whatever is shown; a read under way already does. */
  load(): Promise<boolean> {
    return this.#reading ?? this.#reload()
  }

  #reload(): Promise<boolean> {
    this.#stale = true
    return this.resync()
  }

  /** Asks for nothing past the log's end, so live events need not wait for the answer. */
  #markRead(): void {
    this.connection
      .request('thread.history', { threadId: this.threadId, afterSeq: Number.MAX_SAFE_INTEGER })
      .catch(() => undefined)
  }

  /**
   * Catches up after a reconnect or a missed push, without reloading what is shown. Tells
   * whether the computer answered.
   */
  resync(): Promise<boolean> {
    this.#again = true
    this.#reading ??= this.#read()
    return this.#reading
  }

  /**
   * One read at a time. Live events wait for the last one: an event applied
   * before the answer it overtook would have that answer refused as old.
   */
  async #read(): Promise<boolean> {
    this.#buffer = []
    try {
      while (this.#again || this.#stale) {
        this.#again = false
        if (this.#behind === 'whole') this.#stale = true
        this.#behind = undefined
        void this.#readQueue()
        const answered = this.#stale ? await this.#readNewest() : await this.#readMissed()
        if (!answered) return false
      }
      return true
    } finally {
      // In step with the loop, so whoever asks from here on starts a new read.
      this.#reading = undefined
    }
  }

  /** Applies the live events that waited, unless another read has to come first. */
  #applyWaiting(): void {
    if (this.#again || this.#stale) return
    const waiting = this.#buffer ?? []
    this.#buffer = undefined
    for (const entry of waiting) this.#apply(entry.event, entry.seq)
  }

  async #readNewest(): Promise<boolean> {
    this.#stale = false
    if (this.state.get().status === 'error') this.#patch({ status: 'loading', error: undefined })
    try {
      const result = await this.connection.request('thread.history', {
        threadId: this.threadId,
        page: { turnLimit: NEWEST_TURNS },
        ...(this.#shown ? {} : { peek: true }),
      })
      this.#adopt(result)
      return true
    } catch (error) {
      // Keep what is on screen; live events that arrived meanwhile still apply.
      this.#again = false
      this.#stale = false
      this.#applyWaiting()
      // Still owed: the next reconnect reads the chat whole again.
      this.#stale = true
      this.#patch({
        status: this.state.get().status === 'ready' ? 'ready' : 'error',
        error: message(error),
        view: this.#model.view(),
      })
      return false
    }
  }

  #adopt(result: ResultOf<'thread.history'>): void {
    const model = modelFrom(result.events, result.page?.opening)
    const local = this.#model
      .view()
      .items.filter((item) => item.id.startsWith(LOCAL_PREFIX) && item.turnId === '')
    let lastSeq = result.page?.snapshotSeq ?? 0
    for (const entry of result.events) lastSeq = Math.max(lastSeq, entry.seq)
    const elsewhere = runsElsewhere(result)
    model.setRunning(result.running || elsewhere)
    this.#model = model
    this.#lastSeq = lastSeq
    this.#applyWaiting()
    // A prompt sent while this read was in flight stays until the computer confirms it.
    for (const item of local) {
      if (!model.view().items.some((existing) => existing.id === item.id)) {
        model.addLocalMessage(item.id, item.text ?? '', item.attachments ?? [])
      }
    }
    this.#keepWhole()
    this.#patch({
      status: 'ready',
      error: undefined,
      view: this.#model.view(),
      approval: result.approval ?? 'ask',
      olderCursor: result.page?.olderCursor ?? undefined,
      elsewhere,
    })
  }

  async #readMissed(): Promise<boolean> {
    try {
      const result = await this.connection.request('thread.history', {
        threadId: this.threadId,
        afterSeq: this.#lastSeq,
        ...(this.#shown ? {} : { peek: true }),
      })
      if (result.reset) {
        this.#stale = true
        return true
      }
      for (const entry of result.events) this.#apply(entry.event, entry.seq)
      const elsewhere = runsElsewhere(result)
      this.#model.setRunning(result.running || elsewhere)
      this.#applyWaiting()
      this.#keepWhole()
      this.#patch({
        view: this.#model.view(),
        approval: result.approval ?? this.state.get().approval,
        elsewhere,
      })
      return true
    } catch {
      // With the link still open nothing would ask again, so the chat is read whole.
      if (this.connection.status.get().phase === 'open') {
        this.#stale = true
        return true
      }
      // The next open asks from the same event; the ones that waited come with it.
      this.#buffer = undefined
      return false
    }
  }

  /**
   * Whether a screen shows the chat. Once one does again the chat is caught up: with what it
   * missed or could not read meanwhile, and so the computer counts it as read.
   */
  setShown(shown: boolean): void {
    const opened = shown && !this.#shown
    this.#shown = shown
    if (opened) void this.resync()
  }

  /**
   * The computer has more of the chat, or another version of it: a chat that goes on in its
   * agent's own app says so every few seconds, so only what is new is asked for, and only
   * while the chat is on screen.
   */
  #changed(): void {
    if (this.#shown) void this.resync()
    else this.#behind ??= this.#buffer?.length ? 'whole' : 'tail'
  }

  async loadOlder(): Promise<void> {
    const { olderCursor, loadingOlder } = this.state.get()
    if (!olderCursor || loadingOlder) return
    this.#patch({ loadingOlder: true })
    const model = this.#model
    try {
      const result = await this.connection.request('thread.history', {
        threadId: this.threadId,
        page: { before: olderCursor, turnLimit: OLDER_TURNS },
      })
      if (result.reset) {
        this.#patch({ loadingOlder: false })
        await this.#reload()
        return
      }
      if (model !== this.#model) {
        // Read whole meanwhile: this page belongs in front of what was shown before.
        this.#patch({ loadingOlder: false })
        return
      }
      model.prepend(modelFrom(result.events, result.page?.opening))
      this.#patch({
        view: this.#model.view(),
        olderCursor: result.page?.olderCursor ?? undefined,
        loadingOlder: false,
      })
    } catch (error) {
      this.#patch({ loadingOlder: false })
      // The list hears of it, so scrolling up asks again.
      throw error
    }
  }

  /** Reads a step that was opened, where history sent only a part of it. */
  async readWhole(itemId: string): Promise<void> {
    if (this.#readingWhole.has(itemId) || !this.#model.item(itemId)?.shortened) return
    this.#readingWhole.add(itemId)
    try {
      const { item } = await this.connection.request('thread.item', {
        threadId: this.threadId,
        itemId,
      })
      this.#whole.set(itemId, item)
      this.#model.showWhole(item)
      this.#patch({ view: this.#model.view() })
    } finally {
      this.#readingWhole.delete(itemId)
    }
  }

  /** History that was read again brings only the parts of the steps that are open. */
  #keepWhole(): void {
    for (const [id, whole] of this.#whole) {
      const item = this.#model.item(id)
      if (!item?.shortened) continue
      if (isWholeOf(whole, item)) this.#model.showWhole(whole)
      else {
        // It has more in it by now.
        this.#whole.delete(id)
        void this.readWhole(id).catch(() => undefined)
      }
    }
  }

  /** Shows a prompt at once; the server's copy replaces it under the same id. */
  addLocalMessage(text: string, attachments: string[] = []): string {
    const id = `${LOCAL_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    this.#model.addLocalMessage(id, text, attachments)
    this.#patch({ view: this.#model.view() })
    return id
  }

  /**
   * Sends a prompt. While a turn runs the computer queues it behind that turn,
   * so it appears in the queue rather than the transcript. When the answer is
   * lost this fails only once the computer says it does not have the prompt:
   * the screens then give the text back, and sending it again must not run it twice.
   */
  async send(
    text: string,
    attachments: string[],
    options: TurnOptions,
    localId?: string,
  ): Promise<void> {
    const queued = this.#model.view().running
    const id =
      localId ??
      (queued
        ? `${LOCAL_PREFIX}${Date.now().toString(36)}`
        : this.addLocalMessage(text, attachments))
    // Queued behind the running turn: it shows in the queue at once, and the
    // computer's list replaces it when that arrives.
    if (queued) {
      const entry: QueuedTurn = { id, text, attachments, createdAt: Date.now() }
      this.#sending.set(id, entry)
      this.#patch({
        queue: [...this.state.get().queue, entry],
        unconfirmed: new Set(this.#sending.keys()),
      })
    }
    let fate: Fate
    let failure: unknown
    this.#underWay += 1
    try {
      const result = await this.connection.request(
        'thread.sendTurn',
        {
          threadId: this.threadId,
          text,
          clientSubmissionId: id,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(options.model ? { model: options.model } : {}),
          ...(options.effort ? { effort: options.effort } : {}),
          ...(options.serviceTier ? { serviceTier: options.serviceTier } : {}),
        },
        START_TIMEOUT_MS,
      )
      fate = result.queued ? 'queued' : 'started'
    } catch (error) {
      failure = error
      fate =
        error instanceof IndeterminateError
          ? await this.#settle(id, ['starting', 'unknown'])
          : 'gone'
    } finally {
      this.#underWay -= 1
    }
    if (this.#sending.delete(id)) this.#patch({ unconfirmed: new Set(this.#sending.keys()) })
    if (fate === 'started') {
      // The turn it was to wait for may have ended meanwhile, so it ran instead.
      this.#dropQueued(id)
      return
    }
    this.#model.removeLocalMessage(id)
    this.#patch({ view: this.#model.view() })
    if (fate === 'queued') {
      void this.#readQueue()
      return
    }
    this.#dropQueued(id)
    throw failure
  }

  /** What became of a prompt whose answer was lost, asked again while the answer is `open`. */
  async #settle(id: string, open: readonly Fate[]): Promise<Fate> {
    for (;;) {
      const fate = await this.#find(id)
      if (!open.includes(fate)) return fate
      await this.#pause(id)
      // Another computer is not asked about it.
      if (this.#disposed) return 'unknown'
    }
  }

  async #find(id: string): Promise<Fate> {
    if (this.#model.recorded(id)) return 'started'
    // The queue first: a prompt that leaves it meanwhile is in the history read after it.
    const queue = await this.#readQueue()
    if (!queue) return 'unknown'
    if (queue.items.some((item) => item.id === id)) return 'queued'
    if (queue.starting?.includes(id)) return 'starting'
    if (!(await this.resync())) return 'unknown'
    if (this.#model.recorded(id)) return 'started'
    // An older computer does not name starting prompts, but it says that a turn is starting.
    const { running, activeTurnId } = this.#model.view()
    if (!queue.starting && running && activeTurnId === undefined) return 'starting'
    return this.state.get().olderCursor === undefined ? 'gone' : this.#findOlder(id)
  }

  /**
   * A page ends at a size, so one read after the prompt was sent can begin behind it. An older
   * computer cannot be asked for an item, but its pages hold whole turns.
   */
  async #findOlder(id: string): Promise<Fate> {
    try {
      await this.connection.request('thread.item', { threadId: this.threadId, itemId: id })
    } catch (error) {
      return error instanceof ServerError ? 'gone' : 'unknown'
    }
    // Its place is on that older page, not at the end.
    this.#model.removeLocalMessage(id)
    this.#patch({ view: this.#model.view() })
    return 'started'
  }

  /** Waits a moment, or until the transcript has the prompt. */
  #pause(id: string): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        unsubscribe()
        resolve()
      }
      const timer = setTimeout(done, ASK_AGAIN_MS)
      const unsubscribe = this.state.subscribe(() => {
        if (this.#model.recorded(id)) done()
      })
    })
  }

  async interrupt(): Promise<void> {
    await this.connection.request('thread.interrupt', { threadId: this.threadId })
  }

  async respondToApproval(approvalId: string, decision: ApprovalDecision): Promise<void> {
    await this.connection.request('thread.respondToApproval', {
      threadId: this.threadId,
      approvalId,
      decision,
    })
  }

  async respondToUserInput(requestId: string, answers: Record<string, string[]>): Promise<void> {
    await this.connection.request('thread.respondToUserInput', {
      threadId: this.threadId,
      requestId,
      answers,
    })
  }

  async setApproval(approval: ApprovalMode): Promise<void> {
    const previous = this.state.get().approval
    this.#patch({ approval })
    try {
      await this.connection.request('thread.setApproval', { threadId: this.threadId, approval })
    } catch (error) {
      this.#patch({ approval: previous })
      throw error
    }
  }

  async steer(queuedTurnId: string): Promise<void> {
    await this.connection.request('thread.steerQueuedTurn', {
      threadId: this.threadId,
      queuedTurnId,
    })
  }

  /**
   * Puts a queued prompt at another place, at once. The computer moves a
   * prompt one place at a time, so the steps follow one after another.
   */
  async reorderQueued(queuedTurnId: string, index: number): Promise<void> {
    const queue = [...this.state.get().queue]
    const from = queue.findIndex((entry) => entry.id === queuedTurnId)
    const to = Math.max(0, Math.min(index, queue.length - 1))
    if (from < 0 || from === to) return
    const [entry] = queue.splice(from, 1)
    queue.splice(to, 0, entry!)
    this.#patch({ queue })
    const direction = to < from ? 'up' : 'down'
    try {
      for (let step = 0; step < Math.abs(to - from); step += 1) {
        await this.connection.request('thread.moveQueuedTurn', {
          threadId: this.threadId,
          queuedTurnId,
          direction,
        })
      }
    } catch (error) {
      void this.#readQueue()
      throw error
    }
  }

  /**
   * Takes a prompt out of the queue to edit it, and gives back its text and
   * pictures; nothing comes back when the computer had already started it.
   * When the answer is lost this waits until the computer says where the
   * prompt is, so its text comes back exactly when it is gone from there.
   */
  async takeQueued(queuedTurnId: string): Promise<{ text: string; attachments: string[] }> {
    const entry = this.state.get().queue.find((item) => item.id === queuedTurnId)
    if (!entry) throw new Error('That prompt is no longer queued.')
    this.#underWay += 1
    try {
      await this.deleteQueued(queuedTurnId)
    } catch (error) {
      if (!(error instanceof IndeterminateError)) throw error
      const fate = await this.#settle(queuedTurnId, ['unknown'])
      if (fate === 'started' || fate === 'starting') {
        throw new Error('That prompt had already started.')
      }
      if (fate !== 'gone') throw error
    } finally {
      this.#underWay -= 1
    }
    return { text: entry.text, attachments: [...entry.attachments] }
  }

  /** Removes at once; a refusal brings the computer's list back. */
  async deleteQueued(queuedTurnId: string): Promise<void> {
    this.#dropQueued(queuedTurnId)
    try {
      await this.connection.request('thread.deleteQueuedTurn', {
        threadId: this.threadId,
        queuedTurnId,
      })
    } catch (error) {
      void this.#readQueue()
      throw error
    }
  }

  /** The computer's list, with prompts still on their way kept at its end. */
  #listQueue(items: readonly QueuedTurn[], canSteer: boolean): void {
    const listed = new Set(items.map((entry) => entry.id))
    const waiting = [...this.#sending.values()].filter((entry) => !listed.has(entry.id))
    this.#patch({ queue: [...items, ...waiting], canSteer })
  }

  #dropQueued(queuedTurnId: string): void {
    const queue = this.state.get().queue
    if (queue.some((entry) => entry.id === queuedTurnId)) {
      this.#patch({ queue: queue.filter((entry) => entry.id !== queuedTurnId) })
    }
  }

  async #readQueue(): Promise<ResultOf<'thread.queue'> | undefined> {
    try {
      const queue = await this.connection.request('thread.queue', { threadId: this.threadId })
      this.#listQueue(queue.items, queue.canSteer)
      return queue
    } catch {
      // Queue pushes keep it current from here on.
      return undefined
    }
  }

  #receive(event: DomainEvent, seq: number | undefined): void {
    if (this.#behind) this.#behind = 'whole'
    if (this.#buffer) {
      this.#buffer.push({ seq: seq ?? -1, event })
      return
    }
    if (!this.#apply(event, seq)) return
    if (event.type === 'item.delta') {
      this.#frame ??= setTimeout(() => {
        this.#frame = undefined
        this.#patch({ view: this.#model.view() })
      }, DELTA_FRAME_MS)
      return
    }
    clearTimeout(this.#frame)
    this.#frame = undefined
    this.#patch({ view: this.#model.view() })
  }

  /** Applies one event unless the transcript already holds it. */
  #apply(event: DomainEvent, seq: number | undefined): boolean {
    if (seq !== undefined && seq >= 0) {
      if (seq <= this.#lastSeq) return false
      this.#lastSeq = seq
    }
    this.#model.apply(event)
    return true
  }

  #patch(patch: Partial<ThreadScreenState>): void {
    this.state.set((current) => ({ ...current, ...patch }))
  }
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Open chats stay subscribed while shown, and a few more for quick back-and-forth. */
export class ThreadSessions {
  #sessions = new Map<string, { session: ThreadSession; users: number; lastUsed: number }>()

  constructor(private readonly connection: Connection) {}

  acquire(threadId: string): ThreadSession {
    let entry = this.#sessions.get(threadId)
    if (!entry) {
      entry = { session: new ThreadSession(threadId, this.connection), users: 0, lastUsed: 0 }
      this.#sessions.set(threadId, entry)
    }
    entry.users += 1
    entry.lastUsed = Date.now()
    entry.session.setShown(true)
    return entry.session
  }

  peek(threadId: string): ThreadSession | undefined {
    return this.#sessions.get(threadId)?.session
  }

  release(threadId: string): void {
    const entry = this.#sessions.get(threadId)
    if (!entry) return
    entry.users = Math.max(0, entry.users - 1)
    entry.lastUsed = Date.now()
    entry.session.setShown(entry.users > 0)
    const idle = [...this.#sessions.entries()]
      .filter(([, candidate]) => candidate.users === 0 && !candidate.session.busy)
      .sort(([, left], [, right]) => right.lastUsed - left.lastUsed)
    for (const [id, stale] of idle.slice(4)) {
      stale.session.dispose()
      this.#sessions.delete(id)
    }
  }

  clear(): void {
    for (const { session } of this.#sessions.values()) session.dispose()
    this.#sessions.clear()
  }
}
