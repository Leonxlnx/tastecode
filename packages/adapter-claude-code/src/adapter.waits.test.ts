import type {
  ModelInfo,
  SDKControlInitializeResponse,
  SDKMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { COMPACTING, type DomainEvent, type Item } from '@harness/contracts'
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
  return { adapter, thread, events, say, notices, lines }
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
    const said = 'Compacted the conversation: 168k tokens are now 21k'
    expect(lines().slice(1)).toEqual([
      'completed: Compacted the conversation',
      `completed: ${said}`,
    ])
    // The context reading at the turn's end is the one after it.
    await say(result)
    expect(lines()).toHaveLength(3)
    expect(new Set(notices().map((item) => item.id)).size).toBe(1)
    const usage = events.flatMap((event) => (event.type === 'usage.updated' ? [event.usage] : []))
    expect(usage.at(-1)).toMatchObject({ totalTokens: 21_400 })
    await adapter.dispose()
  })

  it('says it of a Claude Code that only reports the compaction once it is over', async () => {
    const { adapter, say, lines } = await runningTurn()
    await say(
      system('compact_boundary', { compact_metadata: { trigger: 'manual', pre_tokens: 90_000 } }),
    )
    await say(answer)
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
    await say(answer)
    expect(lines().at(-1)).toBe(
      'completed: The conversation could not be compacted: Not enough messages to compact.',
    )
    await adapter.dispose()
  })

  describe('one line for one compaction', () => {
    const compacting = system('status', { status: 'compacting' })
    const worked = system('status', { status: null, compact_result: 'success' })
    const failed = system('status', {
      status: null,
      compact_result: 'failed',
      compact_error: 'Prompt is too long',
    })
    const boundary = (pre_tokens: number, post_tokens: number, more: object = {}) =>
      system('compact_boundary', {
        compact_metadata: { trigger: 'auto', pre_tokens, post_tokens },
        ...more,
      })
    /** What a client that keeps the newest state of each item shows. */
    const shown = (notices: Item[]) =>
      [...new Map(notices.map((item) => [item.id, item])).values()]
        .filter((item) => item.status === 'completed')
        .map((item) => item.text)

    it('tells one that worked on the second try once, and that the first failed', async () => {
      const { adapter, say, notices } = await runningTurn()
      for (const message of [compacting, failed, compacting, worked, boundary(168_300, 21_400)])
        await say(message)
      await say(answer)
      expect(shown(notices())).toEqual([
        'Compacted the conversation on try 2: 168k tokens are now 21k',
      ])
      await adapter.dispose()
    })

    it('tells several at once as one, and one after an answer on its own', async () => {
      const { adapter, say, notices } = await runningTurn()
      await say(compacting)
      await say(worked)
      await say(boundary(168_300, 90_000))
      await say(compacting)
      expect(notices().at(-1)).toMatchObject({ status: 'started', text: COMPACTING })
      await say(worked)
      await say(boundary(90_000, 21_400))
      await say(answer)
      const both = 'Compacted the conversation 2 times: 168k tokens are now 21k'
      expect(shown(notices())).toEqual([both])
      await say(compacting)
      await say(worked)
      await say(boundary(160_000, 20_000))
      await say(result)
      expect(shown(notices())).toEqual([
        both,
        'Compacted the conversation: 160k tokens are now 20k',
      ])
      await adapter.dispose()
    })

    it('keeps a failed one in sight that follows one that worked', async () => {
      const { adapter, say, notices } = await runningTurn()
      for (const message of [compacting, worked, boundary(168_300, 90_000), compacting, failed])
        await say(message)
      await say(answer)
      expect(shown(notices())).toEqual([
        'Compacted the conversation: 168k tokens are now 90k',
        'The conversation could not be compacted: Prompt is too long',
      ])
      await adapter.dispose()
    })

    it('takes sizes that come after the answer has begun into the same line', async () => {
      const { adapter, say, notices } = await runningTurn()
      await say(compacting)
      await say(worked)
      await say(answer)
      expect(shown(notices())).toEqual(['Compacted the conversation'])
      await say(boundary(168_300, 21_400))
      expect(shown(notices())).toEqual(['Compacted the conversation: 168k tokens are now 21k'])
      await adapter.dispose()
    })

    it('has told how it went before anything else can happen, such as a Stop', async () => {
      for (const [ended, line] of [
        [
          [worked, boundary(168_300, 21_400)],
          'Compacted the conversation: 168k tokens are now 21k',
        ],
        [[failed], 'The conversation could not be compacted: Prompt is too long'],
      ] as const) {
        const { adapter, say, notices } = await runningTurn()
        await say(compacting)
        for (const message of ended) await say(message)
        // No answer and no end of the turn: the app can close here.
        expect(notices().at(-1)).toMatchObject({ status: 'completed', text: line })
        expect(shown(notices())).toEqual([line])
        await adapter.dispose()
        expect(shown(notices())).toEqual([line])
      }
    })

    it('counts one once in whatever order Claude Code reports it', async () => {
      const line = 'Compacted the conversation: 168k tokens are now 21k'
      const sizes = boundary(168_300, 21_400)
      for (const order of [
        [compacting, worked, sizes, answer, result],
        [compacting, sizes, worked, answer, result],
        [compacting, worked, answer, sizes, result],
        [compacting, worked, result, sizes],
        [compacting, sizes, answer, worked, result],
        [sizes, answer, result],
      ]) {
        const { adapter, say, notices } = await runningTurn()
        for (const message of order) await say(message)
        expect(shown(notices())).toEqual([line])
        await adapter.dispose()
      }
    })

    it('takes sizes that come in the next turn into the line of the last one', async () => {
      const { adapter, thread, say, notices } = await runningTurn()
      for (const message of [compacting, worked, result]) await say(message)
      await adapter.sendTurn(thread.id, 'More')
      await say(boundary(168_300, 21_400))
      expect(shown(notices())).toEqual(['Compacted the conversation: 168k tokens are now 21k'])
      expect(new Set(notices().map((item) => item.turnId)).size).toBe(1)
      await adapter.dispose()
    })

    it('counts one once whose boundary has no sizes', async () => {
      const bare = system('compact_boundary', { compact_metadata: { trigger: 'auto' } })
      const once = 'Compacted the conversation'
      for (const [order, line] of [
        [[compacting, worked, bare, answer, result], once],
        [[compacting, bare, worked, answer, result], once],
        [[compacting, worked, answer, bare, result], once],
        [[compacting, worked, result, bare], once],
        // One that did not make it smaller says no sizes either.
        [[compacting, worked, boundary(9_000, 9_500), answer, result], once],
        [[compacting, worked, bare, compacting, worked, bare, answer, result], `${once} 2 times`],
      ] as const) {
        const { adapter, say, notices } = await runningTurn()
        for (const message of order) await say(message)
        expect(shown(notices())).toEqual([line])
        await adapter.dispose()
      }
    })

    it('counts a failure once that is reported twice, and not the try after it', async () => {
      const why = 'The conversation could not be compacted: Prompt is too long'
      for (const [order, line] of [
        [[compacting, failed, failed, answer], why],
        [[compacting, failed, worked, answer], 'Compacted the conversation on try 2'],
        [
          [compacting, failed, compacting, failed, answer],
          'The conversation could not be compacted in 2 tries: Prompt is too long',
        ],
      ] as const) {
        const { adapter, say, notices } = await runningTurn()
        for (const message of order) await say(message)
        expect(shown(notices())).toEqual([line])
        await adapter.dispose()
      }
    })

    it('says nothing in the chat of a helper that compacts its own conversation', async () => {
      const { adapter, events, say, notices } = await runningTurn()
      await say({ ...compacting, parent_tool_use_id: 'toolu_1' })
      await say(boundary(168_300, 21_400, { parent_tool_use_id: 'toolu_1' }))
      await say(result)
      expect(notices()).toEqual([])
      const usage = events.flatMap((event) => (event.type === 'usage.updated' ? [event.usage] : []))
      expect(usage.some((one) => one.totalTokens === 21_400)).toBe(false)
      await adapter.dispose()
    })

    it('does not repeat a /compact in the words of its result', async () => {
      const { adapter, say, notices } = await runningTurn()
      await say(compacting)
      await say(worked)
      await say(boundary(168_300, 21_400))
      await say({ ...result, num_turns: 0, result: 'Compacted' })
      expect(shown(notices())).toEqual(['Compacted the conversation: 168k tokens are now 21k'])
      await adapter.dispose()
    })

    it('shows the words of a /compact that says only there how it went', async () => {
      const { adapter, say, notices } = await runningTurn()
      await say(compacting)
      await say(system('status', { status: null }))
      const words = 'Error: Not enough messages to compact.'
      await say({ ...result, num_turns: 0, result: words })
      expect(shown(notices())).toEqual([words])
      await adapter.dispose()
    })

    it('tells one that Claude Code makes while the chat rests', async () => {
      const { adapter, say, notices } = await runningTurn()
      await say(result)
      await say(compacting)
      await say(worked)
      await say(boundary(168_300, 21_400))
      const line = 'Compacted the conversation: 168k tokens are now 21k'
      expect(shown(notices())).toEqual([line])
      await say(compacting)
      await say(failed)
      expect(shown(notices())).toEqual([
        line,
        'The conversation could not be compacted: Prompt is too long',
      ])
      await adapter.dispose()
    })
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
