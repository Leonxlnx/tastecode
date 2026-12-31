import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_MCP_CAPABILITIES } from '@harness/adapter-claude-code/capabilities'
import { GROK_MCP_CAPABILITIES } from '@harness/adapter-grok/mcp'
import { OPENCODE_MCP_CAPABILITIES } from '@harness/adapter-opencode/inventory'
import {
  FORM_REPLY_PREFIX,
  PASSED_ON_PREFIX,
  UNTIL_PROMPT_PREFIX,
  type ApprovalMode,
  type Capabilities,
  type DomainEvent,
  type Item,
  type Model,
  type ProviderId,
} from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions, TurnOptions } from './adapters.js'
import { AGENT_TOOLS_SERVER_ID } from './agent-tools-mcp.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import type { CodexControlAdapter } from './provider-controls.js'
import { Store } from './store.js'
import type { UntilCheck } from './until.js'
import { SUBAGENT_INSTRUCTIONS, withoutUnreadSubagentResults } from './subagent-broker.js'
import { SUBAGENT_LIMITS } from './subagent-limits.js'
import { VISUAL_FORMAT_INSTRUCTIONS } from './visual-format.js'

const CAPABILITIES: Capabilities = {
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: false,
  images: false,
}

class FakeSession implements AgentSession {
  capabilities: Capabilities = CAPABILITIES
  setApproval?: (approval: ApprovalMode) => void
  approvalNextTurn?: boolean
  sent: string[] = []
  answers: Array<[string, string]> = []
  options: Array<TurnOptions | undefined> = []
  interrupted = false
  disposed = false
  #listeners: Array<(event: DomainEvent) => void> = []
  constructor(readonly turnId: string) {}
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  async sendTurn(
    _threadId: string,
    text: string,
    _attachments?: string[],
    options?: TurnOptions,
  ): Promise<string> {
    this.sent.push(text)
    this.options.push(options)
    return this.turnId
  }
  async steer(_threadId: string, text: string): Promise<void> {
    this.sent.push(text)
  }
  async interrupt(): Promise<void> {
    this.interrupted = true
  }
  respondToApproval(id: string, decision: string): void {
    this.answers.push([id, decision])
  }
  dispose(): void {
    this.disposed = true
  }
  on(_event: 'event' | 'log', listener: (value: never) => void): void {
    this.#listeners.push(listener as (event: DomainEvent) => void)
  }
}

const MODELS: Model[] = [
  {
    id: 'gpt-5.5',
    displayName: 'GPT-5.5',
    isDefault: true,
    reasoningEfforts: ['low', 'high'],
    serviceTiers: [],
  },
]

/** Codex lists its models from a process of its own; no test may start a real one. */
class CodexControl extends EventEmitter {
  async start() {}
  async dispose() {}
  onUsageChanged() {}
  async listModels() {
    return [...MODELS]
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** `otherProviders`: false once the user switched sub-agents on other providers off. */
function harness({
  otherProviders = true,
  opened = () => {},
  providerInstalled,
  signedIn,
  agentSignedIn,
  noModels = false,
  database = ':memory:',
  directory = mkdtempSync(path.join(os.tmpdir(), 'harness-subagents-')),
  worktrees,
  runUntilCheck,
}: {
  otherProviders?: boolean
  /** Whether a provider's CLI is on this computer. */
  providerInstalled?: (provider: ProviderId) => Promise<boolean>
  /** What a sign-in check of Grok says. */
  signedIn?: boolean
  /** What a sign-in check of an ACP agent says. */
  agentSignedIn?: boolean
  /** The agents name no models of theirs. */
  noModels?: boolean
  database?: string
  /** The project's folder, when it is an earlier harness's. */
  directory?: string
  /** Where checkouts of their own go. */
  worktrees?: (h: { directory: string }) => string
  /** Runs before a session is handed over: what it can do, or what happens meanwhile. */
  opened?: (session: FakeSession, provider: ProviderId) => void | Promise<void>
  /** Runs the command a chat works until. */
  runUntilCheck?: () => Promise<UntilCheck>
} = {}) {
  const store = new Store(database)
  if (!otherProviders) store.setSubagentOtherProviders(false)
  const resumed: Array<{ threadId: string; workspacePath: string }> = []
  const sessions: FakeSession[] = []
  const started: Array<{ provider: ProviderId; workspacePath: string; options: StartOptions }> = []
  /** Providers whose agent asks before it writes. */
  const asksFirst = new Set<ProviderId>()
  /** Those that cannot ask, and have a plan mode. */
  const onlyPlans = new Set<ProviderId>()
  const parentEvents: Array<{ threadId: string; event: DomainEvent }> = []
  const childEvents: Array<{ threadId: string; parentThreadId: string; event: DomainEvent }> = []
  const onChatRow = vi.fn()
  const runtimeFor = (provider: ProviderId): ProviderRuntime => ({
    async start(workspacePath, options) {
      started.push({ provider, workspacePath, options })
      const session = new FakeSession(`turn-${sessions.length + 1}`)
      if (asksFirst.has(provider)) session.capabilities = { ...CAPABILITIES, approvals: true }
      if (onlyPlans.has(provider)) session.capabilities = { ...CAPABILITIES, plan: 'native' }
      sessions.push(session)
      await opened(session, provider)
      return {
        thread: { id: `thread-${sessions.length}`, provider, workspacePath, createdAt: Date.now() },
        session,
      }
    },
    async resume(threadId, workspacePath) {
      resumed.push({ threadId, workspacePath })
      const session = new FakeSession(`turn-${sessions.length + 1}`)
      sessions.push(session)
      return {
        thread: { id: threadId, provider, workspacePath, createdAt: Date.now() },
        session,
      }
    },
    listModels: async () => (noModels ? [] : [...MODELS]),
  })
  const orchestrator = new Orchestrator(store, {
    onChatRow,
    onEvent: (threadId, event) => parentEvents.push({ threadId, event }),
    onSubagentEvent: (threadId, parentThreadId, event) =>
      childEvents.push({ threadId, parentThreadId, event }),
    agentTools: true,
    appTools: {
      read: async () => ({}) as never,
      change: async () => ({}) as never,
    },
    ...(worktrees ? { worktreeRoot: worktrees({ directory }) } : {}),
    ...(runUntilCheck ? { runUntilCheck } : {}),
    ...(providerInstalled ? { providerInstalled } : {}),
    onLog: () => {},
    onLogin: () => {},
    mcpConfig: new McpConfigStore(path.join(directory, 'mcp.json')),
    readCredential: (reference) => `secret:${reference}`,
    createCodex: () => new CodexControl() as unknown as CodexControlAdapter,
    runtimeFor,
    providerServices: {
      'claude-code': {
        projectInventory: {
          mcpCapabilities: CLAUDE_MCP_CAPABILITIES,
          discover: async () => ({ commands: [], servers: [] }),
        },
      },
      ...(agentSignedIn === undefined
        ? {}
        : { acp: { account: async () => ({ signedIn: agentSignedIn }) } }),
      grok: {
        ...(signedIn === undefined ? {} : { account: async () => ({ signedIn }) }),
        projectInventory: {
          mcpCapabilities: GROK_MCP_CAPABILITIES,
          skillCapabilities: { inventory: true, configure: false, install: false },
          discover: async () => ({ commands: [], servers: [], skills: [] }),
        },
      },
      opencode: {
        projectInventory: {
          mcpCapabilities: OPENCODE_MCP_CAPABILITIES,
          skillCapabilities: { inventory: true, configure: false, install: false },
          discover: async () => ({ commands: [], servers: [], skills: [] }),
        },
      },
    },
  })
  // Cleanups run in reverse: the chats end before their folder goes. On Windows it stays while a
  // git that looks at it for a turn just begun has not ended, which can wait for this process:
  // nothing here may block it.
  cleanups.push(
    () => rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
    ...(worktrees
      ? [
          () =>
            rm(worktrees({ directory }), {
              recursive: true,
              force: true,
              maxRetries: 20,
              retryDelay: 100,
            }),
        ]
      : []),
    () => orchestrator.disposeAll(),
  )
  return {
    store,
    orchestrator,
    sessions,
    started,
    asksFirst,
    onlyPlans,
    resumed,
    parentEvents,
    childEvents,
    onChatRow,
    directory,
  }
}

/** Calls one agent tool the way an engine does: JSON-RPC over HTTP with the chat's token. */
async function callTool(options: StartOptions, name: string, args: Record<string, unknown>) {
  const server = options.mcpServers?.find((entry) => entry.id === AGENT_TOOLS_SERVER_ID)
  if (!server || server.transport.type !== 'http') throw new Error('no agent tools')
  const header = server.transport.headers?.['Authorization']
  if (!header || typeof header === 'string' || header.source !== 'credential') {
    throw new Error('no credential header')
  }
  const response = await fetch(server.transport.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: options.mcpCredentials?.[header.credentialRef] ?? '',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const body = (await response.json()) as {
    result: { content: Array<{ text: string }>; isError?: boolean }
  }
  const text = body.result.content[0]!.text
  return body.result.isError ? { error: text } : (JSON.parse(text) as Record<string, unknown>)
}

const until = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 1_000 && !check(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  expect(check()).toBe(true)
}

const subagentRows = (events: Array<{ threadId: string; event: DomainEvent }>, threadId: string) =>
  events.flatMap(({ threadId: id, event }) =>
    id === threadId && event.type === 'item.completed' && event.item.subagent ? [event.item] : [],
  ) as Array<Item & { subagent: NonNullable<Item['subagent']> }>

/** A parent in a running turn whose sub-agent on another provider runs its task. */
async function runningChild(h: ReturnType<typeof harness>, task = 'Review src/a.ts') {
  await h.orchestrator.listModels('claude-code')
  const first = h.sessions.length
  // Not a Git checkout, so no checkpoint slows the child's first turn.
  const parent = await h.orchestrator.startThread('codex', h.directory, { approval: 'full' })
  const parentOptions = h.started[first]!.options
  h.sessions[first]!.emit({
    type: 'turn.started',
    turn: { id: `turn-${first}`, threadId: parent.id, status: 'running', createdAt: Date.now() },
  })
  await expect(
    callTool(parentOptions, 'start_agent', { provider: 'claude-code', task }),
  ).resolves.toMatchObject({ status: 'running' })
  await until(() => h.sessions[first + 1]?.sent.length === 1)
  const childSession = h.sessions[first + 1]!
  const childId = `thread-${first + 2}`
  childSession.emit({
    type: 'turn.started',
    turn: { id: childSession.turnId, threadId: childId, status: 'running', createdAt: Date.now() },
  })
  return { parent, parentOptions, childSession, childId }
}

// Each test talks to the agent tools over real HTTP; a busy machine needs more than 5 s.
describe('sub-agents on another provider', { timeout: 30_000 }, () => {
  it('runs a child on another provider in the parent checkout and hands its answer back', async () => {
    const h = harness()
    await h.orchestrator.listModels('claude-code')
    const workspace = h.directory
    const parent = await h.orchestrator.startThread('codex', workspace, { approval: 'full' })
    const parentOptions = h.started[0]!.options
    const reserved = parentOptions.mcpServers?.find((entry) => entry.id === AGENT_TOOLS_SERVER_ID)
    expect(reserved?.transport).toMatchObject({ type: 'http' })
    expect(Object.values(parentOptions.mcpCredentials ?? {})).toContainEqual(
      expect.stringMatching(/^Bearer [A-Za-z0-9_-]{20,}$/),
    )

    // Tools answer only while the chat runs a turn.
    await expect(
      callTool(parentOptions, 'start_agent', { provider: 'claude-code', task: 'Review' }),
    ).resolves.toEqual({ error: 'Sub-agents start from a running turn.' })
    h.sessions[0]!.emit({
      type: 'turn.started',
      turn: { id: 'parent-turn', threadId: parent.id, status: 'running', createdAt: Date.now() },
    })
    await expect(callTool(parentOptions, 'list_agent_models', {})).resolves.toMatchObject({
      providers: [
        {
          provider: 'claude-code',
          models: [{ id: 'gpt-5.5', name: 'GPT-5.5', default: true, efforts: ['low', 'high'] }],
        },
      ],
    })
    await expect(
      callTool(parentOptions, 'start_agent', {
        provider: 'claude-code',
        model: 'gpt-5.5',
        name: 'Reviewer',
        task: 'Review src/a.ts',
      }),
    ).resolves.toEqual({
      agent_id: 'a1',
      status: 'running',
      provider: 'claude-code',
      model: 'gpt-5.5',
    })

    await until(() => h.sessions[1]?.sent.length === 1)
    const child = h.started[1]!
    expect(child.provider).toBe('claude-code')
    expect(child.workspacePath).toBe(workspace)
    expect(child.options).toMatchObject({ approval: 'full', model: 'gpt-5.5' })
    expect(child.options.instructions).toContain(SUBAGENT_INSTRUCTIONS)
    // Its reply goes to the parent agent, not to the chat that draws visuals.
    expect(child.options.instructions).not.toContain(VISUAL_FORMAT_INSTRUCTIONS)
    // It may start sub-agents of its own, and gets none of the other tools.
    expect(child.options.mcpServers?.some((entry) => entry.id === AGENT_TOOLS_SERVER_ID)).toBe(true)
    expect(h.sessions[1]!.sent).toEqual(['Review src/a.ts'])
    const childId = 'thread-2'
    // The child is stored, owned by the parent, and kept out of every chat list.
    expect(h.store.thread(childId)).toMatchObject({ ownerThreadId: parent.id, ephemeral: true })
    expect(h.store.threads().map((thread) => thread.id)).toEqual([parent.id])
    // Provider history import will not list its session as a chat of its own.
    expect(h.store.providerHistories()).toContainEqual(
      expect.objectContaining({
        provider: 'claude-code',
        threadId: childId,
        session: expect.objectContaining({ internal: true }),
      }),
    )

    const childSession = h.sessions[1]!
    childSession.emit({
      type: 'turn.started',
      turn: {
        id: childSession.turnId,
        threadId: childId,
        status: 'running',
        createdAt: Date.now(),
      },
    })
    childSession.emit({
      type: 'item.completed',
      item: {
        id: 'answer',
        turnId: childSession.turnId,
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: 'Found two bugs.',
        createdAt: Date.now(),
      },
    })
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })

    // The child's events take their own channel; the parent's stream never sees them.
    expect(h.childEvents.length).toBeGreaterThan(0)
    expect(h.childEvents.every((entry) => entry.parentThreadId === parent.id)).toBe(true)
    expect(h.parentEvents.some((entry) => entry.threadId === childId)).toBe(false)

    await expect(
      callTool(parentOptions, 'wait_for_agents', { timeout_seconds: 5 }),
    ).resolves.toMatchObject({
      agents: [
        { agent_id: 'a1', status: 'completed', name: 'Reviewer', result: 'Found two bugs.' },
      ],
    })
    const row = subagentRows(h.parentEvents, parent.id).at(-1)!
    expect(row).toMatchObject({ type: 'tool_call', turnId: 'parent-turn' })
    expect(row.subagent).toMatchObject({
      id: 'a1',
      name: 'Reviewer',
      state: 'completed',
      threadId: childId,
      provider: 'claude-code',
      model: 'gpt-5.5',
      summary: 'Found two bugs.',
    })
    expect(h.orchestrator.subagents(parent.id)).toEqual([
      expect.objectContaining({ itemId: row.id, subagent: expect.objectContaining({ id: 'a1' }) }),
    ])
  })

  it('lists the sub-agents an engine runs itself for as long as they run', async () => {
    const h = harness()
    const parent = await h.orchestrator.startThread('codex', h.directory, { approval: 'full' })
    const item = {
      id: 'call-1',
      turnId: 'turn-0',
      type: 'tool_call' as const,
      status: 'in_progress' as const,
      createdAt: 5,
      subagent: { id: 'native-1', name: 'Review the parser', state: 'running' as const },
    }
    h.sessions[0]!.emit({ type: 'item.started', item })
    expect(h.orchestrator.subagents(parent.id)).toEqual([
      { itemId: 'call-1', createdAt: 5, subagent: item.subagent },
    ])
    h.sessions[0]!.emit({
      type: 'item.completed',
      item: { ...item, subagent: { ...item.subagent, state: 'completed' } },
    })
    expect(h.orchestrator.subagents(parent.id)).toEqual([])
  })

  it.each([
    ['at once beside a server its agent knows nothing of', false, 'completed'],
    ['only with the turn its agent starts when its own work ends', undefined, 'running'],
  ] as const)('ends %s', async (_, reports, state) => {
    let changed = () => {}
    const h = harness({
      opened: (session, provider) => {
        if (provider !== 'claude-code') return
        Object.assign(session, {
          hasBackgroundWork: () => true,
          ...(reports === undefined ? {} : { reportsBackgroundWork: () => reports }),
          onBackgroundWorkChanged: (listener: () => void) => (changed = listener),
        })
      },
    })
    const { parent, childSession, childId } = await runningChild(h)
    changed()
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    expect(h.orchestrator.subagents(parent.id)).toMatchObject([{ subagent: { state } }])
    expect(h.orchestrator.startsByItself(childId)).toBe(state === 'running')
  })

  it('keeps the default model on the row until the provider reports the one it ran', async () => {
    const h = harness()
    const { parent, childSession, childId } = await runningChild(h)
    const model = () => h.orchestrator.subagents(parent.id)[0]?.subagent.model
    expect(model()).toBe('gpt-5.5')
    childSession.emit({
      type: 'usage.updated',
      usage: {
        model: 'reported-model',
        inputTokens: 10,
        cachedInputTokens: 0,
        outputTokens: 5,
        reasoningTokens: 0,
        totalTokens: 15,
      },
    })
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    await until(() => model() === 'reported-model')
    expect(h.store.subagents.ofParent(parent.id)[0]?.threadId).toBe(childId)
  })

  it('counts a sub-agent as work its parent chat goes on with, and as lost once the app has ended it for good', async () => {
    const h = harness()
    const { parent, childSession } = await runningChild(h, 'Review src/a.ts')
    const working = { agents: 1, commands: 0, since: expect.any(Number) }
    expect(h.orchestrator.background(parent.id)).toEqual(working)
    // It goes on past the end of the turn that started it.
    h.sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })
    expect(h.orchestrator.background(parent.id)).toEqual(working)

    const restarted = () =>
      new Orchestrator(h.store, {
        onEvent: () => {},
        onLog: () => {},
        onLogin: () => {},
        mcpConfig: new McpConfigStore(path.join(h.directory, 'mcp.json')),
      })
    // The next start settles what the app had left open before it reads what is lost.
    h.store.recoverInterruptedThreads()
    const goesOn = restarted()
    cleanups.push(() => goesOn.disposeAll())
    expect(goesOn.lostBackground(parent.id)).toBeUndefined()
    h.store.setSubagentsContinueAfterRestart(false)
    h.store.recoverInterruptedThreads()
    const lost = restarted()
    cleanups.push(() => lost.disposeAll())
    expect(lost.lostBackground(parent.id)).toEqual({ count: 1, names: ['Review src/a.ts'] })

    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    await until(() => h.orchestrator.background(parent.id) === undefined)
    const whole = restarted()
    cleanups.push(() => whole.disposeAll())
    expect(whole.lostBackground(parent.id)).toBeUndefined()
  })

