/**
 * Whether the person ended the app's last run: a mark on disk that every quit takes away before
 * anything else ends, but for the one that installs an update. Found at the next start, the app
 * was updated, crashed, was ended by force, or the computer lost its power, and the chats it cut
 * off go on (server-supervisor.ts, `afterCrash`). Kept by the shell, because a server that hangs
 * can be asked to quit and then has to be ended by force without having written a word.
 */
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'

/**
 * Nobody waits any more for what an app that ended longer ago than this was at; as for
 * sub-agents, SUBAGENT_RESTART_LIMIT_MS in apps/server/src/subagent-limits.ts.
 */
export const LAST_RUN_LIMIT_MS = 12 * 60 * 60_000

export class RunMark {
  readonly #file: string
  readonly #build: string
  readonly #now: () => number

  /** `build`: which one runs, for whoever reads the file. */
  constructor(file: string, build: string, now: () => number = Date.now) {
    this.#file = file
    this.#build = build
    this.#now = now
  }

  /**
   * The app begins to work. True when the person did not end the run before it, not long ago.
   * Whichever build left the mark: an installer that is started by hand ends the running app by
   * force. Not when the mark cannot be read: then nothing is known.
   */
  begin(): boolean {
    let left = false
    try {
      const saved: unknown = JSON.parse(readFileSync(this.#file, 'utf8'))
      left =
        typeof saved === 'object' &&
        saved !== null &&
        'build' in saved &&
        typeof saved.build === 'string' &&
        Math.abs(this.#now() - statSync(this.#file).mtimeMs) < LAST_RUN_LIMIT_MS
    } catch {
      // None is there, as after every quit, or a damaged one.
    }
    try {
      // On the disk before any chat works: a power cut may come at any time.
      const file = openSync(this.#file, 'w', 0o600)
      try {
        writeFileSync(file, JSON.stringify({ build: this.#build }))
        fsyncSync(file)
      } finally {
        closeSync(file)
      }
      this.alive()
    } catch {
      this.quit()
    }
    return left
  }

  /** The app still runs: how long ago it ended is counted from the last call. */
  alive(): void {
    try {
      // The time only: a power cut in the middle of a write would leave a damaged mark.
      const at = this.#now() / 1000
      utimesSync(this.#file, at, at)
    } catch {
      // The app quits, or the mark could not be written.
    }
  }

  /** The person quits the app, or it ends with the computer's session. */
  quit(): void {
    try {
      rmSync(this.#file, { force: true })
    } catch {
      try {
        writeFileSync(this.#file, '')
      } catch {
        // Neither: the next start takes this quit for a crash.
      }
    }
  }
}
