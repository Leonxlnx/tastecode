const BLOCKED_RETRY_MS = 30_000
/** The longest it sleeps before it looks at the clock again (without a read): a timer stands
    still while the computer sleeps, and a snoozed chat is due by the clock on the wall. */
const MAX_TIMEOUT_MS = 60_000

/**
 * Sleeps until the next persisted lifecycle deadline.
 *
 * A due thread that cannot be hidden yet is checked at the old 30 second
 * cadence. With no snoozed or auto-settle work, there is no timer at all.
 */
export class LifecycleScheduler {
  #timer: ReturnType<typeof setTimeout> | undefined
  #scheduledRefreshAt: number | undefined
  #scheduleKnown = false
  #refreshing = false
  #disposed = false

  constructor(
    private readonly refresh: () => void,
    private readonly nextAt: () => number | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  /** Direct calls report errors; timer callbacks retry them in the background. */
  refreshNow(): void {
    if (this.#disposed || this.#refreshing) return
    this.#clearTimer()
    this.#refreshing = true
    try {
      this.refresh()
    } finally {
      this.#refreshing = false
      // A transient persistence failure must not stop every future lifecycle
      // wake. Rebuild the timer even when refresh() throws.
      this.#schedule(BLOCKED_RETRY_MS)
    }
  }

  /** Refreshes an overdue clock without repeating lifecycle reads on every sidebar fetch. */
  refreshIfDue(): void {
    if (
      this.#disposed ||
      this.#refreshing ||
      this.#scheduledRefreshAt === undefined ||
      this.#scheduledRefreshAt > this.now()
    ) {
      return
    }
    this.refreshNow()
  }

  changed(): void {
    if (this.#disposed || this.#refreshing) return
    this.#schedule(1)
  }

  /** Keep the known earlier wake when a mutation can only postpone or remove deadlines. */
  changedLater(): void {
    if (this.#disposed || this.#refreshing || this.#scheduleKnown) return
    this.#schedule(1)
  }

  /** Add one known deadline without rereading unchanged persisted deadlines. */
  deadlineAdded(at: number | undefined): void {
    if (this.#disposed || this.#refreshing || at === undefined) return
    if (!this.#scheduleKnown) {
      this.#schedule(1)
      return
    }
    this.#scheduleAt(at, 1, this.now())
  }

  dispose(): void {
    this.#disposed = true
    this.#clearTimer()
  }

  #schedule(overdueDelay: number): void {
    const now = this.now()
    let nextAt: number | undefined
    try {
      nextAt = this.nextAt()
    } catch (error) {
      // Without a timer nothing wakes lifecycle work again. Retry later
      // without another read, then report the failure to the caller.
      this.#scheduleKnown = false
      if (!this.#disposed) this.#scheduleAt(now + BLOCKED_RETRY_MS, BLOCKED_RETRY_MS, now)
      throw error
    }
    this.#scheduleKnown = true
    this.#scheduleAt(nextAt, overdueDelay, now)
  }

  #scheduleAt(nextAt: number | undefined, overdueDelay: number, now: number): void {
    if (nextAt === undefined) {
      this.#clearTimer()
      return
    }
    const scheduledRefreshAt = nextAt <= now ? now + overdueDelay : nextAt
    if (
      this.#timer !== undefined &&
      this.#scheduledRefreshAt !== undefined &&
      this.#scheduledRefreshAt <= scheduledRefreshAt
    ) {
      return
    }
    this.#clearTimer()
    this.#scheduledRefreshAt = scheduledRefreshAt
    this.#sleep(scheduledRefreshAt, now)
  }

  #sleep(until: number, now: number): void {
    this.#timer = setTimeout(
      () => {
        const now = this.now()
        if (now < until) this.#sleep(until, now)
        else this.#due()
      },
      Math.min(MAX_TIMEOUT_MS, until - now),
    )
    this.#timer.unref?.()
  }

  #due(): void {
    this.#timer = undefined
    this.#scheduledRefreshAt = undefined
    try {
      this.refreshNow()
    } catch {
      // The refresh or its next-deadline read can fail. Retry without
      // another persistence read, replacing any timer refreshNow installed.
      this.#clearTimer()
      this.#scheduleKnown = false
      if (this.#disposed) return
      const now = this.now()
      this.#scheduleAt(now + BLOCKED_RETRY_MS, BLOCKED_RETRY_MS, now)
    }
  }

  #clearTimer(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#timer = undefined
    this.#scheduledRefreshAt = undefined
  }
}