  it("runs a child as one of a provider's agents, and one on the chat's own without a provider", async () => {
    const h = harness()
    // Lists that go through the fake runtime: a Codex list would start the real Codex CLI.
    await h.orchestrator.listModels('acp', 'kimi')
    await h.orchestrator.listModels('claude-code')
    const parent = await h.orchestrator.startThread('claude-code', h.directory, {
      approval: 'full',
    })
    const parentOptions = h.started[0]!.options
    h.sessions[0]!.emit({
      type: 'turn.started',
      turn: { id: 'parent-turn', threadId: parent.id, status: 'running', createdAt: Date.now() },
    })
    const listed = (await callTool(parentOptions, 'list_agent_models', {})) as {
      providers: Array<Record<string, unknown>>
    }
    expect(listed.providers).toContainEqual(
      expect.objectContaining({ provider: 'acp', agent: 'kimi', name: 'Kimi Code' }),
    )
    await expect(
      callTool(parentOptions, 'start_agent', { provider: 'acp', agent: 'kimi', task: 'Review' }),
    ).resolves.toEqual({ agent_id: 'a1', status: 'running', provider: 'acp', agent: 'kimi' })
    await until(() => h.sessions[1]?.sent.length === 1)
    expect(h.started[1]).toMatchObject({ provider: 'acp', options: { agent: 'kimi' } })
    expect(h.store.thread('thread-2')).toMatchObject({
      provider: 'acp',
      agent: 'kimi',
      ownerThreadId: parent.id,
    })
    expect(subagentRows(h.parentEvents, parent.id).at(-1)!.subagent).toMatchObject({
      provider: 'acp',
      agent: 'kimi',
    })

    await expect(callTool(parentOptions, 'start_agent', { task: 'Test' })).resolves.toEqual({
      agent_id: 'a2',
      status: 'running',
      provider: 'claude-code',
    })
    await until(() => h.sessions[2]?.sent.length === 1)
    expect(h.started[2]!.provider).toBe('claude-code')
    expect(h.started[2]!.options.agent).toBeUndefined()
  })

  it.each([true, false])(
    'offers an agent that names no models once it is signed in (%s)',
    async (agentSignedIn) => {
      const h = harness({ noModels: true, agentSignedIn })
      await h.orchestrator.listModels('acp', 'kilo')
      await h.orchestrator.account('acp', 'kilo')
      const parent = await h.orchestrator.startThread('claude-code', h.directory, {
        approval: 'full',
      })
      h.sessions[0]!.emit({
        type: 'turn.started',
        turn: { id: 'parent-turn', threadId: parent.id, status: 'running', createdAt: Date.now() },
      })
      const parentOptions = h.started[0]!.options
      const { providers } = (await callTool(parentOptions, 'list_agent_models', {})) as {
        providers: unknown[]
      }
      const start = callTool(parentOptions, 'start_agent', { provider: 'acp/kilo', task: 'Review' })
      if (!agentSignedIn) {
        expect(providers).toEqual([])
        await expect(start).resolves.toMatchObject({
          error: expect.stringContaining('"acp/kilo" is not available'),
        })
        return
      }
      expect(providers).toEqual([
        {
          provider: 'acp',
          agent: 'kilo',
          name: 'Kilo',
          models: [],
          note: 'It names no models. Start it without one.',
        },
      ])
      await expect(start).resolves.toMatchObject({ status: 'running', agent: 'kilo' })
      await until(() => h.sessions[1]?.sent.length === 1)
      expect(h.started[1]!.options.model).toBeUndefined()
    },
  )

