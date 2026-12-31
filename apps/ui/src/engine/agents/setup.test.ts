import type { Agent, AgentsSetup, HostMessage } from '@yolren/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { createConnection } from '../core/connection'
import type { MethodName } from '../core/dev'
import { resetInstalls } from '../core/dev-agentset'
import { createRosterStore } from '../core/roster'
import { TestTransport } from '../lib/test-transport.js'
import { createAgentsService } from './service'
import { createSetupService } from './setup'
import { model, testServer } from './test-server'

const settle = async () => {
  for (let round = 0; round < 10; round += 1) await new Promise((done) => setTimeout(done, 0))
}

type Extra = {
  roster: string[] | null
  hidden: string[]
  /** How many reads of the hidden models fail before one is answered. */
  hiddenFails?: number
  helpers: boolean | undefined
  /** `subagents.settings`' `accounts`; absent until set, as the server keeps it. */
  accounts?: 'same' | 'spread'
  /** `agentNotes.settings`' `replyFirst`; absent: a server without the method. */
  replyFirst?: boolean
  connections: boolean
  updates: {
    provider: string
    updateAvailable: boolean
    canUpdate: boolean
    besideRunning?: true
    notesUrl?: string
  }[]
  exits: number
  /** Claude Code's model ids, in place of the test server's. */
  claude?: string[]
  /** The label of a third Codex account; absent: there is none. */
  third?: string
  /** The person's own agents, as the server keeps them. */
  own: { id: string; displayName: string; provider: string; command: string; args: string[] }[]
  /** Why no install starts; absent: they do. */
  refuses?: string
  /** Why an agent of their own doesn't answer; absent: it does. */
  silent?: string
}

