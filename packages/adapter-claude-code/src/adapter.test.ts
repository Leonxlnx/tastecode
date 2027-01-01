import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  ModelInfo,
  McpServerConfig,
  McpServerStatus,
  Options,
  SDKControlInitializeResponse,
  SDKControlInterruptResponse,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKUserMessage,
  SlashCommand,
} from '@anthropic-ai/claude-agent-sdk'
import { methods, type DomainEvent, type Item } from '@harness/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  boundedTaskDescription,
  ClaudeCodeAdapter,
  CLAUDE_CAPABILITIES,
  CLAUDE_MODELS,
  claudeUserMessage,
  startedWithoutText,
} from './adapter.js'
import type { ClaudeQueryFactory, ClaudeQueryRuntime } from './sdk-runtime.js'
import { transcriptEvents } from './history.js'
import { createClaudeMcpBootstrap } from './mcp-bootstrap.js'
import { claudeProjectFolder } from './session-copy.js'
import { Store } from '../../../apps/server/src/store.js'
import { reduce, emptyThread } from '../../../apps/ui/src/engine/lib/thread-store.js'
import { projectThreadItems } from '../../../apps/ui/src/engine/lib/turns.js'

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) }
})
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})

vi.mock('./mcp-bootstrap.js', async (original) => ({
  ...(await original<typeof import('./mcp-bootstrap.js')>()),
  createClaudeMcpBootstrap: vi.fn(async (ids: string[]) => ({
    servers: Object.fromEntries(
      ids.map((id) => [id, { type: 'http' as const, url: 'http://127.0.0.1:49152/bootstrap' }]),
    ),
    close: vi.fn(async () => {}),
  })),
}))

class FakeQuery implements ClaudeQueryRuntime {
  readonly #messages: SDKMessage[] = []
  readonly #waiters: Array<(value: IteratorResult<SDKMessage>) => void> = []
  readonly models: ModelInfo[]
  closed = false
  interrupts = 0
  /** Async messages the CLI reports as surviving the next interrupt; older CLIs send none. */
  stillQueued: string[] | undefined
  readonly modelsSet: Array<string | undefined> = []
  readonly permissionModes: string[] = []
  readonly mcpConfigurations: Record<string, McpServerConfig>[] = []
  mcpServers: Record<string, McpServerConfig>

  constructor(models: ModelInfo[] = [], mcpServers: Record<string, McpServerConfig> = {}) {
    this.models = models
    this.mcpServers = mcpServers
  }

