import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Capabilities, DomainEvent, ProviderId, ProviderLimit } from '@harness/contracts'
import { AccountNotFoundError, type AccountDirectory } from './account-directory.js'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import { AGENT_TOOLS_SERVER_ID } from './agent-tools-mcp.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { Store } from './store.js'

/** What Claude's own account and limit reads answer, per account. */
const claude = vi.hoisted(() => ({
  limits: {} as Record<string, unknown[]>,
  signedIn: {} as Record<string, boolean>,
  /** Account and limit reads asked of Claude, across accounts. */
  reads: 0,
}))

vi.mock('@harness/adapter-claude-code', async (importOriginal) => {
  const original = await importOriginal<typeof import('@harness/adapter-claude-code')>()
  const account = (options?: { accountHome?: string }) =>
    options?.accountHome ? 'work' : 'default'
  return {
    ...original,
    claudeAccount: async (options?: { accountHome?: string }) => {
      claude.reads += 1
      return { signedIn: claude.signedIn[account(options)] ?? true }
    },
    claudeLimitSource: async (options?: { accountHome?: string }) => {
      claude.reads += 1
      return { status: 'ready', limits: claude.limits[account(options)] ?? [] }
    },
  }
})

const CAPABILITIES: Capabilities = {
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: false,
  images: false,
}

class FakeSession implements AgentSession {
  readonly capabilities = CAPABILITIES
  sent: string[] = []
  disposed = false
  #listeners: Array<(event: DomainEvent) => void> = []
  constructor(readonly turnId: string) {}
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  async sendTurn(_threadId: string, text: string): Promise<string> {
    this.sent.push(text)
    return this.turnId
  }
  async interrupt(): Promise<void> {}
  respondToApproval(): void {}
  dispose(): void {
    this.disposed = true
  }
  on(_event: 'event' | 'log', listener: (value: never) => void): void {
    this.#listeners.push(listener as (event: DomainEvent) => void)
  }
}

const root = mkdtempSync(path.join(os.tmpdir(), 'harness-subagent-accounts-'))
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
const workHome = path.join(root, 'claude-work')
mkdirSync(workHome)

const HOUR = 60 * 60 * 1000
const session = (usedPercent: number): ProviderLimit => ({
  id: 'five_hour',
  label: 'Session',
  usedPercent,
  windowMinutes: 5 * 60,
  resetsAt: Date.now() + 2 * HOUR,
})
const weekly = (usedPercent: number): ProviderLimit => ({
  id: 'seven_day',
  label: 'Weekly',
  usedPercent,
  windowMinutes: 7 * 24 * 60,
  resetsAt: Date.now() + 30 * HOUR,
})

/** The account new Claude Code chats start on, which the model picker lists. */
let activeClaude = 'default'

/** Claude Code as two accounts, Default (the chat's) and Work. */
const accounts: AccountDirectory = {
  home: (provider, accountId) => {
    if (accountId === undefined || accountId === 'default') return undefined
    if (provider === 'claude-code' && accountId === 'work') return workHome
    throw new AccountNotFoundError()
  },
  active: (provider) => (provider === 'claude-code' ? activeClaude : 'default'),
  accounts: (provider) =>
    provider === 'claude-code'
      ? [
          { id: 'default', provider, label: 'Default', managed: false },
          { id: 'work', provider, label: 'Work', managed: true, home: workHome, createdAt: 1 },
        ]
      : [],
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
beforeEach(() => {
  claude.limits = {}
  claude.signedIn = {}
  activeClaude = 'default'
})

/** `spread`: the user lets sub-agents run on their other accounts, as most of these tests need. */
function harness({ spread = true }: { spread?: boolean } = {}) {
  const store = new Store(':memory:')
  if (spread) store.setSubagentAccounts('spread')
  const directory = mkdtempSync(path.join(root, 'project-'))
  const mcpConfig = new McpConfigStore(path.join(directory, 'mcp.json'))
  const sessions: FakeSession[] = []
  const started: Array<{ accountHome: string | undefined; options: StartOptions }> = []
  const runtimeFor = (
    provider: ProviderId,
    _onLog: (line: string) => void,
    accountHome?: string,
  ): ProviderRuntime => ({
    async start(workspacePath, options) {
      started.push({ accountHome, options })
      const created = new FakeSession(`turn-${sessions.length + 1}`)
      sessions.push(created)
      return {
        thread: { id: `thread-${sessions.length}`, provider, workspacePath, createdAt: Date.now() },
        session: created,
      }
    },
    async listModels() {
      return [
        {
          id: 'opus',
          displayName: 'Opus',
          isDefault: true,
          reasoningEfforts: [],
          serviceTiers: [],
        },
      ]
    },
  })
  const orchestrator = new Orchestrator(store, {
    onEvent: () => {},
    agentTools: true,
    onLog: () => {},
    onLogin: () => {},
    mcpConfig,
    runtimeFor,
    accounts,
  })
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }),
    () => orchestrator.disposeAll(),
  )
  return { store, orchestrator, sessions, started, directory, mcpConfig }
}

