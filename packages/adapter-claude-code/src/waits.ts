/**
 * What Claude Code does by itself in the middle of a turn while nothing of the answer arrives:
 * it compacts the conversation, or asks the API again after a refusal or a lost connection. A
 * minute of that reached the chat as silence, and the chat said the agent had gone quiet. Each
 * wait is one `notice` item: started when it begins, completed with how it went. One the turn
 * ended in is completed as failed: the turn says itself how it ended.
 *
 * A compaction can be tried again, or follow another at once. Its line is finished as soon as it
 * is known how it went, since a Stop can come next; what follows before Claude does something
 * else is told in that same line, and the item it ran under leaves none.
 *
 * The system messages are the Agent SDK's (`status`, `compact_boundary`, `api_retry`), as its
 * types declare them.
 */
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import {
  answeredLine,
  COMPACTING,
  compactedLine,
  joinedWaits,
  notCompactedLine,
  saysNotCompacted,
  type DomainEvent,
  type Item,
} from '@harness/contracts'

type SystemMessage = Extract<SDKMessage, { type: 'system' }>
type RetryMessage = Extract<SystemMessage, { subtype: 'api_retry' }>
type BoundaryMessage = Extract<SystemMessage, { subtype: 'compact_boundary' }>

/** The first try again waits half a second and usually gets through: it is told only when it
    waits this long, a second one always. */
const TELL_FROM_MS = 5_000

/** The line of the last compaction that is over. */
type Compacted = {
  item: Item
  said: string
  /** What Claude said of the last one alone. */
  last: string
  /** What the line said before this one, which it tells too. */
  before?: string | undefined
  /** Claude said only that it went well: the sizes follow in a message of their own. */
  unsized: boolean
  /** Claude went on since: what comes now is another one. */
  past: boolean
}

export class ClaudeWaits {
  readonly #emit: (event: DomainEvent) => void
  #count = 0
  /** The compaction under way. */
  #compacting: Item | undefined
  #compacted: Compacted | undefined
  #retrying: { item: Item; was: string; attempt: number } | undefined

  constructor(emit: (event: DomainEvent) => void) {
    this.#emit = emit
  }

  /** Takes in a system message of the turn under way; says whether it was about a wait. */
  onSystem(message: SystemMessage, turnId: string): boolean {
    if (message.subtype === 'status') {
      if (message.status === 'compacting') {
        // Claude says so again while it runs.
        this.#compacting ??= this.#start(turnId, COMPACTING)
        return true
      }
      // With none begun since, it is the one that is over: its boundary may have told already
      // that it went well.
      const over = this.#compacting ? undefined : this.#compacted
      if (message.compact_result === 'success' && (!over || saysNotCompacted(over.last)))
        this.#wentSo(compactedLine(), turnId, true)
      if (message.compact_result === 'failed') {
        const line = failedLine(message)
        if (!over || over.past || over.last !== line) this.#wentSo(line, turnId)
      }
      return message.compact_result !== undefined
    }
    if (message.subtype === 'compact_boundary') {
      if (this.#compacting || !this.#sized(message)) this.#wentSo(boundaryLine(message), turnId)
      return true
    }
    if (message.subtype === 'api_retry') {
      this.#retry(message, turnId)
      return true
    }
    return false
  }

  /** Whether a line of the turn says how a compaction went. */
  toldIn(turnId: string): boolean {
    return this.#compacted?.item.turnId === turnId
  }

  /**
   * The line of a compaction in a chat that rests, which has no turn to wait in: undefined while
   * there is nothing to say, or when the message belongs to the turn that just ended.
   */
  atRest(message: SystemMessage): string | undefined {
    if (message.subtype === 'status') {
      if (message.status === 'compacting') this.#compacted = undefined
      return message.compact_result === 'failed' ? failedLine(message) : undefined
    }
    if (message.subtype !== 'compact_boundary' || this.#sized(message)) return undefined
    return boundaryLine(message)
  }

  /** Claude's answer arrives: what it waited for is there. */
  answers(): void {
    this.#endCompacting()
    const retry = this.#retrying
    this.#retrying = undefined
    if (retry) this.#settle(retry.item, answeredLine(retry.was, retry.attempt))
  }

  /** The turn, or a run of it, is over. */
  end(): void {
    this.#endCompacting()
    if (this.#retrying) this.#settle(this.#retrying.item)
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

  /** One went so; an older Claude Code says nothing before that. */
  #wentSo(line: string, turnId: string, unsized = false): void {
    const ran = this.#compacting
    this.#compacting = undefined
    const last = this.#compacted
    const said = last && !last.past ? joinedWaits(last.said, line) : undefined
    if (last && said !== undefined) {
      if (ran) this.#settle(ran)
      this.#settle(last.item, said)
      this.#compacted = {
        item: last.item,
        said,
        last: line,
        before: last.said,
        unsized,
        past: false,
      }
      return
    }
    const item = ran ?? this.#start(turnId, COMPACTING)
    this.#settle(item, line)
    this.#compacted = { item, said: line, last: line, unsized, past: false }
  }

  /** The boundary of the last one, which was over before it came: says whether it was its. */
  #sized(message: BoundaryMessage): boolean {
    const last = this.#compacted
    if (!last?.unsized) return false
    last.unsized = false
    const line = boundaryLine(message)
    // It can come without sizes, and then says nothing new.
    if (line === last.last) return true
    last.last = line
    // From the first size to the last; with none before it, only the count is kept.
    const whole = joinedWaits(last.before, line)
    last.said = (whole === line ? undefined : whole) ?? joinedWaits(last.said, line) ?? last.said
    this.#settle(last.item, last.said)
    return true
  }

  /** Claude goes on, or the turn is over. */
  #endCompacting(): void {
    if (this.#compacting) this.#settle(this.#compacting)
    this.#compacting = undefined
    if (this.#compacted) this.#compacted.past = true
  }

  /** `said`: how it went; without it the wait led nowhere. */
  #settle(item: Item, said?: string): void {
    this.#emit({
      type: 'item.completed',
      item: said ? { ...item, status: 'completed', text: said } : { ...item, status: 'failed' },
    })
  }
}

function failedLine(message: Extract<SystemMessage, { subtype: 'status' }>): string {
  return notCompactedLine(message.compact_error?.trim().split('\n', 1)[0])
}

/** The line of a compaction that is over. */
function boundaryLine(message: BoundaryMessage): string {
  const { pre_tokens: from, post_tokens: to } = message.compact_metadata ?? {}
  return compactedLine(from && to && to < from ? { from: short(from), to: short(to) } : undefined)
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
