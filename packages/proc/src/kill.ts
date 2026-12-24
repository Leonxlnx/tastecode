import {
  execFile,
  spawn,
  spawnSync,
  ChildProcess,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
  if (child.pid && !runsPastExit) {
    ownUntilExit(child)
    trackOwnedChild(child, program, Boolean(keepGroupAfterExit))
  }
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
    untrackOwnedChild(child)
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
    untrackOwnedChild(child)
    return
  }
  if (child.exitCode != null || child.signalCode != null) {
    untrackOwnedChild(child)
    return
  }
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
  untrackOwnedChild(child)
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
  child.once('exit', () => {
    unfinished.delete(child)
    if (process.platform === 'win32') untrackOwnedChild(child)
  })
  child.once('error', () => {
    unfinished.delete(child)
    untrackOwnedChild(child)
  })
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
    removeActiveTrackerFile()
    return
  }
  for (const group of openGroups) {
    try {
      process.kill(-group, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
  removeActiveTrackerFile()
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

const OWNED_PROCESSES_SUBDIR = 'owned-processes'
const OWNER_FILE_PATTERN = /^owner-(\d+)-[0-9a-f]+\.json$/
const START_TIME_BATCH_MS = 15
const START_TIME_TOLERANCE_MS = 3_000
const BOOT_TOLERANCE_MS = 10_000
const MAX_DESCENDANT_ONLY_AGE_MS = 24 * 60 * 60 * 1_000
const SYNC_SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4))

export type TrackedProcessEntry = {
  pid: number
  pgid?: number | undefined
  command: string
  spawnedAtMs: number
  startedAt?: string | undefined
  keepGroupAfterExit?: boolean | undefined
}

export type OwnedProcessRecord = {
  version: 1
  ownerPid: number
  ownerStartedAt?: string | undefined
  ownerRecordedAt: number
  entries: TrackedProcessEntry[]
}

export type LiveProcessInfo = {
  pid: number
  pgid?: number | undefined
  ppid: number
  stat?: string | undefined
  startedAt: string
  startedAtMs: number
  comm: string
}

export type ReapOrphansOptions = {
  /** Only inspect records written by this specific dead owner PID. */
  ownerPid?: number | undefined
  /**
   * Caller already observed `ownerPid` exit (e.g. desktop supervisor). Still verifies
   * any currently live process at `ownerPid` does not match `ownerStartedAt`.
   */
  ownerConfirmedDead?: boolean | undefined
  /** Injectable test seams (defaults use real OS process table & signals). */
  platform?: NodeJS.Platform | undefined
  selfPid?: number | undefined
  selfPgid?: number | undefined
  now?: number | undefined
  bootTimeMs?: number | undefined
  snapshot?: readonly LiveProcessInfo[] | undefined
  terminateGroup?: ((pgid: number) => void | Promise<void>) | undefined
  terminatePid?: ((pid: number) => void | Promise<void>) | undefined
}

export type ReapOrphansResult = {
  reaped: Array<{ pid: number; pgid?: number | undefined; command: string }>
  skipped: Array<{ pid: number; pgid?: number | undefined; reason: string }>
}

type ActiveTracker = {
  dir: string
  file: string
  ownerStartedAt?: string | undefined
  entries: Map<KillableProcess, TrackedProcessEntry>
  pendingStartTime: Set<KillableProcess>
  startTimeTimer?: NodeJS.Timeout | undefined
  disposed: boolean
}

let activeTracker: ActiveTracker | undefined

/** Where an owning process persists live child process groups for crash recovery. */
export function ownedProcessesDirectory(dataDir: string): string {
  return path.join(dataDir, OWNED_PROCESSES_SUBDIR)
}

/**
 * Persist every owned child tree spawned by this process (`!runsPastExit`) into
 * `<dataDir>/owned-processes/owner-<pid>-<token>.json`. If this process dies hard
 * (SIGKILL, OOM, native crash) without running Node's `exit` event, a restarted
 * server or supervisor can verify and terminate surviving agent groups without
 * touching other live sessions or reused PIDs.
 */
export function enableOwnedProcessTracking(dataDir: string): () => void {
  const dir = ownedProcessesDirectory(dataDir)
  if (activeTracker && !activeTracker.disposed && activeTracker.dir === dir) {
    const existing = activeTracker
    return () => disableOwnedProcessTracking(existing)
  }
  disableOwnedProcessTracking()
  const token = randomBytes(6).toString('hex')
  const tracker: ActiveTracker = {
    dir,
    file: path.join(dir, `owner-${process.pid}-${token}.json`),
    entries: new Map(),
    pendingStartTime: new Set(),
    disposed: false,
  }
  activeTracker = tracker
  void readProcessStartTimesAsync([process.pid]).then((times) => {
    if (tracker.disposed) return
    const own = times.get(process.pid)
    if (!own) return
    tracker.ownerStartedAt = own
    if (tracker.entries.size > 0) flushTracker(tracker)
  })
  return () => disableOwnedProcessTracking(tracker)
}

/** Stop persisting owned processes for this process and remove its registry file. */
export function disableOwnedProcessTracking(target?: ActiveTracker): void {
  const tracker = activeTracker
  if (!tracker || (target && tracker !== target)) return
  tracker.disposed = true
  if (tracker.startTimeTimer) clearTimeout(tracker.startTimeTimer)
  tracker.startTimeTimer = undefined
  tracker.pendingStartTime.clear()
  tracker.entries.clear()
  unlinkQuietly(tracker.file)
  unlinkQuietly(`${tracker.file}.tmp`)
  activeTracker = undefined
}

function removeActiveTrackerFile(): void {
  const tracker = activeTracker
  if (!tracker) return
  if (tracker.startTimeTimer) clearTimeout(tracker.startTimeTimer)
  tracker.startTimeTimer = undefined
  unlinkQuietly(tracker.file)
  unlinkQuietly(`${tracker.file}.tmp`)
}

function trackOwnedChild(child: ChildProcess, program: string, keepGroupAfterExit: boolean): void {
  const tracker = activeTracker
  if (!tracker || tracker.disposed || !child.pid) return
  const entry: TrackedProcessEntry = {
    pid: child.pid,
    ...(process.platform !== 'win32' ? { pgid: child.pid } : {}),
    command: path.basename(program),
    spawnedAtMs: Date.now(),
    ...(keepGroupAfterExit ? { keepGroupAfterExit: true } : {}),
  }
  tracker.entries.set(child, entry)
  flushTracker(tracker)
  tracker.pendingStartTime.add(child)
  if (!tracker.startTimeTimer) {
    tracker.startTimeTimer = setTimeout(() => {
      tracker.startTimeTimer = undefined
      void populateTrackedStartTimes(tracker)
    }, START_TIME_BATCH_MS)
    tracker.startTimeTimer.unref()
  }
}

function untrackOwnedChild(child: KillableProcess): void {
  const tracker = activeTracker
  if (!tracker || tracker.disposed) return
  tracker.pendingStartTime.delete(child)
  if (!tracker.entries.delete(child)) return
  if (tracker.entries.size === 0) {
    unlinkQuietly(tracker.file)
    return
  }
  flushTracker(tracker)
}

function flushTracker(tracker: ActiveTracker): void {
  if (tracker.disposed) return
  const record: OwnedProcessRecord = {
    version: 1,
    ownerPid: process.pid,
    ...(tracker.ownerStartedAt !== undefined ? { ownerStartedAt: tracker.ownerStartedAt } : {}),
    ownerRecordedAt: Date.now(),
    entries: [...tracker.entries.values()],
  }
  const tmp = `${tracker.file}.tmp`
  try {
    mkdirSync(tracker.dir, { recursive: true, mode: 0o700 })
    if (!lstatSync(tracker.dir).isDirectory()) return
    writeFileSync(tmp, JSON.stringify(record), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    renameSync(tmp, tracker.file)
  } catch {
    unlinkQuietly(tmp)
  }
}

async function populateTrackedStartTimes(tracker: ActiveTracker): Promise<void> {
  if (tracker.disposed || tracker.pendingStartTime.size === 0) return
  const batch = [...tracker.pendingStartTime]
  tracker.pendingStartTime.clear()
  const pids = batch
    .map((child) => tracker.entries.get(child)?.pid)
    .filter((pid): pid is number => typeof pid === 'number' && pid > 0)
  if (pids.length === 0) return
  const times = await readProcessStartTimesAsync(pids)
  if (tracker.disposed || times.size === 0) return
  let changed = false
  for (const child of batch) {
    const entry = tracker.entries.get(child)
    if (!entry) continue
    const startedAt = times.get(entry.pid)
    if (startedAt && entry.startedAt !== startedAt) {
      entry.startedAt = startedAt
      changed = true
    }
  }
  if (changed && tracker.entries.size > 0) flushTracker(tracker)
}

function unlinkQuietly(file: string): void {
  try {
    unlinkSync(file)
  } catch {
    // Already gone or inaccessible.
  }
}

function normalizeStartTime(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function posixPsEnv(): NodeJS.ProcessEnv {
  return { ...process.env, LC_ALL: 'C', LANG: 'C' }
}

function parsePosixStartTimes(stdout: string): Map<number, string> {
  const result = new Map<number, string>()
  for (const line of stdout.split(/\r?\n/)) {
    const match =
      /^\s*(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    if (Number.isSafeInteger(pid) && pid > 0) result.set(pid, normalizeStartTime(match[2]!))
  }
  return result
}

/** Parse `LC_ALL=C ps -A -o pid= -o pgid= -o ppid= -o stat= -o lstart= -o comm=` output. */
export function parsePosixProcessSnapshot(stdout: string): LiveProcessInfo[] {
  const rows: LiveProcessInfo[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const match =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/.exec(
        line,
      )
    if (!match) continue
    const pid = Number(match[1])
    const pgid = Number(match[2])
    const ppid = Number(match[3])
    const startedAt = normalizeStartTime(match[5]!)
    const startedAtMs = Date.parse(startedAt)
    if (
      !Number.isSafeInteger(pid) ||
      !Number.isSafeInteger(pgid) ||
      !Number.isSafeInteger(ppid) ||
      !Number.isFinite(startedAtMs)
    ) {
      continue
    }
    rows.push({
      pid,
      pgid,
      ppid,
      stat: match[4]!,
      startedAt,
      startedAtMs,
      comm: match[6]!.trim(),
    })
  }
  return rows
}

/** Parse tab-separated `ProcessId\tParentProcessId\tCreationMs\tName` Windows snapshot output. */
export function parseWindowsProcessSnapshot(stdout: string): LiveProcessInfo[] {
  const rows: LiveProcessInfo[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = trimmed.split('\t')
    if (parts.length < 4) continue
    const pid = Number(parts[0])
    const ppid = Number(parts[1])
    const startedAtMs = Number(parts[2])
    const comm = parts.slice(3).join('\t').trim()
    if (
      !Number.isSafeInteger(pid) ||
      !Number.isSafeInteger(ppid) ||
      !Number.isFinite(startedAtMs)
    ) {
      continue
    }
    rows.push({
      pid,
      ppid,
      startedAt: String(startedAtMs),
      startedAtMs,
      comm,
    })
  }
  return rows
}

const WINDOWS_SNAPSHOT_SCRIPT =
  "Get-CimInstance Win32_Process | ForEach-Object { if ($_.CreationDate) { '{0}`t{1}`t{2}`t{3}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.Name } }"

function windowsStartTimeScript(pids: readonly number[]): string {
  const filter = pids.map((pid) => `ProcessId = ${pid}`).join(' OR ')
  return `Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { if ($_.CreationDate) { '{0}\`t{1}' -f $_.ProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } }`
}

function parseWindowsStartTimes(stdout: string): Map<number, string> {
  const result = new Map<number, string>()
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.trim().split('\t')
    if (parts.length !== 2) continue
    const pid = Number(parts[0])
    const ms = Number(parts[1])
    if (Number.isSafeInteger(pid) && pid > 0 && Number.isFinite(ms)) {
      result.set(pid, String(ms))
    }
  }
  return result
}

function readProcessStartTimesAsync(pids: readonly number[]): Promise<Map<number, string>> {
  const valid = [...new Set(pids.filter((pid) => Number.isSafeInteger(pid) && pid > 0))]
  if (valid.length === 0) return Promise.resolve(new Map())
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        systemProgram('powershell'),
        ['-NoProfile', '-NonInteractive', '-Command', windowsStartTimeScript(valid)],
        { encoding: 'utf8', timeout: 2_000, maxBuffer: 1024 * 1024, windowsHide: true },
        (error, stdout) => resolve(error ? new Map() : parseWindowsStartTimes(stdout)),
      )
    })
  }
  return new Promise((resolve) => {
    execFile(
      systemProgram('ps'),
      ['-p', valid.join(','), '-o', 'pid=', '-o', 'lstart='],
      {
        encoding: 'utf8',
        timeout: 1_000,
        maxBuffer: 1024 * 1024,
        env: posixPsEnv(),
        windowsHide: true,
      },
      (error, stdout) => resolve(error ? new Map() : parsePosixStartTimes(stdout)),
    )
  })
}