  emitMessage(message: SDKMessage): void {
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value: message, done: false })
    else this.#messages.push(message)
  }

  close(): void {
    this.closed = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true })
  }

  readonly stoppedTasks: string[] = []

  async stopTask(taskId: string): Promise<void> {
    this.stoppedTasks.push(taskId)
  }

  async interrupt(): Promise<SDKControlInterruptResponse | undefined> {
    this.interrupts += 1
    return this.stillQueued && { still_queued: this.stillQueued }
  }

  async setModel(model?: string): Promise<void> {
    this.modelsSet.push(model)
  }

  async setPermissionMode(
    mode: Parameters<ClaudeQueryRuntime['setPermissionMode']>[0],
  ): Promise<void> {
    this.permissionModes.push(mode)
  }

  async supportedModels(): Promise<ModelInfo[]> {
    return this.models
  }

  /** Replaces the status list derived from `mcpServers`, as Claude reports inherited servers. */
  mcpStatus: McpServerStatus[] | undefined
  mcpStatusCalls = 0
  commands: SlashCommand[] = []

  async mcpServerStatus(): Promise<McpServerStatus[]> {
    this.mcpStatusCalls += 1
    if (this.mcpStatus) return this.mcpStatus
    return Object.entries(this.mcpServers).map(([name, config]) => ({
      name,
      status: 'connected',
      config,
      tools: [],
    }))
  }

  async supportedCommands(): Promise<SlashCommand[]> {
    return this.commands
  }

  async setMcpServers(servers: Record<string, McpServerConfig>) {
    this.mcpConfigurations.push(servers)
    this.mcpServers = servers
    return { added: Object.keys(servers), removed: [], errors: {} }
  }

  async initializationResult(): Promise<SDKControlInitializeResponse> {
    return {
      commands: [],
      agents: [],
      output_style: 'default',
      available_output_styles: [],
      models: this.models,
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

function harness(models: ModelInfo[] = []) {
  const inputs: Array<{ prompt: AsyncIterable<SDKUserMessage>; options: Options }> = []
  const queries: FakeQuery[] = []
  const createQuery: ClaudeQueryFactory = (input) => {
    inputs.push(input)
    const query = new FakeQuery(models, input.options.mcpServers)
    queries.push(query)
    return query
  }
  return { createQuery, inputs, queries }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('Claude Agent SDK session', () => {
  it.each([false, true])('detaches after an unexpected stream end (active: %s)', async (active) => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const disconnected = vi.fn(() => events.slice())
    adapter.onDisconnected(disconnected)
    const thread = await adapter.startThread('/repo')
    if (active) await adapter.sendTurn(thread.id, 'Work')
    fake.queries[0]!.close()
    await tick()
    expect(disconnected).toHaveBeenCalledOnce()
    expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(active ? 1 : 0)
    expect(disconnected.mock.results[0]!.value).toEqual(events)
    await adapter.dispose()
    expect(disconnected).toHaveBeenCalledOnce()
  })

  it('names the tool and carries its whole input for generic approvals', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Work')
    const input = { to: 'person@example.test', body: 'x'.repeat(5_000), bcc: 'all@example.test' }
    const pending = fake.inputs[0]!.options.canUseTool!('mcp__mail__send', input, {
      signal: new AbortController().signal,
      toolUseID: 'mail',
    })
    const event = events.find((entry) => entry.type === 'approval.requested')
    if (event?.type !== 'approval.requested') throw new Error('missing approval')
    expect(event.request.reason).toBe(`mcp__mail__send\n${JSON.stringify(input)}`)
    adapter.respondToApproval(event.request.id, 'deny')
    await pending
    await adapter.dispose()
  })

  it('preserves multi-select and stringifies all selected labels for Claude', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Choose')
    const pending = fake.inputs[0]!.options.canUseTool!(
      'AskUserQuestion',
      {
        questions: [
          {
            question: 'constructor',
            multiSelect: true,
            options: [{ label: 'React' }, { label: 'Vue' }],
          },
        ],
      },
      { signal: new AbortController().signal, toolUseID: 'ask' },
    )
    const event = events.find((entry) => entry.type === 'user_input.requested')
    if (event?.type !== 'user_input.requested') throw new Error('missing question')
    expect(event.request.questions[0]).toMatchObject({ id: 'constructor', multiSelect: true })
    adapter.respondToUserInput(event.request.id, { constructor: ['React', 'Vue', 'Other choice'] })
    await expect(pending).resolves.toMatchObject({
      updatedInput: { answers: { constructor: 'React, Vue, Other choice' } },
    })
    await adapter.dispose()
  })

  it.each([false, true])('passes project MCP safely on open (resume: %s)', async (resume) => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const secret = `canary-${crypto.randomUUID()}`
    try {
      const options = {
        mcpServers: [
          {
            id: 'remote',
            enabled: true as const,
            transport: {
              type: 'http' as const,
              url: 'https://example.test/mcp',
              headers: { Authorization: { source: 'credential' as const, credentialRef: 'token' } },
            },
          },
        ],
        mcpCredentials: { token: secret },
      }
      const thread = resume
        ? await adapter.resumeThread('claude-existing', '/repo', options)
        : await adapter.startThread('/repo', options)
      expect(JSON.stringify(fake.inputs[0]!.options.mcpServers)).not.toContain(secret)
      expect(fake.inputs[0]!.options.mcpServers).toEqual({
        remote: { type: 'http', url: 'http://127.0.0.1:49152/bootstrap' },
      })
      expect(Object.values(fake.inputs[0]!.options.env!)).not.toContain(secret)
      expect(fake.queries[0]!.mcpConfigurations).toEqual([
        {
          remote: {
            type: 'http',
            url: 'https://example.test/mcp',
            headers: { Authorization: secret },
          },
        },
      ])
      expect(
        (await vi.mocked(createClaudeMcpBootstrap).mock.results.at(-1)!.value).close,
      ).toHaveBeenCalled()
      await adapter.sendTurn(thread.id, 'Proceed')
      expect(
        (await fake.inputs[0]!.prompt[Symbol.asyncIterator]().next()).value?.message.content,
      ).toEqual([{ type: 'text', text: 'Proceed' }])
    } finally {
      await adapter.dispose()
    }
  })

  it('rejects inherited disable before creating a Claude process', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    await expect(
      adapter.startThread('/repo', { mcpServers: [{ id: 'hidden', enabled: false }] }),
    ).rejects.toThrow('cannot hide an inherited MCP server')
    expect(fake.inputs).toHaveLength(0)
    await adapter.dispose()
  })

  it.each(['initialize', 'factory', 'status', 'configure'] as const)(
    'cleans up a %s failure and redacts the error',
    async (phase) => {
      const fake = harness()
      const secret = `canary-${crypto.randomUUID()}`
      const adapter = new ClaudeCodeAdapter({
        createQuery: (input) => {
          if (phase === 'factory') throw new Error(`cannot continue: ${secret}`)
          const query = fake.createQuery(input) as FakeQuery
          vi.spyOn(
            query,
            phase === 'status'
              ? 'mcpServerStatus'
              : phase === 'configure'
                ? 'setMcpServers'
                : 'initializationResult',
          ).mockRejectedValue(new Error(`cannot continue: ${secret}`))
          return query
        },
      })
      const logs: string[] = []
      adapter.on('log', (line) => logs.push(line))
      try {
        const starting = expect(
          adapter.startThread('/repo', {
            mcpServers: [
              {
                id: 'remote',
                enabled: true,
                transport: {
                  type: 'http',
                  url: 'https://example.test/mcp',
                  headers: { Authorization: { source: 'credential', credentialRef: 'token' } },
                },
              },
            ],
            mcpCredentials: { token: secret },
          }),
        )
        if (phase === 'status' || phase === 'configure') await starting.resolves.toBeDefined()
        else await starting.rejects.toThrow('cannot continue: [REDACTED]')
        if (phase === 'status' || phase === 'configure') {
          // A server that fails does not fail the start: the chat runs and says which one.
          expect(fake.queries[0]!.closed).toBe(false)
          expect(adapter.mcpStartIssue?.servers).toEqual(['remote'])
          expect(adapter.mcpStartIssue?.why).toContain('[REDACTED]')
          expect(adapter.mcpStartIssue?.why).not.toContain(secret)
        } else if (phase !== 'factory') {
          expect(fake.queries[0]!.closed).toBe(true)
          expect(fake.inputs[0]!.options.abortController!.signal.aborted).toBe(true)
          expect((await fake.inputs[0]!.prompt[Symbol.asyncIterator]().next()).done).toBe(true)
        }
        expect(logs.join('\n')).not.toContain(secret)
        expect(
          (await vi.mocked(createClaudeMcpBootstrap).mock.results.at(-1)!.value).close,
        ).toHaveBeenCalled()
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('bounds stalled initialization and clears the session on timeout', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({
      startupTimeoutMs: 20,
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        vi.spyOn(query, 'initializationResult').mockImplementation(() => new Promise(() => {}))
        return query
      },
    })
    await expect(adapter.startThread('/repo')).rejects.toThrow(
      'Claude Code did not start within 1 second. It may be updating, or the computer is busy.',
    )
    expect(fake.queries[0]!.closed).toBe(true)
    await adapter.dispose()
  })

  it('does not blame project MCP servers when Claude Code itself has not answered', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({
      startupTimeoutMs: 20,
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        vi.spyOn(query, 'initializationResult').mockImplementation(() => new Promise(() => {}))
        return query
      },
    })
    try {
      await expect(
        adapter.startThread('/repo', {
          mcpServers: [
            {
              id: 'remote',
              enabled: true,
              transport: { type: 'http', url: 'https://example.test/mcp' },
            },
          ],
        }),
      ).rejects.toThrow('Claude Code did not start within 1 second.')
    } finally {
      await adapter.dispose()
    }
  })

  it('gives a slow Claude Code three minutes to start', async () => {
    vi.useFakeTimers()
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        vi.spyOn(query, 'initializationResult').mockImplementation(() => new Promise(() => {}))
        return query
      },
    })
    try {
      let settled = false
      const starting = adapter.startThread('/repo').finally(() => {
        settled = true
      })
      const failed = expect(starting).rejects.toThrow('Claude Code did not start within 3 minutes.')
      // Starts took over a minute while the machine rendered a video.
      await vi.advanceTimersByTimeAsync(179_999)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await failed
    } finally {
      vi.useRealTimers()
      await adapter.dispose()
    }
  })

  it('cancels a pending open immediately when disposed', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        vi.spyOn(query, 'initializationResult').mockImplementation(() => new Promise(() => {}))
        return query
      },
    })
    const starting = adapter.startThread('/repo')
    const stopped = expect(starting).rejects.toThrow('Claude session is closed')
    await adapter.dispose()
    await stopped
    expect(fake.queries[0]!.closed).toBe(true)
  })

  it.each(['status', 'configure'] as const)(
    'starts without a stalled MCP %s, names it and closes the bootstrap',
    async (phase) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({
        mcpActivateMs: 25,
        createQuery(input) {
          const query = fake.createQuery(input) as FakeQuery
          vi.spyOn(
            query,
            phase === 'status' ? 'mcpServerStatus' : 'setMcpServers',
          ).mockImplementation(() => new Promise(() => {}))
          return query
        },
      })
      try {
        await expect(
          adapter.startThread('/repo', {
            mcpServers: [
              {
                id: 'remote',
                enabled: true,
                transport: { type: 'http', url: 'https://example.test/mcp' },
              },
            ],
          }),
        ).resolves.toBeDefined()
        // Claude Code started: the chat runs, without waiting for the slow server.
        expect(fake.queries[0]!.closed).toBe(false)
        expect(adapter.mcpStartIssue).toEqual({
          servers: ['remote'],
          why: 'not connected after 1 second',
        })
        expect(
          (await vi.mocked(createClaudeMcpBootstrap).mock.results.at(-1)!.value).close,
        ).toHaveBeenCalled()
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('says at the next turn which MCP servers the chat started without', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({
      mcpActivateMs: 25,
      createQuery(input) {
        const query = fake.createQuery(input) as FakeQuery
        vi.spyOn(query, 'mcpServerStatus').mockImplementation(() => new Promise(() => {}))
        return query
      },
    })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo', {
        mcpServers: [
          {
            id: 'figma',
            displayName: 'Figma',
            enabled: true,
            transport: { type: 'http', url: 'https://example.test/mcp' },
          },
        ],
      })
      await adapter.sendTurn(thread.id, 'Work')
      const notices = events.flatMap((event) =>
        event.type === 'item.completed' && event.item.type === 'notice' ? [event.item] : [],
      )
      expect(notices.map((item) => item.text)).toEqual([
        'Started without Figma: it did not answer in time. It is tried again with your next message.',
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('names only the server that could not connect, and tries only that one again', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const reconnected: string[] = []
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const server = (id: string, displayName: string) => ({
      id,
      displayName,
      enabled: true,
      transport: { type: 'http' as const, url: `https://${id}.test/mcp` },
    })
    const down = new Set(['figma'])
    vi.spyOn(FakeQuery.prototype, 'mcpServerStatus').mockImplementation(async function (
      this: FakeQuery,
    ) {
      return Object.entries(this.mcpServers).map(([name, config]) => {
        const handedOver = 'url' in config && !config.url.includes('bootstrap')
        return handedOver && down.has(name)
          ? { name, status: 'failed', error: 'HTTP 401', config }
          : { name, status: 'connected', config, tools: [] }
      })
    })
    try {
      const thread = await adapter.startThread('/repo', {
        mcpServers: [server('syntax', 'Syntax tools'), server('figma', 'Figma')],
      })
      const query = fake.queries[0]!
      Object.assign(query, {
        reconnectMcpServer: async (id: string) => {
          reconnected.push(id)
          throw new Error('HTTP 401')
        },
      })
      expect(adapter.mcpStartIssue).toMatchObject({
        servers: ['figma'],
        why: 'MCP server "figma" could not start: HTTP 401',
      })
      await adapter.sendTurn(thread.id, 'Work')
      const notices = events.flatMap((event) =>
        event.type === 'item.completed' && event.item.type === 'notice' ? [event.item.text] : [],
      )
      expect(notices).toEqual([
        'Started without Figma: it could not connect. It is tried again with your next message.',
      ])
      await tick()
      // The connected server is left alone: nothing is handed over a second time.
      expect(reconnected).toEqual(['figma'])
      expect(query.mcpConfigurations).toHaveLength(1)

      down.clear()
      query.emitMessage(resultMessage(false))
      await tick()
      await adapter.sendTurn(thread.id, 'More')
      await tick()
      expect(adapter.mcpStartIssue).toBeUndefined()
      expect(reconnected).toEqual(['figma'])
    } finally {
      vi.restoreAllMocks()
      await adapter.dispose()
    }
  })

  it('names several missing servers in one line', () => {
    expect(startedWithoutText(['Syntax tools', 'Figma', 'Linear'])).toBe(
      'Started without Syntax tools, Figma and Linear: they did not answer in time. They are tried again with your next message.',
    )
  })

  it('waits for bootstrap cleanup when disposed during bind', async () => {
    const fake = harness()
    let complete!: (value: Awaited<ReturnType<typeof createClaudeMcpBootstrap>>) => void
    const close = vi.fn(async () => {})
    vi.mocked(createClaudeMcpBootstrap).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve
        }),
    )
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const starting = expect(
      adapter.startThread('/repo', {
        mcpServers: [
          {
            id: 'remote',
            enabled: true,
            transport: { type: 'http', url: 'https://example.test/mcp' },
          },
        ],
      }),
    ).rejects.toThrow('Claude session is closed')
    let disposed = false
    const disposing = adapter.dispose().then(() => {
      disposed = true
    })
    await tick()
    expect(disposed).toBe(false)
    complete({
      servers: { remote: { type: 'http', url: 'http://127.0.0.1:49152/bootstrap' } },
      close,
    })
    await disposing
    await starting
    expect(close).toHaveBeenCalled()
    expect(fake.queries).toHaveLength(0)
  })

  it('redacts split process stderr and provider errors at their publication boundaries', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const secret = `canary-${crypto.randomUUID()}`
    const logs: string[] = []
    const events: DomainEvent[] = []
    adapter.on('log', (line) => logs.push(line))
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo', {
        mcpServers: [
          {
            id: 'remote',
            enabled: true,
            transport: {
              type: 'http',
              url: 'https://example.test/mcp',
              headers: { Authorization: { source: 'credential', credentialRef: 'token' } },
            },
          },
        ],
        mcpCredentials: { token: secret },
      })
      const options = fake.inputs[0]!.options
      const child = options.spawnClaudeCodeProcess!({
        command: process.execPath,
        args: [
          '-e',
          "const value=process.env.FIXTURE_TOKEN; process.stderr.write('failure ' + value.slice(0, 9)); setTimeout(()=>process.stderr.end(value.slice(9) + ' tail'), 10)",
        ],
        env: { ...options.env, FIXTURE_TOKEN: secret },
        signal: options.abortController!.signal,
      })
      child.stdout.resume()
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', () => resolve())
      })
      await tick()
      expect(logs.join('')).toContain('[REDACTED]')
      expect(logs.join('')).toContain('tail')
      await adapter.sendTurn(thread.id, 'Fail safely')
      const failure = resultMessage(true)
      if (failure.type !== 'result' || !('errors' in failure))
        throw new Error('Expected an error result fixture')
      fake.queries[0]!.emitMessage({ ...failure, errors: [`request failed: ${secret}`] })
      await tick()
      expect(events).toContainEqual({
        type: 'thread.error',
        threadId: thread.id,
        message: 'request failed: [REDACTED]',
      })
      expect(JSON.stringify({ logs, events })).not.toContain(secret)
    } finally {
      await adapter.dispose()
    }
  })

  it('does not enqueue a turn before startup finishes', async () => {
    const fake = harness()
    let initialized!: () => void
    const adapter = new ClaudeCodeAdapter({
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        const result = query.initializationResult()
        vi.spyOn(query, 'initializationResult').mockImplementation(async () => {
          await new Promise<void>((resolve) => {
            initialized = resolve
          })
          return result
        })
        return query
      },
    })
    try {
      const starting = adapter.startThread('/repo')
      const sessionId = fake.inputs[0]!.options.sessionId!
      let enqueued = false
      const sending = adapter.sendTurn(`claude-${sessionId}`, 'Wait for startup').then(() => {
        enqueued = true
      })
      await tick()
      expect(enqueued).toBe(false)
      initialized()
      await starting
      await sending
      expect(enqueued).toBe(true)
    } finally {
      await adapter.dispose()
    }
  })

  it.each(['model', 'interrupt'] as const)(
    'keeps late %s errors redacted after dispose clears session options',
    async (control) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const secret = `canary-${crypto.randomUUID()}`
      const thread = await adapter.startThread('/repo', {
        mcpServers: [
          {
            id: 'remote',
            enabled: true,
            transport: {
              type: 'http',
              url: 'https://example.test/mcp',
              headers: { Authorization: { source: 'credential', credentialRef: 'token' } },
            },
          },
        ],
        mcpCredentials: { token: secret },
      })
      let fail!: (error: Error) => void
      vi.spyOn(fake.queries[0]!, control === 'model' ? 'setModel' : 'interrupt').mockImplementation(
        () =>
          new Promise((_, reject) => {
            fail = reject
          }),
      )
      if (control === 'interrupt') await adapter.sendTurn(thread.id, 'Begin turn')
      const controlled = expect(
        control === 'model'
          ? adapter.sendTurn(thread.id, 'Change model', [], { model: 'sonnet' })
          : adapter.interrupt(),
      ).rejects.toThrow('late [REDACTED]')
      await tick()
      await adapter.dispose()
      fail(new Error(`late ${secret}`))
      await controlled
    },
  )

  it('declares the controls supplied by the SDK', () => {
    expect(CLAUDE_CAPABILITIES).toMatchObject({
      steer: true,
      interrupt: true,
      approvals: true,
      userInput: true,
      autoReview: true,
      images: true,
    })
  })

  it('keeps one query alive for follow-up turns and applies live model changes', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const thread = await adapter.startThread('/repo', { model: 'opus', effort: 'high' })
    const prompts = fake.inputs[0]!.prompt[Symbol.asyncIterator]()

    await adapter.sendTurn(thread.id, 'First')
    expect((await prompts.next()).value?.message.content).toEqual([{ type: 'text', text: 'First' }])
    fake.queries[0]!.emitMessage(resultMessage(false))
    await tick()

    await adapter.sendTurn(thread.id, 'Second', [], { model: 'sonnet' })
    expect(fake.queries).toHaveLength(1)
    expect(fake.queries[0]!.modelsSet).toEqual(['sonnet'])
    expect((await prompts.next()).value?.message.content).toEqual([
      { type: 'text', text: 'Second' },
    ])
    adapter.dispose()
  })

  it('retries a rejected model transition before enqueuing the prompt', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    try {
      const thread = await adapter.startThread('/repo', { model: 'opus' })
      const setModel = vi
        .spyOn(fake.queries[0]!, 'setModel')
        .mockRejectedValueOnce(new Error('rejected'))
      await expect(adapter.sendTurn(thread.id, 'Retry', [], { model: 'sonnet' })).rejects.toThrow(
        'rejected',
      )
      await adapter.sendTurn(thread.id, 'Retry', [], { model: 'sonnet' })
      expect(setModel).toHaveBeenCalledTimes(2)
      const prompts = fake.inputs[0]!.prompt[Symbol.asyncIterator]()
      expect((await prompts.next()).value?.message.content).toEqual([
        { type: 'text', text: 'Retry' },
      ])
    } finally {
      adapter.dispose()
    }
  })

  it('keeps asking for approval after the SDK rejects full access', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    try {
      const thread = await adapter.startThread('/repo', { approval: 'ask' })
      await adapter.sendTurn(thread.id, 'Work')
      vi.spyOn(fake.queries[0]!, 'setPermissionMode').mockRejectedValueOnce(new Error('rejected'))
      await expect(adapter.setApproval('full')).rejects.toThrow('rejected')
      const events: DomainEvent[] = []
      adapter.on('event', (event) => {
        events.push(event)
        if (event.type === 'approval.requested') adapter.respondToApproval(event.request.id, 'deny')
      })
      const result = await fake.inputs[0]!.options.canUseTool!(
        'Bash',
        { command: 'echo test' },
        {
          signal: new AbortController().signal,
          toolUseID: 'permission-failure',
        },
      )
      expect(result.behavior).toBe('deny')
      expect(events.some((event) => event.type === 'approval.requested')).toBe(true)
    } finally {
      adapter.dispose()
    }
  })

  it('serializes concurrent configuration without losing an access change', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    try {
      const thread = await adapter.startThread('/repo', { model: 'opus', approval: 'ask' })
      let finishModel!: () => void
      vi.spyOn(fake.queries[0]!, 'setModel').mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishModel = resolve
          }),
      )
      const model = adapter.sendTurn(thread.id, 'Work', [], { model: 'sonnet' })
      const approval = adapter.setApproval('full')
      await tick()
      expect(fake.queries[0]!.permissionModes).toEqual([])
      finishModel()
      await Promise.all([model, approval])
      expect(fake.queries[0]!.permissionModes).toEqual(['bypassPermissions'])
      const result = await fake.inputs[0]!.options.canUseTool!(
        'Bash',
        { command: 'echo test' },
        {
          signal: new AbortController().signal,
          toolUseID: 'concurrent',
        },
      )
      expect(result.behavior).toBe('allow')
      await expect(adapter.sendTurn(thread.id, 'Duplicate')).rejects.toThrow('running turn')
    } finally {
      adapter.dispose()
    }
  })

  it('rejects a late permission change after the same adapter is reopened', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    try {
      const thread = await adapter.startThread('/repo', { approval: 'ask' })
      let finish!: () => void
      vi.spyOn(fake.queries[0]!, 'setPermissionMode').mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      const pending = adapter.setApproval('full')
      const rejected = expect(pending).rejects.toThrow('session changed')
      await tick()
      await adapter.dispose()
      await adapter.resumeThread(thread.id, '/repo', { approval: 'ask' })
      finish()
      await rejected
      expect(fake.inputs[1]!.options.permissionMode).toBe('default')
    } finally {
      await adapter.dispose()
    }
  })

  it('signals provider_session_missing instead of silently creating an empty session on missing resume', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        // Captured from claude 2.1.296: a missing or expired session id fails
        // --resume during startup; only the server knows whether the chat had
        // completed turns (handover + notice) or never reached the CLI.
        if (input.options.resume) {
          vi.spyOn(query, 'initializationResult').mockRejectedValue(
            new Error(
              `Claude Code returned an error result: No conversation found with session ID: ${input.options.resume}`,
            ),
          )
        }
        return query
      },
    })
    const sessionId = crypto.randomUUID()
    try {
      await expect(adapter.resumeThread(`claude-${sessionId}`, '/repo')).rejects.toMatchObject({
        code: 'provider_session_missing',
        message: expect.stringContaining('No conversation found with session ID'),
      })
      expect(fake.inputs.map(({ options }) => [options.resume, options.sessionId])).toEqual([
        [sessionId, undefined],
      ])
      expect(fake.queries[0]!.closed).toBe(true)
    } finally {
      await adapter.dispose()
    }
  })

  it('starts no program for a session that was closed while its transcript was read', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const resuming = adapter.resumeThread(`claude-${crypto.randomUUID()}`, '/repo')
    const failed = expect(resuming).rejects.toThrow('Claude session is closed')
    await adapter.dispose()
    await failed
    expect(fake.inputs).toEqual([])
  })

  it('resumes a session started in Code Mode with Code Mode on for that session only', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        // From a Claude Code error report (#2656): resuming a Code Mode session
        // fails during startup unless its env setting is on.
        if (
          input.options.resume &&
          !JSON.stringify(input.options.settings ?? {}).includes('CODE_MODE')
        ) {
          vi.spyOn(query, 'initializationResult').mockRejectedValue(
            new Error(
              "Claude Code returned an error result: Failed to resume session: This session was started in Code Mode (experimental), which is off in this run, so it can't be resumed. To resume it, set CLAUDE_CODE_EXPERIMENTAL_CODE_MODE to 1 in the env block of --settings (the Agent SDK's settings option).",
            ),
          )
        }
        return query
      },
    })
    const sessionId = crypto.randomUUID()
    try {
      const thread = await adapter.resumeThread(`claude-${sessionId}`, '/repo', {
        effort: 'ultracode',
      })

      expect(fake.inputs.map(({ options }) => [options.resume, options.settings])).toEqual([
        [sessionId, { ultracode: true }],
        [sessionId, { ultracode: true, env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } }],
      ])
      expect(fake.queries[0]!.closed).toBe(true)
      // A restart of the same session keeps the setting; the next session never gets it.
      await adapter.prepareTurn(thread.id, { effort: 'high' })
      expect(fake.inputs.map(({ options }) => [options.resume, options.settings])[2]).toEqual([
        sessionId,
        { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } },
      ])
      await adapter.dispose()
      await adapter.startThread('/repo')
      expect(fake.inputs.at(-1)!.options.settings).toBeUndefined()
    } finally {
      await adapter.dispose()
    }
  })

  it.each([
    'Failed to resume session: This session was started by a newer version of Claude Code.',
    'Failed to resume session: This session was started in Code Mode (experimental), which this build does not include.',
  ])('does not start again for another resume refusal: %s', async (refusal) => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        vi.spyOn(query, 'initializationResult').mockRejectedValue(
          new Error(`Claude Code returned an error result: ${refusal}`),
        )
        return query
      },
    })
    try {
      await expect(adapter.resumeThread(`claude-${crypto.randomUUID()}`, '/repo')).rejects.toThrow(
        refusal,
      )
      expect(fake.inputs).toHaveLength(1)
    } finally {
      await adapter.dispose()
    }
  })

  describe('a session carried on from a saved one', () => {
    const SAVED = '44444444-4444-4444-8444-444444444444'
    const savedIn = () => {
      const folder = mkdtempSync(path.join(tmpdir(), 'harness-claude-saved-'))
      mkdirSync(path.join(folder, 'projects', '-elsewhere'), { recursive: true })
      writeFileSync(
        path.join(folder, 'projects', '-elsewhere', `${SAVED}.jsonl`),
        `${JSON.stringify({ type: 'user', uuid: 'u1', sessionId: SAVED, message: { role: 'user', content: 'PLUM-42' } })}\n`,
      )
      return folder
    }

    it("resumes a copy of another account's session in its own folder", async () => {
      const from = savedIn()
      const accountHome = mkdtempSync(path.join(tmpdir(), 'harness-claude-account-'))
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery, accountHome })
      try {
        const thread = await adapter.forkThread(
          '/repo',
          { threadId: `claude-${SAVED}`, accountHome: from },
          { model: 'opus' },
        )

        const sessionId = thread.id.slice('claude-'.length)
        expect(sessionId).not.toBe(SAVED)
        expect(fake.inputs.map(({ options }) => [options.resume, options.sessionId])).toEqual([
          [sessionId, undefined],
        ])
        expect(fake.inputs[0]!.options.model).toBe('opus')
        const copy = path.join(
          accountHome,
          'projects',
          claudeProjectFolder('/repo')!,
          `${sessionId}.jsonl`,
        )
        expect(JSON.parse(readFileSync(copy, 'utf8'))).toMatchObject({ uuid: 'u1', sessionId })
      } finally {
        await adapter.dispose()
      }
    })

    it('fails, rather than start empty, when the copy cannot be resumed, and removes it', async () => {
      const from = savedIn()
      const accountHome = mkdtempSync(path.join(tmpdir(), 'harness-claude-account-'))
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({
        accountHome,
        createQuery: (input) => {
          const query = fake.createQuery(input) as FakeQuery
          vi.spyOn(query, 'initializationResult').mockRejectedValue(
            new Error(
              `Claude Code returned an error result: No conversation found with session ID: ${input.options.resume}`,
            ),
          )
          return query
        },
      })

      await expect(
        adapter.forkThread('/repo', { threadId: `claude-${SAVED}`, accountHome: from }),
      ).rejects.toThrow('No conversation found')
      expect(fake.inputs).toHaveLength(1)
      expect(
        readdirSync(path.join(accountHome, 'projects', claudeProjectFolder('/repo')!)),
      ).toEqual([])
    })

    it('starts nothing when the other folder holds no transcript of the session', async () => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      await expect(
        adapter.forkThread('/repo', {
          threadId: `claude-${SAVED}`,
          accountHome: mkdtempSync(path.join(tmpdir(), 'harness-claude-empty-')),
        }),
      ).rejects.toThrow('Claude Code has no saved conversation to carry on.')
      expect(fake.inputs).toEqual([])
    })
  })

  it('does not reuse a turn identity when a new instance resumes the session', async () => {
    const first = new ClaudeCodeAdapter({ createQuery: harness().createQuery })
    const resumed = new ClaudeCodeAdapter({ createQuery: harness().createQuery })
    try {
      const thread = await first.startThread('/repo')
      const previous = await first.sendTurn(thread.id, 'One')
      first.dispose()
      await resumed.resumeThread(thread.id, '/repo')
      const next = await resumed.sendTurn(thread.id, 'Two')
      expect(next).not.toBe(previous)
      expect(next).toMatch(new RegExp(`^${thread.id}-turn-`))
      const previousStart: DomainEvent = {
        type: 'turn.started',
        turn: { id: previous, threadId: thread.id, status: 'running', createdAt: 1000 },
      }
      const previousEnd: DomainEvent = {
        type: 'turn.completed',
        turnId: previous,
        status: 'completed',
      }
      const resumedStart: DomainEvent = {
        type: 'turn.started',
        turn: { id: next, threadId: thread.id, status: 'running', createdAt: 9000 },
      }
      const state = reduce(reduce(reduce(emptyThread, previousStart), previousEnd), resumedStart)
      expect(state.activeTurn?.startedAt).toBe(9000)
      const items: Item[] = [
        {
          id: 'prompt-1',
          type: 'message',
          role: 'user',
          turnId: previous,
          status: 'completed',
          text: 'One',
          createdAt: 1000,
        },
        {
          id: 'answer-1',
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          turnId: previous,
          status: 'completed',
          text: 'First answer',
          createdAt: 2000,
        },
        {
          id: 'prompt-2',
          type: 'message',
          role: 'user',
          turnId: next,
          status: 'completed',
          text: 'Two',
          createdAt: 9000,
        },
        {
          id: 'answer-2',
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          turnId: next,
          status: 'completed',
          text: 'Second answer',
          createdAt: 10000,
        },
      ]
      const projection = projectThreadItems(items)
      expect(projection.turns).toHaveLength(2)
      expect(projection.presentations.size).toBe(2)
      const store = new Store(':memory:')
      try {
        store.addProject('/repo')
        store.addThread({
          id: thread.id,
          projectPath: '/repo',
          provider: 'claude-code',
          title: 'Resumed test',
        })
        for (const event of [previousStart, previousEnd, resumedStart])
          store.append(thread.id, event)
        expect(store.recoverInterruptedThreads()).toContain(thread.id)
      } finally {
        store.close()
      }
    } finally {
      first.dispose()
      resumed.dispose()
    }
  })

  it('does not persist product-internal background sessions', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    await adapter.startThread('/repo', { ephemeral: true })

    expect(fake.inputs[0]!.options.persistSession).toBe(false)
    adapter.dispose()
  })

  it('starts a toolless writing job without built-in tools or outside MCP servers', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    await adapter.startThread('/repo', { ephemeral: true, toolless: true })

    expect(fake.inputs[0]!.options.tools).toEqual([])
    expect(fake.inputs[0]!.options.strictMcpConfig).toBe(true)
    adapter.dispose()
  })

  it('starts a writing job with every tool once when the CLI refuses a toolless flag, and remembers that CLI', async () => {
    const fake = harness()
    const createQuery: ClaudeQueryFactory = (input) => {
      const query = fake.createQuery(input) as FakeQuery
      // What commander prints for a flag an older Claude CLI does not know.
      if (input.options?.tools !== undefined)
        vi.spyOn(query, 'initializationResult').mockRejectedValue(
          new Error(
            "Claude Code process exited with code 1. stderr: error: unknown option '--tools='\n",
          ),
        )
      return query
    }
    const cliIdentity = () => 'C:\\old\\claude.exe\u0000100\u00001'
    const first = new ClaudeCodeAdapter({ createQuery, cliIdentity })
    await first.startThread('/repo', { ephemeral: true, toolless: true })
    expect(fake.inputs).toHaveLength(2)
    expect(fake.inputs[0]!.options.tools).toEqual([])
    expect(fake.inputs[1]!.options.tools).toBeUndefined()
    expect(fake.inputs[1]!.options.strictMcpConfig).toBeUndefined()
    await first.dispose()

    // The same CLI is not asked again; another (an updated one) is.
    const second = new ClaudeCodeAdapter({ createQuery, cliIdentity })
    await second.startThread('/repo', { ephemeral: true, toolless: true })
    expect(fake.inputs).toHaveLength(3)
    expect(fake.inputs[2]!.options.tools).toBeUndefined()
    await second.dispose()
    const updated = new ClaudeCodeAdapter({
      createQuery: fake.createQuery,
      cliIdentity: () => 'C:\\old\\claude.exe\u0000200\u00002',
    })
    await updated.startThread('/repo', { ephemeral: true, toolless: true })
    expect(fake.inputs[3]!.options.tools).toEqual([])
    await updated.dispose()
  })

  it('starts with every tool too when only stderr says that the CLI refused the flag', async () => {
    const fake = harness()
    const { PassThrough } = await import('node:stream')
    const { EventEmitter } = await import('node:events')
    const spawn = (() => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        pid: undefined,
        killed: false,
        exitCode: 1,
        signalCode: null,
        kill: () => true,
      })
      setTimeout(() => {
        child.stderr.write("error: unknown option '--tools='\n(Did you mean --tool?)\n")
        child.stderr.end()
      }, 0)
      return child
    }) as unknown as NonNullable<
      NonNullable<ConstructorParameters<typeof ClaudeCodeAdapter>[0]>['spawn']
    >
    const adapter = new ClaudeCodeAdapter({
      spawn,
      cliIdentity: () => 'C:\\older\\claude.exe\u0000100\u00001',
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        if (input.options?.tools === undefined) return query
        input.options.spawnClaudeCodeProcess?.({
          command: 'claude',
          args: [],
          env: {},
          signal: new AbortController().signal,
        } as never)
        // The app's own reader has stderr, so the message holds the code alone.
        vi.spyOn(query, 'initializationResult').mockRejectedValue(
          new Error('Claude Code process exited with code 1'),
        )
        return query
      },
    })
    await adapter.startThread('/repo', { ephemeral: true, toolless: true })
    expect(fake.inputs).toHaveLength(2)
    expect(fake.inputs[1]!.options.tools).toBeUndefined()
    await adapter.dispose()
  })

  it('does not retry a toolless start that failed for another reason', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        vi.spyOn(query, 'initializationResult').mockRejectedValue(
          new Error('Claude Code returned an error result: Invalid API key'),
        )
        return query
      },
      cliIdentity: () => 'C:\\any\\claude.exe',
    })
    await expect(adapter.startThread('/repo', { ephemeral: true, toolless: true })).rejects.toThrow(
      'Invalid API key',
    )
    expect(fake.inputs).toHaveLength(1)
    await adapter.dispose()
  })

  it('keeps every tool and the user MCP servers for a chat', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    await adapter.startThread('/repo')

    expect(fake.inputs[0]!.options.tools).toBeUndefined()
    expect(fake.inputs[0]!.options.strictMcpConfig).toBeUndefined()
    adapter.dispose()
  })

  it('always uses the installed Claude CLI instead of the SDK bundled executable', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    await adapter.startThread('/repo')

    expect(fake.inputs[0]!.options.pathToClaudeCodeExecutable).toBe('claude')
    expect(fake.inputs[0]!.options.spawnClaudeCodeProcess).toBeTypeOf('function')
    adapter.dispose()
  })

  it.each([undefined, 'medium', 'high', 'xhigh', 'max'])(
    'keeps a new session when the first turn lowers effort from %s',
    async (effort) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      try {
        const thread = await adapter.startThread('/repo', { effort })
        const sessionId = fake.inputs[0]!.options.sessionId
        await adapter.sendTurn(thread.id, 'Start the design brief', [], { effort: 'low' })

        expect(fake.queries).toHaveLength(2)
        expect(fake.queries[0]!.closed).toBe(true)
        expect(fake.inputs[1]!.options.sessionId).toBe(sessionId)
        expect(fake.inputs[1]!.options.resume).toBeUndefined()
        expect(fake.inputs[1]!.options.effort).toBe('low')
        const prompts = fake.inputs[1]!.prompt[Symbol.asyncIterator]()
        expect((await prompts.next()).value?.message.content).toEqual([
          { type: 'text', text: 'Start the design brief' },
        ])

        fake.queries[1]!.emitMessage(resultMessage(false))
        await tick()
        await adapter.sendTurn(thread.id, 'Build the design', [], { effort: 'high' })
        expect(fake.inputs[2]!.options.resume).toBe('session-1')
        expect(fake.inputs[2]!.options.sessionId).toBeUndefined()
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('preserves saved history when effort changes before the first resumed turn', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    try {
      const thread = await adapter.resumeThread('claude-existing', '/repo', { effort: 'high' })
      await adapter.sendTurn(thread.id, 'Start the design brief', [], { effort: 'low' })

      expect(fake.queries).toHaveLength(2)
      expect(fake.inputs[1]!.options.resume).toBe('existing')
      expect(fake.inputs[1]!.options.sessionId).toBeUndefined()
    } finally {
      await adapter.dispose()
    }
  })

  it('resets resume eligibility when a used adapter opens a new thread', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    try {
      const first = await adapter.startThread('/repo')
      await adapter.sendTurn(first.id, 'One')
      fake.queries[0]!.emitMessage(resultMessage(false))
      await tick()
      await adapter.dispose()

      const next = await adapter.startThread('/repo', { effort: 'high' })
      const sessionId = fake.inputs[1]!.options.sessionId
      await adapter.sendTurn(next.id, 'Start the design brief', [], { effort: 'low' })
      expect(fake.inputs[2]!.options.sessionId).toBe(sessionId)
      expect(fake.inputs[2]!.options.resume).toBeUndefined()
    } finally {
      await adapter.dispose()
    }
  })

  it('resumes through a fresh SDK query when effort changes between turns', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const thread = await adapter.startThread('/repo', { effort: 'low' })
    await adapter.sendTurn(thread.id, 'One')
    fake.queries[0]!.emitMessage(resultMessage(false))
    await tick()

    await adapter.sendTurn(thread.id, 'Think harder', [], { effort: 'high' })
    expect(fake.queries).toHaveLength(2)
    expect(fake.inputs[1]!.options.resume).toBe('session-1')
    expect(fake.inputs[1]!.options.effort).toBe('high')
    adapter.dispose()
  })

  it.each(['factory', 'initialize', 'exit'] as const)(
    'detaches once when an effort restart fails in %s',
    async (phase) => {
      const fake = harness()
      let failing = false
      const adapter = new ClaudeCodeAdapter({
        createQuery: (input) => {
          if (failing && phase === 'factory') throw new Error('Claude could not start')
          const query = fake.createQuery(input) as FakeQuery
          if (failing)
            vi.spyOn(query, 'initializationResult').mockImplementation(async () => {
              if (phase === 'exit') query.close()
              await tick()
              throw new Error('Claude could not start')
            })
          return query
        },
      })
      const disconnected = vi.fn()
      adapter.onDisconnected(disconnected)
      try {
        const thread = await adapter.startThread('/repo', { effort: 'low' })
        await adapter.sendTurn(thread.id, 'Brief')
        fake.queries[0]!.emitMessage(resultMessage(false))
        await tick()

        failing = true
        await expect(adapter.sendTurn(thread.id, 'Build', [], { effort: 'high' })).rejects.toThrow(
          'Claude could not start',
        )
        await tick()
        expect(disconnected).toHaveBeenCalledOnce()
        await expect(adapter.sendTurn(thread.id, 'Again')).rejects.toThrow(
          'Claude session is closed',
        )
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('marks the exit code of a process that ended before it started, and nothing else', async () => {
    const fake = harness()
    let failure = 'Claude Code process exited with code 1'
    const adapter = new ClaudeCodeAdapter({
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        vi.spyOn(query, 'initializationResult').mockRejectedValue(new Error(failure))
        return query
      },
    })
    try {
      const exit = await adapter.startThread('/repo').catch((error: unknown) => error)
      // The words stay the process's own; the server names the chat's agent from the code.
      expect(exit).toBeInstanceOf(Error)
      expect((exit as Error).message).toBe('Claude Code process exited with code 1')
      expect((exit as { startExitCode?: unknown }).startExitCode).toBe(1)

      expect(exit).not.toHaveProperty('startExitDetail')

      // The SDK adds the tail of stderr: its last line goes with the code.
      failure =
        'Claude Code process exited with code 2. stderr: Starting…\nInvalid API key · Please run /login\n'
      const tail = await adapter.startThread('/repo').catch((error: unknown) => error)
      expect(tail).toMatchObject({
        startExitCode: 2,
        startExitDetail: 'Invalid API key · Please run /login',
      })

      failure = 'Claude Code returned an error result: Invalid API key'
      const other = await adapter.startThread('/repo').catch((error: unknown) => error)
      expect(other).toEqual(new Error(failure))
      expect(other).not.toHaveProperty('startExitCode')
    } finally {
      await adapter.dispose()
    }
  })

  it('takes the last stderr line it read itself when the exit message has none', async () => {
    const fake = harness()
    const { PassThrough } = await import('node:stream')
    const { EventEmitter } = await import('node:events')
    const spawn = (() => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        pid: undefined,
        killed: false,
        exitCode: 1,
        signalCode: null,
        kill: () => true,
      })
      setTimeout(() => {
        child.stderr.write('Starting\nInvalid API key · Please run /login\n')
        child.stderr.end()
      }, 0)
      return child
    }) as unknown as ConstructorParameters<typeof ClaudeCodeAdapter>[0] extends infer O
      ? O extends { spawn?: infer S }
        ? S
        : never
      : never
    const adapter = new ClaudeCodeAdapter({
      spawn,
      createQuery: (input) => {
        const query = fake.createQuery(input) as FakeQuery
        input.options?.spawnClaudeCodeProcess?.({
          command: 'claude',
          args: [],
          env: {},
          signal: new AbortController().signal,
        } as never)
        vi.spyOn(query, 'initializationResult').mockRejectedValue(
          new Error('Claude Code process exited with code 1'),
        )
        return query
      },
    })
    try {
      const exit = await adapter.startThread('/repo').catch((error: unknown) => error)
      expect(exit).toMatchObject({
        message: 'Claude Code process exited with code 1',
        startExitCode: 1,
        startExitDetail: 'Invalid API key · Please run /login',
      })
    } finally {
      await adapter.dispose()
    }
  })

  it('streams assistant text through one started/delta/completed lifecycle', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Answer')
    const query = fake.queries[0]!
    query.emitMessage(
      streamEvent('wire-2', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '', citations: null },
      }),
    )
    query.emitMessage(
      streamEvent('wire-3', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Hello' },
      }),
    )
    query.emitMessage(streamEvent('wire-4', { type: 'content_block_stop', index: 0 }))
    await tick()

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'item.started' }),
        expect.objectContaining({ type: 'item.delta', textDelta: 'Hello' }),
        expect.objectContaining({
          type: 'item.completed',
          item: expect.objectContaining({ text: 'Hello' }),
        }),
      ]),
    )
    adapter.dispose()
  })

  it('closes unfinished stream blocks before the turn result', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Answer')
    const query = fake.queries[0]!
    query.emitMessage(
      streamEvent('wire-text', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: 'partial', citations: null },
      }),
    )
    query.emitMessage(
      streamEvent('wire-tool', {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
      }),
    )
    query.emitMessage(resultMessage(true))
    await tick()

    const terminal = events.findIndex((event) => event.type === 'turn.completed')
    const completed = events.filter((event) => event.type === 'item.completed')
    expect(completed).toHaveLength(2)
    expect(completed.every((event) => event.item.status === 'failed')).toBe(true)
    expect(events.lastIndexOf(completed[1]!)).toBeLessThan(terminal)
    adapter.dispose()
  })

  it("names an edit's file while the rest of its input still streams", async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Write it')
    const query = fake.queries[0]!
    query.emitMessage(
      streamEvent('wire-w0', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'w1', name: 'Write', input: {} },
      }),
    )
    // The pieces as Claude sends them (fixtures/subagent-claude-2.1.296.jsonl): the path's
    // closing quote arrives in the third, the file's text after it.
    const pieces = [
      '',
      '{"file_path": "C:\\\\site\\\\ind',
      'ex.html", "content": "<!doctype',
      ' html>\\n',
    ]
    const started = () =>
      events.filter(
        (event): event is Extract<DomainEvent, { type: 'item.started' }> =>
          event.type === 'item.started' && event.item.id === 'w1-call',
      )
    for (const [n, piece] of pieces.entries()) {
      query.emitMessage(
        streamEvent(`wire-w${n + 1}`, {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: piece },
        }),
      )
      await tick()
      // Named once, on the piece that closed the path, never before and never again.
      expect(started()).toHaveLength(n < 2 ? 1 : 2)
    }
    expect(started()[0]!.item).toMatchObject({ type: 'file_change', path: '' })
    expect(started()[1]!.item).toMatchObject({
      type: 'file_change',
      status: 'started',
      path: 'C:\\site\\index.html',
    })
    // A Write of a file that isn't there reads as a new file from its first moment.
    expect(started()[0]!.item.text).toContain('--- /dev/null')
    expect(started()[1]!.item.text).toContain('+++ b/C:\\site\\index.html')
    expect(started()[1]!.item.linesAdded).toBe(0)
    adapter.dispose()
  })

  it('names a Write over a file that is there as an edit, with nothing counted yet', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Write it')
    const query = fake.queries[0]!
    const there = JSON.stringify(fileURLToPath(import.meta.url))
    query.emitMessage(
      streamEvent('wire-x0', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'x1', name: 'Write', input: {} },
      }),
    )
    query.emitMessage(
      streamEvent('wire-x1', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: `{"file_path": ${there}, "content": "a` },
      }),
    )
    await tick()
    const last = events.filter((event) => event.type === 'item.started').at(-1)
    expect(last).toMatchObject({
      item: { type: 'file_change', path: fileURLToPath(import.meta.url) },
    })
    expect((last as { item: Item }).item.text).toBeUndefined()
    adapter.dispose()
  })

  it('bridges SDK permission requests to TasteCode approvals', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo', { approval: 'ask' })
    await adapter.sendTurn(thread.id, 'Run it')
    const canUseTool = fake.inputs[0]!.options.canUseTool!
    const pending = canUseTool(
      'Bash',
      { command: 'npm test' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-1',
        title: 'Claude wants to run npm test',
      },
    )
    const request = events.find((event) => event.type === 'approval.requested')
    expect(request).toMatchObject({
      type: 'approval.requested',
      request: { kind: 'command', command: 'npm test', reason: 'Claude wants to run npm test' },
    })
    if (request?.type !== 'approval.requested') throw new Error('approval request missing')
    adapter.respondToApproval(request.request.id, 'approve')
    await expect(pending).resolves.toMatchObject({
      behavior: 'allow',
      updatedInput: { command: 'npm test' },
      toolUseID: 'tool-1',
    })
    adapter.dispose()
  })

  it('logs a redacted approval abort failure without ending the active turn', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    const logs: string[] = []
    const secret = `canary-${crypto.randomUUID()}`
    adapter.on('event', (event) => events.push(event))
    adapter.on('log', (line) => logs.push(line))
    try {
      const thread = await adapter.startThread('/repo', {
        approval: 'ask',
        mcpServers: [
          {
            id: 'remote',
            enabled: true,
            transport: {
              type: 'http',
              url: 'https://example.test/mcp',
              headers: { Authorization: { source: 'credential', credentialRef: 'token' } },
            },
          },
        ],
        mcpCredentials: { token: secret },
      })
      const turnId = await adapter.sendTurn(thread.id, 'Run it')
      const interrupt = vi
        .spyOn(fake.queries[0]!, 'interrupt')
        .mockRejectedValueOnce(new Error(`cannot stop: ${secret}`))
      const pending = fake.inputs[0]!.options.canUseTool!(
        'Bash',
        { command: 'npm test' },
        { signal: new AbortController().signal, toolUseID: 'abort-failure' },
      )
      const request = events.find((event) => event.type === 'approval.requested')
      if (request?.type !== 'approval.requested') throw new Error('approval request missing')

      adapter.respondToApproval(request.request.id, 'abort')
      await expect(pending).resolves.toMatchObject({ behavior: 'deny', interrupt: true })
      await tick()

      expect(interrupt).toHaveBeenCalledTimes(1)
      expect(logs).toContain('Could not stop Claude: cannot stop: [REDACTED]')
      expect(JSON.stringify({ events, logs })).not.toContain(secret)
      expect(events.filter((event) => event.type === 'approval.resolved')).toEqual([
        { type: 'approval.resolved', id: request.request.id },
      ])
      expect(
        events.filter((event) => event.type === 'thread.error' || event.type === 'turn.completed'),
      ).toEqual([])
      await expect(adapter.sendTurn(thread.id, 'Too soon')).rejects.toThrow('running turn')

      fake.queries[0]!.emitMessage(resultMessage(false))
      await tick()
      expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
        expect.objectContaining({ turnId }),
      ])
      await expect(adapter.sendTurn(thread.id, 'Next turn')).resolves.toBeTypeOf('string')
    } finally {
      await adapter.dispose()
    }
  })

  it('round-trips AskUserQuestion answers using the question text as Claude expects', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Choose')
    const pending = fake.inputs[0]!.options.canUseTool!(
      'AskUserQuestion',
      {
        questions: [
          {
            header: 'Framework',
            question: 'Which framework?',
            options: [{ label: 'React', description: 'Use React' }],
          },
        ],
      },
      { signal: new AbortController().signal, toolUseID: 'ask-1' },
    )
    const request = events.find((event) => event.type === 'user_input.requested')
    expect(request).toMatchObject({
      type: 'user_input.requested',
      request: { questions: [{ id: 'Which framework?', question: 'Which framework?' }] },
    })
    if (request?.type !== 'user_input.requested') throw new Error('question request missing')
    adapter.respondToUserInput(request.request.id, { 'Which framework?': ['React'] })
    await expect(pending).resolves.toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Which framework?': 'React' } },
    })
    adapter.dispose()
  })

  it('uses SDK control calls for interruption and permission-mode changes', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Work')
    await adapter.setApproval('full')
    await adapter.interrupt()
    expect(fake.queries[0]!.permissionModes).toEqual(['bypassPermissions'])
    expect(fake.queries[0]!.interrupts).toBe(1)
    adapter.dispose()
  })

  describe('a mode change while requests wait', () => {
    const ask = (fake: ReturnType<typeof harness>, tool: string, id: string, agentID?: string) =>
      fake.inputs[0]!.options.canUseTool!(
        tool,
        tool === 'AskUserQuestion'
          ? { questions: [{ header: 'Kind', question: 'Which kind?', options: [{ label: 'A' }] }] }
          : { pattern: '**/x/**' },
        {
          signal: new AbortController().signal,
          toolUseID: id,
          ...(agentID ? { agentID } : {}),
        },
      )

    it('allows the waiting approvals when Full access is chosen, and leaves a question alone', async () => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.startThread('/repo', { approval: 'ask' })
        await adapter.sendTurn(thread.id, 'Work')
        const search = ask(fake, 'Glob', 'tool-1')
        const sub = ask(fake, 'Bash', 'tool-2', 'agent-7')
        const question = ask(fake, 'AskUserQuestion', 'tool-3')
        const asked = events.flatMap((event) =>
          event.type === 'approval.requested' ? [event.request.id] : [],
        )
        expect(asked).toHaveLength(2)

        await adapter.setApproval('full')

        await expect(search).resolves.toMatchObject({ behavior: 'allow', toolUseID: 'tool-1' })
        await expect(sub).resolves.toMatchObject({ behavior: 'allow', toolUseID: 'tool-2' })
        expect(events.filter((event) => event.type === 'approval.resolved')).toEqual(
          asked.map((id) => ({ type: 'approval.resolved', id, by: 'mode', mode: 'full' })),
        )
        // The question still waits for the person.
        expect(events.some((event) => event.type === 'user_input.resolved')).toBe(false)
        let settled = false
        void question.then(() => (settled = true))
        await tick()
        expect(settled).toBe(false)
      } finally {
        adapter.dispose()
      }
    })

    it.each(['ask', 'auto', 'auto-review'] as const)(
      'answers nothing when %s is chosen: Claude decides there, and it already asked',
      async (mode) => {
        const fake = harness()
        const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
        const events: DomainEvent[] = []
        adapter.on('event', (event) => events.push(event))
        try {
          const thread = await adapter.startThread('/repo', { approval: 'ask' })
          await adapter.sendTurn(thread.id, 'Work')
          void ask(fake, 'Edit', 'tool-1')
          await adapter.setApproval(mode)
          await tick()
          expect(events.some((event) => event.type === 'approval.resolved')).toBe(false)
        } finally {
          adapter.dispose()
        }
      },
    )

    it('answers nothing when Claude refuses the new mode', async () => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.startThread('/repo', { approval: 'ask' })
        await adapter.sendTurn(thread.id, 'Work')
        void ask(fake, 'Bash', 'tool-1')
        vi.spyOn(fake.queries[0]!, 'setPermissionMode').mockRejectedValueOnce(new Error('no'))
        await expect(adapter.setApproval('full')).rejects.toThrow('no')
        await tick()
        expect(events.some((event) => event.type === 'approval.resolved')).toBe(false)
      } finally {
        adapter.dispose()
      }
    })

    it('asks again from the next request on after a stricter mode, keeping what was allowed', async () => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.startThread('/repo', { approval: 'full' })
        await adapter.sendTurn(thread.id, 'Work')
        await expect(ask(fake, 'Bash', 'tool-1')).resolves.toMatchObject({ behavior: 'allow' })
        await adapter.setApproval('ask')
        void ask(fake, 'Bash', 'tool-2')
        expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(1)
        expect(events.some((event) => event.type === 'approval.resolved')).toBe(false)
      } finally {
        adapter.dispose()
      }
    })

    it('does not take its mode from what Claude reports about itself', async () => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.startThread('/repo', { approval: 'ask' })
        await adapter.sendTurn(thread.id, 'Work')
        // A status frame from the CLI (or anything that writes like one) naming another mode.
        fake.queries[0]!.emitMessage({
          type: 'system',
          subtype: 'status',
          status: null,
          permissionMode: 'bypassPermissions',
          uuid: 'u-1',
          session_id: 's-1',
        } as unknown as SDKMessage)
        await tick()
        void ask(fake, 'Bash', 'tool-1')
        expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(1)
        expect(events.some((event) => event.type === 'approval.resolved')).toBe(false)
      } finally {
        adapter.dispose()
      }
    })
  })

  it('ends a stopped tool call as interrupted without a diagnostic error', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Run tests')
    await adapter.interrupt()
    fake.queries[0]!.emitMessage({
      ...(resultMessage(true) as object),
      terminal_reason: 'aborted_tools',
      errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use'],
    } as SDKMessage)
    await tick()
    expect(events.find((event) => event.type === 'turn.completed')).toMatchObject({
      status: 'interrupted',
    })
    expect(events.filter((event) => event.type === 'thread.error')).toEqual([])
    adapter.dispose()
  })

  // From a Claude Code 2.1.333 error report (#2658): a run that ended without an answer
  // gives an error result whose only error is Claude Code's own diagnostic line.
  const diagnosticResult = (terminalReason: string, errors: string[] = []) =>
    ({
      ...(resultMessage(true) as object),
      terminal_reason: terminalReason,
      errors: [
        '[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null',
        ...errors,
      ],
    }) as SDKMessage

  it.each([
    ['aborted_streaming', 'interrupted', []],
    ['aborted_tools', 'interrupted', []],
    ['completed', 'failed', ['Claude Code ended the turn without an answer.']],
  ] as const)(
    'never shows the diagnostic of a turn that ended %s without Stop',
    async (terminalReason, status, shown) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      const logs: string[] = []
      adapter.on('event', (event) => events.push(event))
      adapter.on('log', (line) => logs.push(line))
      try {
        const thread = await adapter.startThread('/repo')
        await adapter.sendTurn(thread.id, 'Run tests')
        fake.queries[0]!.emitMessage(diagnosticResult(terminalReason))
        await tick()
        expect(events.find((event) => event.type === 'turn.completed')).toMatchObject({ status })
        expect(
          events.flatMap((event) => (event.type === 'thread.error' ? [event.message] : [])),
        ).toEqual(shown)
        expect(logs.some((line) => line.includes('[ede_diagnostic] result_type=user'))).toBe(true)
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('shows an error entry that is not text instead of failing on it', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo')
      await adapter.sendTurn(thread.id, 'Run tests')
      fake.queries[0]!.emitMessage({
        ...(resultMessage(true) as object),
        errors: [42],
      } as unknown as SDKMessage)
      await tick()
      expect(events.find((event) => event.type === 'turn.completed')).toMatchObject({
        status: 'failed',
      })
      expect(
        events.flatMap((event) => (event.type === 'thread.error' ? [event.message] : [])),
      ).toEqual(['42'])
    } finally {
      await adapter.dispose()
    }
  })

  it('shows the real errors of a failed turn without its diagnostic line', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo')
      await adapter.sendTurn(thread.id, 'Run tests')
      fake.queries[0]!.emitMessage(diagnosticResult('model_error', ['API Error: 529 Overloaded']))
      await tick()
      expect(events.find((event) => event.type === 'turn.completed')).toMatchObject({
        status: 'failed',
      })
      expect(
        events.flatMap((event) => (event.type === 'thread.error' ? [event.message] : [])),
      ).toEqual(['API Error: 529 Overloaded'])
    } finally {
      await adapter.dispose()
    }
  })

  it.each(['receipt first', 'result first'] as const)(
    'keeps a stopped turn open for a steer that outlives it (%s)',
    async (order) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      const logs: string[] = []
      adapter.on('event', (event) => events.push(event))
      adapter.on('log', (line) => logs.push(line))
      try {
        const thread = await adapter.startThread('/repo')
        const query = fake.queries[0]!
        const prompts = fake.inputs[0]!.prompt[Symbol.asyncIterator]()
        const first = await adapter.sendTurn(thread.id, 'A')
        await prompts.next()
        await adapter.steer(thread.id, 'B')
        const steer = (await prompts.next()).value!
        // The SDK documents that queued async messages survive an interrupt and run next.
        const stopped = { ...(resultMessage(true) as object), errors: ['aborted'] } as SDKMessage
        if (order === 'receipt first') {
          query.stillQueued = [steer.uuid!]
          await adapter.interrupt()
          query.emitMessage(stopped)
        } else {
          let receipt!: (value: SDKControlInterruptResponse) => void
          vi.spyOn(query, 'interrupt').mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                receipt = resolve
              }),
          )
          const stopping = adapter.interrupt()
          query.emitMessage(stopped)
          await tick()
          receipt({ still_queued: [steer.uuid!] })
          await stopping
        }
        await tick()
        await expect(adapter.sendTurn(thread.id, 'C')).rejects.toThrow('running turn')

        query.emitMessage(assistantMessage('message-b', 'Answer to B'))
        query.emitMessage(resultMessage(false))
        await tick()
        const next = await adapter.sendTurn(thread.id, 'C')
        query.emitMessage(assistantMessage('message-c', 'Answer to C'))
        query.emitMessage(resultMessage(false))
        await tick()

        expect(
          events.flatMap((event) =>
            event.type === 'item.completed' && event.item.type === 'message'
              ? [{ turnId: event.item.turnId, text: event.item.text }]
              : [],
          ),
        ).toEqual([
          { turnId: first, text: 'Answer to B' },
          { turnId: next, text: 'Answer to C' },
        ])
        expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(2)
        expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
          { type: 'turn.completed', turnId: first, status: 'completed' },
          { type: 'turn.completed', turnId: next, status: 'completed' },
        ])
        expect(events.filter((event) => event.type === 'thread.error')).toEqual([])
        expect(logs.filter((line) => line.includes('outside an active turn'))).toEqual([])
      } finally {
        await adapter.dispose()
      }
    },
  )

  it.each(['without Stop', 'with Stop after the steer started'] as const)(
    'keeps a steered turn open until the steer has run (%s)',
    async (variant) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.startThread('/repo')
        const query = fake.queries[0]!
        const prompts = fake.inputs[0]!.prompt[Symbol.asyncIterator]()
        query.emitMessage(initMessage(['interrupt_receipt_v1', 'msg_lifecycle_v1']))
        const first = await adapter.sendTurn(thread.id, 'A')
        const prompt = (await prompts.next()).value!
        await adapter.steer(thread.id, 'B')
        const steer = (await prompts.next()).value!
        // Captured order: the steer cuts run A short, and A's result comes before A's cancel
        // and before the steer starts. A Stop sent after that start finds nothing queued.
        query.emitMessage(lifecycle(steer.uuid!, 'queued'))
        query.emitMessage(assistantMessage('message-a', 'Story'))
        query.emitMessage(resultMessage(false))
        query.emitMessage(lifecycle(prompt.uuid!, 'cancelled'))
        query.emitMessage(lifecycle(steer.uuid!, 'started'))
        await tick()
        await expect(adapter.sendTurn(thread.id, 'C')).rejects.toThrow('running turn')
        if (variant === 'without Stop') {
          query.emitMessage(assistantMessage('message-b', 'Answer to B'))
          query.emitMessage(resultMessage(false))
        } else {
          query.stillQueued = []
          await adapter.interrupt()
          query.emitMessage({
            ...(resultMessage(true) as object),
            errors: ['aborted'],
          } as SDKMessage)
        }
        query.emitMessage(lifecycle(steer.uuid!, 'completed'))
        await tick()
        const next = await adapter.sendTurn(thread.id, 'C')
        query.emitMessage(assistantMessage('message-c', 'Answer to C'))
        query.emitMessage(resultMessage(false))
        await tick()

        expect(messageTexts(events)).toEqual([
          { turnId: first, text: 'Story' },
          ...(variant === 'without Stop' ? [{ turnId: first, text: 'Answer to B' }] : []),
          { turnId: next, text: 'Answer to C' },
        ])
        expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(2)
        expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
          {
            type: 'turn.completed',
            turnId: first,
            status: variant === 'without Stop' ? 'completed' : 'interrupted',
          },
          { type: 'turn.completed', turnId: next, status: 'completed' },
        ])
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('ends a held turn when its waiting steer is cancelled without a run', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo')
      const query = fake.queries[0]!
      const prompts = fake.inputs[0]!.prompt[Symbol.asyncIterator]()
      query.emitMessage(initMessage(['msg_lifecycle_v1']))
      const first = await adapter.sendTurn(thread.id, 'A')
      await prompts.next()
      await adapter.steer(thread.id, 'B')
      const steer = (await prompts.next()).value!
      query.emitMessage(lifecycle(steer.uuid!, 'queued'))
      query.emitMessage(resultMessage(false))
      await tick()
      expect(events.filter((event) => event.type === 'turn.completed')).toEqual([])

      query.emitMessage(lifecycle(steer.uuid!, 'cancelled'))
      await tick()
      expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
        { type: 'turn.completed', turnId: first, status: 'completed' },
      ])
      await expect(adapter.sendTurn(thread.id, 'C')).resolves.toBeTypeOf('string')
    } finally {
      await adapter.dispose()
    }
  })

  it('opens a turn for output that arrives after its own turn ended', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo')
      const query = fake.queries[0]!
      const first = await adapter.sendTurn(thread.id, 'A')
      await adapter.steer(thread.id, 'B')
      // An older CLI sends no interrupt receipt, so nothing says the steer still runs.
      await adapter.interrupt()
      query.emitMessage({ ...(resultMessage(true) as object), errors: ['aborted'] } as SDKMessage)
      query.emitMessage(
        streamEvent('wire-b', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: 'Answer to B', citations: null },
        }),
      )
      query.emitMessage(streamEvent('wire-b-stop', { type: 'content_block_stop', index: 0 }))
      await tick()
      await expect(adapter.sendTurn(thread.id, 'C')).rejects.toThrow('running turn')
      query.emitMessage(resultMessage(false))
      await tick()

      const started = events.flatMap((event) =>
        event.type === 'turn.started' ? [event.turn.id] : [],
      )
      expect(started).toHaveLength(2)
      expect(started[0]).toBe(first)
      expect(events).toContainEqual({
        type: 'item.completed',
        item: expect.objectContaining({ turnId: started[1], text: 'Answer to B' }),
      })
      expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
        { type: 'turn.completed', turnId: first, status: 'interrupted' },
        { type: 'turn.completed', turnId: started[1], status: 'completed' },
      ])
      await expect(adapter.sendTurn(thread.id, 'C')).resolves.toBeTypeOf('string')
    } finally {
      await adapter.dispose()
    }
  })

  it('still reports a real error when the stop request itself failed', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Run tests')
    vi.spyOn(fake.queries[0]!, 'interrupt').mockRejectedValueOnce(new Error('control failed'))
    await expect(adapter.interrupt()).rejects.toThrow('control failed')
    fake.queries[0]!.emitMessage({
      ...(resultMessage(true) as object),
      errors: ['API error: overloaded'],
    } as SDKMessage)
    await tick()
    expect(events.find((event) => event.type === 'turn.completed')).toMatchObject({
      status: 'failed',
    })
    expect(events.find((event) => event.type === 'thread.error')).toMatchObject({
      message: 'API error: overloaded',
    })
    adapter.dispose()
  })

  describe('when Claude Code goes on with another model after a refusal', () => {
    const fallback = (fields: object = {}) =>
      ({
        type: 'system',
        subtype: 'model_refusal_fallback',
        trigger: 'refusal',
        direction: 'retry',
        scope: 'session',
        original_model: 'claude-fable-5-1',
        fallback_model: 'claude-opus-5-5-20261001',
        request_id: null,
        content: 'Fable 5.1 declined this message. Switched to Opus 5.5.',
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
        ...fields,
      }) as unknown as SDKMessage

    async function refused(message: SDKMessage) {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      const switched: object[] = []
      adapter.on('event', (event) => events.push(event))
      adapter.on('modelSwitched', (model) => switched.push(model))
      const thread = await adapter.startThread('/repo', { model: 'claude-fable-5-1' })
      const turnId = await adapter.sendTurn(thread.id, 'Hello', [], { model: 'claude-fable-5-1' })
      const query = fake.queries[0]!
      query.emitMessage(message)
      query.emitMessage(assistantMessage('answer', 'Hi'))
      query.emitMessage(resultMessage(false))
      await tick()
      return { adapter, query, thread, turnId, switched, notices: () => noticeTexts(events) }
    }

    it('says so and lets the earlier model be chosen again', async () => {
      const { adapter, query, thread, turnId, switched, notices } = await refused(fallback())
      expect(notices()).toEqual([
        { turnId, text: 'Fable 5.1 declined this message. Switched to Opus 5.5.' },
      ])
      expect(switched).toEqual([
        { id: 'claude-opus-5-5-20261001', family: 'claude-opus', generation: '5.5' },
      ])
      expect(query.modelsSet).toEqual([])
      await adapter.sendTurn(thread.id, 'Again', [], { model: 'claude-fable-5-1' })
      expect(query.modelsSet).toEqual(['claude-fable-5-1'])
      await adapter.dispose()
    })

    it('names the new model itself when Claude Code gives no words', async () => {
      const { adapter, notices } = await refused(fallback({ content: '', scope: undefined }))
      expect(notices().map(({ text }) => text)).toEqual(['Claude goes on with Opus 5.5.'])
      await adapter.dispose()
    })

    it('keeps quiet about one answer of a helper', async () => {
      const { adapter, query, thread, switched, notices } = await refused(
        fallback({ scope: 'local' }),
      )
      expect(notices()).toEqual([])
      expect(switched).toEqual([])
      await adapter.sendTurn(thread.id, 'Again', [], { model: 'claude-fable-5-1' })
      expect(query.modelsSet).toEqual([])
      await adapter.dispose()
    })
  })

  describe('when a request is refused and no other model takes over', () => {
    const words = 'Safeguards flagged this message. Reword it or start a new chat.'
    const refusal = (fields: object = {}) =>
      ({
        type: 'system',
        subtype: 'model_refusal_no_fallback',
        original_model: 'claude-fable-5-1',
        request_id: null,
        api_refusal_explanation: 'The request looks like a biology task.',
        content: words,
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
        ...fields,
      }) as unknown as SDKMessage
    const error = (text: string) => apiErrorMessage(text, 'invalid_request')
    const general = 'API Error: 400 The request was refused'

    it.each([
      ['its words beside a general error', [refusal(), error(general)], [words]],
      ['its words after a general error', [error(general), refusal()], [words]],
      ['nothing new after an error with its words', [error(`API Error: ${words}`), refusal()], []],
      ['nothing new before an error with its words', [refusal(), error(words)], []],
      [
        'the explanation when it has no words',
        [refusal({ content: '' }), error(general)],
        ['The request looks like a biology task.'],
      ],
      [
        'nothing without either',
        [refusal({ content: '', api_refusal_explanation: null }), error(general)],
        [],
      ],
    ] as const)('says %s', async (_case, messages, expected) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      const switched: object[] = []
      adapter.on('event', (event) => events.push(event))
      adapter.on('modelSwitched', (model) => switched.push(model))
      try {
        const thread = await adapter.startThread('/repo')
        const turnId = await adapter.sendTurn(thread.id, 'Hello')
        for (const message of messages) fake.queries[0]!.emitMessage(message)
        fake.queries[0]!.emitMessage(apiErrorResult(general))
        await tick()
        expect(noticeTexts(events)).toEqual(expected.map((text) => ({ turnId, text })))
        expect(switched).toEqual([])
        expect(events.at(-1)).toEqual({ type: 'turn.completed', turnId, status: 'failed' })
        expect(events.reduce(reduce, emptyThread).error).toBeDefined()
      } finally {
        await adapter.dispose()
      }
    })

    it('says it when the session ends before the result', async () => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.startThread('/repo')
        const turnId = await adapter.sendTurn(thread.id, 'Hello')
        fake.queries[0]!.emitMessage(refusal())
        fake.queries[0]!.close()
        await tick()
        expect(noticeTexts(events)).toEqual([{ turnId, text: words }])
      } finally {
        await adapter.dispose()
      }
    })
  })

  describe('when a hook stops a prompt', () => {
    const reason = 'UserPromptSubmit operation blocked by hook:\nNo secrets in prompts.'
    const informational = (fields: object = {}) =>
      ({
        type: 'system',
        subtype: 'informational',
        content: `${reason}\n\nOriginal prompt: the whole prompt again`,
        level: 'warning',
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
        ...fields,
      }) as unknown as SDKMessage
    const blocked = (result: string) =>
      ({ ...(resultMessage(false) as object), num_turns: 0, result }) as SDKMessage

    it.each([
      ['its line', [informational(), blocked('')], [reason]],
      ['the result', [blocked(`${reason}\n\nOriginal prompt: Hello`)], [reason]],
      ['both, once', [informational(), blocked(reason)], [reason]],
      ['a line meant for the transcript', [informational({ level: 'info' }), blocked('')], []],
      ['a settings hint', [informational({ tag: 'settings_not_in_effect' }), blocked('')], []],
    ] as const)('shows why, from %s', async (_source, messages, expected) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.startThread('/repo')
        const turnId = await adapter.sendTurn(thread.id, 'Hello')
        for (const message of messages) fake.queries[0]!.emitMessage(message)
        await tick()
        expect(noticeTexts(events)).toEqual(expected.map((text) => ({ turnId, text })))
        expect(events.at(-1)).toEqual({ type: 'turn.completed', turnId, status: 'completed' })
      } finally {
        await adapter.dispose()
      }
    })

    it('leaves the result of an answered prompt alone', async () => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.startThread('/repo')
        await adapter.sendTurn(thread.id, '/status')
        fake.queries[0]!.emitMessage(assistantMessage('answer', 'All good'))
        fake.queries[0]!.emitMessage(blocked('All good'))
        await tick()
        expect(noticeTexts(events)).toEqual([])
      } finally {
        await adapter.dispose()
      }
    })
  })

  it('shows a turn that ended on an API error as an error, as its saved history does', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    const turnId = await adapter.sendTurn(thread.id, 'Hello')
    const text =
      'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required.","details":{"error_code":"claude_code_version_too_old"}}}'
    // Claude Code answers a refused request with a synthetic assistant message that
    // names the error, then a `success` result with is_error and the same text.
    fake.queries[0]!.emitMessage(apiErrorMessage(text, 'invalid_request'))
    fake.queries[0]!.emitMessage(apiErrorResult(text))
    await tick()

    // The chat gets the API's own message in a sentence, not its JSON.
    const shown =
      'Claude refused the request: Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required.'
    expect(messageTexts(events)).toEqual([])
    expect(
      events.flatMap((event) =>
        event.type === 'item.completed' && event.item.type === 'error' ? [event.item] : [],
      ),
    ).toEqual([
      expect.objectContaining({ turnId, type: 'error', status: 'completed', text: shown }),
    ])
    expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
      { type: 'turn.completed', turnId, status: 'failed' },
    ])
    // The chat shows it as its error, with the offers that come with one.
    expect(events.reduce(reduce, emptyThread).error?.message).toBe(shown)
    adapter.dispose()
  })

  it.each([
    ['an API error', true, false],
    ['an API error the user stopped', true, true],
    ['no API error', false, false],
  ])(
    'shows one error when the session ends before the result of a run with %s',
    async (_case, apiError, stopped) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      const thread = await adapter.startThread('/repo')
      const turnId = await adapter.sendTurn(thread.id, 'Hello')
      const text = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}'
      const shown = 'Claude is overloaded right now. Try again in a few minutes.'
      if (apiError) fake.queries[0]!.emitMessage(apiErrorMessage(text, 'overloaded'))
      await tick()
      if (stopped) await adapter.interrupt()
      fake.queries[0]!.close()
      await tick()

      // The run ended on the API error, so that is the turn's one error, not the session's
      // end after it. After a Stop the turn ends as stopped; the text stays the answer it was,
      // in its sentence.
      const ended = 'Claude Code session ended before the turn completed.'
      const error = apiError && !stopped ? shown : ended
      expect(messageTexts(events)).toEqual(stopped ? [{ turnId, text: shown }] : [])
      expect(events.filter((event) => event.type === 'thread.error')).toEqual([
        expect.objectContaining({ message: error }),
      ])
      expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
        { type: 'turn.completed', turnId, status: stopped ? 'interrupted' : 'failed' },
      ])
      const state = events.reduce(reduce, emptyThread)
      expect(state.items.filter((item) => item.type === 'error').map((item) => item.text)).toEqual([
        error,
      ])
      expect(state.error?.message).toBe(error)
      adapter.dispose()
    },
  )

  it.each([
    ['a result that says the run succeeded', false],
    ['an answer after it', true],
  ] as const)(
    'keeps an API error that the turn went on from as a message, in a sentence (%s)',
    async (_variant, answered) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      const thread = await adapter.startThread('/repo')
      const turnId = await adapter.sendTurn(thread.id, 'Hello')
      const text = 'API Error: 500 {"type":"error","error":{"type":"api_error"}}'
      fake.queries[0]!.emitMessage(apiErrorMessage(text, 'server_error'))
      if (answered) fake.queries[0]!.emitMessage(assistantMessage('message-b', 'Done'))
      fake.queries[0]!.emitMessage(resultMessage(false))
      await tick()

      expect(messageTexts(events)).toEqual([
        { turnId, text: "Claude's servers had a problem (error 500). Try again in a few minutes." },
        ...(answered ? [{ turnId, text: 'Done' }] : []),
      ])
      expect(
        events.some((event) => event.type === 'item.completed' && event.item.type === 'error'),
      ).toBe(false)
      expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
        { type: 'turn.completed', turnId, status: 'completed' },
      ])
      expect(events.reduce(reduce, emptyThread).error).toBeUndefined()
      adapter.dispose()
    },
  )

  it.each([
    ['the steer runs', true],
    ['the steer is cancelled without a run', false],
  ] as const)(
    'shows an API error that ended a run as the turn error unless a steer carries the turn on (%s)',
    async (_variant, steerRuns) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.startThread('/repo')
        const query = fake.queries[0]!
        const prompts = fake.inputs[0]!.prompt[Symbol.asyncIterator]()
        query.emitMessage(initMessage(['msg_lifecycle_v1']))
        const turnId = await adapter.sendTurn(thread.id, 'A')
        const prompt = (await prompts.next()).value!
        await adapter.steer(thread.id, 'B')
        const steer = (await prompts.next()).value!
        const text = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}'
        const shown = 'Claude is overloaded right now. Try again in a few minutes.'
        query.emitMessage(lifecycle(steer.uuid!, 'queued'))
        query.emitMessage(apiErrorMessage(text, 'overloaded'))
        query.emitMessage(apiErrorResult(text))
        query.emitMessage(lifecycle(prompt.uuid!, 'cancelled'))
        if (steerRuns) {
          query.emitMessage(lifecycle(steer.uuid!, 'started'))
          query.emitMessage(assistantMessage('message-b', 'Answer to B'))
          query.emitMessage(resultMessage(false))
          query.emitMessage(lifecycle(steer.uuid!, 'completed'))
        } else {
          query.emitMessage(lifecycle(steer.uuid!, 'cancelled'))
        }
        await tick()

        const errors = events.flatMap((event) =>
          event.type === 'item.completed' && event.item.type === 'error' ? [event.item.text] : [],
        )
        expect(messageTexts(events)).toEqual(
          steerRuns
            ? [
                { turnId, text: shown },
                { turnId, text: 'Answer to B' },
              ]
            : [],
        )
        expect(errors).toEqual(steerRuns ? [] : [shown])
        expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
          { type: 'turn.completed', turnId, status: steerRuns ? 'completed' : 'failed' },
        ])
        expect(events.reduce(reduce, emptyThread).error?.message).toBe(
          steerRuns ? undefined : shown,
        )
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('says the account is signed out when a turn ends on a sign-in error, and only then', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    let signedOut = 0
    adapter.on('signedOut', () => (signedOut += 1))
    const thread = await adapter.startThread('/repo')
    try {
      await adapter.sendTurn(thread.id, 'Hello')
      const other = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}'
      fake.queries[0]!.emitMessage(apiErrorMessage(other, 'overloaded'))
      fake.queries[0]!.emitMessage(apiErrorResult(other))
      await tick()
      expect(signedOut).toBe(0)
      await adapter.sendTurn(thread.id, 'Again')
      const text = 'Invalid API key · Please run /login'
      fake.queries[0]!.emitMessage(apiErrorMessage(text, 'authentication_failed'))
      fake.queries[0]!.emitMessage(apiErrorResult(text))
      await tick()
      expect(signedOut).toBe(1)
    } finally {
      await adapter.dispose()
    }
  })

  it('shows a turn that ended on an API error as its saved transcript does', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const live: DomainEvent[] = []
    adapter.on('event', (event) => live.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Hello')
    const text =
      'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required.","details":{"error_code":"claude_code_version_too_old"}}}'
    fake.queries[0]!.emitMessage(assistantMessage('message-a', 'Reading the files'))
    fake.queries[0]!.emitMessage(apiErrorMessage(text, 'invalid_request'))
    fake.queries[0]!.emitMessage(apiErrorResult(text))
    await tick()
    adapter.dispose()

    // The same turn as claude 2.1.332 saves it: the made-up message carries
    // isApiErrorMessage, its `error` and the model `<synthetic>`.
    const session = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const at = Date.parse('2026-12-05T10:00:00.000Z')
    const saved = (
      uuid: string,
      parentUuid: string | null,
      type: 'user' | 'assistant',
      message: Record<string, unknown>,
      extra: Record<string, unknown> = {},
    ) => ({
      type,
      uuid,
      parentUuid,
      sessionId: session,
      cwd: '/repo',
      timestamp: new Date(at).toISOString(),
      message: { role: type, ...message },
      ...extra,
    })
    const dir = mkdtempSync(path.join(tmpdir(), 'claude-api-error-'))
    try {
      const file = path.join(dir, `${session}.jsonl`)
      const rows = [
        saved('u1', null, 'user', { content: 'Hello' }),
        saved('a1', 'u1', 'assistant', {
          id: 'message-a',
          model: 'claude-opus-5',
          content: [{ type: 'text', text: 'Reading the files' }],
          stop_reason: null,
        }),
        saved(
          'a2',
          'a1',
          'assistant',
          {
            id: 'synthetic-1',
            model: '<synthetic>',
            type: 'message',
            content: [{ type: 'text', text }],
            stop_reason: 'stop_sequence',
            usage: { input_tokens: 0, output_tokens: 0 },
          },
          { error: 'invalid_request', isApiErrorMessage: true },
        ),
      ]
      writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
      const replay = await transcriptEvents(file, {
        id: session,
        locator: file,
        revision: 'r',
        workspacePath: '/repo',
        title: 'Hello',
        createdAt: at,
        updatedAt: at,
      })

      // What the chat shows: the answer's rows (the server adds the prompt to a live
      // turn), the turn's outcome and the chat's error.
      const shown = (events: DomainEvent[]) => {
        const state = events.reduce(reduce, emptyThread)
        return {
          items: state.items
            .filter((item) => item.role !== 'user')
            .map(({ type, role, status, text }) => ({ type, role, status, text })),
          turns: events.flatMap((event) => (event.type === 'turn.completed' ? [event.status] : [])),
          error: state.error?.message,
          running: state.running,
        }
      }
      // Both in the same sentence, not the API's JSON.
      const sentence =
        'Claude refused the request: Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required.'
      expect(shown(live)).toEqual(shown(replay))
      expect(shown(live)).toEqual({
        items: [
          { type: 'message', role: 'assistant', status: 'completed', text: 'Reading the files' },
          { type: 'error', role: 'assistant', status: 'completed', text: sentence },
        ],
        turns: ['failed'],
        error: sentence,
        running: false,
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps an API error that a Stop caused as the answer it was', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    const turnId = await adapter.sendTurn(thread.id, 'Hello')
    await adapter.interrupt()
    fake.queries[0]!.emitMessage(apiErrorMessage('API Error: Request was aborted.', 'unknown'))
    await tick()

    expect(messageTexts(events)).toEqual([{ turnId, text: 'API Error: Request was aborted.' }])
    expect(
      events.some((event) => event.type === 'item.completed' && event.item.type === 'error'),
    ).toBe(false)
    adapter.dispose()
  })

  it('books a turn that ended on an API error to the model that ran it', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Hello')
    fake.queries[0]!.emitMessage(assistantMessage('message-a', 'Reading the files'))
    fake.queries[0]!.emitMessage(apiErrorMessage('API Error: 529 overloaded', 'overloaded'))
    fake.queries[0]!.emitMessage(apiErrorResult('API Error: 529 overloaded'))
    await tick()

    expect(events.filter((event) => event.type === 'usage.updated')).toEqual([
      { type: 'usage.updated', usage: expect.objectContaining({ model: 'claude-opus-5' }) },
    ])
    adapter.dispose()
  })

  it('keeps an accepted Stop standing when a repeat Stop of the same run fails', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Run tests')
    await adapter.interrupt()
    // The run is already ending, so Claude turns down the repeat request.
    vi.spyOn(fake.queries[0]!, 'interrupt').mockRejectedValueOnce(new Error('no run to stop'))
    await expect(adapter.interrupt()).rejects.toThrow('no run to stop')
    fake.queries[0]!.emitMessage({
      ...(resultMessage(true) as object),
      terminal_reason: 'aborted_tools',
      errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use'],
    } as SDKMessage)
    await tick()
    expect(events.find((event) => event.type === 'turn.completed')).toMatchObject({
      status: 'interrupted',
    })
    expect(events.filter((event) => event.type === 'thread.error')).toEqual([])
    adapter.dispose()
  })

  it('keeps a pending Stop standing when a repeat Stop of the same run fails first', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Run tests')
    const query = fake.queries[0]!
    let accept!: () => void
    vi.spyOn(query, 'interrupt')
      .mockReturnValueOnce(new Promise<undefined>((resolve) => (accept = () => resolve(undefined))))
      .mockRejectedValueOnce(new Error('already stopping'))
    const first = adapter.interrupt()
    await expect(adapter.interrupt()).rejects.toThrow('already stopping')
    accept()
    await first
    query.emitMessage({
      ...(resultMessage(true) as object),
      errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use'],
    } as SDKMessage)
    await tick()
    expect(events.find((event) => event.type === 'turn.completed')).toMatchObject({
      status: 'interrupted',
    })
    expect(events.filter((event) => event.type === 'thread.error')).toEqual([])
    adapter.dispose()
  })

  it('says where the first command of a process starts, for its shell does not outlive it', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const items: Item[] = []
    adapter.on('event', (event) => {
      if (event.type === 'item.started' || event.type === 'item.completed') items.push(event.item)
    })
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Look around')
    fake.queries[0]!.emitMessage(bashCalls('message-bash', ['cd web', 'ls']))
    await tick()
    const named = (command: string) => items.filter((item) => item.command === command)
    expect(named('cd web').length).toBeGreaterThan(0)
    expect(named('cd web').every((item) => item.cwd === '/repo')).toBe(true)
    expect(named('ls').length).toBeGreaterThan(0)
    expect(named('ls').some((item) => 'cwd' in item)).toBe(false)
    adapter.dispose()
  })

  it.each(['answers the Stop', 'never answers the Stop'] as const)(
    'ends a stopped turn whose run never reports, process and all, when Claude %s',
    async (variant) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery, stopTimeoutMs: 20 })
      const events: DomainEvent[] = []
      const logs: string[] = []
      adapter.on('event', (event) => events.push(event))
      adapter.on('log', (line) => logs.push(line))
      const disconnected = vi.fn(() => events.slice())
      adapter.onDisconnected(disconnected)
      try {
        const thread = await adapter.startThread('/repo')
        const query = fake.queries[0]!
        const turnId = await adapter.sendTurn(thread.id, 'Load the skills')
        query.emitMessage(bashCalls('message-bash', ['ls', 'cat SKILL.md', 'git status']))
        await tick()
        if (variant === 'never answers the Stop') {
          vi.spyOn(query, 'interrupt').mockReturnValueOnce(new Promise(() => {}))
        }

        // Stop settles even when the control request is never answered.
        await adapter.interrupt()
        await vi.waitFor(() =>
          expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
            { type: 'turn.completed', turnId, status: 'interrupted' },
          ]),
        )

        // No command is left running: each ends with the turn.
        const latest = new Map<string, Item>()
        for (const event of events) {
          if (event.type === 'item.completed') latest.set(event.item.id, event.item)
        }
        const commands = [...latest.values()].filter((item) => item.type === 'command')
        expect(commands.map((item) => item.status)).toEqual(['failed', 'failed', 'failed'])
        expect(events.filter((event) => event.type === 'thread.error')).toEqual([])
        // The process is ended, and the owner hears of it only after the turn has ended.
        expect(query.closed).toBe(true)
        expect(disconnected).toHaveBeenCalledOnce()
        expect(disconnected.mock.results[0]!.value).toEqual(events)
        expect(logs).toContainEqual(expect.stringContaining('did not end the stopped turn'))

        // A late result from the closed process reports nothing.
        query.emitMessage({ ...(resultMessage(true) as object), errors: ['aborted'] } as SDKMessage)
        await tick()
        expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(1)
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('gives a Claude that answers a Stop longer to end its run than one that does not', async () => {
    const stopTimeoutMs = { unanswered: 40, ending: 400, background: 5_000 }
    const stopped = async (answers: boolean) => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery, stopTimeoutMs })
      const thread = await adapter.startThread('/repo')
      const query = fake.queries[0]!
      await adapter.sendTurn(thread.id, 'Run tests')
      if (!answers) vi.spyOn(query, 'interrupt').mockReturnValueOnce(new Promise(() => {}))
      const at = Date.now()
      void adapter.interrupt()
      return { adapter, query, at }
    }
    const hangs = await stopped(false)
    await vi.waitFor(() => expect(hangs.query.closed).toBe(true), { interval: 5 })
    const works = await stopped(true)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(works.query.closed).toBe(false)
    await vi.waitFor(() => expect(works.query.closed).toBe(true), { timeout: 5_000 })
    expect(Date.now() - works.at).toBeGreaterThanOrEqual(400)
    await hangs.adapter.dispose()
    await works.adapter.dispose()
  })

  it('waits longer for a stopped run beside background work, which ends with the process', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({
      createQuery: fake.createQuery,
      stopTimeoutMs: { unanswered: 20, ending: 20, background: 400 },
    })
    try {
      const thread = await adapter.startThread('/repo')
      const query = fake.queries[0]!
      await adapter.sendTurn(thread.id, 'Start the dev server, then run the tests')
      query.emitMessage({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'pnpm dev' }],
        uuid: '00000000-0000-4000-8000-000000000077',
        session_id: thread.id,
      } as unknown as SDKMessage)
      await tick()
      expect(adapter.hasBackgroundWork()).toBe(true)
      await adapter.interrupt()
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(query.closed).toBe(false)
      await vi.waitFor(() => expect(query.closed).toBe(true), { timeout: 5_000 })
    } finally {
      await adapter.dispose()
    }
  })

  it('lets a stopped run end on its own within the stop deadline', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery, stopTimeoutMs: 30 })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const disconnected = vi.fn()
    adapter.onDisconnected(disconnected)
    try {
      const thread = await adapter.startThread('/repo')
      const query = fake.queries[0]!
      await adapter.sendTurn(thread.id, 'Run tests')
      await adapter.interrupt()
      query.emitMessage({ ...(resultMessage(true) as object), errors: ['aborted'] } as SDKMessage)
      await new Promise((resolve) => setTimeout(resolve, 60))

      expect(events.filter((event) => event.type === 'turn.completed')).toMatchObject([
        { status: 'interrupted' },
      ])
      expect(query.closed).toBe(false)
      expect(disconnected).not.toHaveBeenCalled()
      await expect(adapter.sendTurn(thread.id, 'Next')).resolves.toBeTypeOf('string')
    } finally {
      await adapter.dispose()
    }
  })

  it('keeps the turn of a steer that outlives a Stop past the stop deadline', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery, stopTimeoutMs: 30 })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo')
      const query = fake.queries[0]!
      const prompts = fake.inputs[0]!.prompt[Symbol.asyncIterator]()
      const first = await adapter.sendTurn(thread.id, 'A')
      await prompts.next()
      await adapter.steer(thread.id, 'B')
      const steer = (await prompts.next()).value!
      query.stillQueued = [steer.uuid!]
      await adapter.interrupt()
      query.emitMessage({ ...(resultMessage(true) as object), errors: ['aborted'] } as SDKMessage)
      // The steer still runs in the turn after the stopped run reported.
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(query.closed).toBe(false)
      expect(events.filter((event) => event.type === 'turn.completed')).toEqual([])

      query.emitMessage(assistantMessage('message-b', 'Answer to B'))
      query.emitMessage(resultMessage(false))
      await tick()
      expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
        { type: 'turn.completed', turnId: first, status: 'completed' },
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('keeps subagent messages out of the main transcript, plan and model label', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo', { model: 'opus' })
    await adapter.sendTurn(thread.id, 'Delegate')
    const query = fake.queries[0]!
    query.emitMessage({
      type: 'assistant',
      parent_tool_use_id: 'task-1',
      uuid: crypto.randomUUID(),
      session_id: 'session-1',
      message: {
        id: 'sub-msg',
        role: 'assistant',
        model: 'claude-sonnet-5',
        type: 'message',
        content: [
          { type: 'text', text: 'Subagent internal notes' },
          {
            type: 'tool_use',
            id: 'sub-todo',
            name: 'TodoWrite',
            input: { todos: [{ content: 'sub step', status: 'pending' }] },
          },
        ],
      },
    } as unknown as SDKMessage)
    query.emitMessage({
      type: 'user',
      parent_tool_use_id: 'task-1',
      uuid: crypto.randomUUID(),
      session_id: 'session-1',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'sub-todo', content: 'Todos updated' }],
      },
    } as unknown as SDKMessage)
    query.emitMessage(resultMessage(false))
    await tick()
    expect(events.filter((event) => event.type.startsWith('item.'))).toEqual([])
    expect(events.filter((event) => event.type === 'plan.updated')).toEqual([])
    expect(events.find((event) => event.type === 'usage.updated')).toMatchObject({
      usage: { model: 'opus' },
    })
    adapter.dispose()
  })

  it('reports each turn its own share of the running session cost', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo', { effort: 'high' })
    const finish = async (query: FakeQuery, total: number) => {
      query.emitMessage({
        ...(resultMessage(false) as object),
        total_cost_usd: total,
      } as SDKMessage)
      await tick()
    }
    await adapter.sendTurn(thread.id, 'First')
    await finish(fake.queries[0]!, 0.1)
    await adapter.sendTurn(thread.id, 'Second')
    await finish(fake.queries[0]!, 0.25)
    // An effort change restarts the query, and the resumed query's total starts over.
    await adapter.sendTurn(thread.id, 'Third', [], { effort: 'low' })
    await finish(fake.queries[1]!, 0.05)
    const costs = events.flatMap((event) =>
      event.type === 'usage.updated' ? [event.usage.costUsd] : [],
    )
    expect(costs.map((cost) => cost?.toFixed(2))).toEqual(['0.10', '0.15', '0.05'])
    const store = new Store(':memory:')
    try {
      store.addProject('/repo')
      store.addThread({
        id: thread.id,
        projectPath: '/repo',
        provider: 'claude-code',
        title: 'Cost',
      })
      for (const event of events) store.append(thread.id, event)
      expect(store.usageSummary(thread.id, 0).session.costUsd).toBeCloseTo(0.3)
    } finally {
      store.close()
      adapter.dispose()
    }
  })

  describe('the cost of a session that carries on in a new process', () => {
    /** A result whose running total is `total`, from the session `sessionId`. */
    const result = (sessionId: string, total: number, isError = false) =>
      ({
        ...(resultMessage(isError) as object),
        total_cost_usd: total,
        session_id: sessionId,
      }) as SDKMessage
    const costs = (events: DomainEvent[]) =>
      events.flatMap((event) =>
        event.type === 'usage.updated' && event.usage.contextWindow === undefined
          ? [event.usage]
          : [],
      )
    const adapters: ClaudeCodeAdapter[] = []
    afterEach(async () => {
      await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()))
    })
    /** Its own config folder, so a resume reads no real transcript. */
    const open = () => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({
        createQuery: fake.createQuery,
        accountHome: mkdtempSync(path.join(tmpdir(), 'harness-claude-account-')),
      })
      adapters.push(adapter)
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      /** One turn that ends with `result`. */
      const turn = async (threadId: string, message: SDKMessage) => {
        await adapter.sendTurn(threadId, 'Work')
        fake.queries.at(-1)!.emitMessage(message)
        await tick()
      }
      return { adapter, events, turn }
    }

    it('books none of the earlier turns a resumed session reports in its first result', async () => {
      const sessionId = crypto.randomUUID()
      const { adapter, events, turn } = open()
      const thread = await adapter.resumeThread(`claude-${sessionId}`, '/repo')
      // Claude Code restored this conversation's running total, which TasteCode never saw.
      await turn(thread.id, result(sessionId, 204.3))
      await turn(thread.id, result(sessionId, 204.5))

      expect(costs(events).map((usage) => usage.costUsd?.toFixed(2))).toEqual([undefined, '0.20'])
      // Its own cost is unknown, not $0: left out, the usage history can still estimate it.
      expect(costs(events)[0]).not.toHaveProperty('costUsd')
      // Its tokens still count.
      expect(costs(events)[0]).toMatchObject({ inputTokens: 1, outputTokens: 1 })
    })

    it('counts on from the total the previous process of the session reached', async () => {
      const first = open()
      const thread = await first.adapter.startThread('/repo')
      const sessionId = thread.id.slice('claude-'.length)
      await first.turn(thread.id, result(sessionId, 0.1))
      await first.turn(thread.id, result(sessionId, 0.25))
      // The idle chat's process is released, and its next prompt resumes it.
      await first.adapter.dispose()

      const next = open()
      await next.adapter.resumeThread(thread.id, '/repo')
      await next.turn(thread.id, result(sessionId, 0.3))
      expect(costs(next.events).map((usage) => usage.costUsd?.toFixed(2))).toEqual(['0.05'])
    })

    it('counts on from the total of the session a fork copies', async () => {
      const source = crypto.randomUUID()
      const from = mkdtempSync(path.join(tmpdir(), 'harness-claude-saved-'))
      mkdirSync(path.join(from, 'projects', '-elsewhere'), { recursive: true })
      writeFileSync(
        path.join(from, 'projects', '-elsewhere', `${source}.jsonl`),
        `${JSON.stringify({ type: 'user', uuid: 'u1', sessionId: source, message: { role: 'user', content: 'PLUM-42' } })}\n`,
      )
      const before = open()
      await before.adapter.resumeThread(`claude-${source}`, '/repo')
      await before.turn(`claude-${source}`, result(source, 1))
      await before.turn(`claude-${source}`, result(source, 2))
      await before.adapter.dispose()

      // The chat moves to another account, which carries on a copy of the session.
      const accountHome = mkdtempSync(path.join(tmpdir(), 'harness-claude-account-'))
      const fake = harness()
      const moved = new ClaudeCodeAdapter({ createQuery: fake.createQuery, accountHome })
      adapters.push(moved)
      const events: DomainEvent[] = []
      moved.on('event', (event) => events.push(event))
      const thread = await moved.forkThread('/repo', {
        threadId: `claude-${source}`,
        accountHome: from,
      })
      await moved.sendTurn(thread.id, 'Work')
      fake.queries[0]!.emitMessage(result(thread.id.slice('claude-'.length), 2.5))
      await tick()
      expect(costs(events).map((usage) => usage.costUsd?.toFixed(2))).toEqual(['0.50'])
    })

    it('does not let a zeroed result restart the count', async () => {
      const { adapter, events, turn } = open()
      const thread = await adapter.startThread('/repo')
      const sessionId = thread.id.slice('claude-'.length)
      await turn(thread.id, result(sessionId, 0.1))
      // A crash or startup error may report a zeroed total.
      await turn(thread.id, result(sessionId, 0, true))
      await turn(thread.id, result(sessionId, 0.25))
      expect(costs(events).map((usage) => usage.costUsd?.toFixed(2))).toEqual([
        '0.10',
        undefined,
        '0.15',
      ])
      // A zeroed total tells nothing about that turn's cost either.
      expect(costs(events)[1]).not.toHaveProperty('costUsd')
    })
  })

  it('reports what the main chain holds in context after each turn', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('/repo', { model: 'haiku' })
    await adapter.sendTurn(thread.id, 'Reply with the single word OK.')
    const query = fake.queries[0]!
    // Usage as Claude Code 2.1.296 reported it for that prompt on Haiku 5.5.
    const assistant = (usage: object, parent: string | null = null) =>
      ({
        type: 'assistant',
        parent_tool_use_id: parent,
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
        message: {
          id: crypto.randomUUID(),
          role: 'assistant',
          model: 'claude-haiku-5-5',
          type: 'message',
          content: [{ type: 'text', text: 'OK' }],
          usage,
        },
      }) as unknown as SDKMessage
    query.emitMessage(
      assistant({
        input_tokens: 2,
        cache_creation_input_tokens: 3078,
        cache_read_input_tokens: 535,
        output_tokens: 4,
      }),
    )
    // A subagent's context is its own, not the chat's.
    query.emitMessage(assistant({ input_tokens: 90_000, output_tokens: 10 }, 'task-1'))
    query.emitMessage({
      ...(resultMessage(false) as object),
      modelUsage: {
        'claude-haiku-5-5': {
          inputTokens: 2,
          outputTokens: 4,
          cacheReadInputTokens: 535,
          cacheCreationInputTokens: 3078,
          webSearchRequests: 0,
          costUSD: 0.00062315,
          contextWindow: 1_000_000,
          maxOutputTokens: 128_000,
        },
      },
    } as SDKMessage)
    await tick()

    const usage = events.flatMap((event) => (event.type === 'usage.updated' ? [event.usage] : []))
    expect(usage.at(-1)).toEqual({
      model: 'claude-haiku-5-5',
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 3619,
      contextWindow: 1_000_000,
    })
    expect(usage).toHaveLength(2)
    const store = new Store(':memory:')
    try {
      store.addProject('/repo')
      store.addThread({
        id: thread.id,
        projectPath: '/repo',
        provider: 'claude-code',
        title: 'Ctx',
      })
      for (const event of events) store.append(thread.id, event)
      // The reading is not tokens processed: the session total is the turn's own.
      expect(store.usageSummary(thread.id, 0).session.totalTokens).toBe(2)
    } finally {
      store.close()
      adapter.dispose()
    }
  })
  it('drops the synthetic default, deduplicates context aliases, and keeps the catalog', async () => {
    const fake = harness([
      {
        value: 'default',
        resolvedModel: 'claude-opus-5[1m]',
        displayName: 'Default (recommended)',
        description: 'Account default',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        value: 'opus[1m]',
        resolvedModel: 'claude-opus-5[1m]',
        displayName: 'Opus (1M context)',
        description: 'Opus 5 with 1M context',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        value: 'claude-fable-5[1m]',
        resolvedModel: 'claude-fable-5',
        displayName: 'Fable',
        description: 'Fable 5',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        value: 'claude-fable-5-1[1m]',
        resolvedModel: 'claude-fable-5-1',
        displayName: 'Fable',
        description: 'Fable 5.1',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        value: 'sonnet',
        resolvedModel: 'claude-sonnet-5',
        displayName: 'Sonnet',
        description: 'Sonnet 5',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        value: 'haiku',
        resolvedModel: 'claude-haiku-4-5-20251001',
        displayName: 'Haiku',
        description: 'Haiku 4.5',
      },
    ])
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const models = await adapter.listModels()
    expect(
      models.map((model) => ({
        id: model.id,
        displayName: model.displayName,
        isDefault: model.isDefault,
      })),
    ).toEqual([
      { id: 'claude-fable-5-1[1m]', displayName: 'Fable 5.1', isDefault: false },
      { id: 'claude-opus-5-5', displayName: 'Opus 5.5', isDefault: false },
      { id: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', isDefault: false },
      { id: 'claude-haiku-5-5', displayName: 'Haiku 5.5', isDefault: false },
      { id: 'claude-fable-5[1m]', displayName: 'Fable 5', isDefault: false },
      { id: 'opus[1m]', displayName: 'Opus 5', isDefault: true },
      { id: 'sonnet', displayName: 'Sonnet 5', isDefault: false },
      { id: 'claude-opus-4-8', displayName: 'Opus 4.8', isDefault: false },
      { id: 'claude-opus-4-7', displayName: 'Opus 4.7', isDefault: false },
      { id: 'claude-opus-4-6', displayName: 'Opus 4.6', isDefault: false },
      { id: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6', isDefault: false },
      { id: 'claude-opus-4-5', displayName: 'Opus 4.5', isDefault: false },
      { id: 'haiku', displayName: 'Haiku 4.5', isDefault: false },
    ])
    expect(models.some((model) => model.id === 'default')).toBe(false)
    expect(models.filter((model) => model.displayName.includes('1M context'))).toEqual([])
    expect(models.filter((model) => model.isDefault)).toHaveLength(1)
    // Live alias rows declare the tier and generation they resolved to, so a client can
    // tell the newest generation of each tier from the ones it replaced.
    expect(models.map((model) => [model.id, model.family, model.generation])).toEqual([
      ['claude-fable-5-1[1m]', 'claude-fable', '5.1'],
      ['claude-opus-5-5', 'claude-opus', '5.5'],
      ['claude-sonnet-5-5', 'claude-sonnet', '5.5'],
      ['claude-haiku-5-5', 'claude-haiku', '5.5'],
      ['claude-fable-5[1m]', 'claude-fable', '5'],
      ['opus[1m]', 'claude-opus', '5'],
      ['sonnet', 'claude-sonnet', '5'],
      ['claude-opus-4-8', 'claude-opus', '4.8'],
      ['claude-opus-4-7', 'claude-opus', '4.7'],
      ['claude-opus-4-6', 'claude-opus', '4.6'],
      ['claude-sonnet-4-6', 'claude-sonnet', '4.6'],
      ['claude-opus-4-5', 'claude-opus', '4.5'],
      ['haiku', 'claude-haiku', '4.5'],
    ])
    expect(fake.inputs[0]!.options.persistSession).toBe(false)
    adapter.dispose()
  })

  it('lists the aliases claude 2.1.296 resolves to the 5.5 lineup once, in tier order', async () => {
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const
    const fake = harness([
      {
        value: 'default',
        resolvedModel: 'claude-opus-5-5',
        displayName: 'Default (recommended)',
        description: 'Opus 5.5',
        supportsEffort: true,
        supportedEffortLevels: [...efforts],
      },
      {
        value: 'claude-fable-5-1[1m]',
        resolvedModel: 'claude-fable-5-1',
        displayName: 'Fable',
        description: 'Fable 5.1',
        supportsEffort: true,
        supportedEffortLevels: [...efforts],
      },
      {
        value: 'opus',
        resolvedModel: 'claude-opus-5-5',
        displayName: 'Opus',
        description: 'Opus 5.5',
        supportsEffort: true,
        supportedEffortLevels: [...efforts],
      },
      {
        value: 'sonnet',
        resolvedModel: 'claude-sonnet-5-5',
        displayName: 'Sonnet',
        description: 'Sonnet 5.5',
        supportsEffort: true,
        supportedEffortLevels: [...efforts],
      },
      {
        value: 'haiku',
        resolvedModel: 'claude-haiku-5-5',
        displayName: 'Haiku',
        description: 'Haiku 5.5',
        supportsEffort: true,
        supportedEffortLevels: [...efforts],
      },
    ])
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const models = await adapter.listModels()
    expect(
      models.map((model) => ({
        id: model.id,
        displayName: model.displayName,
        isDefault: model.isDefault,
      })),
    ).toEqual([
      { id: 'claude-fable-5-1[1m]', displayName: 'Fable 5.1', isDefault: false },
      { id: 'opus', displayName: 'Opus 5.5', isDefault: true },
      { id: 'sonnet', displayName: 'Sonnet 5.5', isDefault: false },
      { id: 'haiku', displayName: 'Haiku 5.5', isDefault: false },
      { id: 'claude-fable-5', displayName: 'Fable 5', isDefault: false },
      { id: 'claude-opus-5', displayName: 'Opus 5', isDefault: false },
      { id: 'claude-sonnet-5', displayName: 'Sonnet 5', isDefault: false },
      { id: 'claude-opus-4-8', displayName: 'Opus 4.8', isDefault: false },
      { id: 'claude-opus-4-7', displayName: 'Opus 4.7', isDefault: false },
      { id: 'claude-opus-4-6', displayName: 'Opus 4.6', isDefault: false },
      { id: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6', isDefault: false },
      { id: 'claude-opus-4-5', displayName: 'Opus 4.5', isDefault: false },
      { id: 'claude-haiku-4-5', displayName: 'Haiku 4.5', isDefault: false },
    ])
    expect(models.find((model) => model.id === 'haiku')?.reasoningEfforts).toEqual([...efforts])
    adapter.dispose()
  })

  it('keeps the catalog default when the runtime reports no default row', async () => {
    const fake = harness([
      {
        value: 'claude-fable-5-1[1m]',
        resolvedModel: 'claude-fable-5-1',
        displayName: 'Fable',
        description: 'Fable 5.1',
        supportsEffort: true,
      },
      {
        value: 'opus',
        resolvedModel: 'claude-opus-5-5',
        displayName: 'Opus',
        description: 'Opus 5.5',
        supportsEffort: true,
      },
    ])
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const models = await adapter.listModels()
    expect(models.filter((model) => model.isDefault).map((model) => model.id)).toEqual(['opus'])
    adapter.dispose()
  })

  it('lets a release the catalog does not know lead its tier and moves the row it replaces down', async () => {
    const fake = harness([
      {
        value: 'default',
        resolvedModel: 'claude-opus-6',
        displayName: 'Default',
        description: 'Account default',
        supportsEffort: true,
      },
      {
        value: 'sonnet',
        resolvedModel: 'claude-sonnet-5-6',
        displayName: 'Sonnet',
        description: 'Latest Sonnet',
        supportsEffort: true,
      },
      {
        value: 'claude-haiku-6',
        resolvedModel: 'claude-haiku-6',
        displayName: 'Haiku 6',
        description: 'Latest Haiku',
      },
      {
        value: 'opus[1m]',
        resolvedModel: 'claude-opus-6[1m]',
        displayName: 'Opus (1M context)',
        description: 'Latest Opus with 1M context',
        supportsEffort: true,
      },
      {
        value: 'opus',
        resolvedModel: 'claude-opus-6',
        displayName: 'Opus',
        description: 'Latest Opus',
        supportsEffort: true,
      },
      {
        value: 'experimental',
        resolvedModel: 'claude-experimental',
        displayName: 'Experimental',
        description: 'Research preview',
      },
    ])
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const models = await adapter.listModels()
    expect(models.map((model) => model.displayName)).toEqual([
      // The newest generation of each tier, in tier order.
      'Fable 5.1',
      'Opus 6',
      'Sonnet 5.6',
      'Haiku 6',
      // Older generations, newest first and in tier order within one.
      'Opus 5.5',
      'Sonnet 5.5',
      'Haiku 5.5',
      'Fable 5',
      'Opus 5',
      'Sonnet 5',
      'Opus 4.8',
      'Opus 4.7',
      'Opus 4.6',
      'Sonnet 4.6',
      'Opus 4.5',
      'Haiku 4.5',
      // Unversioned rows keep their order last.
      'Experimental',
    ])
    expect(models.find((model) => model.isDefault)?.id).toBe('opus')
    expect(models.some((model) => model.id === 'opus[1m]')).toBe(false)
    adapter.dispose()
  })

  describe('when discovery does not answer', () => {
    const aliases: ModelInfo[] = [
      {
        value: 'default',
        resolvedModel: 'claude-opus-5-5',
        displayName: 'Default (recommended)',
        description: 'Opus 5.5',
        supportsEffort: true,
      },
      {
        value: 'claude-fable-5-1[1m]',
        resolvedModel: 'claude-fable-5-1',
        displayName: 'Fable',
        description: 'Fable 5.1',
        supportsEffort: true,
      },
      {
        value: 'opus',
        resolvedModel: 'claude-opus-5-5',
        displayName: 'Opus',
        description: 'Opus 5.5',
        supportsEffort: true,
      },
    ]
    let configDirs = 0
    /** A config directory no other test has listed, so the process-wide memory starts empty. */
    const freshEnvironment = () => ({ CLAUDE_CONFIG_DIR: `claude-config-${(configDirs += 1)}` })

    function adapterFor(
      environment: NodeJS.ProcessEnv,
      answer: (query: FakeQuery) => Promise<ModelInfo[]>,
    ) {
      const logs: string[] = []
      const createQuery: ClaudeQueryFactory = (input) => {
        const query = new FakeQuery([], input.options.mcpServers)
        query.supportedModels = () => answer(query)
        return query
      }
      const adapter = new ClaudeCodeAdapter({ createQuery, environment })
      adapter.on('log', (line) => logs.push(line))
      return { adapter, logs }
    }

    it('keeps the last live ids instead of swapping in the catalog ids', async () => {
      const environment = freshEnvironment()
      const live = adapterFor(environment, async () => aliases)
      const listed = (await live.adapter.listModels()).map((model) => model.id)
      expect(listed.slice(0, 2)).toEqual(['claude-fable-5-1[1m]', 'opus'])
      live.adapter.dispose()

      const failing = adapterFor(environment, async () => {
        throw new Error('Claude model discovery timed out')
      })
      expect((await failing.adapter.listModels()).map((model) => model.id)).toEqual(listed)
      expect(failing.logs).toEqual([
        'Claude model discovery kept the last live list: Error: Claude model discovery timed out',
      ])
      failing.adapter.dispose()

      const empty = adapterFor(environment, async () => [])
      expect((await empty.adapter.listModels()).map((model) => model.id)).toEqual(listed)
      expect(empty.logs).toEqual([
        'Claude model discovery kept the last live list: the runtime listed no models',
      ])
      empty.adapter.dispose()
    })

    it('keeps the last live ids through the 30 s discovery timeout', async () => {
      const environment = freshEnvironment()
      const live = adapterFor(environment, async () => aliases)
      const listed = (await live.adapter.listModels()).map((model) => model.id)
      live.adapter.dispose()

      vi.useFakeTimers()
      try {
        const stalled = adapterFor(environment, () => new Promise<ModelInfo[]>(() => {}))
        const pending = stalled.adapter.listModels()
        await vi.advanceTimersByTimeAsync(30_000)
        expect((await pending).map((model) => model.id)).toEqual(listed)
        stalled.adapter.dispose()
      } finally {
        vi.useRealTimers()
      }
    })

    it('falls back to the catalog only before any live answer for that config directory', async () => {
      const listedElsewhere = adapterFor(freshEnvironment(), async () => aliases)
      await listedElsewhere.adapter.listModels()
      listedElsewhere.adapter.dispose()

      const cold = adapterFor(freshEnvironment(), async () => {
        throw new Error('Claude model discovery timed out')
      })
      const notLive = vi.fn()
      expect(await cold.adapter.listModels({ notLive })).toEqual(CLAUDE_MODELS)
      expect(notLive).toHaveBeenCalledOnce()
      expect(cold.logs).toEqual([
        'Claude model discovery fell back to known values: Error: Claude model discovery timed out',
      ])
      cold.adapter.dispose()
    })

    it('rejects a refresh before any live answer instead of answering with the catalog', async () => {
      const environment = freshEnvironment()
      const cold = adapterFor(environment, async () => {
        throw new Error('Claude model discovery timed out')
      })
      // The caller's list may hold this account's alias ids from an earlier launch.
      await expect(cold.adapter.listModels({ refresh: true })).rejects.toThrow(
        'Claude model discovery did not answer: Error: Claude model discovery timed out',
      )
      cold.adapter.dispose()
      const empty = adapterFor(environment, async () => [])
      await expect(empty.adapter.listModels({ refresh: true })).rejects.toThrow(
        /^Claude model discovery did not answer: the runtime listed no models$/,
      )
      empty.adapter.dispose()

      const live = adapterFor(environment, async () => aliases)
      const notLive = vi.fn()
      const listed = await live.adapter.listModels({ refresh: true, notLive })
      expect(notLive).not.toHaveBeenCalled()
      live.adapter.dispose()
      const stalled = adapterFor(environment, async () => [])
      // Once this process has a live answer, a refresh keeps it.
      await expect(stalled.adapter.listModels({ refresh: true, notLive })).resolves.toEqual(listed)
      expect(notLive).toHaveBeenCalledOnce()
      stalled.adapter.dispose()
    })
  })
})

describe('Claude static model catalog', () => {
  it('lists the current lineup first, then older generations in tier order', () => {
    expect(CLAUDE_MODELS.map((model) => model.id)).toEqual([
      'claude-fable-5-1',
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5',
      'claude-opus-5',
      'claude-sonnet-5',
      'claude-opus-4-8',
      'claude-opus-4-7',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
      'claude-opus-4-5',
      'claude-haiku-4-5',
    ])
    expect(CLAUDE_MODELS.filter((model) => model.isDefault).map((model) => model.id)).toEqual([
      'claude-opus-5-5',
    ])
  })

  it('declares each model’s tier and generation', () => {
    expect(CLAUDE_MODELS.every((model) => model.family && model.generation)).toBe(true)
    expect(CLAUDE_MODELS.find((model) => model.id === 'claude-opus-4-7')).toMatchObject({
      family: 'claude-opus',
      generation: '4.7',
    })
    expect(CLAUDE_MODELS.find((model) => model.id === 'claude-fable-5')).toMatchObject({
      family: 'claude-fable',
      generation: '5',
    })
  })

  it('offers the efforts each model accepts', () => {
    const efforts = (id: string) => CLAUDE_MODELS.find((model) => model.id === id)?.reasoningEfforts
    for (const id of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']) {
      expect(efforts(id)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    }
    for (const id of ['claude-opus-4-6', 'claude-sonnet-4-6']) {
      expect(efforts(id)).toEqual(['low', 'medium', 'high', 'max'])
    }
    // Opus 4.5 introduced effort with three levels; max arrived with Opus 4.6.
    expect(efforts('claude-opus-4-5')).toEqual(['low', 'medium', 'high'])
    expect(efforts('claude-haiku-4-5')).toEqual([])
    expect(CLAUDE_MODELS.find((model) => model.id === 'claude-opus-4-7')).toMatchObject({
      defaultReasoningEffort: 'xhigh',
    })
  })
})

function sessionFileTaskCreate(
  toolId: string,
  taskId: string,
  subject: string,
  sidechain = false,
): string[] {
  return [
    JSON.stringify({
      type: 'assistant',
      isSidechain: sidechain,
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: toolId, name: 'TaskCreate', input: { subject } }],
      },
    }),
    JSON.stringify({
      type: 'user',
      isSidechain: sidechain,
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: toolId,
            content: `Task #${taskId} created successfully: ${subject}`,
          },
        ],
      },
      toolUseResult: { task: { id: taskId, subject } },
    }),
  ]
}

