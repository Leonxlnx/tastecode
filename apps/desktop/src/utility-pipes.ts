/**
 * The pipes main reads its utility processes' output from.
 *
 * Electron hands a utility process's stdout and stderr to main as `net.Socket`s on an
 * anonymous pipe, pipes them into the PassThrough streams `child.stdout`/`child.stderr`,
 * and never closes them. On Windows such a pipe is read by a libuv thread that blocks in
 * ReadFile and posts each result to main's event loop. A socket still open when the app
 * exits leaves that thread behind: when it posts after the loop is gone, libuv aborts with
 * `PostQueuedCompletionStatus: (6)` and the app ends with 0x80000003 instead of 0. Every
 * quit had four of them open at `process.on('exit')`, the server's and the host's.
 *
 * So each socket is kept from the moment Electron pipes it, and the quit closes them all,
 * and waits until they are closed, before it lets the app end.
 */

/** What is needed of the socket Electron pipes into a utility process's stream. */
export interface UtilityPipe {
  readonly destroyed: boolean
  destroy(): void
  once(event: 'close', listener: () => void): unknown
}

/** What is needed of `child.stdout`/`child.stderr`: the 'pipe' event names the socket. */
export interface PipedStream {
  on(event: 'pipe', listener: (source: UtilityPipe) => void): unknown
}

export class UtilityPipes {
  readonly #open = new Set<UtilityPipe>()

  /** Keeps every socket that gets piped into `stream`, until it closes. */
  track(stream: PipedStream | null | undefined): void {
    stream?.on('pipe', (source) => {
      this.#open.add(source)
      source.once('close', () => this.#open.delete(source))
    })
  }

  /** How many are still open. */
  get size(): number {
    return this.#open.size
  }

  /**
   * Closes every pipe still open and settles once all have closed, or after `limitMs`
   * when one never says so (a handle a process the server or host started keeps, a
   * destroy that fails later): a quit that never ends is worse than the abort this
   * avoids. Never rejects. Output a process wrote after it was told to stop may be dropped.
   */
  closeAll(limitMs: number): Promise<void> {
    const open = [...this.#open]
    this.#open.clear()
    if (open.length === 0) return Promise.resolve()
    const closed = Promise.all(
      open.map(
        (pipe) =>
          // Only pipes that have not emitted 'close' are still here, so 'close' should come.
          new Promise<void>((resolve) => {
            pipe.once('close', resolve)
            if (pipe.destroyed) return
            try {
              pipe.destroy()
            } catch {
              resolve()
            }
          }),
      ),
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limitMs)
    })
    return Promise.race([closed, limit]).then(
      () => clearTimeout(timer),
      () => clearTimeout(timer),
    )
  }
}