function readProcessSnapshotAsync(
  platform: NodeJS.Platform,
): Promise<LiveProcessInfo[] | undefined> {
  if (platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        systemProgram('powershell'),
        ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SNAPSHOT_SCRIPT],
        { encoding: 'utf8', timeout: 5_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
        (error, stdout) => resolve(error ? undefined : parseWindowsProcessSnapshot(stdout)),
      )
    })
  }
  return new Promise((resolve) => {
    execFile(
      systemProgram('ps'),
      [
        '-A',
        '-o',
        'pid=',
        '-o',
        'pgid=',
        '-o',
        'ppid=',
        '-o',
        'stat=',
        '-o',
        'lstart=',
        '-o',
        'comm=',
      ],
      {
        encoding: 'utf8',
        timeout: 2_000,
        maxBuffer: 8 * 1024 * 1024,
        env: posixPsEnv(),
        windowsHide: true,
      },
      (error, stdout) => resolve(error ? undefined : parsePosixProcessSnapshot(stdout)),
    )
  })
}

function readProcessSnapshotSync(platform: NodeJS.Platform): LiveProcessInfo[] | undefined {
  if (platform === 'win32') {
    const result = spawnSync(
      systemProgram('powershell'),
      ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SNAPSHOT_SCRIPT],
      { encoding: 'utf8', timeout: 5_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
    )
    return result.error || result.status !== 0
      ? undefined
      : parseWindowsProcessSnapshot(result.stdout)
  }
  const result = spawnSync(
    systemProgram('ps'),
    [
      '-A',
      '-o',
      'pid=',
      '-o',
      'pgid=',
      '-o',
      'ppid=',
      '-o',
      'stat=',
      '-o',
      'lstart=',
      '-o',
      'comm=',
    ],
    {
      encoding: 'utf8',
      timeout: 2_000,
      maxBuffer: 8 * 1024 * 1024,
      env: posixPsEnv(),
      windowsHide: true,
    },
  )
  return result.error || result.status !== 0 ? undefined : parsePosixProcessSnapshot(result.stdout)
}

