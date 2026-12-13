/**
 * The desktop's sign that an agent uses the computer: the pill over every app with its Stop, and
 * the stop key. This server tells the desktop process directly (its private channel, not the
 * window's page) when the computer comes into use and when it is free again, and the desktop
 * answers once it shows the pill. The broker sends nothing to the computer before that answer.
 */

/** How long an action waits for the desktop to confirm the pill before it is refused. */
export const INDICATOR_CONFIRM_MS = 3_000

/** Server -> desktop process: whether any chat uses the computer now. */
export const COMPUTER_USE_INDICATOR_MESSAGE = 'harness:computerUseIndicator'

export type IndicatorNotice = {
  type: typeof COMPUTER_USE_INDICATOR_MESSAGE
  /** Grows with every change; the desktop's answer names the one it shows. */
  seq: number
  using: boolean
}

export interface ComputerUseIndicator {
  /** Whether any chat uses the computer, after every change. */
  set(using: boolean): void
  /**
   * True once the desktop confirmed it shows that the computer is in use now. False when it
   * said it cannot, when it did not answer within its wait, when the use ended meanwhile, or
   * when `signal` was aborted.
   */
  shown(signal: AbortSignal): Promise<boolean>
  /**
   * True when the desktop answered that it cannot show the current use (its stop key is taken,
   * or the pill could not open). Not when it merely has not answered yet.
   */
  refused(): boolean
}

/** The indicator over the desktop process's private channel. */
export class DesktopIndicator implements ComputerUseIndicator {
  #send: (notice: IndicatorNotice) => void
  #timeoutMs: number
  #seq = 0
  #using = false
  #confirmed = false
  /** The desktop said it cannot show the current use: waiting longer changes nothing. */
  #refused = false
  #waiters = new Set<(shown: boolean) => void>()

  constructor(send: (notice: IndicatorNotice) => void, timeoutMs = INDICATOR_CONFIRM_MS) {
    this.#send = send
    this.#timeoutMs = timeoutMs
  }

  set(using: boolean): void {
    if (using === this.#using) return
    this.#using = using
    this.#seq += 1
    this.#confirmed = false
    this.#refused = false
    // A confirmation of an earlier state no longer counts.
    if (!using) this.#settle(false)
    try {
      this.#send({ type: COMPUTER_USE_INDICATOR_MESSAGE, seq: this.#seq, using })
    } catch {
      // No channel: nothing confirms, so nothing acts.
    }
  }

  /** The desktop's answer to the notice numbered `seq`. */
  confirm(seq: number, shown: boolean): void {
    if (seq !== this.#seq || !this.#using) return
    this.#confirmed = shown
    this.#refused = !shown
    this.#settle(shown)
  }

  shown(signal: AbortSignal): Promise<boolean> {
    if (!this.#using || this.#refused || signal.aborted) return Promise.resolve(false)
    if (this.#confirmed) return Promise.resolve(true)
    return new Promise((resolve) => {
      const finish = (shown: boolean) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        this.#waiters.delete(finish)
        resolve(shown)
      }
      const onAbort = () => finish(false)
      const timer = setTimeout(() => finish(false), this.#timeoutMs)
      signal.addEventListener('abort', onAbort, { once: true })
      this.#waiters.add(finish)
    })
  }

  refused(): boolean {
    return this.#using && this.#refused
  }

  #settle(shown: boolean): void {
    // Each removes itself; deleting the current entry is safe while iterating a Set.
    for (const finish of this.#waiters) finish(shown)
  }
}
