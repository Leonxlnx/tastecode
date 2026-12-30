import type { DomainEvent } from '@harness/contracts'
import type {
  JsonRpcRequestOptions,
  JsonRpcValue,
  ParsedJsonRpcRequestOptions,
  ServerRequestHandler,
} from '@harness/proc'
import { JsonRpcError, spawnCli } from '@harness/proc'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { AcpAdapter, type AcpRpc } from './adapter.js'
import type { ToolKind } from './protocol.js'

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) }
})
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor(_child: unknown, _name: string, options: { onFailure?: (error: Error) => void }) {
      if (!rpc) throw new Error('fake ACP RPC was not installed')
      rpc.failTransport = options.onFailure
      return rpc
    }
  },
}))

/**
 * Approval lifecycle under a faithful in-memory transport. It drives
 * session/request_permission and prompt completion through the same public
 * interface as the stdio JSON-RPC transport.
 */

class FakeAcpRpc implements AcpRpc {
  #onServerRequest: ServerRequestHandler = (_method, _params, respond) => respond(null)
  #onNotification: (method: string, params: JsonRpcValue | undefined) => void = () => {}
  #resolvePrompt: ((result: JsonRpcValue) => void) | undefined
  #rejectPrompt: ((error: Error) => void) | undefined
  failTransport: ((error: Error) => void) | undefined
  loadSession = false
  promptImages = true
  prompts: unknown[] = []
  methods: string[] = []
  configOptions: unknown[] = []
  /** Methods this agent does not answer until `answer`. */
  silent = new Set<string>()
  #unanswered = new Map<string, () => void>()
  disposed = false
  /** Client-to-agent notifications and permission answers, in wire order. */
  wire: string[] = []

  onStderr(): void {}
  onNotification(handler: (method: string, params: JsonRpcValue | undefined) => void): void {
    this.#onNotification = handler
  }

  emitNotification(method: string, params: JsonRpcValue): void {
    this.#onNotification(method, params)
  }

  onServerRequest(handler: ServerRequestHandler): void {
    this.#onServerRequest = handler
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
    this.methods.push(method)
    if (method === 'session/set_config_option') this.configOptions.push(params)
    if (this.silent.has(method)) {
      this.silent.delete(method)
      return new Promise<void>((resolve) => this.#unanswered.set(method, resolve)).then(() =>
        'result' in options
          ? this.request(method, params, options)
          : this.request(method, params, options),
      )
    }
    if (method === 'initialize') {
      return Promise.resolve(
        parse({
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: this.loadSession,
            promptCapabilities: { image: this.promptImages },
          },
        }),
      )
    }
    if (method === 'session/new') return Promise.resolve(parse({ sessionId: 'sess-1' }))
    if (method === 'session/prompt') {
      this.prompts.push(params)
      return new Promise<JsonRpcValue>((resolve, reject) => {
        this.#resolvePrompt = resolve
        this.#rejectPrompt = reject
      }).then(parse)
    }
    return Promise.resolve(parse({}))
  }

  notify(method: string): void {
    this.wire.push(method)
  }
  dispose(): void {
    this.disposed = true
  }

  answer(method: string): void {
    this.#unanswered.get(method)?.()
  }

  sessionUpdate(update: { [key: string]: JsonRpcValue }): void {
    this.#onNotification('session/update', { sessionId: 'sess-1', update })
  }

  requestPermission(
    kind: ToolKind,
    toolCall: { [key: string]: JsonRpcValue } = {},
    { always = true } = {},
  ): Promise<JsonRpcValue> {
    return new Promise((resolve) => {
      this.#onServerRequest(
        'session/request_permission',
        {
          sessionId: 'sess-1',
          toolCall: { toolCallId: 'tc-1', title: 'do something', kind, ...toolCall },
          options: [
            { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
            ...(always ? [{ optionId: 'always', kind: 'allow_always', name: 'Always' }] : []),
            { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
          ],
        },
        (result) => {
          this.wire.push('session/request_permission answer')
          resolve(result)
        },
      )
    })
  }

  resolvePrompt(result: JsonRpcValue): void {
    const resolve = this.#resolvePrompt
    if (!resolve) throw new Error('no ACP prompt is pending')
    this.#resolvePrompt = undefined
    resolve(result)
  }

  rejectPrompt(error = new Error('prompt failed')): void {
    this.#rejectPrompt?.(error)
  }
}

