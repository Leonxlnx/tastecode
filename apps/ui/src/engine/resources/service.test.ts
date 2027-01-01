import type { HostMessage, ResourceList } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
// The classic client's fake transport: it checks every request and answer against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { ProjectsStore, RosterStore, ServerProject } from '../core/types'
import { createResourcesService, serverItem, skillItem } from './service'

const CWD = 'E:/work/shop'

const SKILLS = {
  capabilities: { inventory: true, configure: true, install: true },
  errors: [],
  skills: [
    {
      id: 'skill-1',
      name: 'frontend-design',
      displayName: 'Frontend design',
      description: 'Pages that look made, not generated. ',
      source: { type: 'folder' as const, path: 'C:/skills/frontend-design' },
      scope: 'user' as const,
      enabled: true,
      dependencyErrors: [],
    },
    {
      id: 'skill-2',
      name: '$release',
      description: 'Cut a release',
      source: { type: 'provider' as const },
      scope: 'project' as const,
      enabled: false,
      dependencyErrors: [],
    },
    {
      id: 'skill-3',
      name: 'sound',
      description: 'Sound for demos',
      source: { type: 'provider' as const },
      scope: 'system' as const,
      enabled: true,
      dependencyErrors: [{ dependency: 'ffmpeg', message: 'ffmpeg is not installed' }],
    },
  ],
}

const CAPS = {
  inventory: true,
  add: true,
  update: true,
  remove: true,
  reload: true,
  startOAuth: true,
  cancelOAuth: true,
}
const tool = (name: string) => ({ name, inputSchema: {} })
const SERVERS = {
  capabilities: CAPS,
  servers: [
    {
      id: 'github',
      displayName: 'GitHub',
      scope: 'global' as const,
      enabled: true,
      tools: [tool('search'), tool('issue')],
      resources: [],
      resourceTemplates: [],
    },
    {
      id: 'linear',
      description: 'Issues and projects',
      scope: 'project' as const,
      enabled: true,
      auth: { status: 'sign_in_required' as const, method: 'oauth' as const },
      tools: [],
      resources: [],
      resourceTemplates: [],
    },
    {
      id: 'figma',
      scope: 'global' as const,
      enabled: true,
      startup: { state: 'failed' as const, message: 'It exited with code 1' },
      tools: [tool('frame')],
      resources: [],
      resourceTemplates: [],
    },
    {
      id: 'old',
      scope: 'global' as const,
      enabled: false,
      tools: [],
      resources: [],
      resourceTemplates: [],
    },
  ],
}

function project(path: string, provider: string): ServerProject {
  return {
    path,
    sessions: [{ id: 't1', provider, lastActiveAt: 10 }],
  } as unknown as ServerProject
}

function setup(
  resolver: TestRequestResolver,
  options: { projects?: ServerProject[]; active?: Record<string, string> } = {},
) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const projects = {
    known: true,
    projects: () => options.projects ?? [],
  } as unknown as ProjectsStore
  const roster = {
    known: true,
    defaults: () => ({ source: 'claude-code', model: 'opus' }),
    activeAccount: (provider: string) => options.active?.[provider],
  } as unknown as RosterStore
  const lists: ResourceList[] = []
  const service = createResourcesService({
    connection,
    projects,
    roster,
    emit: (message: HostMessage) => {
      if (message.type !== 'resources.list') return
      const { type: _type, ...list } = message
      lists.push(list)
    },
  })
  connection.connect()
  return { transport, service, lists, requests: () => transport.requests }
}

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

