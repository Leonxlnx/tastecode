import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'

/**
 * The packaged app owns its core server. In development tools/scripts/dev.js
 * runs the server with a watcher and the shell must keep its hands off — that
 * is signalled by HARNESS_DEV_SERVER being set. Everywhere else, nothing would
 * start the server at all and every feature would sit behind a permanent
 * "Reconnecting…" — which is exactly how the first packaged build behaved.
 *
 * Supervision, not just spawning: a server that dies comes back with backoff,
 * and one that keeps dying stops being restarted so a broken install does not
 * burn CPU in a loop. The child is torn down with the app.
 */

/** Exponential backoff, capped: 0.5s, 1s, 2s, 4s, 8s, then 15s forever. */
export function restartDelayMs(consecutiveFailures: number): number {
  return Math.min(15_000, 500 * 2 ** Math.min(Math.max(consecutiveFailures - 1, 0), 5))
}

/**
 * The longest whenReady() keeps a caller waiting for one launch attempt. Matches
 * OWN_SERVER_LISTEN_WAIT_MS in apps/ui/src/engine/lib/transport.ts, after which the page
 * dials anyway, so a server that stays silent leaves no waiter behind in main.
 */
export const SERVER_READY_WAIT_MS = 5_000

/** A run that survived this long counts as healthy and resets the backoff. */
const HEALTHY_RUN_MS = 30_000

/** After this many failures in a row the server is not coming back on its own. */
export const MAX_CONSECUTIVE_FAILURES = 8
export const SERVER_SHUTDOWN_TIMEOUT_MS = 3_000
/** How long a forced stop may wait for the server's process tree to end. */
export const SERVER_TREE_STOP_BUDGET_MS = 5_000
const MAX_LOG_LINE = 64 * 1024
/** How many of the server's last stderr lines are kept to say why it stopped. */
const KEPT_STDERR_LINES = 80
/** An error said this shortly before a running server stopped is why it stopped. */
const LAST_WORDS_MS = 5_000
/** What the server still says as it dies arrives after its end; this long is waited for it. */
const STDERR_DRAIN_MS = 500
/** The server stops every chat's computer use; mirrored in apps/server/src/desktop-message.ts. */
export const COMPUTER_USE_STOP_MESSAGE = 'harness:stopComputerUse'
/**
 * The server says whether an agent uses the computer; mirrored in
 * apps/server/src/computer-use/indicator.ts. The server acts only once this process answers
 * with COMPUTER_USE_SHOWN_MESSAGE that it shows the pill.
 */
export const COMPUTER_USE_INDICATOR_MESSAGE = 'harness:computerUseIndicator'
/** This process's answer; mirrored in apps/server/src/desktop-message.ts. */
export const COMPUTER_USE_SHOWN_MESSAGE = 'harness:computerUseShown'
/**
 * The server is about to delete a folder and wants the terminals in it ended; mirrored in
 * apps/server/src/desktop-terminals.ts. Answered with TERMINALS_ENDED_MESSAGE.
 */
export const END_TERMINALS_MESSAGE = 'harness:endTerminals'
/** This process's answer; mirrored in apps/server/src/desktop-message.ts. */
export const TERMINALS_ENDED_MESSAGE = 'harness:terminalsEnded'

/** How the server is doing, every few seconds; mirrored in apps/server/src/pulse.ts. */
export const PULSE_MESSAGE = 'harness:pulse'
/**
 * Tells a server that the person did not end the one before it: it ended by itself, with the
 * whole app or for an update. The chats it cut off go on; mirrored in
 * apps/server/src/go-on-after-crash.ts.
 */
export const AFTER_CRASH_VARIABLE = 'HARNESS_AFTER_CRASH'
/** An error the server went on after; mirrored in apps/server/src/keep-serving.ts. */
export const SURVIVED_MESSAGE = 'harness:survivedError'

/** What the server last said of itself: numbers and its own names, nothing of a chat. */
export type ServerPulse = {
  heapMb: number
  heapLimitMb: number
  /** The longest it could not answer since the pulse before. */
  pauseMs: number
  /** Background work that was under way, and the kind of request that came last. */
  work: string
  asked: string
  chats: number
}