let rpc: FakeAcpRpc | undefined

function adapter(): AcpAdapter {
  rpc = new FakeAcpRpc()
  return new AcpAdapter('grok', {
    name: 'Grok',
    command: 'grok',
    provider: 'grok',
  })
}

function activeRpc(): FakeAcpRpc {
  if (!rpc) throw new Error('ACP test transport is not connected')
  return rpc
}

async function startedAdapter(approval: 'ask' | 'auto' | 'full', workspacePath = 'C:\\repo') {
  const current = adapter()
  const events: DomainEvent[] = []
  current.on('event', (event) => events.push(event))
  await current.startThread(workspacePath, { approval })
  const threadId = 'acp-grok-sess-1'
  const turnId = await current.sendTurn(threadId, 'go')
  return { adapter: current, events, turnId }
}

describe('ACP approval lifecycle', () => {
  it('settles failed prompts and makes the old approval unanswerable', async () => {
    const { adapter, events, turnId } = await startedAdapter('ask')
    const answer = activeRpc().requestPermission('execute')
    activeRpc().rejectPrompt()
    await expect(answer).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
    adapter.respondToApproval('tc-1', 'approve')
    expect(events).toContainEqual({ type: 'approval.resolved', id: 'tc-1' })
    expect(events).toContainEqual({ type: 'turn.completed', turnId, status: 'failed' })
    await expect(adapter.sendTurn('acp-grok-sess-1', 'retry')).resolves.toBeTypeOf('string')
    await adapter.dispose()
  })

  it('keeps “Always this session” itself where the agent has no such answer', async () => {
    const { adapter, events } = await startedAdapter('ask')
    const ask = (command: string, id: string) =>
      activeRpc().requestPermission(
        'execute',
        { toolCallId: id, title: command, rawInput: { command } },
        { always: false },
      )
    const allowed = { outcome: { outcome: 'selected', optionId: 'allow' } }
    const asked = () => events.filter(({ type }) => type === 'approval.requested').length

    const first = ask('npm test', 'one')
    adapter.respondToApproval('one', 'approve-session')
    await expect(first).resolves.toEqual(allowed)
    await expect(ask('npm test', 'two')).resolves.toEqual(allowed)
    expect(asked()).toBe(1)

    // Another command is another question, and one allowed once is asked again.
    const other = ask('npm test -- --force', 'three')
    expect(asked()).toBe(2)
    adapter.respondToApproval('three', 'approve')
    await other
    void ask('npm test -- --force', 'four')
    expect(asked()).toBe(3)

    // A more careful level starts over.
    void adapter.setApproval('ask')
    void ask('npm test', 'five')
    expect(asked()).toBe(4)
    await adapter.dispose()
  })

  it('says the agent is not signed in when only the prompt is refused for a login', async () => {
    // kimi-code 0.29.1 accepts session/new on one sign-in check and refuses
    // the prompt with auth_required when its model provider has no login.
    const { adapter, events, turnId } = await startedAdapter('ask')
    activeRpc().rejectPrompt(new JsonRpcError(-32000, 'Authentication required'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toContainEqual({
      type: 'thread.error',
      threadId: 'acp-grok-sess-1',
      message: expect.stringMatching(/^Grok is not signed in\. .*`grok`/),
    })
    expect(events).toContainEqual({ type: 'turn.completed', turnId, status: 'failed' })
    await adapter.dispose()
  })

  it('says that an agent gave no reason instead of a bare protocol word', async () => {
    const { adapter, events } = await startedAdapter('ask')
    activeRpc().rejectPrompt(new JsonRpcError(-32603, 'Internal error'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toContainEqual({
      type: 'thread.error',
      threadId: 'acp-grok-sess-1',
      message: 'The agent reported “Internal error” and gave no reason.',
    })
    await adapter.dispose()
  })

  it.each([
    ['max_tokens', 'Grok reached the length an answer can have'],
    ['max_turn_requests', 'Grok reached the steps it can take for one message'],
  ])(
    'keeps an answer that ended at a limit (%s) and says so under it',
    async (stopReason, says) => {
      const { adapter, events, turnId } = await startedAdapter('ask')
      activeRpc().resolvePrompt({ stopReason })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(events.filter(({ type }) => type === 'thread.error')).toEqual([])
      expect(events).toContainEqual({
        type: 'item.completed',
        item: expect.objectContaining({
          turnId,
          type: 'notice',
          text: `${says} and stopped here. Send a message to go on.`,
        }),
      })
      expect(events.at(-1)).toMatchObject({ type: 'turn.completed', turnId, status: 'completed' })
      await adapter.dispose()
    },
  )

  it('keeps the words of other refused prompts, including other agent errors', async () => {
    const { adapter, events } = await startedAdapter('ask')
    activeRpc().rejectPrompt(new JsonRpcError(-32603, 'Internal error: OAuth server unreachable'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toContainEqual({
      type: 'thread.error',
      threadId: 'acp-grok-sess-1',
      message: 'Internal error: OAuth server unreachable',
    })
    await adapter.dispose()
  })

  it.each([false, true])(
    'signals transport loss after terminal cleanup (active: %s)',
    async (active) => {
      const current = adapter()
      const events: DomainEvent[] = []
      current.on('event', (event) => events.push(event))
      const disconnected = vi.fn(() => events.slice())
      current.onDisconnected(disconnected)
      await current.startThread('C:\\repo')
      if (active) await current.sendTurn('acp-grok-sess-1', 'go')
      const remote = activeRpc()
      const pending = active ? remote.requestPermission('execute') : undefined
      remote.failTransport!(new Error('process died'))
      remote.failTransport!(new Error('late process failure'))
      remote.rejectPrompt()
      await new Promise((resolve) => setImmediate(resolve))
      if (pending) await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
      expect(disconnected).toHaveBeenCalledOnce()
      expect(disconnected.mock.results[0]!.value).toEqual(events)
      expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(active ? 1 : 0)
      await current.dispose()
    },
  )

  it('does not leave a lasting grant when changing full access to ask', async () => {
    const { adapter, events } = await startedAdapter('full')
    await expect(activeRpc().requestPermission('execute')).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'allow' },
    })
    adapter.setApproval('ask')
    const pending = activeRpc().requestPermission('execute')
    expect(events).toContainEqual(expect.objectContaining({ type: 'approval.requested' }))
    adapter.respondToApproval('tc-1', 'deny')
    await expect(pending).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
    await adapter.dispose()
  })

  it('keeps two pending requests that share a tool call id answerable', async () => {
    const { adapter, events } = await startedAdapter('ask')
    const first = activeRpc().requestPermission('execute')
    const second = activeRpc().requestPermission('execute')

    const ids = events.flatMap((event) =>
      event.type === 'approval.requested' ? [event.request.id] : [],
    )
    expect(ids).toHaveLength(2)
    expect(ids[1]).not.toBe(ids[0])
    adapter.respondToApproval(ids[0]!, 'approve')
    adapter.respondToApproval(ids[1]!, 'deny')
    await expect(first).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    await expect(second).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
    await adapter.dispose()
  })

  it('reserves and cancels a turn while image bytes are pending', async () => {
    const current = adapter()
    const dir = mkdtempSync(join(tmpdir(), 'acp-pending-image-'))
    const image = join(dir, 'frame.png')
    writeFileSync(image, Buffer.from([1, 2, 3]))
    const events: DomainEvent[] = []
    current.on('event', (event) => events.push(event))
    let release!: (value: string) => void
    const delayed = new Promise<string>((resolve) => {
      release = resolve
    })
    try {
      const thread = await current.startThread(dir)
      const reader = vi
        .mocked(readFile)
        .mockClear()
        .mockImplementationOnce(() => delayed)
      const first = current.sendTurn(thread.id, 'first', [image])
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(vi.mocked(readFileSync).mock.calls.filter(([file]) => file === image)).toHaveLength(0)
      expect(reader.mock.calls.filter(([file]) => file === image)).toHaveLength(1)
      await expect(current.sendTurn(thread.id, 'overlap')).rejects.toThrow('running turn')
      await current.interrupt()
      release('AQID')
      await expect(first).rejects.toThrow()
      expect(activeRpc().prompts).toEqual([])
      expect(events.filter((event) => event.type === 'turn.started')).toEqual([])
      await current.sendTurn(thread.id, 'retry', [image, image])
      expect(activeRpc().prompts.at(-1)).toMatchObject({
        prompt: [{ text: 'retry' }, { data: 'AQID' }, { data: 'AQID' }],
      })
    } finally {
      release('AQID')
      await current.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not start a turn when attachment preparation fails', async () => {
    const current = adapter()
    const events: DomainEvent[] = []
    current.on('event', (event) => events.push(event))
    await current.startThread('C:\\repo')

    await expect(
      current.sendTurn('acp-grok-sess-1', 'review', ['preview.png']),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    expect(events).toEqual([])
  })

  it('sends an image as a file link to an agent without image prompts', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'harness-acp-turn-'))
    const image = join(directory, 'shot.png')
    writeFileSync(image, Buffer.from([1, 2]))
    try {
      const current = adapter()
      activeRpc().promptImages = false
      await current.startThread('C:\repo')
      expect(current.capabilities).toMatchObject({ images: false, imageFiles: true })
      await current.sendTurn('acp-grok-sess-1', 'what is this?', [image])
      expect(activeRpc().prompts.at(-1)).toMatchObject({
        prompt: [
          { type: 'text', text: 'what is this?' },
          { type: 'resource_link', name: 'shot.png', uri: pathToFileURL(image).href },
        ],
      })
      activeRpc().resolvePrompt({ stopReason: 'end_turn' })
      await current.dispose()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('answers an abandoned approval with cancelled when the turn ends', async () => {
    const { events, turnId } = await startedAdapter('ask')
    const answered = activeRpc().requestPermission('execute')

    activeRpc().resolvePrompt({ stopReason: 'end_turn' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    await expect(answered).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
    expect(events).toContainEqual(expect.objectContaining({ type: 'approval.resolved' }))
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'turn.completed', turnId, status: 'completed' }),
    )
  })

  it('answers a pending approval with cancelled after Stop sends session/cancel', async () => {
    const { adapter, events, turnId } = await startedAdapter('ask')
    const answered = activeRpc().requestPermission('execute')

    await adapter.interrupt()

    // ACP: the client cancels first, then answers every pending permission
    // request with `cancelled` so the agent can resolve its prompt.
    await expect(answered).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
    expect(activeRpc().wire).toEqual(['session/cancel', 'session/request_permission answer'])
    expect(events).toContainEqual({ type: 'approval.resolved', id: 'tc-1' })

    // A late click on the stale card must not reach the agent.
    adapter.respondToApproval('tc-1', 'approve')
    expect(activeRpc().wire).toHaveLength(2)

    activeRpc().resolvePrompt({ stopReason: 'cancelled' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events.filter((event) => event.type === 'approval.resolved')).toHaveLength(1)
    expect(events).toContainEqual({ type: 'turn.completed', turnId, status: 'interrupted' })
  })

  it.each(['ask', 'full'] as const)(
    'refuses a question that crosses the Stop on its way here (%s)',
    async (approval) => {
      const { adapter, events } = await startedAdapter(approval)
      await adapter.interrupt()

      // Sent before the agent read the Stop: unanswered it would wait on it for good.
      await expect(activeRpc().requestPermission('execute')).resolves.toEqual({
        outcome: { outcome: 'cancelled' },
      })
      expect(events.some((event) => event.type === 'approval.requested')).toBe(false)

      activeRpc().resolvePrompt({ stopReason: 'cancelled' })
      await new Promise((resolve) => setTimeout(resolve, 0))
      await adapter.sendTurn('acp-grok-sess-1', 'again')
      const next = activeRpc().requestPermission('execute')
      if (approval === 'ask') adapter.respondToApproval('tc-1', 'approve')
      await expect(next).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    },
  )

  it('settles text, tool and approval exactly once when the prompt request rejects', async () => {
    const { events, turnId } = await startedAdapter('ask')
    const update = (value: JsonRpcValue) =>
      activeRpc().emitNotification('session/update', { sessionId: 'sess-1', update: value })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial' } })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' answer' } })
    update({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-run',
      status: 'in_progress',
      title: 'pnpm test',
      kind: 'execute',
    })
    const answered = activeRpc().requestPermission('execute')
    await new Promise((resolve) => setTimeout(resolve, 0))
    const settledFrom = events.length

    activeRpc().rejectPrompt(new Error('Internal error: MCP server exited'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    // A frame that arrives after the turn ended must not reopen it.
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late' } })

    // The agent, still blocked on its permission request, hears "cancelled".
    await expect(answered).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
    expect(events).toContainEqual({
      type: 'item.completed',
      item: expect.objectContaining({ type: 'message', text: 'partial answer' }),
    })
    // Every open item and approval is terminal before the turn is, each once,
    // then the reason, then the turn itself — and nothing after it.
    expect(events.slice(settledFrom)).toEqual([
      {
        type: 'item.completed',
        item: expect.objectContaining({ id: 'tc-run', status: 'failed', command: 'pnpm test' }),
      },
      { type: 'approval.resolved', id: expect.any(String) },
      {
        type: 'thread.error',
        threadId: 'acp-grok-sess-1',
        message: 'Internal error: MCP server exited',
      },
      { type: 'turn.completed', turnId, status: 'failed' },
    ])
  })

  it('auto mode waves through reads — mutations naming no project file stay questions', async () => {
    const { events } = await startedAdapter('auto')

    const read = activeRpc().requestPermission('read')
    await expect(read).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'allow' },
    })

    for (const kind of ['execute', 'edit', 'delete', 'move', 'fetch'] as const) {
      void activeRpc().requestPermission(kind)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    const asked = events.filter((event) => event.type === 'approval.requested')
    expect(asked).toHaveLength(5)
  })

  describe('an edit under auto mode', () => {
    const project = () => mkdtempSync(join(tmpdir(), 'acp-auto-edit-'))
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

    it('allows an edit of a project file without asking', async () => {
      const workspace = project()
      try {
        const { adapter, events } = await startedAdapter('auto', workspace)
        const answer = activeRpc().requestPermission('edit', {
          title: 'notes.txt',
          rawInput: { file_path: join(workspace, 'notes.txt'), content: 'one more line\n' },
          locations: [{ path: join(workspace, 'notes.txt') }],
          content: [
            { type: 'diff', path: join(workspace, 'notes.txt'), oldText: 'a\n', newText: 'b\n' },
          ],
        })
        await expect(answer).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'allow' },
        })
        expect(events.some((event) => event.type === 'approval.requested')).toBe(false)
        await adapter.dispose()
      } finally {
        rmSync(workspace, { recursive: true, force: true })
      }
    })

    it('allows a new file named relative to the project', async () => {
      const workspace = project()
      try {
        const { adapter } = await startedAdapter('auto', workspace)
        await expect(
          activeRpc().requestPermission('edit', { rawInput: { path: 'src/new.ts' } }),
        ).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
        await adapter.dispose()
      } finally {
        rmSync(workspace, { recursive: true, force: true })
      }
    })

    it.each([
      [
        'outside the project',
        (workspace: string) => ({ rawInput: { file_path: join(workspace, '..', 'other.txt') } }),
      ],
      [
        'partly outside the project',
        (workspace: string) => ({
          locations: [{ path: join(workspace, 'notes.txt') }],
          content: [
            { type: 'diff', path: join(tmpdir(), 'elsewhere.txt'), oldText: null, newText: 'x' },
          ],
        }),
      ],
      ['without naming a file', () => ({ title: 'Edit' })],
      // A written core.fsmonitor or hook would run a command with no question.
      [
        'of .git/config',
        (workspace: string) => ({ rawInput: { file_path: join(workspace, '.git', 'config') } }),
      ],
      [
        'of .git/hooks/pre-commit',
        (workspace: string) => ({
          locations: [{ path: join(workspace, '.git', 'hooks', 'pre-commit') }],
        }),
      ],
    ])('still asks about an edit %s', async (_case, fields) => {
      const workspace = project()
      try {
        const { adapter, events } = await startedAdapter('auto', workspace)
        void activeRpc().requestPermission('edit', fields(workspace))
        await settled()
        expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(1)
        await adapter.dispose()
      } finally {
        rmSync(workspace, { recursive: true, force: true })
      }
    })

    it('still asks about a project edit when the chat asks first', async () => {
      const workspace = project()
      try {
        const { adapter, events } = await startedAdapter('ask', workspace)
        void activeRpc().requestPermission('edit', {
          rawInput: { file_path: join(workspace, 'notes.txt') },
        })
        await settled()
        expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(1)
        await adapter.dispose()
      } finally {
        rmSync(workspace, { recursive: true, force: true })
      }
    })

    it.each(['delete', 'move'] as const)(
      'still asks about a %s inside the project',
      async (kind) => {
        const workspace = project()
        try {
          const { adapter, events } = await startedAdapter('auto', workspace)
          void activeRpc().requestPermission(kind, {
            locations: [{ path: join(workspace, 'notes.txt') }],
          })
          await settled()
          expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(1)
          await adapter.dispose()
        } finally {
          rmSync(workspace, { recursive: true, force: true })
        }
      },
    )
  })
})

describe('what an ACP permission request asks', () => {
  const asked = (events: DomainEvent[]) =>
    events.flatMap((event) => (event.type === 'approval.requested' ? [event.request] : []))

  // The card and the list of waiting asks read a command ask's words from `command` alone.
  it.each(['fetch', 'other', 'switch_mode', 'read', 'search', 'think', 'execute'] as const)(
    'puts the words of a %s ask where a command card reads them',
    async (kind) => {
      const { adapter, events } = await startedAdapter('ask')
      void activeRpc().requestPermission(kind, { title: 'Fetch: https://example.com' })
      expect(asked(events)).toEqual([
        expect.objectContaining({ kind: 'command', command: 'Fetch: https://example.com' }),
      ])
      await adapter.dispose()
    },
  )

  it.each(['edit', 'delete', 'move'] as const)('names the file of a %s ask', async (kind) => {
    const { adapter, events } = await startedAdapter('ask')
    void activeRpc().requestPermission(kind, { title: 'notes.txt' })
    expect(asked(events)).toEqual([
      expect.objectContaining({ kind: 'file_change', path: 'notes.txt' }),
    ])
    await adapter.dispose()
  })

  it('takes kind and title from the call when the request repeats neither', async () => {
    const { adapter, events } = await startedAdapter('ask')
    activeRpc().sessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      title: 'npm publish',
      kind: 'execute',
      status: 'pending',
    })
    void activeRpc().requestPermission('execute', { title: null, kind: null })
    expect(asked(events)).toEqual([
      expect.objectContaining({ kind: 'command', command: 'npm publish' }),
    ])
    await adapter.dispose()
  })
})

