import type { ComposerDraft } from './composer-drafts.js'
import type { DraftSlotLocks } from './composer-draft-slots.js'

const ROOT = 'harness.composerDrafts.v2/'

/** localStorage as every window of one profile sees it, with a quota in characters. */
export class FakeDraftStorage {
  readonly values = new Map<string, string>()
  readonly writes: string[] = []
  readonly removals: string[] = []
  quota = Infinity
  get length(): number {
    return this.values.size
  }
  get used(): number {
    let used = 0
    for (const [key, value] of this.values) used += key.length + value.length
    return used
  }
  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null
  }
  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    const previous = this.values.get(key)
    const next = this.used - (previous === undefined ? 0 : key.length + previous.length)
    if (next + key.length + value.length > this.quota) throw new Error('QuotaExceededError')
    this.values.set(key, value)
    this.writes.push(key)
  }
  removeItem(key: string): void {
    if (this.values.delete(key)) this.removals.push(key)
  }
  /** The drafts in slots, by owner and draft key, as text. */
  slots(): Record<string, string> {
    return Object.fromEntries(
      [...this.values]
        .filter(([key]) => key.startsWith(ROOT))
        .map(([key, raw]) => [
          key.slice(ROOT.length),
          (JSON.parse(raw) as { draft: ComposerDraft }).draft.text,
        ]),
    )
  }
}

/** Web Locks shared by the windows of one profile. A window's locks go when it closes. */
export class FakeDraftLocks {
  readonly #held = new Map<string, object>()
  /** How many locks are held, whoever holds them. */
  get held(): number {
    return this.#held.size
  }
  window(): DraftSlotLocks & { close(): void } {
    const self = {}
    let closed = false
    return {
      request: async (name, _options, callback) => {
        // The real API never answers in the caller's task, and never answers a page that is gone.
        await Promise.resolve()
        if (closed) return new Promise(() => undefined)
        if (this.#held.has(name)) return callback(null)
        this.#held.set(name, self)
        try {
          return await callback({ name })
        } finally {
          if (this.#held.get(name) === self) this.#held.delete(name)
        }
      },
      close: () => {
        closed = true
        for (const [name, holder] of this.#held) if (holder === self) this.#held.delete(name)
      },
    }
  }
}
