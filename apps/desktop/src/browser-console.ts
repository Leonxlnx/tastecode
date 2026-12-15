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
export function boundConsoleMessages(page: Emitting, timers: Timers = realTimers): void {
  if (typeof page.emit !== 'function' || typeof page.once !== 'function') return
  const emit = page.emit.bind(page)
  let since = -Infinity
  let passed = 0
  let dropped = 0
  let last: ConsoleArgs | null = null
  let cancel: (() => void) | null = null
  const report = () => {
    cancel = null
    const count = dropped
    const args = last
    dropped = 0
    last = null
    if (count > 0 && args) emit('console-message', ...noteArgs(args, count))
  }
  page.emit = (name: string | symbol, ...args: unknown[]): boolean => {
    if (name !== 'console-message') return emit(name, ...args)
    const now = timers.now()
    if (now - since >= 1000) {
      since = now
      passed = 0
    }
    if (passed < CONSOLE_PER_SECOND) {
      passed += 1
      return emit(name, ...args)
    }
    dropped += 1
    last = args as ConsoleArgs
    // The count is told once this second is over, also when the page then stays quiet.
    cancel ??= timers.later(report, Math.max(0, since + 1000 - now))
    return false
  }
  page.once('destroyed', () => {
    cancel?.()
    cancel = null
    last = null
  })
}
