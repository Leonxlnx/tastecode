import {
  spawn,
  spawnSync,
  ChildProcess,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from 'node:child_process'
import { programFile, systemProgram } from './locate.js'

export type KillableProcess = Pick<ChildProcess, 'exitCode' | 'signalCode' | 'pid' | 'kill'>

const groups = new WeakMap<KillableProcess, number>()
const stopping = new WeakMap<KillableProcess, Promise<void>>()

/** Owned children whose exit this process has not seen, and POSIX groups not yet retired. */
const unfinished = new Set<ChildProcess>()
const openGroups = new Set<number>()
let stopsOwnedTreesAtExit = false

export type OwnedSpawnOptions = SpawnOptions & {
  /**
   * POSIX: leave the process group running when its leader exits, until
   * `killTree` or this process's exit stops it. For a CLI that exits after
   * every turn while a server it started is meant to stay up.
   */
  keepGroupAfterExit?: boolean
  /**
   * This process's exit leaves the program to finish by itself instead of stopping it. For
   * one that writes the user's files, where half the work is worse than none or all of it.
   */
  runsPastExit?: boolean
}

/**
 * Native executable spawn with a private process group on POSIX. A bare `command` is looked
 * up on PATH here and started by its full path, never from `cwd` (locate.ts).
 *
 * On Windows it gets a console without a window, which everything it starts shares, unless
 * the caller says `windowsHide: false`. It is never detached there: a detached program has no
 * console, so each console program it starts would open a black window of its own.
 */
export function spawnOwned(
  command: string,
  args: readonly string[],
  options?: OwnedSpawnOptions & { stdio?: 'pipe' | ['pipe', 'pipe', 'pipe'] },
): ChildProcessWithoutNullStreams
export function spawnOwned(
  command: string,
  args: readonly string[],
  options: OwnedSpawnOptions,
): ChildProcess
export function spawnOwned(
  command: string,
  args: readonly string[],
  options: OwnedSpawnOptions = {},
): ChildProcess {
  const { keepGroupAfterExit, runsPastExit, ...spawnOptions } = options
  const cwd = typeof spawnOptions.cwd === 'string' ? spawnOptions.cwd : undefined
  const program = programFile(command, spawnOptions.env, cwd)
  const child = spawn(program, args, {
    windowsHide: true,
    ...spawnOptions,
    detached: process.platform !== 'win32',
  })
  if (child.pid && !runsPastExit) ownUntilExit(child)
  if (process.platform !== 'win32' && child.pid) {
    const group = child.pid
    groups.set(child, group)
    if (!runsPastExit) openGroups.add(group)
    // The leader can exit before a background command. Keep its descendants
    // inside the same owned lifetime, and retire the group before pid reuse.
    if (keepGroupAfterExit) child.once('exit', () => retireWhenEmpty(child, group))
    else {
      child.once('exit', () => {
        void killTree(child).catch(() => undefined)
      })
    }
  }
  return child
}

/** Whether child's POSIX process group is still owned: its members have not all ended. */
export function holdsProcessGroup(child: KillableProcess): boolean {
  return groups.has(child)
}

/** How often a group kept after its leader's exit is checked for members. */
const KEPT_GROUP_POLL_MS = 2_000

/**
 * Retires a group kept after its leader exited once its last member is gone,
 * so its id is never signalled after the system may hand it out again.
 */
function retireWhenEmpty(child: KillableProcess, group: number): void {
  const timer = setInterval(() => {
    let empty: boolean
    try {
      empty = !groupExists(group)
    } catch {
      // EPERM while the last member disappears: look again next time.
      return
    }
    if (!empty && groups.get(child) === group) return
    clearInterval(timer)
    if (groups.get(child) === group) groups.delete(child)
    openGroups.delete(group)
  }, KEPT_GROUP_POLL_MS)
  timer.unref()
}

/** Terminate only a tree we own, then wait for bounded TERM/KILL escalation. */
export function killTree(child: KillableProcess): Promise<void> {
  return stopTree(child, true)
}

/**
 * How long a short command that missed its time limit may go on by itself
 * before its tree is stopped after all.
 */
export const LEFT_RUNNING_LIMIT_MS = 60_000

export type LeftRunningProcess = KillableProcess &
  Pick<ChildProcess, 'unref' | 'once' | 'stdin' | 'stdout' | 'stderr'>

/**
 * Stop waiting for a short command without stopping it.
 *
 * A version or sign-in probe that misses its limit on a loaded PC is nearly
 * always slow, not stuck: it answers a few seconds later and exits. Stopping
 * its tree started `taskkill`, and a second one 5 s later, and every process
 * start holds this process's event loop for up to seconds under load (33
 * taskkill runs, 17 s, in one session). The command now finishes by itself and
 * no longer keeps this process alive. One that is still running after
 * `limitMs` is stuck: its tree is stopped then, with a single taskkill run.
 */
export function leaveRunning(child: LeftRunningProcess, limitMs = LEFT_RUNNING_LIMIT_MS): void {
  const exited = () => child.exitCode != null || child.signalCode != null
  if (exited()) return
  child.unref()
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    // Pipes are sockets; a stream without a handle has nothing to release.
    ;(stream as { unref?: () => unknown } | null)?.unref?.()
  }
  const timer = setTimeout(() => {
    if (!exited()) void stopTree(child, false).catch(() => undefined)
  }, limitMs)
  timer.unref()
  child.once('exit', () => clearTimeout(timer))
}

