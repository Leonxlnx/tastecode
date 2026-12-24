import type { ChatInfo, HostMessage } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { createConnection } from '../core/connection'
import type { DomainEvent, MethodName, ResultOf } from '../core/dev'
import { createProjectsStore } from '../core/projects'
import type { Kept, RosterStore, Source } from '../core/types'
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createChatService, FLUSH_MS } from './service'

type Projects = ResultOf<'projects.list'>['projects']

const makeSession = (over: Partial<Projects[number]['sessions'][number]> & { id: string }) => ({
  title: 'Chat',
  provider: 'claude-code' as const,
  createdAt: 100,
  running: false,
  ...over,
})

const SOURCES: Source[] = [
  {
    id: 'claude-code',
    ref: { provider: 'claude-code' },
    name: 'Claude Code',
    installed: true,
    auth: 'authenticated',
    capabilities: {
      steer: false,
      fork: false,
      interrupt: true,
      reasoningItems: true,
      approvals: true,
      images: true,
      autoReview: true,
    },
    models: [
      {
        id: 'opus',
        displayName: 'Opus',
        isDefault: true,
        reasoningEfforts: ['low', 'medium', 'high'],
        serviceTiers: [],
      },
      {
        id: 'sonnet',
        displayName: 'Sonnet',
        isDefault: false,
        reasoningEfforts: ['low', 'medium', 'high'],
        serviceTiers: [],
      },
    ],
    modelsState: 'ready',
  },
  {
    id: 'codex',
    ref: { provider: 'codex' },
    name: 'Codex',
    installed: true,
    auth: 'authenticated',
    capabilities: {
      steer: true,
      fork: false,
      interrupt: true,
      reasoningItems: true,
      approvals: true,
      images: true,
    },
    models: [
      {
        id: 'gpt-5.5',
        displayName: 'GPT-5.5',
        isDefault: true,
        reasoningEfforts: ['low', 'medium', 'high'],
        serviceTiers: [],
      },
      {
        id: 'gpt-5.4',
        displayName: 'GPT-5.4',
        isDefault: false,
        reasoningEfforts: ['low', 'medium', 'high'],
        serviceTiers: [],
      },
    ],
    modelsState: 'ready',
  },
  {
    id: 'cursor',
    ref: { provider: 'cursor' },
    name: 'Cursor',
    installed: true,
    auth: 'authenticated',
    capabilities: {
      steer: false,
      fork: false,
      interrupt: true,
      reasoningItems: false,
      approvals: false,
      images: false,
    },
    models: [
      {
        id: 'grok-build',
        displayName: 'Grok Build',
        isDefault: true,
        reasoningEfforts: [],
        serviceTiers: [],
      },
    ],
    modelsState: 'ready',
  },
  {
    id: 'pi',
    ref: { provider: 'pi' },
    name: 'Pi',
    installed: true,
    auth: 'authenticated',
    capabilities: {
      steer: false,
      fork: false,
      interrupt: true,
      reasoningItems: false,
      approvals: false,
      images: false,
    },
    models: [
      {
        id: 'pi-fast',
        displayName: 'Pi Fast',
        isDefault: true,
        reasoningEfforts: [],
        serviceTiers: [],
      },
    ],
    modelsState: 'ready',
  },
  {
    id: 'grok',
    ref: { provider: 'grok' },
    name: 'Grok',
    installed: true,
    auth: 'authenticated',
    capabilities: {
      steer: false,
      fork: false,
      interrupt: true,
      reasoningItems: false,
      approvals: true,
      images: false,
    },
    models: [
      {
        id: 'grok-code',
        displayName: 'Grok Code',
        isDefault: true,
        reasoningEfforts: [],
        serviceTiers: [],
      },
    ],
    modelsState: 'ready',
  },
]

const roster: RosterStore = {
  known: true,
  sources: () => SOURCES,
  source: (id) => SOURCES.find((one) => one.id === id),
  defaults: () => ({ source: 'claude-code', model: 'opus' }),
  activeAccount: () => undefined,
  subscribe: () => () => {},
}

function memory(): Kept & { all: Map<string, string> } {
  const all = new Map<string, string>()
  return {
    all,
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

const started = (id = 't1', threadId = 'th-1'): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId, status: 'running', createdAt: 1000 },
})