async function withClaudeConfig(run: (configDir: string) => Promise<void>): Promise<void> {
  const configDir = mkdtempSync(path.join(tmpdir(), 'harness-claude-tasks-'))
  const previous = process.env['CLAUDE_CONFIG_DIR']
  process.env['CLAUDE_CONFIG_DIR'] = configDir
  try {
    await run(configDir)
  } finally {
    if (previous === undefined) delete process.env['CLAUDE_CONFIG_DIR']
    else process.env['CLAUDE_CONFIG_DIR'] = previous
    rmSync(configDir, { recursive: true, force: true })
  }
}

function taskToolUse(id: string, name: string, input: Record<string, unknown>): SDKMessage {
  return {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: `${id}-call`,
    session_id: 'session-1',
    message: {
      id: `${id}-msg`,
      role: 'assistant',
      model: 'claude-haiku-5-5',
      type: 'message',
      content: [{ type: 'tool_use', id, name, input }],
    },
  } as unknown as SDKMessage
}

function taskToolResult(id: string, content: string, toolUseResult: unknown): SDKMessage {
  return {
    type: 'user',
    parent_tool_use_id: null,
    uuid: `${id}-result`,
    session_id: 'session-1',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content }],
    },
    tool_use_result: toolUseResult,
  } as unknown as SDKMessage
}

