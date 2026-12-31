import { z } from 'zod'

/**
 * Set by the desktop for a server it starts after one the person did not end: it ended by itself
 * while it served, with the whole app or the computer, or for an update; mirrored in
 * apps/desktop/src/server-supervisor.ts.
 */
export const AFTER_CRASH_VARIABLE = 'HARNESS_AFTER_CRASH'

/** Reads the mark and takes it out: no agent CLI or terminal needs to know. */
export function takeAfterCrash(env: NodeJS.ProcessEnv): boolean {
  const crashed = env[AFTER_CRASH_VARIABLE] === '1'
  delete env[AFTER_CRASH_VARIABLE]
  return crashed
}

export type GoOnLimits = {
  /** Before the first chat: the agents get ready, and the person can be faster. */
  waitMs: number
  /** Between two chats, so that their agents do not all start at once. */
  gapMs: number
  /** How long a chat's saved history may take to read; a large one takes minutes. */
  prepareMs: number
  /** How long one chat's start may hold up the next one's. */
  startMs: number
  /** This often a chat goes on by itself within `withinMs`; after that it waits for the person. */
  most: number
  withinMs: number
}

export const GO_ON_LIMITS: GoOnLimits = {
  waitMs: 15_000,
  gapMs: 3_000,
  prepareMs: 5 * 60_000,
  startMs: 30_000,
  most: 2,
  withinMs: 60 * 60_000,
}

