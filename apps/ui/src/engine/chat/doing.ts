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
 * Where the agent said what it does next (lead.ts), the steps it announced go by its words: files
 * read side by side are one thing it does, not three names in turn. A step that starts after one of
 * them has ended, or after it wrote or thought again, is its next move and has its own name.
 *
 * A think that has a heading is named by it, but only while nothing else is: a step that runs
 * beside it says more.
 *
 * It also knows when what runs is past its own time limit: a command that hangs read as work for
 * as long as it hung. Only a limit the agent named itself counts: a build may take an hour, and a
 * guessed limit called one that worked stuck.
 */
import { runningHelpers } from './words'

type Running = {
  words: string
  helper?: boolean
  wait?: boolean
  thought?: boolean
  behind?: boolean
  /** When it began, at the latest that can be, and the time its agent gives it (none: no limit). */
  began?: number
  limit?: number
}

/** How long past its limit a command may take to be stopped by its agent. */
const GRACE_MS = 30_000

export class Doing {
  /** By row, in the order they started. */
  private readonly running = new Map<string, Running>()
  /** What the agent calls the steps it began last, and whether one of them has ended. */
  private lead = ''
  private leadDone = false

  /** A step runs, or one that does has other words (its file has come). */
  runs(row: string, step: Pick<Running, 'words' | 'helper' | 'began' | 'limit'>): void {
    if (this.leadDone && !this.running.has(row)) this.lead = ''
    const was = this.running.get(row)
    const began = Math.max(was?.began ?? 0, step.began ?? 0)
    this.running.set(row, { ...was, ...step, began })
  }

  /** The agent waits for something of its own. */
  waits(row: string, words: string): void {
    this.running.set(row, { words, wait: true })
  }

  /** The agent thinks, about this by the newest heading of what it wrote. */
  thinks(row: string, words: string): void {
    this.running.set(row, { ...this.running.get(row), words, thought: true })
  }

  /** `at`: when, for a step that ran. What an agent asks for in one go is all told at once, but
      may run one after another: what is left then began no earlier than this for certain. */
  ended(row: string, at = 0): void {
    const was = this.running.get(row)
    if (was && !was.wait && !was.thought && !was.behind) this.leadDone = true
    this.running.delete(row)
    if (was) for (const one of this.running.values()) one.began = Math.max(one.began ?? 0, at)
  }

  /** The agent's text is whole, and calls what comes next so ('': it announced nothing). */
  announces(lead: string): void {
    this.lead = lead
    this.leadDone = false
  }

  /** The agent writes or thinks: what it says next is about something new. */
  movesOn(): void {
    this.lead = ''
    for (const one of this.running.values()) if (!one.helper) one.behind = true
  }

  clear(): void {
    this.lead = ''
    this.running.clear()
  }

  /** Since when all that runs is past its time limit (a step that still has time, or has no
      limit, may be what the agent waits for); 0: no such time. */
  get overdue(): number {
    let last = 0
    for (const one of this.running.values()) {
      if (one.behind || one.thought) continue
      if (one.limit === undefined) return 0
      last = Math.max(last, (one.began ?? 0) + one.limit + GRACE_MS)
    }
    return last
  }

  /** The line's words, or none: the agent writes, or thinks and doesn't say about what. */
  get words(): string {
    const all = [...this.running.values()].filter((one) => !one.behind || one.wait)
    const last =
      all.findLast((one) => one.wait) ?? all.findLast((one) => !one.thought) ?? all.at(-1)
    if (!last) return ''
    if (last.wait || last.thought) return last.words
    const helpers = all.filter((one) => one.helper).length
    return last.helper && helpers > 1 ? runningHelpers(helpers) : this.lead || last.words
  }
}
