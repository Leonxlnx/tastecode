/**
 * The terminals of the desktop app's own panel. They belong to the desktop process, not to
 * this server, and on Windows a shell that stands in a folder keeps it from being deleted.
 * Before a private checkout is removed, the desktop is asked to end the ones inside it.
 */

/** Server -> desktop process: end every terminal opened in this folder or below it. */
export const END_TERMINALS_MESSAGE = 'harness:endTerminals'

/** How long the removal waits for the answer; without one it goes on and may fail by itself. */
const ANSWER_WAIT_MS = 8_000

export type EndTerminals = { type: typeof END_TERMINALS_MESSAGE; seq: number; folder: string }

export class DesktopTerminals {
  readonly #send: (request: EndTerminals) => void
  readonly #waitMs: number
  readonly #waiting = new Map<number, () => void>()
  #seq = 0

  constructor(send: (request: EndTerminals) => void, waitMs = ANSWER_WAIT_MS) {
    this.#send = send
    this.#waitMs = waitMs
  }

  /** Settles once the desktop said they have ended, or gave no answer. */
  endIn(folder: string): Promise<void> {
    const seq = (this.#seq += 1)
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.#waiting.delete(seq)
        resolve()
      }
      const timer = setTimeout(done, this.#waitMs)
      this.#waiting.set(seq, done)
      try {
        this.#send({ type: END_TERMINALS_MESSAGE, seq, folder })
      } catch {
        // No channel any more: nothing will answer.
        done()
      }
    })
  }

  /** The desktop's answer to the request numbered `seq`. */
  ended(seq: number): void {
    this.#waiting.get(seq)?.()
  }
}