type GoOnDeps = {
  read: () => string | undefined
  /** Throws when it cannot be saved. */
  write: (value: string) => void
  /** Why a chat must not go on by itself now, for the log; undefined when it may. */
  holds: (threadId: string) => string | undefined
  /**
   * Reads what a prompt from a window waits for as well. Apart from the start, since every
   * chat waits for the same first read: they would all start at once after it.
   */
  prepare: (threadId: string) => Promise<void>
  /** Starts the chat's turn; settles once it runs, and rejects when it does not. */
  start: (threadId: string) => Promise<void>
  /** The chat no longer waits to go on: it does, or it stays as it is. */
  changed?: (threadId: string) => void
  log: (line: string) => void
  now?: () => number
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const SavedSchema = z.object({
  /** Chats a crash cut off that have not gone on yet: another crash may come first. */
  waiting: z.array(z.string()),
  /** When each chat went on by itself lately. */
  starts: z.record(z.string(), z.array(z.number())),
})

/**
 * After the server ended by itself or for an update, the chats it cut off, or whose background
 * work it took along, go on without the person. One after the other, after a short wait, and each at most
 * `GO_ON_LIMITS.most` times an hour: a chat that brings the server down itself would otherwise do
 * it for ever. That count is saved before anything is done for a chat, reading its history
 * included, so it holds however that ends.
 */
export class GoOnAfterCrash {
  readonly #deps: GoOnDeps
  readonly #limits: GoOnLimits
  readonly #now: () => number
  #waiting = new Set<string>()
  #starts = new Map<string, number[]>()
  #saved: string | undefined
  #running = false
  #closed = false
  #wake: () => void = () => {}

  constructor(deps: GoOnDeps, limits: Partial<GoOnLimits> = {}) {
    this.#deps = deps
    this.#limits = { ...GO_ON_LIMITS, ...limits }
    this.#now = deps.now ?? Date.now
  }

  /**
   * This server started. `chats`: the ones the last server's end cut off, or undefined when that
   * was no crash; then nothing goes on, also not what an earlier crash left waiting.
   */
  started(chats: readonly string[] | undefined): void {
    this.#saved = this.#deps.read()
    let stored: unknown
    try {
      stored = this.#saved === undefined ? undefined : JSON.parse(this.#saved)
    } catch {
      stored = undefined
    }
    const { data } = SavedSchema.safeParse(stored)
    this.#starts = new Map(Object.entries(data?.starts ?? {}))
    this.#waiting = new Set(chats ? [...(data?.waiting ?? []), ...chats] : [])
    this.#save()
  }

  /** The server serves: after the wait the chats go on. Further calls change nothing. */
  begin(): void {
    if (this.#running || this.#closed || !this.#waiting.size) return
    this.#running = true
    void this.#run()
  }

  /** Whether the chat has yet to go on by itself. */
  waits(threadId: string): boolean {
    return this.#waiting.has(threadId)
  }

  /** The person sent something to the chat, stopped it or put it away: it is not touched any more. */
  overtaken(threadId: string): void {
    if (!this.#waiting.delete(threadId)) return
    this.#save()
    this.#deps.changed?.(threadId)
  }

  /** The person stopped everything. */
  forget(): void {
    if (!this.#waiting.size) return
    const waiting = [...this.#waiting]
    this.#waiting.clear()
    this.#save()
    for (const threadId of waiting) this.#deps.changed?.(threadId)
  }

  /** The server ends. What still waits stays saved: only the next start knows how this one ended. */
  close(): void {
    this.#closed = true
    this.#wake()
  }

  async #run(): Promise<void> {
    await this.#pause(this.#limits.waitMs)
    // One that is overtaken meanwhile is no longer in the set when its turn comes.
    for (const threadId of this.#waiting) {
      if (this.#closed) return
      const holds =
        this.#lately(threadId).length >= this.#limits.most
          ? 'it went on by itself too often lately'
          : (this.#deps.holds(threadId) ?? (await this.#ready(threadId)))
      if (this.#closed) return
      // Written to or stopped while its history was read.
      if (!this.#waiting.has(threadId)) continue
      if (holds !== undefined) {
        this.#say(threadId, `stays as it is: ${holds}`)
        this.overtaken(threadId)
        continue
      }
      const started = this.#start(threadId)
      await Promise.race([started, this.#pause(this.#limits.startMs)])
      await this.#pause(this.#limits.gapMs)
    }
  }

  /**
   * Counts the chat's start and gets it ready; why it must stay, or undefined. Counted first: a
   * history that ends the server as it is read would be read again after every crash. One that
   * does not start after all has not used it up.
   */
  async #ready(threadId: string): Promise<string | undefined> {
    const at = this.#count(threadId)
    if (at === undefined) return 'its start could not be saved'
    const holds = (await this.#prepare(threadId)) ?? this.#deps.holds(threadId)
    if (!this.#closed && (holds !== undefined || !this.#waiting.has(threadId))) {
      const starts = this.#lately(threadId).filter((one) => one !== at)
      this.#starts.set(threadId, starts)
      this.#save()
    }
    return holds
  }

  /** Why the chat could not be prepared; undefined when it is. */
  async #prepare(threadId: string): Promise<string | undefined> {
    const late = this.#pause(this.#limits.prepareMs).then(() => 'its history took too long to read')
    const prepared = this.#deps.prepare(threadId).then(
      () => undefined,
      (error: unknown) => messageOf(error),
    )
    return Promise.race([prepared, late])
  }

  async #start(threadId: string): Promise<void> {
    try {
      await this.#deps.start(threadId)
      this.#say(threadId, 'goes on')
    } catch (error) {
      this.#say(threadId, `did not go on: ${messageOf(error)}`)
    }
    // Only now: a crash until here finds it waiting still. After that its turn says it was cut.
    if (!this.#closed) this.overtaken(threadId)
  }

  #say(threadId: string, what: string): void {
    this.#deps.log(`[after a restart] ${threadId} ${what}`)
  }

  /** A clock that was set back counts too: better one start too few. */
  #lately(threadId: string): number[] {
    const now = this.#now()
    return (this.#starts.get(threadId) ?? []).filter(
      (at) => Math.abs(now - at) < this.#limits.withinMs,
    )
  }

  /** Notes that the chat starts, and when. Undefined when that cannot be saved: it would not count. */
  #count(threadId: string): number | undefined {
    const at = this.#now()
    this.#starts.set(threadId, [...this.#lately(threadId), at])
    return this.#save() ? at : undefined
  }

  #save(): boolean {
    for (const threadId of this.#starts.keys()) {
      const lately = this.#lately(threadId)
      if (lately.length) this.#starts.set(threadId, lately)
      else this.#starts.delete(threadId)
    }
    const value = JSON.stringify({
      waiting: [...this.#waiting],
      starts: Object.fromEntries(this.#starts),
    } satisfies z.infer<typeof SavedSchema>)
    if (value === (this.#saved ?? '{"waiting":[],"starts":{}}')) return true
    try {
      this.#deps.write(value)
    } catch (error) {
      this.#deps.log(`[after a restart] could not be saved: ${String(error)}`)
      return false
    }
    this.#saved = value
    return true
  }

  /** Ends early when the server does. */
  #pause(ms: number): Promise<void> {
    if (this.#closed) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      timer.unref?.()
      this.#wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })
  }
}