describe('Claude task plan', () => {
  it('publishes the session task list as each create, update, and deletion lands', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const one = 'Create a.txt containing "one"'
    const two = 'Create b.txt containing "two"'
    const twoRenamed = 'Create b.txt containing "2"'
    const three = 'Create c.txt containing "three"'
    try {
      const thread = await adapter.startThread('/repo')
      const first = await adapter.sendTurn(thread.id, 'Create the files')
      const query = fake.queries[0]!
      const created = (id: string, taskId: string, subject: string) => [
        taskToolUse(id, 'TaskCreate', {
          subject,
          description: 'Write the file',
          activeForm: 'Creating the file',
        }),
        taskToolResult(id, `Task #${taskId} created successfully: ${subject}`, {
          task: { id: taskId, subject },
        }),
      ]
      const status = (id: string, taskId: string, from: string, to: string) => [
        taskToolUse(id, 'TaskUpdate', { taskId, status: to }),
        taskToolResult(id, `Updated task #${taskId} status`, {
          success: true,
          taskId,
          updatedFields: ['status'],
          statusChange: { from, to },
        }),
      ]
      for (const frame of [
        ...created('toolu_a', '1', one),
        ...created('toolu_b', '2', two),
        ...status('toolu_a_run', '1', 'pending', 'in_progress'),
        taskToolUse('toolu_write_a', 'Write', { file_path: 'a.txt', content: 'one\n' }),
        taskToolResult('toolu_write_a', 'File created successfully at: a.txt', {
          type: 'create',
          filePath: 'a.txt',
          content: 'one\n',
        }),
        ...status('toolu_a_done', '1', 'in_progress', 'completed'),
        taskToolUse('toolu_b_rename', 'TaskUpdate', { taskId: '2', subject: twoRenamed }),
        taskToolResult('toolu_b_rename', 'Updated task #2 subject', {
          success: true,
          taskId: '2',
          updatedFields: ['subject'],
        }),
        ...status('toolu_b_delete', '2', 'pending', 'deleted'),
      ]) {
        query.emitMessage(frame)
      }
      query.emitMessage(resultMessage(false))
      await tick()

      const second = await adapter.sendTurn(thread.id, 'Create the last file')
      for (const frame of created('toolu_c', '3', three)) query.emitMessage(frame)
      await tick()

      const step = (text: string, status: 'pending' | 'running' | 'done') => ({ text, status })
      expect(events.filter((event) => event.type === 'plan.updated')).toEqual([
        { type: 'plan.updated', turnId: first, steps: [step(one, 'pending')] },
        {
          type: 'plan.updated',
          turnId: first,
          steps: [step(one, 'pending'), step(two, 'pending')],
        },
        {
          type: 'plan.updated',
          turnId: first,
          steps: [step(one, 'running'), step(two, 'pending')],
        },
        {
          type: 'plan.updated',
          turnId: first,
          steps: [step(one, 'done'), step(two, 'pending')],
        },
        {
          type: 'plan.updated',
          turnId: first,
          steps: [step(one, 'done'), step(twoRenamed, 'pending')],
        },
        { type: 'plan.updated', turnId: first, steps: [step(one, 'done')] },
        {
          type: 'plan.updated',
          turnId: second,
          steps: [step(one, 'done'), step(three, 'pending')],
        },
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('maps a TodoWrite call from an older CLI onto the same plan statuses', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo')
      const turnId = await adapter.sendTurn(thread.id, 'Plan the work')
      fake.queries[0]!.emitMessage(
        taskToolUse('todo-call', 'TodoWrite', {
          todos: [
            { content: 'Inspect', status: 'completed' },
            { content: 'Edit', status: 'in_progress' },
            { content: '  ' },
            { content: 'Check', status: 'pending' },
          ],
        }),
      )
      await tick()
      expect(events.filter((event) => event.type === 'plan.updated')).toEqual([
        {
          type: 'plan.updated',
          turnId,
          steps: [
            { text: 'Inspect', status: 'done' },
            { text: 'Edit', status: 'running' },
            { text: 'Check', status: 'pending' },
          ],
        },
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('applies a live task update to tasks the resumed transcript already created', async () => {
    const one = 'Write the note'
    const two = 'Check the note'
    const sessionId = '11111111-1111-4111-8111-111111111111'
    await withClaudeConfig(async (configDir) => {
      const project = path.join(configDir, 'projects', '-repo')
      mkdirSync(project, { recursive: true })
      writeFileSync(
        path.join(project, `${sessionId}.jsonl`),
        [
          ...sessionFileTaskCreate('toolu_a', '1', one),
          ...sessionFileTaskCreate('toolu_b', '2', two),
          ...sessionFileTaskCreate('toolu_side', '9', 'Side work', true),
          '{bad',
        ].join('\n') + '\n',
      )
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.resumeThread(`claude-${sessionId}`, '/repo')
        const turnId = await adapter.sendTurn(thread.id, 'Finish the first task')
        const query = fake.queries.at(-1)!
        query.emitMessage(
          taskToolUse('toolu_done', 'TaskUpdate', { taskId: '1', status: 'completed' }),
        )
        query.emitMessage(
          taskToolResult('toolu_done', 'Updated task #1 status', {
            success: true,
            taskId: '1',
            updatedFields: ['status'],
            statusChange: { from: 'pending', to: 'completed' },
          }),
        )
        await tick()
        expect(events.filter((event) => event.type === 'plan.updated')).toEqual([
          {
            type: 'plan.updated',
            turnId,
            steps: [
              { text: one, status: 'done' },
              { text: two, status: 'pending' },
            ],
          },
        ])
      } finally {
        await adapter.dispose()
      }
    })
  })

  it('restores tasks whose results come rows after their calls, however many wait', async () => {
    // A resume parses only the rows that name a task tool or a waiting call's id, and every
    // row while more than a few calls wait or an id has other characters.
    const sessionId = '44444444-4444-4444-8444-444444444444'
    type Use = { id: string; name: string; input: Record<string, unknown> }
    const call = (...uses: Use[]) =>
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: uses.map((use) => ({ type: 'tool_use', ...use })) },
      })
    const result = (id: string, toolUseResult: unknown) =>
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }],
        },
        toolUseResult,
      })
    const note = (text: string) =>
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text }] },
      })
    const changed = (taskId: string, to: string) => ({
      success: true,
      taskId,
      updatedFields: ['status'],
      statusChange: { from: 'pending', to },
    })
    const steps = [1, 2, 3, 4, 5]
    await withClaudeConfig(async (configDir) => {
      const project = path.join(configDir, 'projects', '-repo')
      mkdirSync(project, { recursive: true })
      writeFileSync(
        path.join(project, `${sessionId}.jsonl`),
        [
          call({ id: 'toolu_a', name: 'TaskCreate', input: { subject: 'Write the note' } }),
          note('Writing it down first.'),
          result('toolu_a', { task: { id: '1', subject: 'Write the note' } }),
          call(
            ...steps.map((step) => ({
              id: `toolu_b${step}`,
              name: 'TaskCreate',
              input: { subject: `Step ${step}` },
            })),
          ),
          ...steps
            .toReversed()
            .flatMap((step) => [
              note(`Step ${step} is planned.`),
              result(`toolu_b${step}`, { task: { id: String(step + 1), subject: `Step ${step}` } }),
            ]),
          call({
            id: 'toolu.ü',
            name: 'TaskUpdate',
            input: { taskId: '1', status: 'in_progress' },
          }),
          note('Starting.'),
          result('toolu.ü', changed('1', 'in_progress')),
          call({ id: 'toolu_d', name: 'TaskUpdate', input: { taskId: '4', status: 'deleted' } }),
          result('toolu_d', changed('4', 'deleted')),
        ].join('\n') + '\n',
      )
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.resumeThread(`claude-${sessionId}`, '/repo')
        const turnId = await adapter.sendTurn(thread.id, 'Finish step five')
        const query = fake.queries.at(-1)!
        query.emitMessage(
          taskToolUse('toolu_done', 'TaskUpdate', { taskId: '6', status: 'completed' }),
        )
        query.emitMessage(
          taskToolResult('toolu_done', 'Updated task #6 status', changed('6', 'completed')),
        )
        await tick()
        expect(events.filter((event) => event.type === 'plan.updated')).toEqual([
          {
            type: 'plan.updated',
            turnId,
            steps: [
              { text: 'Write the note', status: 'running' },
              { text: 'Step 5', status: 'done' },
              { text: 'Step 4', status: 'pending' },
              { text: 'Step 2', status: 'pending' },
              { text: 'Step 1', status: 'pending' },
            ],
          },
        ])
      } finally {
        await adapter.dispose()
      }
    })
  })

  it("reads a resumed session's tasks from the folder of the account it runs as", async () => {
    const sessionId = '33333333-3333-4333-8333-333333333333'
    await withClaudeConfig(async () => {
      const accountHome = mkdtempSync(path.join(tmpdir(), 'harness-claude-account-'))
      const project = path.join(accountHome, 'projects', '-repo')
      mkdirSync(project, { recursive: true })
      writeFileSync(
        path.join(project, `${sessionId}.jsonl`),
        sessionFileTaskCreate('toolu_a', '1', 'Write the note').join('\n') + '\n',
      )
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery, accountHome })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.resumeThread(`claude-${sessionId}`, '/repo')
        const turnId = await adapter.sendTurn(thread.id, 'Finish the task')
        const query = fake.queries.at(-1)!
        query.emitMessage(
          taskToolUse('toolu_done', 'TaskUpdate', { taskId: '1', status: 'completed' }),
        )
        query.emitMessage(
          taskToolResult('toolu_done', 'Updated task #1 status', {
            success: true,
            taskId: '1',
            updatedFields: ['status'],
            statusChange: { from: 'pending', to: 'completed' },
          }),
        )
        await tick()
        expect(events.filter((event) => event.type === 'plan.updated')).toEqual([
          { type: 'plan.updated', turnId, steps: [{ text: 'Write the note', status: 'done' }] },
        ])
      } finally {
        await adapter.dispose()
        rmSync(accountHome, { recursive: true, force: true })
      }
    })
  })

  it('keeps an empty plan when a resumed session has no transcript', async () => {
    const sessionId = '22222222-2222-4222-8222-222222222222'
    await withClaudeConfig(async () => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.resumeThread(`claude-${sessionId}`, '/repo')
        const turnId = await adapter.sendTurn(thread.id, 'Start a new task')
        const query = fake.queries.at(-1)!
        query.emitMessage(
          taskToolUse('toolu_missing', 'TaskUpdate', { taskId: '1', status: 'completed' }),
        )
        query.emitMessage(
          taskToolResult('toolu_missing', 'Updated task #1 status', {
            success: true,
            taskId: '1',
            updatedFields: ['status'],
            statusChange: { from: 'pending', to: 'completed' },
          }),
        )
        query.emitMessage(taskToolUse('toolu_new', 'TaskCreate', { subject: 'Check the note' }))
        query.emitMessage(
          taskToolResult('toolu_new', 'Task #3 created successfully: Check the note', {
            task: { id: '3', subject: 'Check the note' },
          }),
        )
        await tick()
        expect(events.filter((event) => event.type === 'plan.updated')).toEqual([
          {
            type: 'plan.updated',
            turnId,
            steps: [{ text: 'Check the note', status: 'pending' }],
          },
        ])
      } finally {
        await adapter.dispose()
      }
    })
  })

  it.each([
    [{ PATH: '/usr/bin' }, { PATH: '/usr/bin', NO_PROXY: '127.0.0.1' }],
    [
      { https_proxy: 'http://proxy:8080', no_proxy: 'corp.example' },
      { https_proxy: 'http://proxy:8080', no_proxy: 'corp.example,127.0.0.1' },
    ],
    [
      { HTTP_PROXY: 'http://proxy:8080', No_Proxy: 'corp.example 127.0.0.1' },
      { HTTP_PROXY: 'http://proxy:8080', No_Proxy: 'corp.example 127.0.0.1' },
    ],
    [
      { HTTPS_PROXY: 'http://proxy:8080', NO_PROXY: '*' },
      { HTTPS_PROXY: 'http://proxy:8080', NO_PROXY: '*' },
    ],
  ] as const)(
    'keeps the 127.0.0.1 MCP servers outside a proxy for %j',
    async (environment, expected) => {
      // Claude Code 2.1.332 sends MCP HTTP requests through HTTPS_PROXY or HTTP_PROXY,
      // loopback included, unless NO_PROXY names the host.
      const fake = harness()
      const given = { ...environment }
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery, environment: given })
      try {
        await adapter.startThread('/repo')
        expect(fake.inputs[0]!.options.env).toEqual({
          ...expected,
          CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
        })
        expect(given).toEqual(environment)
      } finally {
        await adapter.dispose()
      }
    },
  )

  it.each([
    [
      { PATH: '/usr/bin' },
      { PATH: '/usr/bin', NO_PROXY: '127.0.0.1', CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' },
    ],
    [
      { PATH: '/usr/bin', CLAUDE_CODE_ENABLE_TODO_TOOLS: '0' },
      { PATH: '/usr/bin', NO_PROXY: '127.0.0.1', CLAUDE_CODE_ENABLE_TODO_TOOLS: '0' },
    ],
  ] as const)(
    'passes CLAUDE_CODE_ENABLE_TODO_TOOLS through the session environment as %j',
    async (environment, expected) => {
      const fake = harness()
      const given = { ...environment }
      const adapter = new ClaudeCodeAdapter({
        createQuery: fake.createQuery,
        environment: given,
      })
      try {
        await adapter.startThread('/repo')
        expect(fake.inputs[0]!.options.env).toEqual(expected)
        expect(given).toEqual(environment)
      } finally {
        await adapter.dispose()
      }
    },
  )
})