const completed = (
  id = 't1',
  status: 'completed' | 'interrupted' | 'failed' = 'completed',
): DomainEvent => ({
  type: 'turn.completed',
  turnId: id,
  status,
})

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

function harness(answers: Answers = {}, projectsData?: Projects) {
  const defaultProjects: Projects = projectsData ?? [
    {
      path: 'E:/work/app',
      name: 'app',
      pinned: false,
      createdAt: 1,
      sessions: [
        makeSession({
          id: 'th-1',
          provider: 'claude-code',
          model: 'opus',
          lastActiveAt: 300,
          status: 'idle',
        }),
      ],
    },
  ]
  const handlers: Record<string, (params: never) => unknown> = {
    'projects.list': () => ({ projects: defaultProjects }),
    'thread.history': () => ({
      events: [],
      running: false,
      page: { olderCursor: null, snapshotSeq: 0 },
    }),
    'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'ask' }),
    'thread.queue': () => ({ items: [], canSteer: false, held: false }),
    'thread.until': () => ({ until: null }),
    'thread.rename': () => ({}),
    'backgroundModel.generateTitle': () => ({}),
    ...answers,
  }
  const resolver: TestRequestResolver = (method, params) => {
    const fn = handlers[method]
    if (!fn) throw new Error(`unexpected request: ${method}`)
    return fn(params as never)
  }
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const projects = createProjectsStore(connection)
  const kept = memory()
  const out: HostMessage[] = []
  const service = createChatService({
    connection,
    projects,
    roster,
    kept,
    emit: (message) => out.push(message),
  })
  connection.connect()

  const asked = (method: MethodName) =>
    transport.requests.filter((r) => r.method === method).map((r) => r.params)
  const of = <T extends HostMessage['type']>(type: T) =>
    out.filter((m): m is Extract<HostMessage, { type: T }> => m.type === type)
  const latestInfo = (chat: string): Partial<ChatInfo> => {
    let info: Partial<ChatInfo> = {}
    for (const msg of out) {
      if (msg.type === 'chat.history' && msg.chat === chat) info = { ...msg.info }
      if (msg.type === 'chat.events' && msg.chat === chat)
        for (const ev of msg.events) if ('info' in ev) info = { ...info, ...ev.info }
    }
    return info
  }
  const setupHistory = (chat: string): Array<ChatInfo['setup']> => {
    const list: Array<ChatInfo['setup']> = []
    for (const msg of out) {
      if (msg.type === 'chat.history' && msg.chat === chat) list.push(msg.info.setup)
      if (msg.type === 'chat.events' && msg.chat === chat)
        for (const ev of msg.events) if ('info' in ev && ev.info.setup) list.push(ev.info.setup)
    }
    return list
  }

  return { service, transport, projects, kept, out, asked, of, latestInfo, setupHistory }
}