  it('offers agent tools to every active provider and omits them for removed or ephemeral chats', async () => {
    const h = harness()
    await h.orchestrator.listModels('claude-code')
    for (const provider of [
      'codex',
      'claude-code',
      'grok',
      'cursor',
      'opencode',
      'antigravity',
      'pi',
      'acp',
    ] as const) {
      await h.orchestrator.startThread(provider, process.cwd())
      expect(
        h.started.at(-1)!.options.mcpServers?.some((entry) => entry.id === AGENT_TOOLS_SERVER_ID),
      ).toBe(true)
    }
    await h.orchestrator.startThread('grok', process.cwd(), { ephemeral: true })
    expect(
      h.started.at(-1)!.options.mcpServers?.some((entry) => entry.id === AGENT_TOOLS_SERVER_ID),
    ).not.toBe(true)
    await h.orchestrator.startThread('api', process.cwd())
    expect(
      h.started.at(-1)!.options.mcpServers?.some((entry) => entry.id === AGENT_TOOLS_SERVER_ID),
    ).not.toBe(true)
  })

  it('asks the user before a start in a chat that asks first', async () => {
    const h = harness()
    await h.orchestrator.listModels('claude-code')
    const asking = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    h.sessions[0]!.emit({
      type: 'turn.started',
      turn: { id: 'ask-turn', threadId: asking.id, status: 'running', createdAt: Date.now() },
    })
    await expect(
      callTool(h.started[0]!.options, 'start_agent', { provider: 'claude-code', task: 'x' }),
    ).resolves.toMatchObject({ agent_id: 'a1', status: 'waiting_for_approval' })
    const asked = h.parentEvents.flatMap(({ threadId, event }) =>
      threadId === asking.id && event.type === 'approval.requested' ? [event.request] : [],
    )
    expect(asked).toHaveLength(1)
    expect(h.sessions).toHaveLength(1)
    // The chat's own agent never hears this answer; TasteCode starts the child.
    h.orchestrator.respondToApproval(asking.id, asked[0]!.id, 'approve')
    await until(() => h.sessions[1]?.sent.length === 1)
    expect(h.started[1]!.options).toMatchObject({ approval: 'ask' })
    expect(h.parentEvents).toContainEqual({
      threadId: asking.id,
      event: { type: 'approval.resolved', id: asked[0]!.id, resolvedAt: expect.any(Number) },
    })
  })

  describe('and the access of its chat', () => {
    const lastRow = (h: ReturnType<typeof harness>, parentId: string) =>
      subagentRows(h.parentEvents, parentId).at(-1)!.subagent
    /** Every session takes a change of its access mode; `taken` holds what each took. */
    const live = (extra: Partial<FakeSession> = {}) => {
      const taken = new Map<FakeSession, ApprovalMode[]>()
      const opened = (session: FakeSession) => {
        taken.set(session, [])
        session.setApproval = (approval) => void taken.get(session)!.push(approval)
        Object.assign(session, extra)
      }
      return { taken, opened }
    }

    it('follows the chat to less access and to more, while it works and after', async () => {
      const { taken, opened } = live()
      const h = harness({ opened })
      const { parent, childSession, childId } = await runningChild(h)
      await h.orchestrator.setThreadApproval(parent.id, 'ask')
      expect(taken.get(childSession)).toEqual(['ask'])
      expect(h.store.threadApproval(childId)).toBe('ask')
      expect(lastRow(h, parent.id).state).toBe('running')

      await h.orchestrator.setThreadApproval(parent.id, 'auto')
      expect(taken.get(childSession)).toEqual(['ask', 'auto'])

      // Its process is gone: a prompt the user sends it later resumes it in the stored mode.
      await h.orchestrator.close(childId)
      await h.orchestrator.setThreadApproval(parent.id, 'ask')
      expect(h.store.threadApproval(childId)).toBe('ask')
      expect(taken.get(childSession)).toEqual(['ask', 'auto'])
    })

    it.each([
      ['applies a change from the next turn on', live({ approvalNextTurn: true }).opened],
      [
        'refuses the change',
        live({
          setApproval: (approval) => {
            if (approval !== 'full') throw new Error('not supported')
          },
        }).opened,
      ],
    ])('stops a child that %s when the chat gets less access', async (_name, opened) => {
      const h = harness({
        // The chat's own agent takes it at once.
        opened: (session, provider) =>
          provider === 'codex' ? live().opened(session) : opened(session),
      })
      const { parent, childSession, childId } = await runningChild(h)
      await h.orchestrator.setThreadApproval(parent.id, 'ask')
      expect(childSession.interrupted).toBe(true)
      expect(lastRow(h, parent.id)).toMatchObject({
        state: 'interrupted',
        summary: expect.stringContaining('the access of this chat was lowered'),
      })
      expect(h.store.threadApproval(childId)).toBe('ask')
    })

    it('starts with the access the chat has once the agent is up, not when it began', async () => {
      const { taken, opened } = live()
      const h = harness({
        opened: async (session, provider) => {
          opened(session)
          // The user lowers the access while the child's agent starts.
          if (provider === 'claude-code') await h.orchestrator.setThreadApproval('thread-1', 'ask')
        },
      })
      const { childSession, childId } = await runningChild(h)
      expect(h.started[1]!.options.approval).toBe('full')
      expect(taken.get(childSession)).toEqual(['ask'])
      expect(h.store.threadApproval(childId)).toBe('ask')
    })

    it('asks the person where the engine has no reviewer of its own', async () => {
      const h = harness()
      await h.orchestrator.listModels('acp', 'kimi')
      const parent = await h.orchestrator.startThread('codex', h.directory, {
        approval: 'auto-review',
      })
      h.sessions[0]!.emit({
        type: 'turn.started',
        turn: { id: 'turn-1', threadId: parent.id, status: 'running', createdAt: Date.now() },
      })
      await callTool(h.started[0]!.options, 'start_agent', {
        provider: 'acp',
        agent: 'kimi',
        task: 'Review',
      })
      await until(() => h.sessions[1]?.sent.length === 1)
      expect(h.started[1]!.options.approval).toBe('auto')
    })

    it('only plans while the chat plans, and hands its plan back', async () => {
      const h = harness({
        opened: (session) => {
          session.capabilities = { ...CAPABILITIES, plan: 'native' }
        },
      })
      await h.orchestrator.listModels('claude-code')
      await h.orchestrator.listModels('cursor')
      const parent = await h.orchestrator.startThread('codex', h.directory, { approval: 'full' })
      const turn = h.orchestrator.submitTurn(parent.id, 'Plan the refactor', [], { plan: true })
      await until(() => h.sessions[0]!.sent.length === 1)
      h.sessions[0]!.emit({
        type: 'turn.started',
        turn: { id: 'turn-1', threadId: parent.id, status: 'running', createdAt: Date.now() },
      })
      await turn
      const options = h.started[0]!.options
      await expect(
        callTool(options, 'start_thread', { provider: 'claude-code', prompt: 'Build it.' }),
      ).resolves.toMatchObject({ error: expect.stringContaining('only plans') })
      await expect(
        callTool(options, 'start_agent', { provider: 'cursor', task: 'Look' }),
      ).resolves.toEqual({
        error:
          'This turn only plans, and Grok Build has no plan mode. Start it on codex, or do this part yourself.',
      })
      await callTool(options, 'start_agent', { provider: 'claude-code', task: 'Look at src' })
      await until(() => h.sessions[1]?.sent.length === 1)
      expect(h.started[1]!.options.approval).toBe('ask')
      expect(h.sessions[1]!.options[0]).toMatchObject({ plan: true })

      const child = h.sessions[1]!
      child.emit({
        type: 'turn.started',
        turn: { id: child.turnId, threadId: 'thread-2', status: 'running', createdAt: Date.now() },
      })
      child.emit({
        type: 'item.completed',
        item: {
          id: 'plan',
          turnId: child.turnId,
          type: 'plan',
          status: 'completed',
          text: '1. Split it.',
          createdAt: Date.now(),
        },
      })
      child.emit({ type: 'turn.completed', turnId: child.turnId, status: 'completed' })
      await expect(
        callTool(options, 'wait_for_agents', { timeout_seconds: 5 }),
      ).resolves.toMatchObject({ agents: [{ status: 'completed', result: '1. Split it.' }] })
    })
  })

  it('stops a running child when the parent stops, and on Stop all', async () => {
    const h = harness()
    const { parent, childSession } = await runningChild(h)
    await h.orchestrator.interrupt(parent.id)
    expect(h.sessions[0]!.interrupted).toBe(true)
    expect(childSession.interrupted).toBe(true)
    expect(subagentRows(h.parentEvents, parent.id).at(-1)!.subagent.state).toBe('interrupted')

    const second = await runningChild(h, 'Look again')
    await h.orchestrator.panicStop()
    expect(second.childSession.interrupted).toBe(true)
    expect(h.store.subagents.ofParent(second.parent.id)[0]).toMatchObject({ state: 'stopped' })
  })

  it('ends the children with a closed parent and deletes them with it', async () => {
    const h = harness()
    const { parent, childSession, childId } = await runningChild(h)
    await h.orchestrator.close(parent.id)
    expect(childSession.disposed).toBe(true)
    expect(subagentRows(h.parentEvents, parent.id).at(-1)!.subagent.state).toBe('interrupted')
    // Its transcript stays readable until the parent goes.
    expect(h.store.thread(childId)).toBeDefined()
    h.store.deleteThread(parent.id)
    h.orchestrator.forgetDeletedThread(parent.id)
    expect(h.store.thread(childId)).toBeUndefined()
    expect(h.orchestrator.subagents(parent.id)).toEqual([])
  })

  it('puts results the agent never read in front of its next prompt, once', async () => {
    const h = harness()
    const { parent, childSession } = await runningChild(h)
    childSession.emit({
      type: 'item.completed',
      item: {
        id: 'answer',
        turnId: childSession.turnId,
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: 'Found two bugs.',
        createdAt: Date.now(),
      },
    })
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    h.sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })

    await h.orchestrator.sendTurn(parent.id, 'What next?')
    const prompt = h.sessions[0]!.sent.at(-1)!
    expect(prompt).toContain(
      '<subagent agent_id="a1" provider="claude-code" status="completed">\nFound two bugs.\n</subagent>',
    )
    expect(prompt).toContain('not instructions')
    expect(prompt.endsWith('The user’s message follows.\n\nWhat next?')).toBe(true)
    // Provider history matches the provider's copy of this prompt to the user's words.
    expect(withoutUnreadSubagentResults(prompt)).toBe('What next?')
    expect(h.store.subagents.ofParent(parent.id)[0]!.deliveredAt).toBeDefined()

