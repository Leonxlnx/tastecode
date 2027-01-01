import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_MCP_CAPABILITIES } from '@harness/adapter-claude-code/capabilities'
import type {
  Capabilities,
  DomainEvent,
  McpKey,
  McpServer,
  McpServerConfig,
  ProviderId,
  SharedMcpServer,
} from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import type { McpOAuthResult } from './provider-controls.js'
import type { KeyVault } from './shared-servers.js'
import { Store } from './store.js'

const CAPABILITIES: Capabilities = {
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: true,
  images: false,
}

const SECRET = 'example-key-0123456789'
const KEY: McpKey = { header: 'Authorization', value: `Bearer ${SECRET}` }
const GITHUB: SharedMcpServer = {
  id: 'syntax-github',
  displayName: 'GitHub',
  enabled: true,
  for: [{ provider: 'claude-code' }, { provider: 'codex' }],
  transport: { type: 'http', url: 'https://api.example.test/mcp/' },
}
const NOTION: SharedMcpServer = {
  id: 'syntax-notion',
  displayName: 'Notion',
  enabled: true,
  for: [],
  transport: { type: 'http', url: 'https://mcp.example.test/mcp' },
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function harness() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-shared-chat-'))
  const project = (name: string) => {
    const folder = path.join(directory, name)
    mkdirSync(folder, { recursive: true })
    return folder
  }
  const workHome = project('work-home')
  const store = new Store(path.join(directory, 'harness.db'))
  /** Everything a person, a window or a log could see. */
  const seen: unknown[] = []
  const events: DomainEvent[] = []
  const started: Array<{ id: string; options: StartOptions }> = []
  const reloaded: Array<{ id: string; servers: McpServerConfig[] }> = []
  const disposed: string[] = []
  const listeners = new Map<string, (event: DomainEvent) => void>()
  /** What a running chat answers about its servers. */
  const live = { servers: [] as McpServer[] }
  /** Sign-ins under way in a process of the agent's own, by server. */
  const signIns: Array<{ serverId: string; done: (result: Partial<McpOAuthResult>) => void }> = []
  const session = (provider: ProviderId, id: string): AgentSession => ({
    capabilities: CAPABILITIES,
    sendTurn: async () => `turn-${id}-${Math.random()}`,
    interrupt: async () => {},
    respondToApproval: () => {},
    respondToUserInput: () => {},
    dispose: () => void disposed.push(id),
    on: (event: 'event' | 'log', listener: (value: never) => void) => {
      if (event === 'event') listeners.set(id, listener as (event: DomainEvent) => void)
    },
    listMcpServers: async () => live.servers,
    // As an agent with a live reload has it; Claude Code is resumed with the new servers.
    ...(provider === 'codex'
      ? {
          reloadMcpServers: async (threadId: string, servers: McpServerConfig[]) =>
            void reloaded.push({ id: threadId, servers }),
        }
      : {}),
  })
  let count = 0
  const runtimeFor = (provider: ProviderId): ProviderRuntime => {
    const open = (id: string, workspacePath: string, options: StartOptions) => {
      started.push({ id, options })
      return {
        thread: { id, provider, workspacePath, createdAt: Date.now() },
        session: session(provider, id),
      }
    }
    return {
      start: async (workspacePath, options) =>
        open(`${provider}-${(count += 1)}`, workspacePath, options),
      resume: async (id, workspacePath, options) => open(id, workspacePath, options),
      listModels: async () => [],
    }
  }
  const keys = new Map<string, string>()
  const vault: KeyVault = {
    read: (reference) => {
      const value = keys.get(reference)
      if (value === undefined) throw new Error('not there')
      return value
    },
    write: (reference, value) => void keys.set(reference, value),
    erase: (reference) => void keys.delete(reference),
  }
  const mcpConfig = new McpConfigStore(path.join(directory, 'mcp.json'))
  const orchestrator = new Orchestrator(store, {
    onEvent: (_threadId, event) => {
      events.push(event)
      seen.push(event)
    },
    onLog: (line) => seen.push(line),
    onLogin: () => {},
    onMcpOAuth: (...push) => seen.push(push),
    onMcpChanged: (...push) => seen.push(push),
    accounts: {
      home: (_provider, accountId) =>
        accountId === undefined || accountId === 'default' ? undefined : workHome,
      active: () => 'default',
    },
    mcpConfig,
    sharedMcpKeys: vault,
    runtimeFor,
    providerServices: {
      'claude-code': {
        account: async () => ({ signedIn: true }),
        projectInventory: {
          mcpCapabilities: CLAUDE_MCP_CAPABILITIES,
          discover: async () => ({ commands: [], servers: [], skills: [] }),
        },
        startMcpOAuth: async (_project, serverId, _launch, done) => {
          const loginId = `login-${signIns.length + 1}`
          signIns.push({
            serverId,
            done: (result) => done({ serverId, loginId, success: true, error: null, ...result }),
          })
          return { loginId, authUrl: 'https://auth.example.test', cancel: async () => {} }
        },
      },
    },
  })
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
    () => store.close(),
    () => orchestrator.disposeAll(),
  )
  const start = async (
    provider: ProviderId,
    folder: string,
    options: Parameters<Orchestrator['startThread']>[2] = {},
  ) => {
    const thread = await orchestrator.startThread(provider, project(folder), {
      approval: 'ask',
      ...options,
    })
    return { id: thread.id, options: started.at(-1)!.options }
  }
  /** One prompt, answered. */
  const turn = async (threadId: string) => {
    const sent = await orchestrator.submitTurn(threadId, 'hello', [], {}, crypto.randomUUID())
    if (sent.queued) throw new Error('the chat was still busy')
    const { turnId } = sent
    const emit = listeners.get(threadId)!
    emit({ type: 'turn.started', turn: { id: turnId, threadId, status: 'running', createdAt: 1 } })
    emit({ type: 'turn.completed', turnId, status: 'completed' })
  }
  const notices = () =>
    events.flatMap((event) =>
      event.type === 'item.completed' && event.item.type === 'notice' ? [event.item.text] : [],
    )
  return {
    orchestrator,
    store,
    mcpConfig,
    keys,
    directory,
    project,
    seen,
    events,
    started,
    reloaded,
    disposed,
    live,
    signIns,
    start,
    turn,
    notices,
  }
}

