import type { AgentMcpAction, AgentMcpState, HostMessage } from '@yolren/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { McpCapabilities, McpServer } from '../core/dev-mcp'
import type { RosterStore, Source } from '../core/types'
import { LEASE_MS } from './agents'
import { createMcpService, serverOf, splitCommand } from './service'

const ALL: McpCapabilities = {
  inventory: true,
  add: true,
  update: true,
  remove: true,
  reload: true,
  startOAuth: true,
  cancelOAuth: true,
  hideInherited: true,
  signOut: true,
  reconnect: true,
  removeInherited: true,
}

const base = { tools: [], resources: [], resourceTemplates: [] }
const OURS: McpServer = {
  ...base,
  id: 'docs',
  scope: 'project',
  enabled: true,
  transport: { type: 'http', url: 'https://docs.example.com/mcp?token=secret' },
  auth: { status: 'not_required' },
  startup: { state: 'ready' },
  tools: [{ name: 'search', description: 'Searches the docs', inputSchema: {} }],
}
const LINEAR: McpServer = {
  ...base,
  id: 'linear',
  scope: 'global',
  enabled: true,
  transport: { type: 'http', url: 'https://mcp.linear.app/mcp' },
  auth: { status: 'sign_in_required', method: 'oauth' },
  startup: { state: 'stopped' },
}
const FILES: McpServer = {
  ...base,
  id: 'files',
  scope: 'global',
  enabled: true,
  transport: { type: 'stdio', command: 'C:\\tools\\files-mcp.exe', args: ['--root', 'D:\\'] },
  auth: { status: 'unsupported' },
  startup: { state: 'failed', message: 'It exited with code 1' },
}

function source(id: string, name: string, installed: boolean | null = true): Source {
  return {
    id,
    ref: { provider: id as Source['ref']['provider'] },
    name,
    installed,
    auth: 'authenticated',
    capabilities: undefined,
    models: [],
    modelsState: 'ready',
  }
}

function roster(sources: Source[], active: Record<string, string> = {}) {
  const listeners = new Set<() => void>()
  let all = sources
  const store: RosterStore & { set(next: Source[]): void } = {
    known: true,
    sources: () => all,
    source: (id) => all.find((one) => one.id === id),
    defaults: () => undefined,
    activeAccount: (provider) => active[provider],
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    set(next) {
      all = next
      for (const listener of listeners) listener()
    },
  }
  return store
}

const AGENTS = [
  source('codex', 'Codex'),
  source('claude-code', 'Claude Code'),
  source('pi', 'Pi', false),
]

function setup(
  resolver: TestRequestResolver,
  sources = AGENTS,
  active: Record<string, string> = {},
) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: AgentMcpState[] = []
  const done: Extract<HostMessage, { type: 'agentMcp.done' }>[] = []
  const agents = roster(sources, active)
  const signIns: [server: string, failed: boolean][] = []
  const mcp = createMcpService({
    connection,
    roster: agents,
    onSignIn: ({ server, failed }) => signIns.push([server, failed]),
    emit: (message: HostMessage) => {
      if (message.type === 'agentMcp.state') said.push(message.mcp)
      if (message.type === 'agentMcp.done') done.push(message)
    },
  })
  connection.connect()
  return {
    transport,
    mcp,
    said,
    done,
    signIns,
    agents,
    last: () => said.at(-1)!,
    calls: () => transport.requests.map((request) => request.method),
    params: (method: string) =>
      transport.requests.filter((request) => request.method === method).map((one) => one.params),
  }
}

const byId = <T extends { id: string }>(answers: T[]) =>
  [...answers].sort((a, b) => a.id.localeCompare(b.id))

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

const list = (servers: McpServer[], capabilities = ALL, loading?: boolean) => ({
  capabilities,
  servers,
  ...(loading ? { loading } : {}),
})

afterEach(() => {
  vi.useRealTimers()
})

describe('splitCommand', () => {
  it('parts words at spaces, keeps quoted ones whole and leaves backslashes alone', () => {
    expect(splitCommand(' npx -y  @scope/server "C:\\My Files" \'a b\' ')).toEqual([
      'npx',
      '-y',
      '@scope/server',
      'C:\\My Files',
      'a b',
    ])
    expect(splitCommand('tool ""')).toEqual(['tool', ''])
    expect(splitCommand('   ')).toEqual([])
  })
})

