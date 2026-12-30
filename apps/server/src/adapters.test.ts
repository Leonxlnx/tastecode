import { realpathSync } from 'node:fs'
import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CustomHarness, ProviderId } from '@harness/contracts'
import type { StartOptions } from './adapters.js'
import { isProviderSessionMissing } from './provider-session.js'

/**
 * Listing OpenCode models spawns a real `opencode serve` process for the
 * duration of the call. These tests pin the property that made a renderer
 * refresh loop harmless again: concurrent listings share one adapter run
 * instead of forking one process each.
 */

const constructed: FakeOpenCodeAdapter[] = []
let failOpenCodeThreadStart = false
let openingFailure: 'initialize' | 'session' | 'missing' | undefined
let release: (() => void) | undefined
const turnAdapters: FakeTurnAdapter[] = []

class FakeTurnAdapter {
  readonly capabilities = {
    steer: false,
    fork: false,
    interrupt: true,
    reasoningItems: true,
    approvals: false,
    images: false,
  }
  readonly provider: 'grok' | 'antigravity' | 'claude-code' | 'cursor' | 'opencode' | 'codex' | 'pi'
  disposed = false
  approval: string | undefined
  disconnected: (() => void) | undefined
  setApproval(approval: string): void {
    this.approval = approval
  }
  onDisconnected(listener: () => void): () => void {
    this.disconnected = listener
    return () => {
      this.disconnected = undefined
    }
  }
  startOptions: Record<string, unknown> | undefined
  turnOptions: Record<string, unknown> | undefined
  launchOptions: Record<string, unknown> | undefined
  resume: { threadId: string; providerSessionId: string; workspacePath: string } | undefined
  acpResume: { threadId: string; workspacePath: string } | undefined
  #providerSessionListeners: Array<(providerSessionId: string) => void> = []

  constructor(provider: FakeTurnAdapter['provider'], options?: Record<string, unknown>) {
    this.provider = provider
    this.launchOptions = options
    turnAdapters.push(this)
  }

  on(event?: string, listener?: (providerSessionId: string) => void): this {
    if (event === 'providerSessionId' && listener) this.#providerSessionListeners.push(listener)
    return this
  }

  emit(event: string, providerSessionId: string): void {
    if (event !== 'providerSessionId') return
    for (const listener of this.#providerSessionListeners) listener(providerSessionId)
  }

  async startThread(workspacePath: string, options: Record<string, unknown>) {
    if (openingFailure === 'session') throw new Error('session failed')
    if (openingFailure === 'missing') {
      throw Object.assign(new Error('no such session'), { code: 'provider_session_missing' })
    }
    this.startOptions = options
    return {
      id: `${this.provider}-thread`,
      provider: this.provider,
      workspacePath,
      createdAt: 1,
    }
  }

  async sendTurn(
    _threadId: string,
    _text: string,
    _attachments: string[] | undefined,
    options: Record<string, unknown> | undefined,
  ) {
    this.turnOptions = options
    return `${this.provider}-turn`
  }

  async interrupt(): Promise<void> {}
  dispose(): void {
    this.disposed = true
  }
}

class FakeResumableAdapter extends FakeTurnAdapter {
  async start() {
    if (openingFailure === 'initialize') throw new Error('initialize failed')
  }

  async resumeThread(threadId: string, workspacePath: string, options: Record<string, unknown>) {
    const thread = await this.startThread(workspacePath, options)
    this.acpResume = { threadId, workspacePath }
    return { ...thread, id: threadId }
  }
}

class FakeCursorAdapter extends FakeResumableAdapter {
  readonly promptLimit = 15_000

  constructor(options?: Record<string, unknown>) {
    super('cursor', options)
  }
}

class FakeCodexAdapter extends FakeResumableAdapter {
  constructor(options?: Record<string, unknown>) {
    super('codex', options)
  }

  async listModels() {
    return []
  }
}

class FakeGrokAdapter extends FakeTurnAdapter {
  providerSessionId: string | undefined

  constructor(options?: Record<string, unknown>) {
    super('grok', options)
  }

  override async startThread(workspacePath: string, options: Record<string, unknown>) {
    this.providerSessionId = 'grok-created-session'
    return super.startThread(workspacePath, options)
  }

  async resumeThread(
    threadId: string,
    providerSessionId: string,
    workspacePath: string,
    options: Record<string, unknown>,
  ) {
    this.providerSessionId = providerSessionId
    this.resume = { threadId, providerSessionId, workspacePath }
    this.startOptions = options
    return { id: threadId, provider: 'grok' as const, workspacePath, createdAt: 1 }
  }
}

class FakeAcpAdapter extends FakeResumableAdapter {
  constructor(
    readonly agentId: string,
    options?: Record<string, unknown>,
  ) {
    super('grok', options)
  }

  respondToApproval(): void {}
}

class FakeAntigravityAdapter extends FakeResumableAdapter {
  readonly resumable = true

  constructor(options?: Record<string, unknown>) {
    super('antigravity', options)
  }

  respondToApproval(): void {}
  setApproval(): void {}
  async listCommands() {
    return []
  }
  onCommandsChanged() {
    return () => {}
  }
  onDisconnected() {
    return () => {}
  }
}

class FakeClaudeCodeAdapter extends FakeResumableAdapter {
  readonly inventoryListeners = new Map<string, Set<() => void>>()
  readonly inventoryReads: Array<[string, string | undefined]> = []

  constructor(options?: Record<string, unknown>) {
    super('claude-code', options)
  }

