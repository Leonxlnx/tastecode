import type { ChatInfo, ChatItem, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import {
  FORM_REPLY_PREFIX,
  PASSED_ON_PREFIX,
  type DomainEvent,
  type Item,
  type MethodName,
  type ResultOf,
} from '../core/dev'
import { createProjectsStore } from '../core/projects'
import type { Kept, RosterStore, Source } from '../core/types'
import { COMMAND_HOLDS_MS } from '../shell/background'
import { AWAY_MS, createChatService, FLUSH_MS, picks, STARTED_MS, firstWords } from './service'

type Projects = ResultOf<'projects.list'>['projects']

const session = (over: Partial<Projects[number]['sessions'][number]> & { id: string }) => ({
  title: 'A chat',
  provider: 'codex' as const,
  createdAt: 100,
  running: false,
  ...over,
})

const PROJECTS: Projects = [
  {
    path: 'E:/work/app',
    name: 'app',
    pinned: false,
    createdAt: 1,
    sessions: [
      session({ id: 'th-1', title: 'First', lastActiveAt: 300, status: 'idle' }),
      session({ id: 'th-2', title: 'Second', lastActiveAt: 200, status: 'working', running: true }),
      session({
        id: 'th-old',
        title: 'Put away',
        lifecycle: { state: 'settled', settledAt: 5, reason: 'manual' },
      }),
    ],
  },
  {
    path: 'E:/data/chats/2026-12-08-quiet-fox',
    name: 'quiet fox',
    pinned: false,
    createdAt: 2,
    chat: true,
    sessions: [
      session({ id: 'th-3', title: 'No folder', provider: 'claude-code', status: 'ready' }),
    ],
  },
]

const SOURCES: Source[] = (['codex', 'claude-code'] as const).map((provider) => ({
  id: provider,
  ref: { provider },
  name: provider === 'codex' ? 'Codex' : 'Claude Code',
  installed: true,
  auth: 'authenticated',
  capabilities: {
    steer: false,
    fork: false,
    interrupt: true,
    reasoningItems: true,
    approvals: true,
    images: true,
  },
  models: [],
  modelsState: 'ready',
}))

const roster: RosterStore = {
  known: true,
  sources: () => SOURCES,
  source: (id) => SOURCES.find((one) => one.id === id),
  defaults: () => ({ source: 'codex', model: '' }),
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

const started = (id = 't1'): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'th-1', status: 'running', createdAt: 1000 },
})
const text = (
  id: string,
  words: string,
  status: 'started' | 'completed' = 'completed',
): DomainEvent => ({
  type: status === 'started' ? 'item.started' : 'item.completed',
  item: {
    id,
    turnId: 't1',
    type: 'message',
    role: 'assistant',
    status,
    text: words,
    createdAt: 1001,
  },
})

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

/** A roster whose agents' list has not come yet: `arrive()` brings it, as the server's
    answer to `providers.list` does after a start. */
function lateRoster(): RosterStore & { arrive(): void } {
  let known = false
  const listeners = new Set<() => void>()
  return {
    get known() {
      return known
    },
    sources: () => (known ? SOURCES : []),
    source: (id) => (known ? SOURCES.find((one) => one.id === id) : undefined),
    defaults: () => (known ? { source: 'codex', model: '' } : undefined),
    activeAccount: () => undefined,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    arrive() {
      known = true
      for (const listener of listeners) listener()
    },
  }
}

function engine(
  answers: Answers = {},
  kept = memory(),
  sources: RosterStore = roster,
  onTurnFailed?: (source: string, account: string | undefined) => void,
) {
  const base: Answers = {
    'projects.list': () => ({ projects: PROJECTS }),
    'thread.history': () => ({
      events: [],
      running: false,
      page: { olderCursor: null, snapshotSeq: 0 },
    }),
    'thread.settings': () => ({}),
    'thread.queue': () => ({ items: [], canSteer: false }),
    'thread.rename': () => ({}),
    'backgroundModel.generateTitle': () => ({ title: 'Named', applied: true }),
  }
  const all = { ...base, ...answers }
  const resolver: TestRequestResolver = (method, params) => {
    const answer = all[method]
    if (!answer) throw new Error(`Unhandled test request: ${method}`)
    return answer(params as never)
  }
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const projects = createProjectsStore(connection)
  const out: HostMessage[] = []
  const service = createChatService({
    connection,
    projects,
    roster: sources,
    emit: (m) => out.push(m),
    kept,
    ...(onTurnFailed ? { onTurnFailed } : {}),
  })
  const of = <T extends HostMessage['type']>(type: T) =>
    out.filter((message): message is Extract<HostMessage, { type: T }> => message.type === type)
  const asked = (method: MethodName) =>
    transport.requests.filter((one) => one.method === method).map((one) => one.params)
  return { transport, service, out, of, asked, kept }
}

/** Lets what's waiting happen: answers on their way, and the timers up to `ms`. */
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the first name of a chat', () => {
  it('ends with a whole word', () => {
    const asked = 'Run exactly this command with the Bash tool in the foreground and wait for it'
    expect(firstWords(asked)).toBe('Run exactly this command with the Bash tool in the foreground')
    expect(firstWords('Fix the queue,\n  then\ttell me')).toBe('Fix the queue, then tell me')
    expect(firstWords(`${'word '.repeat(12)}one, two`)).toBe(`${'word '.repeat(12)}one`)
  })

  it('cuts an address where it must, and no emoji in two', () => {
    expect(firstWords('x'.repeat(80))).toBe('x'.repeat(64))
    expect(firstWords(`${'x'.repeat(63)}🌊${'x'.repeat(9)}`)).toBe('x'.repeat(63))
  })
})

describe('a second window of the app', () => {
  it('lists a side chat the other one started as a side chat, under the same id', async () => {
    const kept = memory()
    const heard: ((key: string | null) => void)[] = []
    const main = engine({}, { ...kept, onWritten: (listener) => void heard.push(listener) })
    main.service.handle({ type: 'chat.watch' })
    await wait()
    expect(
      main
        .of('chat.list')
        .at(-1)
        ?.chats.map((chat) => chat.id),
    ).toContain('th-2')

    const side = engine(
      { 'thread.start': () => ({ threadId: 'th-2' }), 'thread.sendTurn': () => ({}) },
      kept,
    )
    side.service.handle({ type: 'chat.watch' })
    await wait()
    side.service.handle({
      type: 'chat.send',
      chat: 'ui-side',
      parts: [{ text: 'What is this folder?' }],
      setup: { agent: 'codex', model: 'gpt-5.5', effort: 'low', mode: 'ask' },
      cwd: 'E:/work/app',
      kind: 'side',
    })
    await wait()
    for (const listener of heard) listener('tastecode.ui.chatKinds')
    await wait()
    const chats = main.of('chat.list').at(-1)!.chats
    expect(chats.find((chat) => chat.id === 'ui-side')?.kind).toBe('side')
    expect(chats.some((chat) => chat.id === 'th-2')).toBe(false)
  })
})

describe('chat.watch', () => {
  it('lists the server’s chats, newest first, once the projects are known', async () => {
    const { service, of } = engine()
    service.handle({ type: 'chat.watch' })
    expect(of('chat.list')).toEqual([])
    await wait()
    expect(of('chat.list').at(-1)?.chats).toEqual([
      {
        id: 'th-1',
        title: 'First',
        cwd: 'E:/work/app',
        agent: 'codex',
        created: 100,
        updated: 300,
        state: 'idle',
        unread: false,
        pinned: false,
        archived: false,
      },
      {
        id: 'th-2',
        title: 'Second',
        cwd: 'E:/work/app',
        agent: 'codex',
        created: 100,
        updated: 200,
        state: 'running',
        activity: 'working',
        unread: false,
        pinned: false,
        archived: false,
      },
      // Put away: listed, as archived (places.ts).
      {
        id: 'th-old',
        title: 'Put away',
        cwd: 'E:/work/app',
        agent: 'codex',
        created: 100,
        updated: 100,
        state: 'idle',
        unread: false,
        pinned: false,
        archived: true,
      },
      {
        id: 'th-3',
        title: 'No folder',
        cwd: '',
        agent: 'claude-code',
        created: 100,
        updated: 100,
        state: 'idle',
        unread: true,
        work: 'E:/data/chats/2026-12-08-quiet-fox',
        pinned: false,
        archived: false,
      },
    ])
  })

  it('says what a chat goes on with after its turn, and by itself when a command grew old', async () => {
    const rests = session({
      id: 'th-rests',
      background: {
        agents: 0,
        commands: 1,
        since: 5,
        newestCommandAt: Date.now() - COMMAND_HOLDS_MS + 60_000,
      },
      lostBackground: { count: 1, names: ['pnpm test'] },
      writingBeside: ['th-1'],
    })
    const { service, of, asked } = engine({
      'projects.list': () => ({
        projects: [{ ...PROJECTS[0]!, sessions: [...PROJECTS[0]!.sessions, rests] }],
      }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    const listed = () =>
      of('chat.list')
        .at(-1)
        ?.chats.find((chat) => chat.id === 'th-rests')
    expect(listed()).toMatchObject({
      background: { agents: 0, commands: 1, since: 5, busy: true },
      lost: { count: 1, names: ['pnpm test'] },
      beside: ['th-1'],
    })
    const reads = asked('projects.list').length
    await wait(61_000)
    expect(listed()?.background?.busy).toBe(false)
    expect(asked('projects.list')).toHaveLength(reads)
  })

  it('lists a chat the server settled by itself as not put away, one you archived as archived', async () => {
    const quiet = session({
      id: 'th-quiet',
      title: 'Quiet for days',
      lifecycle: { state: 'settled', settledAt: 5, reason: 'inactivity' },
    })
    const { service, of } = engine({
      'projects.list': () => ({
        projects: [{ ...PROJECTS[0]!, sessions: [...PROJECTS[0]!.sessions, quiet] }],
      }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    // The sidebar keeps archived chats on their own shelf (places.ts): listed, marked archived.
    const chats = of('chat.list').at(-1)?.chats ?? []
    expect(chats.find((chat) => chat.id === 'th-quiet')?.archived).toBe(false)
    expect(chats.find((chat) => chat.id === 'th-old')?.archived).toBe(true)
  })

  it('tells the agents when an open chat’s turn failed, so its sign-in is read again', async () => {
    const failed: Array<[string, string | undefined]> = []
    const { service, transport } = engine({}, memory(), roster, (source, account) =>
      failed.push([source, account]),
    )
    service.handle({ type: 'chat.watch' })
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      seq: 2,
    })
    await wait()
    expect(failed).toEqual([])
    transport.emit('thread.event', { threadId: 'th-1', event: started('t2'), seq: 3 })
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't2', status: 'failed' },
      seq: 4,
    })
    await wait()
    expect(failed).toEqual([['codex', undefined]])
  })

  it('follows a chat’s events between two reads of the list', async () => {
    const { service, of, transport } = engine()
    service.handle({ type: 'chat.watch' })
    await wait()
    const state = () =>
      of('chat.list')
        .at(-1)
        ?.chats.find((chat) => chat.id === 'th-1')
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    await wait()
    expect(state()).toMatchObject({ state: 'running' })
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'approval.requested', request: { id: 'a', kind: 'command', createdAt: 1 } },
      seq: 2,
    })
    await wait()
    expect(state()).toMatchObject({ state: 'waiting' })
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      seq: 3,
    })
    await wait()
    expect(state()).toMatchObject({ state: 'idle', unread: true })
    service.handle({ type: 'chat.read', chat: 'th-1', unread: false })
    await wait()
    expect(state()).toMatchObject({ unread: false })
  })

  it('tells the server a chat is read when its turn ended while the window looked at it', async () => {
    // Like the server: every turn's end counts the chat unread there, and reading the chat's
    // log counts it read. No list change is announced for either.
    let unread = false
    const answers: Answers = {
      'projects.list': () => ({
        projects: PROJECTS.map((project) => ({
          ...project,
          sessions: project.sessions.map((one) =>
            one.id === 'th-1'
              ? { ...one, unread, status: unread ? ('ready' as const) : ('idle' as const) }
              : one,
          ),
        })),
      }),
      'thread.history': () => {
        unread = false
        return { events: [], running: false }
      },
    }
    const { service, transport, kept } = engine(answers)
    service.handle({ type: 'chat.watch' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    await wait()
    unread = true
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      seq: 2,
    })
    await wait()
    service.handle({ type: 'chat.read', chat: 'th-1', unread: false })
    await wait()
    expect(unread).toBe(false)
    // The next start lists it as read.
    const again = engine(answers, kept)
    again.service.handle({ type: 'chat.watch' })
    await wait()
    expect(
      again
        .of('chat.list')
        .at(-1)
        ?.chats.find((chat) => chat.id === 'th-1'),
    ).toMatchObject({ unread: false })
  })

  it('reads a chat whose messages only wait (held after a Stop) as at rest, not running', async () => {
    // After a Stop the server holds what was queued until the user sends again, and its list
    // then says `queued` for the chat: no turn runs, so there is nothing to stop.
    let listed = PROJECTS
    const { service, of, transport } = engine({ 'projects.list': () => ({ projects: listed }) })
    service.handle({ type: 'chat.watch' })
    await wait()
    const state = () =>
      of('chat.list')
        .at(-1)
        ?.chats.find((chat) => chat.id === 'th-1')
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    await wait()
    expect(state()).toMatchObject({ state: 'running' })
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'interrupted' },
      seq: 2,
    })
    await wait()
    expect(state()).toMatchObject({ state: 'idle' })
    listed = PROJECTS.map((project) => ({
      ...project,
      sessions: project.sessions.map((one) =>
        one.id === 'th-1' ? { ...one, status: 'queued' as const } : one,
      ),
    }))
    transport.emit('projects.changed', {})
    await wait(1000)
    expect(state()).toMatchObject({ state: 'idle', activity: 'queued' })
  })

  it('keeps a chat at rest after its turn ended when the list it holds was read while it ran', async () => {
    // A scheduled run's chat is renamed while its first turn runs, so the list every window
    // holds says the chat is working; the server announces nothing when the turn ends.
    let listed = PROJECTS
    const { service, of, transport } = engine({ 'projects.list': () => ({ projects: listed }) })
    service.handle({ type: 'chat.watch' })
    await wait()
    const state = () =>
      of('chat.list')
        .at(-1)
        ?.chats.find((chat) => chat.id === 'th-1')
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    listed = PROJECTS.map((project) => ({
      ...project,
      sessions: project.sessions.map((one) =>
        one.id === 'th-1' ? { ...one, status: 'working' as const, running: true } : one,
      ),
    }))
    transport.emit('projects.changed', {})
    await wait(1000)
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      seq: 2,
    })
    await wait()
    expect(state()).toMatchObject({ state: 'idle', unread: true })
    // Anything that shows the list again without reading it (another chat read here) must
    // not bring back the running state the list held.
    service.handle({ type: 'chat.read', chat: 'th-3', unread: false })
    await wait(1000)
    expect(state()).toMatchObject({ state: 'idle', unread: true })
    expect(state()?.activity).toBeUndefined()
    // A list read after the turn ended is the server's word again.
    listed = PROJECTS.map((project) => ({
      ...project,
      sessions: project.sessions.map((one) =>
        one.id === 'th-1' ? { ...one, status: 'ready' as const, unread: true } : one,
      ),
    }))
    transport.emit('projects.changed', {})
    await wait(1000)
    expect(state()).toMatchObject({ state: 'idle', unread: true })
  })

  it('keeps a chat at rest when its turn ended between hearing a list change and showing it', async () => {
    const { service, of, transport } = engine({
      'projects.list': () => ({ projects: PROJECTS, revision: 7 }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    const state = () =>
      of('chat.list')
        .at(-1)
        ?.chats.find((chat) => chat.id === 'th-1')
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    await wait()
    // A change made while the turn ran is heard; the turn ends before the list shows it.
    const working = session({
      id: 'th-1',
      title: 'First',
      lastActiveAt: 300,
      status: 'working',
      running: true,
    })
    transport.emit('projects.changed', {
      revision: 8,
      sessions: [{ path: 'E:/work/app', update: [working] }],
    })
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      seq: 2,
    })
    await wait(1000)
    expect(state()).toMatchObject({ state: 'idle' })
  })

  it('keeps a chat at rest when a later change is about another chat', async () => {
    const { service, of, transport } = engine({
      'projects.list': () => ({ projects: PROJECTS, revision: 7 }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    const state = () =>
      of('chat.list')
        .at(-1)
        ?.chats.find((chat) => chat.id === 'th-1')
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    await wait()
    // The scheduled chat is renamed while its turn runs: its record says it works.
    transport.emit('projects.changed', {
      revision: 8,
      sessions: [
        {
          path: 'E:/work/app',
          update: [
            session({
              id: 'th-1',
              title: 'Renamed',
              lastActiveAt: 300,
              status: 'working',
              running: true,
            }),
          ],
        },
      ],
    })
    await wait(1000)
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      seq: 2,
    })
    await wait()
    expect(state()).toMatchObject({ state: 'idle' })
    // Then another chat changes (renamed here): nothing new about th-1.
    transport.emit('projects.changed', {
      revision: 9,
      sessions: [
        {
          path: 'E:/work/app',
          update: [
            session({
              id: 'th-2',
              title: 'Second, renamed',
              lastActiveAt: 200,
              status: 'working',
              running: true,
            }),
          ],
        },
      ],
    })
    await wait(1000)
    expect(
      of('chat.list')
        .at(-1)
        ?.chats.find((chat) => chat.id === 'th-2')?.title,
    ).toBe('Second, renamed')
    expect(state()).toMatchObject({ state: 'idle' })
    expect(state()?.activity).toBeUndefined()
  })
})

