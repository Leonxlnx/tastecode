/**
 * What the line of a turn under way says while something runs (`ChatInfo.doing`): the step that
 * started last of those still running, and how many helpers when several work at once. Kept from
 * the starts and ends the mirror hears of, so nothing is worked out per streamed piece.
 *
 * Steps run side by side, so the end of one leaves the line on another that still runs. Once the
 * agent writes or thinks again, a step it left running (a server it started) is no longer what it
 * is on; a helper is: the agent waits for it. What the agent waits for by itself (a compaction,
 * its service answering again) holds everything up, so it is said before any step.
 *
 * It also knows when what runs is past its own time limit: a command that hangs read as work for
 * as long as it hung.
 */
import { runningHelpers } from './words'

type Running = {
  words: string
  helper?: boolean
  wait?: boolean
  behind?: boolean
  /** Since when it is past its time limit; none: it has none. */
  overdue?: number
}

/** What a command gets whose agent names no limit: builds and test runs take their time. */
const LIMIT_MS = 10 * 60_000
/** How long past its limit a command may take to be stopped by its agent. */
const GRACE_MS = 30_000

/** When a command that began at `at` should have ended, by its agent's own `limit`. */
export const overdueFrom = (at: number, limit = LIMIT_MS) => at + limit + GRACE_MS

export class Doing {
  /** By row, in the order they started. */
  private readonly running = new Map<string, Running>()

  /** A step runs, or one that does has other words (its file has come). */
  runs(row: string, step: Pick<Running, 'words' | 'helper' | 'overdue'>): void {
    this.running.set(row, { ...this.running.get(row), ...step })
  }

  /** The agent waits for something of its own. */
  waits(row: string, words: string): void {
    this.running.set(row, { words, wait: true })
  }

  ended(row: string): void {
    this.running.delete(row)
  }

  /** The agent writes or thinks: what it says next is about something new. */
  movesOn(): void {
    for (const one of this.running.values()) if (!one.helper) one.behind = true
  }

  clear(): void {
    this.running.clear()
  }

  /** Since when all that runs is past its time limit (a step that still has time, or has no
      limit, may be what the agent waits for); 0: no such time. */
  get overdue(): number {
    let last = 0
    for (const one of this.running.values()) {
      if (one.behind) continue
      if (one.overdue === undefined) return 0
      last = Math.max(last, one.overdue)
    }
    return last
  }

  /** The line's words, or none: the agent thinks or writes. */
  get words(): string {
    const all = [...this.running.values()]
    const last = all.findLast((one) => one.wait) ?? all.findLast((one) => !one.behind)
    if (!last) return ''
    const helpers = all.filter((one) => one.helper).length
    return last.helper && helpers > 1 ? runningHelpers(helpers) : last.words
  }
}
