import type { ProviderLimitSource } from '@harness/contracts'

/**
 * Opening an engine's own limit-reset dialog (`Capabilities.limitResetCommand`) for one account.
 * The app never spends a reset: the person reads and confirms in the engine's own terminal, and
 * the app reads the account's limits again when that terminal closes. Offered only while a limit
 * window of the account is full; one attempt per account at a time.
 */

/** Whether a limit window the server holds for the account is full and its reset still ahead. */
export function limitWindowFull(source: ProviderLimitSource | undefined, now: number): boolean {
  if (!source || source.status !== 'ready') return false
  return source.limits.some(
    (limit) =>
      limit.action === undefined &&
      limit.usedPercent >= 100 &&
      (limit.resetsAt === undefined || limit.resetsAt > now),
  )
}

export class LimitResetError extends Error {}

/** One open reset terminal per account, until it closes. */
export class LimitResets {
  #open = new Map<string, string>()
  #byTerminal = new Map<string, { key: string; closed: () => void }>()

  /**
   * Opens a reset for `key` (provider and account) with `start`, which returns the terminal's
   * id; `closed` runs once that terminal exits.
   */
  open(key: string, start: () => string, closed: () => void): string {
    if (this.#open.has(key))
      throw new LimitResetError('A limit reset is already open for this account.')
    const terminalId = start()
    this.#open.set(key, terminalId)
    this.#byTerminal.set(terminalId, { key, closed })
    return terminalId
  }

  /** A terminal exited: if it was a reset, its account may open another, and its limits are read. */
  exited(terminalId: string): void {
    const entry = this.#byTerminal.get(terminalId)
    if (!entry) return
    this.#byTerminal.delete(terminalId)
    this.#open.delete(entry.key)
    entry.closed()
  }

  isOpen(key: string): boolean {
    return this.#open.has(key)
  }
}