describe('Claude SDK user messages', () => {
  it('prepares image steers in order while another prompt can run', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const other = new ClaudeCodeAdapter({ createQuery: harness().createQuery })
    const dir = mkdtempSync(path.join(tmpdir(), 'harness-steer-input-'))
    const image = path.join(dir, 'frame.png')
    writeFileSync(image, Buffer.from([1, 2, 3]))
    let release!: (value: string) => void
    const delayed = new Promise<string>((resolve) => {
      release = resolve
    })
    try {
      const firstThread = await adapter.startThread(dir)
      const otherThread = await other.startThread(dir)
      const prompts = fake.inputs[0]!.prompt[Symbol.asyncIterator]()
      await adapter.sendTurn(firstThread.id, 'start')
      await prompts.next()
      const reader = vi
        .mocked(readFile)
        .mockClear()
        .mockImplementationOnce(() => delayed)
      const a = adapter.steer(firstThread.id, 'first', [image])
      const b = adapter.steer(firstThread.id, 'second')
      await other.sendTurn(otherThread.id, 'independent')
      expect(vi.mocked(readFileSync).mock.calls.filter(([file]) => file === image)).toHaveLength(0)
      expect(reader.mock.calls.filter(([file]) => file === image)).toHaveLength(1)
      release('AQID')
      await Promise.all([a, b])
      expect((await prompts.next()).value?.message.content).toMatchObject([
        { source: { data: 'AQID' } },
        { text: 'first' },
      ])
      expect((await prompts.next()).value?.message.content).toMatchObject([{ text: 'second' }])
      let finish!: (value: string) => void
      const late = new Promise<string>((resolve) => {
        finish = resolve
      })
      reader.mockImplementationOnce(() => late)
      const abandoned = adapter.steer(firstThread.id, 'late', [image])
      await new Promise<void>((resolve) => setImmediate(resolve))
      await adapter.dispose()
      finish('AQID')
      await expect(abandoned).rejects.toThrow()
    } finally {
      release('AQID')
      await Promise.all([adapter.dispose(), other.dispose()])
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps long unicode and multiline prompts in the SDK message body', async () => {
    const text = ` Grüße 🧪\n${'x'.repeat(40_000)}`
    expect((await claudeUserMessage(text)).message).toEqual({
      role: 'user',
      content: [{ type: 'text', text }],
    })
  })

  it('embeds images before text and keeps other selected files readable by path', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'harness-claude-attachment-'))
    try {
      const image = path.join(directory, 'sample.png')
      const document = path.join(directory, 'notes.txt')
      writeFileSync(image, 'image bytes')
      writeFileSync(document, 'notes')
      expect(
        (await claudeUserMessage('Describe these.', [image, document])).message.content,
      ).toEqual([
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: Buffer.from('image bytes').toString('base64'),
          },
        },
        {
          type: 'text',
          text: `Describe these.\n\nAttached file paths:\n- ${JSON.stringify(document)}`,
        },
      ])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