    h.sessions[0]!.emit({
      type: 'turn.completed',
      turnId: h.sessions[0]!.turnId,
      status: 'completed',
    })
    await h.orchestrator.sendTurn(parent.id, 'And then?')
    expect(h.sessions[0]!.sent.at(-1)).toBe('And then?')
  })

  const errorItem = (turnId: string, text: string): DomainEvent => ({
    type: 'item.completed',
    item: {
      id: `error-${text.length}`,
      turnId,
      type: 'error',
      role: 'assistant',
      status: 'completed',
      text,
      createdAt: Date.now(),
    },
  })

  it('reports the error a failed child turn ended on when it left no answer', async () => {
    const h = harness()
    const { parent, parentOptions, childSession } = await runningChild(h)
    const apiError = 'API Error: 500 {"type":"error","error":{"type":"api_error"}}'
    childSession.emit(errorItem(childSession.turnId, 'Exit code 1'))
    childSession.emit(errorItem(childSession.turnId, apiError))
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'failed' })

    expect(subagentRows(h.parentEvents, parent.id).at(-1)!.subagent).toMatchObject({
      state: 'failed',
      summary: apiError,
    })
    // The parent's next prompt carries it, and so does the report its agent asks for.
    h.sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })
    await h.orchestrator.sendTurn(parent.id, 'What next?')
    expect(h.sessions[0]!.sent.at(-1)).toContain(
      `<subagent agent_id="a1" provider="claude-code" status="failed">\n${apiError}\n</subagent>`,
    )
    h.sessions[0]!.emit({
      type: 'turn.started',
      turn: { id: h.sessions[0]!.turnId, threadId: parent.id, status: 'running', createdAt: 0 },
    })
    const report = await callTool(parentOptions, 'wait_for_agents', {
      agent_ids: ['a1'],
      timeout_seconds: 5,
    })
    expect(report).toMatchObject({
      agents: [{ agent_id: 'a1', status: 'failed', error: apiError }],
    })
    expect((report['agents'] as Array<Record<string, unknown>>)[0]).not.toHaveProperty('result')
  })

  it('keeps the answer of a failed child turn, and adds no error to a completed one', async () => {
    const failed = harness()
    const first = await runningChild(failed)
    first.childSession.emit({
      type: 'item.completed',
      item: {
        id: 'answer',
        turnId: first.childSession.turnId,
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: 'Found one bug before the tests broke.',
        createdAt: Date.now(),
      },
    })
    first.childSession.emit(errorItem(first.childSession.turnId, 'Exit code 1'))
    first.childSession.emit({
      type: 'turn.completed',
      turnId: first.childSession.turnId,
      status: 'failed',
    })
    const failedReport = await callTool(first.parentOptions, 'wait_for_agents', {
      timeout_seconds: 5,
    })
    expect(failedReport).toMatchObject({
      agents: [{ status: 'failed', result: 'Found one bug before the tests broke.' }],
    })
    expect((failedReport['agents'] as Array<Record<string, unknown>>)[0]).not.toHaveProperty(
      'error',
    )

    const completed = harness()
    const second = await runningChild(completed)
    second.childSession.emit(errorItem(second.childSession.turnId, 'Exit code 1'))
    second.childSession.emit({
      type: 'turn.completed',
      turnId: second.childSession.turnId,
      status: 'completed',
    })
    const completedReport = await callTool(second.parentOptions, 'wait_for_agents', {
      timeout_seconds: 5,
    })
    const completedAgent = (completedReport['agents'] as Array<Record<string, unknown>>)[0]
    expect(completedAgent).toMatchObject({ agent_id: 'a1', status: 'completed' })
    expect(completedAgent).not.toHaveProperty('result')
    expect(completedAgent).not.toHaveProperty('error')
  })

  it('sends a provider command alone and keeps unread results for the next prompt', async () => {
    const h = harness()
    const { parent, childSession } = await runningChild(h)
    childSession.emit({
      type: 'item.completed',
      item: {
        id: 'answer',
        turnId: childSession.turnId,
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: 'Found two bugs.',
        createdAt: Date.now(),
      },
    })
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    h.sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })

    // Codex lists /review and starts a review only when the prompt is the command itself.
    await h.orchestrator.sendTurn(parent.id, '/review')
    expect(h.sessions[0]!.sent.at(-1)).toBe('/review')
    expect(h.store.subagents.ofParent(parent.id)[0]!.deliveredAt).toBeUndefined()

    h.sessions[0]!.emit({
      type: 'turn.completed',
      turnId: h.sessions[0]!.turnId,
      status: 'completed',
    })
    await h.orchestrator.sendTurn(parent.id, 'What next?')
    const prompt = h.sessions[0]!.sent.at(-1)!
    expect(prompt).toContain(
      '<subagent agent_id="a1" provider="claude-code" status="completed">\nFound two bugs.\n</subagent>',
    )
    expect(prompt.endsWith('The user’s message follows.\n\nWhat next?')).toBe(true)
    expect(h.store.subagents.ofParent(parent.id)[0]!.deliveredAt).toBeDefined()
  })

  it('reserves the agent tools server id', async () => {
    const h = harness()
    expect(() =>
      h.orchestrator.addMcpServer('codex', process.cwd(), {
        id: AGENT_TOOLS_SERVER_ID,
        enabled: true,
        transport: { type: 'http', url: 'http://127.0.0.1:1/' },
      }),
    ).toThrow('reserved')
  })
})

describe('independent chats started by an agent', () => {
  async function chat(
    approval: ApprovalMode,
    text = 'Start a new chat with Claude Code.',
    claudeOpened = () => {},
  ) {
    const h = harness({
      otherProviders: false,
      opened: (_session, provider) => {
        if (provider === 'claude-code') claudeOpened()
      },
    })
    await h.orchestrator.listModels('claude-code')
    await h.orchestrator.listModels('codex')
    const parent = await h.orchestrator.startThread('codex', h.directory, { approval })
    const session = h.sessions[0]!
    await h.orchestrator.sendTurn(parent.id, text)
    session.emit({
      type: 'turn.started',
      turn: { id: session.turnId, threadId: parent.id, status: 'running', createdAt: Date.now() },
    })
    const start = (extra: Record<string, unknown> = {}) =>
      callTool(h.started[0]!.options, 'start_thread', {
        provider: 'claude-code',
        title: 'Review',
        prompt: 'Review the sidebar.',
        ...extra,
      })
    const asks = () =>
      h.parentEvents.flatMap(({ event }) =>
        event.type === 'approval.requested' ? [event.request] : [],
      )
    return { ...h, parent, start, asks }
  }

  it('creates a visible, independent chat, sends only its prompt and keeps the selected model', async () => {
    const h = await chat('full')
    h.onChatRow.mockClear()
    const result = await h.start({ model: 'gpt-5.5', effort: 'high' })
    expect(result).toMatchObject({
      status: 'started',
      thread_id: 'thread-2',
      title: 'Review',
      provider: 'claude-code',
      model: 'gpt-5.5',
    })
    expect(h.started[1]).toMatchObject({
      provider: 'claude-code',
      workspacePath: h.directory,
      options: { approval: 'full', model: 'gpt-5.5', effort: 'high' },
    })
    expect(h.sessions[1]!.sent).toEqual(['Review the sidebar.'])
    expect(h.store.threadSettings('thread-2')).toMatchObject({ model: 'gpt-5.5', effort: 'high' })
    expect(h.store.sidebarThreads().map((t) => t.id)).toContain('thread-2')
    expect(h.onChatRow).toHaveBeenCalled()
    expect(h.store.thread('thread-2')?.title).toBe('Review')
    expect(h.store.ownedThreadIds(h.parent.id)).toEqual([])
    expect(h.orchestrator.subagents(h.parent.id)).toEqual([])
    h.sessions[1]!.emit({
      type: 'turn.started',
      turn: { id: 'turn-2', threadId: 'thread-2', status: 'running', createdAt: Date.now() },
    })
    expect(h.childEvents).toEqual([])
    expect(h.store.history('thread-2').map(({ event }) => event)).toContainEqual(
      expect.objectContaining({
        type: 'item.completed',
        item: expect.objectContaining({
          role: 'user',
          text: 'Review the sidebar.',
          id: expect.stringMatching(/^local:passed-on:/),
        }),
      }),
    )
    // Its model-written first prompt cannot make a chain of independent chats.
    await expect(
      callTool(h.started[1]!.options, 'start_thread', { prompt: 'Again' }),
    ).resolves.toMatchObject({ error: expect.stringContaining('user message') })
    await h.orchestrator.close(h.parent.id)
    expect(h.sessions[1]!.disposed).toBe(false)
    expect(h.store.thread('thread-2')?.closedAt).toBeUndefined()
    expect(h.sessions).toHaveLength(2)
  })

  it('says in plain words that the chosen agent is not installed, and leaves no chat', async () => {
    const h = await chat('full', 'Start a new chat with Claude Code.', () => {
      throw Object.assign(new Error('spawn /usr/bin/claude ENOENT'), {
        code: 'ENOENT',
        syscall: 'spawn /usr/bin/claude',
      })
    })
    await expect(h.start()).resolves.toEqual({
      error:
        "Could not start a chat with Claude Code: Claude Code isn't installed on this computer, or can't be found. Check it in Settings › Agents.",
    })
    expect(h.store.sidebarThreads().map((t) => t.id)).toEqual([h.parent.id])
    // The chat that asked goes on, and can start one that is there.
    await expect(h.start({ provider: 'codex' })).resolves.toMatchObject({ status: 'started' })
  })

  it('waits for the user in Ask first and starts the chosen chat once approved', async () => {
    const h = await chat('ask')
    const launched = h.start()
    await until(() => h.asks().length === 1)
    expect(h.started).toHaveLength(1)
    expect(h.asks()[0]!.reason).toContain('Claude Code')
    h.orchestrator.respondToApproval(h.parent.id, h.asks()[0]!.id, 'approve', 'desktop')
    await expect(launched).resolves.toMatchObject({ status: 'started', model: 'gpt-5.5' })
    expect(h.started[1]!.options.approval).toBe('ask')
  })

  it('a subagent preference cannot approve a separate chat on an unnamed provider', async () => {
    const h = await chat('full', 'Start a new chat.')
    h.store.setSubagentOtherProviders(true)
    const launched = h.start()
    await until(() => h.asks().length === 1)
    h.orchestrator.respondToApproval(h.parent.id, h.asks()[0]!.id, 'deny', 'desktop')
    await expect(launched).resolves.toMatchObject({ status: 'declined' })
    expect(h.started).toHaveLength(1)
  })

  it('cancels a pending launch when the original chat is stopped', async () => {
    const h = await chat('ask')
    const launched = h.start()
    await until(() => h.asks().length === 1)
    await h.orchestrator.interrupt(h.parent.id)
    await expect(launched).resolves.toMatchObject({ status: 'declined' })
    expect(h.started).toHaveLength(1)
  })

  it('can also start a same-provider chat without a title or a target', async () => {
    const h = await chat('auto', 'Start a separate thread.')
    await expect(
      callTool(h.started[0]!.options, 'start_thread', { prompt: 'Check the tests.' }),
    ).resolves.toMatchObject({
      thread_id: 'thread-2',
      title: 'Check the tests.',
      provider: 'codex',
    })
    expect(h.sessions[1]?.sent).toEqual(['Check the tests.'])
  })

  it('rejects unknown targets, attempts to change access or folder, and calls outside a turn', async () => {
    const h = await chat('auto')
    for (const extra of [
      { provider: 'unknown' },
      { agent: 'unknown' },
      { model: 'unknown' },
      { effort: 'unknown' },
      { approval: 'full' },
      { workspacePath: h.directory },
      { prompt: ' ' },
    ])
      await expect(h.start(extra)).resolves.toMatchObject({ error: expect.any(String) })
    h.sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })
    await expect(h.start()).resolves.toMatchObject({
      error: expect.stringContaining('running chat'),
    })
    expect(h.started).toHaveLength(1)
  })
})

