import { isStorageFailure } from './sqlite.js'

const RETRY_DELAY_MS = 1_000

type LatestWriteOptions<T> = {
  /** What is written, as the log names it. */
  name: string
  write: (value: T) => void
  onLog: (message: string) => void
}

/**
 * A value that is always written whole, for callers a full disk must not stop: an agent's
 * session that reports its work, a chat that says how its command went. What could not be
 * written is tried again until a later value takes its place.
 */
export class LatestWrite<T> {
  readonly #options: LatestWriteOptions<T>
  #waiting: { value: T } | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #closed = false

  constructor(options: LatestWriteOptions<T>) {
    this.#options = options
  }

  /** Throws only what another try would not change. */
  write(value: T): void {
    const waited = this.#waiting !== undefined
    this.#waiting = undefined
    clearTimeout(this.#timer)
    this.#timer = undefined
    try {
      this.#options.write(value)
    } catch (error) {
      if (!isStorageFailure(error)) throw error
      if (!waited) this.#options.onLog(`Could not save ${this.#options.name} yet: ${String(error)}`)
      if (this.#closed) return
      this.#waiting = { value }
      this.#timer = setTimeout(() => this.#retry(), RETRY_DELAY_MS)
      this.#timer.unref?.()
    }
  }

  /** The last try, before the database closes. */
  close(): void {
    this.#closed = true
    this.#retry()
  }

  #retry(): void {
    if (!this.#waiting) return
    try {
      this.write(this.#waiting.value)
    } catch (error) {
      this.#options.onLog(`Could not save ${this.#options.name}: ${String(error)}`)
    }
  }
}