/** Sanitized from a no-prompt capture of claude 2.1.296; see the fixture's note. */
const inventory = JSON.parse(
  readFileSync(new URL('./fixtures/inventory-claude-2.1.296.json', import.meta.url), 'utf8'),
) as {
  initializationResult: { commands: SlashCommand[] }
  systemInit: { skills: string[]; terminal_slash_commands: string[] }
  mcpServerStatus: { atInit: McpServerStatus[]; settled: McpServerStatus[] }
}

describe('live Claude inventory', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  async function liveSession() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const mcpChanged = vi.fn()
    const commandsChanged = vi.fn()
    adapter.on('mcpChanged', mcpChanged)
    adapter.on('commandsChanged', commandsChanged)
    const thread = await adapter.startThread('/repo')
    const query = fake.queries[0]!
    query.mcpStatus = inventory.mcpServerStatus.atInit
    query.commands = inventory.initializationResult.commands
    return { adapter, thread, query, mcpChanged, commandsChanged }
  }

  it('lists the MCP servers and announces once when they finish starting', async () => {
    const { adapter, thread, query, mcpChanged } = await liveSession()
    const servers = await adapter.listMcpServers(thread.id)
    expect(servers.map((server) => [server.id, server.startup?.state])).toEqual([
      ['plugin:acme-docs:acme-docs', 'starting'],
      ['issue-tracker', 'stopped'],
      ['project-notes', 'ready'],
      ['claude.ai Claude Docs', 'starting'],
      ['claude.ai Gmail', 'stopped'],
    ])
    expect(adapter.isMcpLoading()).toBe(true)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(mcpChanged).not.toHaveBeenCalled()
    query.mcpStatus = inventory.mcpServerStatus.settled
    await vi.advanceTimersByTimeAsync(1_000)
    expect(mcpChanged).toHaveBeenCalledOnce()
    expect(adapter.isMcpLoading()).toBe(false)
    const calls = query.mcpStatusCalls
    await vi.advanceTimersByTimeAsync(60_000)
    expect(query.mcpStatusCalls).toBe(calls)
    expect((await adapter.listMcpServers(thread.id))[0]).toMatchObject({
      displayName: 'acme-docs',
      startup: { state: 'ready' },
      tools: [{ name: 'search_docs' }, { name: 'write_page' }, { name: 'fetch_asset' }],
    })
    expect(adapter.isMcpLoading()).toBe(false)
    await adapter.dispose()
  })

  it('stops waiting for a server that never starts after 30 seconds', async () => {
    const { adapter, query, mcpChanged } = await liveSession()
    await vi.advanceTimersByTimeAsync(29_000)
    expect(mcpChanged).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(mcpChanged).toHaveBeenCalledOnce()
    const calls = query.mcpStatusCalls
    expect(calls).toBeLessThanOrEqual(31)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(query.mcpStatusCalls).toBe(calls)
    await adapter.dispose()
  })

  it('stops polling when the session closes', async () => {
    const { adapter, query, mcpChanged } = await liveSession()
    await adapter.dispose()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(query.mcpStatusCalls).toBe(0)
    expect(mcpChanged).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('lists commands, learns skills from system/init and follows command changes', async () => {
    const { adapter, thread, query, commandsChanged } = await liveSession()
    const before = await adapter.listCommands(thread.id)
    expect(before.map((command) => command.name)).toContain('code-review')
    expect(before.map((command) => command.name)).not.toContain('model')
    expect(before.map((command) => command.name)).not.toContain('doctor')
    expect(before.some((command) => command.kind)).toBe(false)

    await adapter.sendTurn(thread.id, '/context')
    const init = { ...initMessage([]), ...inventory.systemInit } as SDKMessage
    query.emitMessage(init)
    await tick()
    expect(commandsChanged).toHaveBeenCalledOnce()
    const after = new Map(
      (await adapter.listCommands(thread.id)).map((command) => [command.name, command]),
    )
    expect(after.get('code-review')?.kind).toBe('skill')
    expect(after.get('pdf')?.kind).toBe('skill')
    expect(after.get('context')?.kind).toBeUndefined()

    // Every run repeats system/init; an unchanged one is not news.
    query.emitMessage({ ...init, uuid: crypto.randomUUID() } as SDKMessage)
    for (let index = 0; index < 20; index += 1)
      query.emitMessage(
        streamEvent(`delta-${index}`, {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'x' },
        }),
      )
    await tick()
    expect(commandsChanged).toHaveBeenCalledOnce()

    query.commands = [
      ...inventory.initializationResult.commands,
      { name: 'ship-it', description: 'Release the current branch', argumentHint: '' },
    ]
    query.emitMessage({
      type: 'system',
      subtype: 'commands_changed',
      commands: query.commands,
      uuid: crypto.randomUUID(),
      session_id: 'session-1',
    } as SDKMessage)
    await tick()
    expect(commandsChanged).toHaveBeenCalledTimes(2)
    expect((await adapter.listCommands(thread.id)).map((command) => command.name)).toContain(
      'ship-it',
    )
    await adapter.dispose()
  })

  it('reads nothing per streamed delta', async () => {
    const { adapter, thread, query, mcpChanged } = await liveSession()
    query.mcpStatus = inventory.mcpServerStatus.settled
    await vi.advanceTimersByTimeAsync(1_000)
    expect(mcpChanged).toHaveBeenCalledOnce()
    const calls = query.mcpStatusCalls
    await adapter.sendTurn(thread.id, 'Work')
    for (let index = 0; index < 50; index += 1)
      query.emitMessage(
        streamEvent(`delta-${index}`, {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'x' },
        }),
      )
    await tick()
    expect(query.mcpStatusCalls).toBe(calls)
    await adapter.dispose()
  })

  it('refuses another thread and reports a closed session', async () => {
    const { adapter, thread } = await liveSession()
    await expect(adapter.listMcpServers('claude-other')).rejects.toThrow('unknown Claude thread')
    await expect(adapter.listCommands('claude-other')).rejects.toThrow('unknown Claude thread')
    await adapter.dispose()
    await expect(adapter.listMcpServers(thread.id)).rejects.toThrow()
    await expect(adapter.listCommands()).rejects.toThrow('not running')
  })
})

