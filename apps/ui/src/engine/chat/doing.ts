/**
 * What the line of a turn under way says while something runs (`ChatInfo.doing`): the step that
 * started last of those still running, and how many helpers when several work at once. Kept from
 * the starts and ends the mirror hears of, so nothing is worked out per streamed piece.
 *
 * Steps run side by side, so the end of one leaves the line on another that still runs. Once the
 * agent writes or thinks again, a step it left running (a server it started) is no longer what it
 * is on; a helper is: the agent waits for it. What the agent waits for by itself (a compaction,
 * its service answering again) holds everything up, so it is said before any step.
 */
import { runningHelpers } from './words'

type Running = { words: string; helper?: boolean; wait?: boolean; behind?: boolean }

export class Doing {
  /** By row, in the order they started. */
  private readonly running = new Map<string, Running>()

  /** A step runs, or one that does has other words (its file has come). */
  runs(row: string, words: string, helper = false): void {
    this.running.set(row, { ...this.running.get(row), words, helper })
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

  /** The line's words, or none: the agent thinks or writes. */
  get words(): string {
    const all = [...this.running.values()]
    const last = all.findLast((one) => one.wait) ?? all.findLast((one) => !one.behind)
    if (!last) return ''
    const helpers = all.filter((one) => one.helper).length
    return last.helper && helpers > 1 ? runningHelpers(helpers) : last.words
  }
}
