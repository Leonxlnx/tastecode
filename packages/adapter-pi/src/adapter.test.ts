import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import type { DomainEvent } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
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
})
