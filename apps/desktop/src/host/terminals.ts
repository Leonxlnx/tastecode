/** The Terminal panel's shells: which program they run, where they open and how they end. */
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { homedir, release } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { IPty, spawn as Spawn } from 'node-pty'
import { PRODUCT_NAME } from '@harness/contracts/product'
import { applyTerminalLocale } from '@harness/proc/desktop-path'
import { killTree } from '@harness/proc/kill'
import { programFolders, systemProgram } from '@harness/proc/locate'
import { ownedShell, processTable, type Processes } from '@harness/proc/terminal-processes'

const isWindows = process.platform === 'win32'

export function terminalShell(): string {
  if (!isWindows) return process.env['SHELL'] ?? '/bin/bash'
  // By its full path: the terminal opens in a project, where a name could be a file of it.
  const newest = programFolders(process.env['PATH'] ?? '')
    .map((dir) => join(dir, 'pwsh.exe'))
    .find((file) => {
      try {
        lstatSync(file)
        return true
      } catch {
        return false
      }
    })
  return newest ?? systemProgram('WindowsPowerShell\\v1.0\\powershell')
}

export const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** One spelling of a folder: links and Windows' short names resolved. */
function real(folder: string): string {
  try {
    return realpathSync.native(folder)
  } catch {
    return resolve(folder)
  }
}

/** Whether `place` is `folder` or lies below it. */
function holds(folder: string, place: string): boolean {
  const inner = relative(real(folder), real(place))
  return !isAbsolute(inner) && inner !== '..' && !inner.startsWith(`..${sep}`)
}

/** The build of Windows (`10.0.26100` is 26100), which the interface's terminal needs. */
export function windowsBuild(
  platform: NodeJS.Platform = process.platform,
  version = release(),
): number | undefined {
  const build = platform === 'win32' ? Number(version.split('.')[2]) : NaN
  return Number.isInteger(build) && build > 0 ? build : undefined
}

/** Where a terminal opens, and its size. Without a folder it opens at home. */
export type TerminalPlace = { cwd?: string | undefined; cols: number; rows: number }

/** The terminal, or why there is none, in words for its pane. */
export type OpenedTerminal = { term: IPty } | { problem: string }

export class TerminalShells {
  readonly #spawn: typeof Spawn
  readonly #look: () => string
  /** The terminals that run, in every window, and the folder each was opened in. */
  readonly #open = new Map<IPty, string>()
  /** The shell's program, looked up once and again when it does not start. */
  shell: string

  constructor(spawn: typeof Spawn, look: () => string = terminalShell) {
    this.#spawn = spawn
    this.#look = look
    this.shell = look()
  }

