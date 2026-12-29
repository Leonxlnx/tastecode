/**
 * Codex asks its service again after a lost connection or a refusal and says so with an `error`
 * notification that carries `willRetry`. The chat saw silence meanwhile and said the agent had
 * gone quiet. The tries of one wait are one `notice` item: started with the first, told again
 * with each, completed once the answer goes on. One the turn ended in is completed as failed:
 * the turn says itself how it ended.
 */
import { answeredLine, type DomainEvent, type Item } from '@harness/contracts'
import type { ErrorNotification } from './schemas.js'

/** What of a turn only comes once the service answers again. */
const ANSWERS = new Set([
  'item/started',
  'item/agentMessage/delta',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/textDelta',
])

export class CodexRetries {
  readonly #emit: (event: DomainEvent) => void
  /** By turn. */
  readonly #open = new Map<string, { item: Item; was: string; attempt: number }>()

  constructor(emit: (event: DomainEvent) => void) {
    this.#emit = emit
  }

  onError({ turnId, error }: ErrorNotification): void {
    const open = this.#open.get(turnId)
    // "Reconnecting... 2/5": which try it is, and of how many.
    const [, said, most] = /(\d+)\s*\/\s*(\d+)/u.exec(error.message) ?? []
    const attempt = said ? Number(said) : (open?.attempt ?? 0) + 1
    const overloaded = error.codexErrorInfo === 'serverOverloaded'
    const item: Item = {
      id: open?.item.id ?? `${turnId}-retry-${crypto.randomUUID()}`,
      turnId,
      type: 'notice',
      status: 'started',
      text: `${overloaded ? 'Codex is overloaded' : "Codex can't be reached"}. Trying again${most ? `, ${attempt} of ${most}` : ''}`,
      createdAt: open?.item.createdAt ?? Date.now(),
    }
    const was = overloaded ? 'Codex was overloaded' : 'Codex could not be reached'
    this.#open.set(turnId, { item, was, attempt })
    this.#emit({ type: 'item.started', item })
  }

  /** Asked of every notification of the chat, so it costs nothing while no try is open. */
  onNotification(method: string): void {
    if (this.#open.size === 0 || !ANSWERS.has(method)) return
    for (const { item, was, attempt } of this.#open.values())
      this.#emit({
        type: 'item.completed',
        item: { ...item, status: 'completed', text: answeredLine(was, attempt) },
      })
    this.#open.clear()
  }

  endTurn(turnId: string): void {
    const open = this.#open.get(turnId)
    if (!open) return
    this.#open.delete(turnId)
    this.#emit({ type: 'item.completed', item: { ...open.item, status: 'failed' } })
  }

  clear(): void {
    this.#open.clear()
  }
}
