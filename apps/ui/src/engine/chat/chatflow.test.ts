/**
 * Waiting messages (queue.ts) and going back (checkpoints.ts) through the chat service, on
 * the classic client's fake transport (every answer and push is checked against the real
 * protocol), plus the matching of checkpoints to messages on its own.
 */
import type { ChatItem, ChatSetup, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { DomainEvent, MethodName, ResultOf } from '../core/dev'
import { createProjectsStore } from '../core/projects'
import type { Kept, RosterStore, Source } from '../core/types'
import { checkpointLabel, matchCheckpoints, type ServerCheckpoint } from './checkpoints'
import { ChatMirror } from './mirror'
import { createChatService, FLUSH_MS } from './service'

type Projects = ResultOf<'projects.list'>['projects']

const PROJECTS: Projects = [
  {
    path: 'E:/work/app',
    name: 'app',
    pinned: false,
    createdAt: 1,
    sessions: [
      {
        id: 'th-1',
        title: 'First',
        provider: 'codex',
        createdAt: 100,
        running: false,
        lastActiveAt: 300,
        status: 'idle',
      },
    ],
  },
]

const SOURCES: Source[] = [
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
    models: [],
    modelsState: 'ready',
  },
]

const roster: RosterStore = {
  known: true,
  sources: () => SOURCES,
  source: (id) => SOURCES.find((one) => one.id === id),
  defaults: () => ({ source: 'codex', model: '' }),
  activeAccount: () => undefined,
  subscribe: () => () => {},
}

const kept = (): Kept => {
  const all = new Map<string, string>()
  return {
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

const setup: ChatSetup = { agent: 'codex', model: '', effort: '', mode: 'ask' }

const started = (id: string, at = 1000): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'th-1', status: 'running', createdAt: at },
})
const ended = (id: string): DomainEvent => ({
  type: 'turn.completed',
  turnId: id,
  status: 'completed',
  completedAt: 2000,
})
const said = (id: string, turnId: string, words: string, at: number): DomainEvent => ({
  type: 'item.completed',
  item: {
    id,
    turnId,
    type: 'message',
    role: 'user',
    status: 'completed',
    text: words,
    createdAt: at,
  },
})
const wrote = (id: string, turnId: string, words: string): DomainEvent => ({
  type: 'item.completed',
  item: {
    id,
    turnId,
    type: 'message',
    role: 'assistant',
    status: 'completed',
    text: words,
    createdAt: 1001,
  },
})
const diff = (turnId: string, patch: string): DomainEvent => ({
  type: 'diff.updated',
  turnId,
  diff: patch,
})
const queued = (id: string, words: string) => ({
  id,
  text: words,
  attachments: [],
  createdAt: 5,
})

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

function engine(answers: Answers = {}) {
  const base: Answers = {
    'projects.list': () => ({ projects: PROJECTS }),
    'thread.history': () => ({
      events: [],
      running: false,
      page: { olderCursor: null, snapshotSeq: 0 },
    }),
    'thread.settings': () => ({}),
    'thread.queue': () => ({ items: [], canSteer: false }),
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
    roster,
    emit: (m) => out.push(m),
    kept: kept(),
  })
  const of = <T extends HostMessage['type']>(type: T) =>
    out.filter((message): message is Extract<HostMessage, { type: T }> => message.type === type)
  const asked = (method: MethodName) =>
    transport.requests.filter((one) => one.method === method).map((one) => one.params)
  /** The chat as the window has it now: the last history, with the events since. */
  const items = () => {
    let shown: ChatItem[] = []
    for (const message of out) {
      if (message.type === 'chat.history') shown = [...message.items]
      if (message.type !== 'chat.events') continue
      for (const event of message.events) {
        if (!('item' in event)) continue
        const at = shown.findIndex((one) => one.id === event.item.id)
        if (at < 0) shown.push(event.item)
        else shown[at] = event.item
      }
    }
    return shown
  }
  return { transport, service, out, of, asked, items }
}

const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/* ---------- Waiting messages ---------- */

