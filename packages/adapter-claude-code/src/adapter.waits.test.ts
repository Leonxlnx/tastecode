import type {
  ModelInfo,
  SDKControlInitializeResponse,
  SDKMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { DomainEvent } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { ClaudeCodeAdapter } from './adapter.js'
import type { ClaudeQueryRuntime } from './sdk-runtime.js'

class FakeQuery implements ClaudeQueryRuntime {
  readonly #messages: SDKMessage[] = []
  readonly #waiters: Array<(value: IteratorResult<SDKMessage>) => void> = []
  closed = false
  emitMessage(message: SDKMessage): void {
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value: message, done: false })
    else this.#messages.push(message)
  }
  close(): void {
    this.closed = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true })
  }
  async interrupt() {
    return undefined
  }
  async setModel(): Promise<void> {}
  async setPermissionMode(): Promise<void> {}
  async supportedModels(): Promise<ModelInfo[]> {
    return []
  }
  async mcpServerStatus() {
    return []
  }
  async supportedCommands() {
    return []
  }
  async setMcpServers() {
    return { added: [], removed: [], errors: {} }
  }
  async initializationResult(): Promise<SDKControlInitializeResponse> {
    return {
      commands: [],
      agents: [],
      output_style: 'default',
      available_output_styles: [],
      models: [],
      account: {},
    }
  }
  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: () => {
        const message = this.#messages.shift()
        if (message) return Promise.resolve({ value: message, done: false })
        if (this.closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => this.#waiters.push(resolve))
      },
    }
  }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A turn under way; `say` hands Claude's next message in, `lines` are the notices so far. */
async function runningTurn() {
  const query = new FakeQuery()
  const adapter = new ClaudeCodeAdapter({ createQuery: () => query })
  const events: DomainEvent[] = []
  adapter.on('event', (event) => events.push(event))
  const thread = await adapter.startThread('/repo')
  await adapter.sendTurn(thread.id, 'Work')
  // SAFETY: the fields the adapter reads of each message, as the Agent SDK declares them.
  const say = async (message: object) => {
    query.emitMessage({
      uuid: crypto.randomUUID(),
      session_id: 'session-1',
      parent_tool_use_id: null,
      ...message,
    } as unknown as SDKMessage)
    await tick()
  }
  const notices = () =>
    events.flatMap((event) =>
      (event.type === 'item.started' || event.type === 'item.completed') &&
      event.item.type === 'notice'
        ? [event.item]
        : [],
    )
  const lines = () => notices().map((item) => `${item.status}: ${item.text}`)
  return { adapter, events, say, notices, lines }
}

const system = (subtype: string, rest: object) => ({ type: 'system', subtype, ...rest })
const retry = (attempt: number, over: object = {}) =>
  system('api_retry', {
    attempt,
    max_retries: 10,
    retry_delay_ms: 600,
    error_status: 529,
    error: 'overloaded',
    ...over,
  })
const answer = {
  type: 'stream_event',
  event: { type: 'message_start', message: { id: 'msg-1' } },
}
const result = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  duration_ms: 1,
  duration_api_ms: 1,
  num_turns: 1,
  stop_reason: null,
  total_cost_usd: 0,
  usage: { input_tokens: 1, output_tokens: 1 },
  modelUsage: { 'claude-opus-5': { contextWindow: 200_000 } },
  permission_denials: [],
}