function parseOwnedProcessRecord(raw: string): OwnedProcessRecord | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if (
    record['version'] !== 1 ||
    typeof record['ownerPid'] !== 'number' ||
    !Number.isSafeInteger(record['ownerPid']) ||
    record['ownerPid'] <= 0 ||
    typeof record['ownerRecordedAt'] !== 'number' ||
    !Number.isFinite(record['ownerRecordedAt']) ||
    !Array.isArray(record['entries'])
  ) {
    return undefined
  }
  const entries: TrackedProcessEntry[] = []
  for (const item of record['entries']) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    if (
      typeof entry['pid'] !== 'number' ||
      !Number.isSafeInteger(entry['pid']) ||
      entry['pid'] <= 0 ||
      typeof entry['command'] !== 'string' ||
      typeof entry['spawnedAtMs'] !== 'number' ||
      !Number.isFinite(entry['spawnedAtMs'])
    ) {
      continue
    }
    const pgid =
      typeof entry['pgid'] === 'number' && Number.isSafeInteger(entry['pgid']) && entry['pgid'] > 0
        ? entry['pgid']
        : undefined
    entries.push({
      pid: entry['pid'],
      ...(pgid !== undefined ? { pgid } : {}),
      command: entry['command'],
      spawnedAtMs: entry['spawnedAtMs'],
      ...(typeof entry['startedAt'] === 'string' && entry['startedAt']
        ? { startedAt: entry['startedAt'] }
        : {}),
      ...(entry['keepGroupAfterExit'] === true ? { keepGroupAfterExit: true } : {}),
    })
  }
  return {
    version: 1,
    ownerPid: record['ownerPid'],
    ...(typeof record['ownerStartedAt'] === 'string' && record['ownerStartedAt']
      ? { ownerStartedAt: record['ownerStartedAt'] }
      : {}),
    ownerRecordedAt: record['ownerRecordedAt'],
    entries,
  }
}

