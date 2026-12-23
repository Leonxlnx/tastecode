/**
 * Which update was being installed when the app last ended. The installer runs after the app is
 * gone, so nobody hears it fail: an app that starts again in the version it had before knows from
 * this that the update did not take, and says so instead of offering it as if nothing happened.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs'

type Attempt = { version: string; from: string }

function read(file: string): Attempt | undefined {
  try {
    const saved: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof saved !== 'object' || saved === null) return undefined
    const { version, from } = saved as Partial<Attempt>
    return typeof version === 'string' && typeof from === 'string' ? { version, from } : undefined
  } catch {
    return undefined
  }
}

export class InstallAttempt {
  /** The version that was being installed and is not here, or undefined. */
  readonly failedVersion: string | undefined
  readonly #file: string
  readonly #currentVersion: string

  constructor(file: string, currentVersion: string) {
    this.#file = file
    this.#currentVersion = currentVersion
    const attempt = read(file)
    // Kept while it holds, so that a failing installer is not started by every quit again.
    if (attempt?.from === currentVersion && attempt.version !== currentVersion)
      this.failedVersion = attempt.version
    else if (attempt) this.clear()
  }

  started(version: string): void {
    try {
      const attempt: Attempt = { version, from: this.#currentVersion }
      writeFileSync(this.#file, JSON.stringify(attempt), { mode: 0o600 })
    } catch {
      // Without it a failure is only not said.
    }
  }

  clear(): void {
    try {
      rmSync(this.#file, { force: true })
    } catch {
      // It says nothing once the version has changed.
    }
  }
}