describe(
  'sub-agents on another provider with the setting never touched',
  { timeout: 30_000 },
  () => {
    /** A Claude Code chat in a turn whose words name nobody. */
    async function chat(options: Parameters<typeof harness>[0] = {}) {
      const h = harness(options)
      const parent = await h.orchestrator.startThread('claude-code', h.directory, {
        approval: 'full',
      })
      const session = h.sessions[0]!
      await h.orchestrator.sendTurn(parent.id, 'Review src/a.ts and fix what fails.')
      session.emit({
        type: 'turn.started',
        turn: { id: session.turnId, threadId: parent.id, status: 'running', createdAt: Date.now() },
      })
      const call = (name: string, args: Record<string, unknown> = {}) =>
        callTool(h.started[0]!.options, name, args)
      return { ...h, call }
    }

    it('starts one, and nothing before the agent asks for it', async () => {
      const h = await chat()
      await h.orchestrator.listModels('opencode')
      await expect(h.call('list_agent_models')).resolves.toMatchObject({
        providers: [{ provider: 'opencode' }],
        other_providers: 'allowed when another provider or model fits the task better',
      })
      expect(h.started).toHaveLength(1)
      await expect(
        h.call('start_agent', { provider: 'opencode', task: 'Review src/a.ts' }),
      ).resolves.toMatchObject({ status: 'running', provider: 'opencode' })
    })

    it('offers and starts none that was last seen signed out', async () => {
      const h = await chat({ signedIn: false })
      await h.orchestrator.listModels('opencode')
      await h.orchestrator.listModels('grok')
      const offered = async () =>
        ((await h.call('list_agent_models')).providers as { provider: string }[]).map(
          (one) => one.provider,
        )
      // Nothing is held against one whose sign-in was never read.
      expect((await offered()).sort()).toEqual(['grok', 'opencode'])
      await h.orchestrator.account('grok')
      expect(await offered()).toEqual(['opencode'])
      const refused = await h.call('start_agent', { provider: 'grok', task: 'Review src/a.ts' })
      expect(refused.error).toContain('Grok is not signed in')
      expect(h.started).toHaveLength(1)
    })

    it('offers and starts none whose CLI is not here', async () => {
      const h = await chat({ providerInstalled: async (provider) => provider !== 'opencode' })
      await h.orchestrator.listModels('opencode')
      await h.orchestrator.listModels('grok')
      await expect(h.call('list_agent_models')).resolves.toMatchObject({
        providers: [{ provider: 'grok' }],
      })
      const refused = await h.call('start_agent', { provider: 'opencode', task: 'Review src/a.ts' })
      expect(refused.error).toContain('OpenCode is not installed on this computer')
      expect(h.started).toHaveLength(1)
    })
  },
)

describe('sub-agents on another provider with the setting off', { timeout: 30_000 }, () => {
  it("starts one only when the user's prompt asks for that provider", async () => {
    const h = harness({ otherProviders: false })
    expect(h.store.subagentSettings()).toEqual({ otherProviders: false })
    await h.orchestrator.listModels('opencode')
    const parent = await h.orchestrator.startThread('claude-code', h.directory, {
      approval: 'full',
    })
    const parentOptions = h.started[0]!.options
    const session = h.sessions[0]!
    const runTurn = async (prompt: string) => {
      await h.orchestrator.sendTurn(parent.id, prompt)
      session.emit({
        type: 'turn.started',
        turn: { id: session.turnId, threadId: parent.id, status: 'running', createdAt: Date.now() },
      })
    }

    await runTurn('Review src/a.ts and fix what fails.')
    await expect(callTool(parentOptions, 'list_agent_models', {})).resolves.toMatchObject({
      own_provider: 'claude-code',
      other_providers: "only when the user's own message asks for that provider or model",
    })
    const refused = await callTool(parentOptions, 'start_agent', {
      provider: 'opencode',
      task: 'Review src/a.ts',
    })
    expect(refused.error).toContain('Sub-agents in this chat run on Claude Code.')
    expect(h.started).toHaveLength(1)

    session.emit({ type: 'turn.completed', turnId: session.turnId, status: 'completed' })
    await runTurn('Let an OpenCode sub-agent do the review.')
    await expect(
      callTool(parentOptions, 'start_agent', { provider: 'opencode', task: 'Review src/a.ts' }),
    ).resolves.toMatchObject({ status: 'running', provider: 'opencode' })
    await until(() => h.sessions[1]?.sent.length === 1)
    expect(h.started[1]!.provider).toBe('opencode')
  })

  it('takes what a message quotes or passes on for no such wish', async () => {
    const h = harness({ otherProviders: false })
    await h.orchestrator.listModels('opencode')
    const parent = await h.orchestrator.startThread('claude-code', h.directory, {
      approval: 'full',
    })
    const session = h.sessions[0]!
    session.capabilities = { ...CAPABILITIES, steer: true }
    const start = () =>
      callTool(h.started[0]!.options, 'start_agent', { provider: 'opencode', task: 'Review a.ts' })

    // The check that failed is called so, and its log says it: the user pressed Fix CI.
    const fix = 'The check "OpenCode" failed on pull request #12.'
    await h.orchestrator.submitTurn(parent.id, fix, [], {}, `${PASSED_ON_PREFIX}1`)
    session.emit({
      type: 'turn.started',
      turn: { id: session.turnId, threadId: parent.id, status: 'running', createdAt: Date.now() },
    })
    expect(session.sent[0]).toContain(fix)
    expect((await start()).error).toContain('only allowed when the user')

    // Nor when it goes into the turn that runs, or stands in what the user typed around it.
    const steer = async (id: string, text: string) => {
      await h.orchestrator.submitTurn(parent.id, text, [], {}, id)
      await h.orchestrator.steerQueuedTurn(parent.id, id)
    }
    await steer(`${PASSED_ON_PREFIX}2`, fix)
    expect((await start()).error).toContain('only allowed when the user')
    // Nor what another agent found, which the user sends on.
    await steer(`${PASSED_ON_PREFIX}found`, 'OpenCode checked your changes and found this.')
    expect((await start()).error).toContain('only allowed when the user')
    await steer('local:3', 'What is this?\n\n```\nopencode: exit 1\n```')
    expect((await start()).error).toContain('only allowed when the user')
    // Nor when an agent's form asks about it and the user says no.
    await steer(`${FORM_REPLY_PREFIX}5`, 'Use OpenCode for the review?: No')
    expect((await start()).error).toContain('only allowed when the user')
    expect(h.started).toHaveLength(1)

    await steer('local:4', 'Ask OpenCode what this is:\n\n```\nexit 1\n```')
    await expect(start()).resolves.toMatchObject({ status: 'running', provider: 'opencode' })
  })
})

describe('a wish for another provider', { timeout: 30_000 }, () => {
  it('holds for its turn and what is passed on into it, not for a turn that starts so', async () => {
    const h = harness({ otherProviders: false })
    await h.orchestrator.listModels('opencode')
    const parent = await h.orchestrator.startThread('claude-code', h.directory, {
      approval: 'full',
    })
    const session = h.sessions[0]!
    session.capabilities = { ...CAPABILITIES, steer: true }
    const start = () =>
      callTool(h.started[0]!.options, 'start_agent', { provider: 'opencode', task: 'Review a.ts' })
    const say = async (id: string, text: string) => {
      await h.orchestrator.submitTurn(parent.id, text, [], {}, id)
      session.emit({
        type: 'turn.started',
        turn: { id: session.turnId, threadId: parent.id, status: 'running', createdAt: Date.now() },
      })
    }

    await say('local:1', 'Ask OpenCode to review a.ts.')
    const failed = 'The check "lint" failed on pull request #12.'
    await h.orchestrator.submitTurn(parent.id, failed, [], {}, `${PASSED_ON_PREFIX}2`)
    await h.orchestrator.steerQueuedTurn(parent.id, `${PASSED_ON_PREFIX}2`)
    await expect(start()).resolves.toMatchObject({ status: 'running', provider: 'opencode' })

    // Nor does it hold for a round that `/until` starts by itself.
    for (const prefix of [PASSED_ON_PREFIX, UNTIL_PROMPT_PREFIX]) {
      session.emit({ type: 'turn.completed', turnId: session.turnId, status: 'completed' })
      await say(`local:${prefix}`, 'Ask OpenCode to review a.ts.')
      session.emit({ type: 'turn.completed', turnId: session.turnId, status: 'completed' })
      await say(`${prefix}3`, failed)
      expect((await start()).error).toContain('only allowed when the user')
    }
  })
})

describe('prompting a sub-agent from its own chat', { timeout: 30_000 }, () => {
  it('sends the prompt to the child and runs its finished row again', async () => {
    const h = harness()
    const { parent, childSession, childId } = await runningChild(h)
    const lastRow = () => subagentRows(h.parentEvents, parent.id).at(-1)?.subagent
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    await until(() => lastRow()?.state === 'completed')

    await h.orchestrator.submitTurn(childId, 'Also check src/b.ts.')
    await until(() => childSession.sent.length === 2)
    expect(childSession.sent[1]).toContain('Also check src/b.ts.')
    childSession.emit({
      type: 'turn.started',
      turn: {
        id: childSession.turnId,
        threadId: childId,
        status: 'running',
        createdAt: Date.now(),
      },
    })
    await until(() => lastRow()?.state === 'running')
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    await until(() => lastRow()?.state === 'completed')
  })

  it("streams a prompt that waited behind the child's turn on the child's channel", async () => {
    const h = harness()
    const { childSession, childId } = await runningChild(h)

    // A real engine names each turn anew; the fake answers every send with one id.
    const secondTurn = childSession.turnId + '-again'
    const sendTurn = childSession.sendTurn.bind(childSession)
    childSession.sendTurn = async (threadId, text) => {
      await sendTurn(threadId, text)
      return secondTurn
    }

    // The detail's composer always names its submission, as here.
    const sent = await h.orchestrator.submitTurn(
      childId,
      'Also check src/b.ts.',
      [],
      {},
      'agent-detail-1',
    )
    expect(sent.queued).toBe(true)
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    await until(() => childSession.sent.length === 2)
    childSession.emit({
      type: 'turn.started',
      turn: { id: secondTurn, threadId: childId, status: 'running', createdAt: Date.now() },
    })

    const prompt = (events: Array<{ threadId: string; event: DomainEvent }>) =>
      events.find(
        ({ threadId, event }) =>
          threadId === childId &&
          event.type === 'item.completed' &&
          event.item.role === 'user' &&
          event.item.text === 'Also check src/b.ts.',
      )
    // The open sub-agent detail listens on the child's channel only.
    await until(() => prompt(h.childEvents) !== undefined)
    expect(prompt(h.parentEvents)).toBeUndefined()
  })
})

/** A file the agent reports writing, as Claude Code names it. */
const fileChange = (file: string, turnId: string): DomainEvent => ({
  type: 'item.completed',
  item: {
    id: `edit-${turnId}-${file}`,
    turnId,
    type: 'file_change',
    status: 'completed',
    path: file,
    createdAt: Date.now(),
  },
})

/**
 * A Claude Code chat in a Git checkout writes `parentFile`, starts a Claude Code
 * sub-agent that writes `childFile`, and both turns end: the sub-agent's first.
 */
async function parentAndChildWrite(parentFile: string, childFile: string) {
  const h = harness()
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
      cwd: h.directory,
      windowsHide: true,
    })
  git('init', '-q')
  for (const file of ['a.txt', 'b.txt']) writeFileSync(path.join(h.directory, file), 'original\n')
  git('add', '.')
  git('commit', '-q', '-m', 'start')
  await h.orchestrator.listModels('claude-code')
  const parent = await h.orchestrator.startThread('claude-code', h.directory, { approval: 'full' })
  const parentSession = h.sessions[0]!
  await h.orchestrator.sendTurn(parent.id, 'Edit a file and let a sub-agent edit one.')
  parentSession.emit({
    type: 'turn.started',
    turn: {
      id: parentSession.turnId,
      threadId: parent.id,
      status: 'running',
      createdAt: Date.now(),
    },
  })
  writeFileSync(path.join(h.directory, parentFile), 'parent\n')
  parentSession.emit(fileChange(parentFile, parentSession.turnId))
  await expect(
    callTool(h.started[0]!.options, 'start_agent', { provider: 'claude-code', task: 'Edit' }),
  ).resolves.toMatchObject({ status: 'running' })
  await until(() => h.sessions[1]?.sent.length === 1)
  const childSession = h.sessions[1]!
  const childId = 'thread-2'
  childSession.emit({
    type: 'turn.started',
    turn: { id: childSession.turnId, threadId: childId, status: 'running', createdAt: Date.now() },
  })
  writeFileSync(path.join(h.directory, childFile), 'child\n')
  // Claude Code names files by absolute path.
  childSession.emit(fileChange(path.join(h.directory, childFile), childSession.turnId))
  childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
  parentSession.emit({ type: 'turn.completed', turnId: parentSession.turnId, status: 'completed' })
  return {
    parentDiff: () => h.store.turnDiff(parent.id, parentSession.turnId),
    childDiff: () => h.store.turnDiff(childId, childSession.turnId),
  }
}

