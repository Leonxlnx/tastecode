/**
 * Notices when the app keeps crashing, so that the chat that was open is not opened again by
 * itself: a stored chat that brings the window or the core server down would otherwise do it
 * again at every start. Kept on disk, because the person may start the app again in between.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs'

/** Two crashes this close together are the same trouble. */
export const REPEATED_CRASH_MS = 10 * 60_000

export class CrashGuard {
  readonly #file: string
  readonly #now: () => number
  #crashes: number[]

  constructor(file: string, now: () => number = Date.now) {
    this.#file = file
    this.#now = now
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'))
      this.#crashes = Array.isArray(saved)
        ? saved.filter((at): at is number => typeof at === 'number' && Number.isFinite(at))
        : []
    } catch {
      this.#crashes = []
    }
  }

  /** The window's page, the running server or the app itself went down. */
  crashed(): void {
    this.#crashes = [...this.#recent(), this.#now()].slice(-2)
    try {
      writeFileSync(this.#file, JSON.stringify(this.#crashes), { mode: 0o600 })
    } catch {
      // Only the next start depends on it.
    }
  }

  repeated(): boolean {
    return this.#recent().length > 1
  }

  /**
   * Asked by the page as it loads: true once after repeated crashes, and counting starts over,
   * so the chats opened from then on come back as always.
   */
  take(): boolean {
    if (!this.repeated()) return false
    this.#crashes = []
    try {
      rmSync(this.#file, { force: true })
    } catch {
      // It is old by the next start.
    }
    return true
  }

  #recent(): number[] {
    const now = this.#now()
    // A clock set back leaves times in the future: those do not count.
    return this.#crashes.filter((at) => at <= now && now - at < REPEATED_CRASH_MS)
  }
}
