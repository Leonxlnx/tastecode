import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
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

export class LimitResetError extends Error {}

/**
 * Starts a limit-reset terminal only in `folder` while it is empty: nothing planted in it may
 * be loaded by the agent (its settings, instructions or hooks), so a folder holding anything at
 * the moment of the start is refused and `start` never runs.
 */
export function startIfEmpty(folder: string, start: (folder: string) => string): string {
  if (readdirSync(folder).length > 0)
    throw new LimitResetError('The folder for this limit reset is not empty, so it was not opened.')
  return start(folder)
}

/**
 * Opens a limit reset for `key` in a NEW, EMPTY folder of the app's own under `root` (the data
 * folder), made for this reset alone and removed once its terminal has closed. Claude Code runs
 * `claude /limit-reset` as an interactive session in its working folder and asks first whether
 * it may trust that folder (Claude Code 2.1.332). A remembered trust would let a later reset
 * start without that question, and at a full 5-hour limit the bare command resets at once; a
 * fresh folder brings the question back every time and holds nothing to load. Never the home
 * folder, whose trust lasts one session and which the open session could read and change.
 */
export function openInFreshFolder(
  resets: LimitResets,
  key: string,
  root: string,
  start: (folder: string) => string,
  closed: () => void,
): string {
  const parent = path.join(root, 'limit-reset')
  mkdirSync(parent, { recursive: true })
  const folder = mkdtempSync(path.join(parent, 'reset-'))
  const remove = () =>
    rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  try {
    return resets.open(
      key,
      () => startIfEmpty(folder, start),
      () => {
        try {
          remove()
        } finally {
          closed()
        }
      },
    )
  } catch (error) {
    remove()
    throw error
  }
}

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