describe('S009: Ask first preserved through loading, start, refusal, and moves', () => {
  it('sends thread.setApproval(ask) when Ask first is picked while loading a Full-access chat', async () => {
    let resolveHistory: (value: unknown) => void = () => {}
    const { service, asked, latestInfo } = harness({
      'thread.history': () => new Promise((resolve) => (resolveHistory = resolve)),
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'full' }),
      'thread.setApproval': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    // Placeholder setup is mode:'ask'; picking 'ask' while loading must still apply after settle.
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { mode: 'ask' } })
    expect(asked('thread.setApproval')).toEqual([])

    resolveHistory({
      events: [],
      running: false,
      approval: 'full',
      page: { olderCursor: null, snapshotSeq: 0 },
    })
    await wait(FLUSH_MS)

    expect(asked('thread.setApproval')).toEqual([{ threadId: 'th-1', approval: 'ask' }])
    expect(latestInfo('th-1').setup?.mode).toBe('ask')
  })

  it('keeps an Auto pick made while loading and ignores stale thread.settings replies', async () => {
    let resolveHistory: (value: unknown) => void = () => {}
    const { service, asked, latestInfo } = harness({
      'thread.history': () => new Promise((resolve) => (resolveHistory = resolve)),
      'thread.settings': () => ({ model: 'opus', approval: 'full' }),
      'thread.setApproval': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { mode: 'auto' } })
    resolveHistory({
      events: [],
      running: false,
      approval: 'full',
      page: { olderCursor: null, snapshotSeq: 0 },
    })
    await wait(FLUSH_MS)

    expect(asked('thread.setApproval')).toEqual([{ threadId: 'th-1', approval: 'auto' }])
    expect(latestInfo('th-1').setup?.mode).toBe('auto')
  })

  it('preserves an Ask pick made during a failed history read and applies it on reopen', async () => {
    let fail = true
    const { service, asked, latestInfo } = harness({
      'thread.history': () => {
        if (fail) return Promise.reject(new Error('disk busy'))
        return {
          events: [],
          running: false,
          approval: 'full',
          page: { olderCursor: null, snapshotSeq: 0 },
        }
      },
      'thread.settings': () => ({ model: 'opus', approval: 'full' }),
      'thread.setApproval': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { mode: 'ask' } })
    await wait(FLUSH_MS)
    expect(asked('thread.setApproval')).toEqual([])

    fail = false
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    expect(asked('thread.setApproval')).toEqual([{ threadId: 'th-1', approval: 'ask' }])
    expect(latestInfo('th-1').setup?.mode).toBe('ask')
  })

  it('applies Ask picked while thread.start is in flight before sendTurn, and preserves it on failure', async () => {
    let finishStart: (value: unknown) => void = () => {}
    let rejectStart: (err: Error) => void = () => {}
    let attempt = 0
    const order: string[] = []
    const { service, asked } = harness({
      'projects.createChatFolder': () => ({
        path: 'E:/data/chats/new',
        name: 'new',
        pinned: false,
        createdAt: 9,
        chat: true as const,
      }),
      'projects.remove': () => ({}),
      'thread.start': () => {
        attempt++
        order.push(`start#${attempt}`)
        return new Promise((resolve, reject) => {
          finishStart = resolve
          rejectStart = reject
        })
      },
      'thread.setApproval': (p: { approval: string }) => {
        order.push(`setApproval:${p.approval}`)
        return {}
      },
      'thread.sendTurn': (p: { model?: string }) => {
        order.push(`sendTurn:${p.model ?? ''}`)
        return { queued: false, turnId: 't1' }
      },
    })
    await wait()
    const fullSetup = {
      agent: 'claude-code',
      model: 'opus',
      effort: 'medium',
      mode: 'full' as const,
    }
    service.handle({
      type: 'chat.send',
      chat: 'ui-new',
      parts: [{ text: 'hello' }],
      setup: fullSetup,
      cwd: '',
    })
    await wait()
    // Pick Ask first and sonnet while thread.start #1 is in flight, then fail start #1.
    service.handle({ type: 'chat.setup', chat: 'ui-new', setup: { mode: 'ask', model: 'sonnet' } })
    rejectStart(new Error('start refused'))
    await wait(FLUSH_MS)

    // Retry sending: the preserved Ask first + sonnet must be used on thread.start #2 and sendTurn.
    service.handle({
      type: 'chat.send',
      chat: 'ui-new',
      parts: [{ text: 'hello again' }],
      setup: fullSetup,
      cwd: '',
    })
    await wait()
    expect(asked('thread.start')[1]).toMatchObject({ approval: 'ask', model: 'sonnet' })

    // Also switch to auto during start #2? No: switch from full to ask on a second new chat during in-flight start.
    finishStart({ threadId: 'th-new-1' })
    await wait(FLUSH_MS)
    expect(asked('thread.sendTurn')[0]).toMatchObject({ threadId: 'th-new-1', model: 'sonnet' })
  })

  it('applies Ask first picked while thread.start is in flight before the first sendTurn runs', async () => {
    let finishStart: (value: unknown) => void = () => {}
    const order: string[] = []
    const { service } = harness({
      'projects.createChatFolder': () => ({
        path: 'E:/data/chats/new2',
        name: 'new2',
        pinned: false,
        createdAt: 9,
        chat: true as const,
      }),
      'thread.start': () =>
        new Promise((resolve) => {
          order.push('start')
          finishStart = resolve
        }),
      'thread.setApproval': (p: { approval: string }) => {
        order.push(`setApproval:${p.approval}`)
        return {}
      },
      'thread.sendTurn': () => {
        order.push('sendTurn')
        return { queued: false, turnId: 't1' }
      },
    })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-new2',
      parts: [{ text: 'hi' }],
      setup: { agent: 'claude-code', model: 'opus', effort: 'medium', mode: 'full' },
      cwd: '',
    })
    await wait()
    // User switches to Ask first AFTER thread.start was already sent with full.
    service.handle({ type: 'chat.setup', chat: 'ui-new2', setup: { mode: 'ask' } })
    finishStart({ threadId: 'th-new-2' })
    await wait(FLUSH_MS)
    expect(order).toEqual(['start', 'setApproval:ask', 'sendTurn'])
  })

  it('flushes optimistic and reverted setup separately on fast refusal (< FLUSH_MS)', async () => {
    const { service, setupHistory, latestInfo } = harness({
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'full' }),
      'thread.setApproval': () => Promise.reject(new Error('not allowed now')),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)
    const beforeCount = setupHistory('th-1').length

    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { mode: 'auto' } })
    await wait(FLUSH_MS)

    const emitted = setupHistory('th-1').slice(beforeCount)
    // Both optimistic 'auto' and reverted 'full' must be emitted (never coalesced into one).
    expect(emitted.map((s) => s.mode)).toEqual(['auto', 'full'])
    expect(latestInfo('th-1').setup?.mode).toBe('full')
  })

  it('sends explicit Ask reduction immediately without blocking behind a waiting cross-agent move', async () => {
    const order: string[] = []
    const { service, transport, asked } = harness({
      'thread.history': () => ({
        events: [{ seq: 1, event: started() }],
        running: true,
        approval: 'full',
        page: { olderCursor: null, snapshotSeq: 1 },
      }),
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'full' }),
      'thread.setApproval': (p: { approval: string }) => {
        order.push(`setApproval:${p.approval}`)
        return {}
      },
      'thread.changeProvider': (p: { provider: string; approval?: string }) => {
        order.push(`changeProvider:${p.provider}:${p.approval}`)
        return {}
      },
      'thread.sendTurn': () => {
        order.push('sendTurn')
        return { queued: false, turnId: 't2' }
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    // Pick Codex and send while Claude turn is running -> move waits on chat.atRest.
    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'full' },
    })
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'build it' }],
      setup: { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'full' },
    })
    await wait()

    // While Claude turn is STILL running, explicitly restrict access to Ask first.
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { mode: 'ask' } })
    await wait()
    expect(order).toEqual(['setApproval:ask'])

    // Now the running turn finishes: move must use 'ask', NOT stale 'full'.
    transport.emit('thread.event', { threadId: 'th-1', event: completed(), seq: 2 })
    await wait(FLUSH_MS)
    expect(order).toEqual(['setApproval:ask', 'changeProvider:codex:ask', 'sendTurn'])
    expect(asked('thread.changeProvider')[0]).toMatchObject({
      provider: 'codex',
      model: 'gpt-5.5',
      approval: 'ask',
    })
  })
})

