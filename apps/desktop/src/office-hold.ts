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
export const holdArgs = (file: string, script: string) => [
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
  '-File',
  script,
  file,
]

/**
 * How long a hold lasts at most when no Office process ever takes the file: long enough that
 * nobody is still waiting for that open, so the swap it would allow lands on a click long past.
 */
export const HOLD_CEILING_MS = 10 * 60_000

/**
 * Holds `file` still, or null when the helper cannot (it did not start, refused, or was slow).
 * After `opened()` it lets go only when a process that has the file open is Office's own program
 * (`isOffice`, given the holder's program path, process id and parent's process id), on `release()`, or after `ceilingMs`.
 */
export function holdForOffice(
  file: string,
  script: string,
  isOffice: (program: string, pid: number, parent: number) => Promise<boolean>,
  ceilingMs = HOLD_CEILING_MS,
): Promise<OfficeHold | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawnCli>
    try {
      child = spawnCli(powershell(), holdArgs(file, script))
    } catch {
      resolve(null)
      return
    }
    let settled = false
    let out = ''
    let ceiling: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      clearTimeout(ceiling)
      if (child.exitCode === null && !child.stdin.writableEnded) child.stdin.end('RELEASE\n')
      setTimeout(() => {
        if (child.exitCode === null) child.kill()
      }, 3000).unref()
    }
    const finish = (hold: OfficeHold | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!hold) stop()
      resolve(hold)
    }
    const timer = setTimeout(() => finish(null), HELD_WITHIN_MS)
    child.on('error', () => finish(null))
    child.on('exit', () => {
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
              ceiling = setTimeout(stop, ceilingMs)
              ceiling.unref()
            },
            release: stop,
          })
          continue
        }
        // `HOLDER <pid> <parent pid> <program path>`: let go once Office has the document.
        const holder = /^HOLDER (\d+) (\d+) (.+)$/.exec(line)
        if (holder?.[3]) {
          void isOffice(holder[3], Number(holder[1]), Number(holder[2])).then((office) => {
            if (office) stop()
          })
        }
      }
    })
  })
}