/** The server's pulse, or undefined for anything else: exactly its fields. */
export function serverPulse(value: unknown): ServerPulse | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const { type, ...said } = value as Record<string, unknown>
  const { heapMb, heapLimitMb, pauseMs, chats, work, asked } = said
  if (type !== PULSE_MESSAGE || Reflect.ownKeys(value).length !== 7) return undefined
  if (![heapMb, heapLimitMb, pauseMs, chats].every((number) => Number.isSafeInteger(number)))
    return undefined
  // Names of the server's own: letters and a few signs, so nothing else can pass as one.
  const named = (text: unknown, most: number) =>
    typeof text === 'string' && text.length <= most && /^[\w ,.'-]*$/.test(text)
  if (!named(work, 200) || !named(asked, 60)) return undefined
  return { heapMb, heapLimitMb, pauseMs, chats, work, asked } as ServerPulse
}

/** What the server says of an error it went on after, or undefined for anything else. */
export function survivedError(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const { type, text } = value as Record<string, unknown>
  if (type !== SURVIVED_MESSAGE || Reflect.ownKeys(value).length !== 2) return undefined
  return typeof text === 'string' && text.length <= 4_000 ? text : undefined
}

/** The server's request, or undefined for anything else: exactly its fields. */
export function endTerminalsRequest(value: unknown): { seq: number; folder: string } | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  if (
    Reflect.ownKeys(value).length !== 3 ||
    !('type' in value && 'seq' in value && 'folder' in value) ||
    value.type !== END_TERMINALS_MESSAGE ||
    !Number.isSafeInteger(value.seq) ||
    typeof value.folder !== 'string' ||
    !path.isAbsolute(value.folder)
  )
    return undefined
  return { seq: value.seq as number, folder: value.folder }
}

/** The server's notice, or undefined for anything else: exactly its fields. */
export function computerUseNotice(value: unknown): { seq: number; using: boolean } | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const keys = Reflect.ownKeys(value)
  if (
    keys.length !== 3 ||
    !Object.hasOwn(value, 'type') ||
    !Object.hasOwn(value, 'seq') ||
    !Object.hasOwn(value, 'using') ||
    !('type' in value && 'seq' in value && 'using' in value) ||
    value.type !== COMPUTER_USE_INDICATOR_MESSAGE ||
    !Number.isSafeInteger(value.seq) ||
    typeof value.using !== 'boolean'
  )
    return undefined
  return { seq: value.seq as number, using: value.using }
}

/**
 * Why a launch attempt ended before the server said it listens. `port-taken`: another
 * program holds the server's port, so starting again cannot help until it lets go.
 */
export type ServerStartFailure =
  | { kind: 'port-taken'; port: number }
  | { kind: 'failed'; reason: string }
  /** It starts, but stops again each time; nothing starts it any more until Retry. */
  | { kind: 'stopping'; reason: string }

/** How a server that nobody stopped came to its end, for the crash log. */
export type ServerExit = {
  code: number | null
  signal: NodeJS.Signals | null
  /** It had said it listens. */
  ready: boolean
  ranForMs: number
  /** Its last stderr lines as it wrote them; what may be kept of them is up to the reader. */
  stderr: readonly string[]
  /** What it last said of itself, and when. */
  pulse?: (ServerPulse & { at: number }) | undefined
}

/**
 * The port the server's own line says is taken; mirrors the EADDRINUSE line in
 * apps/server/src/server.ts ("[server] port 4311 is already in use — …").
 */
export function takenPortIn(line: string): number | undefined {
  const match = /^\[server\] port (\d{1,5}) is already in use\b/.exec(line.trim())
  const port = match ? Number(match[1]) : NaN
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined
}

/** The longest reason passed on from a line the server wrote. */
const MAX_REASON = 300

/**
 * Whether a stderr line can say why the server stopped. An uncaught error prints its source
 * line, a caret, its message, its stack and Node's version; only the message says why.
 */
