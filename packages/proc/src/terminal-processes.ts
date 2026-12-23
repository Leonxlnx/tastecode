import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { systemProgram } from './locate.js'

const execFileAsync = promisify(execFile)

/**
 * One POSIX process as `ps` reports it: its parent, process group, its
 * terminal's foreground group, its session, whether it leads that session, and
 * whether it has exited and only waits to be reaped.
 */
export type ProcessRow = {
  pid: number
  parent: number
  group: number
  foreground: number
  /**
   * Only ever compared. Linux prints the session id; macOS prints 0 for every
   * process, so there the session re-check of a job guards nothing.
   */
  session: string
  leader: boolean
  zombie: boolean
}
/** Reads and signals POSIX processes; injectable so tests need no real job. */
export type Processes = {
  /**
   * These processes, read synchronously: a close has to learn which job holds
   * the terminal before node-pty hangs it up.
   */
  inspect(pids: number[]): ProcessRow[]
  /** Every process, or undefined when they cannot be listed. */
  list(): Promise<ProcessRow[] | undefined>
  signal(group: number, signal: NodeJS.Signals): void
}

/** The shell behind a PTY, only when this process forked it as a session leader. */
export function ownedShell(rows: ProcessRow[], pid: number): ProcessRow | undefined {
  const shell = rows.find((row) => row.pid === pid)
  // A stale or foreign pid must never become authority to signal a group.
  return shell?.leader && shell.parent === globalThis.process.pid && shell.group === pid
    ? shell
    : undefined
}

// One -o per column: BSD ps on macOS takes everything after the first `=` as
// that column's header, so `-o pid=,ppid=` would print one column.
const PS_COLUMNS = ['pid=', 'ppid=', 'pgid=', 'tpgid=', 'sess=', 'stat='].flatMap((column) => [
  '-o',
  column,
])

/**
 * Windows has no process groups to escalate: closing a ConPTY makes node-pty
 * terminate every process attached to that console.
 */
export const processTable: Processes = {
  inspect(pids) {
    if (globalThis.process.platform === 'win32' || pids.length === 0) return []
    const result = spawnSync(systemProgram('ps'), [...PS_COLUMNS, '-p', pids.join(',')], {
      encoding: 'utf8',
      timeout: 1_000,
    })
    return result.error ? [] : processRows(result.stdout)
  },
  async list() {
    try {
      const { stdout } = await execFileAsync(systemProgram('ps'), ['-A', ...PS_COLUMNS], {
        encoding: 'utf8',
        timeout: 1_000,
        maxBuffer: 4 * 1024 * 1024,
      })
      return processRows(stdout)
    } catch {
      return undefined
    }
  },
  signal(group, signal) {
    try {
      globalThis.process.kill(-group, signal)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  },
}

function processRows(stdout: string): ProcessRow[] {
  return stdout.split('\n').flatMap((line) => {
    const fields = line.trim().split(/\s+/)
    if (fields.length !== 6) return []
    const [pid, parent, group, foreground] = fields.slice(0, 4).map(Number)
    const [session = '', state = ''] = fields.slice(4)
    if (![pid, parent, group, foreground].every(Number.isInteger)) return []
    return [
      {
        pid: pid!,
        parent: parent!,
        group: group!,
        foreground: foreground!,
        session,
        leader: state.includes('s'),
        zombie: state.startsWith('Z'),
      },
    ]
  })
}
