import { readFileSync } from 'node:fs'
import type { DomainEvent } from '@harness/contracts'
import type {
  JsonRpcRequestOptions,
  JsonRpcValue,
  ParsedJsonRpcRequestOptions,
  ServerRequestHandler,
} from '@harness/proc'
import { describe, expect, it, vi } from 'vitest'
import { AcpAdapter, type AcpRpc } from './adapter.js'
import { mapAcpCommands, skillMentionAsCommand } from './commands.js'

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor() {
      if (!rpc) throw new Error('fake ACP RPC was not installed')
      return rpc
    }
  },
}))

/** A sanitized `available_commands_update` from grok 1.0.62 `agent stdio`, no prompt sent. */
const captured = JSON.parse(
  readFileSync(new URL('./fixtures/available-commands-grok-1.0.62.json', import.meta.url), 'utf8'),
) as { [key: string]: JsonRpcValue }

/** Grok sends its commands while session/new is still pending, as captured. */
class FakeAcpRpc implements AcpRpc {
  #onNotification: (method: string, params: JsonRpcValue | undefined) => void = () => {}
  #resolvePrompt: ((result: JsonRpcValue) => void) | undefined
  /** Notifications the agent sends before it answers session/new. */
  beforeSession: [string, JsonRpcValue][] = []
  /** The prompt of each session/prompt, as sent. */
  prompts: unknown[] = []

  onStderr(): void {}
  onNotification(handler: (method: string, params: JsonRpcValue | undefined) => void): void {
    this.#onNotification = handler
  }
  onServerRequest(_handler: ServerRequestHandler): void {}
  notify(): void {}
  dispose(): void {}

  emit(method: string, params: JsonRpcValue): void {
    this.#onNotification(method, params)
  }

  request(
    method: string,
    params?: unknown,
    options?: JsonRpcRequestOptions,
  ): Promise<JsonRpcValue | undefined>
  request<Result>(
    method: string,
    params: unknown,
    options: ParsedJsonRpcRequestOptions<Result>,
  ): Promise<Result>
  request<Result>(
    method: string,
    params: unknown = {},
    options: JsonRpcRequestOptions | ParsedJsonRpcRequestOptions<Result> = {},
  ): Promise<JsonRpcValue | undefined | Result> {
    const parse = (value: JsonRpcValue) =>
      'result' in options ? options.result.parse(value) : value
    if (method === 'initialize') return Promise.resolve(parse({ protocolVersion: 1 }))
    if (method === 'session/new') {
      for (const [name, params] of this.beforeSession) this.emit(name, params)
      return Promise.resolve(parse({ sessionId: captured.sessionId! }))
    }
    if (method === 'session/prompt') {
      this.prompts.push((params as { prompt?: unknown }).prompt)
      return new Promise<JsonRpcValue>((resolve) => {
        this.#resolvePrompt = resolve
      }).then(parse)
    }
    return Promise.resolve(parse({}))
  }

  resolvePrompt(result: JsonRpcValue): void {
    this.#resolvePrompt?.(result)
  }
}

let rpc: FakeAcpRpc | undefined

function grokOverAcp() {
  const remote = new FakeAcpRpc()
  rpc = remote
  return {
    adapter: new AcpAdapter('grok', { name: 'Grok', command: 'grok', provider: 'grok' }),
    remote,
  }
}

function update(sessionUpdate: string, availableCommands: JsonRpcValue[]): JsonRpcValue {
  return { sessionId: captured.sessionId!, update: { sessionUpdate, availableCommands } }
}

