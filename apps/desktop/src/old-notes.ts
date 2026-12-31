import { execFile } from 'node:child_process'
import { powershell } from './office-hold.js'

/**
 * Notifications an earlier run of the app left in Windows' list. Electron takes back only what it
 * holds an object for, so these would lie there after their chat was seen, until somebody clears
 * the list. A small script does it (resources/notification-list.ps1): once after a start, when the
 * first chat is seen, and from then on only for a chat that has one there. macOS hands them back
 * by itself (main.ts).
 */

/** Takes these out of the list; the names of what is left in it. */
export type ClearList = (names: readonly string[]) => Promise<readonly string[]>

/** The app starts first. */
export const FIRST_MS = 8_000
/** Several chats seen one after the other are one call. */
export const NEXT_MS = 500

export class OldNotes {
  readonly #clear: ClearList
  /** What an earlier run left, once that is known. */
  #left: Set<string> | undefined
  /** Shown by this run: Electron takes these back. */
  readonly #own = new Set<string>()
  readonly #seen = new Set<string>()
  #timer: ReturnType<typeof setTimeout> | undefined
  #asking = false

  constructor(clear: ClearList) {
    this.#clear = clear
  }

  seen(name: string): void {
    if (this.#own.has(name) || (this.#left && !this.#left.has(name))) return
    this.#seen.add(name)
    this.#soon()
  }

  /** A new one took the place of an old one. */
  posted(name: string): void {
    this.#own.add(name)
    this.#seen.delete(name)
    this.#left?.delete(name)
  }

  #soon(): void {
    if (this.#timer || this.#asking) return
    this.#timer = setTimeout(() => void this.#ask(), this.#left ? NEXT_MS : FIRST_MS)
    this.#timer.unref?.()
  }

  async #ask(): Promise<void> {
    this.#timer = undefined
    if (this.#left && this.#seen.size === 0) return
    this.#asking = true
    const names = [...this.#seen]
    this.#seen.clear()
    // One that can't be asked isn't asked again and again.
    const left = await this.#clear(names).catch((): string[] => [])
    this.#left = new Set(left.filter((name) => !this.#own.has(name)))
    this.#asking = false
    for (const name of this.#seen) if (!this.#left.has(name)) this.#seen.delete(name)
    if (this.#seen.size > 0) this.#soon()
  }
}

/** Far more than it takes, also on a computer under load. */
const LIMIT_MS = 15_000

/** The names in what the script says. */
export const namesLeft = (said: string): string[] =>
  (/^left=(\S*)/m.exec(said)?.[1] ?? '').split(',').filter(Boolean)

export const clearWindowsList =
  (script: string, appId: string): ClearList =>
  (names) =>
    new Promise((resolve) => {
      const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]
      execFile(
        powershell(),
        [...args, '-AppId', appId, ...(names.length ? ['-Seen', names.join(',')] : [])],
        { windowsHide: true, timeout: LIMIT_MS },
        (_error, said) => resolve(namesLeft(said)),
      )
    })
