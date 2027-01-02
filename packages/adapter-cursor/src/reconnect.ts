/**
 * cursor-agent --print ends with exit code 1 when its stream to the service breaks off, however long
 * it has worked: "ConnectError: [unknown] Premature close" after an hour and a quarter (2 January
 * 2027), while other chats beside it went on. Its chat is saved, so the turn goes on in it with a new
 * process, after a wait that grows while nothing answers. The tries of one loss are one `notice`
 * item, as Codex's own are (adapter-codex/src/retries.ts).
 */
import { answeredLine, type DomainEvent, type Item } from '@harness/contracts'

/** What the CLI says when the line broke, not when the service refused (a limit, a sign-in). */
const LOST =
  /\bpremature close\b|socket hang up|\bE(?:CONN\w+|NOTFOUND|AI_AGAIN|TIMEDOUT|PIPE|NETDOWN|NETUNREACH|HOSTUNREACH)\b|\bNGHTTP2_|http\/2 stream|\bstream (?:was )?closed\b|fetch failed|network (?:error|socket)|\bconnection (?:was |is )?(?:lost|closed|reset|stalled|refused|timed out|error)\b|^\[(?:unavailable|deadline_exceeded)\]/i

export const connectionLost = (reason: string | undefined): boolean =>
  reason !== undefined && LOST.test(reason)

/** Before each try while nothing answers: a dropped stream is back at once, a router takes minutes. */
export const RECONNECT_WAITS_MS: readonly number[] = [
  2_000, 5_000, 15_000, 30_000, 60_000, 120_000, 300_000,
]
/** In one turn, however much it got done in between. */
const MOST = 20

/**
 * What the agent is told in place of the person's prompt once it has begun to work on that.
 * Never change it: Cursor's saved chats hold it, and history.ts knows by it that nobody typed it.
 */
export const RECONNECT_PROMPT =
  'The connection was lost while you were working, which started this message; the user wrote nothing new. What was running at that moment may not have finished, so check it before you rely on it. Continue where you left off.'

/** The reconnects of one turn. */
export class CursorReconnects {
  readonly #turnId: string
  readonly #emit: (event: DomainEvent) => void
  readonly #waits: readonly number[]
  #open: Item | undefined
  #tries = 0
  #all = 0
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    turnId: string,
    emit: (event: DomainEvent) => void,
    waits: readonly number[] = RECONNECT_WAITS_MS,
  ) {
    this.#turnId = turnId
    this.#emit = emit
    this.#waits = waits
  }

  /** Whether the turn may be tried once more. */
  get left(): boolean {
    return this.#tries < this.#waits.length && this.#all < MOST
  }

  /** Says so and runs `start` after the wait. */
  again(start: () => void): void {
    const wait = this.#waits[this.#tries] ?? 0
    this.#tries += 1
    this.#all += 1
    this.#open = {
      id: this.#open?.id ?? `${this.#turnId}-retry-${crypto.randomUUID()}`,
      turnId: this.#turnId,
      type: 'notice',
      status: 'started',
      text: `Grok Build can't be reached. Trying again, ${this.#tries} of ${this.#waits.length}`,
      createdAt: this.#open?.createdAt ?? Date.now(),
    }
    this.#emit({ type: 'item.started', item: this.#open })
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      start()
    }, wait)
  }

  /** The agent works again: asked of each of its frames, so it costs nothing while none is open. */
  answered(): void {
    if (!this.#open) return
    const text = answeredLine('Grok Build could not be reached', this.#tries)
    this.#emit({ type: 'item.completed', item: { ...this.#open, status: 'completed', text } })
    this.#open = undefined
    this.#tries = 0
  }

  /** The turn ends, or is stopped: nothing starts any more. `tell`: the chat is still there to hear. */
  end(tell = true): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    if (!this.#open) return
    if (tell) this.#emit({ type: 'item.completed', item: { ...this.#open, status: 'failed' } })
    this.#open = undefined
  }
}