describe('S010: Picking Cursor or Pi never loosens the current agent from Ask first', () => {
  it('holds Cursor/Pi auto mode on the pending move and restores Ask first when picking back', async () => {
    const { service, asked, latestInfo, transport } = harness({
      'thread.history': () => ({
        events: [{ seq: 1, event: started() }],
        running: true,
        approval: 'ask',
        page: { olderCursor: null, snapshotSeq: 1 },
      }),
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'ask' }),
      'thread.setApproval': () => ({}),
      'thread.setSettings': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)
    expect(latestInfo('th-1').setup).toMatchObject({ agent: 'claude-code', mode: 'ask' })

    // Composer.choose sends mode:'auto' alongside agent:'cursor' because Cursor lacks Ask first.
    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'cursor', model: 'grok-build', effort: '', mode: 'auto' },
    })
    await wait(FLUSH_MS)
    expect(asked('thread.setApproval')).toEqual([])
    expect(asked('thread.setSettings')).toEqual([])
    expect(latestInfo('th-1').setup).toMatchObject({
      agent: 'cursor',
      model: 'grok-build',
      mode: 'auto',
    })

    // A settings broadcast from the active Claude session must not wipe the pending Cursor pick.
    transport.emit('thread.settings', {
      threadId: 'th-1',
      settings: { model: 'opus', effort: 'medium', approval: 'ask' },
    })
    await wait(FLUSH_MS)
    expect(latestInfo('th-1').setup).toMatchObject({
      agent: 'cursor',
      model: 'grok-build',
      mode: 'auto',
    })

    // Switching from Cursor to Codex (which supports Ask) restores Ask first automatically.
    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'codex', model: 'gpt-5.5', effort: 'medium', mode: 'auto' },
    })
    await wait(FLUSH_MS)
    expect(asked('thread.setApproval')).toEqual([])
    expect(latestInfo('th-1').setup).toMatchObject({
      agent: 'codex',
      model: 'gpt-5.5',
      mode: 'ask',
    })

    // Picking Pi also sends no setApproval; picking Claude back restores Ask first.
    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'pi', model: 'pi-fast', effort: '', mode: 'auto' },
    })
    await wait(FLUSH_MS)
    expect(asked('thread.setApproval')).toEqual([])

    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'claude-code', model: 'opus', effort: 'medium', mode: 'auto' },
    })
    await wait(FLUSH_MS)
    expect(asked('thread.setApproval')).toEqual([])
    expect(latestInfo('th-1').setup).toMatchObject({
      agent: 'claude-code',
      model: 'opus',
      mode: 'ask',
    })
  })

  it('keeps Ask first when picking Grok, and passes auto only when actually moving to Cursor', async () => {
    const { service, asked, latestInfo } = harness({
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'ask' }),
      'thread.setApproval': () => ({}),
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'grok', model: 'grok-code', effort: '', mode: 'ask' },
    })
    await wait(FLUSH_MS)
    expect(asked('thread.setApproval')).toEqual([])
    expect(latestInfo('th-1').setup).toMatchObject({ agent: 'grok', mode: 'ask' })

    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'cursor', model: 'grok-build', effort: '', mode: 'auto' },
    })
    await wait(FLUSH_MS)
    expect(asked('thread.setApproval')).toEqual([])

    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'run on cursor' }],
      setup: latestInfo('th-1').setup!,
    })
    await wait(FLUSH_MS)
    expect(asked('thread.setApproval')).toEqual([])
    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({
        threadId: 'th-1',
        provider: 'cursor',
        model: 'grok-build',
        approval: 'auto',
      }),
    ])
  })
})

