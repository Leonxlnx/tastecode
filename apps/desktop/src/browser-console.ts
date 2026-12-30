/**
 * Electron's <webview> forwards every console message of a Browser page to the app window (one
 * IPC message and one DOM event each), whether the window listens or not. A page logging in a
 * loop (2,000 lines per timer tick in the w11-browser pass) sent so many that the app window
 * stopped answering. Each page now passes at most CONSOLE_PER_SECOND messages a second on to its
 * listeners, the window's forwarding included; the rest are dropped and counted, and once that
 * second is over one warning in the page's console says how many were dropped, so the agent's
 * console tool still reads the newest lines and knows that some are missing. The page's own
 * DevTools are not affected: they read the page directly.
 */
export const CONSOLE_PER_SECOND = 500

/**
 * Dropping alone does not save the app from a page that logs in a tight loop: Chromium still hands
 * main every message, and main's per-message work grew a backlog of gigabytes within seconds. A page
 * that drops this many in one second is slowed down (see slowDownPage) until it loads another page.
 */
export const CONSOLE_SLOW_AT = 10_000
/** How much slower such a page runs: its CPU time as the DevTools protocol's throttling counts it. */
export const CONSOLE_SLOW_RATE = 20

/**
 * The slow-down is a DevTools command the page itself must process. A page in a loop that never
 * yields processes nothing and keeps flooding at full speed; main's backlog grew by about 260 MB a
 * second to 15 GB within a minute (w11-flood3). A page that still drops CONSOLE_SLOW_AT messages in
 * one second that starts this long after the slow-down was asked is ended (see endFloodingPage).
 * A slowed timer flood dropped at most about 2,600 a second from its second second on.
 */
export const CONSOLE_END_AFTER_MS = 2000

/**
 * A page that answered the slow-down is slowed: it yields, so it is a page on a timer, not a loop
 * that never ends. Main counts its messages by its own clock as it gets to them, and while main is
 * busy (the app starting, a tab opening) the messages the page sent before the slow-down took hold
 * wait for main and then arrive in one burst, counted as one second of flooding. A timer flood in a
 * top tab opened while the app started was ended so (w12-lockout, 2 of 3), where the same page in
 * the panel is only slowed (w11-flood3). A slowed page is ended only if it still floods this long
 * after the slow-down was answered.
 */
export const CONSOLE_END_SLOWED_AFTER_MS = 10_000

/** The warning that stands in for the messages dropped in one second. */
export function droppedConsoleNote(dropped: number): string {
  return `${dropped} console ${dropped === 1 ? 'message was' : 'messages were'} dropped: the page logged more than ${CONSOLE_PER_SECOND} a second.`
}

type Emitting = {
  emit(event: string | symbol, ...args: unknown[]): boolean
  once(event: 'destroyed', listener: () => void): unknown
}

/** A clock and a one-shot timer; `later` answers the function that cancels it. */
type Timers = {
  now: () => number
  later: (fn: () => void, ms: number) => () => void
}

const realTimers: Timers = {
  now: Date.now,
  later: (fn, ms) => {
    const handle = setTimeout(fn, ms)
    return () => clearTimeout(handle)
  },
}

/** Electron's console-message event: the details are on the event, and again as arguments. */
type ConsoleArgs = [event: object, level?: unknown, message?: unknown, ...rest: unknown[]]

/** The dropped messages' stand-in, built from the last dropped one so it has the same shape. */
function noteArgs([event, , , ...rest]: ConsoleArgs, dropped: number): ConsoleArgs {
  const message = droppedConsoleNote(dropped)
  // The event's other fields (line, source, frame) come through its prototype.
  const note = Object.create(event) as Record<string, unknown>
  Object.defineProperty(note, 'level', { value: 'warning', enumerable: true })
  Object.defineProperty(note, 'message', { value: message, enumerable: true })
  return [note, 2, message, ...rest]
}

/**
 * Bounds the console messages one Browser page hands on: at most CONSOLE_PER_SECOND in each
 * second, then one warning with the count of what was dropped. Wraps the page's own emit, so
 * Electron's forwarding to the window sees only what passes.
 */