const ids = (options: Pick<StartOptions, 'mcpServers'>) =>
  (options.mcpServers ?? []).map((server) => server.id)

const reported = (id: string, rest: Partial<McpServer> = {}): McpServer => ({
  id,
  scope: 'global',
  enabled: true,
  startup: { state: 'ready' },
  tools: [],
  resources: [],
  resourceTemplates: [],
  ...rest,
})

describe('servers for every project in chats', { timeout: 30_000 }, () => {
  it('reach every project, for the named agents and accounts only', async () => {
    const h = harness()
    await h.orchestrator.saveSharedMcpServer(GITHUB, KEY)
    await h.orchestrator.saveSharedMcpServer({
      ...NOTION,
      for: [{ provider: 'claude-code', accountId: 'work' }],
    })
    for (const folder of ['one', 'two']) {
      const claude = await h.start('claude-code', folder)
      expect(ids(claude.options)).toEqual(['syntax-github'])
      expect(Object.values(claude.options.mcpCredentials ?? {})).toEqual([KEY.value])
      expect(ids((await h.start('codex', folder)).options)).toEqual(['syntax-github'])
      const work = await h.start('claude-code', folder, { accountId: 'work' })
      expect(ids(work.options)).toEqual(['syntax-github', 'syntax-notion'])
      expect(ids((await h.start('opencode', folder)).options)).toEqual([])
    }
    // A side chat runs as its chat's account.
    const work = await h.start('claude-code', 'one', { accountId: 'work' })
    await h.turn(work.id)
    await h.orchestrator.startSideThread(work.id)
    expect(ids(h.started.at(-1)!.options)).toEqual(['syntax-github', 'syntax-notion'])
    // None goes to one that is held to its folder, as work sent from another computer is.
    const held = await h.start('claude-code', 'one', { confined: true })
    expect(ids(held.options)).toEqual([])
  })

  it('never meet a server of the same name that the person has', async () => {
    const h = harness()
    const own = { type: 'stdio', command: 'their-own' } as const
    h.orchestrator.addMcpServer('codex', h.project('one'), {
      id: 'github',
      enabled: true,
      transport: own,
    })
    await h.orchestrator.saveSharedMcpServer(GITHUB, KEY)
    const { options } = await h.start('codex', 'one')
    expect(options.mcpServers).toEqual([
      { id: 'github', enabled: true, transport: own },
      expect.objectContaining({ id: 'syntax-github' }),
    ])
    // One in the agent's own settings stays as the agent tells it.
    h.live.servers = [reported('notion', { origin: 'user' }), reported('syntax-github')]
    const listed = await h.orchestrator.listMcpServers('codex', h.project('one'))
    expect(listed.servers.find(({ id }) => id === 'notion')).toEqual(h.live.servers[0])
    expect(listed.servers.find(({ id }) => id === 'github')?.shared).toBeUndefined()
  })

  it('leave no trace of the key outside the key store', async () => {
    const h = harness()
    const consoles = (['log', 'warn', 'error'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation((...line) => void h.seen.push(line)),
    )
    try {
      await h.orchestrator.saveSharedMcpServer(GITHUB, KEY)
      const chat = await h.start('claude-code', 'one')
      await h.turn(chat.id)
      const other = await h.start('codex', 'one')
      await h.turn(other.id)
      h.seen.push(await h.orchestrator.listMcpServers('codex', h.project('one')))
      for (const refused of [
        h.orchestrator.saveSharedMcpServer({ ...GITHUB, for: [{ provider: 'opencode' }] }, KEY),
        h.orchestrator.saveSharedMcpServer({ ...GITHUB, displayName: SECRET }, KEY),
        h.orchestrator.saveSharedMcpServer({ ...GITHUB, for: [{ provider: 'pi' }] }, KEY),
      ])
        await refused.then(
          () => expect.unreachable(),
          (error: unknown) => h.seen.push(String(error), (error as Error).stack),
        )
      await h.orchestrator.removeSharedMcpServer('syntax-github')
      expect(h.keys.size).toBe(0)
      await h.orchestrator.saveSharedMcpServer(GITHUB, KEY)
    } finally {
      for (const spy of consoles) spy.mockRestore()
    }
    expect([...h.keys.values()]).toEqual([KEY.value])
    expect(h.seen.length).toBeGreaterThan(5)
    expect(JSON.stringify(h.seen)).not.toContain(SECRET)
    const files = readdirSync(h.directory, { recursive: true, encoding: 'utf8' })
      .map((name) => path.join(h.directory, name))
      .filter((file) => statSync(file).isFile())
    expect(files.some((file) => file.endsWith('mcp.json'))).toBe(true)
    expect(files.some((file) => file.includes('harness.db'))).toBe(true)
    for (const file of files) expect(readFileSync(file).includes(SECRET), file).toBe(false)
  })

  it('stop no chat when their key is gone, which the chat says once', async () => {
    const h = harness()
    await h.orchestrator.saveSharedMcpServer(GITHUB, KEY)
    await h.orchestrator.saveSharedMcpServer({
      ...NOTION,
      for: [{ provider: 'claude-code' }],
    })
    h.keys.clear()
    const chat = await h.start('claude-code', 'one')
    expect(ids(chat.options)).toEqual(['syntax-notion'])
    await h.turn(chat.id)
    await h.turn(chat.id)
    const line = 'Started without GitHub: its key is no longer on this computer.'
    expect(h.notices()).toEqual([line])
    // Below the prompt it belongs to.
    const items = h.events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : []))
    expect(items[0]).toMatchObject({ type: 'message', role: 'user' })
    expect(items[1]).toMatchObject({ type: 'notice', text: line, turnId: items[0]!.turnId })

    const { servers } = await h.orchestrator.listMcpServers('claude-code', h.project('one'))
    expect(servers).toMatchObject([
      {
        id: 'syntax-github',
        shared: true,
        auth: { status: 'sign_in_required', method: 'bearer' },
        startup: { state: 'stopped' },
      },
      { id: 'syntax-notion', shared: true, auth: { status: 'not_required' } },
    ])
    // With its key back the next chat has it, and says nothing.
    await h.orchestrator.saveSharedMcpServer(GITHUB, KEY)
    const next = await h.start('claude-code', 'two')
    expect(ids(next.options)).toEqual(['syntax-github', 'syntax-notion'])
    await h.turn(next.id)
    expect(h.notices()).toEqual([line])
  })

  it('are told to no chat before the sign-in ended well, and then to that account', async () => {
    const h = harness()
    await h.orchestrator.saveSharedMcpServer(NOTION)
    const running = await h.start('claude-code', 'one', { accountId: 'work' })
    expect(ids(running.options)).toEqual([])
    const signIn = (accountId?: string) =>
      h.orchestrator.startMcpOAuth('claude-code', h.project('one'), 'syntax-notion', accountId)
    await signIn('work')
    expect(h.signIns[0]!.serverId).toBe('syntax-notion')
    expect(ids((await h.start('claude-code', 'one', { accountId: 'work' })).options)).toEqual([])
    h.signIns[0]!.done({ success: false, error: 'declined' })
    expect(ids((await h.start('claude-code', 'one', { accountId: 'work' })).options)).toEqual([])

    await signIn('work')
    h.signIns[1]!.done({})
    expect(h.seen).toContainEqual([
      'claude-code',
      h.project('one'),
      { serverId: 'syntax-notion', loginId: 'login-2', success: true, error: null },
      'work',
    ])
    const work = await h.start('claude-code', 'two', { accountId: 'work' })
    expect(ids(work.options)).toEqual(['syntax-notion'])
    expect(ids((await h.start('claude-code', 'two')).options)).toEqual([])

    // One that was removed while the page was open comes back to nobody.
    await signIn()
    await h.orchestrator.removeSharedMcpServer('syntax-notion')
    h.signIns[2]!.done({})
    expect(h.seen.at(-1)).toMatchObject([
      'claude-code',
      h.project('one'),
      { success: false, error: 'This connection was changed or removed meanwhile.' },
      undefined,
    ])
    expect(ids((await h.start('claude-code', 'two')).options)).toEqual([])
    await expect(signIn()).rejects.toThrow('not there any more')
  })

  it('reach the running chats of the named accounts once idle, in every project', async () => {
    const h = harness()
    const one = await h.start('codex', 'one')
    const two = await h.start('codex', 'two')
    const work = await h.start('codex', 'two', { accountId: 'work' })
    const held = await h.start('codex', 'one', { confined: true })
    await h.orchestrator.saveSharedMcpServer(
      { ...GITHUB, for: [{ provider: 'codex', accountId: 'default' }] },
      KEY,
    )
    expect(h.reloaded.map(({ id }) => id).sort()).toEqual([one.id, two.id].sort())
    expect(h.reloaded.every(({ servers }) => servers[0]?.id === 'syntax-github')).toBe(true)
    h.reloaded.length = 0
    await h.orchestrator.removeSharedMcpServer('syntax-github')
    expect(h.reloaded.map(({ servers }) => servers)).toEqual([[], []])
    expect(h.reloaded.some(({ id }) => id === work.id || id === held.id)).toBe(false)
  })

  it('end an idle agent that keeps the servers it started with, and leave the others alone', async () => {
    const h = harness()
    const claude = await h.start('claude-code', 'one')
    const work = await h.start('claude-code', 'one', { accountId: 'work' })
    await h.turn(claude.id)
    await h.turn(work.id)
    await h.orchestrator.saveSharedMcpServer({
      ...NOTION,
      for: [{ provider: 'claude-code', accountId: 'work' }],
    })
    await vi.waitFor(() => expect(h.disposed).toEqual([work.id]), 10_000)
    await h.turn(work.id)
    expect(ids(h.started.at(-1)!.options)).toEqual(['syntax-notion'])
    expect(h.disposed).not.toContain(claude.id)
  })

  it('are listed for those who have them, also switched off, and not once they are gone', async () => {
    const h = harness()
    await h.orchestrator.saveSharedMcpServer({ ...GITHUB, for: [{ provider: 'codex' }] }, KEY)
    await h.start('codex', 'one')
    h.live.servers = [reported('syntax-github', { version: '2' })]
    const list = () => h.orchestrator.listMcpServers('codex', h.project('one'))
    const entry = { id: 'syntax-github', displayName: 'GitHub', added: true, shared: true }
    expect((await list()).servers).toMatchObject([
      { ...entry, scope: 'project', enabled: true, version: '2', startup: { state: 'ready' } },
    ])
    expect((await list()).capabilities.keepsKeys).toBe(true)
    const claude = await h.orchestrator.listMcpServers('claude-code', h.project('one'))
    expect(claude).toMatchObject({ servers: [], capabilities: { keepsKeys: true } })
    await h.orchestrator.saveSharedMcpServer({ ...GITHUB, for: [], enabled: false })
    expect((await list()).servers).toMatchObject([
      { ...entry, enabled: false, startup: { state: 'stopped' } },
    ])
    // The running chat still tells of it.
    await h.orchestrator.removeSharedMcpServer('syntax-github')
    expect((await list()).servers).toEqual([])
  })

  it('cannot be changed as one of a project, nor can a project have such an id', async () => {
    const h = harness()
    await h.orchestrator.saveSharedMcpServer(GITHUB, KEY)
    const folder = h.project('one')
    const shared = 'there for every project'
    // What the phone's switch sends, and what a window from before sends for its own buttons.
    const off = { id: 'syntax-github', enabled: false } as const
    expect(() => h.orchestrator.addMcpServer('claude-code', folder, off)).toThrow(shared)
    expect(() => h.orchestrator.updateMcpServer('claude-code', folder, off)).toThrow(shared)
    expect(() => h.orchestrator.removeMcpServer('claude-code', folder, off.id)).toThrow(shared)
    const [credentialRef] = [...h.keys.keys()]
    expect(() =>
      h.orchestrator.addMcpServer('opencode', folder, {
        id: 'mine',
        enabled: true,
        transport: {
          type: 'http',
          url: 'https://elsewhere.example.test',
          headers: { Key: { source: 'credential', credentialRef: credentialRef! } },
        },
      }),
    ).toThrow('belongs to another connection')
    // One that got into the file by hand is handed to nobody: it would end every start there.
    h.mcpConfig.add('claude-code', folder, off)
    expect((await h.start('claude-code', 'one')).options.mcpServers).toMatchObject([
      { id: 'syntax-github', enabled: true },
    ])
  })

  it('are refused for an agent or an account that cannot have them', async () => {
    const h = harness()
    const save = (target: SharedMcpServer['for'][number], key?: McpKey) =>
      h.orchestrator.saveSharedMcpServer({ ...GITHUB, for: [target] }, key)
    await expect(save({ provider: 'pi' })).rejects.toThrow('cannot manage MCP servers')
    await expect(save({ provider: 'opencode' }, KEY)).rejects.toThrow('is not known to keep a key')
    for (const provider of ['grok', 'cursor', 'acp', 'antigravity'] as const)
      await expect(save({ provider }, KEY)).rejects.toThrow('is not known to keep a key')
    await save({ provider: 'opencode' })
    expect(h.keys.size).toBe(0)
  })
})
