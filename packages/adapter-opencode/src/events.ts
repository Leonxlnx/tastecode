import {
  answeredLine,
  COMPACTING,
  compactedLine,
  notCompactedLine,
  type DomainEvent,
  type Item,
  type Usage,
} from '@harness/contracts'
import { JsonRpcValueSchema, type JsonRpcValue } from '@harness/proc'
import type { AssistantMessage, Event, Part, ToolPart } from '@opencode-ai/sdk'
import { z } from 'zod'

/** OpenCode 2.0's `/api/event` stream. Its generated SDK is still changing,
 *  so this adapter follows the captured wire shape instead of importing a
 *  prerelease type that can drift independently of the installed binary. */
export const OpenCodeDataSchema = z.record(z.string(), JsonRpcValueSchema)
export const OpenCodeV2EventSchema = z.object({
  id: z.string().optional(),
  created: z.number().optional(),
  type: z.string(),
  data: OpenCodeDataSchema,
  /** The folder it happened in; only a form without a session is found through it. */
  location: z.object({ directory: z.string() }).optional().catch(undefined),
})
export type OpenCodeV2Event = z.infer<typeof OpenCodeV2EventSchema>

export type OpenCodeLegacyLifecycleEvent =
  | {
      type: 'session.status'
      properties: {
        sessionID: string
        status: {
          type: string
          attempt?: number | undefined
          message?: string | undefined
          next?: number | undefined
        }
      }
    }
  | { type: 'session.idle'; properties: { sessionID: string } }

/**
 * v1 stream events newer than the SDK this adapter builds against, captured
 * from opencode 1.18.31: a part's text arrives as deltas, and a permission is
 * asked by the tool's permission name with the patterns it covers.
 */
export type OpenCodeV1NewerEvent =
  | {
      type: 'message.part.delta'
      properties: {
        sessionID: string
        messageID: string
        partID: string
        field: string
        delta: string
      }
    }
  | { type: 'permission.asked'; properties: Record<string, JsonRpcValue> }
  | {
      type: 'question.asked' | 'question.replied' | 'question.rejected'
      properties: Record<string, JsonRpcValue>
    }

export type OpenCodeWireEvent =
  Event | OpenCodeV2Event | OpenCodeLegacyLifecycleEvent | OpenCodeV1NewerEvent

export class OpenCodeEventMapper {
  readonly #turnId: string
  readonly #model: string | undefined
  readonly #open = new Map<string, Item>()
  readonly #text = new Map<string, string>()
  readonly #completed = new Set<string>()
  readonly #v2Tools = new Map<string, { name: string; input?: Record<string, JsonRpcValue> }>()
  /** The user's own messages: their parts repeat the prompt and are no answer. */
  readonly #userMessages = new Set<string>()
  /** The model of each answer, for the step that reports its usage without one. */
  readonly #messageModels = new Map<string, string>()
  /** Answers whose usage is already reported. */
  readonly #usageReported = new Set<string>()
  /** An open retry notice while OpenCode waits out a rate limit or transient failure. */
  #retry: { item: Item; was: string; attempt: number } | undefined
  #retries = 0
  /** Replies that are the summary of a compaction, and the line of each. */
  readonly #summaries = new Map<string, Item>()

  constructor(turnId: string, model?: string) {
    this.#turnId = turnId
    this.#model = model
  }