/** B's test server, with what setting the agents up asks of it. */
function start(change: Partial<Extra> = {}) {
  const base = testServer()
  base.state.models['codex'] = [
    model('gpt-a', {
      isDefault: true,
      serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Faster, at a higher cost' }],
    }),
    model('gpt-b'),
  ]
  const extra: Extra = {
    roster: null,
    hidden: [],
    helpers: false,
    connections: true,
    updates: [],
    exits: 0,
    own: [],
    ...change,
  }
  base.state.roster = extra.roster
  if (extra.third)
    base.state.accounts.push({
      id: 'acc-5',
      provider: 'codex',
      label: extra.third,
      home: 'E:/data/accounts/codex-acc-5',
      managed: true,
    })
  if (extra.claude) base.state.models['claude-code'] = extra.claude.map((id) => model(id))
  let terminals = 0
  const transport: TestTransport = new TestTransport((method: MethodName, params: unknown) => {
    const p = params as Record<string, unknown>
    switch (method) {
      case 'providers.roster':
        return { keys: extra.roster }
      case 'providers.setRoster':
        extra.roster = p['keys'] as string[]
        return {}
      case 'models.hidden':
        if (extra.hiddenFails) {
          extra.hiddenFails -= 1
          throw new Error('The request expired before it could be sent.')
        }
        return { keys: extra.hidden }
      case 'models.setHidden':
        extra.hidden = p['keys'] as string[]
        return {}
      case 'subagents.settings':
        if (extra.helpers === undefined) throw new Error('unknown method')
        return {
          otherProviders: extra.helpers,
          ...(extra.accounts ? { accounts: extra.accounts } : {}),
        }
      case 'agentNotes.settings':
        if (extra.replyFirst === undefined) throw new Error('unknown method')
        return { replyFirst: extra.replyFirst }
      case 'agentNotes.updateSettings':
        if (typeof p['replyFirst'] === 'boolean') extra.replyFirst = p['replyFirst']
        return { replyFirst: extra.replyFirst ?? true }
      case 'subagents.updateSettings':
        extra.helpers = p['otherProviders'] as boolean
        if (p['accounts']) extra.accounts = p['accounts'] as 'same' | 'spread'
        return {
          otherProviders: extra.helpers,
          ...(extra.accounts ? { accounts: extra.accounts } : {}),
          ...(typeof p['continueAfterRestart'] === 'boolean'
            ? { continueAfterRestart: p['continueAfterRestart'] }
            : {}),
        }
      case 'providers.updates':
        return {
          updates: extra.updates.map((one) => ({
            ...one,
            displayName: one.provider,
            currentVersion: '0.80.0',
            latestVersion: '0.81.0',
            updateUrl: 'https://example.com/update',
          })),
        }
      case 'providers.install':
      case 'providers.update':
        if (extra.refuses) throw new Error(extra.refuses)
        terminals += 1
        return { terminalId: `t${terminals}` }
      case 'terminal.status':
        return { status: 'running', output: '', outputOffset: 0, exitCode: null }
      case 'terminal.close':
        return {}
      case 'harnesses.list':
        return { harnesses: extra.own }
      case 'harnesses.verify':
        return {
          verification: extra.silent
            ? {
                status: 'error',
                checkedAt: 1,
                summary: 'It doesn’t work',
                checks: [
                  {
                    label: 'Answers',
                    status: 'failed',
                    detail: extra.silent,
                  },
                ],
              }
            : {
                status: 'ready',
                checkedAt: 1,
                summary: 'It works',
                checks: [{ label: 'Answers', status: 'passed', detail: 'It answered.' }],
              },
        }
      case 'harnesses.upsert':
        extra.own = [...extra.own, params as Extra['own'][number]]
        return { harness: params }
      case 'harnesses.remove':
        extra.own = extra.own.filter((one) => one.id !== p['harnessId'])
        return {}
      case 'connections.list':
        if (!extra.connections) throw new Error('unknown method')
        return base.transport.request(method, params as never)
      case 'connections.upsert':
        return { connection: { ...(p as object), credentialConfigured: false } }
      case 'connections.setCredential':
        if (p['apiKey'] === 'bad') throw new Error('That key was refused.')
        return { credentialConfigured: true }
      case 'connections.remove':
        return {}
      case 'accounts.detect':
        return {
          found: [
            {
              provider: 'claude-code',
              home: 'C:/Users/me/.claude-work',
              label: 'claude-work',
              lastUsed: 1,
            },
          ],
        }
      case 'accounts.rename':
        return {
          account: {
            id: p['accountId'],
            provider: p['provider'],
            label: p['label'],
            home: 'E:/data/accounts/codex-acc-2',
            managed: true,
          },
        }
      case 'accounts.create':
        if ((p['home'] as { kind: string }).kind === 'existing')
          return {
            account: {
              id: 'acc-9',
              provider: p['provider'],
              label: p['label'],
              home: (p['home'] as { path: string }).path,
              managed: false,
            },
          }
        return base.transport.request(method, params as never)
      default:
        return base.transport.request(method, params as never)
    }
  })
  const connection = createConnection(transport)
  const roster = createRosterStore(connection)
  const heard: HostMessage[] = []
  /** The agents of the chats that work (`work`). */
  let working: string[] = []
  const chatsHeard = new Set<() => void>()
  const chats = {
    working: (provider: string) => working.filter((one) => one === provider).length,
    onWork: (listener: () => void) => {
      chatsHeard.add(listener)
      return () => void chatsHeard.delete(listener)
    },
  }
  const work = (...at: string[]) => {
    working = at
    for (const listener of chatsHeard) listener()
  }
  const emit = (one: HostMessage) => heard.push(one)
  const setup = createSetupService({ connection, roster, emit, chats, doneMs: 400 })
  const agents = createAgentsService({ connection, roster, emit: setup.decorate(emit) })
  const last = (): AgentsSetup => {
    const one = heard.filter((message) => message.type === 'agents.setup').at(-1)
    if (one?.type !== 'agents.setup') throw new Error('No setup heard')
    return one.setup
  }
  const agent = (id: string): Agent | undefined => {
    const one = heard.filter((message) => message.type === 'agents.state').at(-1)
    return one?.type === 'agents.state' ? one.agents.find((a) => a.id === id) : undefined
  }
  const asked = (method: string) =>
    transport.requests.filter((request) => request.method === method).map((one) => one.params)
  return { transport, extra, setup, agents, heard, last, agent, asked, work }
}

afterEach(() => resetInstalls())