describe('ACP available commands', () => {
  it('keeps the list an agent sends before session/new answers', async () => {
    const { adapter, remote } = grokOverAcp()
    remote.beforeSession.push(['session/update', captured], ['session/update', captured])
    const changed = vi.fn()
    adapter.on('commandsChanged', changed)
    await adapter.startThread('C:\\repo')
    const commands = await adapter.listCommands()
    expect(commands).toHaveLength(13)
    expect(commands.find((command) => command.name === 'user:help')).toEqual({
      name: 'user:help',
      description: 'Help with configuration and features',
      kind: 'skill',
    })
    // The second, identical frame announces nothing new.
    expect(changed).toHaveBeenCalledOnce()
    await adapter.dispose()
    await expect(adapter.listCommands()).resolves.toEqual([])
  })

  it('replaces the list on a later update and accepts the older update name', async () => {
    const { adapter, remote } = grokOverAcp()
    await adapter.startThread('C:\\repo')
    const changed = vi.fn()
    const off = adapter.onCommandsChanged(changed)
    remote.emit('session/update', update('available_commands_update', [{ name: 'compact' }]))
    remote.emit('session/update', update('available_commands', [{ name: 'context' }, 'broken']))
    await expect(adapter.listCommands()).resolves.toEqual([{ name: 'context', description: '' }])
    expect(changed).toHaveBeenCalledTimes(2)
    off()
    remote.emit('session/update', update('available_commands_update', []))
    expect(changed).toHaveBeenCalledTimes(2)
    await adapter.dispose()
  })

  it('ignores another session and leaves a running turn untouched', async () => {
    const { adapter, remote } = grokOverAcp()
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    await adapter.startThread('C:\\repo')
    const turnId = await adapter.sendTurn(`acp-grok-${String(captured.sessionId)}`, 'go')
    remote.emit('session/update', {
      sessionId: 'another-session',
      update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'x' }] },
    })
    remote.emit('session/update', update('available_commands_update', [{ name: 'compact' }]))
    remote.emit('session/update', {
      sessionId: captured.sessionId!,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } },
    })
    await expect(adapter.listCommands()).resolves.toEqual([{ name: 'compact', description: '' }])
    remote.resolvePrompt({ stopReason: 'end_turn' })
    await new Promise((resolve) => setImmediate(resolve))
    // The command lists added nothing to the turn; its message streamed as usual.
    expect(events.map((event) => event.type)).toEqual([
      'turn.started',
      'item.started',
      'item.completed',
      'turn.completed',
    ])
    expect(JSON.stringify(events[1])).toContain('hi')
    expect(events.at(-1)).toEqual({ type: 'turn.completed', turnId, status: 'completed' })
    await adapter.dispose()
  })

  it('sends a slash command alone and keeps the instructions for the next prompt', async () => {
    const { adapter, remote } = grokOverAcp()
    await adapter.startThread('C:\\repo', { instructions: 'Answer plainly.' })
    const threadId = `acp-grok-${String(captured.sessionId)}`
    await adapter.sendTurn(threadId, '/goal Ship the release')
    remote.resolvePrompt({ stopReason: 'end_turn' })
    await new Promise((resolve) => setImmediate(resolve))
    await adapter.sendTurn(threadId, 'Now explain it')
    expect(remote.prompts).toEqual([
      [{ type: 'text', text: '/goal Ship the release' }],
      [
        {
          type: 'text',
          text: '<system-instructions>\nAnswer plainly.\n</system-instructions>\n\nNow explain it',
        },
      ],
    ])
    await adapter.dispose()
  })

  it('sends a skill picked as $name as the skill command Grok runs', async () => {
    // QA round 6, bug 52: "$user:help ..." reached Grok as plain words and no skill ran.
    const { adapter, remote } = grokOverAcp()
    remote.beforeSession.push(['session/update', captured])
    await adapter.startThread('C:\\repo', { instructions: 'Answer plainly.' })
    const threadId = `acp-grok-${String(captured.sessionId)}`
    await adapter.sendTurn(threadId, '$user:help Reply with the first heading line')
    remote.resolvePrompt({ stopReason: 'end_turn' })
    await new Promise((resolve) => setImmediate(resolve))
    await adapter.sendTurn(threadId, 'Now explain it')
    expect(remote.prompts).toEqual([
      [{ type: 'text', text: '/user:help Reply with the first heading line' }],
      [
        {
          type: 'text',
          text: '<system-instructions>\nAnswer plainly.\n</system-instructions>\n\nNow explain it',
        },
      ],
    ])
    await adapter.dispose()
  })
})

describe('skillMentionAsCommand', () => {
  const commands = mapAcpCommands(
    (captured.update as { availableCommands: JsonRpcValue[] }).availableCommands,
  )

  it.each([
    ['$user:help', '/user:help'],
    ['$user:help ', '/user:help'],
    ['$release-notes for 1.2', '/release-notes for 1.2'],
    ['Please use $user:help to explain MCP', '/user:help Please use to explain MCP'],
    ['First line\n$code-review\nthe diff', '/code-review First line\nthe diff'],
    ['$nope $user:help and $release-notes', '/user:help $nope and $release-notes'],
  ])('sends %j as %j', (text, sent) => {
    expect(skillMentionAsCommand(text, commands)).toBe(sent)
  })

  it.each([
    'Costs $5 and $HOME stays',
    '$compact is a command, not a skill',
    '/goal ship $user:help',
    'price$user:help',
    '$user:help.',
  ])('leaves %j as it is', (text) => {
    expect(skillMentionAsCommand(text, commands)).toBe(text)
  })

  it('leaves every message alone for an agent without skill commands', () => {
    expect(skillMentionAsCommand('$user:help hi', [{ name: 'user:help', description: '' }])).toBe(
      '$user:help hi',
    )
  })
})
