/**
 * What Claude Code does by itself in the middle of a turn while nothing of the answer arrives:
 * it compacts the conversation, or asks the API again after a refusal or a lost connection. A
 * minute of that reached the chat as silence, and the chat said the agent had gone quiet. Each
 * wait is one `notice` item: started when it begins, completed with how it went. One the turn
 * ended in is completed as failed: the turn says itself how it ended.
 *
 * The system messages are the Agent SDK's (`status`, `compact_boundary`, `api_retry`), as its
 * types declare them.
 */
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { DomainEvent, Item } from '@harness/contracts'

type SystemMessage = Extract<SDKMessage, { type: 'system' }>
type RetryMessage = Extract<SystemMessage, { subtype: 'api_retry' }>

/** The first try again waits half a second and usually gets through: it is told only when it
    waits this long, a second one always. */
const TELL_FROM_MS = 5_000

export const COMPACTING = 'Compacting the conversation'
const COMPACTED = 'Compacted the conversation'

export class ClaudeWaits {
  readonly #emit: (event: DomainEvent) => void
  #count = 0
  #compacting: Item | undefined
  /** Claude said the compaction went well; the sizes follow in a message of their own. */
  #compacted = false
  #retrying: { item: Item; was: string; attempt: number } | undefined

  constructor(emit: (event: DomainEvent) => void) {
    this.#emit = emit
  }

  /** Takes in a system message of the turn under way; says whether it was about a wait. */
  onSystem(message: SystemMessage, turnId: string): boolean {
    if (message.subtype === 'status') {
      if (message.status === 'compacting') {
        this.#compacted = false
        this.#compacting ??= this.#start(turnId, COMPACTING)
        return true
      }
      if (message.compact_result === 'success') this.#compacted = true
      if (message.compact_result === 'failed') {
        const why = message.compact_error?.trim().split('\n', 1)[0]
        const said = 'The conversation could not be compacted'
        this.#endCompacting(why ? `${said}: ${why}` : `${said}.`, turnId)
      }
      return message.compact_result !== undefined
    }
    if (message.subtype === 'compact_boundary') {
      const { pre_tokens: from, post_tokens: to } = message.compact_metadata ?? {}
      this.#endCompacting(
        from && to && to < from
          ? `${COMPACTED}: ${short(from)} tokens are now ${short(to)}`
          : COMPACTED,
        turnId,
      )
      return true
    }
    if (message.subtype === 'api_retry') {
      this.#retry(message, turnId)
      return true
    }
    return false
  }

  /** Claude's answer arrives: what it waited for is there. */
  answers(): void {
    if (this.#compacting) this.#settle(this.#compacting, this.#compacted ? COMPACTED : undefined)
    this.#compacting = undefined
    const retry = this.#retrying
    this.#retrying = undefined
    if (retry) this.#settle(retry.item, `${retry.was}. It answered on try ${retry.attempt}.`)
  }

  /** The turn, or a run of it, is over. */
  end(): void {
    if (this.#compacting) this.#settle(this.#compacting, this.#compacted ? COMPACTED : undefined)
    if (this.#retrying) this.#settle(this.#retrying.item)
    this.#compacting = undefined
    this.#retrying = undefined
  }

  #retry(message: RetryMessage, turnId: string): void {
    const { attempt, max_retries: most, retry_delay_ms: wait } = message
    if (!this.#retrying && !(attempt > 1) && !(wait >= TELL_FROM_MS)) return
    const { now, was } = why(message)
    const text = `${now}. Trying again${attempt <= most ? `, ${attempt} of ${most}` : ''}`
    const open = this.#retrying?.item
    if (open) this.#emit({ type: 'item.started', item: { ...open, text } })
    this.#retrying = { item: open ?? this.#start(turnId, text), was, attempt }
  }

  #start(turnId: string, text: string): Item {
    const item: Item = {
      id: `${turnId}-wait-${++this.#count}`,
      turnId,
      type: 'notice',
      status: 'started',
      text,
      createdAt: Date.now(),
    }
    this.#emit({ type: 'item.started', item })
    return item
  }

  /** The compaction ended; an older Claude Code only says so at its end. */
  #endCompacting(text: string, turnId: string): void {
    this.#settle(this.#compacting ?? this.#start(turnId, COMPACTING), text)
    this.#compacting = undefined
    this.#compacted = false
  }

  /** `said`: how it went; without it the wait led nowhere. */
  #settle(item: Item, said?: string): void {
    this.#emit({
      type: 'item.completed',
      item: said ? { ...item, status: 'completed', text: said } : { ...item, status: 'failed' },
    })
  }
}

/** Why Claude asks again, while it does and afterwards. */
type Why = { now: string; was: string }

function why(message: RetryMessage): Why {
  const status = message.error_status
  if (message.error === 'overloaded' || status === 529)
    return { now: 'Claude is overloaded', was: 'Claude was overloaded' }
  if (message.error === 'rate_limit' || status === 429)
    return { now: "Claude's rate limit was reached", was: "Claude's rate limit was reached" }
  if (status !== null && status >= 500)
    return { now: "Claude's servers have a problem", was: "Claude's servers had a problem" }
  if (status === null && !message.no_response)
    return { now: "Claude can't be reached", was: 'Claude could not be reached' }
  return { now: 'Claude did not answer', was: 'Claude did not answer' }
}

/** Tokens as the chat says them: 940, 21k, 1.2M. */
function short(tokens: number): string {
  if (tokens < 1_000) return String(tokens)
  if (tokens < 1_000_000) return `${Math.round(tokens / 1_000)}k`
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/u, '')}M`
}