describe('a skill or a server as the box lists it', () => {
  it('names a skill by its shown name and sends its name with a $', () => {
    expect(SKILLS.skills.map(skillItem)).toEqual([
      {
        id: 'skill-1',
        name: 'Frontend design',
        token: '$frontend-design',
        description: 'Pages that look made, not generated.',
        scope: 'Personal',
      },
      // A name that has its $ already keeps one; switched off, it says so.
      {
        id: 'skill-2',
        name: '$release',
        token: '$release',
        description: 'Cut a release',
        scope: 'Project',
        off: 'Off',
      },
      // What it needs and doesn't have.
      {
        id: 'skill-3',
        name: 'sound',
        token: '$sound',
        description: 'Sound for demos',
        scope: 'System',
        off: 'ffmpeg is not installed',
      },
    ])
  })

  it('sends a server as @id, says what it offers, and why it can’t be used', () => {
    expect(SERVERS.servers.map((server) => serverItem(server, SERVERS.capabilities))).toEqual([
      {
        id: 'github',
        name: 'GitHub',
        token: '@github',
        description: '2 tools',
        scope: 'Personal',
        tools: [
          { name: 'search', token: '@github:search', description: '' },
          { name: 'issue', token: '@github:issue', description: '' },
        ],
      },
      {
        id: 'linear',
        name: 'linear',
        token: '@linear',
        description: 'Issues and projects',
        scope: 'Project',
        off: 'Not signed in',
        fix: 'signIn',
      },
      {
        id: 'figma',
        name: 'figma',
        token: '@figma',
        description: 'It exited with code 1',
        scope: 'Personal',
        off: 'Failed',
      },
      {
        id: 'old',
        name: 'old',
        token: '@old',
        description: '',
        scope: 'Personal',
        off: 'Off',
        fix: 'turnOn',
      },
    ])
  })

  it('offers the step that helps only where the agent can take it', () => {
    const fixes = (over: object) =>
      SERVERS.servers.map(
        (server) => serverItem(server, { ...SERVERS.capabilities, ...over }).fix ?? null,
      )
    expect(fixes({ reconnect: true, hideInherited: true })).toEqual([
      null,
      'signIn',
      'reconnect',
      'turnOn',
    ])
    expect(fixes({ startOAuth: false, remove: false })).toEqual([null, null, null, null])
  })

  it('keeps the address a mark is known by, and takes no command for one', () => {
    const [github] = SERVERS.servers
    const at = (transport: object) =>
      serverItem(
        { ...github!, transport } as unknown as Parameters<typeof serverItem>[0],
        SERVERS.capabilities,
      ).address
    expect(at({ type: 'http', url: 'https://mcp.linear.app/mcp' })).toContain('mcp.linear.app')
    expect(at({ type: 'stdio', command: 'npx', args: ['@playwright/mcp'] })).toBeUndefined()
  })

  it('keeps an id with a space one name in the words', () => {
    const [github] = SERVERS.servers
    const item = serverItem({ ...github!, id: 'Google Drive' }, SERVERS.capabilities)
    expect(item.token).toBe('@"Google Drive"')
    expect(item.tools?.[0]?.token).toBe('@"Google Drive:search"')
  })
})

