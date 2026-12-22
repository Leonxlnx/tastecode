import { Worker } from 'node:worker_threads'

/** How many rows a clean-up names at once. The thread stops earlier once it has read enough. */
export const READ_AHEAD_ROWS = 200

/**
 * Reads events in a thread before a clean-up deletes them. SQLite reads every page of a row it
 * deletes, one after the other: for a row of 3.7 MB that kept the server waiting for a busy
 * disk for up to 2.6 s, with 8 ms of work in it. Once the thread has read the row, its pages
 * are in memory. Without the thread a clean-up waits for the disk itself, as before.
 */
export class ReadAhead {
  #worker: Worker | undefined
  #failed: boolean
  #answer: ((rows: number) => void) | undefined
  /** What the thread read last. */
  #read = new Set<number>()

  constructor(private readonly location: string) {
    this.#failed = location === ':memory:'
  }

  /**
   * Sees to it that the first of these events are in memory, and says how many. Asked again
   * with what is left of them, it answers from what it read before.
   */
  async events(seqs: readonly number[]): Promise<number> {
    if (seqs.length > 0 && !this.#read.has(seqs[0]!)) {
      this.#read = new Set(this.#failed ? [] : seqs.slice(0, await this.#ask(seqs)))
    }
    if (this.#failed) return seqs.length
    const unread = seqs.findIndex((seq) => !this.#read.has(seq))
    return unread < 0 ? seqs.length : unread
  }

  /** The thread has the database open: it is gone before the clean-up counts as done. */
  async stop(): Promise<void> {
    const worker = this.#worker
    this.#failed = true
    if (!worker) return
    await new Promise<void>((resolve) => {
      worker.once('exit', () => resolve())
      worker.postMessage('close')
    })
  }

  async #ask(seqs: readonly number[]): Promise<number> {
    try {
      const worker = (this.#worker ??= this.#start())
      return await new Promise<number>((resolve) => {
        this.#answer = resolve
        worker.postMessage(seqs)
      })
    } catch {
      this.#failed = true
      return 0
    }
  }

  #start(): Worker {
    const sourceExtension = import.meta.url.endsWith('.ts') ? 'ts' : 'js'
    const worker = new Worker(new URL(`./read-ahead-worker.${sourceExtension}`, import.meta.url), {
      workerData: this.location,
      name: 'harness-read-ahead',
      execArgv: process.execArgv.filter((argument) => !argument.startsWith('--input-type')),
    })
    const ended = () => {
      this.#worker = undefined
      this.#failed = true
      this.#answer?.(0)
    }
    worker.on('message', (rows: number) => this.#answer?.(rows))
    worker.on('error', ended)
    worker.on('exit', ended)
    return worker
  }
}