  translate(event: OpenCodeWireEvent): DomainEvent[] {
    if ('data' in event) return this.#v2(event)
    if (event.type === 'session.idle') return []
    if (event.type === 'session.status') {
      if (event.properties.status.type === 'retry') {
        return this.#onRetry(
          number(event.properties.status.attempt),
          string(event.properties.status.message),
          number(event.properties.status.next),
        )
      }
      return []
    }
    if (event.type === 'permission.asked' || event.type.startsWith('question.')) return []
    if (event.type === 'message.part.delta') {
      return this.#goesOn(this.#partDelta(event.properties))
    }
    if (event.type === 'message.part.updated') {
      const { part } = event.properties
      if (this.#userMessages.has(part.messageID)) return []
      // The summary is what OpenCode goes on with, not an answer.
      const summary = this.#summaries.has(part.messageID)
      if (summary && part.type !== 'step-finish') return []
      const events = this.#part(part, event.properties.delta)
      return summary ? events : this.#goesOn(events)
    }
    if (event.type === 'message.updated') {
      const info = event.properties.info
      if (info.role === 'user') {
        this.#userMessages.add(info.id)
        return []
      }
      if (info.role === 'assistant') {
        const model = `${info.providerID}/${info.modelID}`
        this.#messageModels.set(info.id, model)
        const compaction = info.summary === true ? this.#compaction(info) : []
        // opencode 1.18.31 sends a finished answer twice, after the `step-finish` part
        // that already carried its counts. Every report is added to the chat's total,
        // so one answer is reported once.
        if (info.time.completed && !this.#usageReported.has(info.id)) {
          this.#usageReported.add(info.id)
          return [...compaction, usage(info.tokens, info.cost, model)]
        }
        return compaction
      }
    }
    if (event.type === 'session.diff') {
      return event.properties.diff.map((diff, index) => ({
        type: 'item.completed',
        item: {
          id: `${this.#turnId}-diff-${index}`,
          turnId: this.#turnId,
          type: 'file_change',
          status: 'completed',
          path: diff.file,
          linesAdded: diff.additions,
          linesRemoved: diff.deletions,
          createdAt: Date.now(),
        },
      }))
    }
    return []
  }

