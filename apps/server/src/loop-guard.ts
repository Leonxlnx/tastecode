/** How often the guard looks at the clock while background work runs. */
const BEAT_MS = 50
/** From here on a pause is one a person notices. */
const LIMIT_MS = 250

/**
 * Names the background work that kept the server from answering. The server answers every request
 * on the thread its background work runs on, so one long step of that work makes the whole app
 * wait, and nothing said which. Costs one timer, and only while background work runs.
 */
export class LoopGuard {
  /** What runs, and how many times over. */
  #running = new Map<string, number>()
  /** The longest pause reported for each set of names: only a longer one is reported again. */
  #reported = new Map<string, number>()
  #timer: ReturnType<typeof setInterval> | undefined
  #beatAt = 0
  #cpu = process.cpuUsage()

  constructor(private readonly log: (line: string) => void) {}

  /** Runs background work under a short name for the log. The name never holds a person's data. */
  async watch<Result>(name: string, work: () => Result | Promise<Result>): Promise<Result> {
    this.#beat()
    this.#running.set(name, (this.#running.get(name) ?? 0) + 1)
    this.#timer ??= setInterval(() => this.#beat(), BEAT_MS).unref()
    try {
      return await work()
    } finally {
      this.#beat()
      const times = this.#running.get(name)! - 1
      if (times > 0) this.#running.set(name, times)
      else this.#running.delete(name)
      if (this.#running.size === 0) {
        clearInterval(this.#timer)
        this.#timer = undefined
      }
    }
  }

  /** The names of the work under way. */
  running(): string[] {
    return [...this.#running.keys()]
  }

  #beat(): void {
    const now = performance.now()
    const held = now - this.#beatAt - BEAT_MS
    const { user, system } = process.cpuUsage(this.#cpu)
    this.#beatAt = now
    this.#cpu = process.cpuUsage()
    if (this.#running.size === 0 || held < LIMIT_MS) return
    const names = [...this.#running.keys()].join(', ')
    if (held <= (this.#reported.get(names) ?? 0)) return
    this.#reported.set(names, held)
    const work = Math.round((user + system) / 1_000)
    // Far less work than time says that it waited, for the disk or for its turn on the processor.
    this.log(`[server] no answers for ${Math.round(held)} ms (${work} ms of work) while: ${names}`)
  }
}
