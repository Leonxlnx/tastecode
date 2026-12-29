import type { HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { DomainEvent, MethodName, ResultOf } from '../core/dev'
import { createProjectsStore } from '../core/projects'
import type { Kept, RosterStore } from '../core/types'
import { createChatService } from './service'

type Projects = ResultOf<'projects.list'>['projects']

const session = (over: Partial<Projects[number]['sessions'][number]> & { id: string }) => ({
  title: 'A chat',
  provider: 'codex' as const,
  createdAt: 100,
  running: false,
  ...over,
})

const roster: RosterStore = {
  known: true,
  sources: () => [],
  source: () => undefined,
  defaults: () => ({ source: 'codex', model: '' }),
  activeAccount: () => undefined,
  subscribe: () => () => {},
}

function memory(): Kept {
  const all = new Map<string, string>()
  return {
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

const ask = (id: string): DomainEvent => ({
  type: 'approval.requested',
  request: { id, kind: 'command', command: 'npm test', createdAt: 10 },
})

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

function engine(projects: Projects, answers: Answers = {}) {
  let listed = projects
  const all: Answers = {
    'projects.list': () => ({ projects: listed }),
    'thread.history': () => ({
      events: [],
      running: false,
      page: { olderCursor: null, snapshotSeq: 0 },
    }),
    ...answers,
  }
  const resolver: TestRequestResolver = (method, params) => {
    const answer = all[method]
    if (!answer) throw new Error(`Unhandled test request: ${method}`)
    return answer(params as never)
  }
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const store = createProjectsStore(connection)
  const out: HostMessage[] = []
  const service = createChatService({
    connection,
    projects: store,
    roster,
    emit: (m) => out.push(m),
    kept: memory(),
  })
  const lists = () =>
    out.filter((m): m is Extract<HostMessage, { type: 'chat.list' }> => m.type === 'chat.list')
  const waitingOf = (id: string) =>
    lists()
      .at(-1)
      ?.chats.find((chat) => chat.id === id)?.waiting
  const asked = (method: MethodName) =>
    transport.requests.filter((one) => one.method === method).map((one) => one.params)
  return {
    transport,
    service,
    out,
    lists,
    waitingOf,
    asked,
    relist: (next: Projects) => {
      listed = next
      return store.refresh()
    },
  }
}

const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

const PROJECT = (sessions: Projects[number]['sessions']): Projects => [
  { path: 'E:/work/app', name: 'app', pinned: false, createdAt: 1, sessions },
]

describe('what waits for you, in the chat list', () => {
  it('reads, without marking it read, the ask a chat waited on before the window started', async () => {
    const { service, waitingOf, asked } = engine(
      PROJECT([
        session({ id: 'th-1', status: 'approval' }),
        session({ id: 'th-2', status: 'idle' }),
      ]),
      {
        'thread.history': () => ({
          events: [
            {
              seq: 1,
              event: {
                type: 'turn.started',
                turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 5 },
              },
            },
            { seq: 2, event: ask('a1') },
          ],
          running: true,
          page: { olderCursor: null, snapshotSeq: 2 },
        }),
      },
    )
    service.handle({ type: 'chat.watch' })
    await wait()
    // Only the chat the server lists as waiting is read, and only its newest turn, as a peek.
    expect(asked('thread.history')).toEqual([
      { threadId: 'th-1', peek: true, page: { turnLimit: 1 } },
    ])
    expect(waitingOf('th-1')).toEqual([
      { id: 'a1', kind: 'approval', text: 'npm test', whole: true, since: 10 },
    ])
    expect(waitingOf('th-2')).toBeUndefined()
  })

  it('works on once the last ask from before the window started is answered', async () => {
    const { service, transport, lists } = engine(
      PROJECT([session({ id: 'th-1', status: 'approval' })]),
      {
        'thread.history': () => ({
          events: ['a1', 'a2'].map((id, index) => ({ seq: index + 1, event: ask(id) })),
          running: true,
          page: { olderCursor: null, snapshotSeq: 2 },
        }),
      },
    )
    const state = () => lists().at(-1)?.chats[0]?.state
    const resolved = async (id: string, seq: number) => {
      const event: DomainEvent = { type: 'approval.resolved', id }
      transport.emit('thread.event', { threadId: 'th-1', event, seq })
      await wait()
    }
    service.handle({ type: 'chat.watch' })
    await wait()
    expect(state()).toBe('waiting')
    // The server's list still says it waits: nothing announces an answer there.
    await resolved('a1', 3)
    expect(state()).toBe('waiting')
    await resolved('a2', 4)
    expect(state()).toBe('running')
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      seq: 5,
    })
    await wait()
    expect(state()).toBe('idle')
  })

  it('takes an ask answered in another window off at once, and lists it only once', async () => {
    const { service, transport, waitingOf, lists } = engine(
      PROJECT([session({ id: 'th-1', status: 'idle' })]),
    )
    service.handle({ type: 'chat.watch' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', event: ask('a1'), seq: 1 })
    transport.emit('thread.event', { threadId: 'th-1', event: ask('a1'), seq: 2 })
    await wait()
    expect(waitingOf('th-1')).toHaveLength(1)
    const before = lists().length
    // Answered elsewhere: the server says it is resolved.
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'approval.resolved', id: 'a1' },
      seq: 3,
    })
    await wait()
    expect(lists().length).toBe(before + 1)
    expect(waitingOf('th-1')).toBeUndefined()
  })

  it('a chat that is stopped takes its asks with it', async () => {
    const { service, transport, waitingOf } = engine(
      PROJECT([session({ id: 'th-1', status: 'idle' })]),
    )
    service.handle({ type: 'chat.watch' })
    await wait()
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 5 },
      },
      seq: 1,
    })
    transport.emit('thread.event', { threadId: 'th-1', event: ask('a1'), seq: 2 })
    await wait()
    expect(waitingOf('th-1')).toHaveLength(1)
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'interrupted' },
      seq: 3,
    })
    await wait()
    expect(waitingOf('th-1')).toBeUndefined()
  })

  it('a chat that is deleted takes its items with it', async () => {
    const { service, transport, waitingOf, relist } = engine(
      PROJECT([session({ id: 'th-1', status: 'idle' }), session({ id: 'th-2', status: 'idle' })]),
    )
    service.handle({ type: 'chat.watch' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', event: ask('a1'), seq: 1 })
    await wait()
    expect(waitingOf('th-1')).toHaveLength(1)
    await relist(PROJECT([session({ id: 'th-2', status: 'idle' })]))
    await wait()
    expect(waitingOf('th-1')).toBeUndefined()
  })

  it('is answered by its own id, also while its chat is not open', async () => {
    const { service, transport, asked } = engine(
      PROJECT([session({ id: 'th-1', status: 'idle' })]),
      { 'thread.respondToApproval': () => ({}) },
    )
    service.handle({ type: 'chat.watch' })
    await wait()
    for (const [index, id] of ['a1', 'a2'].entries())
      transport.emit('thread.event', { threadId: 'th-1', event: ask(id), seq: 1 + index })
    await wait()
    service.handle({ type: 'chat.answer', chat: 'th-1', item: '', ask: 'a1', allow: true })
    service.handle({ type: 'chat.answer', chat: 'th-1', item: '', ask: 'a2', allow: false })
    // One that has ended meanwhile, and one of a chat that is not there: nobody is told.
    service.handle({ type: 'chat.answer', chat: 'th-1', item: '', ask: 'gone', allow: true })
    service.handle({ type: 'chat.answer', chat: 'nope', item: '', ask: 'a1', allow: true })
    await wait()
    expect(asked('thread.respondToApproval')).toEqual([
      { threadId: 'th-1', approvalId: 'a1', decision: 'approve' },
      { threadId: 'th-1', approvalId: 'a2', decision: 'deny' },
    ])
  })

  it('reads the current list when another device already answered', async () => {
    const { service, transport, out, asked } = engine(
      PROJECT([session({ id: 'th-1', status: 'idle' })]),
      {
        'thread.respondToApproval': () => ({ alreadyAnswered: true }),
        'thread.history': () => ({ events: [], running: false }),
      },
    )
    service.handle({ type: 'chat.watch' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', event: ask('a1'), seq: 1 })
    await wait()
    service.handle({ type: 'chat.answer', chat: 'th-1', item: '', ask: 'a1', allow: true })
    await wait()
    expect(asked('thread.history')).toContainEqual({
      threadId: 'th-1',
      peek: true,
      page: { turnLimit: 1 },
    })
    expect(out.filter((one) => one.type === 'engine.notice')).toEqual([])
  })

  it('says so when that answer does not go through', async () => {
    const { service, transport, out } = engine(PROJECT([session({ id: 'th-1', status: 'idle' })]), {
      'thread.respondToApproval': () => {
        throw new Error('It has ended')
      },
    })
    service.handle({ type: 'chat.watch' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', event: ask('a1'), seq: 1 })
    await wait()
    service.handle({ type: 'chat.answer', chat: 'th-1', item: '', ask: 'a1', allow: true })
    await wait()
    expect(out.filter((one) => one.type === 'engine.notice')).toEqual([
      { type: 'engine.notice', text: 'That answer didn’t go through: It has ended' },
    ])
  })

  it('sends no new list for streamed text', async () => {
    const { service, transport, lists } = engine(PROJECT([session({ id: 'th-1', status: 'idle' })]))
    service.handle({ type: 'chat.watch' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', event: ask('a1'), seq: 1 })
    await wait()
    const before = lists().length
    for (let n = 0; n < 50; n += 1)
      transport.emit('thread.event', {
        threadId: 'th-1',
        event: { type: 'item.delta', turnId: 't1', itemId: 'm1', textDelta: 'word ' },
        seq: 2 + n,
      })
    await wait()
    expect(lists().length).toBe(before)
  })
})

describe('a helper that waits for you', () => {
  type Agent = NonNullable<Extract<DomainEvent, { type: 'item.completed' }>['item']['subagent']>
  const beans = (over: Partial<Agent> = {}): Agent => ({
    id: 'a1',
    name: 'Beans',
    description: 'Count the beans',
    state: 'running',
    threadId: 'child-1',
    ...over,
  })
  const row = (subagent: Agent, id = 'subagent-1'): DomainEvent => ({
    type: 'item.completed',
    item: { id, turnId: 't1', type: 'tool_call', status: 'completed', createdAt: 5, subagent },
  })
  const HELPER = {
    id: 'helper:subagent-1',
    kind: 'approval',
    text: 'Beans: Count the beans',
    helper: 'subagent-1',
    since: 1_000,
  }

  it('is in its chat’s list from when it asks until it goes on', async () => {
    vi.setSystemTime(1_000)
    const { service, transport, waitingOf, lists } = engine(
      PROJECT([session({ id: 'th-1', status: 'idle' })]),
    )
    const say = async (event: DomainEvent, seq: number) => {
      transport.emit('thread.event', { threadId: 'th-1', event, seq })
      await wait()
    }
    service.handle({ type: 'chat.watch' })
    await wait()
    // Not started yet, it asks in the chat itself: that ask is the chat's own.
    await say(row(beans({ threadId: undefined, attention: 'approval' })), 1)
    expect(waitingOf('th-1')).toBeUndefined()
    await say(row(beans()), 2)
    expect(waitingOf('th-1')).toBeUndefined()
    await say(row(beans({ attention: 'approval' })), 3)
    expect(waitingOf('th-1')).toEqual([HELPER])
    // The chat itself is as it was: its box sends, its turn is over.
    expect(lists().at(-1)?.chats[0]?.state).toBe('idle')
    const told = lists().length
    // Its row again, with nothing new for you, and the end of the chat's own turn.
    await say(row(beans({ attention: 'approval', toolUses: 3 })), 4)
    expect(lists().length).toBe(told)
    await say({ type: 'turn.completed', turnId: 't1', status: 'completed' }, 5)
    expect(waitingOf('th-1')).toEqual([HELPER])
    await say(row(beans({ toolUses: 4 })), 6)
    expect(waitingOf('th-1')).toBeUndefined()
    await say(row(beans({ attention: 'input' })), 7)
    expect(waitingOf('th-1')?.[0]?.kind).toBe('question')
    await say(row(beans({ state: 'interrupted' })), 8)
    expect(waitingOf('th-1')).toBeUndefined()
  })

  it('is read for the chats at work when the window starts, and never for one at rest', async () => {
    vi.setSystemTime(1_000)
    const background = { agents: 1, commands: 0, since: 1 }
    const { service, transport, waitingOf, asked, relist } = engine(
      PROJECT([
        session({ id: 'th-1', status: 'idle', background }),
        session({ id: 'th-2', status: 'idle' }),
      ]),
      {
        'thread.subagents': () => ({
          subagents: [
            { itemId: 'subagent-1', createdAt: 5, subagent: beans({ attention: 'approval' }) },
            { itemId: 'subagent-0', createdAt: 4, subagent: beans({ state: 'completed' }) },
          ],
        }),
      },
    )
    service.handle({ type: 'chat.watch' })
    await wait()
    expect(waitingOf('th-1')).toEqual([HELPER])
    await relist(
      PROJECT([
        session({ id: 'th-1', status: 'idle', background }),
        session({ id: 'th-2', status: 'working', running: true }),
      ]),
    )
    await wait()
    // Once: from then on its events say it, and th-2's have been heard from the start.
    expect(asked('thread.subagents')).toEqual([{ threadId: 'th-1' }])
    transport.emit('thread.event', { threadId: 'th-1', event: row(beans()), seq: 9 })
    await wait()
    expect(waitingOf('th-1')).toBeUndefined()
  })

  it('stays over a reconnect until the server’s word on it is there', async () => {
    vi.setSystemTime(1_000)
    let answer: (value: unknown) => void = () => {}
    const { service, transport, waitingOf, lists, asked } = engine(
      PROJECT([session({ id: 'th-1', status: 'working', running: true })]),
      { 'thread.subagents': () => new Promise((resolve) => (answer = resolve)) },
    )
    const listed = (...subagents: Agent[]) => ({
      subagents: subagents.map((subagent, i) => ({
        itemId: `subagent-${i + 1}`,
        createdAt: 5,
        subagent,
      })),
    })
    const asks = beans({ attention: 'approval' })
    service.handle({ type: 'chat.watch' })
    await wait()
    answer(listed(asks))
    await wait()
    expect(waitingOf('th-1')).toEqual([HELPER])

    // The chats' list comes first, the one of its helpers after it. A window that is told for a
    // moment that nothing waits would tell the person again.
    const before = lists().length
    vi.setSystemTime(9_000)
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait(200)
    expect(lists().length).toBeGreaterThan(before)
    answer(listed(asks))
    await wait()
    for (const list of lists().slice(before)) expect(list.chats[0]?.waiting).toEqual([HELPER])

    // Answered while the line was gone: the next answer says so.
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait(200)
    answer(listed(beans()))
    await wait()
    expect(waitingOf('th-1')).toBeUndefined()
    expect(asked('thread.subagents')).toHaveLength(3)

    // So does one that no longer names it.
    transport.emit('thread.event', { threadId: 'th-1', event: row(asks), seq: 9 })
    await wait()
    expect(waitingOf('th-1')).toHaveLength(1)
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait(200)
    answer(listed())
    await wait()
    expect(waitingOf('th-1')).toBeUndefined()
  })

  it('goes over a reconnect with a chat that rests by then, unless it asked since', async () => {
    const works = { id: 'th-1', status: 'working', running: true } as const
    const { service, transport, waitingOf, relist } = engine(PROJECT([session(works)]), {
      'thread.subagents': () => new Promise(() => {}),
    })
    const say = (event: DomainEvent, seq: number) =>
      transport.emit('thread.event', { threadId: 'th-1', event, seq })
    service.handle({ type: 'chat.watch' })
    await wait()
    say(row(beans({ attention: 'approval' })), 3)
    say(row(beans({ attention: 'input' }), 'subagent-2'), 4)
    await wait()
    expect(waitingOf('th-1')).toHaveLength(2)
    transport.emitState('reconnecting')
    transport.emitState('open')
    await Promise.resolve()
    // Heard after the reconnect: the list on its way may not know of it.
    say(row(beans({ attention: 'input' }), 'subagent-2'), 5)
    await relist(PROJECT([session({ id: 'th-1', status: 'idle' })]))
    await wait(200)
    expect(waitingOf('th-1')?.map((one) => one.helper)).toEqual(['subagent-2'])
  })

  it('takes its row that came while the list was read as the newer word', async () => {
    let answer: (value: unknown) => void = () => {}
    const { service, transport, waitingOf } = engine(
      PROJECT([session({ id: 'th-1', status: 'working', running: true })]),
      { 'thread.subagents': () => new Promise((resolve) => (answer = resolve)) },
    )
    service.handle({ type: 'chat.watch' })
    await wait()
    transport.emit('thread.event', { threadId: 'th-1', event: row(beans()), seq: 3 })
    answer({
      subagents: [
        { itemId: 'subagent-1', createdAt: 5, subagent: beans({ attention: 'approval' }) },
      ],
    })
    await wait()
    expect(waitingOf('th-1')).toBeUndefined()
  })
})