describe('what Claude waits for in the middle of a turn', () => {
  it('says that it compacts the conversation, and how much came of it', async () => {
    const { adapter, events, say, notices, lines } = await runningTurn()
    await say(system('status', { status: 'compacting' }))
    // It is said again while it runs.
    await say(system('status', { status: 'compacting' }))
    expect(lines()).toEqual(['started: Compacting the conversation'])
    await say(system('status', { status: null, compact_result: 'success' }))
    await say(
      system('compact_boundary', {
        compact_metadata: { trigger: 'auto', pre_tokens: 168_300, post_tokens: 21_400 },
      }),
    )
    expect(lines().slice(1)).toEqual([
      'completed: Compacted the conversation: 168k tokens are now 21k',
    ])
    expect(new Set(notices().map((item) => item.id)).size).toBe(1)
    // The context reading at the turn's end is the one after it.
    await say(result)
    const usage = events.flatMap((event) => (event.type === 'usage.updated' ? [event.usage] : []))
    expect(usage.at(-1)).toMatchObject({ totalTokens: 21_400 })
    await adapter.dispose()
  })

  it('says it of a Claude Code that only reports the compaction once it is over', async () => {
    const { adapter, say, lines } = await runningTurn()
    await say(
      system('compact_boundary', { compact_metadata: { trigger: 'manual', pre_tokens: 90_000 } }),
    )
    expect(lines().at(-1)).toBe('completed: Compacted the conversation')
    await adapter.dispose()
  })

  it('says why a compaction did not work', async () => {
    const { adapter, say, lines } = await runningTurn()
    await say(system('status', { status: 'compacting' }))
    await say(
      system('status', {
        status: null,
        compact_result: 'failed',
        compact_error: 'Not enough messages to compact.\nmore',
      }),
    )
    expect(lines().at(-1)).toBe(
      'completed: The conversation could not be compacted: Not enough messages to compact.',
    )
    await adapter.dispose()
  })

  it('says that it asks again, which try it is, and that the answer came', async () => {
    const { adapter, say, notices, lines } = await runningTurn()
    // The first try again takes half a second and usually gets through: not worth a word.
    await say(retry(1))
    expect(lines()).toEqual([])
    await say(retry(2))
    await say(retry(3))
    expect(lines()).toEqual([
      'started: Claude is overloaded. Trying again, 2 of 10',
      'started: Claude is overloaded. Trying again, 3 of 10',
    ])
    await say(answer)
    expect(lines().at(-1)).toBe('completed: Claude was overloaded. It answered on try 3.')
    expect(new Set(notices().map((item) => item.id)).size).toBe(1)
    // A later wait of the turn is a line of its own.
    await say(retry(2))
    expect(new Set(notices().map((item) => item.id)).size).toBe(2)
    await adapter.dispose()
  })

  it('names what is in the way', async () => {
    const { adapter, say, lines } = await runningTurn()
    const said = async (over: object) => {
      await say(retry(2, over))
      const now = lines().at(-1)!
      await say(answer)
      return [now, lines().at(-1)!]
    }
    expect(await said({ error: 'rate_limit', error_status: 429 })).toEqual([
      "started: Claude's rate limit was reached. Trying again, 2 of 10",
      "completed: Claude's rate limit was reached. It answered on try 2.",
    ])
    expect(await said({ error: 'unknown', error_status: null })).toEqual([
      "started: Claude can't be reached. Trying again, 2 of 10",
      'completed: Claude could not be reached. It answered on try 2.',
    ])
    expect(await said({ error: 'server_error', error_status: 502 })).toEqual([
      "started: Claude's servers have a problem. Trying again, 2 of 10",
      "completed: Claude's servers had a problem. It answered on try 2.",
    ])
    // The first try too, when it waits long.
    await say(retry(1, { retry_delay_ms: 20_000 }))
    expect(lines().at(-1)).toBe('started: Claude is overloaded. Trying again, 1 of 10')
    await adapter.dispose()
  })

  it('leaves no wait open behind a turn that ended in it, or that was stopped', async () => {
    const ended = await runningTurn()
    await ended.say(retry(2))
    await ended.say({ ...result, subtype: 'error_during_execution', is_error: true })
    expect(ended.notices().at(-1)).toMatchObject({ status: 'failed' })
    const count = ended.lines().length
    await ended.say(retry(3))
    expect(ended.lines()).toHaveLength(count)
    await ended.adapter.dispose()

    const stopped = await runningTurn()
    await stopped.say(system('status', { status: 'compacting' }))
    await stopped.adapter.interrupt()
    await stopped.say(retry(2))
    await stopped.say(result)
    expect(stopped.lines()).toEqual([
      'started: Compacting the conversation',
      'failed: Compacting the conversation',
    ])
    await stopped.adapter.dispose()
  })
})