describe('S033: Continue on other account never sends on the full account when move fails', () => {
  it('aborts Continue and hands it back when changeProvider is refused due to a held queue', async () => {
    const { service, asked, of, latestInfo } = harness({
      'thread.queue': () => ({
        items: [{ id: 'q-1', text: 'held follow-up', attachments: [], createdAt: 10 }],
        canSteer: false,
        held: true,
      }),
      'thread.changeProvider': () =>
        Promise.reject(new Error('Send or remove the queued prompts before the chat moves.')),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    // Exact LimitCard sequence: chat.setup { account } immediately followed by chat.send(CONTINUE).
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'work' } })
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'Continue where you left off.' }],
      setup: latestInfo('th-1').setup!,
    })
    await wait(FLUSH_MS)

    expect(asked('thread.changeProvider')).toHaveLength(1)
    expect(asked('thread.sendTurn')).toEqual([])
    expect(of('chat.draft')).toEqual([
      expect.objectContaining({
        chat: 'th-1',
        parts: [{ text: 'Continue where you left off.' }],
      }),
    ])
    expect(latestInfo('th-1').account).toBe('default')

    // After the refusal settles, a later normal send is not stuck.
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'normal message' }],
      setup: latestInfo('th-1').setup!,
    })
    await wait(FLUSH_MS)
    expect(asked('thread.sendTurn')).toHaveLength(1)
  })

  it('sends Continue on the new account when changeProvider succeeds', async () => {
    const order: string[] = []
    const { service, latestInfo } = harness({
      'thread.changeProvider': (p: { accountId?: string }) => {
        order.push(`move:${p.accountId}`)
        return {}
      },
      'thread.sendTurn': (p: { text: string }) => {
        order.push(`send:${p.text}`)
        return { queued: false, turnId: 't2' }
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'work' } })
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'Continue where you left off.' }],
      setup: latestInfo('th-1').setup!,
    })
    await wait(FLUSH_MS)

    expect(order).toEqual(['move:work', 'send:Continue where you left off.'])
    expect(latestInfo('th-1').account).toBe('work')
  })
})

