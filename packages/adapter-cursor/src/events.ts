import type { DomainEvent, Item } from '@harness/contracts'
import { JsonRpcValueSchema, type JsonRpcValue } from '@harness/proc'
import { z } from 'zod'

const JsonObjectSchema = z.record(z.string(), JsonRpcValueSchema)

export const CursorEventSchema = z.object({
  type: z.string().optional(),
  subtype: z.string().optional(),
  session_id: z.string().optional(),
  duration_ms: z.number().optional(),
  aborted_count: z.number().optional(),
  timeout_ms: z.number().optional(),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  call_id: z.string().optional(),
  message: z
    .object({
      content: z
        .array(z.object({ type: z.string().optional(), text: z.string().optional() }))
        .optional(),
    })
    .optional(),
  /**
   * cursor-agent's `ToolCall` message as protobuf JSON: the tool as its one
   * `<kind>ToolCall` entry. From 2026.10.22 it is serialized with default
   * values, so the entry comes with `hookAdditionalContexts` (an array),
   * `toolCallId` and the int64 `startedAtMs`/`completedAtMs` as strings
   * (read from its bundle; QA's turn logged exactly those keys). Validating
   * every key as a tool rejected the whole frame and dropped the tool call.
   */
  tool_call: JsonObjectSchema.optional(),
})

const ToolEntrySchema = z.object({
  args: JsonObjectSchema.optional(),
  result: JsonRpcValueSchema.optional(),
})

/** The tool entry of a `tool_call`, whatever else the CLI puts beside it. */
function toolEntry(
  call: Record<string, JsonRpcValue>,
): [string, z.infer<typeof ToolEntrySchema>] | undefined {
  for (const [name, value] of Object.entries(call)) {
    if (!name.endsWith('ToolCall')) continue
    const entry = ToolEntrySchema.safeParse(value)
    if (entry.success) return [name, entry.data]
  }
  return undefined
}

export type CursorEvent = z.infer<typeof CursorEventSchema>

export class CursorEventMapper {
  readonly #turnId: string
  /** The message the last `assistant` event opened, until something closes it. */
  #message: { id: string; text: string } | undefined
  #messageCount = 0
  readonly #tools = new Map<string, Item>()

  constructor(turnId: string) {
    this.#turnId = turnId
  }

  translate(event: CursorEvent): DomainEvent[] {
    if (event.type === 'assistant') return this.#assistant(event)
    if (event.type === 'tool_call') return this.#tool(event)
    if (event.type === 'result') return this.#result(event)
    return []
  }

  /** The process is gone. `message`: how the text it said last counts; a tool still open has failed. */
  finish(message: 'completed' | 'failed' = 'failed'): DomainEvent[] {
    const events = this.#closeMessage(message)
    for (const item of this.#tools.values()) {
      events.push({ type: 'item.completed', item: { ...item, status: 'failed' } })
    }
    this.#tools.clear()
    return events
  }

  /**
   * Without --stream-partial-output, cursor-agent buffers the model's text and
   * prints it as one `assistant` event before each tool call, retry,
   * interaction query and the `result`. Every event is a whole segment, so
   * each gets a message of its own and text around tool calls stays in order.
   */
  #assistant(event: CursorEvent): DomainEvent[] {
    const text = event.message?.content
      ?.filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('')
    if (!text) return []
    const events = this.#closeMessage('completed')
    this.#messageCount += 1
    // The first message keeps the id a single-message turn always had.
    const id =
      this.#messageCount === 1
        ? `${this.#turnId}-message`
        : `${this.#turnId}-message-${this.#messageCount}`
    this.#message = { id, text }
    events.push(
      {
        type: 'item.started',
        item: {
          id,
          turnId: this.#turnId,
          type: 'message',
          role: 'assistant',
          status: 'started',
          text: '',
          createdAt: Date.now(),
        },
      },
      { type: 'item.delta', turnId: this.#turnId, itemId: id, textDelta: text },
    )
    return events
  }

  #tool(event: CursorEvent): DomainEvent[] {
    if (!event.call_id || !event.tool_call) return []
    const [name, call] = toolEntry(event.tool_call) ?? []
    if (!name || !call) return []
    const id = `${this.#turnId}-${event.call_id}`
    // The text before a tool call is complete; later text is a new message.
    const events = this.#closeMessage('completed')
    if (event.subtype === 'started') {
      const item = toolItem(id, this.#turnId, name, call.args ?? {})
      this.#tools.set(id, item)
      events.push({ type: 'item.started', item })
    } else if (event.subtype === 'completed') {
      const item = this.#tools.get(id) ?? toolItem(id, this.#turnId, name, call.args ?? {})
      this.#tools.delete(id)
      events.push({ type: 'item.completed', item: { ...item, ...outcome(item, call.result) } })
    }
    return events
  }

