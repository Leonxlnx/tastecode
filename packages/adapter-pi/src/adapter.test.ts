import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import type { DomainEvent, Item } from '@harness/contracts'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { PiAdapter } from './adapter.js'

const PiCommandSchema = z.object({
  id: z.string(),
  type: z.string(),
  message: z.string().optional(),
  provider: z.string().optional(),
  modelId: z.string().optional(),
  level: z.string().optional(),
})
type PiCommand = z.infer<typeof PiCommandSchema>

class FakeChild extends ChildProcess {
  override stdin = new PassThrough()
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  override stdio: [PassThrough, PassThrough, PassThrough, null, null] = [
    this.stdin,
    this.stdout,
    this.stderr,
    null,
    null,
  ]

  kill(): boolean {
    queueMicrotask(() => this.emit('exit', null))
    return true
  }
}

/** What a turn sends unless a test names its own events. */
const TURN: object[] = [
  {
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', delta: 'Considering' },
  },
  {
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', delta: 'Checking' },
  },
  {
    type: 'message_end',
    message: {
      stopReason: 'toolUse',
      usage: { input: 12, cacheRead: 3, output: 4, totalTokens: 19 },
    },
  },
  {
    type: 'tool_execution_start',
    toolCallId: 'tool-1',
    toolName: 'bash',
    args: { command: 'pwd' },
  },
  {
    type: 'tool_execution_end',
    toolCallId: 'tool-1',
    result: { content: [{ text: '/repo' }] },
  },
  {
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', delta: 'Done' },
  },
  { type: 'message_end', message: { stopReason: 'stop' } },
  { type: 'agent_end', willRetry: false },
]

function attachRpc(child: FakeChild, frames: object[] = TURN): PiCommand[] {
  let buffered = ''
  const commands: PiCommand[] = []
  child.stdin.setEncoding('utf8')
  child.stdin.on('data', (chunk: string) => {
    buffered += chunk
    for (;;) {
      const newline = buffered.indexOf('\n')
      if (newline < 0) break
      const command = PiCommandSchema.parse(JSON.parse(buffered.slice(0, newline)))
      commands.push(command)
      buffered = buffered.slice(newline + 1)
      const data =
        command.type === 'get_state'
          ? {
              sessionId: 'session-1',
              model: { provider: 'openrouter', id: 'deepseek-v3.2', contextWindow: 163_840 },
              thinkingLevel: 'high',
            }
          : command.type === 'get_available_models'
            ? {
                models: [
                  {
                    provider: 'openrouter',
                    id: 'deepseek-v3.2',
                    name: 'DeepSeek V3.2',
                    reasoning: true,
                    contextWindow: 163_840,
                  },
                ],
              }
            : command.type === 'get_available_thinking_levels'
              ? { levels: ['low', 'high'] }
              : {}
      child.stdout.write(
        `${JSON.stringify({ id: command.id, type: 'response', command: command.type, success: true, data })}\n`,
      )
      if (command.type === 'prompt') {
        child.stdout.write(frames.map((event) => JSON.stringify(event)).join('\n') + '\n')
      }
    }
  })
  return commands
}

