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
 * file, and says OPENED; the helper lets go once an Office window shows the document (45 seconds
 * at most), or at once when the app goes away.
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

/** Holds `file` still, or null when the helper cannot (it did not start, refused, or was slow). */
export function holdForOffice(file: string, script: string): Promise<OfficeHold | null> {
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
    const stop = () => {
      child.stdin.end()
      if (child.exitCode === null) child.kill()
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
    child.on('exit', () => finish(null))
    child.stderr.resume()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      out += chunk
      const line = out.split(/\r?\n/)[0]
      if (out.includes('\n') && line !== 'HELD') finish(null)
      if (line === 'HELD' && out.includes('\n')) {
        finish({
          opened: () => {
            // Input stays open: the helper ends by itself once Office shows the document.
            if (child.exitCode === null) child.stdin.write('OPENED\n')
          },
          release: stop,
        })
      }
    })
  })
}
