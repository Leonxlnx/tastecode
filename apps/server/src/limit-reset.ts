import { mkdirSync } from 'node:fs'
import path from 'node:path'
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

/**
 * The empty folder of the app's own, under `root` (the data folder), that a limit-reset terminal
 * starts in. Claude Code runs `claude /limit-reset` as an interactive session in its working
 * folder and asks first whether it may trust that folder; in the home folder its answer lasts
 * for that session only ("This is your home folder, so Yes lasts for this session only", from
 * Claude Code 2.1.332), so the home folder asked on every reset, and the session that stays open
 * after the dialog could read and change the whole home folder. Here it asks once per account
 * and the session sees an empty folder.
 */
export function limitResetFolder(root: string): string {
  const folder = path.join(root, 'limit-reset')
  mkdirSync(folder, { recursive: true })
  return folder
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