  #closeMessage(status: 'completed' | 'failed', durationMs?: number): DomainEvent[] {
    const message = this.#message
    if (!message) return []
    this.#message = undefined
    return [
      {
        type: 'item.completed',
        item: {
          id: message.id,
          turnId: this.#turnId,
          type: 'message',
          role: 'assistant',
          status,
          text: message.text,
          createdAt: Date.now(),
          ...(durationMs === undefined ? {} : { durationMs }),
        },
      },
    ]
  }

  #result(event: CursorEvent): DomainEvent[] {
    const events = this.#closeMessage(event.is_error ? 'failed' : 'completed', event.duration_ms)
    for (const item of this.#tools.values()) {
      events.push({ type: 'item.completed', item: { ...item, status: 'failed' } })
    }
    this.#tools.clear()
    events.push({
      type: 'turn.completed',
      turnId: this.#turnId,
      status: event.is_error ? 'failed' : 'completed',
    })
    return events
  }
}

function toolItem(
  id: string,
  turnId: string,
  name: string,
  args: Record<string, JsonRpcValue>,
): Item {
  const base = { id, turnId, status: 'started' as const, createdAt: Date.now() }
  if (/shell|terminal|command/i.test(name)) {
    // Empty for the folder the shell stands in.
    const cwd = string(args['workingDirectory'])
    return {
      ...base,
      type: 'command',
      command: string(args['command']) || name,
      ...(cwd ? { cwd } : {}),
    }
  }
  if (/write|edit|delete|move/i.test(name)) {
    return {
      ...base,
      type: 'file_change',
      path: string(args['path']) || string(args['file_path']) || string(args['filePath']) || name,
    }
  }
  // Its input as a line after the name, as every adapter writes a call and history.ts reads one.
  const input = Object.keys(args).length > 0 ? `\n${JSON.stringify(args)}` : ''
  return { ...base, type: 'tool_call', text: `${name}${input}` }
}

/**
 * The outcomes of a call that failed, as the `*Result` messages in the bundle of cursor-agent
 * 2026.07.23 name them. Others beside `success`, like an MCP call's `approved`, are none.
 */
const FAILED_OUTCOMES = [
  'failure',
  'error',
  'rejected',
  'timeout',
  'spawnError',
  'permissionDenied',
  'readPermissionDenied',
  'writePermissionDenied',
  'fileNotFound',
  'notFound',
  'notFile',
  'fileBusy',
  'invalidFile',
  'noSpace',
  'toolNotFound',
  'serverNotFound',
]

/**
 * How a call ended and what it gave back. A result holds its one outcome under that outcome's
 * name, at times beside plain fields such as `isBackground`.
 */
function outcome(
  item: Item,
  value: JsonRpcValue | undefined,
): Pick<Item, 'status' | 'text' | 'exitCode' | 'background'> {
  const result = object(value)
  const failure = 'success' in result ? undefined : FAILED_OUTCOMES.find((name) => name in result)
  const given = object(result[failure ?? 'success'])
  const failed = failure !== undefined || given['isError'] === true
  const status = failed ? ('failed' as const) : ('completed' as const)
  const output = failed ? printed(given) || reason(given) : printed(given)
  if (item.type === 'command') {
    const code = z.number().int().safeParse(given['exitCode'])
    return {
      status,
      ...(output ? { text: output } : {}),
      ...(code.success ? { exitCode: code.data } : {}),
      ...(result['isBackground'] === true ? { background: true } : {}),
    }
  }
  // An edit's row shows the change itself; only why it failed is said in words.
  if (item.type === 'file_change') return { status, ...(failed && output ? { text: output } : {}) }
  return { status, ...(output ? { text: `${item.text ?? ''}\n${output}` } : {}) }
}

/** What a call printed or found: a command's output, a page, a file, an MCP answer. */
function printed(given: Record<string, JsonRpcValue>): string {
  const streams = [string(given['stdout']), string(given['stderr'])].filter(Boolean)
  const blocks = z.array(JsonObjectSchema).safeParse(given['content'])
  const files = z.array(z.string()).safeParse(given['files'])
  return (
    string(given['interleavedOutput']) ||
    streams.join(streams[0]?.endsWith('\n') ? '' : '\n') ||
    string(given['content']) ||
    string(given['markdown']) ||
    string(given['finalMessage']) ||
    (blocks.success
      ? blocks.data
          .map((block) => string(object(block['text'])['text']))
          .filter(Boolean)
          .join('\n')
      : '') ||
    (files.success ? files.data.join('\n') : '')
  )
}

function reason(given: Record<string, JsonRpcValue>): string {
  return (
    string(given['error']) ||
    string(given['errorMessage']) ||
    string(given['clientVisibleError']) ||
    string(given['reason'])
  )
}

function object(value: JsonRpcValue | undefined): Record<string, JsonRpcValue> {
  const parsed = JsonObjectSchema.safeParse(value)
  return parsed.success ? parsed.data : {}
}

function string(value: JsonRpcValue | undefined): string {
  const parsed = z.string().safeParse(value)
  return parsed.success ? parsed.data : ''
}
