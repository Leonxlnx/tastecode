import path from 'node:path'
import { spawnCli } from '@harness/proc'

/**
 * Keeps an Office document from being swapped while Office opens it (open-project-file.ts).
 *
 * Node opens every file sharing read, write and delete, so it cannot hold a file still. The
 * helper `resources/hold-for-office.ps1` (Windows PowerShell, part of Windows) opens the file
 * without delete sharing and its Zone.Identifier stream sharing read only: while it holds them,
 * Windows itself refuses to delete, rename, move or replace the file, to rename its folder, and
 * to rewrite or remove the mark. The app makes its last checks while the hold lasts, opens the
 * file, and says OPENED; the app lets go once Windows reports that Office's own program has the
 * document open (the Restart Manager, HOLDER lines), after ten minutes at most, or at once when
 * the app goes away.
 */
export type OfficeHold = {
  /** The default app was started: the helper lets go once Office shows the document. */
  opened(): void
  /** Lets go now (a last check failed, or the open did). */
  release(): void
}

/** A holder and its ancestors, nearest first: process id and start time (ms since 1970). */
export type Ancestry = { pid: number; started: number; image?: string }[]

/** Parses `pid@start[@image],parent@start[@image],...` (image in base64); anything malformed ends it. */
export function ancestry(text: string): Ancestry {
  const chain: Ancestry = []
  for (const part of text.split(',')) {
    const found = /^(\d+)@(\d+)(?:@([A-Za-z0-9+/=]*))?$/.exec(part)
    if (!found) break
    const image = found[3] ? Buffer.from(found[3], 'base64').toString('utf8') : ''
    chain.push({
      pid: Number(found[1]),
      started: Number(found[2]),
      ...(image ? { image } : {}),
    })
  }
  return chain
}

/**
 * Whether a holder descends from the launcher the app started: walking up from the holder, each
 * parent started no later than its child (a reused id belongs to a later process and breaks the
 * walk), and one ancestor is the launcher, matched by process id AND start time (within two
 * seconds of when the app started it). The launcher must still run, so its id is not reused.
 */
export function descendsFrom(
  chain: Ancestry,
  launcher: { pid: number; started: number; running(): boolean },
): boolean {
  if (!launcher.running()) return false
  for (let i = 1; i < chain.length; i++) {
    const step = chain[i]
    const child = chain[i - 1]
    if (!step || !child || step.started > child.started) return false
    if (step.pid === launcher.pid && Math.abs(step.started - launcher.started) <= 2000) return true
  }
  return false
}

/**
 * Whether a holder descends from a running process whose program file IS the verified launcher
 * (the same full path whose Microsoft signature was checked for this open): the case of an Office
 * Starter that was already open, started earlier by that launcher (the Start menu runs the same
 * cvh.exe). The walk is the same as in `descendsFrom`; only live processes are in the chain, so
 * an ancestor that has exited is not there and the holder does not pass (the hold stays).
 */
export function descendsFromImage(chain: Ancestry, launcherPath: string): boolean {
  const want = path.win32.normalize(launcherPath).toLowerCase()
  for (let i = 1; i < chain.length; i++) {
    const step = chain[i]
    const child = chain[i - 1]
    if (!step || !child || step.started > child.started) return false
    if (step.image && path.win32.normalize(step.image).toLowerCase() === want) return true
  }
  return false
}

/** How long the helper may take to say HELD before the file is not opened. */
const HELD_WITHIN_MS = 8000

/** Windows PowerShell by its full path in the system folder (never looked up on PATH). */
export const powershell = () =>
  path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )

/** The helper's arguments: the script as a file, the path as its own argument, no profile. */
export const holdArgs = (
  file: string,
  script: string,
  watch: readonly string[] = [],
  extra: readonly string[] = [],
) => [
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
  '-File',
  script,
  file,
  ...watch.flatMap((name) => ['-Watch', name]),
  ...extra,
]

/**
 * How long a hold lasts at most when no Office process ever takes the file: long enough that
 * nobody is still waiting for that open, so the swap it would allow lands on a click long past.
 */
export const HOLD_CEILING_MS = 10 * 60_000

/** Why a hold ended, for the app's log. */
export type HoldEnd =
  | { reason: 'office'; program: string }
  | { reason: 'starter'; program: string; afterMs: number }
  | { reason: 'ceiling'; handles?: string }
  | { reason: 'released' }
  | { reason: 'helper-exited' }

export type HoldOptions = {
  /** A running Office Starter program the app accepts (name and ancestry): it ends the hold once
   * the helper finds this very file among its handles (`HANDLES <pid> found`). */
  isStarter?: (program: string, chain: Ancestry) => boolean
  /** The program names the helper reports while they run (`RUNNING` lines). */
  watch?: readonly string[]
  /** Tests only: more helper arguments (-CheckLimitMs, -CheckDelayMs). */
  helperArgs?: readonly string[]
  /** Hears what the helper reported and why the hold ended. */
  onEvent?: (event: { line: string } | { end: HoldEnd }) => void
}

/**
 * Holds `file` still, or null when the helper cannot (it did not start, refused, or was slow).
 * After `opened()` it lets go when a process that has the file open is Office's own program
 * (`isOffice`), when an accepted Office Starter program (`isStarter`) has this very file among its
 * handles (the helper compares file identities), on `release()`, or after `ceilingMs`.
 */
