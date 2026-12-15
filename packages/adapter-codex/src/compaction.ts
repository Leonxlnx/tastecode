import type { Usage } from '@harness/contracts'

type Thread = {
  /** The last context reading Codex gave. */
  last?: number
  /** The reading before a compaction, while the one after it has not come. */
  before?: number
  /** Turns that ended since the compaction; the wait ends after the next turn. */
  ended?: number
}

/**
 * Pairs Codex's context readings around a compaction, so the reading after one says what the
 * context held before (`compactedFrom`). Codex marks a compaction with a `contextCompaction`
 * item and reports the new size with its next `thread/tokenUsage/updated`; both figures are
 * Codex's own. A reading no smaller than the one before is no result of the compaction, and
 * the wait ends with the turn after it, so a later reading is never mistaken for one.
 */
export class CodexCompactions {
  readonly #threads = new Map<string, Thread>()

  compacted(threadId: string): void {
    const thread = this.#threads.get(threadId)
    if (thread?.last === undefined) return
    thread.before = thread.last
    thread.ended = 0
  }

  turnEnded(threadId: string): void {
    const thread = this.#threads.get(threadId)
    if (thread?.before === undefined) return
    thread.ended = (thread.ended ?? 0) + 1
    if (thread.ended > 1) delete thread.before
  }

  /** The context reading as it goes out: with the size before, when it follows a compaction. */
  reading(threadId: string, usage: Usage): Usage {
    let thread = this.#threads.get(threadId)
    if (!thread) this.#threads.set(threadId, (thread = {}))
    const before = thread.before
    thread.last = usage.totalTokens
    if (before === undefined || usage.totalTokens >= before) return usage
    delete thread.before
    return { ...usage, compactedFrom: before }
  }

  forget(threadId: string): void {
    this.#threads.delete(threadId)
  }
}