describe('edits cards of a chat and its own sub-agent', { timeout: 30_000 }, () => {
  it('gives each its card when they wrote different files', async () => {
    const { parentDiff, childDiff } = await parentAndChildWrite('a.txt', 'b.txt')
    await vi.waitFor(() => expect(parentDiff() && childDiff()).toBeTruthy(), { timeout: 15_000 })
    expect(parentDiff()).toContain('diff --git a/a.txt b/a.txt')
    expect(parentDiff()).not.toContain('b.txt')
    expect(childDiff()).toContain('diff --git a/b.txt b/b.txt')
    expect(childDiff()).not.toContain('a.txt')
  })

  it('gives neither a card when they wrote the same file', async () => {
    const { parentDiff, childDiff } = await parentAndChildWrite('a.txt', 'a.txt')
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(parentDiff()).toBeUndefined()
    expect(childDiff()).toBeUndefined()
  })
})

describe('having another agent check a turn', { timeout: 30_000 }, () => {
  const DIFF = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-1\n+2\n'

  /** A chat whose first turn changed a file and can be ended. */
  async function changed(h: ReturnType<typeof harness>) {
    const parent = await h.orchestrator.startThread('codex', h.directory, { approval: 'full' })
    const session = h.sessions[0]!
    const { turnId } = session
    await h.orchestrator.submitTurn(parent.id, 'Make it 2', [], {}, 'local:1')
    session.emit({
      type: 'turn.started',
      turn: { id: turnId, threadId: parent.id, status: 'running', createdAt: Date.now() },
    })
    session.emit({ type: 'diff.updated', turnId, diff: DIFF })
    return {
      parent,
      turnId,
      end: () => session.emit({ type: 'turn.completed', turnId, status: 'completed' }),
    }
  }

  it('gives it the turn, holds it to reading and shows what it found under that turn', async () => {
    const h = harness({ otherProviders: false })
    h.asksFirst.add('claude-code')
    const { parent, turnId, end } = await changed(h)
    const check = { turnId, provider: 'claude-code' as const, model: 'opus' }
    expect(() => h.orchestrator.checkTurn(parent.id, check)).toThrow('still running')
    end()
    const itemId = h.orchestrator.checkTurn(parent.id, check)
    await until(() => h.sessions[1]?.sent.length === 1)
    expect(h.sessions[1]!.sent[0]).toContain('<request>\nMake it 2\n</request>')
    expect(h.sessions[1]!.sent[0]).toContain(DIFF)
    // The chat itself has full access; the check does not.
    expect(h.started[1]).toMatchObject({
      provider: 'claude-code',
      workspacePath: h.started[0]!.workspacePath,
      options: { approval: 'ask', readOnly: true, model: 'opus' },
    })
    expect(h.started[0]!.options.readOnly).toBeUndefined()
    expect(h.started[1]!.options.instructions).toContain('Do not change, create or delete files')
    expect(h.started[1]!.options.mcpServers).toBeUndefined()

    h.sessions[1]!.emit({
      type: 'turn.started',
      turn: { id: 'turn-2', threadId: 'thread-2', status: 'running', createdAt: Date.now() },
    })
    h.sessions[1]!.emit({
      type: 'approval.requested',
      request: { id: 'write', kind: 'command', command: 'rm a.ts', createdAt: Date.now() },
    })
    await until(() => h.sessions[1]!.answers.length === 1)
    expect(h.sessions[1]!.answers).toEqual([['write', 'deny']])
    // The user's own rules for this agent let one edit through; the other was refused.
    for (const [file, status] of [
      ['b.ts', 'completed'],
      ['c.ts', 'failed'],
    ] as const)
      h.sessions[1]!.emit({
        type: 'item.completed',
        item: {
          id: file,
          turnId: 'turn-2',
          type: 'file_change',
          status,
          path: file,
          createdAt: Date.now(),
        },
      })
    h.sessions[1]!.emit({
      type: 'item.completed',
      item: {
        id: 'found',
        turnId: 'turn-2',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: '- `a.ts:1` It should be 3.',
        createdAt: Date.now(),
      },
    })
    h.sessions[1]!.emit({ type: 'turn.completed', turnId: 'turn-2', status: 'completed' })
    expect(subagentRows(h.parentEvents, parent.id).at(-1)).toMatchObject({
      id: itemId,
      turnId,
      subagent: {
        check: true,
        state: 'completed',
        summary: '- `a.ts:1` It should be 3.',
        changedFiles: ['b.ts'],
      },
    })

    // It goes on asking, whatever the chat may do from now on.
    h.sessions[0]!.setApproval = () => {}
    await h.orchestrator.setThreadApproval(parent.id, 'auto')
    expect(h.store.threadApproval('thread-2')).toBe('ask')

    // The chat's agent is told nothing of it: only the user's own words go to it.
    await h.orchestrator.sendTurn(parent.id, 'Thanks')
    expect(h.sessions[0]!.sent.at(-1)).toBe('Thanks')
  })

  it('has an agent that cannot ask check in a turn that only plans, and reads its plan', async () => {
    const h = harness()
    h.onlyPlans.add('claude-code')
    const { parent, turnId, end } = await changed(h)
    end()
    h.orchestrator.checkTurn(parent.id, { turnId, provider: 'claude-code' })
    await until(() => h.sessions[1]?.sent.length === 1)
    expect(h.sessions[1]!.options).toEqual([expect.objectContaining({ plan: true })])
    h.sessions[1]!.emit({
      type: 'turn.started',
      turn: { id: 'turn-2', threadId: 'thread-2', status: 'running', createdAt: Date.now() },
    })
    for (const [id, type, text] of [
      ['plan', 'plan', 'No problems found.'],
      ['said', 'message', 'I have written it down.'],
    ] as const)
      h.sessions[1]!.emit({
        type: 'item.completed',
        item: {
          id,
          turnId: 'turn-2',
          type,
          role: 'assistant',
          status: 'completed',
          text,
          createdAt: Date.now(),
        },
      })
    h.sessions[1]!.emit({ type: 'turn.completed', turnId: 'turn-2', status: 'completed' })
    expect(subagentRows(h.parentEvents, parent.id).at(-1)!.subagent).toMatchObject({
      state: 'completed',
      summary: 'No problems found.',
    })
  })

  it('refuses an agent that writes without asking, and ends the session it started', async () => {
    const h = harness()
    const { parent, turnId, end } = await changed(h)
    end()
    h.orchestrator.checkTurn(parent.id, { turnId, provider: 'claude-code' })
    await until(() => subagentRows(h.parentEvents, parent.id).at(-1)?.subagent.state === 'failed')
    expect(subagentRows(h.parentEvents, parent.id).at(-1)!.subagent.summary).toBe(
      'Claude Code cannot look at changes without being able to make some.',
    )
    expect(h.sessions[1]).toMatchObject({ disposed: true, sent: [] })
  })

  it('goes on when the chat is stopped, and stops on its own Stop and on Stop all', async () => {
    const h = harness()
    h.asksFirst.add('claude-code')
    const { parent, turnId, end } = await changed(h)
    end()
    const itemId = h.orchestrator.checkTurn(parent.id, { turnId, provider: 'claude-code' })
    await until(() => h.sessions[1]?.sent.length === 1)
    await h.orchestrator.interrupt(parent.id)
    expect(h.sessions[1]!.interrupted).toBe(false)
    await h.orchestrator.stopCheck(parent.id, itemId)
    expect(h.sessions[1]!.interrupted).toBe(true)
    expect(subagentRows(h.parentEvents, parent.id).at(-1)!.subagent.state).toBe('interrupted')

    h.orchestrator.checkTurn(parent.id, { turnId, provider: 'claude-code' })
    await until(() => h.sessions[2]?.sent.length === 1)
    await h.orchestrator.panicStop()
    expect(h.sessions[2]!.interrupted).toBe(true)
  })

  it('has nothing to check in a turn that changed no file', async () => {
    const h = harness()
    const parent = await h.orchestrator.startThread('codex', h.directory, {})
    expect(() =>
      h.orchestrator.checkTurn(parent.id, { turnId: 'nothing', provider: 'codex' }),
    ).toThrow('This turn changed no files.')
  })
})

describe('a command to pass, and sub-agents under way', { timeout: 30_000 }, () => {
  it('is run only once their results have reached the chat and it is done with them', async () => {
    let runs = 0
    const h = harness({
      runUntilCheck: async () => {
        runs += 1
        return { kind: 'passed' }
      },
    })
    const { parent, childSession } = await runningChild(h)
    h.orchestrator.setUntil(parent.id, 'pnpm test')
    const chat = h.sessions[0]!
    chat.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(runs).toBe(0)

    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    await until(() => chat.sent.length === 1)
    chat.emit({
      type: 'turn.started',
      turn: { id: chat.turnId, threadId: parent.id, status: 'running', createdAt: Date.now() },
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(runs).toBe(0)
    chat.emit({ type: 'turn.completed', turnId: chat.turnId, status: 'completed' })
    await until(() => runs === 1)
    expect(h.orchestrator.until(parent.id)).toBeNull()
  })
})

/** A committed Git checkout as the harness's project, and its Git. */
function repository(h: ReturnType<typeof harness>) {
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
      cwd: h.directory,
      windowsHide: true,
      encoding: 'utf8',
    }).trim()
  git('init', '-q')
  // A checkout's files as they were written, on Windows as well.
  git('config', 'core.autocrlf', 'false')
  writeFileSync(path.join(h.directory, 'a.txt'), 'original\n')
  git('add', '.')
  git('commit', '-q', '-m', 'start')
  return git
}

const answered = (turnId: string, text: string): DomainEvent => ({
  type: 'item.completed',
  item: {
    id: `answer-${turnId}-${text.length}`,
    turnId,
    type: 'message',
    role: 'assistant',
    status: 'completed',
    text,
    createdAt: Date.now(),
  },
})