describe('ACP spec-valid null fields', () => {
  it('asks about a permission request whose optional tool fields are null', async () => {
    const { adapter, events } = await startedAdapter('ask')
    let answer: JsonRpcValue | 'unanswered' = 'unanswered'
    void activeRpc()
      .requestPermission('execute', {
        title: 'rm -rf build',
        status: null,
        content: null,
        locations: null,
        rawInput: null,
      })
      .then((result) => (answer = result))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(answer).toBe('unanswered')
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'approval.requested',
        request: expect.objectContaining({ id: 'tc-1', kind: 'command', command: 'rm -rf build' }),
      }),
    )
    await adapter.dispose()
  })

  it('answers a switch_mode permission request under full access', async () => {
    const { adapter } = await startedAdapter('full')
    await expect(activeRpc().requestPermission('switch_mode')).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'allow' },
    })
    await adapter.dispose()
  })

  it('completes a tool call whose updates carry null fields', async () => {
    const { adapter, events, turnId } = await startedAdapter('ask')
    const remote = activeRpc()
    remote.sessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-2',
      title: 'Edit notes.txt',
      kind: 'edit',
      status: 'pending',
      locations: [{ path: 'notes.txt', line: null }],
      rawInput: null,
    })
    remote.sessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-2',
      title: null,
      status: null,
      content: [{ type: 'diff', path: 'notes.txt', oldText: 'old\n', newText: 'new\n' }],
    })
    remote.sessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-2',
      kind: null,
      status: 'completed',
      content: [
        {
          type: 'content',
          content: {
            type: 'resource_link',
            uri: 'file:///notes.txt',
            name: 'notes.txt',
            mimeType: null,
          },
        },
      ],
      locations: null,
    })

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'item.completed',
        item: expect.objectContaining({
          id: 'tc-2',
          turnId,
          type: 'file_change',
          status: 'completed',
          path: 'notes.txt',
          text: expect.stringContaining('-old\n+new'),
        }),
      }),
    )
    await adapter.dispose()
  })
})