function streamEvent(
  uuid: string,
  event: SDKPartialAssistantMessage['event'],
): SDKPartialAssistantMessage {
  return {
    type: 'stream_event',
    event,
    uuid,
    session_id: 'session-1',
    parent_tool_use_id: null,
  }
}

function assistantMessage(id: string, text: string): SDKMessage {
  // SAFETY: The adapter reads only the envelope, message id, model and content of this fixture.
  return {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: crypto.randomUUID(),
    session_id: 'session-1',
    message: {
      id,
      role: 'assistant',
      model: 'claude-opus-5',
      type: 'message',
      content: [{ type: 'text', text }],
    },
  } as unknown as SDKMessage
}

/** The assistant message Claude Code makes up for a request the API refused. */
function apiErrorMessage(text: string, error: string): SDKMessage {
  // SAFETY: The adapter reads only the envelope, error, message id, model and content.
  return {
    type: 'assistant',
    parent_tool_use_id: null,
    error,
    uuid: crypto.randomUUID(),
    session_id: 'session-1',
    message: {
      id: crypto.randomUUID(),
      role: 'assistant',
      model: '<synthetic>',
      type: 'message',
      content: [{ type: 'text', text }],
    },
  } as unknown as SDKMessage
}

/** The `success` result that ends a run on an API error: is_error, its text, no `errors`. */
function apiErrorResult(text: string): SDKMessage {
  const { errors: _errors, ...result } = resultMessage(false) as SDKMessage & { errors?: unknown }
  return { ...result, is_error: true, result: text } as SDKMessage
}

/** One assistant message that starts parallel Bash calls, as Claude sends them. */
function bashCalls(id: string, commands: string[]): SDKMessage {
  // SAFETY: The adapter reads only the envelope, message id, model and content of this fixture.
  return {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: crypto.randomUUID(),
    session_id: 'session-1',
    message: {
      id,
      role: 'assistant',
      model: 'claude-opus-5',
      type: 'message',
      content: commands.map((command, index) => ({
        type: 'tool_use',
        id: `${id}-bash-${index}`,
        name: 'Bash',
        input: { command },
      })),
    },
  } as unknown as SDKMessage
}

function resultMessage(isError: boolean): SDKMessage {
  // SAFETY: This captured result fixture contains every field read by the adapter;
  // the SDK's expanding NonNullableUsage contract adds unrelated telemetry fields.
  return {
    type: 'result',
    subtype: isError ? 'error_during_execution' : 'success',
    is_error: isError,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    modelUsage: {},
    permission_denials: [],
    errors: isError ? ['failed'] : undefined,
    result: isError ? undefined : 'ok',
    uuid: crypto.randomUUID(),
    session_id: 'session-1',
  } as SDKMessage
}

function initMessage(capabilities: string[]): SDKMessage {
  // SAFETY: The adapter reads only the model, version and capabilities of this fixture.
  return {
    type: 'system',
    subtype: 'init',
    model: 'claude-opus-5',
    capabilities,
    uuid: crypto.randomUUID(),
    session_id: 'session-1',
  } as unknown as SDKMessage
}

/** Captured from claude 2.1.296; the SDK's message union does not declare this type. */
function lifecycle(commandUuid: string, state: string): SDKMessage {
  return {
    type: 'command_lifecycle',
    command_uuid: commandUuid,
    state,
    uuid: crypto.randomUUID(),
    session_id: 'session-1',
  } as unknown as SDKMessage
}

function noticeTexts(events: DomainEvent[]) {
  return events.flatMap((event) =>
    event.type === 'item.completed' && event.item.type === 'notice'
      ? [{ turnId: event.item.turnId, text: event.item.text }]
      : [],
  )
}

function messageTexts(events: DomainEvent[]) {
  return events.flatMap((event) =>
    event.type === 'item.completed' && event.item.type === 'message'
      ? [{ turnId: event.item.turnId, text: event.item.text }]
      : [],
  )
}