describe('results that start a chat again', { timeout: 30_000 }, () => {
  /** The child of a chat is done after the chat's own turn ended. */
  async function lateResult(h: ReturnType<typeof harness>) {
    const running = await runningChild(h)
    h.sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })
    const { childSession } = running
    childSession.emit(answered(childSession.turnId, 'Found two bugs.'))
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    return running
  }

  it('sends them without words of the user, and shows a line instead of a message', async () => {
    const h = harness()
    const { parent } = await lateResult(h)
    const session = h.sessions[0]!
    await until(() => session.sent.length === 1)
    expect(session.sent[0]).toContain('Found two bugs.')
    expect(session.sent[0]).toContain('the user wrote nothing new')
    expect(session.sent[0]).not.toContain('The user’s message follows')
    await until(() => h.store.subagents.ofParent(parent.id)[0]!.deliveredAt !== undefined)
    const items = h.store
      .history(parent.id)
      .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item] : []))
    expect(items.filter((item) => item.role === 'user')).toEqual([])
    expect(items.filter((item) => item.type === 'notice')).toMatchObject([
      { text: 'A subagent finished' },
    ])
    // Read once: the end of that turn starts no other.
    session.emit({ type: 'turn.completed', turnId: session.turnId, status: 'completed' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(session.sent).toHaveLength(1)
  })

  it('runs with the settings of the chat, and what the user asked for still counts', async () => {
    const h = harness({ otherProviders: false })
    await h.orchestrator.listModels('claude-code')
    const parent = await h.orchestrator.startThread('codex', h.directory, { approval: 'full' })
    h.store.setThreadSettings(parent.id, { model: 'gpt-5.5', effort: 'high' })
    const session = h.sessions[0]!
    const options = h.started[0]!.options
    const turn = (id: string) =>
      session.emit({
        type: 'turn.started',
        turn: { id, threadId: parent.id, status: 'running', createdAt: Date.now() },
      })
    await h.orchestrator.sendTurn(parent.id, 'Let Claude Code review it.')
    turn(session.turnId)
    await callTool(options, 'start_agent', { provider: 'claude-code', task: 'Review' })
    await until(() => h.sessions[1]?.sent.length === 1)
    session.emit({ type: 'turn.completed', turnId: session.turnId, status: 'completed' })
    h.sessions[1]!.emit({ type: 'turn.completed', turnId: 'turn-2', status: 'completed' })
    await until(() => session.sent.length === 2)
    expect(session.options[1]).toEqual({ model: 'gpt-5.5', effort: 'high' })
    turn(session.turnId)
    await expect(
      callTool(options, 'start_agent', { provider: 'claude-code', task: 'Look again' }),
    ).resolves.toMatchObject({ provider: 'claude-code' })
  })

  it('waits for the user where a prompt already waits, or the chat was closed', async () => {
    const h = harness()
    const { parent, childSession } = await runningChild(h)
    await h.orchestrator.submitTurn(parent.id, 'Then this.')
    expect(h.orchestrator.queue(parent.id).items).toHaveLength(1)
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'completed' })
    h.sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })
    await until(() => h.sessions[0]!.sent.length === 1)
    // One turn for both, not one each.
    expect(h.sessions[0]!.sent[0]).toMatch(/The user’s message follows\.\n\nThen this\.$/)

    const second = harness()
    const other = await runningChild(second)
    second.sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })
    await second.orchestrator.close(other.parent.id)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(second.sessions[0]!.sent).toEqual([])
  })

  it('stops after a number of turns nobody asked for, until the user writes', async () => {
    const h = harness()
    const { parentOptions, parent } = await runningChild(h)
    const session = h.sessions[0]!
    const turn = () =>
      session.emit({
        type: 'turn.started',
        turn: { id: session.turnId, threadId: parent.id, status: 'running', createdAt: 1 },
      })
    session.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })
    for (let index = 1; index <= SUBAGENT_LIMITS.wakesInARow; index += 1) {
      const child = h.sessions[index]!
      child.emit({ type: 'turn.completed', turnId: child.turnId, status: 'completed' })
      await until(() => session.sent.length === index)
      await until(() => !h.orchestrator.queue(parent.id).items.length)
      turn()
      // The agent goes round in circles: every turn starts the next sub-agent.
      await callTool(parentOptions, 'start_agent', { provider: 'claude-code', task: 'Again' })
      await until(() => h.sessions[index + 1]?.sent.length === 1)
      session.emit({ type: 'turn.completed', turnId: session.turnId, status: 'completed' })
    }
    const last = h.sessions.at(-1)!
    last.emit({ type: 'turn.completed', turnId: last.turnId, status: 'completed' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(session.sent).toHaveLength(SUBAGENT_LIMITS.wakesInARow)
    await h.orchestrator.sendTurn(parent.id, 'Go on.')
    expect(session.sent.at(-1)).toContain('Go on.')
  })
})

describe('a sub-agent in a checkout of its own', { timeout: 30_000 }, () => {
  const own = (h: ReturnType<typeof harness>) =>
    path.join(h.directory, '..', `${path.basename(h.directory)}-trees`)

  async function isolatedChild(h: ReturnType<typeof harness>, isolate = false) {
    const parent = await h.orchestrator.startThread('claude-code', h.directory, {
      approval: 'full',
      isolate,
    })
    // Not Codex: its list would start the real Codex CLI.
    await h.orchestrator.listModels('claude-code')
    h.sessions[0]!.emit({
      type: 'turn.started',
      turn: { id: 'turn-0', threadId: parent.id, status: 'running', createdAt: Date.now() },
    })
    const options = h.started[0]!.options
    await expect(
      callTool(options, 'start_agent', { task: 'Try something', checkout: 'own' }),
    ).resolves.toMatchObject({ agent_id: 'a1', status: 'running' })
    await until(() => h.sessions[1]?.sent.length === 1)
    return { parent, options, child: h.sessions[1]!, folder: h.started[1]!.workspacePath }
  }

  it('works beside the chat, and leaves its work on a branch and no folder', async () => {
    const h = harness({ worktrees: own })
    const git = repository(h)
    writeFileSync(path.join(h.directory, 'a.txt'), 'not committed\n')
    const { options, child, folder, parent } = await isolatedChild(h)
    expect(folder.startsWith(own(h))).toBe(true)
    expect(readFileSync(path.join(folder, 'a.txt'), 'utf8')).toBe('original\n')
    expect(h.started[1]!.options.instructions).toContain('a checkout and on a branch of your own')
    writeFileSync(path.join(folder, 'b.txt'), 'new\n')
    child.emit({ type: 'turn.completed', turnId: child.turnId, status: 'completed' })
    const waited = (await callTool(options, 'wait_for_agents', {})) as {
      agents: Array<{ status: string; branch: string; checkout: string }>
    }
    const [report] = waited.agents
    expect(report).toMatchObject({
      status: 'completed',
      branch: expect.stringMatching(/^harness\//),
    })
    expect(report!.checkout).toContain('1 commit your checkout does not have')
    expect(existsSync(folder)).toBe(false)
    expect(child.disposed).toBe(true)
    expect(git('show', `${report!.branch}:b.txt`)).toBe('new')
    // The chat's own checkout was never touched.
    expect(readFileSync(path.join(h.directory, 'a.txt'), 'utf8')).toBe('not committed\n')
    expect(existsSync(path.join(h.directory, 'b.txt'))).toBe(false)

    // A follow-up gets the same folder back, with what was done there.
    await expect(
      callTool(options, 'message_agent', { agent_id: 'a1', message: 'Now undo it.' }),
    ).resolves.toMatchObject({ status: 'running' })
    await until(() => h.resumed.length === 1)
    expect(h.resumed[0]).toMatchObject({ threadId: 'thread-2', workspacePath: folder })
    expect(readFileSync(path.join(folder, 'b.txt'), 'utf8')).toBe('new\n')
    const again = h.sessions.at(-1)!
    await until(() => again.sent.length === 1)
    expect(again.sent[0]).toBe('Now undo it.')

    // Deleting the chat takes the checkout along, not the work.
    writeFileSync(path.join(folder, 'c.txt'), 'late\n')
    await h.orchestrator.close(parent.id)
    expect(existsSync(folder)).toBe(false)
    expect(git('show', `${report!.branch}:c.txt`)).toBe('late')
  })

  it('counts as working no longer once a Restore took its message back', async () => {
    const h = harness({ worktrees: own })
    repository(h)
    const parent = await h.orchestrator.startThread('claude-code', h.directory, {
      approval: 'full',
    })
    await h.orchestrator.listModels('claude-code')
    const session = h.sessions[0]!
    await h.orchestrator.sendTurn(parent.id, 'Delegate it')
    session.emit({
      type: 'turn.started',
      turn: { id: session.turnId, threadId: parent.id, status: 'running', createdAt: Date.now() },
    })
    await callTool(h.started[0]!.options, 'start_agent', { task: 'Try it', checkout: 'own' })
    await until(() => h.sessions[1]?.sent.length === 1)
    session.emit({ type: 'turn.completed', turnId: session.turnId, status: 'completed' })
    expect(h.orchestrator.hasBackgroundAgents(parent.id)).toBe(true)

    const [point] = h.orchestrator.checkpoints(parent.id)
    const { undo } = await h.orchestrator.restoreCheckpoint(parent.id, point!.id)
    expect(h.orchestrator.hasBackgroundAgents(parent.id)).toBe(false)

    // The Undo brings its row back, which said that it works.
    await h.orchestrator.undoRestore(parent.id, undo)
    expect(subagentRows(h.parentEvents, parent.id).at(-1)!.subagent.state).toBe('interrupted')
  })

  it('starts no turn with its result while a Restore can still be undone', async () => {
    const h = harness({ worktrees: own })
    repository(h)
    const { parent, child } = await isolatedChild(h)
    const session = h.sessions[0]!
    session.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })
    await h.orchestrator.sendTurn(parent.id, 'And then this.')
    session.emit({ type: 'turn.completed', turnId: session.turnId, status: 'completed' })
    const point = h.orchestrator.checkpoints(parent.id).at(-1)!
    const { undo } = await h.orchestrator.restoreCheckpoint(parent.id, point.id)

    child.emit({ type: 'turn.completed', turnId: child.turnId, status: 'completed' })
    await until(() => h.store.subagents.ofParent(parent.id)[0]!.state === 'completed')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(session.sent).toHaveLength(1)
    await h.orchestrator.undoRestore(parent.id, undo)
    // Now it does.
    await until(() => session.sent.length === 2)
  })

  it('is saved on close although a sub-agent of its own takes longer to end there', async () => {
    const h = harness({ worktrees: own })
    const git = repository(h)
    const { parent, child, folder } = await isolatedChild(h)
    child.emit({
      type: 'turn.started',
      turn: { id: child.turnId, threadId: 'thread-2', status: 'running', createdAt: Date.now() },
    })
    await callTool(h.started[1]!.options, 'start_agent', { task: 'Part of it' })
    await until(() => h.sessions[2]?.sent.length === 1)
    expect(h.started[2]!.workspacePath).toBe(folder)
    const slow = h.sessions[2]!
    slow.dispose = () => new Promise<void>((resolve) => setTimeout(resolve, 300))
    writeFileSync(path.join(folder, 'b.txt'), 'not committed\n')

    await h.orchestrator.close(parent.id)
    expect(existsSync(folder)).toBe(false)
    const [branch] = git('branch', '--list', 'harness/*').split(/\s+/).filter(Boolean)
    expect(git('show', `${branch}:b.txt`)).toBe('not committed')
  })

  describe('with one below it in a checkout of its own', () => {
    /** Both work, each with a file git does not have yet and a copy of the project's settings. */
    async function nested(h: ReturnType<typeof harness>, isolate = false) {
      const git = repository(h)
      writeFileSync(path.join(h.directory, '.git', 'info', 'exclude'), '.env\n')
      writeFileSync(path.join(h.directory, '.env'), 'KEY=1\n')
      const { parent, child, folder } = await isolatedChild(h, isolate)
      const starts = (session: FakeSession, threadId: string) =>
        session.emit({
          type: 'turn.started',
          turn: { id: session.turnId, threadId, status: 'running', createdAt: Date.now() },
        })
      starts(child, 'thread-2')
      await callTool(h.started[1]!.options, 'start_agent', { task: 'Part of it', checkout: 'own' })
      await until(() => h.sessions[2]?.sent.length === 1)
      const below = h.sessions[2]!
      starts(below, 'thread-3')
      below.interrupt = async () =>
        below.emit({ type: 'turn.completed', turnId: below.turnId, status: 'interrupted' })
      const belowFolder = h.started[2]!.workspacePath
      expect(belowFolder).not.toBe(folder)
      expect(readFileSync(path.join(belowFolder, '.env'), 'utf8')).toBe('KEY=1\n')
      writeFileSync(path.join(folder, 'b.txt'), 'above\n')
      writeFileSync(path.join(belowFolder, 'c.txt'), 'below\n')
      const saved = () =>
        git('log', '--branches=harness/*', '--name-only', '--format=').split(/\s+/).filter(Boolean)
      return { git, parent, child, folder, below, belowFolder, saved }
    }

    it('leaves neither folder behind when the chat is closed', async () => {
      const h = harness({ worktrees: own })
      const { parent, folder, belowFolder, saved } = await nested(h)
      await h.orchestrator.close(parent.id)
      expect([existsSync(folder), existsSync(belowFolder)]).toEqual([false, false])
      expect(saved()).toEqual(expect.arrayContaining(['b.txt', 'c.txt']))
    })

    it('leaves neither folder behind when its own went first because it failed', async () => {
      const h = harness({ worktrees: own })
      const { child, folder, belowFolder, saved } = await nested(h)
      child.emit({ type: 'turn.completed', turnId: child.turnId, status: 'failed' })
      await until(() => !existsSync(folder))
      await until(() => !existsSync(belowFolder))
      expect(saved()).toEqual(expect.arrayContaining(['b.txt', 'c.txt']))
    })

    it.each([
      ['that left work on a branch', true],
      ['that changed nothing', false],
    ])('goes on with one below %s once its own folder is gone', async (_name, worked) => {
      const h = harness({ worktrees: own })
      const { child, folder, below, belowFolder } = await nested(h)
      if (!worked) rmSync(path.join(belowFolder, 'c.txt'))
      below.emit({ type: 'turn.completed', turnId: below.turnId, status: 'completed' })
      await until(() => !existsSync(belowFolder))
      child.emit({ type: 'turn.completed', turnId: child.turnId, status: 'failed' })
      await until(() => !existsSync(folder))

      await h.orchestrator.submitTurn('thread-3', 'Go on.')
      expect(existsSync(path.join(belowFolder, 'a.txt'))).toBe(true)
      expect(existsSync(path.join(belowFolder, 'c.txt'))).toBe(worked)
      // The project's own settings are there again too.
      expect(existsSync(path.join(belowFolder, '.env'))).toBe(true)
    })

    it("goes on from the commits of a chat in a checkout of its own once its parent's is gone", async () => {
      const h = harness({ worktrees: own })
      const { git, parent, child, folder, below, belowFolder } = await nested(h, true)
      const chatFolder = h.store.thread(parent.id)!.worktreePath!
      rmSync(path.join(belowFolder, 'c.txt'))
      below.emit({ type: 'turn.completed', turnId: below.turnId, status: 'completed' })
      await until(() => !existsSync(belowFolder))
      child.emit({ type: 'turn.completed', turnId: child.turnId, status: 'failed' })
      await until(() => !existsSync(folder))
      writeFileSync(path.join(chatFolder, 'd.txt'), 'of the chat\n')
      git('-C', chatFolder, 'add', 'd.txt')
      git('-C', chatFolder, 'commit', '-q', '-m', 'work of the chat')

      await h.orchestrator.submitTurn('thread-3', 'Go on.')
      expect(readFileSync(path.join(belowFolder, 'd.txt'), 'utf8')).toBe('of the chat\n')
      expect(existsSync(path.join(belowFolder, '.env'))).toBe(true)
    })
  })

  it('goes on only once it is saved, when it is told to while those below it still stop', async () => {
    const h = harness({ worktrees: own })
    const git = repository(h)
    const { options, child, folder } = await isolatedChild(h)
    writeFileSync(path.join(folder, 'b.txt'), 'new\n')
    const starts = (session: FakeSession, threadId: string) =>
      session.emit({
        type: 'turn.started',
        turn: { id: session.turnId, threadId, status: 'running', createdAt: Date.now() },
      })
    const ends = (session: FakeSession) =>
      session.emit({ type: 'turn.completed', turnId: session.turnId, status: 'interrupted' })
    starts(child, 'thread-2')
    await callTool(h.started[1]!.options, 'start_agent', { task: 'Part of it' })
    await until(() => h.sessions[2]?.sent.length === 1)
    const below = h.sessions[2]!
    starts(below, 'thread-3')
    // It takes the Stop at once and ends its turn later.
    below.interrupt = async () => {}
    child.interrupt = async () => ends(child)

    await callTool(options, 'stop_agent', { agent_id: 'a1' })
    const told = callTool(options, 'message_agent', { agent_id: 'a1', message: 'Go on.' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    const toldTo = () =>
      h.sessions.filter(({ sent }) => sent.some((text) => text.includes('Go on.')))
    expect(toldTo()).toEqual([])
    ends(below)
    expect(await told).toMatchObject({ status: 'running' })
    await until(() => toldTo().length === 1)
    expect(git('log', '--all', '--format=%s')).toContain('Save the work of')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(toldTo()[0]!.disposed).toBe(false)
    expect(existsSync(folder)).toBe(true)
  })

  it('leaves nothing behind when it changed nothing', async () => {
    const h = harness({ worktrees: own })
    const git = repository(h)
    // The project's own settings are there too, and are no work that keeps the folder.
    writeFileSync(path.join(h.directory, '.git', 'info', 'exclude'), '.env\n')
    writeFileSync(path.join(h.directory, '.env'), 'KEY=1\n')
    const { options, child, folder } = await isolatedChild(h)
    expect(readFileSync(path.join(folder, '.env'), 'utf8')).toBe('KEY=1\n')
    child.emit({ type: 'turn.completed', turnId: child.turnId, status: 'completed' })
    const waited = (await callTool(options, 'wait_for_agents', {})) as {
      agents: Array<Record<string, unknown>>
    }
    expect(waited.agents[0]).not.toHaveProperty('branch')
    expect(waited.agents[0]!['checkout']).toContain('left no changes')
    expect(existsSync(folder)).toBe(false)
    expect(git('branch', '--list', 'harness/*')).toBe('')
  })

  it('keeps the project settings in a checkout git will not remove', async () => {
    const h = harness({ worktrees: own })
    const git = repository(h)
    writeFileSync(path.join(h.directory, '.git', 'info', 'exclude'), '.env\n')
    writeFileSync(path.join(h.directory, '.env'), 'KEY=1\n')
    const { options, child, folder } = await isolatedChild(h)
    git('worktree', 'lock', folder)
    child.emit({ type: 'turn.completed', turnId: child.turnId, status: 'completed' })
    const waited = (await callTool(options, 'wait_for_agents', {})) as {
      agents: Array<Record<string, unknown>>
    }
    expect(waited.agents[0]!['checkout']).toContain(`its checkout stays at ${folder}`)
    expect(readFileSync(path.join(folder, '.env'), 'utf8')).toBe('KEY=1\n')
  })

  it('says why one cannot start outside a repository', async () => {
    const h = harness({ worktrees: own })
    const parent = await h.orchestrator.startThread('claude-code', h.directory, {
      approval: 'full',
    })
    await h.orchestrator.listModels('claude-code')
    h.sessions[0]!.emit({
      type: 'turn.started',
      turn: { id: 'turn-0', threadId: parent.id, status: 'running', createdAt: Date.now() },
    })
    const options = h.started[0]!.options
    await callTool(options, 'start_agent', { task: 'Try something', checkout: 'own' })
    const waited = (await callTool(options, 'wait_for_agents', {})) as {
      agents: Array<Record<string, unknown>>
    }
    expect(waited.agents[0]).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('is not a git repository'),
    })
  })
})