describe('chat.open', () => {
  it('answers with the chat’s history, then its events a few at a time', async () => {
    const { service, of, transport, asked } = engine({
      'thread.history': () => ({
        events: [
          { seq: 1, event: started() },
          { seq: 2, event: text('m1', 'Hello') },
          {
            seq: 3,
            event: { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 2000 },
          },
        ],
        running: false,
        approval: 'auto',
        page: { olderCursor: null, snapshotSeq: 3 },
      }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(asked('thread.history')).toEqual([{ threadId: 'th-1', page: { turnLimit: 30 } }])
    const [history] = of('chat.history')
    expect(history?.items).toEqual([
      { id: 'm1', kind: 'text', text: 'Hello' },
      { id: 'turn:t1', kind: 'turn', state: 'done', ms: 1000, ended: 2000, files: [] },
    ])
    expect(history?.info.setup).toEqual({ agent: 'codex', model: '', effort: '', mode: 'auto' })
    expect(history?.info.can).toEqual({
      edit: false,
      fork: false,
      stop: true,
      questions: false,
      images: true,
    })

    transport.emit('thread.event', { threadId: 'th-1', event: started('t2'), seq: 4 })
    transport.emit('thread.event', { threadId: 'th-1', event: text('m2', '', 'started'), seq: 5 })
    for (const [index, piece] of ['a', 'b', 'c'].entries())
      transport.emit('thread.event', {
        threadId: 'th-1',
        event: { type: 'item.delta', turnId: 't2', itemId: 'm2', textDelta: piece },
        seq: 6 + index,
      })
    expect(of('chat.events')).toEqual([])
    await wait(FLUSH_MS)
    const batches = of('chat.events')
    expect(batches).toHaveLength(1)
    // The three pieces went as one.
    expect(batches[0]?.events.at(-1)).toEqual({ add: 'm2', text: 'abc' })
  })

  it('puts a check that an older page holds on its turn, which is on the page before', async () => {
    const turn = (id: string, seq: number) => [
      { seq, event: started(id) },
      {
        seq: seq + 1,
        event: {
          type: 'turn.completed' as const,
          turnId: id,
          status: 'completed' as const,
          completedAt: 2000,
        },
      },
    ]
    const check: DomainEvent = {
      type: 'item.completed',
      item: {
        id: 'c1',
        turnId: 't1',
        type: 'tool_call',
        status: 'completed',
        createdAt: 3000,
        subagent: { id: 'a1', state: 'completed', provider: 'codex', check: true, summary: 'One.' },
      },
    }
    const pages = {
      newest: { events: turn('t3', 6), olderCursor: 'middle' },
      middle: { events: [...turn('t2', 3), { seq: 5, event: check }], olderCursor: 'first' },
      first: { events: turn('t1', 1), olderCursor: null },
    }
    const { service, of } = engine({
      'thread.history': ({ page }: { page?: { before?: keyof typeof pages } }) => {
        const { events, olderCursor } = pages[page?.before ?? 'newest']
        return { events, running: false, page: { olderCursor, snapshotSeq: 7 } }
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    for (let page = 0; page < 2; page += 1) {
      service.handle({ type: 'chat.older', chat: 'th-1' })
      await wait()
    }
    const items = of('chat.history').at(-1)?.items ?? []
    expect(items.map((item) => item.id)).toEqual(['turn:t1', 'turn:t2', 'turn:t3'])
    expect(items[0]).toMatchObject({ checks: [{ id: 'c1', state: 'done', report: 'One.' }] })
  })

  it('takes events that came while the history was read, once', async () => {
    let answer: (value: unknown) => void = () => {}
    const { service, of, transport } = engine({
      'thread.history': () => new Promise((resolve) => (answer = resolve)),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', event: text('m1', 'old'), seq: 2 })
    transport.emit('thread.event', { threadId: 'th-1', event: text('m2', 'new'), seq: 3 })
    answer({
      events: [
        { seq: 1, event: started() },
        { seq: 2, event: text('m1', 'from the log') },
      ],
      running: true,
      page: { olderCursor: null, snapshotSeq: 2 },
    })
    await wait()
    expect(of('chat.history')[0]?.items).toEqual([
      { id: 'm1', kind: 'text', text: 'from the log' },
      { id: 'm2', kind: 'text', text: 'new' },
    ])
  })

  it('opens a long chat with its newest turns, and brings earlier ones when asked', async () => {
    const turn = (n: number, seq: number) => [
      {
        seq,
        event: {
          type: 'turn.started' as const,
          turn: { id: `t${n}`, threadId: 'th-1', status: 'running' as const, createdAt: n * 1000 },
        },
      },
      {
        seq: seq + 1,
        event: {
          type: 'item.completed' as const,
          item: {
            id: `u${n}`,
            turnId: `t${n}`,
            type: 'message' as const,
            role: 'user' as const,
            status: 'completed' as const,
            text: `question ${n}`,
            createdAt: n * 1000,
          },
        },
      },
      {
        seq: seq + 2,
        event: {
          type: 'item.completed' as const,
          item: {
            id: `m${n}`,
            turnId: `t${n}`,
            type: 'message' as const,
            role: 'assistant' as const,
            status: 'completed' as const,
            text: `answer ${n}`,
            createdAt: n * 1000,
          },
        },
      },
      {
        seq: seq + 3,
        event: {
          type: 'turn.completed' as const,
          turnId: `t${n}`,
          status: 'completed' as const,
          completedAt: n * 1000 + 500,
        },
      },
    ]
    const { service, of, asked } = engine({
      'thread.history': (params: { page?: { before?: string } }) =>
        params.page?.before === 'older-1'
          ? { events: turn(1, 1), running: false, page: { olderCursor: null, snapshotSeq: 8 } }
          : {
              events: turn(2, 5),
              running: false,
              page: { olderCursor: 'older-1', snapshotSeq: 8 },
            },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const first = of('chat.history')[0]
    expect(first?.items.map((item) => item.id)).toEqual(['u2', 'm2', 'turn:t2'])
    expect(first?.info.older).toBe(true)
    service.handle({ type: 'chat.older', chat: 'th-1' })
    await wait()
    expect(asked('thread.history').at(-1)).toEqual({
      threadId: 'th-1',
      page: { before: 'older-1', turnLimit: 30 },
    })
    const whole = of('chat.history')[1]
    expect(whole?.items.map((item) => item.id)).toEqual([
      'u1',
      'm1',
      'turn:t1',
      'u2',
      'm2',
      'turn:t2',
    ])
    expect(whole?.info).toMatchObject({ older: false, turns: 2, worked: 1000 })
    // The rows that were there are the same objects: only the new ones are drawn.
    expect(whole?.items[3]).toBe(first?.items[0])
  })

  it('reads a step whole when its row is opened, once', async () => {
    const step = (words: string, shortened?: { text: number }) => ({
      id: 'step',
      turnId: 't1',
      type: 'command' as const,
      status: 'completed' as const,
      command: 'pnpm test',
      text: words,
      createdAt: 1001,
      ...(shortened ? { shortened } : {}),
    })
    const { service, of, asked } = engine({
      'thread.history': () => ({
        events: [
          { seq: 1, event: started() },
          {
            seq: 2,
            event: {
              type: 'item.completed',
              item: step('first\n… 9 more characters …\nlast', { text: 21 }),
            },
          },
          { seq: 3, event: { type: 'turn.completed', turnId: 't1', status: 'completed' } },
        ],
        running: false,
        page: { olderCursor: null, snapshotSeq: 3 },
      }),
      'thread.item': () => ({ item: step('first\nthe middle\nlast') }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(of('chat.history')[0]?.items[0]).toMatchObject({ id: 'step', more: true })
    service.handle({ type: 'chat.whole', chat: 'th-1', item: 'step' })
    service.handle({ type: 'chat.whole', chat: 'th-1', item: 'step' })
    await wait()
    expect(asked('thread.item')).toEqual([{ threadId: 'th-1', itemId: 'step' }])
    const [event] = of('chat.events').at(-1)!.events
    expect(event).toMatchObject({ item: { id: 'step', output: 'first\nthe middle\nlast' } })
    expect(event).not.toHaveProperty('item.more')
    service.handle({ type: 'chat.whole', chat: 'th-1', item: 'step' })
    await wait()
    expect(asked('thread.item')).toHaveLength(1)
  })

  it('reads a chat that goes on in its own app only while something shows it', async () => {
    const answer = (seq: number, text: string) => ({
      seq,
      event: {
        type: 'item.completed',
        item: {
          id: `a${seq}`,
          turnId: 't1',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          text,
          createdAt: 1000 + seq,
        },
      },
    })
    const log: unknown[] = [{ seq: 1, event: started() }, answer(2, 'One')]
    const { service, transport, of, asked } = engine({
      'thread.history': (params: { afterSeq?: number }) =>
        params.afterSeq === undefined
          ? {
              events: [...log],
              running: false,
              runningElsewhere: true,
              page: { olderCursor: null, snapshotSeq: log.length },
            }
          : { events: log.slice(params.afterSeq), running: false, runningElsewhere: true },
    })
    const grew = () => transport.emit('providerHistory.changed', { threadIds: ['th-1'] })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    log.push(answer(3, 'Two'))
    grew()
    await wait()
    expect(asked('thread.history')).toHaveLength(2)

    service.handle({ type: 'chat.shown', chat: 'th-1', shown: false })
    for (let seq = 4; seq < 9; seq += 1) {
      log.push(answer(seq, `Part ${seq}`))
      grew()
      await wait(3_000)
    }
    expect(asked('thread.history')).toHaveLength(2)

    // Looked at again: what it missed, in one read.
    service.handle({ type: 'chat.shown', chat: 'th-1', shown: true })
    await wait()
    expect(asked('thread.history')).toHaveLength(3)
    expect(asked('thread.history').at(-1)).toEqual({ threadId: 'th-1', afterSeq: 3 })
    const added = of('chat.events').at(-1)!.events
    expect(added.filter((event) => 'item' in event && event.item.kind === 'text')).toHaveLength(5)
    // Nothing new since: coming back to it reads nothing.
    service.handle({ type: 'chat.shown', chat: 'th-1', shown: false })
    service.handle({ type: 'chat.shown', chat: 'th-1', shown: true })
    await wait()
    expect(asked('thread.history')).toHaveLength(3)
  })

  it('tells streamed text once a second while nothing shows the chat, and all of it at once when something does', async () => {
    const { service, transport, of } = engine({
      'thread.history': () => ({
        events: [{ seq: 1, event: started() }],
        running: true,
        page: { olderCursor: null, snapshotSeq: 1 },
      }),
    })
    let seq = 1
    const stream = async (pieces: number) => {
      for (let n = 0; n < pieces; n += 1) {
        seq += 1
        transport.emit('thread.event', {
          threadId: 'th-1',
          seq,
          event: { type: 'item.delta', turnId: 't1', itemId: 'm1', textDelta: ` ${seq}` },
        })
        await wait(FLUSH_MS)
      }
    }
    const said = () =>
      of('chat.events')
        .flatMap((message) => message.events)
        .flatMap((event) => ('add' in event ? [event.text] : []))
        .join('')
    const all = () => Array.from({ length: seq - 1 }, (_, n) => ` ${n + 2}`).join('')
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    await stream(10)
    expect(said()).toBe(all())
    const shown = of('chat.events').length
    expect(shown).toBeGreaterThanOrEqual(10)

    service.handle({ type: 'chat.shown', chat: 'th-1', shown: false })
    await stream(Math.floor(AWAY_MS / FLUSH_MS))
    expect(of('chat.events').length - shown).toBeLessThanOrEqual(2)
    // Looked at again: nothing of it is waited for.
    await stream(3)
    service.handle({ type: 'chat.shown', chat: 'th-1', shown: true })
    expect(said()).toBe(all())
    // What is no streamed text is told at once, shown or not.
    service.handle({ type: 'chat.shown', chat: 'th-1', shown: false })
    await stream(1)
    const before = of('chat.events').length
    transport.emit('thread.event', {
      threadId: 'th-1',
      seq: ++seq,
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
    })
    await wait(FLUSH_MS)
    expect(of('chat.events').length).toBe(before + 1)
  })

  it('leaves a chat unread that is read again while nothing shows it', async () => {
    const { service, transport, asked } = engine()
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.shown', chat: 'th-1', shown: false })
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait()
    service.handle({ type: 'chat.shown', chat: 'th-1', shown: true })
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait()
    const peeks = asked('thread.history').map((one) => (one as { peek?: boolean }).peek === true)
    expect(peeks).toEqual([false, true, false])
  })

  it('reads a chat ahead without the server taking it for read, once', async () => {
    const { service, of, asked } = engine({
      'thread.history': () => ({
        events: [
          { seq: 1, event: started() },
          { seq: 2, event: text('m1', 'Here') },
        ],
        running: false,
        page: { olderCursor: null, snapshotSeq: 2 },
      }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1', ahead: true })
    await wait()
    expect(asked('thread.history')).toEqual([
      { threadId: 'th-1', peek: true, page: { turnLimit: 30 } },
    ])
    expect(
      of('chat.history')
        .at(-1)
        ?.items.some((item) => item.id === 'm1'),
    ).toBe(true)
    // The click finds it here.
    service.handle({ type: 'chat.shown', chat: 'th-1', shown: true })
    await wait()
    expect(asked('thread.history')).toHaveLength(1)
  })

  it('reads a chat whole when events came on top of what it missed unseen', async () => {
    const { service, transport, asked } = engine({
      'thread.history': (params: { afterSeq?: number }) => ({
        events: params.afterSeq === undefined ? [{ seq: 1, event: started() }] : [],
        running: false,
        ...(params.afterSeq === undefined ? { page: { olderCursor: null, snapshotSeq: 1 } } : {}),
      }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.shown', chat: 'th-1', shown: false })
    transport.emit('providerHistory.changed', { threadIds: ['th-1'] })
    transport.emit('thread.event', {
      threadId: 'th-1',
      seq: 9,
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
    })
    service.handle({ type: 'chat.shown', chat: 'th-1', shown: true })
    await wait()
    // Rows 2 to 8 are not here, and a read of what is after 9 would not bring them.
    expect(asked('thread.history').at(-1)).toMatchObject({ page: {} })
  })

  it('reads a chat again that changed while it was being read', async () => {
    let answer: (() => void) | undefined
    const { service, transport, asked } = engine({
      'thread.history': async (params: { afterSeq?: number }) => {
        if (params.afterSeq !== undefined) return { events: [], running: false }
        await new Promise<void>((resolve) => (answer = resolve))
        return {
          events: [{ seq: 1, event: started() }],
          running: false,
          page: { olderCursor: null, snapshotSeq: 1 },
        }
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emit('providerHistory.changed', { threadIds: ['th-1'] })
    await wait()
    expect(asked('thread.history')).toHaveLength(1)
    answer!()
    await wait()
    expect(asked('thread.history')).toHaveLength(2)
    expect(asked('thread.history').at(-1)).toEqual({ threadId: 'th-1', afterSeq: 1 })
  })

  describe('a chat whose newest page has nothing to read', () => {
    // One turn, five pages back: its prompt (which every page of it brings along) and an answer.
    const entry = (seq: number, item: Partial<Item>) => ({
      seq,
      event: {
        type: 'item.completed' as const,
        item: {
          id: `i${seq}`,
          turnId: 'import:t',
          type: 'command' as const,
          command: 'ls',
          status: 'completed' as const,
          text: '',
          createdAt: 1000 + seq,
          ...item,
        },
      },
    })
    const start = {
      seq: 1,
      event: {
        type: 'turn.started' as const,
        turn: { id: 'import:t', threadId: 'th-1', status: 'running' as const, createdAt: 1000 },
      },
    }
    const ask = entry(2, { type: 'message', role: 'user', text: 'Rename it all' })
    const pageAt = (n: number) => ({
      events: [
        start,
        ...(n === 1 ? [ask] : []),
        entry(n * 10, n === 2 ? { type: 'message', role: 'assistant', text: 'On it.' } : {}),
      ],
      running: false,
      page: {
        olderCursor: n > 1 ? `page-${n - 1}` : null,
        snapshotSeq: 60,
        ...(n > 1 ? { opening: [ask] } : {}),
      },
    })
    type Asked = { page?: { before?: string } }
    const numberOf = (params: Asked) => Number(params.page?.before?.slice(5) ?? 5)

    it('is read back until your message and words of the agent are there, before it is shown', async () => {
      const { service, of } = engine({
        'thread.history': (params: Asked) => pageAt(numberOf(params)),
      })
      await wait()
      service.handle({ type: 'chat.open', chat: 'th-1' })
      await wait()
      const shown = of('chat.history')
      expect(shown).toHaveLength(1)
      expect(shown[0]!.items.map((row) => row.id)).toEqual([
        'i2',
        'i20',
        'i30',
        'i40',
        'i50',
        'turn:import:t',
      ])
      // The rest comes when it is asked for.
      expect(shown[0]!.info.older).toBe(true)
      service.handle({ type: 'chat.older', chat: 'th-1' })
      await wait()
      expect(
        of('chat.history')[1]!
          .items.map((row) => row.id)
          .slice(0, 3),
      ).toEqual(['i2', 'i10', 'i20'])
      expect(of('chat.history')[1]!.info.older).toBe(false)
    })

    it('is shown as far as it came when an older page takes too long or fails', async () => {
      const slow = engine({
        'thread.history': (params: Asked) => {
          const n = numberOf(params)
          return n === 5
            ? pageAt(5)
            : new Promise((resolve) => setTimeout(() => resolve(pageAt(n)), 4000))
        },
      })
      await wait()
      slow.service.handle({ type: 'chat.open', chat: 'th-1' })
      await wait(9000)
      expect(slow.of('chat.history')[0]!.items.map((row) => row.id)).toEqual([
        'i2',
        'i30',
        'i40',
        'i50',
        'turn:import:t',
      ])
      const broken = engine({
        'thread.history': (params: Asked) => {
          const n = numberOf(params)
          if (n < 5) throw new Error('The file is gone.')
          return pageAt(n)
        },
      })
      await wait()
      broken.service.handle({ type: 'chat.open', chat: 'th-1' })
      await wait()
      expect(broken.of('chat.history')[0]).toMatchObject({ info: { older: true } })
      expect(broken.of('chat.history')[0]!.items.map((row) => row.id)).toEqual([
        'i2',
        'i50',
        'turn:import:t',
      ])
    })
  })

  it('says why a chat could not be read, and reads it again when it is opened again', async () => {
    let broken = true
    const { service, of, asked } = engine({
      'thread.history': () => {
        if (broken) throw new Error('The saved session file is damaged.')
        return {
          events: [
            { seq: 1, event: started() },
            { seq: 2, event: text('m1', 'Here') },
          ],
          running: false,
          page: { olderCursor: null, snapshotSeq: 2 },
        }
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(of('chat.history')).toHaveLength(1)
    expect(of('chat.history')[0]).toMatchObject({
      items: [{ id: 'note:load' }],
      failed: 'The saved session file is damaged.',
    })
    broken = false
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(asked('thread.history')).toHaveLength(2)
    expect(
      of('chat.history')
        .at(-1)!
        .items.map((row) => row.id),
    ).toEqual(['m1', 'turn:t1'])
    expect(of('chat.history').at(-1)).not.toHaveProperty('failed')
  })

  it('says a chat the server does not have is missing', async () => {
    const { service, of } = engine()
    await wait()
    service.handle({ type: 'chat.open', chat: 'nope' })
    await wait()
    expect(of('chat.history')[0]).toMatchObject({ chat: 'nope', missing: true, items: [] })
  })

  it('waits for the list before it calls a chat missing', async () => {
    const { service, of } = engine()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    expect(of('chat.history')).toEqual([])
    await wait()
    expect(of('chat.history')[0]).toMatchObject({ chat: 'th-1' })
    expect(of('chat.history')[0]).not.toHaveProperty('missing')
  })
})

describe('chat.send', () => {
  const setup = { agent: 'codex', model: '', effort: '', mode: 'auto' as const }

  it('starts a side chat in another chat’s checkout without making that a project', async () => {
    const checkout = 'E:/data/trees/th-1'
    const [app, ...rest] = PROJECTS
    const [first, ...others] = app!.sessions
    const { service, asked } = engine({
      'projects.list': () => ({
        projects: [
          {
            ...app!,
            sessions: [
              { ...first!, worktreeBranch: 'tastecode/th-1', worktreePath: checkout },
              ...others,
            ],
          },
          ...rest,
        ],
      }),
      'thread.start': () => ({ threadId: 'th-side' }),
      'thread.sendTurn': () => ({}),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-side',
      parts: [{ text: 'What does this do?' }],
      setup,
      cwd: checkout,
      kind: 'side',
    })
    await wait()
    expect(asked('projects.add')).toEqual([])
    expect(asked('thread.start')[0]).toMatchObject({ workspacePath: checkout })
  })

  it('starts a chat with no folder under the window’s id', async () => {
    const { service, of, asked, kept } = engine({
      'projects.createChatFolder': () => ({
        path: 'E:/data/chats/new',
        name: 'new',
        pinned: false,
        createdAt: 9,
        chat: true,
      }),
      'thread.start': () => ({ threadId: 'th-new' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'Build it' }],
      setup,
      cwd: '',
    })
    service.handle({ type: 'chat.open', chat: 'ui-1' })
    await wait()
    expect(asked('thread.start')).toEqual([
      { provider: 'codex', workspacePath: 'E:/data/chats/new', approval: 'auto' },
    ])
    const [turn] = asked('thread.sendTurn') as { clientSubmissionId: string }[]
    expect(turn).toMatchObject({ threadId: 'th-new', text: 'Build it' })
    expect(turn?.clientSubmissionId).toMatch(/^local:/)
    // Shown at once, before the server had it.
    expect(of('chat.history')[0]).toMatchObject({
      chat: 'ui-1',
      items: [{ id: turn?.clientSubmissionId, kind: 'user', parts: [{ text: 'Build it' }] }],
    })
    expect(of('chat.list').at(-1)?.chats[0]).toMatchObject({
      id: 'ui-1',
      title: 'Build it',
      cwd: '',
      state: 'running',
    })
    expect(asked('thread.rename')).toEqual([{ threadId: 'th-new', title: 'Build it' }])
    expect(JSON.parse(kept.all.get('tastecode.ui.chatAliases') ?? '[]')).toEqual([
      ['ui-1', 'th-new'],
    ])
  })

  it('keeps a name given to a chat while it was being started', async () => {
    let started: (made: { threadId: string }) => void = () => {}
    const { service, of, asked } = engine({
      'projects.createChatFolder': () => ({
        path: 'E:/data/chats/new',
        name: 'new',
        pinned: false,
        createdAt: 9,
        chat: true,
      }),
      'thread.start': () => new Promise((made) => (started = made)),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'Build it' }],
      setup,
      cwd: '',
    })
    await wait()
    service.handle({ type: 'chat.rename', chat: 'ui-1', title: ' My  own name ' })
    await wait()
    expect(of('chat.list').at(-1)?.chats[0]).toMatchObject({ title: 'My own name' })
    started({ threadId: 'th-new' })
    await wait()
    // Neither its first words nor what a small model would call it.
    expect(asked('thread.rename')).toEqual([{ threadId: 'th-new', title: 'My own name' }])
    expect(asked('backgroundModel.generateTitle')).toEqual([])
  })

  it('cuts a long name between letters', async () => {
    const { service, asked } = engine({})
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({ type: 'chat.rename', chat: 'th-1', title: `${'x'.repeat(119)}🎉` })
    service.handle({ type: 'chat.rename', chat: 'th-1', title: ' \u200b ' })
    expect(asked('thread.rename')).toEqual([{ threadId: 'th-1', title: 'x'.repeat(119) }])
  })

  it('starts a new chat on the account picked for it', async () => {
    const { service, asked } = engine({
      'thread.start': () => ({ threadId: 'th-new' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'x' }],
      setup: { ...setup, account: 'work' },
      cwd: 'E:/work/app',
    })
    await wait()
    expect(asked('thread.start')[0]).toMatchObject({ provider: 'codex', accountId: 'work' })
  })

  it.each([
    ['what another agent wrote', { passedOn: true as const }, PASSED_ON_PREFIX],
    ["the answers to an agent's form", { formReply: true as const }, FORM_REPLY_PREFIX],
  ])('marks %s, so the server takes it for no wish of the user', async (_what, mark, prefix) => {
    const { service, asked } = engine({
      'thread.start': () => ({ threadId: 'th-new' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'Codex checked your changes.', ...mark }],
      setup,
      cwd: 'E:/work/app',
    })
    await wait()
    expect(asked('thread.sendTurn')).toMatchObject([
      {
        text: 'Codex checked your changes.',
        clientSubmissionId: expect.stringMatching(new RegExp(`^${prefix}.`)),
      },
    ])
  })

  it("keeps the mark of a form's answers that came back unsent and go again as they were", async () => {
    const { service, asked, of } = engine({
      'thread.sendTurn': () => {
        throw new Error('This chat is moving to another provider.')
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const send = async (part: { text: string; formReply?: true }) => {
      service.handle({ type: 'chat.send', chat: 'th-1', parts: [part], setup })
      await wait()
    }
    const text = 'Use Codex for the review?: No'
    await send({ text, formReply: true })
    expect(of('chat.draft')).toMatchObject([{ parts: [{ text }] }])
    // The box they went back to sends its words alone.
    await send({ text })
    await send({ text: `${text}, ask me first` })
    const ids = asked('thread.sendTurn').map(
      (turn) => (turn as { clientSubmissionId: string }).clientSubmissionId,
    )
    expect(ids.map((id) => id.startsWith(FORM_REPLY_PREFIX))).toEqual([true, true, false])
  })

  it('keeps the text of a pasted file apart from your words, whatever fences it holds', async () => {
    const { service, asked, of } = engine({
      'thread.start': () => ({ threadId: 'th-new' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'Read this' }, { file: { name: 'notes.md', text: '```\ncode\n```' } }],
      setup,
      cwd: 'E:/work/app',
    })
    await wait()
    expect(asked('thread.sendTurn')).toMatchObject([
      {
        text: 'Read this\n\nAttached files:\n- notes.md, its text:\n````\n```\ncode\n```\n````',
      },
    ])
    // The window keeps its text, for sending the message again as it was.
    service.handle({ type: 'chat.open', chat: 'ui-1' })
    expect(of('chat.history').at(-1)?.items[0]).toMatchObject({
      parts: [{ text: 'Read this' }, { file: 'notes.md', pasted: '```\ncode\n```' }],
    })
  })

  it('asks for a plan turn in plan mode, and for an ordinary one out of it', async () => {
    const { service, asked } = engine({
      'thread.start': () => ({ threadId: 'th-new' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'Plan it' }],
      setup: { ...setup, plan: true },
      cwd: 'E:/work/app',
    })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'Build it' }],
      setup: { ...setup, plan: false },
    })
    await wait()
    const [plan, build] = asked('thread.sendTurn') as Record<string, unknown>[]
    expect(plan).toMatchObject({ text: 'Plan it', plan: true })
    expect(build).toMatchObject({ text: 'Build it' })
    expect(build).not.toHaveProperty('plan')
  })

  it('registers a folder the server does not know', async () => {
    const { service, asked } = engine({
      'projects.add': () => ({ path: 'E:/work/other', name: 'other', pinned: false, createdAt: 9 }),
      'thread.start': () => ({ threadId: 'th-new' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'x' }],
      setup,
      cwd: 'E:/work/other',
    })
    await wait()
    expect(asked('projects.add')).toEqual([{ path: 'E:/work/other' }])
    expect(asked('thread.start')[0]).toMatchObject({ workspacePath: 'E:/work/other' })
  })

  it('marks a message the server queued as waiting', async () => {
    const { service, of, asked } = engine({
      'thread.sendTurn': (params: { clientSubmissionId: string }) => ({
        queued: true,
        queuedTurn: { id: params.clientSubmissionId, text: 'next', attachments: [], createdAt: 5 },
      }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'next' }], setup })
    await wait(FLUSH_MS)
    expect(asked('thread.sendTurn')).toHaveLength(1)
    const items = of('chat.events').flatMap((message) => message.events)
    expect(items.at(-1)).toMatchObject({ item: { kind: 'user', queued: true } })
  })

  const queues = (running: boolean) =>
    engine({
      'thread.history': () => ({
        events: running ? [{ seq: 1, event: started() }] : [],
        running,
        page: { olderCursor: null, snapshotSeq: running ? 1 : 0 },
      }),
      'thread.sendTurn': (params: { clientSubmissionId: string }) => ({
        queued: true,
        queuedTurn: { id: params.clientSubmissionId, text: 'next', attachments: [], createdAt: 5 },
      }),
      'thread.interrupt': () => ({}),
      'thread.steerQueuedTurn': () => ({}),
    })

  it('sends a waiting message now: stops the turn, then sends that one first', async () => {
    const { service, asked, transport } = queues(true)
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'next' }], setup })
    await wait()
    const [turn] = asked('thread.sendTurn') as { clientSubmissionId: string }[]
    service.handle({ type: 'chat.queued', chat: 'th-1', item: turn!.clientSubmissionId })
    await wait()
    const order = transport.requests
      .map((one) => one.method)
      .filter((method) => method === 'thread.interrupt' || method === 'thread.steerQueuedTurn')
    expect(order).toEqual(['thread.interrupt', 'thread.steerQueuedTurn'])
    expect(asked('thread.steerQueuedTurn')).toEqual([
      { threadId: 'th-1', queuedTurnId: turn!.clientSubmissionId },
    ])
  })

  it('sends a message a Stop held without stopping anything', async () => {
    const { service, asked } = queues(false)
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'next' }], setup })
    await wait()
    const [turn] = asked('thread.sendTurn') as { clientSubmissionId: string }[]
    service.handle({ type: 'chat.queued', chat: 'th-1', item: turn!.clientSubmissionId })
    await wait()
    expect(asked('thread.interrupt')).toEqual([])
    expect(asked('thread.steerQueuedTurn')).toEqual([
      { threadId: 'th-1', queuedTurnId: turn!.clientSubmissionId },
    ])
  })

  it('sends nothing for a message that is no longer waiting', async () => {
    const { service, asked } = queues(true)
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.queued', chat: 'th-1', item: 'gone' })
    await wait()
    expect(asked('thread.interrupt')).toEqual([])
    expect(asked('thread.steerQueuedTurn')).toEqual([])
  })

  it('takes a refused message out again, says why, and hands it back to its box', async () => {
    const { service, of } = engine({
      'attachments.saveImage': () => ({ path: 'E:/data/att/1.png' }),
      'thread.sendTurn': () => {
        throw new Error('This chat is moving to another provider.')
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const parts = [
      { text: 'Look at ' },
      { image: { name: 'shot.png', mime: 'image/png', data: 'AAAA' } },
      { text: ' and ' },
      { file: { name: 'a.ts', path: 'E:/work/app/a.ts' } },
    ]
    service.handle({ type: 'chat.send', chat: 'th-1', parts, setup })
    await wait(FLUSH_MS)
    const last = of('chat.history').at(-1)
    expect(last?.items).toEqual([
      expect.objectContaining({
        kind: 'notice',
        text: 'That message wasn’t sent: This chat is moving to another provider.',
      }),
    ])
    // Everything that was written, attachments and all, in order.
    expect(of('chat.draft')).toEqual([
      {
        type: 'chat.draft',
        chat: 'th-1',
        parts,
        why: 'That message wasn’t sent: This chat is moving to another provider.',
      },
    ])
  })

  it('says in plain words that a Stop came while the agent was starting', async () => {
    const { service, of } = engine({
      'thread.sendTurn': () => {
        throw new Error('turn cancelled while resuming')
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'hello' }], setup })
    await wait(FLUSH_MS)
    const why = 'That message wasn’t sent: the chat was stopped while its agent was starting.'
    expect(of('chat.history').at(-1)?.items).toEqual([
      expect.objectContaining({ kind: 'notice', text: why }),
    ])
    expect(of('chat.draft')).toEqual([expect.objectContaining({ why })])
  })

  it('saves an image on the server and attaches it by its path', async () => {
    const { service, asked } = engine({
      'attachments.saveImage': () => ({ path: 'E:/data/att/1.png' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [
        { text: 'Look: ' },
        { image: { name: 'shot.png', mime: 'image/png', data: 'AAAA' } },
        { file: { name: 'a.ts', path: 'E:/work/app/a.ts' } },
      ],
      setup,
    })
    await wait()
    expect(asked('attachments.saveImage')).toEqual([{ mimeType: 'image/png', data: 'AAAA' }])
    expect(asked('thread.sendTurn')[0]).toMatchObject({
      text: 'Look: ',
      attachments: ['E:/data/att/1.png', 'E:/work/app/a.ts'],
    })
  })

  it('saves a voice message on the server and attaches it by its path', async () => {
    const saved = '/data/att/1b2c-voice-message-3200ms.wav'
    const { service, asked, of } = engine({
      'attachments.saveVoice': () => ({ path: saved }),
      'attachments.read': () => ({ mimeType: 'audio/wav', data: 'UklG' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const voice = { file: { name: 'voice-message-3200ms.wav', voice: 'UklG' } }
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [voice], setup })
    // One taken back from the queue is kept already.
    const again = { file: { name: 'voice-message-3200ms.wav', path: saved } }
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'as in ' }, again, { text: ' but shorter' }],
      setup,
    })
    await wait()
    expect(asked('attachments.saveVoice')).toEqual([{ data: 'UklG' }])
    expect(asked('thread.sendTurn').map((one) => (one as { text: string }).text)).toEqual([
      '',
      'as in [Voice message 0:03] but shorter',
    ])
    expect(
      asked('thread.sendTurn').map((one) => (one as { attachments: string[] }).attachments),
    ).toEqual([[saved], [saved]])

    service.handle({ type: 'chat.voice', id: 'v1', chat: 'th-1', path: saved })
    service.handle({ type: 'chat.voice', id: 'v2', chat: 'th-1', path: '/etc/passwd' })
    await wait()
    expect(of('chat.voice')).toEqual([
      { type: 'chat.voice', id: 'v2' },
      { type: 'chat.voice', id: 'v1', data: 'UklG' },
    ])
  })

  it('names a chat that began with a voice message from the first answer', async () => {
    const { service, asked, transport } = engine({
      'attachments.saveVoice': () => ({ path: '/data/att/1b2c-voice-message-3200ms.wav' }),
      'thread.start': () => ({ threadId: 'th-new' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    const voice = { file: { name: 'voice-message-3200ms.wav', voice: 'UklG' } }
    service.handle({ type: 'chat.send', chat: 'ui-1', parts: [voice], setup, cwd: 'E:/work/app' })
    await wait()
    expect(asked('thread.rename')).toEqual([{ threadId: 'th-new', title: 'Voice message' }])
    expect(asked('backgroundModel.generateTitle')).toEqual([])
    const answers = (turnId: string, text: string) => {
      const events: DomainEvent[] = [
        {
          type: 'turn.started',
          turn: { id: turnId, threadId: 'th-new', status: 'running', createdAt: 1 },
        },
        {
          type: 'item.completed',
          item: {
            id: `${turnId}-a`,
            turnId,
            type: 'message',
            role: 'assistant',
            status: 'completed',
            text,
            createdAt: 2,
          },
        },
        { type: 'turn.completed', turnId, status: 'completed' },
      ]
      for (const event of events)
        transport.emit('thread.event', { threadId: 'th-new', seq: ++seq, event })
    }
    let seq = 0
    answers('t1', 'The header is darker now. Anything else?')
    answers('t2', 'And the footer too.')
    await wait()
    expect(asked('backgroundModel.generateTitle')).toEqual([
      { threadId: 'th-new', prompt: 'The header is darker now.', expectedTitle: 'Voice message' },
    ])
  })

  it('names what is attached where it stands among the words', async () => {
    let saved = 0
    const { service, asked } = engine({
      'attachments.saveImage': () => ({ path: `E:/data/att/${++saved}.png` }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const image = { name: 'shot.png', mime: 'image/png', data: 'AAAA' }
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [
        { text: 'put the logo from ' },
        { image },
        { text: ' into ' },
        { file: { name: 'a.ts', path: 'E:/work/app/a.ts' } },
        { text: ' as in ' },
        { image },
      ],
      setup,
    })
    await wait()
    expect(asked('thread.sendTurn')[0]).toMatchObject({
      text: 'put the logo from [Image 1] into [File: a.ts] as in [Image 2]',
      attachments: ['E:/data/att/1.png', 'E:/work/app/a.ts', 'E:/data/att/2.png'],
    })
  })

  it('never calls a chat opened before the agents’ list came one that takes no images', async () => {
    const late = lateRoster()
    const { service, of } = engine({}, memory(), late)
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-3' })
    await wait()
    // Not known yet is not "no": the Browser's notes and Critique read `!== false`.
    expect(of('chat.history').at(-1)?.info.can?.images).not.toBe(false)
    late.arrive()
    await wait(FLUSH_MS)
    const told = of('chat.events').flatMap((message) =>
      message.events.flatMap((event) =>
        'info' in event && event.info.can ? [event.info.can] : [],
      ),
    )
    expect(told.at(-1)?.images).toBe(true)
  })

  it('attaches an image pasted before the agents’ list came', async () => {
    const late = lateRoster()
    const { service, asked } = engine(
      {
        'attachments.saveImage': () => ({ path: 'E:/data/att/1.png' }),
        'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
      },
      memory(),
      late,
    )
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-3' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'th-3',
      parts: [{ text: 'Look: ' }, { image: { name: 'shot.png', mime: 'image/png', data: 'AAAA' } }],
      setup: { ...setup, agent: 'claude-code' },
    })
    await wait()
    expect(asked('attachments.saveImage')).toEqual([{ mimeType: 'image/png', data: 'AAAA' }])
    expect(asked('thread.sendTurn')[0]).toMatchObject({ attachments: ['E:/data/att/1.png'] })
  })

  it('still says no for an agent the list says takes no images', async () => {
    const blind = SOURCES.map((one) => ({
      ...one,
      capabilities: { ...one.capabilities!, images: false },
    }))
    const sources: RosterStore = { ...roster, source: (id) => blind.find((one) => one.id === id) }
    const { service, of } = engine({}, memory(), sources)
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-3' })
    await wait()
    expect(of('chat.history').at(-1)?.info.can?.images).toBe(false)
  })

  it('gives an agent that takes no images a picture’s place on disk in the words', async () => {
    const blind = SOURCES.map((one) => ({
      ...one,
      capabilities: { ...one.capabilities!, images: false },
    }))
    const sources: RosterStore = { ...roster, source: (id) => blind.find((one) => one.id === id) }
    const { service, asked } = engine(
      { 'thread.sendTurn': () => ({ queued: false, turnId: 't1' }) },
      memory(),
      sources,
    )
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const image = { mime: 'image/png', data: 'AAAA' }
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [
        { text: 'what is wrong here?' },
        { image: { ...image, name: 'shot.png', path: 'E:/shots/shot.png' } },
        { image: { ...image, name: 'Image' } },
      ],
      setup,
    })
    await wait()
    expect(asked('attachments.saveImage')).toEqual([])
    const [turn] = asked('thread.sendTurn') as { text: string }[]
    expect(turn!.text).toContain('[shot.png: E:/shots/shot.png] (not attached:')
    expect(turn!.text).toContain('[Image] (not attached:')
  })

  it('refuses to change an earlier message, and shows the chat as it stands', async () => {
    const { service, of, asked } = engine()
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'x' }], setup, edit: 'u1' })
    await wait()
    expect(asked('thread.sendTurn')).toEqual([])
    expect(of('chat.history')).toHaveLength(2)
  })

  it('stops the turn for "Send now" on a message that waits to move the chat, and sends it there', async () => {
    const order: string[] = []
    const { service, out, transport } = engine({
      'thread.history': () => ({
        events: [{ seq: 1, event: started() }],
        running: true,
        page: { olderCursor: null, snapshotSeq: 1 },
      }),
      'thread.interrupt': () => (order.push('stop'), {}),
      'thread.steerQueuedTurn': () => (order.push('steer'), {}),
      'thread.changeProvider': () => (order.push('move'), {}),
      'thread.sendTurn': () => (order.push('send'), { queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const claude = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'Go' }], setup: claude })
    await wait(FLUSH_MS)
    const row = JSON.stringify(out).match(/"(local:[^"]+)"/)?.[1]
    expect(row).toBeDefined()
    service.handle({ type: 'chat.queued', chat: 'th-1', item: row! })
    await wait()
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'interrupted' },
      seq: 2,
    })
    await wait(FLUSH_MS)
    // Not asked of the server's queue, which never had it.
    expect(order).toEqual(['stop', 'move', 'send'])
  })

  it('says plainly that a chat cannot move to an API connection, and sends nothing', async () => {
    const { service, asked, out } = engine({
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'x' }],
      setup: { agent: 'api:personal', model: 'gpt', effort: '', mode: 'ask' },
    })
    await wait(FLUSH_MS)
    expect(asked('thread.changeProvider')).toEqual([])
    expect(asked('thread.sendTurn')).toEqual([])
    expect(JSON.stringify(out)).toContain('can’t move to an API connection')
  })

  it('does not move a chat for the interface’s old agent name', async () => {
    const { service, asked } = engine({
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'x' }],
      setup: { agent: 'claude', model: 'opus', effort: 'high', mode: 'ask' },
    })
    await wait()
    expect(asked('thread.changeProvider')).toEqual([])
    expect(asked('thread.sendTurn')[0]).not.toHaveProperty('model')
  })

  // In a packaged copy, a Codex chat whose turn ran: Claude Code picked, a message sent. It went
  // to Codex, with "Pick the other one again when it has ended".
  it('moves a working chat when its turn ends, then sends the message there', async () => {
    const order: string[] = []
    const { service, asked, of, transport } = engine({
      'thread.history': () => ({
        events: [{ seq: 1, event: started() }],
        running: true,
        page: { olderCursor: null, snapshotSeq: 1 },
      }),
      'thread.changeProvider': () => (order.push('move'), {}),
      'thread.sendTurn': (params: { text: string }) => (
        order.push(`send ${params.text}`),
        { queued: false, turnId: 't2' }
      ),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const claude = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'Summarise it' }],
      setup: claude,
    })
    await wait()
    // Waits for the turn: nothing goes to the agent being left.
    expect(order).toEqual([])
    // A second message sent meanwhile goes after it, to where the chat moved.
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'And then' }],
      setup: claude,
    })
    await wait()
    expect(order).toEqual([])
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      seq: 2,
    })
    await wait(FLUSH_MS)
    expect(order).toEqual(['move', 'send Summarise it', 'send And then'])
    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ threadId: 'th-1', provider: 'claude-code' }),
    ])
    const said = of('chat.events').flatMap((one) => one.events)
    expect(JSON.stringify(said)).not.toContain('Pick the other one again')
  })

  it('moves to the account of another agent that was picked, with the next message', async () => {
    const { service, asked, of } = engine({
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const claude = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { ...claude, account: 'work' } })
    // Another of its accounts, picked before anything was sent.
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'team' } })
    await wait()
    expect(asked('thread.changeProvider')).toEqual([])
    const told = () =>
      of('chat.events')
        .flatMap((one) => one.events)
        .flatMap((one) => ('info' in one && one.info ? [one.info] : []))
    expect(JSON.stringify(told().at(-1))).toContain('"nextAccount":"team"')
    // The box sends the account the chat is on, which is none of that agent's.
    const setup = { ...claude, account: 'default' }
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'Go on' }], setup })
    await wait()
    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ provider: 'claude-code', accountId: 'team' }),
    ])
  })

  // The box goes on showing the account that was picked there, so the next message goes to it.
  it('keeps the account picked for another agent over a refused move', async () => {
    let refuses = true
    const { service, asked } = engine({
      'thread.changeProvider': () => {
        if (refuses) throw new Error('The agent is busy.')
        return {}
      },
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const claude = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { ...claude, account: 'work' } })
    const send = async (text: string) => {
      const setup = { ...claude, account: 'default' }
      service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text }], setup })
      await wait(FLUSH_MS)
    }
    await send('Go on')
    expect(asked('thread.sendTurn')).toEqual([])
    await send('Again')
    // Another of that agent's accounts, picked while the chat is on its own agent still.
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'team' } })
    await wait()
    expect(asked('thread.setSettings')).toEqual([])
    refuses = false
    await send('Now')
    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ provider: 'claude-code', accountId: 'work' }),
      expect.objectContaining({ provider: 'claude-code', accountId: 'work' }),
      expect.objectContaining({ provider: 'claude-code', accountId: 'team' }),
    ])
    expect(asked('thread.sendTurn')).toHaveLength(1)
  })

  it('goes back to the model of its own agent when one of that one’s accounts is picked', async () => {
    const { service, asked, of } = engine({ 'thread.changeProvider': () => ({}) })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)
    const shown = () =>
      [...of('chat.history'), ...of('chat.events').flatMap((one) => one.events)]
        .flatMap((one) => ('info' in one && one.info?.setup ? [one.info.setup] : []))
        .at(-1)
    const own = shown()
    const there = { agent: 'claude-code', model: 'opus', effort: 'high', account: 'work' }
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: there })
    await wait(FLUSH_MS)
    expect(shown()).toMatchObject({ agent: 'claude-code', model: 'opus' })
    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'codex', account: 'spare' },
    })
    await wait(FLUSH_MS)
    expect(shown()).toMatchObject({ agent: 'codex', model: own!.model, effort: own!.effort })
    // It stays with its agent, on that account.
    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ provider: 'codex', accountId: 'spare' }),
    ])
  })

  it('takes a second message to the same picked account, and forgets it for a third agent', async () => {
    const { service, asked, transport } = engine({
      'thread.history': () => ({
        events: [{ seq: 1, event: started() }],
        running: true,
        page: { olderCursor: null, snapshotSeq: 1 },
      }),
      'thread.changeProvider': () => {
        throw new Error('The agent is busy.')
      },
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const to = (agent: string) => ({ agent, model: '', effort: '', mode: 'ask' as const })
    const send = (text: string, agent: string) => {
      const setup = { ...to(agent), account: 'default' }
      service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text }], setup })
    }
    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { ...to('claude-code'), account: 'work' },
    })
    send('First', 'claude-code')
    await wait()
    send('Second', 'claude-code')
    await wait()
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      seq: 2,
    })
    await wait(FLUSH_MS)
    const moves = asked('thread.changeProvider')
    expect(moves).toHaveLength(2)
    for (const one of moves) expect(one).toMatchObject({ accountId: 'work' })
    // A model of another agent, with no account named: that one's own.
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: to('grok') })
    send('Third', 'grok')
    await wait(FLUSH_MS)
    const last = asked('thread.changeProvider').at(-1)
    expect(last).toMatchObject({ provider: 'grok' })
    expect(last).not.toHaveProperty('accountId')
  })

  it('says a move at once above its message, until the server’s own line takes its place', async () => {
    let moved: (() => void) | undefined
    const { service, of, transport } = engine({
      'thread.changeProvider': () =>
        new Promise((resolve) => {
          moved = () => resolve({})
        }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const claude = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'Summarise it' }],
      setup: claude,
    })
    await wait(FLUSH_MS)
    const rows = () => {
      const all = new Map<string, ChatItem>()
      for (const one of of('chat.history')) for (const item of one.items) all.set(item.id, item)
      for (const one of of('chat.events'))
        for (const event of one.events) if ('item' in event) all.set(event.item.id, event.item)
      return all
    }
    expect([...rows().values()].map((one) => ('text' in one ? one.text : one.kind))).toContain(
      'Switching to Claude Code…',
    )
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: {
        type: 'item.completed',
        item: {
          id: 'n1',
          turnId: '',
          type: 'notice',
          status: 'completed',
          createdAt: 5,
          notice: { kind: 'provider', provider: 'claude-code' },
        },
      },
      seq: 1,
    })
    moved?.()
    await wait(FLUSH_MS)
    const last = of('chat.history')
      .at(-1)
      ?.items.map((one) => ('text' in one ? one.text : one.kind))
    expect(last).toContain('Switched to Claude Code')
    expect(last).not.toContain('Switching to Claude Code…')
  })

  it('keeps a model picked for another agent for the move, and calls the move off when picked back', async () => {
    const { service, asked } = engine({
      'thread.history': () => ({
        events: [{ seq: 1, event: started() }],
        running: true,
        page: { olderCursor: null, snapshotSeq: 1 },
      }),
      'thread.setSettings': () => ({}),
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: true }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    // Picked while the turn runs: not told to the agent it would leave (which dropped it for
    // its own default, and the box showed that one again).
    service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { agent: 'claude-code', model: 'opus' },
    })
    await wait()
    expect(asked('thread.setSettings')).toEqual([])
    // Its own agent picked back: no move with the next message.
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { agent: 'codex', model: 'gpt-a' } })
    await wait()
    const codex = { agent: 'codex', model: 'gpt-a', effort: '', mode: 'ask' as const }
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'Stay' }], setup: codex })
    await wait()
    expect(asked('thread.changeProvider')).toEqual([])
    expect(asked('thread.sendTurn')).toHaveLength(1)
  })
})