function stopTree(child: KillableProcess, retry: boolean): Promise<void> {
  const existing = stopping.get(child)
  if (existing) return existing
  const done = terminate(child, retry).catch((error: unknown) => {
    stopping.delete(child)
    throw error
  })
  // Some lifecycle hooks initiate cleanup without an await; callers that do
  // await still receive the failure and can retry with ownership preserved.
  void done.catch(() => undefined)
  stopping.set(child, done)
  return done
}

async function terminate(child: KillableProcess, retry: boolean): Promise<void> {
  const group = groups.get(child)
  if (group) {
    // Keep the group after its leader exits: children can still be alive.
    // Never derive a group from an arbitrary pid supplied by a caller.
    if ((await signalGroup(group, 'SIGTERM')) && !(await waitForGroupExit(group, 500))) {
      await signalGroup(group, 'SIGKILL')
      if (!(await waitForGroupExit(group, 1_000)) && !onlyZombiesRemain(group)) {
        throw new Error('Owned process group did not stop after forced termination')
      }
    }
    groups.delete(child)
    openGroups.delete(group)
    return
  }
  if (child.exitCode != null || child.signalCode != null) return
  // A failed spawn has no process to signal. Its native handle may still
  // contain pid 0, which means the caller's own process group on POSIX.
  if (!child.pid && child.kill === ChildProcess.prototype.kill) return
  if (process.platform === 'win32' && child.pid) {
    // taskkill takes about half a second. Run it asynchronously: a synchronous
    // call would stop the server's only event loop, and every stream with it.
    // taskkill can finish before Node observes the child's exit event.
    const exited = () => child.exitCode != null || child.signalCode != null
    const outcome = await stopWindowsTree(
      child.pid,
      () => {
        // Every late run failed, so no taskkill is walking the tree any more.
        if (!exited()) child.kill()
      },
      retry,
    )
    // taskkill still owns this stop. Killing the shim now would orphan the CLI
    // it started, so the stop is left to the run that is still going.
    if (outcome === 'running') return
    if (outcome === 'stopped' && (await waitUntil(exited, 500))) return
  }
  // Unregistered children and test doubles have no group ownership. Never
  // signal a guessed group, which could include the app or another task.
  child.kill()
  if (!child.pid) return
  if (await waitUntil(() => child.exitCode != null || child.signalCode != null, 500)) return
  child.kill('SIGKILL')
  if (!(await waitUntil(() => child.exitCode != null || child.signalCode != null, 1_000))) {
    throw new Error('Child process did not exit after forced termination')
  }
}

