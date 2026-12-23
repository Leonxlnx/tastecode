import type { Pause } from './clean-up-steps.js'
import type { LoopGuard } from './loop-guard.js'

/** Between two steps of a clean-up, which hold the server for a few milliseconds each. */
const STEP_PAUSE_MS = 50
/** How long a quit waits for the job under way to notice. */
const CLOSE_WAIT_MS = 1_000

type StartJob = { name: string; run: (pause: Pause) => unknown }

/**
 * What a start leaves until the window shows its chats: looking for agents, reading their saved
 * chats, and the clean-ups of old rows. One job runs after the other, so none competes with
 * another, or with the window, for the disk. Before, all began at once: with 4.7 GB of history on
 * a busy computer, requests waited up to 16 s for minutes.
 */
export class StartWork {
  #jobs: StartJob[] = []
  #running: Promise<void> | undefined
  #closed = false
  #interrupt: () => void = () => {}

  constructor(
    private readonly options: {
      /** Resolves while nothing streams. */
      quiet: () => Promise<void>
      failed: (name: string, error: unknown) => void
      guard: LoopGuard
      pauseMs?: number
    },
  ) {}

  /** A job works in short steps and awaits `pause` between two of them. */
  add(name: string, run: StartJob['run']): void {
    this.#jobs.push({ name, run })
  }

  /** Begins with what was added. Further calls change nothing. */
  start(): void {
    this.#running ??= this.#run()
  }

  /** No further job starts, and the one under way ends at its next pause. */
  async close(): Promise<void> {
    this.#closed = true
    this.#interrupt()
    let timer: ReturnType<typeof setTimeout> | undefined
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_WAIT_MS)
    })
    await Promise.race([this.#running, waited])
    clearTimeout(timer)
  }

  async #run(): Promise<void> {
    for (const { name, run } of this.#jobs) {
      try {
        await this.#pause()
        await this.options.guard.watch(name, async () => run(this.#pause))
      } catch (error) {
        if (this.#closed) return
        this.options.failed(name, error)
      }
    }
  }

  /** Rejects once the app closes, which ends the job at a point it can go on from next time. */
  #pause: Pause = () =>
    new Promise((resolve, reject) => {
      this.#interrupt = () => reject(new Error('The app is closing.'))
      if (this.#closed) return this.#interrupt()
      setTimeout(
        () => void this.options.quiet().then(resolve),
        this.options.pauseMs ?? STEP_PAUSE_MS,
      ).unref()
    })
}
