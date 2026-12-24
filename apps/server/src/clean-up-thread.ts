import { Worker } from 'node:worker_threads'
import type { CleanUpName, CleanUpStep } from './clean-ups.js'

export type CleanUpRequest = { name: CleanUpName; chat?: string | undefined } | 'close'
export type CleanUpAnswer = CleanUpStep | { error: string }

/**
 * The thread a clean-up works in, one step at a time. It starts with the first one. Without it
 * (a database in memory, or a thread that did not start) `step` answers undefined, and the
 * caller does the step itself.
 */
export class CleanUpThread {
  #location: string
  #worker: Worker | undefined
  #ended: boolean
  #answered: ((answer: CleanUpAnswer | undefined) => void) | undefined

  constructor(location: string) {
    this.#location = location
    this.#ended = location === ':memory:'
  }

  async step(name: CleanUpName, chat?: string): Promise<CleanUpStep | undefined> {
    if (this.#ended) return undefined
    const answer = await new Promise<CleanUpAnswer | undefined>((resolve) => {
      this.#answered = resolve
      try {
        this.#worker ??= this.#start()
        this.#worker.postMessage({ name, chat } satisfies CleanUpRequest)
      } catch {
        this.#ended = true
        resolve(undefined)
      }
    })
    if (answer && 'error' in answer) throw new Error(answer.error)
    return answer
  }

  /** The thread has the database open: it is gone before the clean-up counts as done. */
  async stop(): Promise<void> {
    const worker = this.#worker
    this.#ended = true
    if (!worker) return
    await new Promise<void>((resolve) => {
      worker.once('exit', () => resolve())
      worker.postMessage('close' satisfies CleanUpRequest)
    })
  }

  #start(): Worker {
    const sourceExtension = import.meta.url.endsWith('.ts') ? 'ts' : 'js'
    const worker = new Worker(new URL(`./clean-up-worker.${sourceExtension}`, import.meta.url), {
      workerData: this.#location,
      name: 'harness-clean-up',
      execArgv: process.execArgv.filter((argument) => !argument.startsWith('--input-type')),
    })
    const ended = () => {
      this.#worker = undefined
      this.#ended = true
      this.#answered?.(undefined)
    }
    worker.on('message', (answer: CleanUpAnswer) => this.#answered?.(answer))
    worker.on('error', ended)
    worker.on('exit', ended)
    return worker
  }
}
