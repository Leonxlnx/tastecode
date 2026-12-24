import { type Dirent, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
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
      limit.valueLabel === undefined &&
      limit.overall !== false &&
      limit.usedPercent >= 100 &&
      (limit.resetsAt === undefined || limit.resetsAt > now),
  )
}

export class LimitResetError extends Error {}

/**
 * Starts a limit-reset terminal only in `folder` while it is empty: nothing planted in it may
 * be loaded by the agent (its settings, instructions or hooks), so a folder holding anything at
 * the moment of the start is refused and `start` never runs.
 *
 * This check holds for an instant only. What protects a reset after it is Claude Code's own
 * trust question, which a new folder brings back on every reset (the person sees the folder's
 * name and answers it), and the folder itself: made by `mkdtemp` (an unpredictable name, created
 * exclusively, so an existing folder of that name is never reused) inside the app's own data
 * folder, under a `limit-reset` folder that is never a link (`resetParent`), and owner-only
 * where the platform has such modes (POSIX `0o700`; on Windows it inherits the data folder's
 * access, which is the person's own profile).
 */
export function startIfEmpty(folder: string, start: (folder: string) => string): string {
  if (readdirSync(folder).length > 0)
    throw new LimitResetError('The folder for this limit reset is not empty, so it was not opened.')
  return start(folder)
}

/** The app's own reset folders, by name: `mkdtemp`'s six characters after `reset-`. */
export const RESET_FOLDER_NAME = /^reset-[A-Za-z0-9]{6}$/

/** When a reset folder that could not be removed is tried again (Windows keeps a folder that a
    process still has as its working folder, and Claude Code's tree outlives its quit by seconds). */
export const RESET_FOLDER_RETRIES_MS: readonly number[] = [2_000, 10_000, 60_000]

/** How a reset folder is removed, logged and retried; tests replace them. */
export type FolderRemoval = {
  remove?: (folder: string) => void
  log?: (line: string) => void
  later?: (run: () => void, ms: number) => void
}

const removeFolder = (folder: string) =>
  rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
const runLater = (run: () => void, ms: number) => {
  setTimeout(run, ms).unref()
}
const codeOf = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error ? String(error.code) : String(error)

/**
 * Removes a reset folder. Never throws: it runs in a terminal's exit handler, where an error
 * would reach no one and end the server. A failure is logged and tried again `retries` later
 * (and swept at the next reset and the next server start). Whether it is gone now. Node's
 * removal unlinks a link or junction inside the folder and never follows it.
 */
export function removeResetFolder(
  folder: string,
  removal: FolderRemoval = {},
  retries: readonly number[] = RESET_FOLDER_RETRIES_MS,
): boolean {
  try {
    ;(removal.remove ?? removeFolder)(folder)
    return true
  } catch (error) {
    const [next, ...rest] = retries
    removal.log?.(
      `limit reset: could not remove ${folder} (${codeOf(error)})${next === undefined ? '; the next sweep tries again' : '; trying again later'}`,
    )
    if (next !== undefined)
      (removal.later ?? runLater)(() => void removeResetFolder(folder, removal, rest), next)
    return false
  }
}

/** The `limit-reset` folder under `root`: made if missing, refused if it is a link or no folder. */
function resetParent(root: string): string {
  const parent = path.join(root, 'limit-reset')
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const stat = lstatSync(parent)
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw new LimitResetError(
      'The folder for limit resets is not a plain folder, so none was opened.',
    )
  return parent
}

/**
 * Removes left-over reset folders of earlier resets under `root` (a removal that failed, a
 * server that ended while one was open): only entries named like ours that are plain folders,
 * never a link or junction, and never a folder in `keep` (a reset still open). The `limit-reset`
 * folder itself is checked first: when it is a link, a junction or no plain folder, nothing is
 * listed or removed (a junction put in its place would otherwise lead the sweep into its
 * target). Never throws. How many it removed.
 */
export function sweepResetFolders(
  root: string,
  keep: ReadonlySet<string> = new Set(),
  removal: FolderRemoval = {},
): number {
  const parent = path.join(root, 'limit-reset')
  let entries: Dirent[]
  try {
    const stat = lstatSync(parent)
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      removal.log?.(`limit reset: ${parent} is not a plain folder; nothing was swept`)
      return 0
    }
    entries = readdirSync(parent, { withFileTypes: true })
  } catch {
    return 0
  }
  let removed = 0
  for (const entry of entries) {
    if (!RESET_FOLDER_NAME.test(entry.name) || entry.isSymbolicLink() || !entry.isDirectory())
      continue
    const folder = path.join(parent, entry.name)
    if (keep.has(folder)) continue
    if (removeResetFolder(folder, removal, [])) removed += 1
  }
  return removed
}

/**
 * Opens a limit reset for `key` in a NEW, EMPTY folder of the app's own under `root` (the data
 * folder), made for this reset alone and removed once its terminal has closed. Claude Code runs
 * `claude /limit-reset` as an interactive session in its working folder and asks first whether
 * it may trust that folder (Claude Code 2.1.332). A remembered trust would let a later reset
 * start without that question, and at a full 5-hour limit the bare command resets at once; a
 * fresh folder brings the question back every time and holds nothing to load. Never the home
 * folder, whose trust lasts one session and which the open session could read and change.
 * Left-overs of earlier resets are swept first.
 */
export function openInFreshFolder(
  resets: LimitResets,
  key: string,
  root: string,
  start: (folder: string) => string,
  closed: () => void,
  removal: FolderRemoval = {},
): string {
  sweepResetFolders(root, resets.folders, removal)
  const folder = mkdtempSync(path.join(resetParent(root), 'reset-'))
  resets.folders.add(folder)
  const release = () => {
    resets.folders.delete(folder)
    removeResetFolder(folder, removal)
  }
  try {
    return resets.open(
      key,
      () => startIfEmpty(folder, start),
      () => {
        // The account is already free and the window is told by the caller whatever happens here.
        release()
        closed()
      },
    )
  } catch (error) {
    release()
    throw error
  }
}
/** One open reset terminal per account, until it closes. */
export class LimitResets {
  #open = new Map<string, string>()
  #byTerminal = new Map<string, { key: string; closed: () => void }>()
  /** The folders of the resets open now: a sweep leaves them alone. */
  readonly folders = new Set<string>()
  readonly #log: (line: string) => void

  constructor(log: (line: string) => void = () => {}) {
    this.#log = log
  }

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
    // Runs in the terminal's exit handler: nothing may throw out of it (the account is free,
    // and the caller still tells the window the terminal ended).
    try {
      entry.closed()
    } catch (error) {
      this.#log(`limit reset: after its terminal ended: ${codeOf(error)}`)
    }
  }

  isOpen(key: string): boolean {
    return this.#open.has(key)
  }
}