export function holdForOffice(
  file: string,
  script: string,
  isOffice: (program: string, chain: Ancestry) => Promise<boolean>,
  ceilingMs = HOLD_CEILING_MS,
  options: HoldOptions = {},
): Promise<OfficeHold | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawnCli>
    try {
      child = spawnCli(
        powershell(),
        holdArgs(file, script, options.watch ?? [], options.helperArgs ?? []),
      )
    } catch {
      resolve(null)
      return
    }
    let settled = false
    let ended = false
    let openedAt = 0
    let out = ''
    let ceiling: ReturnType<typeof setTimeout> | undefined
    const starters = new Map<string, string>()
    const seen = new Map<string, { program: string; chain: Ancestry }>()
    let handles = ''
    const stop = (end: HoldEnd) => {
      clearTimeout(ceiling)
      if (!ended && openedAt > 0) options.onEvent?.({ end })
      ended = true
      if (child.exitCode === null && !child.stdin.writableEnded) child.stdin.end('RELEASE\n')
      setTimeout(() => {
        if (child.exitCode === null) child.kill()
      }, 3000).unref()
    }
    const finish = (hold: OfficeHold | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!hold) stop({ reason: 'helper-exited' })
      resolve(hold)
    }
    const timer = setTimeout(() => finish(null), HELD_WITHIN_MS)
    child.on('error', () => finish(null))
    child.on('exit', () => {
      if (settled && !ended && openedAt > 0) stop({ reason: 'helper-exited' })
      clearTimeout(ceiling)
      finish(null)
    })
    child.stderr.resume()
    child.stdout.setEncoding('utf8')
    const lines: string[] = []
    child.stdout.on('data', (chunk: string) => {
      out += chunk
      const parts = out.split(/\r?\n/)
      out = parts.pop() ?? ''
      for (const line of parts) lines.push(line)
      while (lines.length > 0) {
        const line = lines.shift() ?? ''
        if (!settled) {
          if (line !== 'HELD') {
            finish(null)
            return
          }
          finish({
            opened: () => {
              if (child.exitCode !== null) return
              child.stdin.write('OPENED\n')
              openedAt = Date.now()
              ceiling = setTimeout(
                () => stop(handles ? { reason: 'ceiling', handles } : { reason: 'ceiling' }),
                ceilingMs,
              )
              ceiling.unref()
            },
            release: () => stop({ reason: 'released' }),
          })
          continue
        }
        if (ended) continue
        options.onEvent?.({ line })
        // `HOLDER <pid> <pid@start,...> <program path>`: let go once Office has it.
        const holder = /^HOLDER (\d+) (\S+) (.+)$/.exec(line)
        if (holder?.[2] && holder[3]) {
          const program = holder[3]
          void isOffice(program, ancestry(holder[2])).then((office) => {
            if (office && !ended) stop({ reason: 'office', program })
          })
        }
        // `RUNNING <pid> <pid@start,...> <program path>`: a watched Office program (Starter, which
        // Windows may never report as a holder, or the regular one). Remembered by id AND start time.
        const running = /^RUNNING (\d+) (\S+) (.+)$/.exec(line)
        if (running?.[1] && running[2] && running[3]) {
          const chain = ancestry(running[2])
          const self = chain[0]
          if (self && self.pid === Number(running[1])) {
            const key = `${self.pid}@${self.started}`
            seen.set(key, { program: running[3], chain })
            if (options.isStarter?.(running[3], chain)) starters.set(key, running[3])
          }
        }
        // `HANDLES <pid>@<start> found|notfound|refused|reused|busy|error ...`: whether that very
        // process has THIS file open, by file identity. A `found` ends the hold for an accepted
        // Starter, or for a process `isOffice` accepts (the regular Office, by its signature).
        const checked = /^HANDLES (\d+@\d+) (\w+)(.*)$/.exec(line)
        if (checked?.[1] && checked[2]) {
          const key = checked[1]
          const process = seen.get(key)
          const program = starters.get(key) ?? process?.program
          if (program !== undefined) {
            handles = `${path.win32.basename(program)} ${checked[2]}${checked[3] ?? ''}`
            if (checked[2] === 'found') {
              if (starters.has(key))
                stop({ reason: 'starter', program, afterMs: Date.now() - openedAt })
              else if (process)
                void isOffice(process.program, process.chain).then((office) => {
                  if (office && !ended) stop({ reason: 'office', program: process.program })
                })
            }
          }
        }
      }
    })
  })
}

/** One line for the app's log about how a hold ended, naming no folder. */
export function holdEndText(extension: string, end: HoldEnd): string {
  const name = (program: string) => path.win32.basename(program)
  switch (end.reason) {
    case 'office':
      return `Office hold on a ${extension} ended: Office program ${name(end.program)} holds the file`
    case 'starter':
      return `Office hold on a ${extension} ended: Office Starter program ${name(end.program)} from the verified launcher has the file open (${Math.round(end.afterMs / 1000)} s after the open)`
    case 'ceiling':
      return `Office hold on a ${extension} ended: ceiling reached, no Office program took the file${end.handles ? ` (handle check: ${end.handles})` : ''}`
    case 'released':
      return `Office hold on a ${extension} ended: released by the app (a check failed, the open failed, or the app is closing)`
    case 'helper-exited':
      return `Office hold on a ${extension} ended: the helper exited`
  }
}