describe('serverOf', () => {
  it('cuts what a server calls to its host and what it runs to its command name', () => {
    expect(serverOf(OURS, ALL)).toMatchObject({
      name: 'docs',
      from: 'tastecode',
      on: true,
      state: 'ready',
      kind: 'http',
      detail: 'docs.example.com',
      tools: [{ name: 'search', description: 'Searches the docs' }],
      can: { remove: true, reconnect: true },
    })
    expect(JSON.stringify(serverOf(OURS, ALL))).not.toContain('secret')
    expect(serverOf(FILES, ALL)).toMatchObject({
      from: 'agent',
      state: 'failed',
      error: 'files-mcp.exe ended before it answered. It said: It exited with code 1',
      kind: 'stdio',
      detail: 'files-mcp.exe',
    })
  })

  it('offers what the agent can do with each server', () => {
    expect(serverOf(LINEAR, ALL).can).toEqual({ signIn: true, remove: true, turnOff: true })
    expect(serverOf(LINEAR, ALL).auth).toBe('needed')
    const signedIn = { ...LINEAR, auth: { status: 'authenticated', method: 'oauth' } } as McpServer
    expect(serverOf(signedIn, ALL).can).toEqual({
      signIn: true,
      signOut: true,
      reconnect: true,
      remove: true,
      turnOff: true,
    })
    // An organization's server: not removable, still turned off here.
    expect(serverOf({ ...FILES, removable: false }, ALL).can).toEqual({
      reconnect: true,
      turnOff: true,
    })
    // A hidden one is TasteCode's override for this project: it can come back.
    expect(serverOf({ ...FILES, scope: 'project', enabled: false }, ALL)).toMatchObject({
      on: false,
      state: 'stopped',
      can: { turnOn: true },
    })
  })

  it('says where the agent loads one of its own from, when it says', () => {
    expect(serverOf({ ...LINEAR, origin: 'project' }, ALL).origin).toBe('project')
    expect(serverOf(LINEAR, ALL)).not.toHaveProperty('origin')
    // TasteCode's own are the project's in TasteCode, wherever the agent would load them from.
    expect(serverOf({ ...OURS, origin: 'user' }, ALL)).not.toHaveProperty('origin')
  })

  // One of the agent's own, turned off here, read "Added here".
  it('keeps one of the agent’s own turned off here as the agent’s', () => {
    const off = { ...FILES, scope: 'project', enabled: false, origin: 'user' } as McpServer
    expect(serverOf(off, ALL)).toMatchObject({
      from: 'agent',
      origin: 'user',
      on: false,
      can: { turnOn: true },
    })
    // One added here and turned off stays TasteCode's.
    expect(serverOf({ ...OURS, enabled: false }, ALL).from).toBe('tastecode')
  })

  it('says where to sign in when the agent can’t start it here', () => {
    const caps = { ...ALL, startOAuth: false }
    expect(serverOf(LINEAR, caps)).toMatchObject({ signInElsewhere: true, auth: 'needed' })
    expect(serverOf(LINEAR, caps).can.signIn).toBeUndefined()
    // A claude.ai connector: signed in where it lives.
    expect(serverOf({ ...LINEAR, oauth: false }, ALL).signInElsewhere).toBe(true)
  })

  it('offers nothing for an agent that declares nothing', () => {
    const none: McpCapabilities = {
      inventory: false,
      add: false,
      update: false,
      remove: false,
      reload: false,
      startOAuth: false,
      cancelOAuth: false,
    }
    expect(serverOf(LINEAR, none).can).toEqual({})
  })
})