/**
 * A process that exits must not leave the trees it owns running. An orderly
 * stop ends each tree first, but a launch that was still starting, a read in
 * flight or a stop that had not finished yet was left behind: Node ends its
 * direct children on Windows (libuv's job object), so a .cmd shim died with
 * the server while the CLI behind it ran on, with every MCP server, `rg` and
 * `git` it had started. Each still-running tree is stopped here, from the
 * synchronous `exit` event: one `taskkill /T /F` on Windows, waited for while
 * the shims are still alive; a forced group signal on POSIX.
 */
function ownUntilExit(child: ChildProcess): void {
  unfinished.add(child)
  child.once('exit', () => unfinished.delete(child))
  if (stopsOwnedTreesAtExit) return
  stopsOwnedTreesAtExit = true
  process.once('exit', () => stopUnfinishedTrees())
}

/** Pids per taskkill run, well inside the Windows command-line limit. */
const TASKKILL_PIDS_PER_RUN = 200

/** Stop every owned tree still running. Synchronous; for the `exit` event. */
export function stopUnfinishedTrees(
  launch: (args: string[]) => void = runTaskkillBeforeExit,
): void {
  if (process.platform === 'win32') {
    // A pid stays reserved while Node still holds its process handle, which it
    // does until it sees the exit, so none of these can name another process.
    const pids = [...unfinished].flatMap((child) => (child.pid ? [child.pid] : []))
    for (let start = 0; start < pids.length; start += TASKKILL_PIDS_PER_RUN) {
      const batch = pids.slice(start, start + TASKKILL_PIDS_PER_RUN)
      launch([...batch.flatMap((pid) => ['/pid', String(pid)]), '/T', '/F'])
    }
    return
  }
  for (const group of openGroups) {
    try {
      process.kill(-group, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
}

/** How long the exit may wait for taskkill; it has needed 30 s on a loaded PC. */
const EXIT_TASKKILL_TIMEOUT_MS = 10_000

function runTaskkillBeforeExit(args: string[]): void {
  try {
    // Waited for on purpose. Once this process is gone, Node's job object ends
    // the shims at once, and taskkill can only walk a tree from a live root: a
    // detached run started here found them gone, and the CLIs behind them ran on.
    spawnSync(systemProgram('taskkill'), args, {
      stdio: 'ignore',
      windowsHide: true,
      timeout: EXIT_TASKKILL_TIMEOUT_MS,
    })
  } catch {
    // Nothing else can be done while exiting.
  }
}

/** The owned children this process still waits for, for tests. */
export function unfinishedChildrenForTests(): ReadonlySet<ChildProcess> {
  return unfinished
}

/**
 * One `taskkill /T /F` run. `exit` resolves with its exit code, or null when it
 * could not start; `release` lets this process exit while the run continues.
 */
export type TaskkillRun = { exit: Promise<number | null>; release(): void }
export type TaskkillLauncher = (pid: number) => TaskkillRun

// taskkill usually needs half a second, but it has taken 30 s on a loaded PC.
// A second run starts when the first is slow or fails, and the caller stops
// waiting after the whole budget.
const TASKKILL_RETRY_AFTER_MS = 5_000
const TASKKILL_BUDGET_MS = 15_000

const launchTaskkillProcess: TaskkillLauncher = (pid) => {
  let killer: ChildProcess
  try {
    killer = spawn(systemProgram('taskkill'), ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    })
  } catch {
    return { exit: Promise.resolve(null), release: () => undefined }
  }
  const exit = new Promise<number | null>((resolve) => {
    killer.once('error', () => resolve(null))
    killer.once('exit', (code) => resolve(code))
  })
  return { exit, release: () => killer.unref() }
}

let launchTaskkill = launchTaskkillProcess

/** Replace the taskkill launcher in tests; no argument restores the real one. */
export function setTaskkillLauncherForTests(launcher?: TaskkillLauncher): void {
  launchTaskkill = launcher ?? launchTaskkillProcess
}

/**
 * Stop a Windows process tree with `taskkill /T /F`, never by killing taskkill.
 *
 * Every npm CLI starts as cmd.exe running a .cmd shim, so `pid` is the shim and
 * the real CLI is its child. Windows does not stop children with their parent,
 * and once the shim is gone `taskkill /T` can no longer find the tree. Killing
 * a slow taskkill and then the shim is how dozens of `opencode serve` processes
 * outlived the app. A slow run keeps going while a second one is tried. After
 * the budget the runs are left to finish on their own, and `onLateFailure`
 * runs if every one of them then fails. Without `retry` there is only the
 * first run.
 *
 * `stopped`: a run exited cleanly. `failed`: every run exited with an error and
 * none is still running. `running`: the budget ran out with taskkill still busy.
 */
async function stopWindowsTree(
  pid: number,
  onLateFailure: () => void,
  retry: boolean,
): Promise<'stopped' | 'failed' | 'running'> {
  const startedAt = Date.now()
  const runs = [launchTaskkill(pid)]
  if (retry) {
    if ((await taskkillOutcome(runs, TASKKILL_RETRY_AFTER_MS)) === 'stopped') return 'stopped'
    runs.push(launchTaskkill(pid))
  }
  const outcome = await taskkillOutcome(runs, TASKKILL_BUDGET_MS - (Date.now() - startedAt))
  if (outcome === 'running') {
    for (const run of runs) run.release()
    void taskkillOutcome(runs).then((late) => {
      if (late === 'failed') onLateFailure()
    })
  }
  return outcome
}

/** Wait, up to `timeoutMs` when given, for any run to exit cleanly or for all to fail. */
function taskkillOutcome(
  runs: TaskkillRun[],
  timeoutMs?: number,
): Promise<'stopped' | 'failed' | 'running'> {
  return new Promise((resolve) => {
    let failed = 0
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => resolve('running'), Math.max(0, timeoutMs))
    const settle = (outcome: 'stopped' | 'failed') => {
      clearTimeout(timer)
      resolve(outcome)
    }
    for (const run of runs) {
      void run.exit.then((code) => {
        if (code === 0) settle('stopped')
        else if (++failed === runs.length) settle('failed')
      })
    }
  })
}

async function signalGroup(pid: number, signal: NodeJS.Signals): Promise<boolean> {
  try {
    process.kill(-pid, signal)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
    // macOS can report EPERM while the last group member is disappearing.
    // A new ESRCH probe, not EPERM itself, must confirm that it is gone.
    if (error instanceof Error && 'code' in error && error.code === 'EPERM') {
      if (await waitForGroupExit(pid, 100)) return false
    }
    throw error
  }
}

function groupExists(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
    throw error
  }
}