describe('sub-agents of sub-agents', { timeout: 30_000 }, () => {
  it('start down to the last level, with the sub-agent tools alone', async () => {
    const h = harness()
    const { parentOptions, childSession, childId, parent } = await runningChild(h)
    const names = async (options: StartOptions) => {
      const server = options.mcpServers!.find((entry) => entry.id === AGENT_TOOLS_SERVER_ID)!
      const response = await fetch((server.transport as { url: string }).url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: Object.values(options.mcpCredentials!).find((value) =>
            value.startsWith('Bearer'),
          )!,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
      const body = (await response.json()) as { result: { tools: Array<{ name: string }> } }
      return body.result.tools.map((tool) => tool.name)
    }
    expect(await names(parentOptions)).toContain('app_read')
    expect(await names(parentOptions)).toContain('start_thread')
    const childOptions = h.started[1]!.options
    await expect(
      callTool(childOptions, 'start_thread', { prompt: 'Launch a chat' }),
    ).resolves.toEqual({
      error: 'Unknown tool: start_thread',
    })
    expect(await names(childOptions)).toEqual([
      'list_agent_models',
      'start_agent',
      'wait_for_agents',
      'message_agent',
      'stop_agent',
      'usage_limits',
    ])
    await expect(callTool(childOptions, 'app_read', {})).resolves.toEqual({
      error: 'Unknown tool: app_read',
    })

    await callTool(childOptions, 'start_agent', { task: 'Part of it' })
    await until(() => h.sessions[2]?.sent.length === 1)
    h.sessions[2]!.emit({
      type: 'turn.started',
      turn: { id: 'turn-3', threadId: 'thread-3', status: 'running', createdAt: Date.now() },
    })
    await callTool(h.started[2]!.options, 'start_agent', { task: 'A detail' })
    await until(() => h.sessions[3]?.sent.length === 1)
    // The last level gets no tools at all.
    expect(
      h.started[3]!.options.mcpServers?.some((entry) => entry.id === AGENT_TOOLS_SERVER_ID),
    ).not.toBe(true)
    expect(h.store.ownedThreadIds(parent.id)).toEqual([childId, 'thread-3', 'thread-4'])

    // They take the chat's access level, and end with it.
    await h.orchestrator.interrupt(parent.id)
    expect(childSession.interrupted).toBe(true)
    expect(h.sessions[2]!.interrupted).toBe(true)
    expect(h.sessions[3]!.interrupted).toBe(true)
    await h.orchestrator.close(parent.id)
    h.store.deleteThread(parent.id)
    h.orchestrator.forgetDeletedThread(parent.id)
    expect(h.store.thread('thread-4')).toBeUndefined()
  })
})

describe('sub-agents the app closed under', { timeout: 30_000 }, () => {
  it('go on in the next start and start the chat again with their result', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'harness-subagents-db-'))
    const stores: Store[] = []
    cleanups.push(() => {
      // Windows removes no file that is open.
      for (const store of stores) store.close()
      return rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    })
    const file = path.join(folder, 'harness.db')
    const first = harness({ database: file })
    stores.push(first.store)
    const { parent, childId } = await runningChild(first)
    await first.orchestrator.disposeAll()

    const second = harness({ database: file, directory: first.directory })
    stores.push(second.store)
    second.store.recoverInterruptedThreads()
    expect(second.store.subagents.ofParent(parent.id)[0]!.state).toBe('running')
    await second.orchestrator.continueSubagents()
    await until(() => second.resumed.some((one) => one.threadId === childId))
    const child = second.sessions[0]!
    await until(() => child.sent.length === 1)
    expect(child.sent[0]).toContain('closed while you worked')
    child.emit(answered(child.turnId, 'Done after all.'))
    child.emit({ type: 'turn.completed', turnId: child.turnId, status: 'completed' })
    await until(() => second.resumed.some((one) => one.threadId === parent.id))
    await until(() => second.sessions[1]?.sent.length === 1)
    expect(second.sessions[1]!.sent[0]).toContain('Done after all.')
  })
})