describe('waiting messages', () => {
  const running = {
    'thread.history': () => ({
      events: [{ seq: 1, event: started('t1') }],
      running: true,
      page: { olderCursor: null, snapshotSeq: 1 },
    }),
  }

  it('tells their order and whether one can go now, on opening and on every change', async () => {
    const { service, transport, of } = engine({
      ...running,
      'thread.queue': () => ({ items: [queued('q1', 'one'), queued('q2', 'two')], canSteer: true }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(of('chat.queue')).toEqual([
      { type: 'chat.queue', chat: 'th-1', items: ['q1', 'q2'], steer: true },
    ])
    // Sent from another window: shown waiting, in the server's order.
    transport.emit('thread.queue', {
      threadId: 'th-1',
      items: [queued('q2', 'two'), queued('q1', 'one')],
      canSteer: false,
    })
    await wait(FLUSH_MS)
    expect(of('chat.queue').at(-1)).toEqual({
      type: 'chat.queue',
      chat: 'th-1',
      items: ['q2', 'q1'],
      steer: false,
    })
  })

  it('tells whether a Stop holds them, as the server says, and nothing where it does not say', async () => {
    const { service, transport, of } = engine({
      'thread.queue': () => ({ items: [queued('q1', 'one')], canSteer: true, held: true }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(of('chat.queue').at(-1)).toMatchObject({ items: ['q1'], held: true })
    // The user sent again: the server sends them one per turn now.
    transport.emit('thread.queue', {
      threadId: 'th-1',
      items: [queued('q1', 'one')],
      canSteer: true,
      held: false,
    })
    await wait(FLUSH_MS)
    expect(of('chat.queue').at(-1)).toMatchObject({ items: ['q1'], held: false })
    // An older server does not say.
    transport.emit('thread.queue', { threadId: 'th-1', items: [], canSteer: false })
    await wait(FLUSH_MS)
    expect(of('chat.queue').at(-1)).not.toHaveProperty('held')
  })

  it('says they wait for you from the window’s own Stop, before the server’s hold arrives', async () => {
    let stopped: () => void = () => {}
    const { service, of } = engine({
      ...running,
      'thread.queue': () => ({ items: [queued('q1', 'one')], canSteer: true, held: false }),
      'thread.interrupt': () => new Promise<object>((resolve) => (stopped = () => resolve({}))),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(of('chat.queue').at(-1)).toMatchObject({ items: ['q1'], held: false })
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    // The server holds a queue on every Stop; the window says so at once.
    expect(of('chat.queue').at(-1)).toMatchObject({ items: ['q1'], held: true })
    stopped()
    await wait()
  })

  it('takes the Stop’s hold back where the server refused the Stop', async () => {
    const { service, of } = engine({
      ...running,
      'thread.queue': () => ({ items: [queued('q1', 'one')], canSteer: true, held: false }),
      'thread.interrupt': () => {
        throw new Error('refused')
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait(FLUSH_MS)
    expect(of('chat.queue').at(-1)).toMatchObject({ items: ['q1'], held: false })
  })

  it('leaves the note to the old rule on a Stop where the server does not say', async () => {
    const { service, of } = engine({
      ...running,
      'thread.queue': () => ({ items: [queued('q1', 'one')], canSteer: true }),
      'thread.interrupt': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const told = of('chat.queue').length
    service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    expect(
      of('chat.queue')
        .slice(told)
        .some((message) => 'held' in message),
    ).toBe(false)
  })

  it('takes one back: the server forgets it, its row goes, and the window hears it went', async () => {
    const { service, asked, of, items } = engine({
      ...running,
      'thread.queue': () => ({ items: [queued('q1', 'one')], canSteer: false }),
      'thread.deleteQueuedTurn': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(items().map((item) => item.id)).toEqual(['q1'])
    service.handle({ type: 'chat.unqueue', id: 'u1', chat: 'th-1', item: 'q1' })
    await wait(FLUSH_MS)
    expect(asked('thread.deleteQueuedTurn')).toEqual([{ threadId: 'th-1', queuedTurnId: 'q1' }])
    expect(of('chat.unqueued')).toEqual([{ type: 'chat.unqueued', id: 'u1', ok: true }])
    expect(items().map((item) => item.id)).toEqual([])
  })

  it('says why one that already went couldn’t be taken back, and keeps it', async () => {
    const { service, of, items } = engine({
      ...running,
      'thread.queue': () => ({ items: [queued('q1', 'one')], canSteer: false }),
      'thread.deleteQueuedTurn': () => {
        throw new Error('That queued prompt already started or was removed.')
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.unqueue', id: 'u1', chat: 'th-1', item: 'q1' })
    await wait(FLUSH_MS)
    expect(of('chat.unqueued')[0]).toMatchObject({ ok: false })
    expect(items()).toEqual([
      expect.objectContaining({ id: 'q1', queued: true }),
      expect.objectContaining({
        kind: 'notice',
        tone: 'warn',
        text: 'That message couldn’t be taken back: That queued prompt already started or was removed.',
      }),
    ])
  })

  it('moves one a place, and hands one to the agent now', async () => {
    const { service, asked } = engine({
      ...running,
      'thread.queue': () => ({ items: [queued('q1', 'one'), queued('q2', 'two')], canSteer: true }),
      'thread.moveQueuedTurn': () => ({}),
      'thread.steerQueuedTurn': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.moveQueued', chat: 'th-1', item: 'q2', direction: 'up' })
    service.handle({ type: 'chat.steer', chat: 'th-1', item: 'q1' })
    await wait()
    expect(asked('thread.moveQueuedTurn')).toEqual([
      { threadId: 'th-1', queuedTurnId: 'q2', direction: 'up' },
    ])
    expect(asked('thread.steerQueuedTurn')).toEqual([{ threadId: 'th-1', queuedTurnId: 'q1' }])
  })

  it('says why one couldn’t go to the agent now; it goes on waiting', async () => {
    const { service, items } = engine({
      ...running,
      'thread.queue': () => ({ items: [queued('q1', 'one')], canSteer: true }),
      'thread.steerQueuedTurn': () => {
        throw new Error('there is no running turn to steer')
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.steer', chat: 'th-1', item: 'q1' })
    await wait(FLUSH_MS)
    expect(items()).toEqual([
      expect.objectContaining({ id: 'q1', queued: true }),
      expect.objectContaining({
        text: 'That message couldn’t go to the agent now: there is no running turn to steer. It waits its turn.',
      }),
    ])
  })

  it('sent ahead, it asks the server to go before what waits, and is not steered', async () => {
    const { service, asked } = engine({
      'thread.queue': () => ({ items: [queued('q1', 'one')], canSteer: true, held: true }),
      'thread.sendTurn': (params: { clientSubmissionId: string; text: string }) => ({
        queued: true,
        queuedTurn: queued(params.clientSubmissionId, params.text),
      }),
      'thread.steerQueuedTurn': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const say = (text: string, ahead?: boolean) =>
      service.handle({
        type: 'chat.send',
        chat: 'th-1',
        parts: [{ text }],
        setup,
        ...(ahead ? { ahead } : {}),
      })
    say('Continue where you left off.', true)
    say('my own words')
    await wait()
    const sent = asked('thread.sendTurn') as { text: string; ahead?: boolean }[]
    expect(sent.map(({ text, ahead }) => [text, ahead])).toEqual([
      ['Continue where you left off.', true],
      ['my own words', undefined],
    ])
    expect(asked('thread.steerQueuedTurn')).toEqual([])
  })

  it('sent to steer, it goes to the agent at once where the chat can take that', async () => {
    let canSteer = true
    const { service, transport, asked } = engine({
      ...running,
      'thread.queue': () => ({ items: [], canSteer }),
      'thread.sendTurn': (params: { clientSubmissionId: string; text: string }) => {
        const item = queued(params.clientSubmissionId, params.text)
        transport.emit('thread.queue', { threadId: 'th-1', items: [item], canSteer })
        return { queued: true, queuedTurn: item }
      },
      'thread.steerQueuedTurn': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'now' }],
      setup,
      steer: true,
    })
    await wait()
    const [sent] = asked('thread.sendTurn') as { clientSubmissionId: string }[]
    expect(asked('thread.steerQueuedTurn')).toEqual([
      { threadId: 'th-1', queuedTurnId: sent?.clientSubmissionId },
    ])
    // Where it can't, it waits its turn, as the classic client's does.
    canSteer = false
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'later' }],
      setup,
      steer: true,
    })
    await wait()
    expect(asked('thread.sendTurn')).toHaveLength(2)
    expect(asked('thread.steerQueuedTurn')).toHaveLength(1)
  })

  it('a picture’s saved path listed while the chat is read again still reaches its row', async () => {
    // The order qa10a saw: the read asks for the list before the message is queued, the
    // server lists it (with its picture's path) while the read runs, then the read ends.
    let gate: (() => void) | undefined
    let reads = 0
    const { service, transport, items, asked } = engine({
      'thread.history': async () => {
        reads++
        if (reads > 1) await new Promise<void>((resolve) => (gate = resolve))
        return {
          events: reads > 1 ? [] : [{ seq: 1, event: started('t1') }],
          running: true,
          page: { olderCursor: null, snapshotSeq: 1 },
        }
      },
      'attachments.saveImage': () => ({ path: 'E:/data/att/paste.png' }),
      'thread.sendTurn': (params: { clientSubmissionId: string; text: string }) => ({
        queued: true,
        queuedTurn: {
          ...queued(params.clientSubmissionId, params.text),
          attachments: ['E:/data/att/paste.png'],
        },
      }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    // The agent's own app wrote to the chat: it's read again, and its list asked now.
    transport.emit('providerHistory.changed', { threadIds: ['th-1'] })
    await wait()
    service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'look' }, { image: { name: 'paste.png', mime: 'image/png', data: 'AAAA' } }],
      setup,
    })
    await wait()
    const [sent] = asked('thread.sendTurn') as { clientSubmissionId: string }[]
    const id = sent!.clientSubmissionId
    transport.emit('thread.queue', {
      threadId: 'th-1',
      items: [{ ...queued(id, 'look'), attachments: ['E:/data/att/paste.png'] }],
      canSteer: false,
    })
    await wait()
    gate?.()
    await wait(FLUSH_MS)
    const row = items().find((item) => item.id === id)
    expect(row).toMatchObject({ kind: 'user', queued: true })
    expect(row?.kind === 'user' && row.parts).toContainEqual(
      expect.objectContaining({ image: 'paste.png', path: 'E:/data/att/paste.png' }),
    )
  })

  it('one that waited is drawn where the server says it, after what the agent did meanwhile', () => {
    const mirror = new ChatMirror({ cwd: 'E:/work/app', setup, now: () => 3000 })
    mirror.apply(started('t1'), 1)
    mirror.apply(said('local:a', 't1', 'first', 900), 2)
    mirror.addUser('local:b', [{ text: 'second' }], 1500, true)
    mirror.apply(wrote('m1', 't1', 'Working on it'), 3)
    mirror.apply(ended('t1'), 4)
    expect(mirror.drain().reset).toBe(false)
    // The next turn takes it.
    mirror.apply(started('t2'), 5)
    mirror.apply(said('local:b', 't2', 'second', 1500), 6)
    expect(mirror.items.map((item) => item.id)).toEqual(['local:a', 'm1', 'turn:t1', 'local:b'])
    expect(mirror.items.at(-1)).not.toHaveProperty('queued')
    // Rows moved: the window gets the chat whole.
    expect(mirror.drain().reset).toBe(true)
  })
})

/* ---------- Checkpoints ---------- */

const user = (id: string, words: string, at: number, queued = false): ChatItem => ({
  id,
  kind: 'user',
  at,
  parts: [{ text: words }],
  ...(queued ? { queued } : {}),
})
const turn = (id: string): ChatItem => ({ id, kind: 'turn', state: 'done', ms: 1, files: [] })
const point = (id: number, label: string, createdAt: number): ServerCheckpoint => ({
  id,
  seq: id * 10,
  label,
  createdAt,
})

describe('matchCheckpoints', () => {
  it('names a point as the server does', () => {
    expect(checkpointLabel('  Fix the header  ')).toBe('Fix the header')
    expect(checkpointLabel('')).toBe('Turn')
    expect(checkpointLabel('x'.repeat(70))).toBe(`${'x'.repeat(60)}…`)
  })

  it('puts each before the first message of its turn, and says the turn', () => {
    const items = [
      user('local:a', 'Fix the header', 100),
      turn('turn:t1'),
      user('local:b', 'Now the footer', 300),
      user('local:c', 'and the colours', 320),
      turn('turn:t2'),
      user('local:d', 'Fix the header', 500),
      turn('turn:t3'),
      user('local:e', 'Then this', 700, true),
    ]
    const checkpoints = [
      point(1, 'Fix the header', 101),
      point(2, 'Now the footer', 301),
      point(3, 'Fix the header', 501),
      point(4, 'Then this', 701),
    ]
    expect(matchCheckpoints(items, checkpoints)).toEqual([
      { id: 1, item: 'local:a', turn: 'turn:t1', label: 'Fix the header' },
      { id: 2, item: 'local:b', turn: 'turn:t2', label: 'Now the footer' },
      { id: 3, item: 'local:d', turn: 'turn:t3', label: 'Fix the header' },
    ])
  })

  it('guesses nothing where it can’t be sure', () => {
    // Not sent through TasteCode: its time isn't when it was sent.
    expect(
      matchCheckpoints([user('imported', 'Hi', 100), turn('turn:t1')], [point(1, 'Hi', 101)]),
    ).toEqual([])
    // Two points of one name and one message of it (an earlier turn not read yet).
    expect(
      matchCheckpoints(
        [user('local:a', 'Again', 500), turn('turn:t1')],
        [point(1, 'Again', 101), point(2, 'Again', 501)],
      ),
    ).toEqual([])
    // A point taken before the message was sent belongs to another.
    expect(matchCheckpoints([user('local:a', 'Hi', 500)], [point(1, 'Hi', 400)])).toEqual([])
  })

  it('finds a name an older server cut without its ellipsis', () => {
    const long = 'y'.repeat(80)
    expect(matchCheckpoints([user('local:a', long, 100)], [point(1, 'y'.repeat(60), 101)])).toEqual(
      [{ id: 1, item: 'local:a', label: 'y'.repeat(60) }],
    )
  })
})

describe('going back', () => {
  const history = (events: DomainEvent[]) => () => ({
    events: events.map((event, at) => ({ seq: at + 1, event })),
    running: false,
    page: { olderCursor: null, snapshotSeq: events.length },
  })
  const LOG = [
    started('t1', 100),
    said('local:a', 't1', 'Fix the header', 100),
    wrote('m1', 't1', 'Done'),
    diff('t1', 'diff --git a/x b/x\n'),
    ended('t1'),
  ]

  it('says where the chat can go back to, and which turn’s changes can be undone', async () => {
    const { service, of, asked } = engine({
      'thread.history': history(LOG),
      'thread.checkpoints': () => ({ checkpoints: [point(7, 'Fix the header', 150)] }),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.checkpoints', chat: 'th-1' })
    await wait()
    expect(asked('thread.checkpoints')).toEqual([{ threadId: 'th-1' }])
    expect(of('chat.checkpoints')).toEqual([
      {
        type: 'chat.checkpoints',
        chat: 'th-1',
        checkpoints: [{ id: 7, item: 'local:a', turn: 'turn:t1', label: 'Fix the header' }],
        undo: 'turn:t1',
      },
    ])
  })

  it('offers none where the server has none to give', async () => {
    const { service, of } = engine({
      'thread.history': history(LOG.slice(0, 3)),
      'thread.checkpoints': () => {
        throw new Error('no repository')
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.checkpoints', chat: 'th-1' })
    await wait()
    expect(of('chat.checkpoints')[0]).toEqual({
      type: 'chat.checkpoints',
      chat: 'th-1',
      checkpoints: [],
    })
  })

  it('says what changed since a point, or why it couldn’t', async () => {
    let fail = false
    const { service, of } = engine({
      'thread.changedSince': () => {
        if (fail) throw new Error('no such checkpoint')
        return { files: ['src/a.ts', 'README.md'] }
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.changedSince', id: 'c1', chat: 'th-1', checkpoint: 7 })
    await wait()
    fail = true
    service.handle({ type: 'chat.changedSince', id: 'c2', chat: 'th-1', checkpoint: 7 })
    await wait()
    expect(of('chat.changedSince')).toEqual([
      { type: 'chat.changedSince', id: 'c1', files: ['src/a.ts', 'README.md'] },
      { type: 'chat.changedSince', id: 'c2', error: 'no such checkpoint' },
    ])
  })

  it('restores, reads the chat again, and hands back what undoes it; then undoes it', async () => {
    let log = LOG
    const { service, of, asked, items } = engine({
      'thread.history': () => history(log)(),
      'thread.checkpoints': () => ({ checkpoints: [point(7, 'Fix the header', 150)] }),
      'thread.restore': () => {
        log = []
        return { undo: 'undo-token' }
      },
      'thread.undoRestore': () => {
        log = LOG
        return {}
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    expect(items()).toHaveLength(3)
    service.handle({ type: 'chat.restore', id: 'r1', chat: 'th-1', checkpoint: 7 })
    await wait()
    expect(asked('thread.restore')).toEqual([{ threadId: 'th-1', checkpointId: 7 }])
    expect(items()).toEqual([])
    expect(of('chat.restored')).toEqual([
      { type: 'chat.restored', id: 'r1', ok: true, undo: 'undo-token' },
    ])
    // What's there now is told before the answer, so Restore's controls fit the chat.
    expect(of('chat.checkpoints').at(-1)?.checkpoints).toEqual([])
    service.handle({ type: 'chat.undoRestore', id: 'r2', chat: 'th-1', undo: 'undo-token' })
    await wait()
    expect(asked('thread.undoRestore')).toEqual([{ threadId: 'th-1', undo: 'undo-token' }])
    expect(items()).toHaveLength(3)
    expect(of('chat.restored').at(-1)).toEqual({ type: 'chat.restored', id: 'r2', ok: true })
  })

  it('answers a restore once the chat as it now stands is shown, though every window was told to read it again first', async () => {
    let log = LOG
    let transport: TestTransport | undefined
    const { service, out, of, ...rest } = engine({
      // Reading the log takes the server longer than listing its checkpoints: the answers
      // don't come back in the order they were asked for.
      'thread.history': async (params: { afterSeq?: number }) => {
        const now = log
        await new Promise((resolve) => setTimeout(resolve, 20))
        return params.afterSeq === undefined
          ? history(now)()
          : { events: [], running: false, ...(now === LOG ? {} : { reset: true }) }
      },
      'thread.checkpoints': () => ({ checkpoints: [point(7, 'Fix the header', 150)] }),
      'thread.restore': () => {
        log = []
        // As the server does: every window hears that the chat changed before the answer.
        transport?.emit('providerHistory.changed', { threadIds: ['th-1'] })
        return { undo: 'undo-token' }
      },
    })
    transport = rest.transport
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(50)
    service.handle({ type: 'chat.restore', id: 'r1', chat: 'th-1', checkpoint: 7 })
    await wait(200)
    expect(of('chat.restored')).toEqual([
      { type: 'chat.restored', id: 'r1', ok: true, undo: 'undo-token' },
    ])
    // The window's Undo line takes your newest message when the answer comes: the chat it
    // has by then is the restored one, not the one from before.
    const answered = out.findIndex((message) => message.type === 'chat.restored')
    const shown = out
      .slice(0, answered)
      .findLast(
        (message): message is Extract<HostMessage, { type: 'chat.history' }> =>
          message.type === 'chat.history',
      )
    expect(shown?.items).toEqual([])
  })

  it('says why a restore didn’t happen', async () => {
    const { service, of } = engine({
      'thread.restore': () => {
        throw new Error('no such checkpoint')
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.restore', id: 'r1', chat: 'th-1', checkpoint: 7 })
    await wait()
    expect(of('chat.restored')).toEqual([
      { type: 'chat.restored', id: 'r1', ok: false, error: 'no such checkpoint' },
    ])
  })

  it('undoes the newest turn’s changes, as they stand, and then says they were', async () => {
    let log = LOG
    const { service, of, asked } = engine({
      'thread.history': () => history(log)(),
      'thread.checkpoints': () => ({ checkpoints: [] }),
      'thread.undoTurnChanges': () => {
        log = [...LOG, diff('t1', '')]
        return {}
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.undoTurn', id: 'u1', chat: 'th-1', turn: 'turn:t2' })
    await wait()
    expect(of('chat.restored')[0]).toMatchObject({ id: 'u1', ok: false })
    expect(asked('thread.undoTurnChanges')).toEqual([])
    service.handle({ type: 'chat.undoTurn', id: 'u2', chat: 'th-1', turn: 'turn:t1' })
    await wait()
    expect(asked('thread.undoTurnChanges')).toEqual([
      { threadId: 'th-1', turnId: 't1', expectedDiff: 'diff --git a/x b/x\n' },
    ])
    expect(of('chat.restored').at(-1)).toEqual({ type: 'chat.restored', id: 'u2', ok: true })
    expect(of('chat.checkpoints').at(-1)).toMatchObject({ undone: 'turn:t1' })
  })

  it('puts the undone changes back until the next turn, and not once the server forgot them', async () => {
    let log: DomainEvent[] = LOG
    let refuse = ''
    const { service, of, asked, transport } = engine({
      'thread.history': () => history(log)(),
      'thread.checkpoints': () => ({ checkpoints: [] }),
      'thread.undoTurnChanges': () => {
        log = [...log, diff('t1', '')]
        return { undo: 'token' }
      },
      'thread.putBackTurnChanges': () => {
        if (refuse) throw new Error(refuse)
        log = [...log, diff('t1', 'diff --git a/x b/x\n')]
        return {}
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    const send = async (type: 'chat.undoTurn' | 'chat.putBackTurn', id: string) => {
      service.handle({ type, id, chat: 'th-1', turn: 'turn:t1' })
      await wait()
      return { answer: of('chat.restored').at(-1), now: of('chat.checkpoints').at(-1) }
    }
    expect((await send('chat.undoTurn', 'u1')).now).toMatchObject({
      undone: 'turn:t1',
      putBack: true,
    })
    // Files that changed since: it says so, and stays while they can be made to fit again.
    refuse = 'These files changed since the undo, so nothing was put back.'
    const stale = await send('chat.putBackTurn', 'p1')
    expect(stale.answer).toMatchObject({ id: 'p1', ok: false, error: refuse })
    expect(stale.now).toMatchObject({ putBack: true })
    refuse = ''
    const back = await send('chat.putBackTurn', 'p2')
    expect(asked('thread.putBackTurnChanges').at(-1)).toEqual({ threadId: 'th-1', undo: 'token' })
    expect(back.answer).toEqual({ type: 'chat.restored', id: 'p2', ok: true })
    expect(back.now).toMatchObject({ undo: 'turn:t1' })
    expect(back.now?.putBack).toBeUndefined()

    // The server started again since: nothing is left to put back, so nothing offers it.
    await send('chat.undoTurn', 'u2')
    refuse = 'This undo can’t be put back any more.'
    const gone = await send('chat.putBackTurn', 'p3')
    expect(gone.answer).toMatchObject({ ok: false, error: refuse })
    expect(gone.now).toMatchObject({ undone: 'turn:t1' })
    expect(gone.now?.putBack).toBeUndefined()

    // The next turn ends it, also one that changes no file.
    const tell = async (event: DomainEvent) => {
      log = [...log, event]
      transport.emit('thread.event', { threadId: 'th-1', seq: log.length, event })
      await wait(FLUSH_MS)
    }
    await tell(diff('t1', 'diff --git a/x b/x\n'))
    expect((await send('chat.undoTurn', 'u3')).now).toMatchObject({ putBack: true })
    await tell(started('t2', 3000))
    await tell(ended('t2'))
    service.handle({ type: 'chat.checkpoints', chat: 'th-1' })
    await wait()
    expect(of('chat.checkpoints').at(-1)).toMatchObject({ undone: 'turn:t1' })
    expect(of('chat.checkpoints').at(-1)?.putBack).toBeUndefined()
  })

  it('undoes a change the log gave only a part of by all of it', async () => {
    const whole = `diff --git a/x b/x\n${'+line\n'.repeat(900)}`
    const part = {
      ...diff('t1', 'diff --git a/x b/x\n+line\n'),
      shortened: { diff: whole.length, files: [] },
    } as DomainEvent
    let now = `${whole}+more\n`
    const { service, of, asked } = engine({
      'thread.history': () => history([...LOG, part])(),
      'thread.checkpoints': () => ({ checkpoints: [] }),
      'thread.turnDiff': () => ({ diff: now }),
      'thread.undoTurnChanges': () => ({}),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    // It changed since: what the window shows is no longer what would be undone.
    service.handle({ type: 'chat.undoTurn', id: 'u1', chat: 'th-1', turn: 'turn:t1' })
    await wait()
    expect(of('chat.restored')[0]).toMatchObject({ id: 'u1', ok: false })
    expect(asked('thread.undoTurnChanges')).toEqual([])
    now = whole
    service.handle({ type: 'chat.undoTurn', id: 'u2', chat: 'th-1', turn: 'turn:t1' })
    await wait()
    expect(asked('thread.undoTurnChanges')).toEqual([
      { threadId: 'th-1', turnId: 't1', expectedDiff: whole },
    ])
    expect(of('chat.restored').at(-1)).toEqual({ type: 'chat.restored', id: 'u2', ok: true })
  })

  it('a turn’s change that comes after its end doesn’t start it again', () => {
    const mirror = new ChatMirror({ cwd: 'E:/work/app', setup, now: () => 3000 })
    for (const [at, event] of LOG.entries()) mirror.apply(event, at + 1)
    expect(mirror.running).toBe(false)
    mirror.apply(diff('t1', ''), 9)
    expect(mirror.running).toBe(false)
    expect(mirror.lastDiff).toEqual({ turnId: 't1', diff: '' })
  })
})