describe('a chat being started', () => {
  const setup = { agent: 'codex', model: '', effort: '', mode: 'ask' as const }
  const folder = () => ({
    path: 'E:/data/chats/new',
    name: 'new',
    pinned: false,
    createdAt: 9,
    chat: true as const,
  })

  it('starts with the setup chosen meanwhile', async () => {
    let made: (value: unknown) => void = () => {}
    const { service, asked } = engine({
      'projects.createChatFolder': () => new Promise((resolve) => (made = resolve)),
      'thread.start': () => ({ threadId: 'th-new' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    service.handle({ type: 'chat.send', chat: 'ui-1', parts: [{ text: 'go' }], setup, cwd: '' })
    service.handle({ type: 'chat.setup', chat: 'ui-1', setup: { mode: 'full' } })
    await wait()
    expect(asked('thread.start')).toEqual([])
    made(folder())
    await wait()
    expect(asked('thread.start')).toEqual([
      { provider: 'codex', workspacePath: 'E:/data/chats/new', approval: 'full' },
    ])
    expect(asked('thread.sendTurn')).toHaveLength(1)
  })

  /** What the window knows about a chat beside its items: its history's, then every change. */
  const infoOf = (out: HostMessage[], chat: string) => {
    let info: Partial<ChatInfo> = {}
    for (const message of out) {
      if (message.type === 'chat.history' && message.chat === chat) info = { ...message.info }
      if (message.type === 'chat.events' && message.chat === chat)
        for (const event of message.events) if ('info' in event) info = { ...info, ...event.info }
    }
    return info
  }

  it('starts a chat that carries another on as the account the window names', async () => {
    const { service, out, asked } = engine({
      'projects.createChatFolder': folder,
      'thread.start': () => ({ threadId: 'th-new' }),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'go on' }],
      setup,
      cwd: '',
      from: 'th-1',
      account: 'work',
    })
    service.handle({ type: 'chat.open', chat: 'ui-1' })
    await wait()
    expect(asked('thread.start')).toEqual([
      {
        provider: 'codex',
        accountId: 'work',
        workspacePath: 'E:/data/chats/new',
        approval: 'ask',
        continueFrom: 'th-1',
      },
    ])
    await wait(FLUSH_MS)
    expect(infoOf(out, 'ui-1').account).toBe('work')
  })

  it('records the account the server started a chat on, not a guess', async () => {
    let listed = PROJECTS
    const { service, out, asked } = engine({
      'projects.list': () => ({ projects: listed }),
      'projects.createChatFolder': folder,
      'thread.start': () => {
        listed = [
          ...PROJECTS,
          {
            ...folder(),
            sessions: [session({ id: 'th-new', accountId: 'spare', status: 'working' })],
          },
        ]
        return { threadId: 'th-new' }
      },
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'ui-1', parts: [{ text: 'go' }], setup, cwd: '' })
    service.handle({ type: 'chat.open', chat: 'ui-1' })
    await wait(FLUSH_MS)
    expect(asked('thread.start')[0]).not.toHaveProperty('accountId')
    expect(infoOf(out, 'ui-1').account).toBe('spare')
  })

  it('keeps a chat the server could not start, its message back in its own box', async () => {
    const { service, of, asked } = engine({
      'projects.createChatFolder': folder,
      'projects.remove': () => ({}),
      'thread.start': () => {
        throw new Error('Codex is not installed.')
      },
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'ui-1', parts: [{ text: 'go' }], setup, cwd: '' })
    service.handle({ type: 'chat.open', chat: 'ui-1' })
    await wait(FLUSH_MS)
    expect(of('chat.history').some((history) => history.missing)).toBe(false)
    // What was written goes back to the chat's own box (never New chat's), with why.
    expect(of('chat.draft')).toEqual([
      {
        type: 'chat.draft',
        chat: 'ui-1',
        parts: [{ text: 'go' }],
        why: 'That message wasn’t sent: Codex is not installed.',
      },
    ])
    expect(
      of('chat.list')
        .at(-1)
        ?.chats.find((chat) => chat.id === 'ui-1'),
    ).toMatchObject({ state: 'failed', title: 'go' })
    // The folder made for it holds no chat: it goes, no empty project is left.
    expect(asked('projects.remove')).toEqual([{ path: 'E:/data/chats/new' }])
  })

  it('starts one that failed as the account picked since, never as one of another agent', async () => {
    const { service, out, asked } = engine({
      'projects.createChatFolder': folder,
      'projects.remove': () => ({}),
      'thread.start': () => {
        throw new Error('The agent is not installed.')
      },
    })
    await wait()
    const send = async (as: typeof setup, account?: string) => {
      const named = account ? { account } : {}
      service.handle({
        type: 'chat.send',
        chat: 'ui-1',
        parts: [{ text: 'go' }],
        setup: as,
        cwd: '',
        ...named,
      })
      await wait(FLUSH_MS)
    }
    await send(setup, 'work')
    service.handle({ type: 'chat.open', chat: 'ui-1' })
    // Another account of its agent: the box says so before it starts.
    service.handle({ type: 'chat.setup', chat: 'ui-1', setup: { account: 'team' } })
    await wait(FLUSH_MS)
    expect(infoOf(out, 'ui-1').nextAccount).toBe('team')
    await send(setup)
    // Another agent, with no account named.
    const claude = { ...setup, agent: 'claude-code' }
    service.handle({ type: 'chat.setup', chat: 'ui-1', setup: claude })
    await wait(FLUSH_MS)
    expect(infoOf(out, 'ui-1').nextAccount ?? null).toBeNull()
    await send(claude)
    const starts = asked('thread.start')
    expect(starts).toEqual([
      expect.objectContaining({ provider: 'codex', accountId: 'work' }),
      expect.objectContaining({ provider: 'codex', accountId: 'team' }),
      expect.objectContaining({ provider: 'claude-code' }),
    ])
    expect(starts[2]).not.toHaveProperty('accountId')
  })

  it('keeps a chat whose start failed past a restart, and starts it when it is sent again', async () => {
    const said = 'That message wasn’t sent: Codex is not installed.'
    const first = engine({
      'projects.createChatFolder': folder,
      'projects.remove': () => ({}),
      'thread.start': () => {
        throw new Error('Codex is not installed.')
      },
    })
    first.service.handle({ type: 'chat.watch' })
    await wait()
    first.service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'go' }],
      setup,
      cwd: '',
    })
    await wait(FLUSH_MS)
    // The app quits and starts again: a new engine on what was kept.
    let listed = PROJECTS
    const again = engine(
      {
        'projects.list': () => ({ projects: listed }),
        'projects.createChatFolder': folder,
        'thread.start': () => {
          listed = [...PROJECTS, { ...folder(), sessions: [session({ id: 'th-new' })] }]
          return { threadId: 'th-new' }
        },
        'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
      },
      first.kept,
    )
    again.service.handle({ type: 'chat.watch' })
    await wait()
    expect(
      again
        .of('chat.list')
        .at(-1)
        ?.chats.find((chat) => chat.id === 'ui-1'),
    ).toMatchObject({ state: 'failed', title: 'go', cwd: '' })
    // Opened: why it was not sent is said in it, and nothing of it is missing.
    again.service.handle({ type: 'chat.open', chat: 'ui-1' })
    await wait(FLUSH_MS)
    const history = again.of('chat.history').at(-1)
    expect(history?.missing).toBeUndefined()
    expect(JSON.stringify(history?.items)).toContain(said)
    // Retry: sent again from its own box, it starts and the message goes.
    const retried = Date.now()
    again.service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'go' }],
      setup,
      cwd: '',
    })
    await wait(FLUSH_MS)
    expect(again.asked('thread.start')).toHaveLength(1)
    expect(again.asked('thread.sendTurn').at(-1)).toMatchObject({ threadId: 'th-new' })
    // It works from now, not from the start that failed, and no longer says it was not sent.
    expect(infoOf(again.out, 'ui-1').since).toBeGreaterThanOrEqual(retried)
    again.service.handle({ type: 'chat.open', chat: 'ui-1' })
    await wait(FLUSH_MS)
    expect(JSON.stringify(again.of('chat.history').at(-1)?.items)).toContain('go')
    expect(JSON.stringify(again.of('chat.history').at(-1)?.items)).not.toContain(said)
    // Started: it is no longer kept as a failed start.
    expect(JSON.parse(first.kept.all.get('tastecode.ui.failedStarts') ?? '[]')).toEqual([])
    const third = engine({}, first.kept)
    third.service.handle({ type: 'chat.watch' })
    await wait()
    expect(
      third
        .of('chat.list')
        .at(-1)
        ?.chats.some((chat) => chat.id === 'ui-1' && chat.state === 'failed'),
    ).toBe(false)
  })

  it('forgets a failed start that is deleted', async () => {
    const first = engine({
      'projects.createChatFolder': folder,
      'projects.remove': () => ({}),
      'thread.start': () => {
        throw new Error('Codex is not installed.')
      },
    })
    first.service.handle({ type: 'chat.watch' })
    await wait()
    first.service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'go' }],
      setup,
      cwd: '',
    })
    await wait(FLUSH_MS)
    first.service.handle({ type: 'chat.delete', chat: 'ui-1' })
    await wait()
    expect(first.of('chat.deleted')).toEqual([{ type: 'chat.deleted', chat: 'ui-1', gone: true }])
    const again = engine({}, first.kept)
    again.service.handle({ type: 'chat.watch' })
    await wait()
    expect(
      again
        .of('chat.list')
        .at(-1)
        ?.chats.some((chat) => chat.id === 'ui-1'),
    ).toBe(false)
  })

  it('deletes a chat that is still being started, and sends it nothing', async () => {
    let answer: (value: unknown) => void = () => {}
    const { service, of, asked } = engine({
      'projects.createChatFolder': folder,
      'thread.start': () => new Promise((resolve) => (answer = resolve)),
      'thread.unsavedWork': () => ({ isolated: true, uncommitted: false }),
      'thread.discardWorktree': () => ({}),
      'thread.delete': () => ({}),
      'thread.sendTurn': () => ({ queued: false }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    const send = (words: string) =>
      service.handle({
        type: 'chat.send',
        chat: 'ui-1',
        parts: [{ text: words }],
        setup,
        cwd: '',
      })
    send('go')
    send('and then this')
    await wait(FLUSH_MS)
    expect(asked('thread.start')).toHaveLength(1)
    service.handle({ type: 'chat.delete', chat: 'ui-1' })
    await wait()
    // Whether it goes is not known before the server has it.
    expect(of('chat.deleted')).toEqual([])
    answer({ threadId: 'th-new' })
    await wait(FLUSH_MS)
    expect(of('chat.deleted')).toEqual([{ type: 'chat.deleted', chat: 'ui-1', gone: true }])
    // Its checkout goes first, then the chat; the messages never reach the agent.
    expect(asked('thread.discardWorktree')).toEqual([{ threadId: 'th-new' }])
    expect(asked('thread.delete')).toEqual([{ threadId: 'th-new' }])
    expect(asked('thread.sendTurn')).toEqual([])
    expect(asked('thread.start')).toHaveLength(1)
    expect(of('chat.draft')).toEqual([])
    const ids = of('chat.list')
      .at(-1)
      ?.chats.map((chat) => chat.id)
    expect(ids).not.toContain('ui-1')
    expect(ids).not.toContain('th-new')
  })

  it('brings a chat back under its own id when the server keeps what it was starting', async () => {
    let answer: (value: unknown) => void = () => {}
    let listed = PROJECTS
    const { service, of, asked } = engine({
      'projects.list': () => ({ projects: listed }),
      'projects.createChatFolder': folder,
      'thread.start': () => new Promise((resolve) => (answer = resolve)),
      'thread.unsavedWork': () => ({ isolated: false, uncommitted: false }),
      'thread.delete': () => {
        throw new Error('The disk is full.')
      },
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'ui-1', parts: [{ text: 'go' }], setup, cwd: '' })
    await wait(FLUSH_MS)
    service.handle({ type: 'chat.delete', chat: 'ui-1' })
    listed = [...PROJECTS, { ...folder(), sessions: [session({ id: 'th-new' })] }]
    answer({ threadId: 'th-new' })
    await wait(FLUSH_MS)
    // What was typed in its box since is kept under the id it had here.
    expect(of('chat.deleted')).toEqual([{ type: 'chat.deleted', chat: 'ui-1', gone: false }])
    const ids = of('chat.list')
      .at(-1)
      ?.chats.map((chat) => chat.id)
    expect(ids).toContain('ui-1')
    expect(ids).not.toContain('th-new')
    expect(asked('thread.start')).toHaveLength(1)
  })

  it('does not bring back a chat deleted before its start failed', async () => {
    let refuse: (error: Error) => void = () => {}
    const { service, of, asked } = engine({
      'projects.createChatFolder': folder,
      'projects.remove': () => ({}),
      'thread.start': () => new Promise((_, reject) => (refuse = reject)),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: [{ text: 'go' }],
      setup,
      cwd: '',
    })
    await wait(FLUSH_MS)
    service.handle({ type: 'chat.delete', chat: 'ui-1' })
    refuse(new Error('Codex is not installed.'))
    await wait(FLUSH_MS)
    expect(of('chat.draft')).toEqual([])
    expect(
      of('chat.list')
        .at(-1)
        ?.chats.some((chat) => chat.id === 'ui-1'),
    ).toBe(false)
    // The empty folder made for it goes as after any refused start.
    expect(asked('projects.remove')).toHaveLength(1)
  })

  it('keeps two failed starts apart, each message in its own chat', async () => {
    let starts = 0
    let listed = PROJECTS
    const { service, of, asked } = engine({
      'projects.list': () => ({ projects: listed }),
      'projects.createChatFolder': folder,
      'projects.remove': () => ({}),
      'thread.start': () => {
        starts++
        if (starts <= 2) throw new Error('Claude Code did not start.')
        listed = [...PROJECTS, { ...folder(), sessions: [session({ id: 'th-new' })] }]
        return { threadId: 'th-new' }
      },
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'ui-1', parts: [{ text: 'first' }], setup, cwd: '' })
    service.handle({ type: 'chat.send', chat: 'ui-2', parts: [{ text: 'second' }], setup, cwd: '' })
    await wait(FLUSH_MS)
    const drafts = of('chat.draft')
    expect(drafts.map((draft) => [draft.chat, draft.parts, draft.gone])).toEqual([
      ['ui-1', [{ text: 'first' }], undefined],
      ['ui-2', [{ text: 'second' }], undefined],
    ])
    const listedNow = of('chat.list').at(-1)?.chats ?? []
    expect(
      listedNow
        .filter((chat) => chat.state === 'failed')
        .map((chat) => chat.id)
        .sort(),
    ).toEqual(['ui-1', 'ui-2'])
    // Sent again from its own chat: it starts there.
    service.handle({ type: 'chat.send', chat: 'ui-1', parts: [{ text: 'first' }], setup, cwd: '' })
    await wait(FLUSH_MS)
    expect(asked('thread.start')).toHaveLength(3)
    // Each refused start's folder went; the start sent again made a new one.
    expect(asked('projects.remove')).toHaveLength(2)
    expect(asked('projects.createChatFolder')).toHaveLength(3)
    expect(asked('thread.sendTurn').at(-1)).toMatchObject({ threadId: 'th-new' })
  })
})

describe('what the server says about a chat', () => {
  it('follows the chat’s settings when another client changes them', async () => {
    const { service, of, transport } = engine()
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emit('thread.settings', {
      threadId: 'th-1',
      settings: { model: 'gpt-b', effort: 'high', approval: 'full' },
    })
    await wait(FLUSH_MS)
    expect(of('chat.events').at(-1)?.events).toEqual([
      { info: { setup: { agent: 'codex', model: 'gpt-b', effort: 'high', mode: 'full' } } },
    ])
  })

  it('words a move to another provider as the classic client does', async () => {
    const { service, of } = engine({
      'thread.history': () => ({
        events: [
          {
            seq: 1,
            event: {
              type: 'item.completed',
              item: {
                id: 'n1',
                turnId: '',
                type: 'notice',
                status: 'completed',
                createdAt: 5,
                notice: { kind: 'provider', provider: 'claude-code', model: 'opus-5' },
              },
            },
          },
        ],
        running: false,
        page: { olderCursor: null, snapshotSeq: 1 },
      }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(of('chat.history')[0]?.items).toEqual([
      { id: 'n1', kind: 'notice', text: 'Switched to Claude Code · opus-5' },
    ])
  })

  // The owner read "Switched to Claude Code · fable": the model by its id, not by the name the
  // model menu shows.
  const moved = (model: string) => ({
    'thread.history': () => ({
      events: [
        {
          seq: 1,
          event: {
            type: 'item.completed',
            item: {
              id: 'n1',
              turnId: '',
              type: 'notice',
              status: 'completed',
              createdAt: 5,
              notice: { kind: 'provider', provider: 'claude-code', model },
            },
          },
        },
      ],
      running: false,
      page: { olderCursor: null, snapshotSeq: 1 },
    }),
  })
  const withModels = (sources: Source[]): Source[] =>
    sources.map((one) =>
      one.id === 'claude-code'
        ? {
            ...one,
            models: [
              {
                id: 'fable',
                displayName: 'Fable 5.2',
                reasoningEfforts: [],
                isDefault: true,
              } as unknown as Source['models'][number],
            ],
          }
        : one,
    )

  it('names the model of a move as the model menu does, not by its id', async () => {
    const listed = withModels(SOURCES)
    const { service, of } = engine(moved('fable'), memory(), {
      ...roster,
      sources: () => listed,
      source: (id) => listed.find((one) => one.id === id),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(of('chat.history')[0]?.items).toEqual([
      { id: 'n1', kind: 'notice', text: 'Switched to Claude Code · Fable 5.2' },
    ])
  })

  it('words a move again by its names once the agents’ list comes', async () => {
    const late = lateRoster()
    let known = false
    const listed = withModels(SOURCES)
    const sources: RosterStore = {
      ...late,
      get known() {
        return known
      },
      source: (id) => (known ? listed.find((one) => one.id === id) : undefined),
    }
    const { service, of } = engine(moved('fable'), memory(), sources)
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    // Before the list: the agent's proper name (never "claude-code"), the model's id.
    expect(of('chat.history')[0]?.items).toEqual([
      { id: 'n1', kind: 'notice', text: 'Switched to Claude Code · fable' },
    ])
    known = true
    late.arrive()
    await wait(FLUSH_MS)
    expect(of('chat.events').at(-1)?.events).toContainEqual({
      item: { id: 'n1', kind: 'notice', text: 'Switched to Claude Code · Fable 5.2' },
    })
  })

  it('reads a chat again when the server says its log changed under it', async () => {
    let calls = 0
    const { service, of, transport, asked } = engine({
      'thread.history': (params: { afterSeq?: number }) => {
        calls += 1
        if (params.afterSeq !== undefined) return { events: [], running: false, reset: true }
        return {
          events: [
            { seq: 1, event: text(calls === 1 ? 'm1' : 'm9', calls === 1 ? 'before' : 'after') },
          ],
          running: false,
          page: { olderCursor: null, snapshotSeq: 1 },
        }
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait(FLUSH_MS)
    expect(asked('thread.history').map((params) => Object.keys(params as object).sort())).toEqual([
      ['page', 'threadId'],
      ['afterSeq', 'threadId'],
      ['page', 'threadId'],
    ])
    expect(of('chat.history').at(-1)?.items).toEqual([{ id: 'm9', kind: 'text', text: 'after' }])
  })
})

/** A turn as the server's log has it: your message, the answer and its end. */
const logged = (n: number) => [
  {
    seq: n * 10,
    event: {
      type: 'turn.started' as const,
      turn: { id: `t${n}`, threadId: 'th-1', status: 'running' as const, createdAt: n * 1000 },
    },
  },
  ...(['user', 'assistant'] as const).map((role, at) => ({
    seq: n * 10 + 1 + at,
    event: {
      type: 'item.completed' as const,
      item: {
        id: `${role === 'user' ? 'u' : 'm'}${n}`,
        turnId: `t${n}`,
        type: 'message' as const,
        role,
        status: 'completed' as const,
        text: `${role} ${n}`,
        createdAt: n * 1000 + at,
      },
    },
  })),
  {
    seq: n * 10 + 3,
    event: {
      type: 'turn.completed' as const,
      turnId: `t${n}`,
      status: 'completed' as const,
      completedAt: n * 1000 + 500,
    },
  },
]
/** A chat of `turns` turns, read a page of one turn at a time; what came after a point it
    answers with "read it again", as after a rewrite of the log. */
const paged =
  (turns: number) =>
  ({ page, afterSeq }: { page?: { before?: string }; afterSeq?: number }) => {
    if (afterSeq !== undefined) return { events: [], running: false, reset: true }
    const n = page?.before ? Number(page.before) : turns
    return {
      events: logged(n),
      running: false,
      page: { olderCursor: n > 1 ? String(n - 1) : null, snapshotSeq: turns * 10 + 3 },
    }
  }
const yours = (message?: { items: { id: string; kind: string }[] }) =>
  message?.items.filter((item) => item.kind === 'user').map((item) => item.id)

describe('a chat read again', () => {
  it('leaves the messages of earlier pages where they belong, not after the newest turn', async () => {
    const { service, of, transport } = engine({ 'thread.history': paged(3) })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.older', chat: 'th-1' })
    await wait()
    expect(yours(of('chat.history').at(-1))).toEqual(['u2', 'u3'])
    transport.emit('providerHistory.changed', { threadIds: ['th-1'] })
    await wait(FLUSH_MS)
    expect(yours(of('chat.history').at(-1))).toEqual(['u3'])
    service.handle({ type: 'chat.older', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.older', chat: 'th-1' })
    await wait()
    expect(
      of('chat.history')
        .at(-1)
        ?.items.map((item) => item.id),
    ).toEqual([1, 2, 3].flatMap((n) => [`u${n}`, `m${n}`, `turn:t${n}`]))
  })

  it('keeps a message that is still on its way at the end', async () => {
    const { service, of, transport } = engine({
      'thread.history': paged(2),
      'thread.sendTurn': () => new Promise(() => {}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.older', chat: 'th-1' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'one more' }],
      setup: { agent: 'codex', model: '', effort: '', tier: '', mode: 'ask' },
      cwd: '',
    })
    await wait()
    transport.emit('providerHistory.changed', { threadIds: ['th-1'] })
    await wait(FLUSH_MS)
    const parts = of('chat.history')
      .at(-1)
      ?.items.flatMap((item) => (item.kind === 'user' ? item.parts : []))
    expect(parts).toEqual([{ text: 'user 2' }, { text: 'one more' }])
  })
})

describe('a chat that could not be read', () => {
  it('is read again when it is opened again, and shows its turns instead of the error', async () => {
    let calls = 0
    const { service, of, asked } = engine({
      'thread.history': (params: never) => {
        if (++calls === 1) throw new Error('The database is locked.')
        return paged(1)(params)
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(of('chat.history').at(-1)).toMatchObject({ failed: 'The database is locked.' })
    expect(
      of('chat.history')
        .at(-1)
        ?.items.map((item) => item.id),
    ).toEqual(['note:load'])
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(asked('thread.history')).toHaveLength(2)
    const again = of('chat.history').at(-1)
    expect(again?.items.map((item) => item.id)).toEqual(['u1', 'm1', 'turn:t1'])
    expect(again).not.toHaveProperty('failed')
    // Read now: opening it once more asks for nothing.
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(asked('thread.history')).toHaveLength(2)
  })

  it('is read again after a reconnect', async () => {
    let calls = 0
    const { service, of, transport } = engine({
      'thread.history': (params: never) => {
        if (++calls === 1) throw new Error('The database is locked.')
        return paged(1)(params)
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait(FLUSH_MS)
    expect(
      of('chat.history')
        .at(-1)
        ?.items.map((item) => item.id),
    ).toEqual(['u1', 'm1', 'turn:t1'])
  })
})

describe('all of a chat’s earlier turns', () => {
  it('come after a page already on its way, down to the first turn', async () => {
    const answer = paged(5)
    let arrive: () => void = () => {}
    const { service, of, asked } = engine({
      'thread.history': (params: { page?: { before?: string } }) =>
        params.page?.before === '4'
          ? new Promise((resolve) => (arrive = () => resolve(answer(params))))
          : answer(params),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.older', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.older', chat: 'th-1', all: true })
    await wait()
    expect(asked('thread.history')).toHaveLength(2)
    arrive()
    await wait()
    expect(asked('thread.history')).toHaveLength(5)
    expect(yours(of('chat.history').at(-1))).toEqual(['u1', 'u2', 'u3', 'u4', 'u5'])
    expect(of('chat.history').at(-1)?.info.older).toBe(false)
  })

  it('come once when the chat is read again while they are on their way', async () => {
    const answer = paged(3)
    const held: (() => void)[] = []
    let hold = true
    const { service, of, transport } = engine({
      'thread.history': (params: { page?: { before?: string } }) =>
        params.page?.before && hold
          ? new Promise((resolve) => held.push(() => resolve(answer(params))))
          : answer(params),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.older', chat: 'th-1', all: true })
    await wait()
    transport.emit('providerHistory.changed', { threadIds: ['th-1'] })
    await wait(FLUSH_MS)
    hold = false
    for (const go of held) go()
    await wait()
    expect(
      of('chat.history')
        .at(-1)
        ?.items.map((item) => item.id),
    ).toEqual([1, 2, 3].flatMap((n) => [`u${n}`, `m${n}`, `turn:t${n}`]))
  })
})

describe('a chat left because the server kept stopping', () => {
  const back = async (transport: TestTransport) => {
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait(FLUSH_MS)
  }

  it('is not read after a reconnect, also with a turn under way, and is read when opened', async () => {
    const { service, asked, transport, of } = engine({ 'thread.history': paged(1) })
    const reads = () => asked('thread.history').length
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', seq: 20, event: started('t9') })
    service.handle({ type: 'chat.close', chat: 'th-1' })
    let before = reads()
    await back(transport)
    // Only let go of while a turn runs in it: it stays, and is read again.
    expect(reads()).toBeGreaterThan(before)

    transport.emit('thread.event', { threadId: 'th-1', seq: 21, event: started('t10') })
    service.handle({ type: 'chat.close', chat: 'th-1', crashed: true })
    before = reads()
    await back(transport)
    await back(transport)
    expect(reads()).toBe(before)
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(reads()).toBe(before + 1)
    expect(yours(of('chat.history').at(-1))).toEqual(['u1'])
    // Open again, it is followed as any other.
    await back(transport)
    expect(reads()).toBeGreaterThan(before + 1)
  })

  it('is not read again when reading it is what stopped the server', async () => {
    let fail: (error: Error) => void = () => {}
    const { service, asked, transport } = engine({
      'thread.history': () => new Promise((_, reject) => (fail = reject)),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    // The desktop can say so before the page notices that the line is gone.
    service.handle({ type: 'chat.close', chat: 'th-1', crashed: true })
    transport.emitState('reconnecting')
    fail(new Error('Connection to the server was lost.'))
    await wait()
    transport.emitState('open')
    await wait(FLUSH_MS)
    expect(asked('thread.history')).toHaveLength(1)
  })

  it('is not read again when it was only read ahead as the server stopped', async () => {
    let fail: (error: Error) => void = () => {}
    const { service, asked, transport, of } = engine({
      'thread.history': () => new Promise((_, reject) => (fail = reject)),
    })
    const stops = async () => {
      transport.emitState('reconnecting')
      fail(new Error('Connection to the server was lost.'))
      await wait()
      transport.emitState('open')
      await wait(FLUSH_MS)
    }
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1', ahead: true })
    await wait()
    await stops()
    expect(asked('thread.history')).toHaveLength(1)
    // The window hears of it, so that it lets go of the chat.
    expect(of('chat.history').at(-1)).toMatchObject({
      chat: 'th-1',
      failed: 'Connection to the server was lost.',
      items: [{ id: 'note:load' }],
    })
    // Opened, it is read again, and then after a reconnect like any other.
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    await stops()
    expect(asked('thread.history')).toHaveLength(3)
  })

  it('is given up when a reconnect reads what was read ahead and the server stops', async () => {
    let fail: ((error: Error) => void) | undefined
    const answer = paged(1)
    const { service, asked, transport } = engine({
      'thread.history': (params: never) =>
        'afterSeq' in (params as object)
          ? new Promise((_, reject) => (fail = reject))
          : answer(params),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1', ahead: true })
    await wait()
    await back(transport)
    expect(asked('thread.history')).toHaveLength(2)
    transport.emitState('reconnecting')
    fail!(new Error('Connection to the server was lost.'))
    await wait()
    transport.emitState('open')
    await wait(FLUSH_MS)
    expect(asked('thread.history')).toHaveLength(2)
  })

  it('still has a message that was on its way when it is opened again', async () => {
    const { service, transport, of } = engine({
      'thread.history': paged(1),
      'thread.sendTurn': () => new Promise(() => {}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'on its way' }],
      setup: { agent: 'codex', model: '', effort: '', tier: '', mode: 'ask' },
      cwd: '',
    })
    await wait()
    service.handle({ type: 'chat.close', chat: 'th-1', crashed: true })
    await back(transport)
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(JSON.stringify(of('chat.history').at(-1)?.items)).toContain('on its way')
  })
})

describe('a chat the window let go of', () => {
  it('is read again when it is opened, and not after a reconnect', async () => {
    const { service, of, asked, transport } = engine({ 'thread.history': paged(1) })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.close', chat: 'th-1' })
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait(FLUSH_MS)
    expect(asked('thread.history')).toHaveLength(1)
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(asked('thread.history')).toHaveLength(2)
    expect(yours(of('chat.history').at(-1))).toEqual(['u1'])
  })

  it('is kept while something of it is only here', async () => {
    const { service, asked } = engine({
      'thread.history': paged(1),
      'thread.sendTurn': () => new Promise(() => {}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'on its way' }],
      setup: { agent: 'codex', model: '', effort: '', tier: '', mode: 'ask' },
      cwd: '',
    })
    await wait()
    service.handle({ type: 'chat.close', chat: 'th-1' })
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(asked('thread.history')).toHaveLength(1)
  })

  it('is kept while a step of it is being read whole', async () => {
    const { service, asked } = engine({
      'thread.history': () => ({
        events: [
          { seq: 1, event: started() },
          {
            seq: 2,
            event: {
              type: 'item.completed',
              item: {
                id: 'step',
                turnId: 't1',
                type: 'command',
                status: 'completed',
                command: 'pnpm test',
                text: 'first\n… 9 more characters …\nlast',
                shortened: { text: 21 },
                createdAt: 1001,
              },
            },
          },
          { seq: 3, event: { type: 'turn.completed', turnId: 't1', status: 'completed' } },
        ],
        running: false,
        page: { olderCursor: null, snapshotSeq: 3 },
      }),
      'thread.item': () => new Promise(() => {}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.whole', chat: 'th-1', item: 'step' })
    service.handle({ type: 'chat.close', chat: 'th-1' })
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(asked('thread.item')).toHaveLength(1)
    expect(asked('thread.history')).toHaveLength(1)
  })

  it('is kept until the server has answered a Stop pressed in it', async () => {
    let refuse: () => void = () => {}
    const { service, asked, of, transport } = engine({
      'thread.history': paged(1),
      'thread.sendTurn': () => ({ queued: false, turnId: 't9' }),
      'thread.interrupt': () =>
        new Promise((_, reject) => (refuse = () => reject(new Error('The agent is gone.')))),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'on its way' }],
      setup: { agent: 'codex', model: '', effort: '', tier: '', mode: 'ask' },
      cwd: '',
    })
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    expect(asked('thread.interrupt')).toHaveLength(1)
    // The server has the message; its turn has not started.
    const [turn] = asked('thread.sendTurn') as { clientSubmissionId: string }[]
    transport.emit('thread.event', {
      threadId: 'th-1',
      seq: 20,
      event: {
        type: 'item.completed',
        item: {
          id: turn!.clientSubmissionId,
          turnId: 't9',
          type: 'message',
          role: 'user',
          status: 'completed',
          text: 'on its way',
          createdAt: 1002,
        },
      },
    })
    service.handle({ type: 'chat.close', chat: 'th-1' })
    refuse()
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(asked('thread.history')).toHaveLength(1)
    expect(JSON.stringify(of('chat.history').at(-1))).toContain('The agent is gone.')
  })
})

describe('what else the window asks', () => {
  it('stops a turn', async () => {
    const { service, asked } = engine({ 'thread.interrupt': () => ({}) })
    await wait()
    service.handle({ type: 'chat.stop', chat: 'th-2' })
    await wait()
    expect(asked('thread.interrupt')).toEqual([{ threadId: 'th-2' }])
  })

  it('keeps a step that failed before the Stop failed', async () => {
    const { service, transport, of } = engine({ 'thread.interrupt': () => ({}) })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const failed: DomainEvent = {
      type: 'item.completed',
      item: {
        id: 'c1',
        turnId: 't1',
        type: 'command',
        command: 'pnpm test',
        status: 'failed',
        text: 'exit 1',
        createdAt: 1001,
      },
    }
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    transport.emit('thread.event', { threadId: 'th-1', event: failed, seq: 2 })
    await wait(FLUSH_MS)
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'interrupted', completedAt: 4000 },
      seq: 3,
    })
    await wait(FLUSH_MS)
    const told = of('chat.events')
      .flatMap((message) => message.events)
      .flatMap((event) => ('item' in event && event.item.id === 'c1' ? [event.item] : []))
    expect(told.at(-1)).toMatchObject({ id: 'c1', state: 'failed' })
  })
  it('answers an ask: once, for good, or no', async () => {
    const { service, transport, asked } = engine({ 'thread.respondToApproval': () => ({}) })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    for (const [index, id] of ['a', 'b', 'c'].entries())
      transport.emit('thread.event', {
        threadId: 'th-1',
        event: {
          type: 'approval.requested',
          request: { id, kind: 'command', command: id, createdAt: 1 },
        },
        seq: 2 + index,
      })
    service.handle({ type: 'chat.answer', chat: 'th-1', item: 'ask:a', allow: true })
    service.handle({ type: 'chat.answer', chat: 'th-1', item: 'ask:b', allow: true, always: true })
    service.handle({ type: 'chat.answer', chat: 'th-1', item: 'ask:c', allow: false })
    await wait()
    expect(asked('thread.respondToApproval')).toEqual([
      { threadId: 'th-1', approvalId: 'a', decision: 'approve' },
      { threadId: 'th-1', approvalId: 'b', decision: 'approve-session' },
      { threadId: 'th-1', approvalId: 'c', decision: 'deny' },
    ])
  })

  it('answers a question by the questions’ ids, one string per pick', async () => {
    const { service, transport, asked } = engine({ 'thread.respondToUserInput': () => ({}) })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: {
        type: 'user_input.requested',
        request: {
          id: 'q1',
          turnId: 't1',
          autoResolutionMs: null,
          createdAt: 1,
          questions: [
            {
              id: 'colors',
              header: 'Colors',
              question: 'Which colors?',
              allowOther: false,
              secret: false,
              multiSelect: true,
              options: [
                { label: 'Red', description: 'warm' },
                { label: 'Blue, deep', description: 'cold' },
                { label: 'Blue', description: 'cool' },
              ],
            },
          ],
        },
      },
      seq: 1,
    })
    service.handle({
      type: 'chat.answer',
      chat: 'th-1',
      item: 'q:q1',
      allow: true,
      answers: { 'Which colors?': 'Red, Blue, deep' },
    })
    await wait()
    expect(asked('thread.respondToUserInput')).toEqual([
      { threadId: 'th-1', requestId: 'q1', answers: { colors: ['Red', 'Blue, deep'] } },
    ])
  })

  it('sends what becomes of questions, and asks how long an open one has left', async () => {
    const { service, transport, asked, of } = engine({
      'thread.settings': () => ({ questions: { ask: true, waitMinutes: null } }),
      'thread.setQuestions': (params: object) => params,
      'thread.questionWait': () => ({ wait: { leftMs: 60_000, ofMs: 300_000 } }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { wait: 5 } })
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { questions: false } })
    await wait()
    // Each keeps what the one before it chose.
    expect(asked('thread.setQuestions')).toEqual([
      { threadId: 'th-1', questions: { ask: true, waitMinutes: 5 } },
      { threadId: 'th-1', questions: { ask: false, waitMinutes: 5 } },
    ])
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: {
        type: 'user_input.requested',
        request: {
          id: 'q1',
          turnId: 't1',
          autoResolutionMs: null,
          createdAt: 1,
          questions: [
            {
              id: 'a',
              header: 'A',
              question: 'A?',
              allowOther: true,
              secret: false,
              options: null,
            },
          ],
        },
      },
      seq: 1,
    })
    service.handle({ type: 'chat.questionWait', id: 'w7', chat: 'th-1', item: 'q:q1', hold: true })
    service.handle({ type: 'chat.questionWait', id: 'w8', chat: 'th-1', item: 'q:gone' })
    await wait()
    expect(asked('thread.questionWait')).toEqual([
      { threadId: 'th-1', requestId: 'q1', hold: true },
    ])
    expect(of('chat.questionWait')).toEqual(
      expect.arrayContaining([
        { type: 'chat.questionWait', id: 'w7', wait: { leftMs: 60_000, ofMs: 300_000 } },
        { type: 'chat.questionWait', id: 'w8', wait: null },
      ]),
    )
  })

  it('skips a question with no answers at all, not with a word the agent would read', async () => {
    const { service, transport, asked, of } = engine({ 'thread.respondToUserInput': () => ({}) })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: {
        type: 'user_input.requested',
        request: {
          id: 'q3',
          turnId: 't1',
          autoResolutionMs: null,
          createdAt: 1,
          questions: [
            {
              id: 'which',
              header: 'Way',
              question: 'Which way?',
              allowOther: true,
              secret: false,
              options: [{ label: 'A', description: 'one' }],
            },
            {
              id: 'why',
              header: 'Why',
              question: 'Why?',
              allowOther: true,
              secret: false,
              options: null,
            },
          ],
        },
      },
      seq: 1,
    })
    await wait(FLUSH_MS)
    // Skip, and an answer with nothing in it, are the same.
    service.handle({ type: 'chat.answer', chat: 'th-1', item: 'q:q3', allow: false })
    await wait(FLUSH_MS)
    expect(asked('thread.respondToUserInput')).toEqual([
      { threadId: 'th-1', requestId: 'q3', answers: {} },
    ])
    const shown = of('chat.events')
      .flatMap((message) => message.events)
      .flatMap((event) => ('item' in event && event.item.id === 'q:q3' ? [event.item] : []))
      .at(-1)
    expect(shown).toMatchObject({ kind: 'question', state: 'skipped' })
  })

  it('answers typed words: a single choice whole, words alone, a hidden one never shown', async () => {
    const { service, transport, asked, of } = engine({ 'thread.respondToUserInput': () => ({}) })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: {
        type: 'user_input.requested',
        request: {
          id: 'q2',
          turnId: 't1',
          autoResolutionMs: null,
          createdAt: 1,
          questions: [
            {
              id: 'Which way?',
              header: 'Way',
              question: 'Which way?',
              allowOther: true,
              secret: false,
              options: [
                { label: 'A', description: 'one' },
                { label: 'B', description: 'two' },
              ],
            },
            {
              id: 'name',
              header: 'Name',
              question: 'What should it be called?',
              allowOther: false,
              secret: false,
              options: null,
            },
            {
              id: 'key',
              header: 'Key',
              question: 'Your API key?',
              allowOther: false,
              secret: true,
              options: null,
            },
          ],
        },
      },
      seq: 1,
    })
    await wait(FLUSH_MS)
    service.handle({
      type: 'chat.answer',
      chat: 'th-1',
      item: 'q:q2',
      allow: true,
      answers: {
        // Your own words for a single choice, holding the options' labels and a comma.
        'Which way?': 'A, B',
        'What should it be called?': '  north star  ',
        'Your API key?': 'sk-hidden',
      },
    })
    await wait(FLUSH_MS)
    expect(asked('thread.respondToUserInput')).toEqual([
      {
        threadId: 'th-1',
        requestId: 'q2',
        answers: { 'Which way?': ['A, B'], name: ['north star'], key: ['sk-hidden'] },
      },
    ])
    const shown = of('chat.events')
      .flatMap((message) => message.events)
      .flatMap((event) => ('item' in event && event.item.id === 'q:q2' ? [event.item] : []))
      .at(-1)
    expect(shown).toMatchObject({
      state: 'answered',
      answers: {
        'Which way?': 'A, B',
        'What should it be called?': 'north star',
        'Your API key?': '••••••',
      },
    })
    expect(JSON.stringify(of('chat.events'))).not.toContain('sk-hidden')
  })

  it('changes the permissions at once and sends all of a chat’s settings together', async () => {
    const { service, asked } = engine({
      'thread.settings': () => ({ model: 'gpt-a', effort: 'low', serviceTier: 'fast' }),
      'thread.setApproval': () => ({}),
      'thread.setSettings': (params: object) => params,
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { mode: 'full' } })
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { effort: 'high' } })
    await wait()
    expect(asked('thread.setApproval')).toEqual([{ threadId: 'th-1', approval: 'full' }])
    expect(asked('thread.setSettings')).toEqual([
      { threadId: 'th-1', model: 'gpt-a', effort: 'high', serviceTier: 'fast' },
    ])
  })

  it('moves a chat at rest to another account of its agent', async () => {
    const { service, asked } = engine({ 'thread.changeProvider': () => ({}) })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'default' } })
    await wait()
    expect(asked('thread.changeProvider')).toEqual([])
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'work' } })
    await wait()
    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ threadId: 'th-1', provider: 'codex', accountId: 'work' }),
    ])
  })

  it('keeps a chat with its agent, also one the list of agents does not have', async () => {
    const gone = [{ ...PROJECTS[0]!, sessions: [session({ id: 'th-9', provider: 'opencode' })] }]
    const { service, asked } = engine({
      'projects.list': () => ({ projects: gone }),
      'thread.changeProvider': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-9' })
    await wait()
    service.handle({ type: 'chat.setup', chat: 'th-9', setup: { account: 'work' } })
    await wait()
    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ threadId: 'th-9', provider: 'opencode', accountId: 'work' }),
    ])
  })

  it('leaves a working chat’s move to the server, which makes it after the turn', async () => {
    const { service, asked } = engine({
      'thread.history': () => ({
        events: [{ seq: 1, event: started() }],
        running: true,
        page: { olderCursor: null, snapshotSeq: 1 },
      }),
      'thread.changeProvider': () => ({ waiting: true }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'work' } })
    await wait()
    expect(asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ threadId: 'th-1', accountId: 'work', when: 'afterTurn' }),
    ])
  })

  it('renames, and deletes a chat only when no work would be lost', async () => {
    const { service, asked, of } = engine({
      'thread.unsavedWork': (params: { threadId: string }) => ({
        isolated: params.threadId === 'th-2',
        uncommitted: params.threadId === 'th-2',
      }),
      'thread.delete': () => ({}),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({ type: 'chat.rename', chat: 'th-1', title: '  New   name ' })
    await wait()
    expect(asked('thread.rename')).toEqual([{ threadId: 'th-1', title: 'New name' }])
    expect(of('chat.list').at(-1)?.chats[0]).toMatchObject({ id: 'th-1', title: 'New name' })
    service.handle({ type: 'chat.delete', chat: 'th-1' })
    service.handle({ type: 'chat.delete', chat: 'th-2' })
    await wait()
    expect(asked('thread.delete')).toEqual([{ threadId: 'th-1' }])
    expect(asked('thread.discardWorktree')).toEqual([])
    const came = of('chat.deleted').map(({ chat, gone }) => [chat, gone] as const)
    expect(new Map(came)).toEqual(
      new Map([
        ['th-1', true],
        ['th-2', false],
      ]),
    )
    // The one the server didn't let go is listed again.
    const ids = of('chat.list')
      .at(-1)
      ?.chats.map((chat) => chat.id)
    expect(ids).toContain('th-2')
    expect(ids).not.toContain('th-1')
  })

  it('tells a deletion that got no answer from one that was refused', async () => {
    const { service, of, transport } = engine({
      'thread.unsavedWork': () => ({ isolated: false, uncommitted: false }),
      'thread.delete': (params: { threadId: string }) => {
        const error = new Error('Not now.')
        if (params.threadId === 'th-1') error.name = 'IndeterminateRequestError'
        throw error
      },
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    const remove = async (chat: string) => {
      service.handle({ type: 'chat.delete', chat })
      await wait()
      return of('chat.deleted').at(-1)
    }
    const kept = { type: 'chat.deleted', gone: false }
    expect(await remove('th-2')).toEqual({ ...kept, chat: 'th-2' })
    expect(await remove('th-1')).toEqual({ ...kept, chat: 'th-1', lost: true })
    // Given up while the line is down: the server never had it.
    transport.emitState('reconnecting')
    expect(await remove('th-2')).toEqual({ ...kept, chat: 'th-2', lost: true })
  })

  it('deletes one of many without its own words: the window says once what stayed, and why', async () => {
    const { service, of, transport } = engine({
      'thread.unsavedWork': (params: { threadId: string }) => ({
        isolated: params.threadId === 'th-1',
        uncommitted: params.threadId === 'th-1',
      }),
      'thread.delete': () => {
        throw new Error('Not now.')
      },
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    const remove = async (chat: string, quiet?: true) => {
      service.handle({ type: 'chat.delete', chat, ...(quiet ? { quiet } : {}) })
      await wait()
      return of('chat.deleted').at(-1)
    }
    expect(await remove('th-1', true)).toEqual({
      type: 'chat.deleted',
      chat: 'th-1',
      gone: false,
      why: expect.stringContaining('committed'),
    })
    expect(await remove('th-2', true)).toEqual({
      type: 'chat.deleted',
      chat: 'th-2',
      gone: false,
      why: expect.stringContaining('Not now.'),
    })
    expect(of('engine.notice')).toEqual([])
    // One deleted alone still says it itself.
    await remove('th-1')
    expect(of('engine.notice')).toHaveLength(1)
    expect(transport).toBeTruthy()
  })

  it('searches every chat, three hits a chat', async () => {
    const hit = (threadId: string, words: string) => ({
      projectPath: 'E:/work/app',
      projectName: 'app',
      threadId,
      threadTitle: 'x',
      turnId: 't',
      provider: 'codex' as const,
      createdAt: 1,
      snippet: [{ text: words, highlighted: false }],
    })
    const { service, of, asked } = engine({
      'search.sessions': () => ({
        results: [
          hit('th-1', 'one'),
          hit('th-1', 'two'),
          hit('th-1', 'three'),
          hit('th-1', 'four'),
          hit('th-2', 'five'),
        ],
        nextCursor: null,
      }),
    })
    await wait()
    service.handle({ type: 'chat.search', id: 'ask-1', query: ' needle ' })
    service.handle({ type: 'chat.search', id: 'ask-2', query: 'x' })
    await wait()
    expect(asked('search.sessions')).toEqual([{ query: 'needle', limit: 100 }])
    const found = of('chat.found')
    expect(found.find((one) => one.id === 'ask-1')?.hits.map((one) => one.text)).toEqual([
      'one',
      'five',
      'two',
      'three',
    ])
    expect(found.find((one) => one.id === 'ask-2')?.hits).toEqual([])
  })

  it('tells two hits of a chat apart, and says which turn each is in', async () => {
    const hit = (turnId: string, resultId: string, words: string) => ({
      resultId,
      projectPath: 'E:/work/app',
      projectName: 'app',
      threadId: 'th-1',
      threadTitle: 'A',
      turnId,
      provider: 'codex' as const,
      createdAt: 1,
      snippet: [{ text: words, highlighted: false }],
    })
    const { service, of } = engine({
      'thread.history': paged(1),
      'search.sessions': () => ({
        results: [hit('t1', 'r1', '… assistant 1'), hit('t9', 'r2', 'assistant 1')],
        nextCursor: null,
      }),
    })
    await wait()
    service.handle({ type: 'chat.search', id: 'ask', query: 'assistant' })
    await wait()
    expect(of('chat.found')[0]?.hits).toMatchObject([
      { item: '', turn: 't1', result: 'r1' },
      { item: '', turn: 't9', result: 'r2' },
    ])
    // Of a chat that is open the message is known too, also from words cut out of its middle.
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.search', id: 'ask', query: 'assistant' })
    await wait()
    expect(of('chat.found')[1]?.hits[0]).toMatchObject({ item: 'm1', who: 'agent', turn: 't1' })
  })

  it('lists a folder’s commands from the newest chat’s agent', async () => {
    const { service, of, asked } = engine({
      'commands.list': () => ({
        commands: [
          { name: 'review', description: 'Review', source: 'custom', argumentHint: '[target]' },
          { name: 'compact', description: 'Compact', source: 'builtin' },
        ],
        loading: false,
      }),
    })
    await wait()
    service.handle({ type: 'chat.commands', cwd: 'E:/work/app' })
    service.handle({ type: 'chat.commands', cwd: '' })
    await wait()
    // The newest chat's id too: the server lists the commands of that chat's own account.
    expect(asked('commands.list')).toEqual([
      { provider: 'codex', projectPath: 'E:/work/app', threadId: 'th-1' },
    ])
    expect(of('chat.commands')).toEqual([
      { type: 'chat.commands', cwd: '', commands: [] },
      {
        type: 'chat.commands',
        cwd: 'E:/work/app',
        commands: [
          { name: 'review', description: 'Review', hint: '[target]', own: true },
          { name: 'compact', description: 'Compact' },
        ],
      },
    ])
  })

  it('lists what one of a provider’s agents announces once a chat of it is there', async () => {
    let sessions = [session({ id: 'th-1', title: 'First', lastActiveAt: 300 })]
    const { service, of, asked, transport } = engine({
      'projects.list': () => ({ projects: [{ ...PROJECTS[0]!, sessions }] }),
      'commands.list': () => ({
        commands: [{ name: 'compact', description: 'Compact', source: 'builtin' }],
        loading: false,
      }),
    })
    await wait()
    service.handle({ type: 'chat.commands', cwd: 'E:/work/app', agent: 'acp:kiro' })
    await wait()
    expect(asked('commands.list')).toEqual([])
    expect(of('chat.commands').at(-1)).toMatchObject({ agent: 'acp:kiro', commands: [] })

    sessions = [
      ...sessions,
      session({ id: 'th-k', title: 'K', provider: 'acp', agent: 'kiro', lastActiveAt: 400 }),
    ]
    transport.emit('projects.changed', {})
    await wait(200)
    transport.emit('commands.changed', { provider: 'acp', projectPath: 'E:/work/app' })
    await wait()
    const ask = { provider: 'acp', projectPath: 'E:/work/app', threadId: 'th-k' }
    expect(asked('commands.list')).toEqual([ask, ask])
    expect(of('chat.commands').at(-1)).toMatchObject({
      agent: 'acp:kiro',
      commands: [{ name: 'compact', description: 'Compact' }],
    })
  })

  it('refuses a fork by taking the listed copy out again', () => {
    const { service, of } = engine()
    service.handle({ type: 'chat.fork', chat: 'th-1', to: 'copy', after: 'turn:t1' })
    expect(of('chat.history')[0]).toMatchObject({ chat: 'copy', missing: true })
  })
})

describe('after a reconnect', () => {
  it('asks for what an open chat missed, from where it was', async () => {
    let calls = 0
    const { service, of, transport, asked } = engine({
      'thread.history': () =>
        ++calls === 1
          ? {
              events: [{ seq: 1, event: started() }],
              running: true,
              page: { olderCursor: null, snapshotSeq: 1 },
            }
          : { events: [{ seq: 2, event: text('m1', 'missed') }], running: true },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait(FLUSH_MS)
    expect(asked('thread.history').at(-1)).toEqual({ threadId: 'th-1', afterSeq: 1 })
    expect(of('chat.events').flatMap((message) => message.events)).toContainEqual({
      item: { id: 'm1', kind: 'text', text: 'missed' },
    })
  })
})

describe('the list after a reconnect', () => {
  const event = (id: string, one: DomainEvent, seq: number) => ({ threadId: id, event: one, seq })
  const over: DomainEvent = {
    type: 'turn.completed',
    turnId: 't1',
    status: 'completed',
    completedAt: 2000,
  }
  /** The states of th-1 and th-2 in every list told since `from`. */
  const states = (of: ReturnType<typeof engine>['of'], from: number) =>
    of('chat.list')
      .slice(from)
      .map(({ chats }) =>
        ['th-1', 'th-2'].map((id) => chats.find((chat) => chat.id === id)?.state).join(' '),
      )

  /** th-1 works and th-2 has ended, both only by their events: the rows read before them
      still say the opposite. `rows`: what the server's list says from now on. */
  async function behind(rows: (list: Projects) => Projects) {
    let after = false
    const run = engine({
      'projects.list': () => ({ projects: after ? rows(PROJECTS) : PROJECTS }),
    })
    run.service.handle({ type: 'chat.watch' })
    await wait()
    run.transport.emit('thread.event', event('th-1', started(), 1))
    run.transport.emit('thread.event', event('th-2', over, 2))
    await wait()
    expect(states(run.of, 0).at(-1)).toBe('running idle')
    after = true
    const from = run.of('chat.list').length
    run.transport.emitState('reconnecting')
    run.transport.emitState('open')
    return { ...run, from }
  }
  const said = (th1: 'idle' | 'working', th2: 'idle' | 'working') => (list: Projects) =>
    list.map((project) => ({
      ...project,
      sessions: project.sessions.map((one) =>
        one.id === 'th-1' || one.id === 'th-2'
          ? {
              ...one,
              status: one.id === 'th-1' ? th1 : th2,
              running: (one.id === 'th-1' ? th1 : th2) === 'working',
            }
          : one,
      ),
    }))

  it('never says a working chat rests, or one at rest works, while it is read', async () => {
    const { of, from } = await behind(said('working', 'idle'))
    await wait(FLUSH_MS)
    const told = states(of, from)
    expect(told.length).toBeGreaterThan(0)
    expect(new Set(told)).toEqual(new Set(['running idle']))
  })

  it('takes a turn that ended in the gap from the list', async () => {
    const { of, from } = await behind(said('idle', 'idle'))
    await wait(FLUSH_MS)
    expect(states(of, from).at(-1)).toBe('idle idle')
  })

  it('keeps what an event says after the reconnect', async () => {
    // The list was put together just before the event.
    const { of, from, transport } = await behind(said('working', 'idle'))
    transport.emit('thread.event', event('th-2', { ...started('t2') }, 3))
    await wait(FLUSH_MS)
    expect(states(of, from).at(-1)).toBe('running running')
  })
})

describe('a message on its way when the connection goes', () => {
  const setup = { agent: 'codex', model: '', effort: '', mode: 'ask' as const }
  /** What the transport rejects a request with that was sent and never answered. */
  const lost = () => {
    const error = new Error('Connection to the server was closed.')
    error.name = 'IndeterminateRequestError'
    return error
  }
  const image = { name: 'shot.png', mime: 'image/png', data: 'AAAA' }
  const parts = [{ text: 'fix the header ' }, { image }]
  const saved = () => ({ path: 'E:/data/att/1.png' })
  async function sendLost(answers: Answers) {
    /** The line goes with what the server is being asked. */
    const goes = (method: 'thread.sendTurn' | 'attachments.saveImage'): Answers => {
      const answer = answers[method]
      if (!answer) return {}
      return {
        [method]: (params: never) => {
          made.transport.emitState('reconnecting')
          return answer(params)
        },
      }
    }
    const made = engine({
      'attachments.saveImage': saved,
      ...answers,
      ...goes('thread.sendTurn'),
      ...goes('attachments.saveImage'),
    })
    await wait()
    made.service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    made.service.handle({ type: 'chat.send', chat: 'th-1', parts, setup })
    await wait(FLUSH_MS)
    return made
  }
  const users = (items: ChatItem[] | undefined) => items?.filter((item) => item.kind === 'user')

  it('goes back to its box when the server does not have it', async () => {
    const { of, transport } = await sendLost({
      'thread.sendTurn': () => {
        throw lost()
      },
    })
    expect(of('chat.draft')).toEqual([])
    transport.emitState('open')
    await wait(FLUSH_MS)
    expect(of('chat.draft')).toEqual([
      expect.objectContaining({
        chat: 'th-1',
        parts,
        why: 'That message may not have been sent: the connection was lost. Send it again if it isn’t here.',
      }),
    ])
    expect(users(of('chat.history').at(-1)?.items)).toEqual([])
  })

  it('stays in the chat when it waits there', async () => {
    let id = ''
    const { of, transport } = await sendLost({
      'thread.sendTurn': (params: { clientSubmissionId: string }) => {
        id = params.clientSubmissionId
        throw lost()
      },
      'thread.queue': () => ({
        items: id ? [{ id, text: 'fix the header ', attachments: [], createdAt: 5 }] : [],
        canSteer: false,
      }),
    })
    transport.emitState('open')
    await wait(FLUSH_MS)
    expect(of('chat.draft')).toEqual([])
  })

  it('is let go of by its box when the server had only been starting the agent', async () => {
    let id = ''
    const { of, transport } = await sendLost({
      'thread.sendTurn': (params: { clientSubmissionId: string }) => {
        id = params.clientSubmissionId
        throw lost()
      },
    })
    transport.emitState('open')
    await wait(FLUSH_MS)
    expect(of('chat.draft')).toHaveLength(1)
    expect(of('chat.draft')[0]!.item).toBe(id)
    transport.emit('thread.event', {
      threadId: 'th-1',
      seq: 5,
      event: {
        type: 'item.completed',
        item: {
          id,
          turnId: 't9',
          type: 'message',
          role: 'user',
          status: 'completed',
          text: 'fix the header ',
          createdAt: 9,
        },
      },
    })
    await wait(FLUSH_MS)
    expect(of('chat.draftSent')).toEqual([{ type: 'chat.draftSent', chat: 'th-1', item: id }])
    // It's there, and the note that it may not be is gone.
    const items = of('chat.history').at(-1)?.items
    expect(users(items)).toHaveLength(1)
    expect(items?.filter((item) => item.kind === 'notice')).toEqual([])
  })

  it('is not sent at all when its picture was still on its way', async () => {
    const { of, asked } = await sendLost({
      'attachments.saveImage': () => {
        throw lost()
      },
    })
    expect(asked('thread.sendTurn')).toEqual([])
    expect(of('chat.draft')).toEqual([
      expect.objectContaining({
        chat: 'th-1',
        parts,
        why: expect.stringContaining('That message wasn’t sent: '),
      }),
    ])
  })

  it('refuses a picture over the server’s limit before it is sent', async () => {
    const { service, of, asked } = engine({ 'attachments.saveImage': saved })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const big = [{ image: { ...image, data: 'A'.repeat(34_952_540) } }, { text: 'this one' }]
    service.handle({ type: 'chat.send', chat: 'th-1', parts: big, setup })
    await wait(FLUSH_MS)
    expect(asked('attachments.saveImage')).toEqual([])
    expect(of('chat.draft')[0]!.why).toBe(
      'That message wasn’t sent: the picture “shot.png” is larger than 25 MB',
    )
    expect(of('chat.draft')[0]!.parts).toEqual(big)
  })
})

describe('picks', () => {
  it('takes joined picks apart by the options’ labels', () => {
    expect(picks('A, B', ['A', 'B', 'C'])).toEqual(['A', 'B'])
    expect(picks('Blue, deep, Red', ['Red', 'Blue, deep', 'Blue'])).toEqual(['Red', 'Blue, deep'])
    expect(picks('A, something else', ['A', 'B'])).toEqual(['A', 'something else'])
    expect(picks('free words', [])).toEqual(['free words'])
  })
})

describe('a message on its way before its turn starts', () => {
  const setup = { agent: 'codex', model: '', effort: '', mode: 'ask' as const }
  const stateOf = (of: ReturnType<typeof engine>['of'], id: string) =>
    of('chat.list')
      .at(-1)
      ?.chats.find((chat) => chat.id === id)?.state

  /** A chat at rest whose agent takes its time to start: sendTurn answers when told. */
  async function slow(answer: () => unknown = () => ({ queued: false, turnId: 't1' })) {
    let take: () => void = () => {}
    const run = engine({
      'thread.sendTurn': () => new Promise((resolve) => (take = () => resolve(answer()))),
      'thread.interrupt': () => ({}),
    })
    run.service.handle({ type: 'chat.watch' })
    await wait()
    run.service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    run.service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'wait please' }], setup })
    await wait()
    return { ...run, take: () => take() }
  }

  it('counts the chat as working from the send until its turn starts', async () => {
    const { of, take, transport } = await slow()
    expect(stateOf(of, 'th-1')).toBe('running')
    take()
    await wait()
    expect(stateOf(of, 'th-1')).toBe('running')
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 2000 },
      seq: 2,
    })
    await wait()
    expect(stateOf(of, 'th-1')).toBe('idle')
  })

  it('says that the agent is starting once it takes long, until the turn starts', async () => {
    const { of, take, transport } = await slow()
    const doing = () =>
      of('chat.events')
        .flatMap((one) => one.events)
        .findLast((one) => 'info' in one && one.info.doing !== undefined)
    // An agent that is up answers within this: nothing flashes by.
    await wait(3900)
    expect(doing()).toBeUndefined()
    await wait(200 + FLUSH_MS)
    expect(doing()).toMatchObject({ info: { doing: 'Starting Codex' } })
    take()
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    await wait(FLUSH_MS)
    expect(doing()).toMatchObject({ info: { doing: '' } })
  })

  it('no longer says so when the message was not sent', async () => {
    const run = engine({
      'thread.sendTurn': () =>
        new Promise((_, reject) => setTimeout(() => reject(new Error('It did not start.')), 9000)),
    })
    run.service.handle({ type: 'chat.watch' })
    await wait()
    run.service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    run.service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'x' }], setup })
    await wait(4100 + FLUSH_MS)
    expect(run.of('chat.events').at(-1)?.events).toEqual([{ info: { doing: 'Starting Codex' } }])
    // The message goes back to its box, and the chat is told anew without it.
    await wait(5000 + FLUSH_MS)
    expect(run.of('chat.history').at(-1)?.info.doing).toBe('')
    expect(run.of('chat.draft').at(-1)?.why).toContain('It did not start.')
  })

  it('is at rest again when the message was not sent', async () => {
    // The server refuses it: nothing starts.
    const refused = engine({ 'thread.sendTurn': () => Promise.reject(new Error('no')) })
    refused.service.handle({ type: 'chat.watch' })
    await wait()
    refused.service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    refused.service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'x' }], setup })
    await wait(FLUSH_MS)
    expect(stateOf(refused.of, 'th-1')).toBe('idle')
  })

  it('is at rest again when the message only waits (a Stop held the queue)', async () => {
    const { of, take } = await slow(() => ({
      queued: true,
      queuedTurn: { id: 'q1', text: 'wait please', attachments: [], createdAt: 5 },
    }))
    expect(stateOf(of, 'th-1')).toBe('running')
    take()
    await wait()
    expect(stateOf(of, 'th-1')).toBe('idle')
  })

  /**
   * Continue after a restart, in the order the server tells it: it puts it before the message that
   * waited, takes it out of the list at once, answers, and only then takes the restore point and
   * starts the agent. `runs`: what the server says of the chat when it is asked meanwhile.
   */
  async function continued(runs: () => boolean = () => true) {
    const waits = (id: string, text: string) => ({ id, text, attachments: [], createdAt: 5 })
    let take: () => void = () => {}
    let go = ''
    const run = engine({
      'thread.history': (params: { afterSeq?: number }) => ({
        events: [],
        running: params.afterSeq !== undefined && runs(),
        page: { olderCursor: null, snapshotSeq: 0 },
      }),
      'thread.queue': () => ({ items: [waits('q1', 'tests')], canSteer: false, held: true }),
      'thread.sendTurn': (params: { clientSubmissionId: string }) =>
        new Promise((resolve) => {
          go = params.clientSubmissionId
          take = () => resolve({ queued: true, queuedTurn: waits(go, 'go on') })
        }),
      'thread.steerQueuedTurn': () => new Promise(() => {}),
      'thread.interrupt': () => ({}),
    })
    run.service.handle({ type: 'chat.watch' })
    await wait()
    run.service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    run.service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'go on' }],
      setup,
      ahead: true,
    })
    await wait()
    const list = (ids: string[], held = false) =>
      run.transport.emit('thread.queue', {
        threadId: 'th-1',
        items: ids.map((id) => waits(id, id === go ? 'go on' : 'tests')),
        canSteer: false,
        held,
      })
    list([go, 'q1'])
    list(['q1'])
    take()
    await wait()
    /** The messages that wait in the window, as what it was told leaves them. */
    const waiting = () => {
      const rows = new Map<string, ChatItem>()
      for (const message of run.out) {
        if (message.type === 'chat.history') {
          rows.clear()
          for (const item of message.items) rows.set(item.id, item)
        }
        if (message.type === 'chat.events')
          for (const event of message.events)
            if ('item' in event) rows.set(event.item.id, event.item)
      }
      return [...rows.values()].flatMap((row) =>
        row.kind === 'user' && row.queued ? [row.id] : [],
      )
    }
    const state = () => stateOf(run.of, 'th-1')
    const queue = () => run.of('chat.queue').at(-1)
    return { ...run, go, list, waiting, state, queue }
  }

  it('works, with its row there, until the turn starts, however long that takes', async () => {
    const { go, state, waiting, transport } = await continued()
    for (let seconds = 0; seconds < 45; seconds++) {
      await wait(1000)
      expect(state()).toBe('running')
      expect(waiting()).toContain(go)
    }
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: {
        type: 'item.completed',
        item: {
          id: go,
          turnId: 't1',
          type: 'message',
          role: 'user',
          status: 'completed',
          text: 'go on',
          createdAt: 1001,
        },
      },
      seq: 2,
    })
    await wait(STARTED_MS)
    expect(state()).toBe('running')
    expect(waiting()).toEqual(['q1'])
  })

  it('rests with it in the list again when the agent did not take it, and it waits for you', async () => {
    const { go, list, state, waiting, queue, service, asked } = await continued()
    await wait(500)
    // The server holds nothing, yet it does not try again by itself.
    list([go, 'q1'])
    await wait(FLUSH_MS)
    expect(state()).toBe('idle')
    expect(queue()).toMatchObject({ items: [go, 'q1'], held: true })
    await wait(STARTED_MS)
    expect(waiting().toSorted()).toEqual([go, 'q1'].toSorted())
    // Sent again it goes, and the chat works from then on.
    service.handle({ type: 'chat.queued', chat: 'th-1', item: go })
    await wait()
    expect(asked('thread.steerQueuedTurn')).toEqual([{ threadId: 'th-1', queuedTurnId: go }])
    expect(state()).toBe('running')
    list(['q1'])
    expect(queue()).toMatchObject({ items: ['q1'], held: false })
    await wait(3 * STARTED_MS)
    expect(state()).toBe('running')
    expect(waiting()).toContain(go)
  })

  it('rests when a Stop holds it before its turn has started', async () => {
    const { go, list, state, waiting } = await continued()
    await wait(500)
    list([go, 'q1'], true)
    await wait(STARTED_MS)
    expect(state()).toBe('idle')
    expect(waiting()).toContain(go)
  })

  it('rests once the server says that no turn is being started', async () => {
    let runs = true
    const { go, state, waiting, queue } = await continued(() => runs)
    await wait(STARTED_MS + 1000)
    expect(state()).toBe('running')
    runs = false
    await wait(STARTED_MS)
    expect(state()).toBe('idle')
    expect(waiting()).not.toContain(go)
    // Nor does anything send the other one.
    expect(queue()).toMatchObject({ items: ['q1'], held: true })
  })

  it('works while a waiting message that it did not send itself is started', async () => {
    let runs = true
    const { list, state, waiting, transport } = await continued(() => runs)
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 2000 },
      seq: 2,
    })
    list([])
    await wait(STARTED_MS)
    expect(state()).toBe('running')
    expect(waiting()).toContain('q1')
    // One that was taken back in another window starts nothing.
    runs = false
    await wait(STARTED_MS)
    expect(state()).toBe('idle')
    expect(waiting()).not.toContain('q1')
  })

  it('is at rest again after STARTED_MS when no turn start comes', async () => {
    const { of, take } = await slow()
    take()
    await wait(STARTED_MS)
    expect(stateOf(of, 'th-1')).toBe('idle')
  })

  it('sends a Stop pressed meanwhile right behind the message, once', async () => {
    const { service, asked, take, of, transport } = await slow()
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    // The agent may never answer the message: the server ends it for the Stop.
    expect(asked('thread.interrupt')).toEqual([{ threadId: 'th-1' }])
    // At rest from the click, also once the turn it stops has started.
    expect(stateOf(of, 'th-1')).toBe('idle')
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    await wait()
    expect(stateOf(of, 'th-1')).toBe('idle')
    take()
    await wait()
    expect(asked('thread.interrupt')).toEqual([{ threadId: 'th-1' }])
  })

  it('sends a Stop for the move at once, and again behind a message that goes all the same', async () => {
    let made: () => void = () => {}
    const { service, asked, transport } = engine({
      'thread.changeProvider': () => new Promise((resolve) => (made = () => resolve({}))),
      'thread.sendTurn': () => new Promise(() => {}),
      'thread.interrupt': () => ({}),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.setup', chat: 'th-1', setup: { agent: 'claude-code' } })
    const moving = { ...setup, agent: 'claude-code' }
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'go' }], setup: moving })
    await wait()
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    expect(asked('thread.changeProvider')).toHaveLength(1)
    expect(asked('thread.interrupt')).toHaveLength(1)

    // The next agent was up before the Stop got there.
    made()
    await wait()
    const order = transport.requests
      .map((request) => request.method)
      .filter((method) => method === 'thread.sendTurn' || method === 'thread.interrupt')
    expect(order).toEqual(['thread.interrupt', 'thread.sendTurn', 'thread.interrupt'])
  })

  it('shows the turn running again when the kept Stop is refused', async () => {
    let take: () => void = () => {}
    let refuse: () => void = () => {}
    const { service, of, transport } = engine({
      'thread.sendTurn': () =>
        new Promise((resolve) => (take = () => resolve({ queued: false, turnId: 't1' }))),
      'thread.interrupt': () =>
        new Promise((_, reject) => (refuse = () => reject(new Error('the agent refused')))),
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'go' }], setup })
    await wait()
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    await wait()
    expect(stateOf(of, 'th-1')).toBe('idle')
    refuse()
    take()
    await wait(FLUSH_MS)
    expect(stateOf(of, 'th-1')).toBe('running')
  })

  it('stops a turn that runs at once, also with a message on its way', async () => {
    const { service, asked, transport } = await slow()
    transport.emit('thread.event', { threadId: 'th-1', event: started(), seq: 1 })
    await wait()
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    expect(asked('thread.interrupt')).toEqual([{ threadId: 'th-1' }])
  })

  it('forgets a Stop for a message that was not sent', async () => {
    let fail = true
    const { service, asked } = engine({
      'thread.sendTurn': () =>
        fail ? Promise.reject(new Error('no')) : { queued: false, turnId: 't2' },
      'thread.interrupt': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'x' }], setup })
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    fail = false
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'y' }], setup })
    await wait()
    expect(asked('thread.sendTurn')).toHaveLength(2)
    // It went with the first message; the second one runs.
    expect(asked('thread.interrupt')).toHaveLength(1)
  })

  /** A chat whose agent answers each message when told: `answer[0]` is the first one's. */
  async function answering() {
    const answer: Array<{ take: () => void; refuse: () => void }> = []
    const run = engine({
      'thread.sendTurn': () =>
        new Promise((resolve, reject) => {
          const turnId = `t${String(answer.length + 1)}`
          answer.push({
            take: () => resolve({ queued: false, turnId }),
            refuse: () => reject(new Error('it was stopped before the agent answered.')),
          })
        }),
      'thread.interrupt': () => ({}),
    })
    run.service.handle({ type: 'chat.watch' })
    await wait()
    run.service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const send = (text: string) =>
      run.service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text }], setup })
    const stop = () => run.service.handle({ type: 'chat.stop', chat: 'th-1' })
    const calls = () =>
      run.transport.requests
        .map((request) => request.method)
        .filter((method) => method === 'thread.sendTurn' || method === 'thread.interrupt')
    return { ...run, answer, send, stop, calls }
  }

  it('does not stop a message written after the Stop of one the agent never answered', async () => {
    const { of, answer, send, stop, calls } = await answering()
    send('never answered')
    await wait()
    stop()
    await wait()
    expect(stateOf(of, 'th-1')).toBe('idle')
    // The server takes a while to end the agent; the next message waits for that.
    send('the next one')
    await wait()
    expect(stateOf(of, 'th-1')).toBe('running')
    expect(calls()).toEqual(['thread.sendTurn', 'thread.interrupt'])

    answer[0]!.refuse()
    await wait()
    expect(calls()).toEqual(['thread.sendTurn', 'thread.interrupt', 'thread.sendTurn'])
    answer[1]!.take()
    await wait(FLUSH_MS)
    expect(calls()).toEqual(['thread.sendTurn', 'thread.interrupt', 'thread.sendTurn'])
    expect(stateOf(of, 'th-1')).toBe('running')
  })

  it('stops every message that was on its way when Stop was pressed', async () => {
    const { of, answer, send, stop, calls } = await answering()
    send('one')
    send('two')
    await wait()
    stop()
    await wait()
    answer[0]!.take()
    await wait()
    expect(stateOf(of, 'th-1')).toBe('idle')
    answer[1]!.take()
    await wait()
    expect(calls()).toEqual([
      'thread.sendTurn',
      'thread.interrupt',
      'thread.sendTurn',
      'thread.interrupt',
    ])
    expect(stateOf(of, 'th-1')).toBe('idle')
  })
})
