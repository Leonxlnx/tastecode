import {
  COMPACTING,
  compactedLine,
  notCompactedLine,
  type DomainEvent,
  type Item,
} from '@harness/contracts'

export const GROK_COMPACTION = [
  'auto_compact_started',
  'auto_compact_completed',
  'auto_compact_failed',
  'auto_compact_cancelled',
] as const
export type GrokCompaction = (typeof GROK_COMPACTION)[number]

export const isGrokCompaction = (name: string | undefined): name is GrokCompaction =>
  GROK_COMPACTION.some((one) => one === name)

/**
 * The lines of the compactions of one turn. Grok says the same four things in print mode, where
 * each is a line of its output, and over ACP, in its own session notifications.
 *
 * The names are those in the installed grok (December 2026), whose guide says that it "may also
 * emit `auto_compact_*` events". No run with one was captured, so nothing else of a message is
 * relied on.
 */
export class GrokCompactions {
  readonly #turnId: string
  #count = 0
  #open: Item | undefined

  constructor(turnId: string) {
    this.#turnId = turnId
  }

  on(name: GrokCompaction, error?: unknown): DomainEvent[] {
    if (name === 'auto_compact_started') {
      if (this.#open) return []
      this.#open = this.#next()
      return [{ type: 'item.started', item: this.#open }]
    }
    // The person stopped it.
    if (name === 'auto_compact_cancelled') return this.end()
    const item = this.#open ?? this.#next()
    this.#open = undefined
    const text =
      name === 'auto_compact_failed' ? notCompactedLine(reasonOf(error)) : compactedLine()
    return [{ type: 'item.completed', item: { ...item, status: 'completed', text } }]
  }

  /** The turn is over: one still under way leaves no line. */
  end(): DomainEvent[] {
    const item = this.#open
    this.#open = undefined
    return item ? [{ type: 'item.completed', item: { ...item, status: 'failed' } }] : []
  }

  #next(): Item {
    return {
      id: `${this.#turnId}-compaction-${++this.#count}`,
      turnId: this.#turnId,
      type: 'notice',
      status: 'started',
      text: COMPACTING,
      createdAt: Date.now(),
    }
  }
}

function reasonOf(error: unknown): string | undefined {
  const said =
    typeof error === 'object' && error !== null && 'message' in error ? error.message : error
  return typeof said === 'string' ? said.trim().split('\n', 1)[0] || undefined : undefined
}