  open(place: TerminalPlace): OpenedTerminal {
    // Never somewhere else without a word: what is typed is meant for that folder.
    if (place.cwd && !isFolder(place.cwd))
      return { problem: `This folder no longer exists: ${place.cwd}` }
    try {
      return { term: this.#start(place) }
    } catch {
      // Its program was removed or moved while the app ran, or the system had none to give.
      this.shell = this.#look()
    }
    try {
      return { term: this.#start(place) }
    } catch (error) {
      console.error('[host] terminal did not start', error)
      const reason = error instanceof Error ? error.message : String(error)
      return { problem: `The terminal couldn’t start: ${reason}` }
    }
  }

  /** Every terminal that runs. */
  get running(): IPty[] {
    return [...this.#open.keys()]
  }

  /** The terminals opened in a folder or below it. */
  within(folder: string): IPty[] {
    return [...this.#open].filter(([, place]) => holds(folder, place)).map(([term]) => term)
  }

  #start({ cwd, cols, rows }: TerminalPlace): IPty {
    const env: NodeJS.ProcessEnv = { ...process.env, TERM_PROGRAM: PRODUCT_NAME }
    applyTerminalLocale(env)
    const place = cwd || homedir()
    const term = this.#spawn(this.shell, isWindows ? ['-NoLogo'] : ['-l'], {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: place,
      env,
    })
    this.#open.set(term, place)
    term.onExit(() => this.#open.delete(term))
    return term
  }
}

/**
 * How many of these terminals run a program in front of their shell. Not known on Windows,
 * where nobody asks: a closed window only hides there, and its terminals go on.
 */
export function busyTerminals(terms: IPty[], processes: Processes = processTable): number {
  const rows = processes.inspect(terms.map(({ pid }) => pid))
  return terms.filter(({ pid }) => {
    const shell = ownedShell(rows, pid)
    return shell !== undefined && shell.foreground > 1 && shell.foreground !== shell.group
  }).length
}

/** How long each step of ending a terminal may take off Windows, from its start. */
const CLOSE_STEPS = { hangup: 3_000, terminate: 3_000, kill: 1_000 }
/** Quitting: when each step ends at the latest, all within the time main gives this process. */
const QUIT_STEPS = { hangup: 200, terminate: 1_000, kill: 1_300 }
const POLL_MS = 100
type CloseStep = keyof typeof CLOSE_STEPS

function kill(term: IPty, signal?: string): void {
  try {
    term.kill(signal)
  } catch {
    // Already gone.
  }
}

/**
 * Windows: a terminal ends with its whole process tree. ConPTY ends the processes on its
 * console, but not what they started detached (a dev server, a browser).
 */
async function endTree(term: IPty): Promise<void> {
  // taskkill walks the tree from the shell, so the shell stays until it has; the pty is
  // closed only if that fails.
  const target = {
    pid: term.pid,
    exitCode: null as number | null,
    signalCode: null,
    kill: () => {
      kill(term)
      return true
    },
  }
  term.onExit(({ exitCode }) => {
    target.exitCode = exitCode
  })
  await killTree(target).catch(() => kill(term))
}

/**
 * Ends terminals. Elsewhere than on Windows a closed terminal only hangs up on its shell, and
 * a server that reads that as "reload" (gunicorn, nginx) or ignores it would run on with its
 * port and no window: what the shell ran in front is asked to end, then ended, as the
 * server's own terminals do (apps/server/src/terminal.ts). What runs in the background is
 * left alone, as a terminal app leaves it.
 */
export class TerminalEnds {
  readonly #processes: Processes
  readonly #platform: NodeJS.Platform
  readonly #ending = new Map<IPty, Promise<void>>()
  /** Wakes every wait, so that a quit shortens it at once. */
  readonly #waits = new Set<() => void>()
  #quitAt: number | undefined

  constructor(processes: Processes = processTable, platform: NodeJS.Platform = process.platform) {
    this.#processes = processes
    this.#platform = platform
  }

  /** Settles once the terminal has ended, or could not be ended. */
  end(term: IPty): Promise<void> {
    const already = this.#ending.get(term)
    if (already) return already
    const ending = (this.#platform === 'win32' ? endTree(term) : this.#hangUp(term)).catch(
      (error: unknown) => console.error('[host] a terminal did not end', error),
    )
    this.#ending.set(term, ending)
    void ending.then(() => this.#ending.delete(term))
    return ending
  }

  /** The app quits: what still ends does so in short steps. Settles once all of it has. */
  async quit(): Promise<void> {
    this.#quitAt ??= performance.now()
    for (const wake of this.#waits) wake()
    await Promise.all(this.#ending.values())
  }

  async #hangUp(term: IPty): Promise<void> {
    const { pid } = term
    // Read before the hangup: once the shell is gone nothing says what it ran in front.
    const shell = ownedShell(this.#processes.inspect([pid]), pid)
    kill(term)
    if (!shell || shell.foreground <= 1) return
    const { foreground, session } = shell
    /** Whether the shell or what it ran in front is still there; undefined: not known. */
    const left = async () => {
      const rows = (await this.#processes.list())?.filter((row) => !row.zombie)
      return (
        rows && {
          shell: ownedShell(rows, pid) !== undefined,
          // A number given to other processes meanwhile is of another session (not on macOS,
          // where ps prints 0 for all of them).
          front: rows.some((row) => row.group === foreground && row.session === session),
        }
      )
    }
    const after = async (step: CloseStep) => {
      const since = performance.now()
      for (;;) {
        const now = await left()
        if (now && !now.shell && !now.front) return undefined
        const time = this.#endOf(step, since) - performance.now()
        // What cannot be read is not signalled blindly.
        if (time <= 0) return now
        await this.#pause(Math.min(time, POLL_MS))
      }
    }
    for (const [step, signal] of [
      ['hangup', 'SIGTERM'],
      ['terminate', 'SIGKILL'],
    ] as const) {
      const still = await after(step)
      if (!still) return
      if (still.front) this.#processes.signal(foreground, signal)
      // A shell that ignored the hangup keeps its terminal open: nothing gentler is left.
      if (still.shell && foreground !== pid) kill(term, 'SIGKILL')
    }
    if (await after('kill')) console.error(`[host] process group ${foreground} did not end`)
  }

  /** When a step that began at `since` ends at the latest. */
  #endOf(step: CloseStep, since: number): number {
    const end = since + CLOSE_STEPS[step]
    return this.#quitAt === undefined ? end : Math.min(end, this.#quitAt + QUIT_STEPS[step])
  }

  #pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.#waits.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.#waits.add(done)
    })
  }
}
