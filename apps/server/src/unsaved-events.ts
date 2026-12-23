import type { DomainEvent } from '@harness/contracts'
import { isStorageFailure } from './sqlite.js'

const RETRY_DELAY_MS = 1_000
/** How often a row is tried that the database refuses for another reason than its disk. */
const REFUSED_TRIES = 5

/** A row of a chat's log could not be written; `cause` says why. */
export class NotSavedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = 'NotSavedError'
  }
}

type UnsavedEventsOptions = {
  /** Writes one event and does what follows from it; throws NotSavedError before it did either. */
  write: (threadId: string, event: DomainEvent) => void
  onLog: (message: string) => void
}

type Waiting = { event?: DomainEvent; task?: () => void; tries: number }

/**
 * Events whose row could not be written, as on a full disk, by chat and in order. A chat's turn,
 * its window and the prompts waiting behind it all follow from its log, so none of them hears of
 * such an event before a later try has saved it, and what the chat does next waits behind it.
 */
export class UnsavedEvents {
  readonly #options: UnsavedEventsOptions
  readonly #waiting = new Map<string, Waiting[]>()
  #timer: ReturnType<typeof setTimeout> | undefined
  #closed = false

  constructor(options: UnsavedEventsOptions) {
    this.#options = options
  }

  write(threadId: string, event: DomainEvent): void {
    const last = this.#waiting.get(threadId)?.at(-1)
    // An agent streams on while nothing can be saved: one entry for a text, not one per piece.
    if (
      event.type === 'item.delta' &&
      last?.event?.type === 'item.delta' &&
      last.event.itemId === event.itemId &&
      last.event.turnId === event.turnId
    ) {
      last.event = { ...last.event, textDelta: last.event.textDelta + event.textDelta }
      return
    }
    this.#take(threadId, { event, tries: 0 })
  }

  /** Another write that belongs between a chat's events. */
  run(threadId: string, task: () => void): void {
    this.#take(threadId, { task, tries: 0 })
  }

  /** The chat is gone, and what it had to save with it. */
  discard(threadId: string): void {
    if (this.#waiting.delete(threadId) && this.#waiting.size === 0) this.#clearTimer()
  }

  /** The last try, before the database closes. */
  close(): void {
    this.#retry()
    this.#closed = true
    this.#waiting.clear()
    this.#clearTimer()
  }

  #take(threadId: string, item: Waiting): void {
    const waiting = this.#waiting.get(threadId)
    if (waiting) waiting.push(item)
    else this.#attempt(threadId, item)
  }

  #attempt(threadId: string, item: Waiting): void {
    try {
      if (item.event) this.#options.write(threadId, item.event)
      else item.task?.()
    } catch (error) {
      if (!(error instanceof NotSavedError)) {
        // The event itself is saved. An agent's session must not end because its disk is full.
        if (!isStorageFailure(error)) throw error
        this.#options.onLog(`Could not save what follows from an event: ${String(error)}`)
        return
      }
      item.tries += 1
      if (!isStorageFailure(error.cause) && item.tries >= REFUSED_TRIES) {
        this.#options.onLog(`An event of chat ${threadId} cannot be saved: ${error.message}`)
        return
      }
      if (item.tries === 1)
        this.#options.onLog(`Could not save an event of chat ${threadId} yet: ${error.message}`)
      const waiting = this.#waiting.get(threadId)
      if (waiting) waiting.push(item)
      else this.#waiting.set(threadId, [item])
      this.#schedule()
    }
  }

  #schedule(): void {
    if (this.#closed) return
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined
      this.#retry()
      if (this.#waiting.size > 0) this.#schedule()
    }, RETRY_DELAY_MS)
    this.#timer.unref?.()
  }

  #retry(): void {
    // A list of its own: a chat that fails again is put back.
    const chats = [...this.#waiting]
    for (const [threadId, waiting] of chats) {
      if (this.#waiting.get(threadId) !== waiting) continue
      // Off the list meanwhile, so that what an event sets off is written right behind it.
      this.#waiting.delete(threadId)
      let next = 0
      while (next < waiting.length && !this.#waiting.has(threadId)) {
        try {
          this.#attempt(threadId, waiting[next]!)
        } catch (error) {
          this.#options.onLog(`What follows from an event failed: ${String(error)}`)
        }
        next += 1
      }
      const failed = this.#waiting.get(threadId)
      if (failed && next < waiting.length)
        this.#waiting.set(threadId, [...failed, ...waiting.slice(next)])
    }
  }

  #clearTimer(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
  }
}