describe('the mcp half of the engine', () => {
  it('answers a watch with the installed agents and the first one’s servers, TasteCode’s first', async () => {
    const t = setup((method) => {
      if (method === 'mcp.list') return list([LINEAR, OURS, FILES])
      throw new Error(`unexpected ${method}`)
    })
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\work\\app' })
    await settle()
    expect(t.said[0]).toMatchObject({ agent: 'codex', known: false, loading: true })
    expect(t.last()).toMatchObject({
      agents: [
        { id: 'codex', name: 'Codex' },
        { id: 'claude-code', name: 'Claude Code' },
      ],
      agentsKnown: true,
      agent: 'codex',
      cwd: 'D:\\work\\app',
      known: true,
      loading: false,
      listed: true,
      can: { add: true, turnOffByName: true, cancelSignIn: true },
    })
    expect(t.last().servers.map((one) => one.id)).toEqual(['docs', 'linear', 'files'])
    expect(t.params('mcp.list')).toEqual([{ provider: 'codex', projectPath: 'D:\\work\\app' }])
  })

  it('reads nothing without a folder, and the agent asked for when it’s there', async () => {
    const t = setup(() => list([OURS]))
    t.mcp.handle({ type: 'agentMcp.watch', cwd: '' })
    await settle()
    expect(t.last()).toMatchObject({ agent: 'codex', known: false, loading: false })
    expect(t.calls()).toEqual([])
    t.mcp.handle({ type: 'agentMcp.watch', agent: 'claude-code', cwd: 'D:\\app' })
    await settle()
    expect(t.last()).toMatchObject({ agent: 'claude-code', known: true })
    expect(t.params('mcp.list')).toEqual([{ provider: 'claude-code', projectPath: 'D:\\app' }])
  })

  it('never lets a slow answer for another agent land on the one shown', async () => {
    let answer: (value: unknown) => void = () => {}
    const t = setup((_method, params) => {
      if ((params as { provider: string }).provider === 'codex')
        return new Promise((resolve) => (answer = resolve))
      return list([FILES])
    })
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    t.mcp.handle({ type: 'agentMcp.watch', agent: 'claude-code', cwd: 'D:\\app' })
    await settle()
    answer(list([OURS]))
    await settle()
    expect(t.last()).toMatchObject({ agent: 'claude-code', known: true })
    expect(t.last().servers.map((one) => one.id)).toEqual(['files'])
  })

  it('shows the last list at once on the way back and reads it again behind it', async () => {
    let servers = [OURS]
    const t = setup(() => list(servers))
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    t.mcp.handle({ type: 'agentMcp.watch', agent: 'claude-code', cwd: 'D:\\app' })
    await settle()
    servers = [OURS, LINEAR]
    t.mcp.handle({ type: 'agentMcp.watch', agent: 'codex', cwd: 'D:\\app' })
    await Promise.resolve()
    await Promise.resolve()
    expect(t.said.at(-1)).toMatchObject({ agent: 'codex', known: true, loading: true })
    expect(t.said.at(-1)!.servers).toHaveLength(1)
    await settle()
    expect(t.last().servers).toHaveLength(2)
  })

  it('keeps the list and says why when a read fails, and clears it on the next', async () => {
    let fail = false
    const t = setup(() => {
      if (fail) throw new Error('Codex didn’t start')
      return list([OURS])
    })
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    fail = true
    t.mcp.handle({ type: 'agentMcp.refresh' })
    await settle()
    expect(t.last()).toMatchObject({ known: true, error: 'Codex didn’t start' })
    expect(t.last().servers).toHaveLength(1)
    fail = false
    t.mcp.handle({ type: 'agentMcp.refresh' })
    await settle()
    expect(t.last().error).toBeUndefined()
  })

  it('says the agent is still collecting its servers', async () => {
    const t = setup(() => list([], ALL, true))
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    expect(t.last()).toMatchObject({ known: true, checking: true, servers: [] })
  })

  it('reads again on a push for the list shown, after a reconnect and when agents change', async () => {
    const t = setup(() => list([OURS]))
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    t.transport.emit('mcp.changed', { provider: 'claude-code', projectPath: 'D:\\app' })
    t.transport.emit('mcp.changed', { provider: 'codex', projectPath: 'D:\\other' })
    await settle()
    expect(t.calls()).toEqual(['mcp.list'])
    t.transport.emit('mcp.changed', { provider: 'codex', projectPath: 'D:\\app' })
    await settle()
    expect(t.calls()).toEqual(['mcp.list', 'mcp.list'])
    t.transport.emitState('reconnecting')
    t.transport.emitState('open')
    await settle()
    expect(t.calls().filter((one) => one === 'mcp.list')).toHaveLength(3)
    // Codex goes: the first agent left is shown.
    t.agents.set([source('claude-code', 'Claude Code')])
    await settle()
    expect(t.last().agent).toBe('claude-code')
  })

  it('adds a server by address or command line, reloads it into running chats and reads again', async () => {
    const t = setup((method) => (method === 'mcp.list' ? list([OURS]) : {}))
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    t.mcp.handle({
      type: 'agentMcp.add',
      id: 'a1',
      agent: 'codex',
      cwd: 'D:\\app',
      name: ' github ',
      kind: 'http',
      target: ' https://api.example.com/mcp ',
    })
    await settle()
    expect(t.params('mcp.add')).toEqual([
      {
        provider: 'codex',
        projectPath: 'D:\\app',
        server: {
          id: 'github',
          enabled: true,
          transport: { type: 'http', url: 'https://api.example.com/mcp' },
        },
      },
    ])
    expect(t.params('mcp.reload')).toEqual([{ provider: 'codex', projectPath: 'D:\\app' }])
    expect(t.done).toEqual([{ type: 'agentMcp.done', id: 'a1', ok: true, applies: 'running' }])
    expect(t.calls().at(-1)).toBe('mcp.list')
    t.mcp.handle({
      type: 'agentMcp.add',
      id: 'a2',
      agent: 'codex',
      cwd: 'D:\\app',
      name: 'files',
      kind: 'stdio',
      target: 'npx -y "@scope/files server"',
    })
    await settle()
    expect((t.params('mcp.add')[1] as { server: unknown }).server).toEqual({
      id: 'files',
      enabled: true,
      transport: { type: 'stdio', command: 'npx', args: ['-y', '@scope/files server'] },
    })
  })

  it('says new chats get a change the agent can’t reload, and why an add failed', async () => {
    const t = setup((method, params) => {
      if (method === 'mcp.list') return list([], { ...ALL, reload: false })
      if (method === 'mcp.add' && (params as { server: { id: string } }).server.id === 'tastecode')
        throw new Error('"tastecode" is reserved')
      return {}
    })
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    const add = (id: string, name: string) =>
      t.mcp.handle({
        type: 'agentMcp.add',
        id,
        agent: 'codex',
        cwd: 'D:\\app',
        name,
        kind: 'http',
        target: 'https://x.example.com/mcp',
      })
    add('a1', 'docs')
    add('a2', 'tastecode')
    await settle()
    expect(t.calls()).not.toContain('mcp.reload')
    // Each answers when it's done, not in the order asked: a refusal comes back sooner.
    expect(byId(t.done)).toEqual([
      { type: 'agentMcp.done', id: 'a1', ok: true, applies: 'new' },
      { type: 'agentMcp.done', id: 'a2', ok: false, error: '"tastecode" is reserved' },
    ])
  })

  // One added here could only be removed, and then had to be written out again.
  it('turns one added here off and on again with what it runs', async () => {
    const added = { ...OURS, added: true }
    const t = setup((method) => (method === 'mcp.list' ? list([added]) : {}))
    // From the chat box, without its list shown in Settings.
    for (const action of ['turnOff', 'turnOn'] as const) {
      t.mcp.handle({
        type: 'agentMcp.do',
        id: action,
        agent: 'codex',
        cwd: 'D:\\app',
        server: 'docs',
        action,
      })
      await settle()
    }
    const place = { provider: 'codex', projectPath: 'D:\\app' }
    expect(t.params('mcp.update')).toEqual([
      { ...place, server: { id: 'docs', enabled: false, transport: OURS.transport } },
      { ...place, server: { id: 'docs', enabled: true, transport: OURS.transport } },
    ])
    expect(t.calls()).not.toContain('mcp.remove')
    expect(t.done.every((one) => one.ok)).toBe(true)
    expect(serverOf(added, ALL).can).toMatchObject({ turnOff: true, remove: true })
    expect(serverOf({ ...added, enabled: false }, ALL).can).toEqual({ turnOn: true, remove: true })
    expect(serverOf(OURS, ALL).can).not.toHaveProperty('turnOff')
  })

  it('adds one with a name of several words, and an address without its beginning', async () => {
    const t = setup((method) => (method === 'mcp.list' ? list([]) : {}))
    t.mcp.handle({
      type: 'agentMcp.add',
      id: 'a',
      agent: 'codex',
      cwd: 'D:\\app',
      name: 'Google Drive',
      kind: 'stdio',
      target: 'mcp.example.com/mcp',
    })
    await settle()
    expect(t.params('mcp.add')).toMatchObject([
      {
        server: {
          id: 'google-drive',
          displayName: 'Google Drive',
          enabled: true,
          transport: { type: 'http', url: 'https://mcp.example.com/mcp' },
        },
      },
    ])
  })

  it('turns one of the agent’s own off here and on again, and removes either kind', async () => {
    const t = setup((method) => (method === 'mcp.list' ? list([OURS, FILES]) : {}))
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    const act = (id: string, server: string, action: 'turnOff' | 'turnOn' | 'remove') =>
      t.mcp.handle({ type: 'agentMcp.do', id, agent: 'codex', cwd: 'D:\\app', server, action })
    act('o', 'files', 'turnOff')
    await settle()
    act('n', 'files', 'turnOn')
    await settle()
    act('r1', 'docs', 'remove')
    await settle()
    act('r2', 'files', 'remove')
    await settle()
    const place = { provider: 'codex', projectPath: 'D:\\app' }
    expect(t.params('mcp.add')).toEqual([{ ...place, server: { id: 'files', enabled: false } }])
    expect(t.params('mcp.remove')).toEqual([
      { ...place, serverId: 'files' },
      { ...place, serverId: 'docs' },
    ])
    expect(t.params('mcp.removeInherited')).toEqual([{ ...place, serverId: 'files' }])
    // Three changes to TasteCode's list reload; the agent's own settings apply themselves.
    expect(t.params('mcp.reload')).toHaveLength(3)
    expect(t.done.map((one) => [one.id, one.ok, one.applies])).toEqual([
      ['o', true, 'running'],
      ['n', true, 'running'],
      ['r1', true, 'running'],
      ['r2', true, 'running'],
    ])
  })

  it('lists and changes the servers of the account new chats start on, or of the one asked for', async () => {
    const t = setup(
      (method) => {
        if (method === 'mcp.list') return list([OURS, LINEAR])
        if (method === 'mcp.startOAuth')
          return { loginId: 'login-1', authUrl: 'https://mcp.linear.app/authorize' }
        return {}
      },
      AGENTS,
      { codex: 'work' },
    )
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    expect(t.params('mcp.list')).toEqual([
      { provider: 'codex', projectPath: 'D:\\app', accountId: 'work' },
    ])
    expect(t.last().account).toBe('work')
    const act = (action: AgentMcpAction) =>
      t.mcp.handle({
        type: 'agentMcp.do',
        id: action,
        agent: 'codex',
        cwd: 'D:\\app',
        server: 'linear',
        action,
      })
    for (const action of ['signOut', 'reconnect', 'remove', 'signIn', 'turnOff'] as const)
      act(action)
    await settle()
    const own = { provider: 'codex', projectPath: 'D:\\app', serverId: 'linear', accountId: 'work' }
    expect(t.params('mcp.signOut')).toEqual([own])
    expect(t.params('mcp.reconnect')).toEqual([own])
    expect(t.params('mcp.removeInherited')).toEqual([own])
    expect(t.params('mcp.startOAuth')).toEqual([own])
    // TasteCode's own list is the project's, which chats on every account load.
    expect(t.params('mcp.add')).toEqual([
      { provider: 'codex', projectPath: 'D:\\app', server: { id: 'linear', enabled: false } },
    ])

    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app', account: 'default' })
    await settle()
    expect(t.params('mcp.list').at(-1)).toEqual({ provider: 'codex', projectPath: 'D:\\app' })
    expect(t.last()).not.toHaveProperty('account')
  })

  it('reads again on a push for the account shown or for every account, not for another', async () => {
    const t = setup(() => list([LINEAR]), AGENTS, { codex: 'work' })
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    const at = { provider: 'codex' as const, projectPath: 'D:\\app' }
    t.transport.emit('mcp.changed', { ...at, accountId: 'other' })
    await settle()
    expect(t.params('mcp.list')).toHaveLength(1)
    t.transport.emit('mcp.changed', { ...at, accountId: 'work' })
    await settle()
    expect(t.params('mcp.list')).toHaveLength(2)
    t.transport.emit('mcp.changed', at)
    await settle()
    expect(t.params('mcp.list')).toHaveLength(3)
    // Someone else's sign-in on the default account is not this list's.
    const end = { ...at, serverId: 'linear', loginId: 'x', success: true, error: null }
    t.transport.emit('mcp.oauth', end)
    await settle()
    expect(t.params('mcp.list')).toHaveLength(3)
    t.transport.emit('mcp.oauth', { ...end, accountId: 'work' })
    await settle()
    expect(t.params('mcp.list')).toHaveLength(4)
  })

  it('signs out and reconnects, and says why not', async () => {
    const t = setup((method) => {
      if (method === 'mcp.list') return list([LINEAR])
      if (method === 'mcp.reconnect') throw new Error('linear isn’t running')
      return {}
    })
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    t.mcp.handle({
      type: 'agentMcp.do',
      id: 's',
      agent: 'codex',
      cwd: 'D:\\app',
      server: 'linear',
      action: 'signOut',
    })
    t.mcp.handle({
      type: 'agentMcp.do',
      id: 'c',
      agent: 'codex',
      cwd: 'D:\\app',
      server: 'linear',
      action: 'reconnect',
    })
    await settle()
    expect(byId(t.done)).toEqual([
      { type: 'agentMcp.done', id: 'c', ok: false, error: 'linear isn’t running' },
      { type: 'agentMcp.done', id: 's', ok: true },
    ])
    expect(t.calls()).not.toContain('mcp.reload')
  })

  it('signs in: the page to open, waiting, then the list read again when it finished', async () => {
    const t = setup((method) => {
      if (method === 'mcp.list') return list([LINEAR])
      if (method === 'mcp.startOAuth')
        return { loginId: 'login-1', authUrl: 'https://mcp.linear.app/authorize?x=1' }
      return {}
    })
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    t.mcp.handle({
      type: 'agentMcp.do',
      id: 'i',
      agent: 'codex',
      cwd: 'D:\\app',
      server: 'linear',
      action: 'signIn',
    })
    await settle()
    expect(t.done).toEqual([
      { type: 'agentMcp.done', id: 'i', ok: true, url: 'https://mcp.linear.app/authorize?x=1' },
    ])
    expect(t.last().signIn).toEqual({ server: 'linear', state: 'waiting' })
    // A second one waits for the first.
    t.mcp.handle({
      type: 'agentMcp.do',
      id: 'j',
      agent: 'codex',
      cwd: 'D:\\app',
      server: 'linear',
      action: 'signIn',
    })
    await settle()
    expect(t.done.at(-1)).toMatchObject({ id: 'j', ok: false })
    expect(t.params('mcp.startOAuth')).toHaveLength(1)
    const reads = t.calls().filter((one) => one === 'mcp.list').length
    t.transport.emit('mcp.oauth', {
      provider: 'codex',
      projectPath: 'D:\\app',
      serverId: 'linear',
      loginId: 'login-1',
      success: true,
      error: null,
    })
    await settle()
    expect(t.last().signIn).toEqual({ server: 'linear', state: 'done' })
    expect(t.calls().filter((one) => one === 'mcp.list')).toHaveLength(reads + 1)
  })

  it('settles a sign-in whose end came before the answer that started it', async () => {
    let answer: (value: unknown) => void = () => {}
    const t = setup((method) => {
      if (method === 'mcp.list') return list([LINEAR])
      if (method === 'mcp.startOAuth') return new Promise((resolve) => (answer = resolve))
      return {}
    })
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    t.mcp.handle({
      type: 'agentMcp.do',
      id: 'i',
      agent: 'codex',
      cwd: 'D:\\app',
      server: 'linear',
      action: 'signIn',
    })
    await settle()
    t.transport.emit('mcp.oauth', {
      provider: 'codex',
      projectPath: 'D:\\app',
      serverId: 'linear',
      loginId: 'login-9',
      success: false,
      error: 'The page was closed',
    })
    await settle()
    expect(t.last().signIn).toEqual({ server: 'linear', state: 'waiting' })
    answer({ loginId: 'login-9', authUrl: 'https://mcp.linear.app/authorize' })
    await settle()
    // Already over: no page to open.
    expect(t.done).toEqual([{ type: 'agentMcp.done', id: 'i', ok: true }])
    // The chat box, which lists it too, hears that it began and that it failed.
    expect(t.signIns).toEqual([
      ['linear', false],
      ['linear', true],
    ])
    expect(t.last().signIn).toEqual({
      server: 'linear',
      state: 'failed',
      error: 'The page was closed',
    })
  })

  it('cancels a sign-in under way with its login', async () => {
    const t = setup((method) => {
      if (method === 'mcp.list') return list([LINEAR])
      if (method === 'mcp.startOAuth') return { loginId: 'login-2', authUrl: 'https://a.example/x' }
      return {}
    })
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    t.mcp.handle({
      type: 'agentMcp.do',
      id: 'i',
      agent: 'codex',
      cwd: 'D:\\app',
      server: 'linear',
      action: 'signIn',
    })
    await settle()
    t.mcp.handle({
      type: 'agentMcp.do',
      id: 'c',
      agent: 'codex',
      cwd: 'D:\\app',
      server: 'linear',
      action: 'cancelSignIn',
    })
    await settle()
    expect(t.params('mcp.cancelOAuth')).toEqual([
      { provider: 'codex', projectPath: 'D:\\app', serverId: 'linear', loginId: 'login-2' },
    ])
    expect(t.last().signIn).toBeUndefined()
    expect(t.done.at(-1)).toEqual({ type: 'agentMcp.done', id: 'c', ok: true })
    // The agent may have dropped the sign-in it had: the list says what is left.
    expect(t.params('mcp.list')).toHaveLength(2)
  })

  it('cancels a sign-in that gets its login only after the Cancel', async () => {
    let answer = (_login: unknown) => {}
    const t = setup((method) => {
      if (method === 'mcp.list') return list([LINEAR])
      if (method === 'mcp.startOAuth') return new Promise((resolve) => (answer = resolve))
      return {}
    })
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    const act = (id: string, action: 'signIn' | 'cancelSignIn') =>
      t.mcp.handle({
        type: 'agentMcp.do',
        id,
        agent: 'codex',
        cwd: 'D:\\app',
        server: 'linear',
        action,
      })
    act('i', 'signIn')
    await settle()
    act('c', 'cancelSignIn')
    await settle()
    expect(t.params('mcp.cancelOAuth')).toEqual([])
    answer({ loginId: 'login-3', authUrl: 'https://a.example/x' })
    await settle()
    expect(t.params('mcp.cancelOAuth')).toMatchObject([{ loginId: 'login-3' }])
    // Its page is not opened any more.
    expect(t.done.at(-1)).toEqual({ type: 'agentMcp.done', id: 'i', ok: true })
  })

  it('refuses an action for an agent there isn’t', async () => {
    const t = setup(() => list([]))
    t.mcp.handle({
      type: 'agentMcp.do',
      id: 'x',
      agent: 'nobody',
      cwd: 'D:\\app',
      server: 'a',
      action: 'remove',
    })
    await settle()
    expect(t.done).toEqual([
      { type: 'agentMcp.done', id: 'x', ok: false, error: 'There’s no such agent here.' },
    ])
    expect(t.calls()).toEqual([])
  })

  it('keeps the server watching while the list is shown, and lets go after', async () => {
    vi.useFakeTimers()
    const t = setup((method) => (method === 'mcp.list' ? list([]) : { expiresInMs: 60_000 }))
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    await vi.advanceTimersByTimeAsync(LEASE_MS)
    expect(t.params('providers.watch')).toEqual([
      { provider: 'codex', projectPath: 'D:\\app', targets: ['mcp'] },
    ])
    t.mcp.handle({ type: 'agentMcp.unwatch' })
    await vi.advanceTimersByTimeAsync(LEASE_MS * 2)
    expect(t.params('providers.watch')).toHaveLength(1)
  })

  it('says nothing after an unwatch', async () => {
    const t = setup(() => list([OURS]))
    t.mcp.handle({ type: 'agentMcp.watch', cwd: 'D:\\app' })
    await settle()
    const count = t.said.length
    t.mcp.handle({ type: 'agentMcp.unwatch' })
    t.transport.emit('mcp.changed', { provider: 'codex', projectPath: 'D:\\app' })
    await settle()
    expect(t.said).toHaveLength(count)
  })
})
