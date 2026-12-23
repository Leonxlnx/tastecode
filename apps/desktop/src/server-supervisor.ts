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
  { kind: 'port-taken'; port: number } | { kind: 'failed'; reason: string }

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

type SupervisorCallbacks = {
  onLog: (line: string) => void
  /**
   * A launch attempt ended before its server said it listens (never for a server that ran
   * and stopped later). After a taken port nothing is started again until `retryNow()`.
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
}

type CommandSupervisorOptions = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  cwd?: string | undefined
  spawnFn?: typeof spawn
}

export type SupervisedServerProcess = {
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
  launch: () => SupervisedServerProcess
}

export type SupervisorOptions = SupervisorCallbacks &
  (CommandSupervisorOptions | ProcessSupervisorOptions)

function supervisedChildProcess(child: ChildProcess): SupervisedServerProcess {
  return {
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
  /** The running server last said an agent uses the computer. */
  #usingComputer = false
  /** What the current attempt's server last wrote on stderr, and a port it said was taken. */
  #lastError: string | undefined
  #takenPort: number | undefined

  constructor(options: SupervisorOptions) {
    this.#options = options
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
    if (this.#stopped || this.#child || !this.#gaveUp) return false
    this.#gaveUp = false
    this.#failures = 0
    this.start()
    return true
  }

  /**
   * Starts the server now: after restarts stopped (a taken port, a server that kept dying)
   * or instead of waiting for the next one. Only a user action calls this, so it cannot loop.
   */
  retryNow(): boolean {
    if (this.#stopped || this.#child) return false
    if (this.#gaveUp) return this.restart()
    if (!this.#restartTimer) return false
    clearTimeout(this.#restartTimer)
    this.#restartTimer = undefined
    this.start()
    return true
  }

  /**
   * Settles once the current launch attempt's child says it is ready, once that
   * attempt ends (a port another app holds, a crash), or after `timeoutMs`. At
   * once while the child already listens, and when no attempt runs or is due.
   * A ready line from an earlier child never settles a later attempt's wait.
   */
  whenReady(timeoutMs = SERVER_READY_WAIT_MS): Promise<void> {
    if (this.#child ? this.#ready : !this.#restartTimer) return Promise.resolve()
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

  #releaseReadyWaiters(): void {
    for (const release of this.#readyWaiters) release()
  }

  start(): void {
    if (this.#stopped || this.#child) return
    this.#ready = false
    this.#lastError = undefined
    this.#takenPort = undefined
    this.#startedAt = Date.now()
    const child =
      'launch' in this.#options
        ? this.#options.launch()
        : supervisedChildProcess(
            (this.#options.spawnFn ?? spawn)(this.#options.command, this.#options.args, {
              env: this.#options.env,
              ...(this.#options.cwd ? { cwd: this.#options.cwd } : {}),
              stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
              windowsHide: true,
            }),
          )
    this.#child = child
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    // Pipes split writes anywhere, so ready markers must be matched on whole lines.
    const forward = (stream: NodeJS.ReadableStream | null, errors = false) => {
      if (!stream) return
      let pending = ''
      const emit = (line: string) => {
        if (!line.trim()) return
        this.#options.onLog(line)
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
      })
    }
    forward(child.stdout)
    forward(child.stderr, true)
    child.onMessage?.((value) => this.#serverMessage(child, value))
    child.onError((error) => {
      this.#options.onLog(`server failed to start: ${String(error)}`)
      if (this.#child === child) this.#lastError ??= String(error).slice(0, MAX_REASON)
      this.#onExit(child)
    })
    child.onExit((code, signal) => {
      this.#options.onLog(`server exited (code ${code ?? 'null'}, signal ${signal ?? 'null'})`)
      if (this.#child === child) {
        this.#lastError ??= signal
          ? `it was stopped (${signal})`
          : `it exited with code ${code ?? 'null'}`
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
      if (child.killTree) {
        // The app still quits when taskkill is slow on a loaded PC.
        const budget = setTimeout(finish, SERVER_TREE_STOP_BUDGET_MS)
        void child
          .killTree()
          .catch((error: unknown) => {
            this.#options.onLog(`server could not be stopped: ${String(error)}`)
          })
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
      } finally {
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
   * The server's notice about computer use: the pill and key follow it, and the server hears
   * whether the pill is shown, since it acts only once it is. The window's page has no part.
   */
  #serverMessage(child: SupervisedServerProcess, value: unknown): void {
    if (this.#child !== child) return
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
    this.#child = undefined
    this.#ready = false
    // This attempt is over: its waiters go and find out what holds the port.
    this.#releaseReadyWaiters()
    if (this.#stopped) return
    if (startFailed && this.#takenPort !== undefined) {
      // Starting again cannot free a port another program holds: wait for Retry.
      this.#options.onLog(`port ${this.#takenPort} is taken; not restarting until Retry`)
      this.#gaveUp = true
      this.#failures = 0
      this.#reportStartFailure({ kind: 'port-taken', port: this.#takenPort })
      return
    }
    if (startFailed)
      this.#reportStartFailure({ kind: 'failed', reason: this.#lastError ?? 'it stopped' })
    const healthy = Date.now() - this.#startedAt >= HEALTHY_RUN_MS
    this.#failures = healthy ? 1 : this.#failures + 1
    if (this.#failures > MAX_CONSECUTIVE_FAILURES) {
      this.#options.onLog('server keeps dying; giving up on restarts')
      this.#gaveUp = true
      this.#options.onGaveUp?.()
      return
    }
    const delay = restartDelayMs(this.#failures)
    this.#options.onLog(`restarting server in ${delay}ms (attempt ${this.#failures})`)
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = undefined
      this.start()
    }, delay)
  }
}