type CandidateRecordFile = { file: string; record: OwnedProcessRecord }

function loadCandidateRecordFiles(
  dataDir: string,
  selfPid: number,
  ownerPidFilter: number | undefined,
): CandidateRecordFile[] {
  const dir = ownedProcessesDirectory(dataDir)
  let names: string[]
  try {
    if (!lstatSync(dir).isDirectory()) return []
    names = readdirSync(dir)
  } catch {
    return []
  }
  const candidates: CandidateRecordFile[] = []
  for (const name of names) {
    const match = OWNER_FILE_PATTERN.exec(name)
    if (!match) continue
    const filePid = Number(match[1])
    if (filePid === selfPid) continue
    if (ownerPidFilter !== undefined && filePid !== ownerPidFilter) continue
    const file = path.join(dir, name)
    let text: string
    try {
      const info = lstatSync(file)
      if (
        !info.isFile() ||
        info.size > 4 * 1024 * 1024 ||
        (process.getuid && info.uid !== process.getuid())
      )
        continue
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const record = parseOwnedProcessRecord(text)
    if (!record) {
      unlinkQuietly(file)
      continue
    }
    if (record.ownerPid !== filePid || record.ownerPid === selfPid) continue
    if (ownerPidFilter !== undefined && record.ownerPid !== ownerPidFilter) continue
    candidates.push({ file, record })
  }
  return candidates
}

type PlannedTermination =
  | { kind: 'group'; pgid: number; entry: TrackedProcessEntry }
  | { kind: 'pid'; pid: number; entry: TrackedProcessEntry }

type OrphanReapPlan = {
  terminations: PlannedTermination[]
  skipped: ReapOrphansResult['skipped']
  removableFiles: string[]
}

function isZombieProcess(proc: LiveProcessInfo): boolean {
  return Boolean(proc.stat && proc.stat.startsWith('Z'))
}

function windowsCommandMatches(liveComm: string, recordedCommand: string): boolean {
  const normalize = (value: string) =>
    path.win32
      .basename(value)
      .toLowerCase()
      .replace(/\.(?:exe|com|cmd|bat)$/i, '')
  const live = normalize(liveComm)
  const recorded = normalize(recordedCommand)
  return Boolean(live && recorded && live === recorded)
}

function planOrphanReap(
  candidates: readonly CandidateRecordFile[],
  snapshot: readonly LiveProcessInfo[],
  options: {
    platform: NodeJS.Platform
    selfPid: number
    selfPgid: number | undefined
    now: number
    bootTimeMs: number
    ownerPidFilter: number | undefined
    ownerConfirmedDead: boolean
  },
): OrphanReapPlan {
  const byPid = new Map<number, LiveProcessInfo>()
  for (const proc of snapshot) byPid.set(proc.pid, proc)
  const selfPgid = options.selfPgid ?? byPid.get(options.selfPid)?.pgid
  const terminations: PlannedTermination[] = []
  const skipped: ReapOrphansResult['skipped'] = []
  const removableFiles: string[] = []
  const plannedGroups = new Set<number>()
  const plannedPids = new Set<number>()

  for (const { file, record } of candidates) {
    if (
      record.ownerRecordedAt < options.bootTimeMs - BOOT_TOLERANCE_MS &&
      record.entries.every((entry) => entry.spawnedAtMs < options.bootTimeMs - BOOT_TOLERANCE_MS)
    ) {
      removableFiles.push(file)
      for (const entry of record.entries) {
        skipped.push({ pid: entry.pid, pgid: entry.pgid, reason: 'pre-boot' })
      }
      continue
    }

    const owner = byPid.get(record.ownerPid)
    if (owner && !isZombieProcess(owner)) {
      if (record.ownerStartedAt !== undefined) {
        if (owner.startedAt === record.ownerStartedAt) {
          for (const entry of record.entries) {
            skipped.push({ pid: entry.pid, pgid: entry.pgid, reason: 'owner-alive' })
          }
          continue
        }
      } else if (!(
        options.ownerConfirmedDead &&
        options.ownerPidFilter === record.ownerPid &&
        owner.startedAtMs >= record.ownerRecordedAt - START_TIME_TOLERANCE_MS
      )) {
        for (const entry of record.entries) {
          skipped.push({ pid: entry.pid, pgid: entry.pgid, reason: 'owner-alive' })
        }
        continue
      }
    }

    removableFiles.push(file)
    for (const entry of record.entries) {
      if (entry.pid <= 1 || entry.pid > 0x7fffffff || entry.pid === options.selfPid) {
        skipped.push({ pid: entry.pid, pgid: entry.pgid, reason: 'self' })
        continue
      }
      if (options.platform !== 'win32') {
        const pgid = entry.pgid ?? entry.pid
        if (pgid === options.selfPid || (selfPgid !== undefined && pgid === selfPgid)) {
          skipped.push({ pid: entry.pid, pgid, reason: 'self-group' })
          continue
        }
        // Every detached child we spawn leads its own group. Never signal an
        // arbitrary group from a damaged record, especially the reserved group 1.
        if (pgid !== entry.pid) {
          skipped.push({ pid: entry.pid, pgid, reason: 'foreign-group' })
          continue
        }
        const members = snapshot.filter((proc) => proc.pgid === pgid && !isZombieProcess(proc))
        if (members.length === 0) {
          skipped.push({ pid: entry.pid, pgid, reason: 'gone' })
          continue
        }
        const leader = members.find((proc) => proc.pid === entry.pid)
        if (leader) {
          if (entry.startedAt !== undefined) {
            if (leader.startedAt !== entry.startedAt) {
              skipped.push({ pid: entry.pid, pgid, reason: 'pid-reused' })
              continue
            }
          } else if (Math.abs(leader.startedAtMs - entry.spawnedAtMs) > START_TIME_TOLERANCE_MS) {
            skipped.push({ pid: entry.pid, pgid, reason: 'start-time-mismatch' })
            continue
          }
        } else {
          if (options.now - record.ownerRecordedAt > MAX_DESCENDANT_ONLY_AGE_MS) {
            skipped.push({ pid: entry.pid, pgid, reason: 'stale-leaderless' })
            continue
          }
          const memberPids = new Set(members.map((member) => member.pid))
          const validDescendants = members.every((member) => {
            if (member.pid === options.selfPid) return false
            if (member.startedAtMs < entry.spawnedAtMs - START_TIME_TOLERANCE_MS) return false
            if (member.ppid === 1 || member.ppid === entry.pid || memberPids.has(member.ppid)) {
              return true
            }
            const parent = byPid.get(member.ppid)
            return !parent || parent.startedAtMs < entry.spawnedAtMs - START_TIME_TOLERANCE_MS
          })
          if (!validDescendants) {
            skipped.push({ pid: entry.pid, pgid, reason: 'foreign-group' })
            continue
          }
        }
        if (!plannedGroups.has(pgid)) {
          plannedGroups.add(pgid)
          terminations.push({ kind: 'group', pgid, entry })
        }
      } else {
        const live = byPid.get(entry.pid)
        if (live) {
          if (entry.startedAt !== undefined) {
            if (live.startedAt !== entry.startedAt) {
              skipped.push({ pid: entry.pid, reason: 'pid-reused' })
              continue
            }
          } else if (
            Math.abs(live.startedAtMs - entry.spawnedAtMs) > START_TIME_TOLERANCE_MS ||
            !windowsCommandMatches(live.comm, entry.command)
          ) {
            skipped.push({ pid: entry.pid, reason: 'start-time-mismatch' })
            continue
          }
          if (!plannedPids.has(entry.pid)) {
            plannedPids.add(entry.pid)
            terminations.push({ kind: 'pid', pid: entry.pid, entry })
          }
        } else {
          if (options.now - record.ownerRecordedAt > MAX_DESCENDANT_ONLY_AGE_MS) {
            skipped.push({ pid: entry.pid, reason: 'stale-leaderless' })
            continue
          }
          const orphans = snapshot.filter(
            (proc) =>
              proc.ppid === entry.pid &&
              proc.pid !== options.selfPid &&
              proc.startedAtMs >= entry.spawnedAtMs - START_TIME_TOLERANCE_MS,
          )
          if (orphans.length === 0) {
            skipped.push({ pid: entry.pid, reason: 'gone' })
            continue
          }
          for (const orphan of orphans) {
            if (!plannedPids.has(orphan.pid)) {
              plannedPids.add(orphan.pid)
              terminations.push({ kind: 'pid', pid: orphan.pid, entry })
            }
          }
        }
      }
    }
  }

  return { terminations, skipped, removableFiles }
}

async function terminateOrphanGroupAsync(pgid: number): Promise<void> {
  try {
    if ((await signalGroup(pgid, 'SIGTERM')) && !(await waitForGroupExit(pgid, 500))) {
      await signalGroup(pgid, 'SIGKILL')
      await waitForGroupExit(pgid, 1_000)
    }
  } catch {
    // Best-effort cleanup of a dead owner's group; never fail startup or supervision.
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(SYNC_SLEEP_ARRAY, 0, 0, ms)
}

function signalGroupSync(pgid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pgid, signal)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
    return false
  }
}