describe('S035: Pending cross-agent move stays intact for PlanCard, remounts, and queued turns', () => {
  it('reports pending agent+model+effort in info.setup so PlanCard Build moves and keeps model', async () => {
    const { service, asked, latestInfo } = harness({
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { plan: true } })
    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'ask' },
    })
    await wait(FLUSH_MS)

    // info.setup carries matching agent + model + effort (fixes remounting Composer too).
    expect(latestInfo('th-1').setup).toEqual({
      agent: 'codex',
      model: 'gpt-5.5',
      effort: 'high',
      mode: 'ask',
      plan: true,
    })

    // Exact PlanCard.build() sequence: clear plan, send with { ...info.setup, plan: false }.
    const buildSetup = { ...latestInfo('th-1').setup!, plan: false }
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { plan: false } })
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'Go ahead and build the plan.' }],
      setup: buildSetup,
    })
    await wait(FLUSH_MS)

    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({
        threadId: 'th-1',
        provider: 'codex',
        model: 'gpt-5.5',
        effort: 'high',
        approval: 'ask',
      }),
    ])
    expect(asked('thread.sendTurn')).toEqual([
      expect.objectContaining({
        threadId: 'th-1',
        model: 'gpt-5.5',
        effort: 'high',
      }),
    ])
  })

  it('waits for running turn AND unheld queued prompts before moving, and never hangs on held queues', async () => {
    const order: string[] = []
    const { service, transport, asked } = harness({
      'thread.history': () => ({
        events: [{ seq: 1, event: started('t1') }],
        running: true,
        page: { olderCursor: null, snapshotSeq: 1 },
      }),
      'thread.queue': () => ({
        items: [{ id: 'q-a', text: 'A', attachments: [], createdAt: 10 }],
        canSteer: false,
        held: false,
      }),
      'thread.changeProvider': () => {
        order.push('move')
        return {}
      },
      'thread.sendTurn': (p: { text: string }) => {
        order.push(`send:${p.text}`)
        return { queued: false, turnId: 't3' }
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'B' }],
      setup: { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'ask' },
    })
    await wait()
    expect(order).toEqual([])

    // T1 finishes, but unheld prompt A is still queued -> must NOT call changeProvider yet!
    transport.emit('thread.event', { threadId: 'th-1', event: completed('t1'), seq: 2 })
    await wait(FLUSH_MS)
    expect(asked('thread.changeProvider')).toEqual([])

    // Server dequeues A (gap before turn.started of t2) -> away still has q-a -> keep waiting!
    transport.emit('thread.queue', {
      threadId: 'th-1',
      items: [],
      canSteer: false,
      held: false,
    })
    await wait(FLUSH_MS)
    expect(asked('thread.changeProvider')).toEqual([])

    // T2 starts for A, then completes -> now move and send B!
    transport.emit('thread.event', { threadId: 'th-1', event: started('t2'), seq: 3 })
    await wait()
    expect(asked('thread.changeProvider')).toEqual([])
    transport.emit('thread.event', { threadId: 'th-1', event: completed('t2'), seq: 4 })
    await wait(FLUSH_MS)
    expect(order).toEqual(['move', 'send:B'])
  })

  it('retries cleanly when changeProvider hits a transient dequeue gap before turn.started', async () => {
    let attempts = 0
    let serverRunning = true
    const { service, transport, asked } = harness({
      'thread.history': (p: { afterSeq?: number }) => {
        if (p.afterSeq !== undefined) return { events: [], running: serverRunning }
        return { events: [], running: false, page: { olderCursor: null, snapshotSeq: 0 } }
      },
      'thread.changeProvider': () => {
        attempts++
        if (attempts === 1) {
          return Promise.reject(
            new Error('Wait for the current turn to finish, or stop it, before the chat moves.'),
          )
        }
        return {}
      },
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'B' }],
      setup: { agent: 'codex', model: 'gpt-5.5', effort: '', mode: 'ask' },
    })
    await wait(20)
    expect(attempts).toBe(1)

    // The server turn starts and finishes -> move retries and succeeds.
    transport.emit('thread.event', { threadId: 'th-1', event: started('t1'), seq: 1 })
    serverRunning = false
    transport.emit('thread.event', { threadId: 'th-1', event: completed('t1'), seq: 2 })
    await wait(FLUSH_MS)

    expect(attempts).toBe(2)
    expect(asked('thread.sendTurn')).toHaveLength(1)
  })

  it('refuses a cross-agent move immediately without hanging when the server queue is held', async () => {
    const { service, asked, of } = harness({
      'thread.queue': () => ({
        items: [{ id: 'q-held', text: 'held', attachments: [], createdAt: 10 }],
        canSteer: false,
        held: true,
      }),
      'thread.changeProvider': () =>
        Promise.reject(new Error('Send or remove the queued prompts before the chat moves.')),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'move now' }],
      setup: { agent: 'codex', model: 'gpt-5.5', effort: '', mode: 'ask' },
    })
    await wait(FLUSH_MS)

    expect(asked('thread.changeProvider')).toHaveLength(1)
    expect(asked('thread.sendTurn')).toEqual([])
    expect(of('chat.draft')).toHaveLength(1)
  })

  it('keeps a pending cross-agent move when a send omits setup.agent', async () => {
    const { service, asked } = harness({
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'ask' },
    })
    await wait()

    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'go' }],
      setup: { agent: '', model: '', effort: '', mode: 'ask' },
    })
    await wait(FLUSH_MS)

    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ provider: 'codex', model: 'gpt-5.5', effort: 'high' }),
    ])
    expect(asked('thread.sendTurn')).toEqual([
      expect.objectContaining({ model: 'gpt-5.5', effort: 'high' }),
    ])
  })
})

