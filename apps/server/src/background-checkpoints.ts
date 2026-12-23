import { Worker } from 'node:worker_threads'
import type { DatabaseSync } from './sqlite.js'

/** The short transactions, each about 8 ms of work, after which the thread takes over. */
const TAKES_OVER_AFTER = 10
/**
 * And those between two copies. The log begins anew after each, which waits for the disk once
 * more, and until then it holds what this many wrote: some 20 to 40 MB.
 */
const COPY_EVERY = 100
/** SQLite's own setting, in pages of the log. */
const DEFAULT_AUTOCHECKPOINT = 1_000

/** To be awaited after each transaction of a long write. */
export type Written = () => Promise<void>

/**
 * Copies the write-ahead log into the database in a thread of its own while long work writes.
 * SQLite otherwise does that inside about every fourth megabyte's commit and waits for the
 * disk there: on a busy disk that held the server for 100 to 600 ms, a hundred times in the
 * import of one long chat. Without the thread everything stays as SQLite does it.
 */
export class BackgroundCheckpoints {
  #worker: Worker | undefined
  #running = 0
  #waiting: Array<{ resolve: () => void; reject: (error: Error) => void }> = []
  #failed: boolean

  constructor(
    private readonly db: DatabaseSync,
    private readonly location: string,
    private readonly closed: () => boolean,
  ) {
    this.#failed = location === ':memory:'
  }

  /** Runs work that writes for long. Shorter work never starts the thread. */
  async during<Result>(work: (written: Written) => Promise<Result>): Promise<Result> {
    this.#running += 1
    let writes = 0
    try {
      return await work(async () => {
        writes += 1
        if (writes % COPY_EVERY !== TAKES_OVER_AFTER || this.#failed || this.closed()) return
        await this.#copy()
      })
    } finally {
      this.#running -= 1
      if (this.#running === 0) await this.#stop()
    }
  }

  async #copy(): Promise<void> {
    try {
      const worker = (this.#worker ??= this.#start())
      await new Promise<void>((resolve, reject) => {
        this.#waiting.push({ resolve, reject })
        worker.postMessage('copy')
      })
      if (!this.closed()) this.db.exec('PRAGMA wal_autocheckpoint = 0')
    } catch {
      this.#failed = true
      this.#restore()
    }
  }

  #start(): Worker {
    const sourceExtension = import.meta.url.endsWith('.ts') ? 'ts' : 'js'
    const worker = new Worker(new URL(`./checkpoint-worker.${sourceExtension}`, import.meta.url), {
      workerData: this.location,
      name: 'harness-checkpoints',
      execArgv: process.execArgv.filter((argument) => !argument.startsWith('--input-type')),
    })
    const failed = (error: Error) => {
      for (const { reject } of this.#waiting.splice(0)) reject(error)
    }
    worker.on('message', () => this.#waiting.shift()?.resolve())
    worker.on('error', failed)
    worker.on('exit', () => {
      if (this.#worker === worker) this.#worker = undefined
      failed(new Error('The checkpoint thread ended.'))
    })
    return worker
  }

  #restore(): void {
    if (!this.closed()) this.db.exec(`PRAGMA wal_autocheckpoint = ${DEFAULT_AUTOCHECKPOINT}`)
  }

  /** The thread has the database file open: it is gone before the work counts as done. */
  async #stop(): Promise<void> {
    const worker = this.#worker
    this.#worker = undefined
    this.#restore()
    if (!worker) return
    await new Promise<void>((resolve) => {
      worker.once('exit', () => resolve())
      worker.postMessage('close')
    })
  }
}