function waitForGroupExitSync(pgid: number, timeoutMs: number): boolean {
  const deadline = Date.now() + timeoutMs
  while (true) {
    try {
      if (!groupExists(pgid)) return true
    } catch {
      // EPERM while the last member disappears: poll until deadline.
    }
    if (Date.now() >= deadline) return false
    sleepSync(25)
  }
}

function terminateOrphanGroupSync(pgid: number): void {
  if (signalGroupSync(pgid, 'SIGTERM') && !waitForGroupExitSync(pgid, 500)) {
    signalGroupSync(pgid, 'SIGKILL')
    waitForGroupExitSync(pgid, 1_000)
  }
}

/**
 * Find and terminate surviving agent process groups left behind by a previous
 * owner process that died hard (SIGKILL, OOM, native crash) for `dataDir`.
 *
 * Skips any record whose owner is still alive, skips pre-boot records, and
 * validates process start time so reused PIDs and other live sessions are
 * never touched.
 */
export async function reapOrphanedProcesses(
  dataDir: string,
  options: ReapOrphansOptions = {},
): Promise<ReapOrphansResult> {
  const platform = options.platform ?? process.platform
  const selfPid = options.selfPid ?? process.pid
  const candidates = loadCandidateRecordFiles(dataDir, selfPid, options.ownerPid)
  if (candidates.length === 0) return { reaped: [], skipped: [] }
  const snapshot = options.snapshot ?? (await readProcessSnapshotAsync(platform))
  if (!snapshot) return { reaped: [], skipped: [] }
  const now = options.now ?? Date.now()
  const bootTimeMs = options.bootTimeMs ?? now - os.uptime() * 1_000
  const plan = planOrphanReap(candidates, snapshot, {
    platform,
    selfPid,
    selfPgid: options.selfPgid,
    now,
    bootTimeMs,
    ownerPidFilter: options.ownerPid,
    ownerConfirmedDead: options.ownerConfirmedDead === true,
  })
  const reaped: ReapOrphansResult['reaped'] = []
  await Promise.all(
    plan.terminations.map(async (target) => {
      if (target.kind === 'group') {
        if (options.terminateGroup) await options.terminateGroup(target.pgid)
        else await terminateOrphanGroupAsync(target.pgid)
        reaped.push({ pid: target.entry.pid, pgid: target.pgid, command: target.entry.command })
      } else {
        if (options.terminatePid) await options.terminatePid(target.pid)
        else await stopWindowsTree(target.pid, () => undefined, false)
        reaped.push({ pid: target.pid, command: target.entry.command })
      }
    }),
  )
  for (const file of plan.removableFiles) unlinkQuietly(file)
  return { reaped, skipped: plan.skipped }
}