  async listModels() {
    return []
  }

  override on(event?: string, listener?: (value: string) => void): this {
    if ((event === 'mcpChanged' || event === 'commandsChanged') && listener) {
      const listeners = this.inventoryListeners.get(event) ?? new Set()
      listeners.add(listener as () => void)
      this.inventoryListeners.set(event, listeners)
      return this
    }
    return super.on(event, listener)
  }

  off(event: string, listener: () => void): this {
    this.inventoryListeners.get(event)?.delete(listener)
    return this
  }

  emitInventory(event: 'mcpChanged' | 'commandsChanged'): void {
    for (const listener of this.inventoryListeners.get(event) ?? []) listener()
  }

  async listMcpServers(threadId?: string) {
    this.inventoryReads.push(['mcp', threadId])
    return []
  }

  isMcpLoading(): boolean {
    return true
  }

  async listCommands(threadId?: string) {
    this.inventoryReads.push(['commands', threadId])
    return [{ name: 'context', description: 'Show current context usage' }]
  }
}

class FakePiAdapter extends FakeTurnAdapter {
  constructor(options?: Record<string, unknown>) {
    super('pi', options)
  }

  async listModels() {
    return [{ id: 'pi-model', name: 'Pi model' }]
  }
}

class FakeOpenCodeAdapter extends FakeResumableAdapter {
  constructor(options?: Record<string, unknown>) {
    super('opencode', options)
    constructed.push(this)
  }
  override async startThread(workspacePath: string, options: Record<string, unknown>) {
    if (failOpenCodeThreadStart) throw new Error('openCode startThread failed')
    return super.startThread(workspacePath, options)
  }
  async listModels() {
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return []
  }
}

vi.mock('@harness/adapter-opencode', () => ({
  OpenCodeAdapter: FakeOpenCodeAdapter,
  OPENCODE_CAPABILITIES: {
    steer: false,
    fork: false,
    interrupt: true,
    reasoningItems: true,
    approvals: true,
    images: false,
  },
}))

vi.mock('@harness/adapter-grok', () => ({
  GrokAdapter: FakeGrokAdapter,
  grokCommand: () => 'grok',
  grokContextEnvironment: () => undefined,
}))
vi.mock('@harness/adapter-acp', () => ({
  AcpAdapter: FakeAcpAdapter,
  prepareAcpMcpServers: (servers: unknown[]) =>
    servers.map((server) => ({ name: (server as { id: string }).id })),
}))
vi.mock('@harness/adapter-claude-code', () => ({
  ClaudeCodeAdapter: FakeClaudeCodeAdapter,
}))
vi.mock('@harness/adapter-antigravity', () => ({
  AntigravityAdapter: FakeAntigravityAdapter,
}))
vi.mock('@harness/adapter-cursor', () => ({ CursorAdapter: FakeCursorAdapter }))
vi.mock('@harness/adapter-codex', () => ({ CodexAdapter: FakeCodexAdapter }))
vi.mock('@harness/adapter-pi', () => ({ PiAdapter: FakePiAdapter }))
const spawnedCli = vi.hoisted(() => [] as Array<{ cwd: string | undefined; env: unknown }>)
vi.mock('@harness/proc/cli', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc/cli')>()),
  spawnCli: (_command: string, _args: string[], options: { cwd?: string; env?: unknown }) => {
    spawnedCli.push({ cwd: options.cwd, env: options.env })
    return { pid: 1 }
  },
}))

const { providerRuntime, stopModelListings } = await import('./adapters.js')