describe('agents setup', () => {
  it('lists every agent that can be listed, and which are', async () => {
    const { setup, last } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    const roster = last().roster
    expect(roster.map((one) => [one.id, one.added])).toEqual([
      ['claude-code', true],
      ['codex', true],
      ['cursor', true],
      ['pi', true],
      ['acp:gemini', false],
      ['acp:copilot', false],
    ])
    expect(roster.find((one) => one.id === 'acp:gemini')).toMatchObject({
      name: 'Gemini CLI',
      through: 'ACP',
      installed: true,
    })
    expect(roster.find((one) => one.id === 'claude-code')?.canInstall).toBe(true)
    // What an install would run is said with it, to be read before it does.
    expect(roster.find((one) => one.id === 'claude-code')?.install).toMatch(/\S/)
    expect(roster.find((one) => one.id === 'codex')?.canInstall).toBeUndefined()
  })

  it('says what each agent is, and which of them stand there because they were asked for', async () => {
    const { setup, last } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    const one = (id: string) => last().roster.find((choice) => choice.id === id)
    expect(one('claude-code')?.about).toBe('Claude models, with your Claude plan')
    expect(one('acp:copilot')?.about).toBe('GitHub’s agent, with your Copilot plan')
    // None of the library is asked for until somebody does; the app's own never are.
    expect(last().roster.some((choice) => choice.asked)).toBe(false)
    setup.handle({ type: 'agents.list', agent: 'acp:copilot', on: true })
    await settle()
    expect(one('acp:copilot')).toMatchObject({ added: true, asked: true })
    expect(one('claude-code')?.asked).toBeUndefined()
  })

  it('keeps an agent of your own once it has answered, and takes it away again', async () => {
    const { setup, last, asked, heard } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().own).toEqual([])
    setup.handle({
      type: 'agents.addOwn',
      id: 'a',
      name: 'My agent',
      command: '"C:/My tools/agent.exe" --acp',
    })
    await settle()
    expect(asked('harnesses.upsert')).toEqual([
      expect.objectContaining({
        displayName: 'My agent',
        provider: 'acp',
        command: 'C:/My tools/agent.exe',
        args: ['--acp'],
      }),
    ])
    expect(heard).toContainEqual({ type: 'agents.done', id: 'a', ok: true })
    const own = last().own![0]!
    expect(own).toMatchObject({ name: 'My agent', command: '"C:/My tools/agent.exe" --acp' })
    setup.handle({ type: 'agents.dropOwn', id: 'b', agent: own.id })
    await settle()
    expect(last().own).toEqual([])
  })

  it('keeps no agent of your own that was given up while it was asked', async () => {
    const { setup, asked, heard } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    setup.handle({ type: 'agents.addOwn', id: 'a', name: 'Slow', command: 'slow' })
    setup.handle({ type: 'agents.leaveOwn', id: 'a' })
    await settle()
    expect(asked('harnesses.verify')).toHaveLength(1)
    expect(asked('harnesses.upsert')).toEqual([])
    expect(heard).toContainEqual({ type: 'agents.done', id: 'a', ok: true })
  })

  it('keeps no agent of your own that does not answer, and says why', async () => {
    const { setup, asked, heard } = start({ silent: 'It ended before it answered.' })
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    setup.handle({ type: 'agents.addOwn', id: 'a', name: 'Broken', command: 'broken' })
    await settle()
    expect(asked('harnesses.upsert')).toEqual([])
    expect(heard).toContainEqual({
      type: 'agents.done',
      id: 'a',
      ok: false,
      error: 'It ended before it answered.',
    })
  })

  it('reads the agents’ install states again when asked to read again', async () => {
    const { setup, asked, last } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    const before = asked('providers.list').length
    const heardBefore = last()
    setup.refresh()
    await settle()
    expect(asked('providers.list')).toHaveLength(before + 1)
    // And the window hears the states as read again.
    expect(last()).not.toBe(heardBefore)
  })

  it('saves what shows, with the change, the first time the roster changes', async () => {
    const { setup, last, asked, extra } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    setup.handle({ type: 'agents.list', agent: 'acp:gemini', on: true })
    await settle()
    expect(asked('providers.setRoster').at(-1)).toEqual({
      keys: ['claude-code', 'codex', 'cursor', 'pi', 'acp:gemini'],
    })
    setup.handle({ type: 'agents.list', agent: 'codex', on: false })
    await settle()
    expect(extra.roster).toEqual(['claude-code', 'cursor', 'pi', 'acp:gemini'])
    expect(last().roster.find((one) => one.id === 'codex')?.added).toBe(false)
  })

  it('installs an agent in a terminal on the server and follows it to its end', async () => {
    const { setup, transport, last, asked } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    setup.handle({ type: 'agents.install', agent: 'cursor' })
    await settle()
    expect(asked('providers.install')).toEqual([{ provider: 'cursor', columns: 100, rows: 30 }])
    expect(last().runs).toEqual([{ agent: 'cursor', kind: 'install', phase: 'running' }])
    transport.emit('terminal.output', { terminalId: 't1', data: 'Fetching cursor-agent\r\n' })
    await settle()
    expect(last().runs[0]).toMatchObject({ phase: 'running', line: 'Fetching cursor-agent' })
    const lists = asked('providers.list').length
    transport.emit('terminal.exit', { terminalId: 't1', exitCode: 0 })
    await settle()
    expect(last().runs[0]).toMatchObject({ phase: 'done' })
    // The roster is read again, for the agent's new state.
    expect(asked('providers.list').length).toBeGreaterThan(lists)
  })

  it('says an install failed, and puts it away when asked', async () => {
    const { setup, transport, last } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    setup.handle({ type: 'agents.install', agent: 'acp:copilot' })
    await settle()
    transport.emit('terminal.output', { terminalId: 't1', data: 'npm ERR! EACCES\r\n' })
    transport.emit('terminal.exit', { terminalId: 't1', exitCode: 1 })
    await settle()
    expect(last().runs).toEqual([
      { agent: 'acp:copilot', kind: 'install', phase: 'failed', line: 'npm ERR! EACCES' },
    ])
    setup.handle({ type: 'agents.stopRun', agent: 'acp:copilot', forget: true })
    await settle()
    expect(last().runs).toEqual([])
  })

  it('says so when an install could not even start, and starts it on the next press', async () => {
    const { setup, extra, last } = start({ refuses: 'No terminal could be opened' })
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    setup.handle({ type: 'agents.install', agent: 'cursor' })
    await settle()
    expect(last().runs).toEqual([
      { agent: 'cursor', kind: 'install', phase: 'failed', line: 'No terminal could be opened' },
    ])
    // Another read of the agents doesn't take it away.
    setup.refresh()
    await settle()
    expect(last().runs).toHaveLength(1)
    delete extra.refuses
    setup.handle({ type: 'agents.install', agent: 'cursor' })
    await settle()
    expect(last().runs).toEqual([{ agent: 'cursor', kind: 'install', phase: 'running' }])
    setup.handle({ type: 'agents.stopRun', agent: 'cursor', forget: true })
    await settle()
    expect(last().runs).toEqual([])
  })

  it('offers newer releases and updates in a terminal', async () => {
    const { setup, last, asked } = start({
      updates: [
        { provider: 'codex', updateAvailable: true, canUpdate: true },
        { provider: 'claude-code', updateAvailable: false, canUpdate: true },
      ],
    })
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().updates).toEqual([
      {
        agent: 'codex',
        current: '0.80.0',
        latest: '0.81.0',
        canUpdate: true,
        url: 'https://example.com/update',
      },
    ])
    setup.handle({ type: 'agents.update', agent: 'codex' })
    await settle()
    expect(asked('providers.update')).toEqual([{ provider: 'codex', columns: 100, rows: 30 }])
    expect(last().runs[0]).toMatchObject({ agent: 'codex', kind: 'update', phase: 'running' })
  })

  it('takes no files away from a chat that works: the update waits for it', async () => {
    const { setup, last, asked, work } = start({
      updates: [{ provider: 'codex', updateAvailable: true, canUpdate: true }],
    })
    setup.handle({ type: 'agents.setup.watch' })
    work('codex', 'codex', 'claude-code')
    await settle()
    setup.handle({ type: 'agents.update', agent: 'codex' })
    await settle()
    expect(last().runs).toEqual([
      { agent: 'codex', kind: 'update', phase: 'waiting', version: '0.81.0', chats: 2 },
    ])
    expect(asked('providers.update')).toEqual([])
    work('codex')
    await settle()
    expect(last().runs[0]).toMatchObject({ phase: 'waiting', chats: 1 })
    work('claude-code')
    await settle()
    expect(asked('providers.update')).toHaveLength(1)
    expect(last().runs[0]).toMatchObject({ phase: 'running', version: '0.81.0' })
  })

  it('takes back an update that still waits', async () => {
    const { setup, last, asked, work } = start({
      updates: [{ provider: 'codex', updateAvailable: true, canUpdate: true }],
    })
    setup.handle({ type: 'agents.setup.watch' })
    work('codex')
    await settle()
    setup.handle({ type: 'agents.update', agent: 'codex' })
    await settle()
    setup.handle({ type: 'agents.stopRun', agent: 'codex' })
    await settle()
    expect(last().runs).toEqual([])
    work()
    await settle()
    expect(asked('providers.update')).toEqual([])
  })

  it('updates at once where the new version is put beside the one in use', async () => {
    const { setup, asked, work } = start({
      updates: [
        { provider: 'claude-code', updateAvailable: true, canUpdate: true, besideRunning: true },
      ],
    })
    setup.handle({ type: 'agents.setup.watch' })
    work('claude-code')
    await settle()
    setup.handle({ type: 'agents.update', agent: 'claude-code' })
    await settle()
    expect(asked('providers.update')).toHaveLength(1)
  })

  it('runs updates one after another, and says for a moment that one is done', async () => {
    const { setup, extra, last, asked, transport } = start({
      updates: [
        { provider: 'claude-code', updateAvailable: true, canUpdate: true },
        {
          provider: 'codex',
          updateAvailable: true,
          canUpdate: true,
          notesUrl: 'https://x.example/n',
        },
      ],
    })
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().updates[1]).toMatchObject({ notes: 'https://x.example/n' })
    setup.handle({ type: 'agents.update', agent: 'claude-code' })
    setup.handle({ type: 'agents.update', agent: 'codex' })
    await settle()
    expect(asked('providers.update')).toMatchObject([{ provider: 'claude-code' }])
    expect(last().runs).toMatchObject([{ phase: 'running' }, { agent: 'codex', phase: 'waiting' }])
    extra.updates = extra.updates.map((one) =>
      one.provider === 'claude-code' ? { ...one, updateAvailable: false } : one,
    )
    transport.emit('terminal.exit', { terminalId: 't1', exitCode: 0 })
    await settle()
    expect(asked('providers.update')).toMatchObject([
      { provider: 'claude-code' },
      { provider: 'codex' },
    ])
    expect(last().runs).toMatchObject([
      { agent: 'claude-code', phase: 'done', version: '0.81.0' },
      { agent: 'codex', phase: 'running' },
    ])
    await new Promise((gone) => setTimeout(gone, 450))
    await settle()
    expect(last().runs.map((run) => run.agent)).toEqual(['codex'])
    // One that fails stops nobody behind it, and stays until it is put away.
    transport.emit('terminal.exit', { terminalId: 't2', exitCode: 1 })
    await settle()
    expect(last().runs).toMatchObject([{ agent: 'codex', phase: 'failed' }])
  })

  it('stops a run under way by closing its terminal', async () => {
    const { setup, asked } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    setup.handle({ type: 'agents.install', agent: 'cursor' })
    await settle()
    setup.handle({ type: 'agents.stopRun', agent: 'cursor' })
    await settle()
    expect(asked('terminal.close')).toEqual([{ terminalId: 't1' }])
  })

  it('reads and sets whether sub-agents may run on other agents', async () => {
    const { setup, last, asked } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().helpers).toBe(false)
    setup.handle({ type: 'agents.helpers', on: true })
    await settle()
    expect(asked('subagents.updateSettings')).toEqual([{ otherProviders: true }])
    expect(last().helpers).toBe(true)
  })

  it('shows it on where the server says so untouched, and sends that along with the others', async () => {
    const { setup, last, asked } = start({ helpers: true })
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().helpers).toBe(true)
    setup.handle({ type: 'agents.helpersGoOn', on: false })
    await settle()
    expect(asked('subagents.updateSettings')).toEqual([
      { otherProviders: true, continueAfterRestart: false },
    ])
    expect(last().helpers).toBe(true)
  })

  it('reads and sets whether agents reply before they work', async () => {
    const { setup, last, asked } = start({ replyFirst: true })
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().replyFirst).toBe(true)
    setup.handle({ type: 'agents.replyFirst', on: false })
    await settle()
    expect(asked('agentNotes.updateSettings')).toEqual([{ replyFirst: false }])
    expect(last().replyFirst).toBe(false)
  })

  it('offers no reply-first switch where the server keeps no such note', async () => {
    const { setup, last } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last()).not.toHaveProperty('replyFirst')
  })

  it('reads and sets whether sub-agents may run on other accounts', async () => {
    const { setup, last, asked } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    // Never set: the server's default, which its contract says is same (off).
    expect(last().helperAccounts).toBe(false)
    setup.handle({ type: 'agents.helperAccounts', on: true })
    await settle()
    // The contract wants otherProviders with every change: the current one goes along.
    expect(asked('subagents.updateSettings')).toEqual([
      { otherProviders: false, accounts: 'spread' },
    ])
    expect(last().helperAccounts).toBe(true)
    expect(last().helpers).toBe(false)
  })

  it('reads and sets whether sub-agents go on after a restart', async () => {
    const { setup, last, asked } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().helpersGoOn).toBe(true)
    setup.handle({ type: 'agents.helpersGoOn', on: false })
    await settle()
    expect(asked('subagents.updateSettings')).toEqual([
      { otherProviders: false, continueAfterRestart: false },
    ])
    expect(last().helpersGoOn).toBe(false)
  })

  it('reads an accounts setting the server keeps', async () => {
    const { setup, last } = start({ accounts: 'spread' })
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().helperAccounts).toBe(true)
  })

  it('leaves the sub-agents switch out where the server has none', async () => {
    const { setup, last } = start({ helpers: undefined })
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().helpers).toBeUndefined()
    expect(last().helperAccounts).toBeUndefined()
  })

  it("marks hidden models and each model's tiers in the agents' state", async () => {
    const { setup, agents, agent, asked, extra } = start({ hidden: ['codex:gpt-b'] })
    agents.handle({ type: 'agents.watch' })
    await settle()
    const codex = agent('codex')!
    expect(codex.models?.map((one) => [one.id, one.hidden ?? false])).toEqual([
      ['gpt-a', false],
      ['gpt-b', true],
    ])
    expect(codex.models?.[0]?.tiers).toEqual([
      { id: 'priority', name: 'Fast', description: 'Faster, at a higher cost' },
    ])
    setup.handle({
      type: 'agents.hide',
      keys: ['codex:gpt-a', 'claude-code:claude-opus'],
      hidden: true,
    })
    await settle()
    expect(asked('models.setHidden').at(-1)).toEqual({
      keys: ['claude-code:claude-opus', 'codex:gpt-a', 'codex:gpt-b'],
    })
    expect(extra.hidden).toHaveLength(3)
    expect(agent('codex')!.models?.every((one) => one.hidden)).toBe(true)
    setup.handle({ type: 'agents.hide', keys: ['codex:gpt-b'], hidden: false })
    await settle()
    expect(agent('codex')!.models?.map((one) => one.hidden ?? false)).toEqual([true, false])
  })

  it('keeps the models hidden before when their list could not be read at the start', async () => {
    const { setup, extra, asked } = start({ hidden: ['codex:gpt-b'], hiddenFails: 1 })
    await settle()
    setup.handle({ type: 'agents.hide', keys: ['codex:gpt-a'], hidden: true })
    setup.handle({ type: 'agents.hide', keys: ['claude-code:claude-opus'], hidden: true })
    await settle()
    expect(extra.hidden).toEqual(['claude-code:claude-opus', 'codex:gpt-a', 'codex:gpt-b'])
    // Never read: nothing is sent that would replace what the server keeps.
    const lost = start({ hidden: ['codex:gpt-b'], hiddenFails: 9 })
    await settle()
    lost.setup.handle({ type: 'agents.hide', keys: ['codex:gpt-a'], hidden: true })
    await settle()
    expect(lost.asked('models.setHidden')).toEqual([])
    expect(asked('models.setHidden')).toHaveLength(2)
  })

  it('marks a model hidden under another of its names, and shows it again under all of them', async () => {
    // 0.5.1 saved what its picker hid under the names a live answer used; a later launch can
    // list the same models by the catalog's names, and the other way round.
    const { setup, agents, agent, extra } = start({
      claude: ['claude-opus', 'claude-fable-5-1[1m]', 'claude-haiku-4-5', 'claude-sonnet-5'],
      hidden: [
        'claude-code:claude-fable-5-1',
        'claude-code:claude-haiku-4-5-20251001',
        'claude-code@work-1:claude-sonnet-5',
      ],
    })
    agents.handle({ type: 'agents.watch' })
    await settle()
    const listed = (ids: string[]) =>
      agent('claude-code')!
        .models?.filter((one) => ids.includes(one.id))
        .map((one) => [one.id, one.hidden ?? false])
    expect(
      listed(['claude-fable-5-1[1m]', 'claude-haiku-4-5', 'claude-sonnet-5', 'claude-opus']),
    ).toEqual([
      ['claude-opus', false],
      ['claude-fable-5-1[1m]', true],
      ['claude-haiku-4-5', true],
      // Another account's key is not the agent's own.
      ['claude-sonnet-5', false],
    ])
    setup.handle({ type: 'agents.hide', keys: ['claude-code:claude-haiku-4-5'], hidden: false })
    await settle()
    expect(listed(['claude-haiku-4-5'])).toEqual([['claude-haiku-4-5', false]])
    expect(extra.hidden).toEqual([
      'claude-code:claude-fable-5-1',
      'claude-code@work-1:claude-sonnet-5',
    ])
  })

  it('makes an API connection with its key, and says why a key was refused', async () => {
    const { setup, heard, asked, last } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().connections?.map((one) => [one.id, one.name, one.keySaved])).toEqual([
      ['c1', 'My OpenRouter', true],
    ])
    const made = {
      id: 'c2',
      name: 'Work OpenAI',
      service: 'openai' as const,
      protocol: 'openai-responses' as const,
      url: 'https://api.openai.com/v1',
      on: true,
    }
    setup.handle({ type: 'agents.connection', id: 'ask-1', connection: made, key: 'sk-test' })
    await settle()
    expect(asked('connections.upsert')).toEqual([
      {
        id: 'c2',
        displayName: 'Work OpenAI',
        preset: 'openai',
        transport: 'openai-responses',
        baseUrl: 'https://api.openai.com/v1',
        enabled: true,
      },
    ])
    expect(asked('connections.setCredential')).toEqual([{ connectionId: 'c2', apiKey: 'sk-test' }])
    expect(heard).toContainEqual({ type: 'agents.done', id: 'ask-1', ok: true })
    setup.handle({ type: 'agents.connection', id: 'ask-2', connection: made, key: 'bad' })
    await settle()
    expect(heard).toContainEqual({
      type: 'agents.done',
      id: 'ask-2',
      ok: false,
      error: 'That key was refused.',
    })
  })

  it('offers no API connections where the server keeps none', async () => {
    const { setup, last } = start({ connections: false })
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().connections).toBeNull()
  })

  it('finds account folders on this computer and makes one an account', async () => {
    const { setup, last, asked, heard } = start()
    setup.handle({ type: 'agents.setup.watch' })
    await settle()
    expect(last().found).toEqual([
      { agent: 'claude-code', home: 'C:/Users/me/.claude-work', name: 'claude-work', usedAt: 1 },
    ])
    setup.handle({
      type: 'agents.adopt',
      id: 'ask-1',
      agent: 'claude-code',
      home: 'C:/Users/me/.claude-work',
      name: 'claude-work',
    })
    await settle()
    expect(asked('accounts.create').at(-1)).toEqual({
      provider: 'claude-code',
      label: 'claude-work',
      home: { kind: 'existing', path: 'C:/Users/me/.claude-work' },
    })
    expect(heard).toContainEqual({ type: 'agents.done', id: 'ask-1', ok: true })
  })

  it('names an account', async () => {
    const { setup, asked, heard } = start()
    setup.handle({
      type: 'agents.rename',
      id: 'ask-1',
      agent: 'codex',
      account: 'acc-2',
      name: 'Work',
    })
    await settle()
    expect(asked('accounts.rename')).toEqual([
      { provider: 'codex', accountId: 'acc-2', label: 'Work' },
    ])
    expect(heard).toContainEqual({ type: 'agents.done', id: 'ask-1', ok: true })
  })

  it('takes a name away by giving the account the label it was made with', async () => {
    const { setup, asked } = start()
    setup.handle({
      type: 'agents.rename',
      id: 'ask-1',
      agent: 'codex',
      account: 'default',
      name: ' ',
    })
    setup.handle({ type: 'agents.rename', id: 'ask-2', agent: 'codex', account: 'acc-2', name: '' })
    await settle()
    expect(asked('accounts.rename')).toEqual([
      { provider: 'codex', accountId: 'default', label: 'Default' },
      { provider: 'codex', accountId: 'acc-2', label: expect.stringMatching(/^Account \d+$/) },
    ])
  })

  // The server refuses a label another account has, and such a label shows nowhere.
  it('takes a name away although an account added later has the label it was made with', async () => {
    const { setup, asked } = start({ third: 'Account 2' })
    await settle()
    setup.handle({ type: 'agents.rename', id: 'ask-1', agent: 'codex', account: 'acc-2', name: '' })
    await settle()
    expect(asked('accounts.rename')).toEqual([
      { provider: 'codex', accountId: 'acc-2', label: 'Account 3' },
    ])
  })
})