export function boundConsoleMessages(
  page: Emitting,
  {
    timers = realTimers,
    slowDown,
    endPage,
  }: {
    timers?: Timers
    /** Slows the page down; may answer whether the slow-down took hold (see slowDownPage). */
    slowDown?: () => unknown
    endPage?: () => void
  } = {},
): void {
  if (typeof page.emit !== 'function' || typeof page.once !== 'function') return
  const emit = page.emit.bind(page)
  let since = -Infinity
  let passed = 0
  let dropped = 0
  let last: ConsoleArgs | null = null
  let cancel: (() => void) | null = null
  let slowed = false
  // When the slow-down was first asked for the document on screen, and how many messages were
  // dropped in the current second: the escalation reads both.
  let slowAskedAt: number | null = null
  // When the page answered the slow-down (it yields: CONSOLE_END_SLOWED_AFTER_MS), and which
  // document asked, so that a late answer for an earlier document changes nothing.
  let slowTookAt: number | null = null
  let documents = 0
  let droppedNow = 0
  // Once a page is ended (or gone), what its renderer had already sent is dropped at once.
  let ended = false
  const report = () => {
    cancel = null
    slowed = false
    const count = dropped
    const args = last
    dropped = 0
    last = null
    if (count > 0 && args) emit('console-message', ...noteArgs(args, count))
  }
  page.emit = (name: string | symbol, ...args: unknown[]): boolean => {
    if (name !== 'console-message') {
      // A new document (also a reload of an ended page) starts with a clean slate.
      if (name === 'did-navigate') {
        slowAskedAt = null
        slowTookAt = null
        documents += 1
        ended = false
      }
      return emit(name, ...args)
    }
    if (ended) return false
    const now = timers.now()
    if (now - since >= 1000) {
      since = now
      passed = 0
      droppedNow = 0
    }
    if (passed < CONSOLE_PER_SECOND) {
      passed += 1
      return emit(name, ...args)
    }
    dropped += 1
    droppedNow += 1
    if (!slowed && dropped >= CONSOLE_SLOW_AT) {
      slowed = true
      slowAskedAt ??= now
      const answer = slowDown?.()
      if (slowTookAt === null && answer instanceof Promise) {
        const asked = documents
        void answer.then(
          (took) => {
            if (took === true && asked === documents && slowTookAt === null)
              slowTookAt = timers.now()
          },
          () => undefined,
        )
      }
    }
    if (
      endPage &&
      slowAskedAt !== null &&
      droppedNow >= CONSOLE_SLOW_AT &&
      (slowTookAt === null
        ? since - slowAskedAt >= CONSOLE_END_AFTER_MS
        : since - slowTookAt >= CONSOLE_END_SLOWED_AFTER_MS)
    ) {
      ended = true
      endPage()
    }
    last = args as ConsoleArgs
    // The count is told once this second is over, also when the page then stays quiet.
    cancel ??= timers.later(report, Math.max(0, since + 1000 - now))
    return false
  }
  page.once('destroyed', () => {
    ended = true
    cancel?.()
    cancel = null
    last = null
  })
}

type Endable = {
  isDestroyed(): boolean
  isCrashed(): boolean
  forcefullyCrashRenderer(): void
}

/**
 * Ends the renderer of a page that kept flooding its console after it was slowed down: the page
 * stops and the app stays alive. The tab is left as a crashed page is left; reloading it or loading
 * another address starts a new renderer. A page that is already gone or crashed is left alone.
 */
export function endFloodingPage(page: Endable): void {
  if (page.isDestroyed() || page.isCrashed()) return
  console.warn(
    `[browser] ended a page that still flooded its console ${CONSOLE_END_AFTER_MS / 1000} s after it was slowed down`,
  )
  page.forcefullyCrashRenderer()
}

type Slowable = {
  readonly debugger: {
    isAttached(): boolean
    attach(protocolVersion?: string): void
    detach(): void
    sendCommand(method: string, params?: object): Promise<unknown>
  }
  once(event: 'did-navigate', listener: () => void): unknown
}

/**
 * Slows a page that floods its console down to CONSOLE_SLOW_RATE times less CPU, through the
 * DevTools protocol, until its tab loads another page (a new document starts at full speed).
 * Measured in the w11-browser2 pass: with the flooding page slowed, the app window answered in
 * 4-5 ms and main stayed at about 130 MB; without, the window did not answer and main grew by about
 * 1 GB every 10 s. Nothing happens when the page cannot be slowed (a debugger refuses to attach).
 */
const slowedPages = new WeakSet<object>()

export function slowDownPage(page: Slowable): Promise<boolean> | undefined {
  if (slowedPages.has(page)) return undefined
  const tool = page.debugger
  let attached = false
  try {
    if (!tool.isAttached()) {
      tool.attach('1.3')
      attached = true
    }
  } catch {
    return undefined
  }
  slowedPages.add(page)
  // Answered once the page itself took the command: a page that never yields never answers.
  const took = tool.sendCommand('Emulation.setCPUThrottlingRate', { rate: CONSOLE_SLOW_RATE }).then(
    () => true,
    () => false,
  )
  const release = () => {
    slowedPages.delete(page)
    void tool
      .sendCommand('Emulation.setCPUThrottlingRate', { rate: 1 })
      .catch(() => undefined)
      .finally(() => {
        if (attached && tool.isAttached()) tool.detach()
      })
  }
  page.once('did-navigate', release)
  return took
}