afterEach(() => {
  constructed.length = 0
  failOpenCodeThreadStart = false
  openingFailure = undefined
  turnAdapters.length = 0
  release = undefined
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('resumable provider setup', () => {
  it.each(['grok', 'claude-code'] as const)(
    'forwards live %s approval changes',
    async (provider) => {
      const { session } = await providerRuntime(provider, () => {}).start('/repo', {
        approval: 'full',
        // Any other print session of Grok is resumed instead (below).
        ...(provider === 'grok' ? { ephemeral: true } : {}),
      })
      await session.setApproval!('ask')
      expect(turnAdapters.at(-1)!.approval).toBe('ask')
      if (provider === 'claude-code') {
        const listener = vi.fn()
        const unsubscribe = session.onDisconnected!(listener)
        turnAdapters.at(-1)!.disconnected!()
        expect(listener).toHaveBeenCalledOnce()
        unsubscribe()
        expect(turnAdapters.at(-1)!.disconnected).toBeUndefined()
      }
    },
  )

  it.each([
    ['cursor', {}],
    ['opencode', {}],
    ['acp', { agent: 'gemini' }],
  ] as const)(
    'resumes a %s chat that moved here by its own session, under the chat id',
    async (provider, options) => {
      const runtime = providerRuntime(provider, () => {})
      const moved = await runtime.resume!('codex-chat', '/repo', {
        ...options,
        providerSessionId: `${provider}-native`,
      })
      expect(moved.thread.id).toBe('codex-chat')
      expect(turnAdapters.at(-1)!.acpResume).toEqual({
        threadId: `${provider}-native`,
        workspacePath: '/repo',
      })

      // A chat that started here resumes by its own id, as before.
      const own = await runtime.resume!(`${provider}-chat`, '/repo', options)
      expect(own.thread.id).toBe(`${provider}-chat`)
      expect(turnAdapters.at(-1)!.acpResume?.threadId).toBe(`${provider}-chat`)
    },
  )

  it('shows and stops what an Antigravity agent left running', async () => {
    const { session } = await providerRuntime('antigravity', () => {}).start('/repo', {})
    const stopBackgroundTask = vi.fn(async () => {})
    const on = vi.fn()
    Object.assign(turnAdapters.at(-1)!, {
      hasBackgroundWork: () => true,
      reportsBackgroundWork: () => false,
      backgroundTasks: () => [{ id: 'c1', description: 'npm run dev' }],
      stopBackgroundTask,
      on,
    })
    expect(session.hasBackgroundWork!()).toBe(true)
    expect(session.reportsBackgroundWork!()).toBe(false)
    expect(session.backgroundTasks!()).toEqual([{ id: 'c1', description: 'npm run dev' }])
    await session.stopBackgroundTask!('c1')
    expect(stopBackgroundTask).toHaveBeenCalledWith('c1')
    const listener = () => {}
    session.onBackgroundWorkChanged!(listener)
    session.onBackgroundTasksChanged!(listener)
    session.onBackgroundTaskEnded!(listener)
    session.onBackgroundTasksLost!(listener)
    expect(on.mock.calls.map(([event]) => event)).toEqual([
      'backgroundWorkChanged',
      'backgroundTasksChanged',
      'backgroundTaskEnded',
      'backgroundTasksLost',
    ])
  })

  it('passes on how long a prompt a command-line engine can take', async () => {
    const { session } = await providerRuntime('cursor', () => {}).start('/repo', {})
    expect(session.promptLimit).toBe(15_000)
    const antigravity = await providerRuntime('antigravity', () => {}).start('/repo', {})
    expect(antigravity.session.promptLimit).toBeUndefined()
    const codex = await providerRuntime('codex', () => {}).start('/repo', {})
    expect(codex.session.promptLimit).toBeUndefined()
  })

  it.each(['antigravity', 'cursor', 'pi'] as const)(
    'forwards managed MCP servers and credentials into %s sessions',
    async (provider) => {
      const mcpServers = [
        {
          id: 'tastecode',
          enabled: true as const,
          transport: { type: 'http' as const, url: 'http://127.0.0.1:4321/agents/abc' },
        },
      ]
      const mcpCredentials = { token: 'Bearer test' }
      await providerRuntime(provider, () => {}).start('/repo', { mcpServers, mcpCredentials })
      const adapter = turnAdapters.at(-1)!
      if (provider === 'cursor') {
        expect(adapter.launchOptions).toMatchObject({ mcpServers, mcpCredentials })
      } else {
        expect(adapter.startOptions).toMatchObject({ mcpServers, mcpCredentials })
      }
    },
  )

  it('resumes an MCP-enabled Grok session a chat moved to, under the chat id', async () => {
    const runtime = providerRuntime('grok', () => {})
    const { thread } = await runtime.resume!('codex-chat', '/repo', {
      providerSessionId: 'acp-grok-native-session',
    })
    expect(thread.id).toBe('codex-chat')
    expect(turnAdapters.at(-1)).toBeInstanceOf(FakeAcpAdapter)
    expect(turnAdapters.at(-1)!.acpResume?.threadId).toBe('acp-grok-native-session')
  })

  it('reports live limit windows only from a Claude session on the default account', async () => {
    const harness: CustomHarness = {
      id: 'claude-wrapper',
      displayName: 'Claude wrapper',
      provider: 'claude-code',
      command: process.execPath,
      args: [],
    }
    const runtime = providerRuntime(
      'claude-code',
      () => {},
      () => harness,
    )
    // A wrapper runs from a real project folder.
    const workspace = realpathSync(os.tmpdir())
    const own = await runtime.start(workspace, {})
    expect(own.session.onLimitsUpdated).toBeTypeOf('function')
    expect(own.session.onUsageChanged).toBeUndefined()
    // A wrapper may run another account, whose windows are not the default account's.
    const wrapped = await runtime.start(workspace, { agent: harness.id })
    expect(wrapped.session.onLimitsUpdated).toBeUndefined()
  })

  it.each(['codex', 'claude-code'] as const)(
    'starts, resumes and lists %s models as the account in its folder',
    async (provider) => {
      const home = 'D:\\accounts\\codex-work'
      const runtime = providerRuntime(
        provider,
        () => {},
        () => undefined,
        home,
      )
      await runtime.start('/repo', {})
      await runtime.resume!('existing-thread', '/repo', {})
      await runtime.listModels()
      expect(turnAdapters.map((adapter) => adapter.launchOptions?.['accountHome'])).toEqual([
        home,
        home,
        home,
      ])

      // The default account gets exactly the options it always had.
      turnAdapters.length = 0
      await providerRuntime(provider, () => {}).start('/repo', {})
      expect(turnAdapters[0]?.launchOptions).not.toHaveProperty('accountHome')
    },
  )

  it("forwards the live Claude session's MCP servers and commands", async () => {
    const { thread, session } = await providerRuntime('claude-code', () => {}).start('/repo', {})
    const adapter = turnAdapters.at(-1) as FakeClaudeCodeAdapter
    await expect(session.listMcpServers!(thread.id)).resolves.toEqual([])
    expect(session.isMcpLoading!(thread.id)).toBe(true)
    await expect(session.listCommands!(thread.id)).resolves.toEqual([
      { name: 'context', description: 'Show current context usage' },
    ])
    expect(adapter.inventoryReads).toEqual([
      ['mcp', thread.id],
      ['commands', thread.id],
    ])

    const mcp = vi.fn()
    const commands = vi.fn()
    const offMcp = session.onMcpChanged!(mcp)
    const offCommands = session.onCommandsChanged!(commands)
    adapter.emitInventory('mcpChanged')
    adapter.emitInventory('commandsChanged')
    offMcp?.()
    offCommands?.()
    adapter.emitInventory('mcpChanged')
    adapter.emitInventory('commandsChanged')
    expect([mcp.mock.calls.length, commands.mock.calls.length]).toEqual([1, 1])
  })

  it('forwards how a background task of a live Claude session ended', async () => {
    const { session } = await providerRuntime('claude-code', () => {}).start('/repo', {})
    const on = vi.spyOn(turnAdapters.at(-1) as FakeClaudeCodeAdapter, 'on')
    const heard = vi.fn()
    session.onBackgroundTaskEnded!(heard)
    expect(on).toHaveBeenCalledWith('backgroundTaskEnded', heard)
  })

  it.each([false, true])(
    'passes Claude MCP options and cleans up a failed open (resume: %s)',
    async (resume) => {
      const runtime = providerRuntime('claude-code', () => {})
      const options: StartOptions = {
        model: 'opus',
        mcpServers: [{ id: 'hidden', enabled: false }],
        mcpCredentials: { 'credential-ref': 'fixture-value' },
      }
      const open = () =>
        resume
          ? runtime.resume!('claude-existing', '/repo', options)
          : runtime.start('/repo', options)
      const result = await open()
      expect(turnAdapters.at(-1)!.startOptions).toMatchObject(options)
      await result.session.dispose()
      openingFailure = 'session'
      await expect(open()).rejects.toThrow('session failed')
      expect(turnAdapters.at(-1)!.disposed).toBe(true)
    },
  )
  it.each(['cursor', 'opencode', 'codex', 'acp'] as const)(
    'preserves %s source, session identity, and option forwarding on start and resume',
    async (provider) => {
      const source: CustomHarness = {
        id: 'custom-source',
        displayName: 'Custom',
        provider,
        command: 'custom-agent',
        args: [],
      }
      const runtime = providerRuntime(
        provider,
        () => {},
        () => source,
      )
      for (const resume of [false, true]) {
        for (const populated of [false, true]) {
          const options: StartOptions = {
            agent: source.id,
            model: populated ? 'chosen-model' : '',
            effort: populated ? 'high' : '',
            serviceTier: populated ? 'fast' : '',
            approval: populated ? 'ask' : undefined,
            instructions: populated ? 'instructions' : '',
            mcpServers: [],
            mcpCredentials: {},
            ephemeral: true,
          }
          const result = resume
            ? await runtime.resume!('existing-thread', 'C:\\repo', options)
            : await runtime.start('C:\\repo', options)
          const adapter = turnAdapters.at(-1)!
          const { model, effort, approval, instructions } = options
          const expected =
            provider === 'acp'
              ? { model, effort, approval, instructions }
              : populated
                ? {
                    approval,
                    instructions,
                    ...(provider === 'codex' ? {} : { model, effort: 'high' }),
                    ...(provider === 'cursor' ? { serviceTier: 'fast' } : {}),
                  }
                : {}
          if (provider === 'codex' && !resume) expect(adapter.startOptions).toBe(options)
          else expect(adapter.startOptions).toStrictEqual(expected)
          expect(result.session).toBe(adapter)
          expect(adapter.acpResume).toStrictEqual(
            resume ? { threadId: 'existing-thread', workspacePath: 'C:\\repo' } : undefined,
          )
          if (resume) expect(result.thread.id).toBe('existing-thread')
          expect(adapter.launchOptions).toStrictEqual({
            spawn: expect.any(Function),
            ...(provider === 'cursor' ? { run: expect.any(Function) } : {}),
            ...(provider === 'acp' ? { name: 'Custom', command: 'custom-agent', args: [] } : {}),
            ...(provider === 'codex' || provider === 'opencode' || provider === 'cursor'
              ? { mcpServers: [], mcpCredentials: {} }
              : {}),
            // A wrapper may run another account, so its limit windows stay out of the default's.
            ...(provider === 'codex' ? { liveLimits: false } : {}),
          })
          if (adapter instanceof FakeAcpAdapter) expect(adapter.agentId).toBe(source.id)
        }
      }
    },
  )

  it('launches a Codex wrapper from the chat project, not the server folder', async () => {
    // Anything but the server's own folder, which the wrapper would otherwise use.
    const workspace = realpathSync(os.tmpdir())
    const runtime = providerRuntime(
      'codex',
      () => {},
      () => ({
        id: 'custom-source',
        displayName: 'Custom',
        provider: 'codex',
        command: process.execPath,
        args: [],
      }),
    )
    for (const resume of [false, true]) {
      spawnedCli.length = 0
      if (resume) await runtime.resume!('existing-thread', workspace, { agent: 'custom-source' })
      else await runtime.start(workspace, { agent: 'custom-source' })
      const spawn = turnAdapters.at(-1)!.launchOptions!.spawn as (
        command: string,
        args: string[],
        options?: object,
      ) => unknown
      spawn('codex', ['app-server'])
      expect(spawnedCli).toEqual([
        {
          cwd: workspace,
          env: expect.objectContaining({ HARNESS_WORKSPACE_PATH: workspace }),
        },
      ])
    }
  })

  it.each([
    ['codex', 'initialize', 'initialize app-server', 'initialize app-server'],
    ['codex', 'session', undefined, undefined],
    ['opencode', 'initialize', 'start its server', 'start its server'],
    ['opencode', 'session', 'create a session', 'resume its session'],
    ['acp', 'session', 'start a session', 'open its saved session'],
  ] as const)(
    'disposes %s on %s failure and keeps phase errors',
    async (provider, stage, startPhase, resumePhase) => {
      openingFailure = stage
      const runtime = providerRuntime(
        provider,
        () => {},
        () => ({
          id: 'custom-source',
          displayName: 'Custom',
          provider,
          command: 'custom-agent',
          args: [],
        }),
      )
      for (const resume of [false, true]) {
        const opening = resume
          ? runtime.resume!('existing-thread', '/repo', { agent: 'custom-source' })
          : runtime.start('/repo', { agent: 'custom-source' })
        const phase = resume ? resumePhase : startPhase
        await expect(opening).rejects.toThrow(
          phase ? `Custom could not ${phase}: ${stage} failed` : `${stage} failed`,
        )
        expect(turnAdapters.at(-1)?.disposed).toBe(true)
      }
    },
  )

  it('disposes a custom OpenCode session when its resume deadline expires', async () => {
    vi.useFakeTimers()
    const resume = vi
      .spyOn(FakeOpenCodeAdapter.prototype, 'resumeThread')
      .mockImplementation(() => new Promise(() => {}))
    const runtime = providerRuntime(
      'opencode',
      () => {},
      () => ({
        id: 'custom-source',
        displayName: 'Custom',
        provider: 'opencode',
        command: 'custom-agent',
        args: [],
      }),
    )
    const failed = expect(
      runtime.resume!('existing-thread', '/repo', { agent: 'custom-source' }),
    ).rejects.toThrow('Custom timed out while trying to resume its session')
    await vi.waitFor(() => expect(resume).toHaveBeenCalled())
    // As long as the adapter's own limits: a busy computer needs minutes, not 25 seconds.
    await vi.advanceTimersByTimeAsync(300_000)
    expect(constructed.at(-1)?.disposed).toBe(false)
    await vi.advanceTimersByTimeAsync(300_000)
    await failed
    expect(constructed.at(-1)?.disposed).toBe(true)
  })

  it.each([
    ['grok', {}, 'acp-grok-session'],
    ['acp', { agent: 'gemini' }, 'acp-gemini-session'],
    ['antigravity', {}, 'acp-antigravity-session'],
    ['codex', {}, 'codex-session'],
    ['claude-code', {}, 'claude-session'],
  ] as const)(
    'ends a %s agent that never answers its resume when the resume is cancelled',
    async (provider, options, threadId) => {
      const adapter = {
        antigravity: FakeAntigravityAdapter,
        codex: FakeCodexAdapter,
        'claude-code': FakeClaudeCodeAdapter,
        grok: FakeAcpAdapter,
        acp: FakeAcpAdapter,
      }[provider]
      const resume = vi
        .spyOn(adapter.prototype, 'resumeThread')
        .mockImplementation(() => new Promise(() => {}))
      const cancel = new AbortController()
      const resuming = expect(
        providerRuntime(provider, () => {}).resume!(threadId, '/repo', {
          ...options,
          cancel: cancel.signal,
        }),
      ).rejects.toThrow('cancelled')
      // The adapter is loaded first, which takes seconds on a busy PC.
      await vi.waitFor(() => expect(resume).toHaveBeenCalled(), 30_000)
      expect(turnAdapters.at(-1)!.disposed).toBe(false)

      cancel.abort()
      await resuming
      expect(turnAdapters.at(-1)!.disposed).toBe(true)
    },
  )

  it('starts no agent for a resume that was cancelled before it began', async () => {
    const resume = vi.spyOn(FakeAntigravityAdapter.prototype, 'resumeThread')
    resume.mockClear()
    await expect(
      providerRuntime('antigravity', () => {}).resume!('acp-antigravity-session', '/repo', {
        cancel: AbortSignal.abort(),
      }),
    ).rejects.toThrow('cancelled')
    expect(resume).not.toHaveBeenCalled()
    expect(turnAdapters.at(-1)!.disposed).toBe(true)
  })
})

describe('Pi runtime setup', () => {
  const harness: CustomHarness = {
    id: 'custom-pi',
    displayName: 'Custom Pi',
    provider: 'pi',
    command: 'my-pi',
    args: ['--profile', 'work'],
  }

  it('starts the installed Pi CLI without a custom harness', async () => {
    const runtime = providerRuntime('pi', () => {})
    const options = {
      model: 'pi-model',
      effort: 'high',
      approval: 'full' as const,
      instructions: 'Help',
    }
    const { thread, session } = await runtime.start('/repo', options)
    const adapter = turnAdapters.at(-1)!
    expect(thread.provider).toBe('pi')
    expect(session).toBe(adapter)
    expect(adapter.launchOptions).toEqual({ command: 'pi', workspacePath: '/repo' })
    expect(adapter.startOptions).toEqual(options)
    expect(adapter.disposed).toBe(false)
  })

  it('lists native Pi models and disposes its discovery session', async () => {
    const models = await providerRuntime('pi', () => {}).listModels()
    expect(models).toEqual([{ id: 'pi-model', name: 'Pi model' }])
    expect(turnAdapters.at(-1)!.launchOptions).toEqual({ command: 'pi' })
    expect(turnAdapters.at(-1)!.disposed).toBe(true)
  })

  it.each(['start', 'listModels'] as const)(
    'cleans up a failed native Pi %s',
    async (operation) => {
      const method = operation === 'start' ? 'startThread' : 'listModels'
      vi.spyOn(FakePiAdapter.prototype, method).mockRejectedValueOnce(new Error('Pi unavailable'))
      const runtime = providerRuntime('pi', () => {})
      await expect(
        operation === 'start' ? runtime.start('/repo', {}) : runtime.listModels(),
      ).rejects.toThrow('Pi unavailable')
      expect(turnAdapters.at(-1)!.disposed).toBe(true)
    },
  )

  it('keeps explicit custom Pi launches for start and model discovery', async () => {
    const runtime = providerRuntime(
      'pi',
      () => {},
      () => harness,
    )
    await runtime.start('/repo', { agent: harness.id })
    await runtime.listModels(harness.id)
    expect(turnAdapters).toHaveLength(2)
    for (const adapter of turnAdapters) {
      expect(adapter.launchOptions).toMatchObject({
        command: 'my-pi',
        args: [],
        displayName: 'Custom Pi',
        spawn: expect.any(Function),
      })
    }
    expect(turnAdapters[0]!.disposed).toBe(false)
    expect(turnAdapters[1]!.disposed).toBe(true)
  })

  it.each([undefined, { ...harness, provider: 'codex' as const }])(
    'rejects a missing or incompatible explicit Pi source instead of using the native CLI',
    async (source) => {
      const runtime = providerRuntime(
        'pi',
        () => {},
        () => source,
      )
      const expected = source ? 'configured for codex' : 'no longer exists'
      await expect(runtime.start('/repo', { agent: harness.id })).rejects.toThrow(expected)
      await expect(runtime.listModels(harness.id)).rejects.toThrow(expected)
      expect(turnAdapters).toHaveLength(0)
    },
  )

  it.each(['start', 'listModels'] as const)(
    'retains the custom Pi %s protocol deadline',
    async (operation) => {
      vi.useFakeTimers()
      const method = operation === 'start' ? 'startThread' : 'listModels'
      const pending = vi
        .spyOn(FakePiAdapter.prototype, method)
        .mockImplementation(() => new Promise(() => {}))
      const runtime = providerRuntime(
        'pi',
        () => {},
        () => harness,
      )
      const phase = operation === 'start' ? 'complete the Pi RPC handshake' : 'list Pi models'
      const failed = expect(
        operation === 'start'
          ? runtime.start('/repo', { agent: harness.id })
          : runtime.listModels(harness.id),
      ).rejects.toThrow(`Custom Pi timed out while trying to ${phase}`)
      await vi.waitFor(() => expect(pending).toHaveBeenCalled())
      await vi.advanceTimersByTimeAsync(600_000)
      await failed
      expect(turnAdapters.at(-1)!.disposed).toBe(true)
    },
  )
})

describe('one-shot provider turn options', () => {
  it.each(['grok', 'antigravity', 'claude-code'] as const)(
    'forwards model and effort changes to %s on every turn',
    async (provider) => {
      const runtime = providerRuntime(provider, () => {})
      const { thread, session } = await runtime.start('C:\\repo', {
        model: 'model-a',
        effort: 'low',
      })

      await session.sendTurn(thread.id, 'Think harder', [], {
        model: 'model-b',
        effort: 'high',
      })

      expect(turnAdapters[0]?.startOptions).toMatchObject({ model: 'model-a', effort: 'low' })
      expect(turnAdapters[0]?.turnOptions).toEqual({ model: 'model-b', effort: 'high' })
    },
  )

  it('forwards ephemeral Grok background sessions to the print adapter', async () => {
    const runtime = providerRuntime('grok', () => {})
    await runtime.start('C:\\repo', { ephemeral: true })
    expect(turnAdapters[0]?.startOptions).toMatchObject({ ephemeral: true })
  })

  it('binds a named custom source to the compatible adapter launch', async () => {
    const runtime = providerRuntime(
      'grok',
      () => {},
      (id) =>
        id === 'my-grok'
          ? {
              id,
              displayName: 'My Grok',
              provider: 'grok',
              command: '/opt/my-grok',
              args: ['--profile', 'work'],
            }
          : undefined,
    )

    await runtime.start('/repo', { agent: 'my-grok' })

    expect(turnAdapters[0]?.launchOptions?.spawn).toEqual(expect.any(Function))
  })

  it('starts and resumes a library agent with the chosen effort', async () => {
    const runtime = providerRuntime('acp', () => {})
    const chosen = { agent: 'gemini', model: 'deep', effort: 'low' }
    await runtime.start('/repo', chosen)
    expect(turnAdapters.at(-1)!.startOptions).toMatchObject({ model: 'deep', effort: 'low' })
    await runtime.resume!('acp-gemini-session', '/repo', chosen)
    expect(turnAdapters.at(-1)!.startOptions).toMatchObject({ model: 'deep', effort: 'low' })
  })

  it('says for a custom source too that its saved session is gone', async () => {
    const runtime = providerRuntime(
      'grok',
      () => {},
      (id) =>
        id === 'my-grok'
          ? { id, displayName: 'My Grok', provider: 'grok', command: '/opt/my-grok', args: [] }
          : undefined,
    )
    openingFailure = 'missing'
    const error: unknown = await runtime.resume!('acp-grok-native-session', '/repo', {
      agent: 'my-grok',
    }).catch((cause: unknown) => cause)
    expect(isProviderSessionMissing(error)).toBe(true)
    expect(String(error)).toContain('My Grok could not open its saved session: no such session')
  })

  it('starts Grok through ACP when the project has enabled MCP servers', async () => {
    const runtime = providerRuntime('grok', () => {})

    const { thread } = await runtime.start('/repo', {
      model: 'grok-4.6',
      effort: 'xhigh',
      mcpServers: [
        {
          id: 'test-tools',
          enabled: true,
          transport: { type: 'stdio', command: 'node', args: ['test-mcp.js'] },
        },
      ],
    })

    expect(thread.provider).toBe('grok')
    expect(turnAdapters).toHaveLength(1)
    expect(turnAdapters[0]).toBeInstanceOf(FakeAcpAdapter)
    expect(turnAdapters[0]?.launchOptions).toMatchObject({
      provider: 'grok',
      settings: { model: 'grok-4.6', effort: 'xhigh' },
      mcpServers: [{ name: 'test-tools' }],
    })
    expect(
      turnAdapters[0]?.launchOptions?.argsFor?.({ model: 'grok-4.6', effort: 'xhigh' }),
    ).toEqual(['agent', '--model', 'grok-4.6', '--reasoning-effort', 'xhigh', 'stdio'])
  })

  it.each(['ask', 'auto'] as const)(
    'starts Grok through ACP under %s without MCP servers, so it can ask',
    async (approval) => {
      // A sub-agent gets no agent tools; in print mode its first command under
      // Auto-approve was refused headless and the run ended cancelled (bug 53).
      const runtime = providerRuntime('grok', () => {})

      const { thread } = await runtime.start('/repo', { model: 'grok-4.6', approval })

      expect(thread.provider).toBe('grok')
      expect(turnAdapters).toHaveLength(1)
      expect(turnAdapters[0]).toBeInstanceOf(FakeAcpAdapter)
      expect(turnAdapters[0]?.startOptions).toMatchObject({ model: 'grok-4.6', approval })
    },
  )

  it('keeps Grok in print mode under full access without MCP servers', async () => {
    const runtime = providerRuntime('grok', () => {})

    await runtime.start('/repo', { approval: 'full' })

    expect(turnAdapters[0]).toBeInstanceOf(FakeGrokAdapter)
    expect(turnAdapters[0]?.startOptions).toMatchObject({ approval: 'full' })
  })

  it('keeps ephemeral Grok background sessions in print mode whatever the access', async () => {
    const runtime = providerRuntime('grok', () => {})

    await runtime.start('/repo', { ephemeral: true, approval: 'auto' })

    expect(turnAdapters[0]).toBeInstanceOf(FakeGrokAdapter)
  })

  it('resumes Grok with separate TasteCode and provider session identities', async () => {
    const runtime = providerRuntime(
      'grok',
      () => {},
      () => undefined,
    )

    const { thread: resumed, session } = await runtime.resume!(
      'grok-tastecode-thread',
      'C:\\repo',
      {
        providerSessionId: 'grok-native-session',
        model: 'grok-4.6',
      },
    )
    const learned: string[] = []
    session.onProviderSessionId?.((sessionId) => learned.push(sessionId))
    const record = turnAdapters.at(-1)!
    expect(record).toBeInstanceOf(FakeGrokAdapter)
    record.emit('providerSessionId', 'grok-native-session-rotated')

    expect(resumed.id).toBe('grok-tastecode-thread')
    expect(record.resume).toEqual({
      threadId: 'grok-tastecode-thread',
      providerSessionId: 'grok-native-session',
      workspacePath: 'C:\\repo',
    })
    expect(record.startOptions).toMatchObject({ model: 'grok-4.6' })
    expect(learned).toEqual(['grok-native-session', 'grok-native-session-rotated'])
  })

  it('reports Grok print-mode native identity as soon as the session attaches', async () => {
    const runtime = providerRuntime(
      'grok',
      () => {},
      () => undefined,
    )
    const { session } = await runtime.start('/repo', { model: 'grok-4.6' })
    const learned: string[] = []
    session.onProviderSessionId?.((sessionId) => learned.push(sessionId))
    expect(learned).toEqual(['grok-created-session'])
  })

  it('resumes an MCP-enabled Grok thread through its ACP identity', async () => {
    const runtime = providerRuntime(
      'grok',
      () => {},
      () => undefined,
    )

    const { thread: resumed } = await runtime.resume!('acp-grok-native-session', '/repo', {
      model: 'grok-4.6',
      effort: 'xhigh',
      mcpServers: [
        {
          id: 'test-tools',
          enabled: true,
          transport: { type: 'stdio', command: 'node', args: ['test-mcp.js'] },
        },
      ],
    })

    expect(resumed.id).toBe('acp-grok-native-session')
    expect(turnAdapters).toHaveLength(1)
    expect(turnAdapters[0]).toBeInstanceOf(FakeAcpAdapter)
    expect(turnAdapters[0]?.acpResume).toEqual({
      threadId: 'acp-grok-native-session',
      workspacePath: '/repo',
    })
    expect(turnAdapters[0]?.launchOptions).toMatchObject({
      provider: 'grok',
      settings: { model: 'grok-4.6', effort: 'xhigh' },
      mcpServers: [{ name: 'test-tools' }],
    })
    expect(
      turnAdapters[0]?.launchOptions?.argsFor?.({ model: 'grok-4.6', effort: 'xhigh' }),
    ).toEqual(['agent', '--model', 'grok-4.6', '--reasoning-effort', 'xhigh', 'stdio'])
  })

  it.each(['ask', 'auto'] as const)(
    'opens a print session of Grok over ACP under %s, so it can ask',
    async (approval) => {
      const runtime = providerRuntime('grok', () => {})
      // Under full access it ran in print mode, which cannot change to asking by itself.
      const printed = await runtime.start('/repo', { approval: 'full' })
      expect(printed.session.setApproval).toBeUndefined()

      const { thread } = await runtime.resume!('grok-thread', '/repo', {
        providerSessionId: 'native-session',
        approval,
      })

      expect(thread.id).toBe('grok-thread')
      expect(turnAdapters.at(-1)).toBeInstanceOf(FakeAcpAdapter)
      expect(turnAdapters.at(-1)).toMatchObject({
        acpResume: { threadId: 'acp-grok-native-session', workspacePath: '/repo' },
        startOptions: { approval },
      })
    },
  )

  it('goes on in print mode where ACP cannot open the session', async () => {
    const logs: string[] = []
    const runtime = providerRuntime('grok', (line) => logs.push(line))
    openingFailure = 'session'

    const { thread } = await runtime.resume!('grok-thread', '/repo', {
      providerSessionId: 'native-session',
      approval: 'auto',
    })

    expect(thread.id).toBe('grok-thread')
    expect(turnAdapters).toHaveLength(2)
    expect(turnAdapters[0]).toMatchObject({ disposed: true })
    expect(turnAdapters[1]).toBeInstanceOf(FakeGrokAdapter)
    expect(turnAdapters[1]?.resume).toMatchObject({ providerSessionId: 'native-session' })
    expect(logs.at(-1)).toContain('session failed')

    // One that is cancelled meanwhile starts nothing else.
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(
      runtime.resume!('grok-thread', '/repo', {
        providerSessionId: 'native-session',
        approval: 'auto',
        cancel: cancelled.signal,
      }),
    ).rejects.toThrow('cancelled')
    expect(turnAdapters).toHaveLength(3)
  })

  it('explains how to recover when Grok never reported a native session id', async () => {
    const runtime = providerRuntime(
      'grok',
      () => {},
      () => undefined,
    )

    await expect(runtime.resume!('grok-thread', 'C:\\repo', {})).rejects.toThrow(
      'Start a new Grok chat; the local history of this chat is still available.',
    )
  })

  it('fails instead of silently falling back after a custom source is removed', async () => {
    const runtime = providerRuntime(
      'grok',
      () => {},
      () => undefined,
    )
    await expect(runtime.start('/repo', { agent: 'removed-grok' })).rejects.toThrow(
      'custom harness "removed-grok" no longer exists',
    )
  })
})

describe('a session that only looks', () => {
  it('is one for the engine too, started or opened again', async () => {
    const opened: Array<(provider: ProviderId, options: StartOptions) => Promise<unknown>> = [
      (provider, options) => providerRuntime(provider, () => {}).start('/repo', options),
      (provider, options) => providerRuntime(provider, () => {}).resume!('t1', '/repo', options),
    ]
    for (const open of opened) {
      for (const readOnly of [true, undefined]) {
        await open('claude-code', { approval: 'ask', readOnly })
        expect(turnAdapters.at(-1)?.startOptions?.['readOnly']).toBe(readOnly)
        await open('opencode', { approval: 'ask', readOnly })
        expect(turnAdapters.at(-1)?.launchOptions?.['readOnly']).toBe(readOnly)
      }
    }
  })
})

describe('openCodeRuntime', () => {
  it('disposes the adapter if session creation fails', async () => {
    failOpenCodeThreadStart = true
    const runtime = providerRuntime('opencode', () => {})

    await expect(runtime.start('/repo', {})).rejects.toThrow('openCode startThread failed')

    expect(constructed).toHaveLength(1)
    expect(constructed[0]?.disposed).toBe(true)
  })

  it('shares one adapter run between concurrent listings', async () => {
    const runtime = providerRuntime('opencode', () => {})
    const first = runtime.listModels()
    const second = runtime.listModels()
    // A second runtime instance must join the same run too — requests from
    // different clients do not know about each other.
    const third = providerRuntime('opencode', () => {}).listModels()

    await vi.waitFor(() => expect(constructed).toHaveLength(1))
    release?.()
    await Promise.all([first, second, third])
    expect(constructed[0]?.disposed).toBe(true)
  })

  it('runs again after the previous listing finished', async () => {
    const runtime = providerRuntime('opencode', () => {})
    const first = runtime.listModels()
    await vi.waitFor(() => expect(constructed).toHaveLength(1))
    release?.()
    await first

    const second = runtime.listModels()
    await vi.waitFor(() => expect(constructed).toHaveLength(2))
    release?.()
    await second
    expect(constructed[1]?.disposed).toBe(true)
  })

  it('stops a listing that is still running when the server closes', async () => {
    const listing = providerRuntime('opencode', () => {}).listModels()
    await vi.waitFor(() => expect(constructed).toHaveLength(1))
    expect(constructed[0]?.disposed).toBe(false)

    await stopModelListings()
    expect(constructed[0]?.disposed).toBe(true)

    release?.()
    await listing
    // A finished listing is not stopped again.
    constructed[0]!.disposed = false
    await stopModelListings()
    expect(constructed[0]?.disposed).toBe(false)
  })
})