/**
 * Synchronous variant of `reapOrphanedProcesses` for synchronous server startup
 * (before `recoverInterruptedThreads()` and before accepting connections). Returns
 * immediately with zero subprocesses when no stale owner files exist.
 */
export function reapOrphanedProcessesSync(
  dataDir: string,
  options: ReapOrphansOptions = {},
): ReapOrphansResult {
  const platform = options.platform ?? process.platform
  const selfPid = options.selfPid ?? process.pid
  const candidates = loadCandidateRecordFiles(dataDir, selfPid, options.ownerPid)
  if (candidates.length === 0) return { reaped: [], skipped: [] }
  const snapshot = options.snapshot ?? readProcessSnapshotSync(platform)
  if (!snapshot) return { reaped: [], skipped: [] }
  const now = options.now ?? Date.now()
  const bootTimeMs = options.bootTimeMs ?? now - os.uptime() * 1_000
  const plan = planOrphanReap(candidates, snapshot, {
    platform,
    selfPid,
    selfPgid: options.selfPgid,
    now,
    bootTimeMs,
    ownerPidFilter: options.ownerPid,
    ownerConfirmedDead: options.ownerConfirmedDead === true,
  })
  const reaped: ReapOrphansResult['reaped'] = []
  for (const target of plan.terminations) {
    if (target.kind === 'group') {
      if (options.terminateGroup) void options.terminateGroup(target.pgid)
      else terminateOrphanGroupSync(target.pgid)
      reaped.push({ pid: target.entry.pid, pgid: target.pgid, command: target.entry.command })
    } else {
      if (options.terminatePid) void options.terminatePid(target.pid)
      else runTaskkillBeforeExit(['/pid', String(target.pid), '/T', '/F'])
      reaped.push({ pid: target.pid, command: target.entry.command })
    }
  }
  for (const file of plan.removableFiles) unlinkQuietly(file)
  return { reaped, skipped: plan.skipped }
}