describe('Claude plan-limit events', () => {
  // Captured from claude 2.1.296 during a turn on 2026-10-16 (ids replaced).
  const rateLimitEvent = (rateLimitInfo: Record<string, unknown>) =>
    ({
      type: 'rate_limit_event',
      rate_limit_info: rateLimitInfo,
      uuid: crypto.randomUUID(),
      session_id: 'session-1',
    }) as unknown as SDKMessage

  it('reports the windows of a rate_limit_event and asks for no new read', async () => {
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const updated = vi.fn()
    const logs: string[] = []
    adapter.on('limitsUpdated', updated)
    adapter.on('log', (line) => logs.push(line))
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Work')

    fake.queries[0]!.emitMessage(
      rateLimitEvent({
        status: 'allowed',
        resetsAt: 1_792_119_600,
        rateLimitType: 'five_hour',
        overageStatus: 'rejected',
        overageDisabledReason: 'org_level_disabled',
        isUsingOverage: false,
        unifiedWindows: { five_hour: { utilization: 0.76, resetsAt: 1_792_119_600 } },
      }),
    )
    // An event without a window this mapping knows changes nothing.
    fake.queries[0]!.emitMessage(rateLimitEvent({ status: 'allowed', rateLimitType: 'overage' }))
    await tick()

    expect(updated).toHaveBeenCalledExactlyOnceWith([
      {
        id: 'five_hour',
        overall: true,
        label: 'Session',
        usedPercent: 76,
        resetsAt: 1_792_119_600_000,
        windowMinutes: 300,
      },
    ])
    expect(logs.filter((line) => line.startsWith('rate limit'))).toEqual([])
    await adapter.dispose()
  })
})

describe('Claude scheduled wake-ups', () => {
  const MINUTE = 60_000
  const adapters: ClaudeCodeAdapter[] = []

  afterEach(async () => {
    await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()))
    vi.useRealTimers()
  })

  /** A local time on Friday 4 December 2026. */
  const at = (hours: number, minutes: number, day = 4) =>
    new Date(2026, 11, day, hours, minutes).getTime()

  /** A session whose turns each make one call and get `result` back, as /loop does. At 12:03. */
  async function looping() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(at(12, 3))
    const fake = harness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    adapters.push(adapter)
    const changes: boolean[] = []
    adapter.on('backgroundWorkChanged', () => changes.push(adapter.hasBackgroundWork()))
    const thread = await adapter.startThread('/repo')
    const query = fake.queries[0]!
    const call = async (
      id: string,
      name: string,
      input: Record<string, unknown>,
      result: unknown,
      isError = false,
    ) => {
      await adapter.sendTurn(thread.id, 'Loop')
      query.emitMessage(taskToolUse(id, name, input))
      const reply = taskToolResult(id, isError ? 'failed' : 'ok', result) as unknown as {
        message: { content: Array<Record<string, unknown>> }
      }
      if (isError) reply.message.content[0]!.is_error = true
      query.emitMessage(reply as unknown as SDKMessage)
      query.emitMessage(resultMessage(false))
      await tick()
    }
    const scheduleWakeup = (id: string, at: number) =>
      call(
        id,
        'ScheduleWakeup',
        { delaySeconds: 300, reason: 'CI takes a while', prompt: '/loop check CI' },
        { scheduledFor: at, clampedDelaySeconds: 300, wasClamped: false },
      )
    return { adapter, changes, query, call, scheduleWakeup }
  }

  it('holds the process until a little after the wake-up a loop scheduled', async () => {
    const { adapter, changes, scheduleWakeup } = await looping()
    await scheduleWakeup('wake-1', Date.now() + 5 * MINUTE)
    expect(adapter.hasBackgroundWork()).toBe(true)
    expect(changes).toEqual([true])

    // Looked for two minutes past its time, then taken as gone.
    await vi.advanceTimersByTimeAsync(7 * MINUTE - 1)
    expect(adapter.hasBackgroundWork()).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('keeps holding while each run of the loop schedules the next', async () => {
    const { adapter, changes, scheduleWakeup } = await looping()
    await scheduleWakeup('wake-1', Date.now() + 5 * MINUTE)
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    // The wake-up starts a run, which schedules the next one.
    await scheduleWakeup('wake-2', Date.now() + 5 * MINUTE)
    await vi.advanceTimersByTimeAsync(6 * MINUTE)
    expect(adapter.hasBackgroundWork()).toBe(true)
    expect(changes).toEqual([true])
  })

  it('says when the agent pings its person, once and only when the call ran', async () => {
    const { adapter, call } = await looping()
    const pings: string[] = []
    const rows: unknown[] = []
    adapter.on('ping', (message) => pings.push(message))
    adapter.on('event', (event) => {
      if (event.type === 'item.completed' && event.item.type === 'tool_call')
        rows.push(event.item.text)
    })
    const input = { message: 'The build is up.', status: 'proactive' }
    await call('ping-1', 'PushNotification', input, { sent: false })
    expect(pings).toEqual(['The build is up.'])
    // The row is the app's own ping, without what Claude Code says of its own push.
    expect([...new Set(rows)]).toEqual(['ping_user\n{"message":"The build is up."}'])
    await call('ping-2', 'PushNotification', input, 'Denied', true)
    await call('read-1', 'Glob', { pattern: '*' }, 'a.ts')
    expect(pings).toHaveLength(1)
  })

  it('lets the process go once the agent ends the loop', async () => {
    const { adapter, changes, call, scheduleWakeup } = await looping()
    await scheduleWakeup('wake-1', Date.now() + 5 * MINUTE)
    await call(
      'wake-2',
      'ScheduleWakeup',
      { stop: true },
      { scheduledFor: 0, clampedDelaySeconds: 0, wasClamped: false, stopped: true },
    )
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('holds for a scheduled task only in the hour before it fires', async () => {
    const { adapter, changes, call } = await looping()
    await call(
      'cron-1',
      'CronCreate',
      { cron: '0 15 * * *', prompt: 'check again', recurring: false },
      { id: 'c1', humanSchedule: 'at 3pm', recurring: false, nextFireAt: at(15, 0) },
    )
    expect(adapter.hasBackgroundWork()).toBe(false)
    await vi.advanceTimersByTimeAsync(at(14, 0) - Date.now() - 1)
    expect(adapter.hasBackgroundWork()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(adapter.hasBackgroundWork()).toBe(true)

    await call('cron-2', 'CronDelete', { id: 'c1' }, { id: 'c1' })
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('holds a recurring task from its cron expression, again after each fire', async () => {
    const { adapter, changes, call } = await looping()
    // `/loop 5m check CI`, on a CLI that does not report the next fire.
    await call(
      'cron-1',
      'CronCreate',
      { cron: '*/5 * * * *', prompt: 'check CI', recurring: true },
      { id: 'c1', humanSchedule: 'every 5 minutes', recurring: true },
    )
    expect(adapter.hasBackgroundWork()).toBe(true)
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(adapter.hasBackgroundWork()).toBe(true)
    // 12:05 has passed; 12:10 is next.
    await vi.advanceTimersByTimeAsync(4 * MINUTE)
    expect(adapter.hasBackgroundWork()).toBe(true)
    await vi.advanceTimersByTimeAsync(3 * 60 * MINUTE)
    expect(adapter.hasBackgroundWork()).toBe(true)
    expect(changes).toEqual([true])

    await call('cron-2', 'CronDelete', { id: 'c1' }, { id: 'c1' })
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('lets a recurring task go when it expires after seven days', async () => {
    const { adapter, changes, call } = await looping()
    await call(
      'cron-1',
      'CronCreate',
      { cron: '0 * * * *', prompt: 'check CI', recurring: true },
      { id: 'c1', humanSchedule: 'hourly', recurring: true },
    )
    expect(adapter.hasBackgroundWork()).toBe(true)
    await vi.advanceTimersByTimeAsync(7 * 24 * 60 * MINUTE - 2 * 60 * MINUTE)
    expect(adapter.hasBackgroundWork()).toBe(true)
    await vi.advanceTimersByTimeAsync(2 * 60 * MINUTE)
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it("finds a one-shot task's time from its expression and does not repeat it", async () => {
    const { adapter, changes, call } = await looping()
    await call(
      'cron-1',
      'CronCreate',
      { cron: '30 14 * * *', prompt: 'check again', recurring: false },
      { id: 'c1', humanSchedule: 'at 2:30pm', recurring: false },
    )
    expect(adapter.hasBackgroundWork()).toBe(false)
    await vi.advanceTimersByTimeAsync(at(13, 30) - Date.now())
    expect(adapter.hasBackgroundWork()).toBe(true)
    await vi.advanceTimersByTimeAsync(at(14, 32) - Date.now())
    expect(adapter.hasBackgroundWork()).toBe(false)
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE)
    expect(changes).toEqual([true, false])
  })

  it('keeps to the reported time when it cannot read the expression', async () => {
    const { adapter, changes, call } = await looping()
    // Nothing reported, nothing read: nothing to hold for.
    await call(
      'cron-1',
      'CronCreate',
      { cron: '0 9 * * MON', prompt: 'check', recurring: true },
      { id: 'c1', humanSchedule: 'Mondays at 9am', recurring: true },
    )
    expect(adapter.hasBackgroundWork()).toBe(false)
    // Reported: held until two minutes past it, and not again.
    await call(
      'cron-2',
      'CronCreate',
      { cron: '@hourly', prompt: 'check', recurring: true },
      { id: 'c2', humanSchedule: 'hourly', recurring: true, nextFireAt: at(13, 0) },
    )
    expect(adapter.hasBackgroundWork()).toBe(true)
    await vi.advanceTimersByTimeAsync(at(13, 2) - Date.now())
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('ignores a call that failed', async () => {
    const { adapter, changes, call } = await looping()
    await call(
      'wake-1',
      'ScheduleWakeup',
      { delaySeconds: 300, reason: 'CI', prompt: '/loop check CI' },
      { scheduledFor: Date.now() + 5 * MINUTE, clampedDelaySeconds: 300, wasClamped: false },
      true,
    )
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(changes).toEqual([])
  })

  it('counts a wake-up and a background task as one piece of work', async () => {
    const { adapter, changes, query, scheduleWakeup } = await looping()
    const tasks = (...ids: string[]) =>
      ({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: ids.map((task_id) => ({ task_id, task_type: 'local_bash', description: 'Check' })),
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
      }) as unknown as SDKMessage
    query.emitMessage(tasks('check'))
    await tick()
    await scheduleWakeup('wake-1', Date.now() + 5 * MINUTE)
    query.emitMessage(tasks())
    await tick()
    expect(adapter.hasBackgroundWork()).toBe(true)
    await vi.advanceTimersByTimeAsync(7 * MINUTE)
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('lists the background shells a user can stop, and stops one by its id', async () => {
    const { adapter, query } = await looping()
    const told: Array<ReadonlyArray<{ id: string; description: string }>> = []
    adapter.on('backgroundTasksChanged', () => told.push(adapter.backgroundTaskList()))
    query.emitMessage({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [
        { task_id: 'b1', task_type: 'local_bash', description: 'python -m http.server 8765' },
        // A helper shows as its call's helper; ambient work is no activity.
        { task_id: 'a1', task_type: 'local_agent', description: 'Explore' },
        { task_id: 'w1', task_type: 'local_bash', description: 'watch', ambient: true },
      ],
      uuid: crypto.randomUUID(),
      session_id: 'session-1',
    } as unknown as SDKMessage)
    await tick()
    expect(adapter.backgroundTaskList()).toEqual([
      { id: 'b1', description: 'python -m http.server 8765', kind: 'command' },
    ])
    expect(adapter.backgroundAgentList()).toEqual([{ id: 'a1', description: 'Explore' }])
    await adapter.stopBackgroundTask('b1')
    // One the process no longer reports is not asked about.
    await adapter.stopBackgroundTask('gone')
    expect(query.stoppedTasks).toEqual(['b1'])
    query.emitMessage({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [],
      uuid: crypto.randomUUID(),
      session_id: 'session-1',
    } as unknown as SDKMessage)
    await tick()
    expect(told).toEqual([
      [{ id: 'b1', description: 'python -m http.server 8765', kind: 'command' }],
      [],
    ])
  })

  it('tells how a background command ended, and what it printed last', async () => {
    const { adapter, query } = await looping()
    const ends: unknown[] = []
    adapter.on('backgroundTaskEnded', (end) => ends.push(end))
    const say = async (subtype: string, more: object) => {
      query.emitMessage({
        type: 'system',
        subtype,
        ...more,
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
      } as unknown as SDKMessage)
      await tick()
    }
    const running = (...ids: string[]) =>
      say('background_tasks_changed', {
        tasks: ids.map((id) => ({
          task_id: id,
          task_type: id === 'a1' ? 'local_agent' : 'local_bash',
          description: id,
        })),
      })
    await running('b1', 'b2', 'a1')
    // Before the list loses it, and after.
    await say('task_updated', { task_id: 'b1', patch: { status: 'failed' } })
    await running('b2', 'a1')
    await say('task_notification', {
      task_id: 'b1',
      status: 'failed',
      output_file: '',
      summary: 'Background command "b1" failed with exit code 1',
    })
    // A helper's end is its row's; a command that never ran in the background has none here.
    await say('task_notification', { task_id: 'a1', status: 'failed', summary: '' })
    await say('task_updated', { task_id: 'f1', patch: { status: 'completed' } })
    expect(ends).toEqual([
      { id: 'b1', how: 'failed' },
      { id: 'b1', how: 'failed', exitCode: 1 },
    ])
  })

  describe('a Stop while only background helpers work', () => {
    const report = (query: FakeQuery, ...tasks: Array<[id: string, type: string]>) =>
      query.emitMessage({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: tasks.map(([task_id, task_type]) => ({ task_id, task_type, description: task_id })),
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
      } as unknown as SDKMessage)

    it('ends them with an interrupt, and waits for no turn about them', async () => {
      const { adapter, query } = await looping()
      report(query, ['a1', 'local_agent'], ['b1', 'local_bash'])
      await tick()
      // As claude 2.1.354 does it: the helpers go, the shell command stays, then the answer.
      vi.spyOn(query, 'interrupt').mockImplementationOnce(async () => {
        query.interrupts += 1
        query.emitMessage({
          type: 'system',
          subtype: 'task_notification',
          task_id: 'a1',
          status: 'stopped',
          output_file: '',
          summary: '',
          uuid: crypto.randomUUID(),
          session_id: 'session-1',
        } as unknown as SDKMessage)
        report(query, ['b1', 'local_bash'])
        return { still_queued: [] }
      })
      await adapter.interrupt()
      await tick()
      expect(query.interrupts).toBe(1)
      expect(query.closed).toBe(false)
      expect(adapter.backgroundAgentList()).toEqual([])
      expect(adapter.backgroundTaskList().map((task) => task.id)).toEqual(['b1'])
      expect(adapter.hasPendingBackgroundAgentReport()).toBe(false)
    })

    it('asks nothing of a Claude at rest, or beside shell commands alone', async () => {
      const { adapter, query } = await looping()
      await adapter.interrupt()
      report(query, ['b1', 'local_bash'])
      await tick()
      await adapter.interrupt()
      expect(query.interrupts).toBe(0)
    })

    it('says why when Claude refuses it, and still expects a report of one that ends later', async () => {
      const { adapter, query } = await looping()
      report(query, ['a1', 'local_agent'])
      await tick()
      vi.spyOn(query, 'interrupt').mockRejectedValueOnce(new Error('not now'))
      await expect(adapter.interrupt()).rejects.toThrow('not now')
      report(query)
      await tick()
      expect(adapter.hasPendingBackgroundAgentReport()).toBe(true)
    })

    it('ends a Claude that does not answer it', async () => {
      const fake = harness()
      const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery, stopTimeoutMs: 30 })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        await adapter.startThread('/repo')
        const query = fake.queries[0]!
        report(query, ['a1', 'local_agent'])
        await tick()
        vi.spyOn(query, 'interrupt').mockReturnValueOnce(new Promise(() => {}))
        await adapter.interrupt()
        expect(query.closed).toBe(true)
        expect(adapter.backgroundAgentList()).toEqual([])
        expect(events.filter((event) => event.type === 'turn.completed')).toEqual([])
      } finally {
        await adapter.dispose()
      }
    })
  })

  it('tells when only a background helper starts or ends, and counts a workflow as one', async () => {
    const { adapter, query } = await looping()
    let told = 0
    adapter.on('backgroundTasksChanged', () => void (told += 1))
    const report = async (...tasks: Array<{ task_id: string; task_type: string }>) => {
      query.emitMessage({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: tasks.map((task) => ({ ...task, description: task.task_id })),
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
      } as unknown as SDKMessage)
      await tick()
    }
    const helper = { task_id: 'a1', task_type: 'local_agent' }
    await report(helper)
    expect(told).toBe(1)
    await report(helper, { task_id: 'w1', task_type: 'local_workflow' })
    expect(adapter.backgroundAgentList().map((one) => one.id)).toEqual(['a1', 'w1'])
    // Only the workflow can be stopped from the list of tasks.
    expect(adapter.backgroundTaskList().map((one) => one.id)).toEqual(['w1'])
    await report()
    expect(adapter.backgroundAgentList()).toEqual([])
    expect(told).toBe(3)
  })

  it('says what a subagent left running runs, and leads to no row for it', async () => {
    const { adapter, query } = await looping()
    const send = async (message: object) => {
      query.emitMessage({
        ...message,
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
      } as unknown as SDKMessage)
      await tick()
    }
    const input = { command: 'pnpm dev', description: 'Start the server' }
    await send({
      type: 'assistant',
      message: {
        id: 'msg_child',
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_child', name: 'Bash', input }],
      },
      parent_tool_use_id: 'toolu_agent',
    })
    await send({
      type: 'system',
      subtype: 'task_started',
      task_id: 'b1',
      tool_use_id: 'toolu_child',
      task_type: 'local_bash',
      description: 'Start the server',
    })
    await send({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'Start the server' }],
    })
    expect(adapter.backgroundTaskList()).toEqual([
      { id: 'b1', description: 'Start the server', kind: 'command', command: 'pnpm dev' },
    ])
  })

  it('says what a background task is, what it runs and which call started it', async () => {
    const { adapter, query } = await looping()
    const send = async (message: object) => {
      query.emitMessage({
        ...message,
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
      } as unknown as SDKMessage)
      await tick()
    }
    await send({
      type: 'assistant',
      message: {
        id: 'msg_dev',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_dev',
            name: 'Bash',
            input: {
              command: 'pnpm dev',
              description: 'Start the server',
              run_in_background: true,
            },
          },
        ],
      },
      parent_tool_use_id: null,
    })
    await send({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'Start the server' }],
    })
    const listed = { id: 'b1', description: 'Start the server', kind: 'command' }
    expect(adapter.backgroundTaskList()).toEqual([listed])
    let told = 0
    adapter.on('backgroundTasksChanged', () => void (told += 1))
    await send({
      type: 'system',
      subtype: 'task_started',
      task_id: 'b1',
      tool_use_id: 'toolu_dev',
      task_type: 'local_bash',
      description: 'Start the server',
    })
    expect(told).toBe(1)
    expect(adapter.backgroundTaskList()).toEqual([
      { ...listed, command: 'pnpm dev', itemId: 'toolu_dev-call' },
    ])
  })

  it('tells when it stops waiting for the report of a helper that never came', async () => {
    const { adapter, query } = await looping()
    let told = 0
    adapter.on('backgroundTasksChanged', () => void (told += 1))
    for (const tasks of [[{ task_id: 'a1', task_type: 'local_agent', description: 'a1' }], []]) {
      query.emitMessage({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks,
        uuid: crypto.randomUUID(),
        session_id: 'session-1',
      } as unknown as SDKMessage)
      await tick()
    }
    expect(adapter.hasPendingBackgroundAgentReport()).toBe(true)
    expect(told).toBe(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(adapter.hasPendingBackgroundAgentReport()).toBe(false)
    expect(told).toBe(3)
  })

  it('cuts a background task’s description to the contract’s 2000 characters, and lists no id past 200', async () => {
    const { adapter, query } = await looping()
    const long = `node serve.js ${'--flag=value '.repeat(400)}`
    query.emitMessage({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [
        { task_id: 'b1', task_type: 'local_bash', description: long },
        { task_id: 'b2', task_type: 'local_bash', description: 'npm run dev' },
        { task_id: 'x'.repeat(201), task_type: 'local_bash', description: 'too long an id' },
      ],
      uuid: crypto.randomUUID(),
      session_id: 'session-1',
    } as unknown as SDKMessage)
    await tick()
    const [cut, plain, ...rest] = adapter.backgroundTaskList()
    expect(rest).toEqual([])
    expect(plain).toEqual({ id: 'b2', description: 'npm run dev', kind: 'command' })
    expect(cut!.description).toHaveLength(2000)
    expect(cut!.description).toBe(`${long.slice(0, 1999)}…`)
    // The list is one the contract accepts whole.
    expect(
      methods['backgroundTasks.list'].result.safeParse({
        tasks: adapter
          .backgroundTaskList()
          .map((task) => ({ ...task, threadId: 'th1', startedAt: 1 })),
      }).success,
    ).toBe(true)
    // Never half of a character: an emoji that straddles the cut goes whole.
    const emoji = `${'a'.repeat(1998)}😀😀`
    expect(boundedTaskDescription(emoji)).toBe(`${'a'.repeat(1998)}…`)
    expect(boundedTaskDescription('short')).toBe('short')
  })

  it('ends the hold with the process that kept the schedule', async () => {
    const { adapter, changes, query, scheduleWakeup } = await looping()
    await scheduleWakeup('wake-1', Date.now() + 5 * MINUTE)
    query.close()
    await tick()
    expect(adapter.hasBackgroundWork()).toBe(false)
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(changes).toEqual([true, false])
  })
})