async function waitForGroupExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  let denied: Error | undefined
  while (true) {
    try {
      if (!groupExists(pid)) return true
      denied = undefined
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EPERM') throw error
      denied = error
    }
    if (Date.now() >= deadline) {
      if (denied) throw denied
      return false
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
  }
}

function onlyZombiesRemain(group: number): boolean {
  // kill(pid, 0) includes zombies. They cannot run code or hold open files,
  // but only their parent/init can reap them. Verify that distinction instead
  // of declaring a surviving, possibly live group stopped after a timeout.
  // One -o per column: BSD ps on macOS takes everything after the first `=`
  // as that column's header, so `pid=,pgid=,stat=` would print one column.
  const result = spawnSync(
    systemProgram('ps'),
    ['-A', '-o', 'pid=', '-o', 'pgid=', '-o', 'stat='],
    {
      encoding: 'utf8',
      timeout: 500,
      maxBuffer: 1024 * 1024,
    },
  )
  if (result.error || result.status !== 0) return false
  const members = result.stdout.split('\n').flatMap((line) => {
    const row = /^\s*\d+\s+(\d+)\s+(\S+)/.exec(line)
    return row && Number(row[1]) === group ? [row[2]!] : []
  })
  return members.length > 0 ? members.every((state) => state.startsWith('Z')) : !groupExists(group)
}

async function waitUntil(done: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() >= deadline) return false
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
  }
  return true
}