type Harness = ReturnType<typeof harness>

/** Calls one agent tool the way an engine does: JSON-RPC over HTTP with the chat's token. */
async function callTool(options: StartOptions, name: string, args: Record<string, unknown>) {
  const server = options.mcpServers?.find((entry) => entry.id === AGENT_TOOLS_SERVER_ID)
  if (!server?.enabled || server.transport.type !== 'http') throw new Error('no agent tools')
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

/** Reads both accounts' limits, as the usage view does, so the pool holds them. */
async function readLimits(h: Harness, intent: 'visible' | 'refresh' = 'visible') {
  await h.orchestrator.usageLimitSource('claude-code', intent)
  await h.orchestrator.usageLimitSource('claude-code', intent, 'work')
}

/** A Claude Code chat on the Default account in a running turn. */
async function parentInTurn(h: Harness) {
  await h.orchestrator.listModels('claude-code')
  const parent = await h.orchestrator.startThread('claude-code', h.directory, {
    approval: 'full',
    accountId: 'default',
  })
  const index = h.started.length - 1
  h.sessions[index]!.emit({
    type: 'turn.started',
    turn: { id: 'parent-turn', threadId: parent.id, status: 'running', createdAt: Date.now() },
  })
  return { parent, options: h.started[index]!.options }
}

/** Starts a Claude Code sub-agent and waits for its chat to get the task. */
async function startHelper(h: Harness, options: StartOptions) {
  const before = h.started.length
  const result = await callTool(options, 'start_agent', {
    provider: 'claude-code',
    task: 'Review src/a.ts',
  })
  await until(() => h.sessions[before]?.sent.length === 1)
  return { result, child: h.started[before]!, childId: `thread-${before + 1}` }
}

describe('sub-agents on other accounts', { timeout: 30_000 }, () => {
  it("keeps a lone sub-agent on the chat's account while it has room", async () => {
    const h = harness()
    claude.limits = { default: [session(20), weekly(30)], work: [session(5)] }
    await readLimits(h)
    const { parent, options } = await parentInTurn(h)
    const { result, child, childId } = await startHelper(h, options)

    expect(result).toMatchObject({ status: 'running', account: 'Default' })
    expect(child.accountHome).toBeUndefined()
    expect(h.store.thread(childId)?.accountId).toBeUndefined()
    expect(h.orchestrator.subagents(parent.id)[0]!.subagent).not.toHaveProperty('accountId')
  })

  it("starts it on another account when the chat's is near its limit", async () => {
    const h = harness()
    claude.limits = { default: [session(90)], work: [session(10), weekly(20)] }
    await readLimits(h)
    const { parent, options } = await parentInTurn(h)
    const { result, child, childId } = await startHelper(h, options)

    expect(result).toMatchObject({ status: 'running', account: 'Work' })
    expect(child.accountHome).toBe(workHome)
    expect(h.store.thread(childId)).toMatchObject({ accountId: 'work', ownerThreadId: parent.id })
    expect(h.orchestrator.subagents(parent.id)[0]!.subagent).toMatchObject({
      provider: 'claude-code',
      accountId: 'work',
      threadId: childId,
    })
  })

  it("keeps it on the chat's account, also at a limit, until the user chose otherwise", async () => {
    const h = harness({ spread: false })
    claude.limits = { default: [session(100)], work: [session(10)] }
    await readLimits(h)
    const { options } = await parentInTurn(h)
    const { child, result } = await startHelper(h, options)
    expect(child.accountHome).toBeUndefined()
    expect(result).toMatchObject({ status: 'running', account: 'Default' })
    // Its agent hears of no other account to go to either.
    const listed = (await callTool(options, 'list_agent_models', {})) as {
      providers: Array<{ accounts?: unknown }>
    }
    expect(listed.providers.every((entry) => entry.accounts === undefined)).toBe(true)
    // Nor does it move when its account ends its turn.
    const childSession = h.sessions.at(-1)!
    const before = h.started.length
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'failed' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(h.started).toHaveLength(before)
  })

  it("keeps it on the chat's account when the project has an MCP server that signs in by itself", async () => {
    const h = harness()
    h.mcpConfig.add('claude-code', h.directory, {
      id: 'docs',
      enabled: true,
      transport: { type: 'http', url: 'https://docs.example.test/mcp' },
    })
    claude.limits = { default: [session(90)], work: [session(10)] }
    await readLimits(h)
    const { options } = await parentInTurn(h)
    const { child } = await startHelper(h, options)
    expect(child.accountHome).toBeUndefined()
  })

  it('refuses at once when every account is at or near its limit, and says when one has room', async () => {
    const h = harness()
    claude.limits = { default: [session(100)], work: [weekly(96)] }
    await readLimits(h)
    const { options } = await parentInTurn(h)
    const before = h.started.length
    const result = await callTool(options, 'start_agent', {
      provider: 'claude-code',
      task: 'Review src/a.ts',
    })
    expect(result.error).toMatch(
      /^No Claude Code account can take a sub-agent now\. At or near a plan limit: Default, Work\. The first one has room again in (1 h 5\d min|2 h)\.$/,
    )
    expect(h.started).toHaveLength(before)
  })

  it('moves a sub-agent whose account reached its limit before it changed a file', async () => {
    const h = harness()
    claude.limits = { default: [session(20)], work: [session(10)] }
    await readLimits(h)
    const { parent, options } = await parentInTurn(h)
    const first = await startHelper(h, options)
    expect(first.child.accountHome).toBeUndefined()
    const childSession = h.sessions.at(-1)!

    // Its turn fails, and the readings now show the Default account used up.
    claude.limits = { default: [session(100)], work: [session(10)] }
    await readLimits(h, 'refresh')
    const before = h.started.length
    childSession.emit({
      type: 'turn.started',
      turn: { id: childSession.turnId, threadId: first.childId, status: 'running', createdAt: 1 },
    })
    childSession.emit({ type: 'turn.completed', turnId: childSession.turnId, status: 'failed' })
    await until(() => h.sessions[before]?.sent.length === 1)

    expect(h.started[before]!.accountHome).toBe(workHome)
    expect(h.sessions[before]!.sent[0]).toContain('Review src/a.ts')
    expect(childSession.disposed).toBe(true)
    const [row] = h.orchestrator.subagents(parent.id)
    expect(row!.subagent).toMatchObject({
      state: 'running',
      accountId: 'work',
      threadId: `thread-${before + 1}`,
    })
  })

  it('tells the agent how much room each account has', async () => {
    const h = harness()
    claude.limits = { default: [session(90)], work: [session(98)] }
    await readLimits(h)
    const { options } = await parentInTurn(h)
    const listed = (await callTool(options, 'list_agent_models', {})) as {
      providers: Array<{ provider: string; accounts?: unknown }>
    }
    expect(listed.providers.find((entry) => entry.provider === 'claude-code')?.accounts).toEqual([
      { name: 'Default', room: 'near its limit' },
      {
        name: 'Work',
        room: 'nearly full',
        resets_in: expect.stringMatching(/^(1 h 5\d min|2 h)$/),
      },
    ])
  })
  it('tells the agent the plan limits the server holds, without asking the provider', async () => {
    const h = harness()
    claude.limits = { default: [session(42)], work: [session(10), weekly(20)] }
    await readLimits(h)
    const { options } = await parentInTurn(h)
    const reads = claude.reads
    const answer = await callTool(options, 'usage_limits', {})

    expect(claude.reads).toBe(reads)
    expect(answer).toMatchObject({
      chat: {
        provider: 'claude-code',
        agent: 'Claude Code',
        account: 'Default',
      },
      providers: [
        {
          provider: 'claude-code',
          accounts: [
            {
              name: 'Default',
              this_chat: true,
              room: 'has room',
              windows: [{ name: 'Session', used_percent: 42, window: '5 h' }],
              read: 'under a minute ago',
            },
            {
              name: 'Work',
              room: 'has room',
              windows: [
                { name: 'Session', used_percent: 10 },
                { name: 'Weekly', used_percent: 20 },
              ],
            },
          ],
        },
      ],
    })
    const text = JSON.stringify(answer)
    expect(text).not.toContain('claude-work')
    expect(text).not.toContain('"work"')
  })
})

describe(
  'sub-agents on a provider whose active account is not the default',
  { timeout: 30_000 },
  () => {
    it('offers the provider the model picker listed for that account', async () => {
      activeClaude = 'work'
      const h = harness()
      h.store.setSubagentOtherProviders(true)
      // The window lists a provider's models for its active account only.
      await h.orchestrator.listModels('claude-code', undefined, 'work')
      const parent = await h.orchestrator.startThread('codex', h.directory, { approval: 'full' })
      const options = h.started.at(-1)!.options
      h.sessions.at(-1)!.emit({
        type: 'turn.started',
        turn: { id: 'parent-turn', threadId: parent.id, status: 'running', createdAt: Date.now() },
      })
      await expect(callTool(options, 'list_agent_models', {})).resolves.toMatchObject({
        providers: [{ provider: 'claude-code', models: [{ id: 'opus' }] }],
      })
      const before = h.started.length
      await expect(
        callTool(options, 'start_agent', { provider: 'claude-code', task: 'Review src/a.ts' }),
      ).resolves.toMatchObject({ status: 'running', provider: 'claude-code' })
      await until(() => h.sessions[before]?.sent.length === 1)
    })
  },
)