export function reasonLine(line: string): boolean {
  return !/^\s+at |^\s*\^+\s*$|^Node\.js v\d|^\s*[{}]\s*$|^\s+[\w$]+: |^file:\/\/\/|^\s*throw\b/.test(
    line,
  )
}

/** Whether a line of a running server tells of an error, not of something it got over. */
const TELLS_ERROR = /(?:^|[\s[(])(?:[A-Z][\w$]*)?(?:Error|Exception)\b|FATAL ERROR/

/** V8's own words for a full memory say nothing to a person. */
function plainReason(line: string): string {
  return /heap out of memory|heap limit|Zone Allocation failed/i.test(line)
    ? 'it ran out of memory'
    : line
}

type SupervisorCallbacks = {
  /** The app's last run was not ended by the person (run-mark.ts), and its server went with it. */
  afterCrash?: boolean | undefined
  onLog: (line: string) => void
  /**
   * The server came to its end by itself (never through `stop()`), with whether it had said
   * that it listens. At once; `onExited` follows when its last output is here.
   */
  onCrashed?: ((ready: boolean) => void) | undefined
  onExited?: ((exit: ServerExit) => void) | undefined
  /** The server met an error nobody handled and went on; its stack, for the crash log. */
  onSurvivedError?: ((text: string) => void) | undefined
  /** `stop()` had to end it by force: it did not save and close in time. */
  onForced?: ((pulse: ServerExit['pulse']) => void) | undefined
  /**
   * A launch attempt ended before its server said it listens, or the restarts ended because a
   * server that starts keeps stopping (never for one that ran and stopped once). After a taken
   * port, and after the restarts ended, nothing is started again until `retryNow()`.
   */
  onStartFailed?: ((failure: ServerStartFailure) => void) | undefined
  /** Called once when the supervisor gives up, for a user-facing surface. */
  onGaveUp?: (() => void) | undefined
  /** Whether a line the running server wrote says it now accepts connections. */
  isReadyLine?: ((line: string) => boolean) | undefined
  /**
   * The server says whether an agent uses the computer: show or hide the pill and the stop
   * key, and return whether the pill is shown now. Also called with false when the server ends.
   */
  onComputerUse?: ((using: boolean) => boolean) | undefined
  /** Ends the interface's terminals in a folder; settles once they are gone. */
  onEndTerminals?: ((folder: string) => Promise<void>) | undefined
  /**
   * Reaps detached child process groups left behind by a server that died hard
   * (SIGKILL, OOM, native crash) or was force-stopped. Invoked immediately on exit
   * with the dead server's PID when known, and awaited before launching a replacement.
   */
  onReapOrphans?: ((ownerPid?: number) => void | Promise<void>) | undefined
}

type CommandSupervisorOptions = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  cwd?: string | undefined
  spawnFn?: typeof spawn
}

export type SupervisedServerProcess = {
  pid?: number | undefined
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  kill: () => boolean
  /**
   * A forced stop of the server and every process it started. kill() ends the
   * server alone; on Windows the agent CLIs behind its .cmd shims, and what
   * they started, would run on without it.
   */
  killTree?: () => Promise<void>
  requestShutdown?: () => void | Promise<void>
  /** Asks the server to stop every chat's computer use, over the same private channel. */
  requestStopComputerUse?: () => void
  /** Messages the server sends this process over the private channel. */
  onMessage?: (listener: (value: unknown) => void) => void
  /** Sends the server a message over the private channel. */
  post?: (message: unknown) => void
  onError: (listener: (error: unknown) => void) => void
  onExit: (listener: (code: number | null, signal: NodeJS.Signals | null) => void) => void
}

type ProcessSupervisorOptions = {
  /** `marks`: what this launch's server finds in its environment besides the usual. */
  launch: (marks: NodeJS.ProcessEnv) => SupervisedServerProcess
}

export type SupervisorOptions = SupervisorCallbacks &
  (CommandSupervisorOptions | ProcessSupervisorOptions)

function supervisedChildProcess(child: ChildProcess): SupervisedServerProcess {
  return {
    get pid() {
      return child.pid
    },
    stdout: child.stdout,
    stderr: child.stderr,
    kill: () => child.kill('SIGKILL'),
    requestShutdown: () =>
      new Promise<void>((resolve, reject) => {
        if (!child.connected) {
          reject(new Error('Server shutdown channel is closed'))
          return
        }
        child.send({ type: 'harness:shutdown' }, (error) => {
          if (error) reject(error)
          else resolve()
        })
      }),
    requestStopComputerUse: () => {
      if (child.connected) child.send({ type: COMPUTER_USE_STOP_MESSAGE }, () => undefined)
    },
    onMessage: (listener) => child.on('message', listener),
    post: (message) => {
      if (child.connected) child.send(message as object, () => undefined)
    },
    onError: (listener) => child.on('error', listener),
    onExit: (listener) => child.on('exit', listener),
  }
}

export class ServerSupervisor {
  readonly #options: SupervisorOptions
  #child: SupervisedServerProcess | undefined
  #stopped = false
  #failures = 0
  #startedAt = 0
  #restartTimer: NodeJS.Timeout | undefined
  #stopPromise: Promise<void> | undefined
  #gaveUp = false
  /** The running child wrote its ready line. Reset by every launch attempt. */
  #ready = false
  #readyWaiters = new Set<() => void>()
  /** What the running server last said of itself. */
  #pulse: ServerExit['pulse']
  /** The running server last said an agent uses the computer. */
  #usingComputer = false
  /** What the current attempt's server last wrote on stderr, and a port it said was taken. */
  #lastError: string | undefined
  #takenPort: number | undefined
  /** The last error a server said, across attempts: the reason once the restarts end. */
  #lastWords: { text: string; at: number } | undefined
  #orphanCleanup: Promise<void> | undefined
  #startingAfterCleanup = false
  /**
   * A server that served ended by itself, in this run of the app or with the last one. Every later
   * launch follows from that, also when one in between never came to listen; a quit or an update
   * never launches from here again.
   */
  #afterCrash: boolean

  constructor(options: SupervisorOptions) {
    this.#options = options
    this.#afterCrash = options.afterCrash === true
  }

  /** True after restarts stopped and before a deliberate restart. */
  get gaveUp(): boolean {
    return this.#gaveUp
  }

  /**
   * Asks the running server to stop every chat's computer use, without the window's page.
   * False when no server runs or it has no channel for it.
   */
  stopComputerUse(): boolean {
    const request = this.#child?.requestStopComputerUse
    if (!request) return false
    try {
      request()
      return true
    } catch {
      return false
    }
  }

  /** Starts again after giving up. Only a user action calls this, so it cannot loop. */
  restart(): boolean {
    if (this.#stopped || this.#child || this.#startingAfterCleanup || !this.#gaveUp) return false
    this.#gaveUp = false
    this.#failures = 0
    this.#lastWords = undefined
    this.#startAfterCleanup(this.#orphanCleanup)
    return true
  }

  /**
   * Starts the server now: after restarts stopped (a taken port, a server that kept dying)
   * or instead of waiting for the next one. Only a user action calls this, so it cannot loop.
   */
  retryNow(): boolean {
    if (this.#stopped || this.#child || this.#startingAfterCleanup) return false
    if (this.#gaveUp) return this.restart()
    if (!this.#restartTimer) return false
    clearTimeout(this.#restartTimer)
    this.#restartTimer = undefined
    this.#startAfterCleanup(this.#orphanCleanup)
    return true
  }

  /**
   * Settles once the current launch attempt's child says it is ready, once that
   * attempt ends (a port another app holds, a crash), or after `timeoutMs`. At
   * once while the child already listens, and when no attempt runs or is due.
   * A ready line from an earlier child never settles a later attempt's wait.
   */
  whenReady(timeoutMs = SERVER_READY_WAIT_MS): Promise<void> {
    if (this.#child ? this.#ready : !this.#restartTimer && !this.#startingAfterCleanup)
      return Promise.resolve()
    return new Promise((resolve) => {
      const release = () => {
        clearTimeout(deadline)
        this.#readyWaiters.delete(release)
        resolve()
      }
      const deadline = setTimeout(release, timeoutMs)
      this.#readyWaiters.add(release)
    })
  }

  #reapOrphans(ownerPid: number | undefined): Promise<void> {
    const reap = this.#options.onReapOrphans
    if (!reap) return Promise.resolve()
    const invoke = () =>
      new Promise<void>((resolve) => {
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          clearTimeout(budget)
          resolve()
        }
        const budget = setTimeout(finish, SERVER_TREE_STOP_BUDGET_MS)
        budget.unref?.()
        let result: void | Promise<void>
        try {
          result = reap(ownerPid)
        } catch (error: unknown) {
          this.#options.onLog(`orphan cleanup failed: ${String(error)}`)
          finish()
          return
        }
        void Promise.resolve(result)
          .catch((error: unknown) => {
            this.#options.onLog(`orphan cleanup failed: ${String(error)}`)
          })
          .finally(finish)
      })
    const chained = this.#orphanCleanup ? this.#orphanCleanup.then(invoke) : invoke()
    this.#orphanCleanup = chained
    void chained.finally(() => {
      if (this.#orphanCleanup === chained) this.#orphanCleanup = undefined
    })
    return chained
  }

  #startAfterCleanup(cleanup: Promise<void> | undefined): void {
    if (!cleanup) {
      this.start()
      return
    }
    if (this.#startingAfterCleanup) return
    this.#startingAfterCleanup = true
    void cleanup.finally(() => {
      this.#startingAfterCleanup = false
      if (!this.#stopped && !this.#child) this.start()
    })
  }

  #releaseReadyWaiters(): void {
    for (const release of this.#readyWaiters) release()
  }

  start(): void {
    if (this.#stopped || this.#child) return
    this.#ready = false
    this.#lastError = undefined
    this.#takenPort = undefined
    this.#pulse = undefined
    this.#startedAt = Date.now()
    const marks = this.#afterCrash ? { [AFTER_CRASH_VARIABLE]: '1' } : {}
    const child =
      'launch' in this.#options
        ? this.#options.launch(marks)
        : supervisedChildProcess(
            (this.#options.spawnFn ?? spawn)(this.#options.command, this.#options.args, {
              env: { ...this.#options.env, ...marks },
              ...(this.#options.cwd ? { cwd: this.#options.cwd } : {}),
              stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
              windowsHide: true,
            }),
          )
    this.#child = child
    const startedAt = this.#startedAt
    const stderr: string[] = []
    let ended: (() => void) | undefined
    let reported = false
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    // Pipes split writes anywhere, so ready markers must be matched on whole lines.
    const forward = (stream: NodeJS.ReadableStream | null, errors = false) => {
      if (!stream) return
      let pending = ''
      const emit = (line: string) => {
        if (!line.trim()) return
        this.#options.onLog(line)
        if (errors) {
          stderr.push(line)
          if (stderr.length > KEPT_STDERR_LINES) stderr.shift()
          if (reasonLine(line) && TELLS_ERROR.test(line))
            this.#lastWords = {
              text: plainReason(line.trim().replace(/^\[server\]\s*/, '')).slice(0, MAX_REASON),
              at: Date.now(),
            }
        }
        if (this.#child === child && !this.#ready) {
          this.#takenPort ??= takenPortIn(line)
          if (errors && reasonLine(line))
            this.#lastError = line
              .trim()
              .replace(/^\[server\]\s*/, '')
              .slice(0, MAX_REASON)
        }
        if (this.#child === child && !this.#ready && this.#options.isReadyLine?.(line)) {
          this.#ready = true
          this.#releaseReadyWaiters()
        }
      }
      stream.on('data', (chunk: string) => {
        const lines = (pending + chunk).split(/\r?\n/)
        pending = lines.pop() ?? ''
        for (const line of lines) emit(line)
        // A runaway line without a newline must not grow without bound. It
        // goes out after the whole lines that came before it.
        if (pending.length > MAX_LOG_LINE) {
          emit(pending)
          pending = ''
        }
      })
      stream.on('end', () => {
        emit(pending)
        pending = ''
        if (errors) ended?.()
      })
    }
    // Told once, when the server's last words are here or after a moment without them.
    const report = (code: number | null, signal: NodeJS.Signals | null, ready: boolean) => {
      if (reported || !this.#options.onExited) return
      reported = true
      const ranForMs = Date.now() - startedAt
      const pulse = this.#pulse
      ended = () => {
        ended = undefined
        clearTimeout(drain)
        try {
          this.#options.onExited?.({ code, signal, ready, ranForMs, stderr: [...stderr], pulse })
        } catch (error) {
          this.#options.onLog(`crash could not be recorded: ${String(error)}`)
        }
      }
      const drain = setTimeout(() => ended?.(), STDERR_DRAIN_MS)
    }
    forward(child.stdout)
    forward(child.stderr, true)
    child.onMessage?.((value) => this.#serverMessage(child, value))
    child.onError((error) => {
      this.#options.onLog(`server failed to start: ${String(error)}`)
      if (this.#child === child) {
        this.#lastError ??= String(error).slice(0, MAX_REASON)
        stderr.push(String(error))
        if (!this.#stopped) report(null, null, this.#ready)
      }
      this.#onExit(child)
    })
    child.onExit((code, signal) => {
      this.#options.onLog(`server exited (code ${code ?? 'null'}, signal ${signal ?? 'null'})`)
      if (this.#child === child) {
        this.#lastError ??= signal
          ? `it was stopped (${signal})`
          : `it exited with code ${code ?? 'null'}`
        if (!this.#stopped) report(code, signal, this.#ready)
      }
      this.#onExit(child)
    })
  }

  stop(): Promise<void> {
    if (this.#stopPromise) return this.#stopPromise
    this.#stopped = true
    if (this.#restartTimer) clearTimeout(this.#restartTimer)
    this.#restartTimer = undefined
    this.#releaseReadyWaiters()
    const child = this.#child
    if (!child) return (this.#stopPromise = Promise.resolve())
    let resolve!: () => void
    this.#stopPromise = new Promise<void>((done) => {
      resolve = done
    })
    let finished = false
    let forced = false
    const finish = () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (this.#child === child) this.#child = undefined
      resolve()
    }
    const forceStop = () => {
      if (finished || forced) return
      forced = true
      clearTimeout(timer)
      const deadPid = child.pid
      try {
        this.#options.onForced?.(this.#pulse)
      } catch (error) {
        this.#options.onLog(`forced stop could not be recorded: ${String(error)}`)
      }
      if (child.killTree) {
        // The app still quits when taskkill is slow on a loaded PC.
        const budget = setTimeout(finish, SERVER_TREE_STOP_BUDGET_MS)
        void child
          .killTree()
          .catch((error: unknown) => {
            this.#options.onLog(`server could not be stopped: ${String(error)}`)
          })
          .then(() =>
            this.#options.onReapOrphans ? this.#reapOrphans(deadPid) : Promise.resolve(),
          )
          .finally(() => {
            clearTimeout(budget)
            finish()
          })
        return
      }
      try {
        child.kill()
      } catch (error) {
        this.#options.onLog(`server could not be stopped: ${String(error)}`)
      }
      if (this.#options.onReapOrphans) {
        void this.#reapOrphans(deadPid).finally(finish)
      } else {
        finish()
      }
    }
    const timer = setTimeout(forceStop, SERVER_SHUTDOWN_TIMEOUT_MS)
    child.onExit(finish)
    if (child.requestShutdown) {
      void Promise.resolve()
        .then(() => child.requestShutdown!())
        .catch(forceStop)
    } else forceStop()
    return this.#stopPromise
  }

  /**
   * What the server says over the private channel: how it is doing, kept for the crash log, and
   * its notice about computer use. For that one the pill and key follow it, and the server hears
   * whether the pill is shown, since it acts only once it is. The window's page has no part.
   */
  #serverMessage(child: SupervisedServerProcess, value: unknown): void {
    if (this.#child !== child) return
    const pulse = serverPulse(value)
    if (pulse) {
      this.#pulse = { ...pulse, at: Date.now() }
      return
    }
    const survived = survivedError(value)
    if (survived !== undefined) return this.#options.onSurvivedError?.(survived)
    const ending = endTerminalsRequest(value)
    if (ending) return this.#endTerminals(child, ending)
    const notice = computerUseNotice(value)
    if (!notice) return
    let shown = false
    try {
      shown = this.#options.onComputerUse?.(notice.using) === true
    } catch (error) {
      this.#options.onLog(`computer-use pill failed: ${String(error)}`)
    }
    this.#usingComputer = notice.using
    try {
      child.post?.({ type: COMPUTER_USE_SHOWN_MESSAGE, seq: notice.seq, shown })
    } catch (error) {
      this.#options.onLog(`could not answer the server about the pill: ${String(error)}`)
    }
  }

  #endTerminals(child: SupervisedServerProcess, request: { seq: number; folder: string }): void {
    void Promise.resolve(this.#options.onEndTerminals?.(request.folder))
      .catch((error: unknown) => {
        this.#options.onLog(`terminals did not end: ${String(error)}`)
      })
      .then(() => {
        if (this.#child === child) child.post?.({ type: TERMINALS_ENDED_MESSAGE, seq: request.seq })
      })
      .catch(() => {
        // The channel closed meanwhile: the server stops waiting by itself.
      })
  }

  #reportStartFailure(failure: ServerStartFailure): void {
    try {
      this.#options.onStartFailed?.(failure)
    } catch (error) {
      this.#options.onLog(`start failure could not be reported: ${String(error)}`)
    }
  }

  #onExit(child: SupervisedServerProcess): void {
    if (this.#child !== child) return
    // A server that is gone uses nothing: the pill and key go.
    if (this.#usingComputer) {
      this.#usingComputer = false
      try {
        this.#options.onComputerUse?.(false)
      } catch {
        // Logged when it was shown; nothing more to do here.
      }
    }
    const startFailed = !this.#ready
    const deadPid = child.pid
    this.#child = undefined
    this.#ready = false
    // This attempt is over: its waiters go and find out what holds the port.
    this.#releaseReadyWaiters()
    if (this.#stopped) return
    if (!startFailed) this.#afterCrash = true
    // Reap detached agent groups of the dead server immediately, even if we back off or give up.
    const cleanup = this.#options.onReapOrphans ? this.#reapOrphans(deadPid) : undefined
    try {
      this.#options.onCrashed?.(!startFailed)
    } catch (error) {
      this.#options.onLog(`crash could not be noted: ${String(error)}`)
    }
    if (startFailed && this.#takenPort !== undefined) {
      // Starting again cannot free a port another program holds: wait for Retry.
      this.#options.onLog(`port ${this.#takenPort} is taken; not restarting until Retry`)
      this.#gaveUp = true
      this.#failures = 0
      this.#reportStartFailure({ kind: 'port-taken', port: this.#takenPort })
      return
    }
    if (startFailed)
      this.#reportStartFailure({
        kind: 'failed',
        reason: plainReason(this.#lastError ?? 'it stopped'),
      })
    const now = Date.now()
    const healthy = now - this.#startedAt >= HEALTHY_RUN_MS
    // An error a long run got over is not why it stopped, nor why the next ones do.
    if (healthy && this.#lastWords && now - this.#lastWords.at > LAST_WORDS_MS)
      this.#lastWords = undefined
    this.#failures = healthy ? 1 : this.#failures + 1
    if (this.#failures > MAX_CONSECUTIVE_FAILURES) {
      this.#options.onLog('server keeps dying; giving up on restarts')
      this.#gaveUp = true
      // One that never became ready has just said why itself.
      if (!startFailed)
        this.#reportStartFailure({
          kind: 'stopping',
          reason: this.#lastWords?.text ?? this.#lastError ?? 'it stopped',
        })
      this.#options.onGaveUp?.()
      return
    }
    const delay = restartDelayMs(this.#failures)
    this.#options.onLog(`restarting server in ${delay}ms (attempt ${this.#failures})`)
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = undefined
      this.#startAfterCleanup(cleanup)
    }, delay)
  }
}
