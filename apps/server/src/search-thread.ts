import { Worker } from 'node:worker_threads'

export type SearchRequest = { id: number; sql: string; parameters: Array<string | number> }
/** Without row ids the thread could not do it, and the store does it itself. */
export type SearchAnswer = { id: number; rowIds?: string }

/** Someone who searches types on; after this long without it the thread's memory goes. */
const IDLE_MS = 60_000

/**
 * Ranks a search in a thread of its own, with a connection that only reads. A word that is in
 * most messages takes seconds to rank in a database of some gigabytes, and in the server's own
 * thread every chat, terminal and window stood still meanwhile, at every letter typed.
 */
export class SearchThread {
  #worker: Worker | undefined
  #unavailable: boolean
  #next = 0
  #waiting = new Map<number, (rowIds: string | undefined) => void>()
  #idle: ReturnType<typeof setTimeout> | undefined
  #ended: Promise<void> = Promise.resolve()

  constructor(private readonly location: string) {
    this.#unavailable = location === ':memory:'
  }

  /** The ranked row ids as JSON, or undefined when the caller has to rank them itself. */
  async rank(sql: string, parameters: Array<string | number>): Promise<string | undefined> {
    if (this.#unavailable) return undefined
    clearTimeout(this.#idle)
    const id = (this.#next += 1)
    const rowIds = await new Promise<string | undefined>((resolve) => {
      try {
        const worker = (this.#worker ??= this.#start())
        this.#waiting.set(id, resolve)
        worker.postMessage({ id, sql, parameters } satisfies SearchRequest)
      } catch {
        this.#waiting.delete(id)
        this.#unavailable = true
        resolve(undefined)
      }
    })
    if (this.#worker && this.#waiting.size === 0) {
      clearTimeout(this.#idle)
      this.#idle = setTimeout(() => this.#end(), IDLE_MS)
      this.#idle.unref()
    }
    return rowIds
  }

  /**
   * No more searches. Settles once the thread is gone; one under way in SQLite cannot be
   * stopped and ends first, so whoever quits waits only a moment for it.
   */
  stop(): Promise<void> {
    this.#unavailable = true
    clearTimeout(this.#idle)
    this.#end()
    this.#answerAll()
    return this.#ended
  }

  #end(): void {
    const worker = this.#worker
    if (!worker) return
    this.#worker = undefined
    this.#ended = new Promise((resolve) => worker.once('exit', () => resolve()))
    worker.postMessage('close' satisfies 'close')
    worker.unref()
  }

  #answerAll(): void {
    for (const answer of this.#waiting.values()) answer(undefined)
    this.#waiting.clear()
  }

  #start(): Worker {
    const sourceExtension = import.meta.url.endsWith('.ts') ? 'ts' : 'js'
    const worker = new Worker(new URL(`./search-worker.${sourceExtension}`, import.meta.url), {
      workerData: this.location,
      name: 'harness-search',
      execArgv: process.execArgv.filter((argument) => !argument.startsWith('--input-type')),
    })
    const gone = () => {
      // One that was let go already answers for nothing any more.
      if (this.#worker !== worker) return
      this.#worker = undefined
      this.#answerAll()
    }
    worker.on('message', ({ id, rowIds }: SearchAnswer) => {
      this.#waiting.get(id)?.(rowIds)
      this.#waiting.delete(id)
    })
    worker.on('error', gone)
    worker.on('exit', gone)
    return worker
  }
}