describe('the box’s lists in the engine', () => {
  it('reads an agent’s skills for a folder', async () => {
    const t = setup((method) => {
      if (method === 'skills.list') return SKILLS
      throw new Error(`unexpected ${method}`)
    })
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'codex' })
    await settle()
    expect(t.requests()).toEqual([
      { method: 'skills.list', params: { provider: 'codex', projectPath: CWD } },
    ])
    expect(t.lists).toHaveLength(1)
    expect(t.lists[0]).toMatchObject({ cwd: CWD, agent: 'codex', kind: 'skills' })
    expect(t.lists[0]!.items.map((item) => item.token)).toEqual([
      '$frontend-design',
      '$release',
      '$sound',
    ])
  })

  it('reads the servers, and says while the agent is still collecting them', async () => {
    const t = setup((method) => {
      if (method === 'mcp.list') return { ...SERVERS, loading: true }
      throw new Error(`unexpected ${method}`)
    })
    // The interface's own name for Claude Code is the server's provider.
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'servers', agent: 'claude' })
    await settle()
    expect(t.requests()).toEqual([
      { method: 'mcp.list', params: { provider: 'claude-code', projectPath: CWD } },
    ])
    expect(t.lists[0]).toMatchObject({ kind: 'servers', agent: 'claude', loading: true })
    expect(t.lists[0]!.items).toHaveLength(4)
  })

  it('with no agent named, reads for the folder’s newest chat’s, else a new chat’s', async () => {
    const t = setup(() => SKILLS, { projects: [project(CWD, 'codex')] })
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills' })
    t.service.handle({ type: 'resources.read', cwd: 'E:/elsewhere', kind: 'skills' })
    await settle()
    expect(t.requests().map((one) => one.params)).toEqual([
      { provider: 'codex', projectPath: CWD },
      { provider: 'claude-code', projectPath: 'E:/elsewhere' },
    ])
  })

  it('reads the skills that come with the app for no folder, as the chat’s agent or a new chat’s', async () => {
    const t = setup((method) => {
      if (method === 'skills.list') return SKILLS
      throw new Error(`unexpected ${method}`)
    })
    t.service.handle({ type: 'resources.read', cwd: '', kind: 'skills', agent: 'codex' })
    t.service.handle({ type: 'resources.read', cwd: '', kind: 'skills' })
    await settle()
    // No project path: the server answers with the bundled skills only.
    expect(t.requests().map((one) => one.params)).toEqual([
      { provider: 'codex' },
      { provider: 'claude-code' },
    ])
    expect(t.lists.map((list) => list.items.length)).toEqual([3, 3])
  })

  it('has none for no folder’s servers or an API connection, without asking', async () => {
    const t = setup((method) => {
      throw new Error(`unexpected ${method}`)
    })
    t.service.handle({ type: 'resources.read', cwd: '', kind: 'servers', agent: 'codex' })
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'api:work' })
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'servers', agent: 'api:work' })
    await settle()
    expect(t.requests()).toEqual([])
    expect(t.lists.map((list) => list.items)).toEqual([[], [], []])
    expect(t.lists.every((list) => !list.failed && !list.loading)).toBe(true)
  })

  // QA round 10 (qa10b bug 4): a custom agent's chats start with the skills that come with
  // the app, as every agent's do, but `$` in them said "No skills for this project yet".
  it('lists for an agent of a provider only the skills that come with the app', async () => {
    const included = {
      id: 'tastecode:cinetic',
      name: 'cinetic',
      description: 'Motion design',
      source: { type: 'provider' as const },
      scope: 'system' as const,
      enabled: true,
      dependencyErrors: [],
    }
    const t = setup(
      (method) => {
        if (method === 'skills.list') return { ...SKILLS, skills: [...SKILLS.skills, included] }
        throw new Error(`unexpected ${method}`)
      },
      { active: { 'claude-code': 'work' } },
    )
    t.service.handle({
      type: 'resources.read',
      cwd: CWD,
      kind: 'skills',
      agent: 'claude-code:qa7-fake',
    })
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'acp:gemini' })
    await settle()
    // The same on every account, so read as the default one's.
    expect(t.requests()).toEqual([
      { method: 'skills.list', params: { provider: 'claude-code', projectPath: CWD } },
      { method: 'skills.list', params: { provider: 'acp', projectPath: CWD } },
    ])
    expect(t.lists.map((list) => list.items.map((item) => item.token))).toEqual([
      ['$cinetic'],
      ['$cinetic'],
    ])
    expect(t.lists[0]).toMatchObject({ agent: 'claude-code:qa7-fake', kind: 'skills' })
  })

  // Its chats load the servers added here for its provider, but `$` listed none of them.
  it('lists for an agent of a provider the servers added here, not the provider’s own', async () => {
    const t = setup(() => SERVERS)
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'servers', agent: 'acp:gemini' })
    await settle()
    expect(t.requests()).toEqual([
      { method: 'mcp.list', params: { provider: 'acp', projectPath: CWD } },
    ])
    expect(t.lists[0]!.items.map((item) => item.token)).toEqual(['@linear'])
  })

  it('reads the servers again once a sign-in to one of them is done', async () => {
    const t = setup(() => SERVERS)
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'servers', agent: 'codex' })
    await settle()
    const end = { provider: 'codex' as const, projectPath: CWD, serverId: 'linear', loginId: 'l1' }
    t.transport.emit('mcp.oauth', { ...end, success: false, error: 'No' })
    await settle()
    expect(t.requests()).toHaveLength(1)
    t.transport.emit('mcp.oauth', { ...end, success: true, error: null })
    await settle()
    expect(t.requests()).toHaveLength(2)
  })

  // The row said "Sign in on the page that opened" for good.
  it('says at a server that its sign-in failed, until another one begins', async () => {
    const t = setup(() => SERVERS)
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'servers', agent: 'codex' })
    await settle()
    const why = () => t.lists.at(-1)!.items.map((item) => item.off)
    const news = { provider: 'codex' as const, cwd: CWD, account: undefined, server: 'linear' }
    t.service.signIn({ ...news, account: 'work', failed: true })
    expect(why()).toEqual([undefined, 'Not signed in', 'Failed', 'Off'])
    t.service.signIn({ ...news, failed: true })
    expect(why()).toEqual([undefined, 'Sign-in failed', 'Failed', 'Off'])
    // Read again meanwhile, as coming back to the box does.
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'servers', agent: 'codex' })
    await settle()
    expect(why()[1]).toBe('Sign-in failed')
    t.service.signIn({ ...news, failed: false })
    expect(why()[1]).toBe('Not signed in')
  })

  it('shows the last list at once when asked again, and keeps it when a read fails', async () => {
    let fail = false
    const t = setup(() => {
      if (fail) throw new Error('codex is not responding')
      return SKILLS
    })
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'codex' })
    await settle()
    fail = true
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'codex' })
    await settle()
    expect(t.lists.map((list) => [list.items.length, !!list.loading, !!list.failed])).toEqual([
      [3, false, false],
      [3, true, false],
      [3, false, true],
    ])
  })

  it('reads again when the agent says its list changed, for that folder only', async () => {
    let count = 1
    const t = setup(() => ({ ...SKILLS, skills: SKILLS.skills.slice(0, count) }))
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'codex' })
    await settle()
    count = 2
    t.transport.emit('skills.changed', { provider: 'codex', projectPath: 'E:/other' })
    t.transport.emit('mcp.changed', { provider: 'codex', projectPath: CWD })
    t.transport.emit('skills.changed', { provider: 'claude-code', projectPath: CWD })
    await settle()
    expect(t.requests()).toHaveLength(1)
    t.transport.emit('skills.changed', { provider: 'codex', projectPath: CWD })
    await settle()
    expect(t.requests()).toHaveLength(2)
    expect(t.lists.at(-1)!.items).toHaveLength(2)
  })

  it('reads a chat’s own account’s lists, else those of the account new chats start on', async () => {
    const t = setup((method) => (method === 'skills.list' ? SKILLS : SERVERS), {
      active: { codex: 'work' },
    })
    // A chat on a second Codex account lists that account's skills and servers (bugs 46, 54).
    t.service.handle({
      type: 'resources.read',
      cwd: CWD,
      kind: 'skills',
      agent: 'codex',
      account: 'llp',
    })
    t.service.handle({
      type: 'resources.read',
      cwd: CWD,
      kind: 'servers',
      agent: 'codex',
      account: 'llp',
    })
    // New chat with no account picked: the one its new chats start on.
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'codex' })
    // A chat on the default account names it.
    t.service.handle({
      type: 'resources.read',
      cwd: CWD,
      kind: 'skills',
      agent: 'codex',
      account: 'default',
    })
    await settle()
    expect(t.requests()).toEqual([
      { method: 'skills.list', params: { provider: 'codex', projectPath: CWD, accountId: 'llp' } },
      { method: 'mcp.list', params: { provider: 'codex', projectPath: CWD, accountId: 'llp' } },
      { method: 'skills.list', params: { provider: 'codex', projectPath: CWD, accountId: 'work' } },
      { method: 'skills.list', params: { provider: 'codex', projectPath: CWD } },
    ])
    // Each list says the account as the window named it, so it lands on the box that asked.
    expect(t.lists.map((list) => [list.kind, list.account])).toEqual([
      ['skills', 'llp'],
      ['servers', 'llp'],
      ['skills', undefined],
      ['skills', 'default'],
    ])
  })

  it('reads again only the lists of the account whose own list changed', async () => {
    const t = setup(() => SKILLS)
    t.service.handle({
      type: 'resources.read',
      cwd: CWD,
      kind: 'skills',
      agent: 'codex',
      account: 'llp',
    })
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'codex' })
    await settle()
    t.transport.emit('skills.changed', { provider: 'codex', projectPath: CWD, accountId: 'llp' })
    await settle()
    expect(t.requests().map((one) => one.params)).toEqual([
      { provider: 'codex', projectPath: CWD, accountId: 'llp' },
      { provider: 'codex', projectPath: CWD },
      { provider: 'codex', projectPath: CWD, accountId: 'llp' },
    ])
    // A change that names no account may be any account's.
    t.transport.emit('skills.changed', { provider: 'codex', projectPath: CWD })
    await settle()
    expect(t.requests()).toHaveLength(5)
  })

  it('reads every list again after a lost connection', async () => {
    const t = setup((method) => (method === 'skills.list' ? SKILLS : SERVERS))
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'codex' })
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'servers', agent: 'codex' })
    await settle()
    t.transport.emitState('reconnecting')
    t.transport.emitState('open')
    await settle()
    expect(t.requests().map((one) => one.method)).toEqual([
      'skills.list',
      'mcp.list',
      'skills.list',
      'mcp.list',
    ])
  })

  it('counts only the newest read’s answer', async () => {
    const answers: ((value: unknown) => void)[] = []
    const t = setup(() => new Promise((resolve) => answers.push(resolve)))
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'codex' })
    t.service.handle({ type: 'resources.read', cwd: CWD, kind: 'skills', agent: 'codex' })
    await settle()
    answers[1]!({ ...SKILLS, skills: SKILLS.skills.slice(0, 1) })
    await settle()
    answers[0]!(SKILLS)
    await settle()
    expect(t.lists.map((list) => list.items.length)).toEqual([1])
  })
})