  #v2(event: OpenCodeV2Event): DomainEvent[] {
    const data = event.data
    if (event.type === 'session.retry.scheduled') {
      const reason =
        string(data.message) || string(data.reason) || string(record(data.error).message)
      const attempt = number(data.attempt)
      const nextMs =
        number(data.next) ||
        number(data.retryAt) ||
        (number(data.delayMs) > 0 ? Date.now() + number(data.delayMs) : 0)
      return this.#onRetry(attempt, reason, nextMs)
    }
    const resumed = (events: DomainEvent[]) =>
      events.length ? [...this.#clearRetryNotice('completed'), ...events] : []
    if (event.type === 'session.text.started')
      return resumed(this.#v2Stream(data, 'message', 'started'))
    if (event.type === 'session.text.delta')
      return resumed(this.#v2Stream(data, 'message', 'delta'))
    if (event.type === 'session.text.ended')
      return resumed(this.#v2Stream(data, 'message', 'ended'))
    if (event.type === 'session.reasoning.started')
      return resumed(this.#v2Stream(data, 'reasoning', 'started'))
    if (event.type === 'session.reasoning.delta')
      return resumed(this.#v2Stream(data, 'reasoning', 'delta'))
    if (event.type === 'session.reasoning.ended')
      return resumed(this.#v2Stream(data, 'reasoning', 'ended'))
    if (event.type === 'session.tool.input.started') {
      const id = string(data.id)
      if (id) this.#v2Tools.set(id, { name: string(data.name) || 'tool' })
      return []
    }
    if (event.type === 'session.tool.called') return resumed(this.#v2Tool(data, 'started'))
    if (event.type === 'session.tool.success') return resumed(this.#v2Tool(data, 'completed'))
    if (event.type === 'session.tool.failed') return resumed(this.#v2Tool(data, 'failed'))
    // v2 emits both `session.step.ended` and a cumulative
    // `session.usage.updated` for the same step. The latter is the stable
    // value; mapping both would publish every usage update twice. It carries
    // the session's totals so far, so it is marked cumulative: the server adds
    // only what grew since the last one, where adding each would count every
    // earlier step again.
    if (event.type === 'session.usage.updated') return [v2Usage(data, this.#model)]
    return []
  }

  #v2Stream(
    data: Record<string, JsonRpcValue>,
    type: 'message' | 'reasoning',
    phase: 'started' | 'delta' | 'ended',
  ): DomainEvent[] {
    const messageId = string(data.assistantMessageID) || 'assistant'
    const ordinal = number(data['ordinal'])
    const id = `${this.#turnId}-${messageId}-${type}-${ordinal}`
    const events: DomainEvent[] = []
    if (!this.#open.has(id)) {
      const item: Item = {
        id,
        turnId: this.#turnId,
        type,
        ...(type === 'message' ? { role: 'assistant' as const } : {}),
        status: 'started',
        text: '',
        createdAt: Date.now(),
      }
      this.#open.set(id, item)
      this.#text.set(id, '')
      events.push({ type: 'item.started', item })
    }
    const previous = this.#text.get(id) ?? ''
    const value =
      phase === 'delta' ? string(data.delta) : phase === 'ended' ? string(data.text) : ''
    const delta =
      phase === 'delta'
        ? value
        : value && value.startsWith(previous)
          ? value.slice(previous.length)
          : ''
    if (delta) {
      this.#text.set(id, phase === 'delta' ? previous + delta : value)
      events.push({ type: 'item.delta', turnId: this.#turnId, itemId: id, textDelta: delta })
    }
    if (phase === 'ended' && !this.#completed.has(id)) {
      if (value && !this.#text.get(id)) this.#text.set(id, value)
      this.#completed.add(id)
      events.push({
        type: 'item.completed',
        item: { ...this.#open.get(id)!, status: 'completed', text: this.#text.get(id) ?? value },
      })
    }
    return events
  }

  #v2Tool(
    data: Record<string, JsonRpcValue>,
    status: 'started' | 'completed' | 'failed',
  ): DomainEvent[] {
    const callId = string(data.id)
    if (!callId) return []
    const known = this.#v2Tools.get(callId) ?? { name: 'tool' }
    if (status === 'started') {
      const input = record(data.input)
      this.#v2Tools.set(callId, { ...known, input })
    }
    const current = this.#v2Tools.get(callId) ?? known
    const kind = toolKind(current.name)
    const input = current.input ?? {}
    const command = string(input.command) || string(input.cmd) || current.name
    const path = string(input.filePath) || string(input.path)
    const id = `${this.#turnId}-${callId}`
    const item: Item = {
      id,
      turnId: this.#turnId,
      type: kind,
      status: 'started',
      ...(kind === 'command' ? { command } : {}),
      ...(kind === 'file_change' && path ? { path } : {}),
      ...(kind === 'tool_call' ? { text: callText(current.name, input) } : {}),
      createdAt: Date.now(),
    }
    const events: DomainEvent[] = []
    if (!this.#open.has(id)) {
      this.#open.set(id, item)
      events.push({ type: 'item.started', item })
    }
    if (status !== 'started' && !this.#completed.has(id)) {
      this.#completed.add(id)
      const error = string(record(data.error).message)
      const output =
        kind === 'command'
          ? [contentText(data.content), error].filter(Boolean).join('\n')
          : contentText(data.content) || error
      events.push({
        type: 'item.completed',
        item: {
          ...item,
          status,
          ...(kind === 'command' && output ? { text: output } : {}),
          ...(kind === 'tool_call' ? { text: callText(current.name, input, output) } : {}),
          ...(kind === 'command' ? exitCode(data.metadata) : {}),
        },
      })
    }
    return events
  }

  finish(
    status: 'completed' | 'failed' = 'completed',
    retryStatus: 'completed' | 'failed' = status,
  ): DomainEvent[] {
    const events: DomainEvent[] = [
      ...this.#clearRetryNotice(retryStatus),
      ...this.#leaveCompactions(),
      ...[...this.#open.values()]
        .filter((item) => !this.#completed.has(item.id))
        .map((item) => ({
          type: 'item.completed' as const,
          item: { ...item, status, text: this.#text.get(item.id) ?? item.text },
        })),
    ]
    for (const event of events) {
      if (event.type === 'item.completed') this.#completed.add(event.item.id)
    }
    return events
  }

  /** The answer goes on: what it waited for is over. */
  #goesOn(events: DomainEvent[]): DomainEvent[] {
    if (events.length === 0) return events
    return [...this.#leaveCompactions(), ...this.#clearRetryNotice('completed'), ...events]
  }

  /** Those still under way leave no line. OpenCode can say later how one went. */
  #leaveCompactions(): DomainEvent[] {
    return [...this.#summaries].flatMap(([id, open]): DomainEvent[] => {
      if (open.status !== 'started') return []
      const item: Item = { ...open, status: 'failed' }
      this.#summaries.set(id, item)
      return [{ type: 'item.completed', item }]
    })
  }

  /**
   * OpenCode compacts a chat by having a reply written that sums it up: opencode 1.18 marks it
   * `summary` from its first event on. One too large to sum up is closed first and gets its
   * error after that.
   */
  #compaction(info: AssistantMessage): DomainEvent[] {
    const known = this.#summaries.get(info.id)
    const item: Item = known ?? {
      id: `${this.#turnId}-${info.id}-compaction`,
      turnId: this.#turnId,
      type: 'notice',
      status: 'started',
      text: COMPACTING,
      createdAt: info.time.created,
    }
    const events: DomainEvent[] = known ? [] : [{ type: 'item.started', item }]
    this.#summaries.set(info.id, item)
    if (!info.error && !info.time.completed) return events
    const why = string(record(info.error?.data).message).split('\n', 1)[0]
    const over: Item = {
      ...item,
      status: info.error?.name === 'MessageAbortedError' ? 'failed' : 'completed',
      text: info.error ? notCompactedLine(why) : compactedLine(),
    }
    // It is sent once more as it is, too.
    if (over.status === item.status && over.text === item.text) return events
    this.#summaries.set(info.id, over)
    return [
      ...events,
      ...this.#clearRetryNotice(info.error ? 'failed' : 'completed'),
      { type: 'item.completed', item: over },
    ]
  }

  #onRetry(attempt: number, reason: string, nextMs: number): DomainEvent[] {
    const open = this.#retry?.item
    if (!open) this.#retries += 1
    const item: Item = {
      id: open?.id ?? `${this.#turnId}-retry${this.#retries > 1 ? `-${this.#retries}` : ''}`,
      turnId: this.#turnId,
      type: 'notice',
      status: 'started',
      text: formatRetryNotice(reason, attempt, nextMs),
      createdAt: open?.createdAt ?? Date.now(),
    }
    const was = reason.trim().replace(/\.$/u, '') || 'OpenCode got no answer'
    this.#retry = { item, was, attempt: Math.max(1, Math.floor(attempt)) }
    return [{ type: 'item.started', item }]
  }

  #clearRetryNotice(status: 'completed' | 'failed'): DomainEvent[] {
    const retry = this.#retry
    if (!retry) return []
    this.#retry = undefined
    const item: Item =
      status === 'completed'
        ? { ...retry.item, status, text: answeredLine(retry.was, retry.attempt) }
        : { ...retry.item, status }
    return [{ type: 'item.completed', item }]
  }

  /** A delta of a text or reasoning part the stream has already opened. */
  #partDelta(delta: {
    messageID: string
    partID: string
    field: string
    delta: string
  }): DomainEvent[] {
    if (delta.field !== 'text' || !delta.delta || this.#userMessages.has(delta.messageID)) return []
    const id = `${this.#turnId}-${delta.partID}`
    // A part not seen yet says what it is when it arrives, with its whole text.
    if (!this.#open.has(id) || this.#completed.has(id)) return []
    this.#text.set(id, (this.#text.get(id) ?? '') + delta.delta)
    return [{ type: 'item.delta', turnId: this.#turnId, itemId: id, textDelta: delta.delta }]
  }

  #part(part: Part, delta?: string): DomainEvent[] {
    if (part.type === 'text' || part.type === 'reasoning') {
      const id = `${this.#turnId}-${part.id}`
      const events: DomainEvent[] = []
      if (!this.#open.has(id)) {
        const item: Item = {
          id,
          turnId: this.#turnId,
          type: part.type === 'text' ? 'message' : 'reasoning',
          ...(part.type === 'text' ? { role: 'assistant' as const } : {}),
          status: 'started',
          text: '',
          createdAt: part.time?.start ?? Date.now(),
        }
        this.#open.set(id, item)
        this.#text.set(id, '')
        events.push({ type: 'item.started', item })
      }
      const previous = this.#text.get(id) ?? ''
      const next =
        delta ?? (part.text.startsWith(previous) ? part.text.slice(previous.length) : part.text)
      if (next) {
        this.#text.set(id, delta ? previous + delta : part.text)
        events.push({ type: 'item.delta', turnId: this.#turnId, itemId: id, textDelta: next })
      }
      if (part.time?.end && !this.#completed.has(id)) {
        this.#completed.add(id)
        events.push({
          type: 'item.completed',
          item: { ...this.#open.get(id)!, status: 'completed', text: this.#text.get(id) },
        })
      }
      return events
    }
    if (part.type === 'tool') return this.#tool(part)
    if (part.type === 'step-finish') {
      // The finished answer can arrive before its step, and a part can be sent again.
      if (this.#usageReported.has(part.messageID)) return []
      this.#usageReported.add(part.messageID)
      return [usage(part.tokens, part.cost, this.#messageModels.get(part.messageID))]
    }
    return []
  }

  #tool(part: ToolPart): DomainEvent[] {
    const id = `${this.#turnId}-${part.id}`
    const state = part.state
    const kind = toolKind(part.tool)
    const input = state.input
    const named = string(input.command) || string(input.cmd) || stateTitle(state)
    const command = named || part.tool
    const path = string(input.filePath) || string(input.path)
    const item: Item = {
      id,
      turnId: this.#turnId,
      type: kind,
      status: 'started',
      ...(kind === 'command' ? { command } : {}),
      ...(kind === 'file_change' && path ? { path } : {}),
      ...(kind === 'tool_call' ? { text: callText(part.tool, input) } : {}),
      createdAt: 'time' in state ? state.time.start : Date.now(),
    }
    const events: DomainEvent[] = []
    const opened = this.#open.get(id)
    // A call is announced before its input is written, so its row is told again once it is
    // known what runs: a request to approve the command finds its row by those words.
    const nowKnown =
      opened !== undefined &&
      ((kind === 'command' && named !== '' && opened.command === part.tool) ||
        (kind === 'file_change' && path !== '' && !opened.path) ||
        (kind === 'tool_call' && opened.text === part.tool && item.text !== part.tool)) &&
      state.status === 'running'
    if (!opened || nowKnown) {
      const started = opened ? { ...item, createdAt: opened.createdAt } : item
      this.#open.set(id, started)
      events.push({ type: 'item.started', item: started })
    }
    if ((state.status === 'completed' || state.status === 'error') && !this.#completed.has(id)) {
      this.#completed.add(id)
      events.push({
        type: 'item.completed',
        item: {
          ...item,
          status: state.status === 'error' ? 'failed' : 'completed',
          ...(kind === 'tool_call'
            ? {
                text: callText(
                  part.tool,
                  input,
                  state.status === 'error' ? state.error : state.output,
                ),
              }
            : {}),
          ...(kind === 'command' ? commandResult(state) : {}),
          ...('time' in state && state.time.end
            ? {
                durationMs: state.time.end - state.time.start,
              }
            : {}),
        },
      })
    }
    return events
  }
}

function usage(
  tokens: {
    input: number
    output: number
    reasoning: number
    cache: { read: number; write: number }
  },
  cost: number,
  model?: string,
): DomainEvent {
  const output = tokens.output + tokens.reasoning
  const value: Usage = {
    ...(model ? { model } : {}),
    inputTokens: tokens.input,
    cachedInputTokens: tokens.cache.read,
    outputTokens: output,
    reasoningTokens: tokens.reasoning,
    totalTokens: tokens.input + tokens.cache.read + tokens.cache.write + output,
    costUsd: cost,
    inputIncludesCached: false,
  }
  return { type: 'usage.updated', usage: value }
}

function v2Usage(data: Record<string, JsonRpcValue>, model?: string): DomainEvent {
  const tokens = record(data['tokens'])
  const cache = record(tokens['cache'])
  const input = number(tokens['input'])
  const output = number(tokens['output'])
  const reasoning = number(tokens['reasoning'])
  const normalizedOutput = output + reasoning
  return {
    type: 'usage.updated',
    usage: {
      ...(model ? { model } : {}),
      inputTokens: input,
      cachedInputTokens: number(cache['read']),
      outputTokens: normalizedOutput,
      reasoningTokens: reasoning,
      totalTokens: input + number(cache['read']) + number(cache['write']) + normalizedOutput,
      ...(typeof data['cost'] === 'number' ? { costUsd: number(data['cost']) } : {}),
      inputIncludesCached: false,
      cumulative: true,
    },
  }
}

export function toolKind(name: string): Item['type'] {
  if (/^(bash|shell|command)$/i.test(name)) return 'command'
  if (/^(edit|write|patch|multiedit)$/i.test(name)) return 'file_change'
  return 'tool_call'
}

/** A call's row, as every adapter writes one and history.ts reads it back: name, input, answer. */
export function callText(name: string, input: Record<string, unknown>, answer = ''): string {
  const asked = Object.keys(input).length > 0 ? JSON.stringify(input) : ''
  return [name, asked, answer].filter(Boolean).join('\n')
}

/** What a finished command printed and how it ended. */
function commandResult(
  state: Extract<ToolPart['state'], { status: 'completed' | 'error' }>,
): Pick<Item, 'text' | 'exitCode'> {
  // One that was cut off keeps what it had printed beside the reason.
  const text =
    state.status === 'completed'
      ? state.output
      : [string(record(state.metadata).output), state.error].filter(Boolean).join('\n')
  return { ...(text ? { text } : {}), ...exitCode(state.metadata) }
}

/** The exit code OpenCode puts beside what a command printed, in both of its versions. */
export function exitCode(metadata: unknown): Pick<Item, 'exitCode'> {
  const code = z.number().int().safeParse(record(metadata).exit)
  return code.success ? { exitCode: code.data } : {}
}

/** Human-readable retry notice with reason, wait time, and attempt number. */
export function formatRetryNotice(
  reason: string,
  attempt: number,
  nextMs: number,
  now = Date.now(),
): string {
  const headline = reason.trim() || 'OpenCode is retrying the request'
  const waitMs = nextMs > now ? nextMs - now : 0
  const wait = waitMs > 0 ? ` in ${formatWait(waitMs)}` : ''
  const tries = attempt > 0 ? ` (attempt ${Math.floor(attempt)})` : ''
  return `${headline} — retrying${wait}${tries}`
}

function formatWait(ms: number): string {
  const totalSeconds = Math.max(1, Math.round(ms / 1000))
  if (totalSeconds < 60) return `${totalSeconds}s`
  const totalMinutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (totalMinutes < 60) return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
}

function stateTitle(state: ToolPart['state']): string {
  return 'title' in state ? (state.title ?? '') : ''
}

// Built once: a v2 text delta reads three fields, and building a schema for each read cost
// more than the rest of the event's handling together.
const StringSchema = z.string()
const NumberSchema = z.number()
const ContentSchema = z.array(OpenCodeDataSchema)

function string(value: unknown): string {
  const parsed = StringSchema.safeParse(value)
  return parsed.success ? parsed.data : ''
}

function number(value: unknown): number {
  const parsed = NumberSchema.safeParse(value)
  return parsed.success && Number.isFinite(parsed.data) ? parsed.data : 0
}

function record(value: unknown): Record<string, JsonRpcValue> {
  const parsed = OpenCodeDataSchema.safeParse(value)
  return parsed.success ? parsed.data : {}
}

function contentText(value: unknown): string {
  const parsed = ContentSchema.safeParse(value)
  if (!parsed.success) return ''
  return parsed.data
    .map((entry) => {
      const item = record(entry)
      return string(item.text) || string(item.output)
    })
    .filter(Boolean)
    .join('\n')
}