describe('Pi adapter', () => {
  /** What the adapter sends for a turn in which Pi reports these events. */
  async function toolEvents(frames: object[]): Promise<DomainEvent[]> {
    const child = new FakeChild()
    attachRpc(child, [...frames, { type: 'agent_end', willRetry: false }])
    const adapter = new PiAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Go')
    await new Promise((resolve) => setImmediate(resolve))
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'completed' })
    adapter.dispose()
    return events
  }
  const printed = (text: string) => ({ content: [{ type: 'text', text }] })

  it('shows the output of a running command once', async () => {
    const update = (text: string) => ({
      type: 'tool_execution_update',
      toolCallId: 'tool-1',
      partialResult: printed(text),
    })
    const events = await toolEvents([
      {
        type: 'tool_execution_start',
        toolCallId: 'tool-1',
        toolName: 'bash',
        args: { command: 'pnpm build' },
      },
      // Pi sends the output so far each time, and its end only once that is long.
      ...['a', 'a b', 'a b', 'a b c', 'c d'].map(update),
      { type: 'tool_execution_end', toolCallId: 'tool-1', result: printed('a b c d') },
    ])

    expect(
      events.flatMap((event) => (event.type === 'item.delta' ? [event.textDelta] : [])),
    ).toEqual(['a', ' b', ' c'])
    const [started] = events.flatMap((event) => (event.type === 'item.started' ? [event.item] : []))
    expect(started).toMatchObject({ type: 'command', command: 'pnpm build' })
    expect(started?.text).toBeUndefined()
    expect(
      events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : [])),
    ).toMatchObject([{ command: 'pnpm build', text: 'a b c d' }])
  })

  it('keeps the name and input of a tool above what it answered', async () => {
    const events = await toolEvents([
      {
        type: 'tool_execution_start',
        toolCallId: 'tool-1',
        toolName: 'read',
        args: { path: 'a.ts' },
      },
      { type: 'tool_execution_end', toolCallId: 'tool-1', result: printed('let a = 1') },
    ])

    expect(
      events.flatMap((event) => (event.type === 'item.completed' ? [event.item.text] : [])),
    ).toEqual(['read\n{"path":"a.ts"}\nlet a = 1'])
  })

  it('starts a Pi that needs two minutes for its first answer', async () => {
    const child = new FakeChild()
    const adapter = new PiAdapter({ spawn: () => child })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const starting = adapter.startThread('/repo')
      await vi.advanceTimersByTimeAsync(120_000)
      attachRpc(child)
      await expect(starting).resolves.toMatchObject({ provider: 'pi' })
    } finally {
      vi.useRealTimers()
      await adapter.dispose()
    }
  })

  it('waits a minute, not three, once Pi has answered', async () => {
    const child = new FakeChild()
    attachRpc(child)
    const adapter = new PiAdapter({ spawn: () => child })
    const thread = await adapter.startThread('/repo')
    // It hangs from here on: a Stop waits for this answer.
    child.stdin.removeAllListeners('data')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const failed = expect(adapter.sendTurn(thread.id, 'Go')).rejects.toThrow('did not answer')
      await vi.advanceTimersByTimeAsync(60_000)
      await failed
    } finally {
      vi.useRealTimers()
      await adapter.dispose()
    }
  })

  it('says at once that Pi ended while it was starting', async () => {
    const child = new FakeChild()
    const adapter = new PiAdapter({ spawn: () => child })
    const failed = expect(adapter.startThread('/repo')).rejects.toThrow('exited with code 3')
    await vi.waitFor(() => expect(child.listenerCount('close')).toBeGreaterThan(0))
    child.emit('close', 3)
    await failed
    await adapter.dispose()
  })

  it('launches a custom executable in RPC mode and maps streamed events', async () => {
    const child = new FakeChild()
    attachRpc(child)
    let launch: { command: string; args: string[]; cwd?: string } | undefined
    const adapter = new PiAdapter({
      command: 'deepseek-pi',
      args: ['--profile', 'work tree'],
      displayName: 'DeepSeek Pi',
      spawn: (command, args, options) => {
        launch = { command, args, cwd: options.cwd }
        return child
      },
    })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))

    const thread = await adapter.startThread('/repo', {
      model: 'openrouter/deepseek-v3.2',
      effort: 'high',
      instructions: 'Be concise.',
    })
    await adapter.sendTurn(thread.id, 'Hello')
    await new Promise((resolve) => setImmediate(resolve))

    expect(launch).toEqual({
      command: 'deepseek-pi',
      args: ['--profile', 'work tree', '--mode', 'rpc'],
      cwd: '/repo',
    })
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'item.delta', textDelta: 'Considering' }),
        expect.objectContaining({ type: 'item.delta', textDelta: 'Done' }),
        expect.objectContaining({
          type: 'item.completed',
          item: expect.objectContaining({ type: 'message', text: 'Done' }),
        }),
        expect.objectContaining({
          type: 'usage.updated',
          usage: expect.objectContaining({
            inputTokens: 12,
            cachedInputTokens: 3,
            outputTokens: 4,
          }),
        }),
        expect.objectContaining({ type: 'turn.completed', status: 'completed' }),
      ]),
    )
    const messages = events.filter(
      (event) => event.type === 'item.completed' && event.item.type === 'message',
    )
    expect(messages).toHaveLength(2)
    expect(
      new Set(messages.map((event) => (event.type === 'item.completed' ? event.item.id : ''))).size,
    ).toBe(2)
    adapter.dispose()
  })

  it("streams a tool's output once, though Pi sends all of it with every update", async () => {
    const child = new FakeChild()
    const update = (text: string | undefined, totalBytes?: number) => ({
      type: 'tool_execution_update',
      toolCallId: 'tool-1',
      toolName: 'bash',
      partialResult: {
        content: text === undefined ? [] : [{ type: 'text', text }],
        ...(totalBytes === undefined ? {} : { details: { truncation: { totalBytes } } }),
      },
    })
    attachRpc(child, [
      { type: 'tool_execution_start', toolCallId: 'tool-1', toolName: 'bash', args: {} },
      update(undefined),
      update('a\n'),
      update('a\nb\n'),
      // Over Pi's limit: the start is cut, and the bytes of all output say what is new.
      update('b\nc\n', 6),
      update('c\nd€\n', 11),
      // More came between two updates than one holds.
      update('x\n', 100),
      {
        type: 'tool_execution_end',
        toolCallId: 'tool-1',
        result: { content: [{ type: 'text', text: 'x\n\n[Showing lines 9-9]' }] },
      },
      { type: 'agent_end', willRetry: false },
    ])
    const adapter = new PiAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))

    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Run it')
    await new Promise((resolve) => setImmediate(resolve))

    expect(
      events.flatMap((event) => (event.type === 'item.delta' ? [event.textDelta] : [])),
    ).toEqual(['a\n', 'b\n', 'c\n', 'd€\n', 'x\n'])
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'item.completed',
        item: expect.objectContaining({ type: 'command', text: 'x\n\n[Showing lines 9-9]' }),
      }),
    )
    adapter.dispose()
  })

  it('logs a throwing event listener instead of failing the session', async () => {
    const child = new FakeChild()
    attachRpc(child)
    let killed = 0
    child.kill = () => {
      killed++
      return true
    }
    const adapter = new PiAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    const logs: string[] = []
    let thrown = false
    adapter.on('event', (event) => {
      events.push(event)
      if (event.type === 'item.delta' && !thrown) {
        thrown = true
        throw new Error('listener failed')
      }
    })
    adapter.on('log', (line) => logs.push(line))

    const thread = await adapter.startThread('/repo')
    const turnId = await adapter.sendTurn(thread.id, 'Hello')
    await new Promise((resolve) => setImmediate(resolve))

    expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
      { type: 'turn.completed', turnId, status: 'completed' },
    ])
    expect(events.some((event) => event.type === 'thread.error')).toBe(false)
    expect(logs.some((line) => line.includes('listener failed'))).toBe(true)
    expect(killed).toBe(0)
    adapter.dispose()
  })

  it('discovers fork-specific models and thinking levels', async () => {
    const child = new FakeChild()
    const commands = attachRpc(child)
    let launchArgs: string[] = []
    const adapter = new PiAdapter({
      command: '/opt/pi/bin/pi',
      spawn: (_command, args) => {
        launchArgs = args
        return child
      },
    })

    await expect(adapter.listModels()).resolves.toEqual([
      {
        id: 'openrouter/deepseek-v3.2',
        displayName: 'DeepSeek V3.2',
        description: 'openrouter',
        isDefault: true,
        reasoningEfforts: ['low', 'high'],
        defaultReasoningEffort: 'high',
        serviceTiers: [],
      },
    ])
    expect(launchArgs).toEqual(['--no-session', '--mode', 'rpc'])
    expect(commands.slice(-2)).toEqual([
      expect.objectContaining({
        type: 'set_model',
        provider: 'openrouter',
        modelId: 'deepseek-v3.2',
      }),
      expect.objectContaining({ type: 'set_thinking_level', level: 'high' }),
    ])
    adapter.dispose()
  })

  it('reads the context window Pi lists for the model a turn runs', async () => {
    const child = new FakeChild()
    const commands = attachRpc(child)
    const adapter = new PiAdapter({ spawn: () => child })
    await expect(adapter.modelContextWindow()).resolves.toBeUndefined()
    await adapter.startThread('/repo')

    await expect(adapter.modelContextWindow()).resolves.toBe(163_840)
    await expect(adapter.modelContextWindow('openrouter/deepseek-v3.2')).resolves.toBe(163_840)
    await expect(adapter.modelContextWindow('openrouter/deepseek-v3.2')).resolves.toBe(163_840)
    expect(commands.filter((command) => command.type === 'get_available_models')).toHaveLength(1)
    await expect(adapter.modelContextWindow('openrouter/unlisted')).resolves.toBeUndefined()
    adapter.dispose()
  })

  it('keeps the turn open across Pi 0.84 overflow auto-compaction until agent_settled (S120)', async () => {
    const child = new FakeChild()
    let streaming = false
    let buffered = ''
    child.stdin.setEncoding('utf8')
    child.stdin.on('data', (chunk: string) => {
      buffered += chunk
      for (;;) {
        const nl = buffered.indexOf('\n')
        if (nl < 0) break
        const cmd = PiCommandSchema.parse(JSON.parse(buffered.slice(0, nl)))
        buffered = buffered.slice(nl + 1)
        const data =
          cmd.type === 'get_state' ? { sessionId: 'session-compact', isStreaming: streaming } : {}
        child.stdout.write(
          `${JSON.stringify({ id: cmd.id, type: 'response', command: cmd.type, success: true, data })}\n`,
        )
        if (cmd.type === 'prompt') {
          streaming = true
          // Pi 0.84 emits context overflow error + agent_end while isStreaming remains true.
          child.stdout.write(
            [
              {
                type: 'message_end',
                message: { stopReason: 'error', errorMessage: 'context_length_exceeded' },
              },
              { type: 'agent_end', willRetry: false },
            ]
              .map((e) => JSON.stringify(e))
              .join('\n') + '\n',
          )
        }
      }
    })

    const adapter = new PiAdapter({ command: 'pi', spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))

    const thread = await adapter.startThread('/repo')
    const turnId = await adapter.sendTurn(thread.id, 'Long prompt')
    await new Promise((resolve) => setTimeout(resolve, 20))

    // Must NOT have failed or completed on the first agent_end!
    expect(events.some((e) => e.type === 'turn.completed')).toBe(false)
    expect(events.some((e) => e.type === 'thread.error')).toBe(false)

    // Now Pi runs compaction, clears error via willRetry, streams recovery answer, and settles.
    child.stdout.write(
      [
        { type: 'compaction_start' },
        { type: 'compaction_end', willRetry: true },
        { type: 'agent_start' },
        {
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', delta: 'Recovered answer' },
        },
        { type: 'message_end', message: { stopReason: 'stop' } },
        { type: 'agent_end', willRetry: false },
      ]
        .map((e) => JSON.stringify(e))
        .join('\n') + '\n',
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    // Still waits for agent_settled!
    expect(events.some((e) => e.type === 'turn.completed')).toBe(false)

    streaming = false
    child.stdout.write(`${JSON.stringify({ type: 'agent_settled' })}\n`)
    await new Promise((resolve) => setImmediate(resolve))

    expect(events.some((e) => e.type === 'thread.error')).toBe(false)
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'item.completed',
        item: expect.objectContaining({ type: 'message', text: 'Recovered answer' }),
      }),
    )
    expect(events.at(-1)).toEqual({ type: 'turn.completed', turnId, status: 'completed' })
    await adapter.dispose()
  })

  it('tells a compaction as one line of the chat, and how it went', async () => {
    const child = new FakeChild()
    attachRpc(child, [{ type: 'agent_start' }, { type: 'compaction_start' }])
    const adapter = new PiAdapter({ spawn: () => child })
    const lines: string[] = []
    const ids = new Set<string>()
    adapter.on('event', (event) => {
      if (event.type !== 'item.started' && event.type !== 'item.completed') return
      if (event.item.type !== 'notice') return
      ids.add(event.item.id)
      lines.push(`${event.item.status}: ${event.item.text}`)
    })
    const send = async (...sent: object[]) => {
      child.stdout.write(sent.map((event) => JSON.stringify(event)).join('\n') + '\n')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Go')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(lines).toEqual(['started: Compacting the conversation'])
    await send({ type: 'compaction_end', willRetry: true })
    expect(lines.splice(0)).toEqual([
      'started: Compacting the conversation',
      'completed: Compacted the conversation',
    ])
    expect(ids.size).toBe(1)

    await send(
      { type: 'auto_compaction_start' },
      { type: 'auto_compaction_end', willRetry: true, errorMessage: 'No API key\nat run' },
    )
    expect(lines.splice(0).at(-1)).toBe(
      'completed: The conversation could not be compacted: No API key',
    )
    // One it was stopped in did not happen, nor one the turn ended in.
    await send(
      { type: 'compaction_start' },
      { type: 'compaction_end', willRetry: true, aborted: true },
    )
    expect(lines.splice(0).at(-1)).toBe('failed: Compacting the conversation')
    expect(ids.size).toBe(3)
    await adapter.dispose()
  })

  it('no longer waits for a compaction once Pi goes on, and does not say that it worked', async () => {
    const child = new FakeChild()
    attachRpc(child, [{ type: 'agent_start' }])
    const adapter = new PiAdapter({ spawn: () => child })
    const items: Item[] = []
    adapter.on('event', (event) => {
      if (event.type === 'item.started' || event.type === 'item.completed') items.push(event.item)
    })
    const send = async (...sent: object[]) => {
      child.stdout.write(sent.map((event) => JSON.stringify(event)).join('\n') + '\n')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Go')
    const written = (type: string) => ({
      type: 'message_update',
      assistantMessageEvent: { type, delta: 'On with it.' },
    })
    for (const on of [
      written('text_delta'),
      written('thinking_delta'),
      { type: 'tool_execution_start', toolCallId: 'call-1', toolName: 'read', args: {} },
    ]) {
      items.length = 0
      await send({ type: 'compaction_start' }, on)
      expect(items.slice(0, 2).map((item) => [item.type, item.status])).toEqual([
        ['notice', 'started'],
        ['notice', 'failed'],
      ])
      // Pi says it later after all: of the same line.
      await send({ type: 'compaction_end', willRetry: true })
      expect(items.at(-1)).toMatchObject({
        id: items[0]!.id,
        status: 'completed',
        text: 'Compacted the conversation',
      })
      await send({ type: 'message_end' })
    }
    await adapter.dispose()
  })

  it('ends the turn of an older Pi that compacts and sends no agent_settled', async () => {
    const child = new FakeChild()
    const frames: object[] = [
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'One' } },
      { type: 'message_end', message: { stopReason: 'stop' } },
      { type: 'agent_end' },
      { type: 'compaction_start' },
    ]
    attachRpc(child, frames)
    const adapter = new PiAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const ends = () => events.filter((event) => event.type === 'turn.completed').length
    const send = async (...sent: object[]) => {
      child.stdout.write(sent.map((event) => JSON.stringify(event)).join('\n') + '\n')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }

    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'First')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ends()).toBe(0)
    await send({ type: 'compaction_end', willRetry: false })
    expect(ends()).toBe(1)

    // Before it starts on a prompt it can compact too: the turn goes on until its answer.
    frames.splice(0, frames.length, { type: 'compaction_start' }, { type: 'compaction_end' })
    await adapter.sendTurn(thread.id, 'Second')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ends()).toBe(1)
    await send(
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Two' } },
      { type: 'message_end', message: { stopReason: 'stop' } },
      { type: 'agent_end' },
    )
    expect(ends()).toBe(2)
    await adapter.dispose()
  })

  it('ends a stopped turn that Pi has nothing left to do for', async () => {
    const child = new FakeChild()
    const commands = attachRpc(child, [])
    const adapter = new PiAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    const turnId = await adapter.sendTurn(thread.id, 'Go')
    await adapter.interrupt()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events.at(-1)).toEqual({ type: 'turn.completed', turnId, status: 'interrupted' })

    // Should it begin on the prompt all the same, nobody would see it work or could stop it.
    const aborts = () => commands.filter((command) => command.type === 'abort').length
    expect(aborts()).toBe(1)
    child.stdout.write(`${JSON.stringify({ type: 'agent_start' })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(aborts()).toBe(2)
    await adapter.dispose()
  })

  it('waits for agent_settled during post-answer threshold compaction before accepting follow-up (S120)', async () => {
    const child = new FakeChild()
    let streaming = false
    let buffered = ''
    child.stdin.setEncoding('utf8')
    child.stdin.on('data', (chunk: string) => {
      buffered += chunk
      for (;;) {
        const nl = buffered.indexOf('\n')
        if (nl < 0) break
        const cmd = PiCommandSchema.parse(JSON.parse(buffered.slice(0, nl)))
        buffered = buffered.slice(nl + 1)
        if (cmd.type === 'prompt' && streaming) {
          child.stdout.write(
            `${JSON.stringify({
              id: cmd.id,
              type: 'response',
              command: 'prompt',
              success: false,
              error: 'Agent is already processing.',
            })}\n`,
          )
          continue
        }
        const data =
          cmd.type === 'get_state' ? { sessionId: 'session-thresh', isStreaming: streaming } : {}
        child.stdout.write(
          `${JSON.stringify({ id: cmd.id, type: 'response', command: cmd.type, success: true, data })}\n`,
        )
        if (cmd.type === 'prompt') {
          streaming = true
          child.stdout.write(
            [
              {
                type: 'message_update',
                assistantMessageEvent: { type: 'text_delta', delta: 'Answer' },
              },
              { type: 'message_end', message: { stopReason: 'stop' } },
              { type: 'agent_end', willRetry: false },
            ]
              .map((e) => JSON.stringify(e))
              .join('\n') + '\n',
          )
        }
      }
    })

    const adapter = new PiAdapter({ command: 'pi', spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))

    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'First')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events.some((e) => e.type === 'turn.completed')).toBe(false)

    // Threshold compaction finishes and Pi settles.
    child.stdout.write(`${JSON.stringify({ type: 'compaction_start' })}\n`)
    child.stdout.write(`${JSON.stringify({ type: 'compaction_end', willRetry: false })}\n`)
    streaming = false
    child.stdout.write(`${JSON.stringify({ type: 'agent_settled' })}\n`)
    await new Promise((resolve) => setImmediate(resolve))

    expect(events.filter((e) => e.type === 'turn.completed')).toHaveLength(1)
    // Follow-up now succeeds without "Agent is already processing".
    await expect(adapter.sendTurn(thread.id, 'Second')).resolves.toContain(thread.id)
    await adapter.dispose()
  })
})
