import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { spawnOwned } from '@harness/proc'

/** Windows PowerShell 5.1 from the system folder, never whatever "powershell" PATH finds first. */
export function windowsPowerShell(): string {
  const root = process.env['SystemRoot'] || process.env['windir'] || 'C:\\Windows'
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** Starts a helper written by `writeWindowsScript`; it has no window. */
export function startWindowsScript(
  scriptPath: string,
  args: readonly string[] = [],
): ChildProcessWithoutNullStreams {
  const options = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']
  return spawnOwned(windowsPowerShell(), [...options, '-File', scriptPath, ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

/** The script under a name that changes with its text, so an older one is never run. */
export function writeWindowsScript(folder: string, name: string, script: string): string {
  const digest = createHash('sha256').update(script).digest('hex').slice(0, 12)
  const file = path.join(folder, `${name}-${digest}.ps1`)
  // A BOM, or Windows PowerShell 5.1 reads the file in the ANSI code page.
  const text = `\uFEFF${script}`
  let current: string | undefined
  try {
    current = readFileSync(file, 'utf8')
  } catch {
    current = undefined
  }
  if (current !== text) {
    mkdirSync(folder, { recursive: true })
    writeFileSync(file, text, 'utf8')
  }
  return file
}
