/**
 * How many sub-agents may start on one account while its provider says it is
 * asked too much. Nothing here is a plan limit (those have a reset hours away
 * and end a run): this is the short "too many requests" that goes away within
 * a minute when fewer agents ask at once.
 *
 * An account without a recent refusal has no limit of its own. The first
 * refusal halves what ran there and holds new starts for a moment, each further
 * one doubles that moment; every run that ends well lets one more run at once,
 * until the limit is gone.
 */

const FIRST_HOLD_MS = 5_000
const LONGEST_HOLD_MS = 2 * 60_000
/** Refusals this close together are one: agents that ask at once are refused at once. */
const SAME_REFUSAL_MS = 3_000
/** From here on the account counts as well again. */
const RECOVERED_AT = 8

type Pace = { limit: number; holdMs: number; until: number; refusedAt: number }

export class SubagentPace {
  #paces = new Map<string, Pace>()

  /** The provider refused a run of this account; `running` is how many ran there, it included. */
  refused(account: string, running: number, now: number): void {
    const before = this.#paces.get(account)
    if (before && now - before.refusedAt < SAME_REFUSAL_MS) return
    const holdMs = before ? Math.min(LONGEST_HOLD_MS, before.holdMs * 2) : FIRST_HOLD_MS
    this.#paces.set(account, {
      limit: Math.max(1, Math.floor(Math.min(before?.limit ?? running, running) / 2)),
      holdMs,
      until: now + holdMs,
      refusedAt: now,
    })
  }

  /** A run of this account ended well. */
  succeeded(account: string): void {
    const pace = this.#paces.get(account)
    if (!pace) return
    if (pace.limit + 1 >= RECOVERED_AT) this.#paces.delete(account)
    else this.#paces.set(account, { ...pace, limit: pace.limit + 1 })
  }

  mayStart(account: string, running: number, now: number): boolean {
    const pace = this.#paces.get(account)
    return pace === undefined || (now >= pace.until && running < pace.limit)
  }

  /** When a held account takes a start again; undefined when time alone changes nothing. */
  heldUntil(account: string, now: number): number | undefined {
    const pace = this.#paces.get(account)
    return pace !== undefined && pace.until > now ? pace.until : undefined
  }
}

/**
 * Whether an error is the provider saying it was asked too much for the moment.
 * It names no provider: the words are HTTP's (429, 529) and the ones every
 * engine passes on with them. A plan limit reads alike in some engines, so the
 * caller first asks the readings it holds whether the account is at one.
 */
export function askedTooMuch(error: string | undefined): boolean {
  return (
    error !== undefined &&
    /\b(?:429|529)\b|too many requests|rate[ _-]?limit|\boverloaded\b/i.test(error)
  )
}