describe('S036: Reconciles chat moved on another device (phone) and after lost move replies', () => {
  it('updates source, capabilities, account, and setup when phone moves chat to Claude Code', async () => {
    let currentProjects: Projects = [
      {
        path: 'E:/work/app',
        name: 'app',
        pinned: false,
        createdAt: 1,
        sessions: [
          makeSession({
            id: 'th-1',
            provider: 'codex',
            model: 'gpt-5.5',
            accountId: 'default',
            lastActiveAt: 300,
            status: 'idle',
          }),
        ],
      },
    ]
    let currentSettings: ResultOf<'thread.settings'> = {
      model: 'gpt-5.5',
      effort: 'high',
      approval: 'ask',
    }
    const { service, transport, projects, asked, latestInfo } = harness({
      'projects.list': () => ({ projects: currentProjects }),
      'thread.settings': () => currentSettings,
      'thread.changeProvider': () => Promise.reject(new Error('The chat already runs there.')),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)
    expect(latestInfo('th-1').setup).toMatchObject({
      agent: 'codex',
      model: 'gpt-5.5',
      effort: 'high',
    })

    // Phone moves the chat to Claude Code (opus, work account).
    currentProjects = [
      {
        path: 'E:/work/app',
        name: 'app',
        pinned: false,
        createdAt: 1,
        sessions: [
          makeSession({
            id: 'th-1',
            provider: 'claude-code',
            model: 'opus',
            accountId: 'work',
            lastActiveAt: 400,
            status: 'idle',
          }),
        ],
      },
    ]
    currentSettings = { model: 'opus', effort: 'medium', approval: 'ask' }
    await projects.refresh()
    await wait(FLUSH_MS)

    expect(latestInfo('th-1').setup).toMatchObject({
      agent: 'claude-code',
      model: 'opus',
      effort: 'medium',
    })
    expect(latestInfo('th-1').account).toBe('work')

    // Sending from Mac now goes straight to Claude Code without triggering changeProvider.
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'from Mac' }],
      setup: latestInfo('th-1').setup!,
    })
    await wait(FLUSH_MS)
    expect(asked('thread.changeProvider')).toEqual([])
    expect(asked('thread.sendTurn')).toEqual([
      expect.objectContaining({ threadId: 'th-1', model: 'opus', effort: 'medium' }),
    ])

    // Also verify a live provider notice reconciles even before projects.changed arrives,
    // while keeping a newer local pending move separate.
    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'cursor', model: 'grok-build', effort: '', mode: 'auto' },
    })
    await wait()
    transport.emit('thread.event', {
      threadId: 'th-1',
      seq: 5,
      event: {
        type: 'item.completed',
        item: {
          id: 'n-phone',
          turnId: '',
          type: 'notice',
          status: 'completed',
          createdAt: 500,
          notice: { kind: 'provider', provider: 'codex', model: 'gpt-5.4' },
        },
      },
    })
    await wait(FLUSH_MS)
    // Newer local pick (cursor) stays overlaid while chat.source reconciled to codex.
    expect(latestInfo('th-1').setup).toMatchObject({
      agent: 'cursor',
      model: 'grok-build',
      mode: 'auto',
    })
  })

  it('reconciles source after a lost/indeterminate thread.changeProvider reply', async () => {
    let currentProjects: Projects = [
      {
        path: 'E:/work/app',
        name: 'app',
        pinned: false,
        createdAt: 1,
        sessions: [
          makeSession({
            id: 'th-1',
            provider: 'codex',
            model: 'gpt-5.5',
            lastActiveAt: 300,
            status: 'idle',
          }),
        ],
      },
    ]
    let currentSettings: ResultOf<'thread.settings'> = { model: 'gpt-5.5', approval: 'ask' }
    const { service, asked, latestInfo } = harness({
      'projects.list': () => ({ projects: currentProjects }),
      'thread.settings': () => currentSettings,
      'thread.changeProvider': () => {
        // Server actually moved the thread, but the reply timed out before reaching Mac.
        currentSettings = { model: 'opus', approval: 'ask' }
        currentProjects = [
          {
            path: 'E:/work/app',
            name: 'app',
            pinned: false,
            createdAt: 1,
            sessions: [
              makeSession({
                id: 'th-1',
                provider: 'claude-code',
                model: 'opus',
                lastActiveAt: 350,
                status: 'idle',
              }),
            ],
          },
        ]
        const lost = new Error('Request timed out')
        lost.name = 'IndeterminateRequestError'
        return Promise.reject(lost)
      },
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'first try' }],
      setup: { agent: 'claude-code', model: 'opus', effort: '', mode: 'ask' },
    })
    await wait(FLUSH_MS)

    // Reconciled from server list -> retrying sends straight to Claude without another move!
    expect(latestInfo('th-1').setup).toMatchObject({ agent: 'claude-code', model: 'opus' })
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'retry' }],
      setup: latestInfo('th-1').setup!,
    })
    await wait(FLUSH_MS)
    expect(asked('thread.changeProvider')).toHaveLength(1)
    expect(asked('thread.sendTurn')).toHaveLength(1)
  })
})

