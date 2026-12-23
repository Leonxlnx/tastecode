/** The longest one step of a clean-up works before it lets other requests in. */
export const STEP_MS = 8

/** Awaited between two steps of a clean-up, so that other requests are answered meanwhile. */
export type Pause = () => Promise<void>

/** The shortest pause: one turn of the event loop. */
export const oneTurn: Pause = () => new Promise((resolve) => setImmediate(resolve))

/**
 * How many rows one statement of a clean-up may take. Rows differ a thousandfold in size, and
 * SQLite reads every page of a row it deletes: a hundred rows took between 2 ms and 10 s. So
 * the first statement takes the `least`, and each following one goes by how long the last took.
 */
export class Pace {
  #rows: number

  constructor(
    private readonly most: number,
    private readonly least = 1,
  ) {
    this.#rows = least
  }

  get rows(): number {
    return this.#rows
  }

  /** The last statement took this long. */
  took(ms: number): void {
    if (ms > STEP_MS / 2) this.#rows = Math.max(this.least, Math.floor(this.#rows / 2))
    else if (ms < STEP_MS / 4) this.#rows = Math.min(this.most, this.#rows * 2)
  }
}