describe('an ACP agent that does not answer while a chat starts', () => {
  const resuming = (silent: string) => {
    const current = adapter()
    const remote = activeRpc()
    remote.loadSession = true
    remote.silent.add(silent)
    return { remote, resumed: current.resumeThread('acp-grok-sess-1', 'C:\\repo') }
  }

  it.each(['initialize', 'session/load'])('ends one stuck in %s and says so', async (method) => {
    vi.useFakeTimers()
    try {
      const { remote, resumed } = resuming(method)
      const failed = expect(resumed).rejects.toThrow('Grok did not answer in time. Try again.')
      await vi.advanceTimersByTimeAsync(170_000)
      expect(remote.disposed).toBe(false)
      await vi.advanceTimersByTimeAsync(20_000)
      await failed
      expect(remote.disposed).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends one stuck while a new chat opens', async () => {
    vi.useFakeTimers()
    try {
      const current = adapter()
      const remote = activeRpc()
      remote.silent.add('session/new')
      const failed = expect(current.startThread('C:\\repo')).rejects.toThrow(
        'Grok did not answer in time. Try again.',
      )
      await vi.advanceTimersByTimeAsync(190_000)
      await failed
      expect(remote.disposed).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits as long as one still replays a long chat', async () => {
    vi.useFakeTimers()
    try {
      const { remote, resumed } = resuming('session/load')
      for (let minute = 0; minute < 10; minute++) {
        await vi.advanceTimersByTimeAsync(60_000)
        remote.sessionUpdate({ sessionUpdate: 'user_message_chunk' })
      }
      remote.answer('session/load')
      await expect(resumed).resolves.toMatchObject({ id: 'acp-grok-sess-1' })
      await vi.advanceTimersByTimeAsync(600_000)
      expect(remote.disposed).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a saved chat of an agent that cannot load sessions', () => {
  it('counts as gone, so the chat goes on in a new session', async () => {
    const current = adapter()
    const remote = activeRpc()
    remote.loadSession = false
    await expect(current.resumeThread('acp-grok-sess-1', 'C:\\repo')).rejects.toMatchObject({
      message: 'Grok cannot open a saved session again',
      code: 'provider_session_missing',
    })
    expect(remote.disposed).toBe(true)
  })
})

describe('ACP in-session model selection', () => {
  it('switches the model of a running chat through its config option', async () => {
    rpc = new FakeAcpRpc()
    // The built-in Kimi spec selects its model through a session config option.
    const current = new AcpAdapter('kimi')
    await current.startThread('C:\\repo', { model: 'model-a' })
    const transport = activeRpc()
    vi.mocked(spawnCli).mockClear()

    await current.sendTurn('acp-kimi-sess-1', 'go', [], { model: 'model-b' })

    expect(spawnCli).not.toHaveBeenCalled()
    expect(transport.configOptions).toEqual([
      { sessionId: 'sess-1', configId: 'model', value: 'model-a' },
      { sessionId: 'sess-1', configId: 'model', value: 'model-b' },
    ])
    expect(transport.methods.slice(-2)).toEqual(['session/set_config_option', 'session/prompt'])
  })
})

describe('ACP launch-only settings', () => {
  const launch = (loadSession: boolean) => {
    rpc = new FakeAcpRpc()
    rpc.loadSession = loadSession
    return new AcpAdapter('grok', {
      name: 'Grok',
      command: 'grok',
      provider: 'grok',
      argsFor: ({ model, effort }) => [
        'agent',
        ...(model ? ['--model', model] : []),
        ...(effort ? ['--reasoning-effort', effort] : []),
        'stdio',
      ],
      settings: { model: 'a', effort: 'low' },
    })
  }

  it('relaunches with the new settings and reloads the same session', async () => {
    const current = launch(true)
    await current.startThread('C:\\repo', {})
    expect(vi.mocked(spawnCli).mock.lastCall?.[1]).toEqual([
      'agent',
      '--model',
      'a',
      '--reasoning-effort',
      'low',
      'stdio',
    ])
    const relaunched = new FakeAcpRpc()
    relaunched.loadSession = true
    rpc = relaunched
    vi.mocked(spawnCli).mockClear()

    await current.sendTurn('acp-grok-sess-1', 'go', [], { model: 'b', effort: 'high' })
    expect(vi.mocked(spawnCli).mock.calls.map(([, args]) => args)).toEqual([
      ['agent', '--model', 'b', '--reasoning-effort', 'high', 'stdio'],
    ])
    expect(relaunched.methods).toEqual(['initialize', 'session/load', 'session/prompt'])

    relaunched.resolvePrompt({ stopReason: 'end_turn' })
    await vi.waitFor(() =>
      expect(current.sendTurn('acp-grok-sess-1', 'again', [], { model: 'b' })).resolves.toEqual(
        expect.any(String),
      ),
    )
    expect(spawnCli).toHaveBeenCalledOnce()
  })

  it('does not relaunch a session that was closed while its old process ended', async () => {
    const current = launch(true)
    await current.startThread('C:\\repo', {})
    let ended = () => {}
    const ending = vi
      .spyOn(rpc!, 'dispose')
      .mockReturnValue(new Promise<void>((resolve) => (ended = resolve)))
    vi.mocked(spawnCli).mockClear()

    const sending = expect(
      current.sendTurn('acp-grok-sess-1', 'go', [], { model: 'b' }),
    ).rejects.toThrow('stopped while it was starting')
    await vi.waitFor(() => expect(ending).toHaveBeenCalled())
    void current.dispose()
    ended()
    await sending
    expect(spawnCli).not.toHaveBeenCalled()
  })

  it('refuses a change it cannot apply instead of ignoring it', async () => {
    const current = launch(false)
    await current.startThread('C:\\repo', {})
    await expect(current.sendTurn('acp-grok-sess-1', 'go', [], { effort: 'high' })).rejects.toThrow(
      'Start a new chat to change them',
    )
    expect(current.resumable).toBe(false)
  })
})