describe('S037: Pending cross-agent model survives permission changes and thread.settings broadcasts', () => {
  it('keeps Codex model and effort across setApproval and settings broadcast, then moves on send', async () => {
    const { service, transport, asked, latestInfo } = harness({
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'ask' }),
      'thread.setApproval': () => {
        // Server broadcasts its saved (Claude) settings with the new approval.
        transport.emit('thread.settings', {
          threadId: 'th-1',
          settings: { model: 'opus', effort: 'medium', approval: 'full' },
        })
        return {}
      },
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    // Pick Codex GPT-5.5 (high), then switch access to Full access.
    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'ask' },
    })
    await wait(FLUSH_MS)
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { mode: 'full' } })
    await wait(FLUSH_MS)

    expect(asked('thread.setApproval')).toEqual([{ threadId: 'th-1', approval: 'full' }])
    expect(latestInfo('th-1').setup).toEqual({
      agent: 'codex',
      model: 'gpt-5.5',
      effort: 'high',
      mode: 'full',
    })

    // Sending now moves to Codex with GPT-5.5, high effort, and Full access.
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'ship it' }],
      setup: latestInfo('th-1').setup!,
    })
    await wait(FLUSH_MS)
    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({
        threadId: 'th-1',
        provider: 'codex',
        model: 'gpt-5.5',
        effort: 'high',
        approval: 'full',
      }),
    ])
    expect(asked('thread.sendTurn')).toEqual([
      expect.objectContaining({
        threadId: 'th-1',
        model: 'gpt-5.5',
        effort: 'high',
      }),
    ])
  })
})
