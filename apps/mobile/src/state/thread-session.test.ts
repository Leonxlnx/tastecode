import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DomainEvent, Item, QueuedTurn } from '@harness/contracts'
import type { Connection } from '../link/connection'
import { IndeterminateError, ServerError } from '../link/errors'
import type { HistoryEntry } from './thread-model'
import { ThreadSession, ThreadSessions } from './thread-session'

type Handler = (method: string, params: Record<string, unknown>) => Promise<unknown>

function fakeConnection(handler: Handler) {
  const channels = new Map<string, Set<(data: unknown) => void>>()
  const openListeners = new Set<() => void>()
  const gapListeners = new Set<() => void>()
  const link = { phase: 'open' }
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const connection = {
    request: vi.fn((method: string, params: Record<string, unknown>) => {
      requests.push({ method, params })
      return handler(method, params)
    }),
    on: (channel: string, listener: (data: unknown) => void) => {
      const set = channels.get(channel) ?? new Set()
      set.add(listener)
      channels.set(channel, set)
      return () => set.delete(listener)
    },
    onOpen: (listener: () => void) => {
      openListeners.add(listener)
      return () => openListeners.delete(listener)
    },
    onGap: (listener: () => void) => {
      gapListeners.add(listener)
      return () => gapListeners.delete(listener)
    },
    status: { get: () => link },
  }
  return {
    connection: connection as unknown as Connection,
    requests,
    link,
    push: (channel: string, data: unknown) => {
      for (const listener of channels.get(channel) ?? []) listener(data)
    },
    reopen: () => {
      link.phase = 'open'
      for (const listener of openListeners) listener()
    },
    gap: () => {
      for (const listener of gapListeners) listener()
    },
  }
}

const reply = (id: string, text: string, status: Item['status'] = 'completed'): DomainEvent => ({
  type: 'item.completed',
  item: { id, turnId: 'turn-1', type: 'message', role: 'assistant', status, text, createdAt: 1 },
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const delta = (seq: number, textDelta: string) => ({
  seq,
  event: { type: 'item.delta', turnId: 'turn-1', itemId: 'a', textDelta } as DomainEvent,
})

/** A chat whose reply "one " is still streaming, as a first read finds it. */
const streaming = {
  events: [
    {
      seq: 1,
      event: {
        type: 'turn.started',
        turn: { id: 'turn-1', threadId: 't', status: 'running', createdAt: 1 },
      },
    },
    {
      seq: 2,
      event: {
        type: 'item.started',
        item: {
          id: 'a',
          turnId: 'turn-1',
          type: 'message',
          role: 'assistant',
          status: 'started',
          createdAt: 1,
        },
      },
    },
    delta(3, 'one '),
  ],
  running: true,
  page: { olderCursor: null, snapshotSeq: 3 },
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('thread session', () => {
  it('applies live events that arrive during the first read exactly once', async () => {
    const history = deferred<unknown>()
    const fake = fakeConnection(async (method) => {
      if (method === 'thread.history') return history.promise
      if (method === 'thread.queue') return { items: [], canSteer: false }
      throw new Error(method)
    })
    const session = new ThreadSession('t', fake.connection)
    // Already in the snapshot the read returns, then one that came after it.
    fake.push('thread.event', { threadId: 't', seq: 2, event: reply('a', 'first') })
    fake.push('thread.event', { threadId: 't', seq: 3, event: reply('b', 'second') })
    fake.push('thread.event', { threadId: 'other', seq: 4, event: reply('z', 'elsewhere') })
    history.resolve({
      events: [
        {
          seq: 1,
          event: {
            type: 'turn.started',
            turn: { id: 'turn-1', threadId: 't', status: 'running', createdAt: 1 },
          },
        },
        { seq: 2, event: reply('a', 'first') },
      ],
      running: true,
      approval: 'auto',
      page: { olderCursor: 'older', snapshotSeq: 2 },
    })
    await session.load()
    const state = session.state.get()
    expect(state.status).toBe('ready')
    expect(state.approval).toBe('auto')
    expect(state.olderCursor).toBe('older')
    expect(state.view.items.map((item) => item.id)).toEqual(['a', 'b'])
    expect(state.view.running).toBe(true)
    session.dispose()
  })

  it('catches up from the last event it applied after the link reopens', async () => {
    let reads = 0
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method !== 'thread.history') throw new Error(method)
      reads += 1
      if (params['afterSeq'] === undefined) {
        return {
          events: [{ seq: 4, event: reply('a', 'first') }],
          running: false,
          page: { olderCursor: null, snapshotSeq: 4 },
        }
      }
      return { events: [{ seq: 5, event: reply('b', 'while away') }], running: false }
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    fake.reopen()
    await settle()
    expect(
      fake.requests.filter((request) => request.method === 'thread.history').at(-1)?.params,
    ).toMatchObject({
      afterSeq: 4,
    })
    expect(session.state.get().view.items.map((item) => item.id)).toEqual(['a', 'b'])
    expect(reads).toBe(2)
    session.dispose()
  })

  /** The chat above after the link came back: its tail is asked for and not answered yet. */
  async function catchingUp() {
    const reads: Array<(answer: unknown) => void> = []
    const failures: Array<(error: Error) => void> = []
    let first = true
    const fake = fakeConnection((method) => {
      if (method === 'thread.queue') return Promise.resolve({ items: [], canSteer: false })
      if (method !== 'thread.history') return Promise.reject(new Error(method))
      if (first) {
        first = false
        return Promise.resolve(streaming)
      }
      return new Promise((resolve, reject) => {
        reads.push(resolve)
        failures.push(reject)
      })
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    const text = () => session.state.get().view.items.find((item) => item.id === 'a')?.text
    const live = (entry: { seq: number; event: DomainEvent }) =>
      fake.push('thread.event', { threadId: 't', ...entry })
    const tails = () =>
      fake.requests
        .filter((request) => request.method === 'thread.history')
        .map((request) => request.params['afterSeq'])
    return { fake, session, reads, failures, text, live, tails }
  }

  const missed = [
    delta(4, 'two '),
    delta(5, 'three '),
    {
      seq: 6,
      event: {
        type: 'approval.requested',
        request: { id: 'ask', kind: 'command', createdAt: 1 },
      },
    },
  ]

  it('keeps what it missed when a live event overtakes the answer', async () => {
    const { fake, session, reads, text, live } = await catchingUp()
    fake.reopen()
    live(delta(7, 'four '))
    reads[0]!({ events: [...missed, delta(7, 'four ')], running: true })
    await settle()
    expect(text()).toBe('one two three four ')
    expect(session.state.get().view.approvals.map((request) => request.id)).toEqual(['ask'])
    session.dispose()
  })

  it('asks once more after a push missed while it was catching up', async () => {
    const { fake, session, reads, text, live, tails } = await catchingUp()
    fake.reopen()
    fake.gap()
    live(delta(7, 'four '))
    // Answered before event 6 was recorded, which is the push that got lost.
    reads[0]!({ events: missed.slice(0, 2), running: true })
    await settle()
    expect(tails()).toEqual([undefined, 3, 5])
    reads[1]!({ events: [missed[2], delta(7, 'four ')], running: true })
    await settle()
    expect(text()).toBe('one two three four ')
    expect(session.state.get().view.approvals).toHaveLength(1)
    session.dispose()
  })

  it('catches up from the same event when the link drops before the answer', async () => {
    const { fake, session, failures, reads, text, live, tails } = await catchingUp()
    fake.reopen()
    live(delta(7, 'four '))
    fake.link.phase = 'connecting'
    failures[0]!(new IndeterminateError('dropped'))
    await settle()
    expect(text()).toBe('one ')
    fake.reopen()
    expect(tails()).toEqual([undefined, 3, 3])
    reads[1]!({ events: [...missed, delta(7, 'four ')], running: true })
    await settle()
    expect(text()).toBe('one two three four ')
    session.dispose()
  })

  it('reads the chat whole when catching up fails on an open link', async () => {
    const { fake, session, failures, reads, text, tails } = await catchingUp()
    fake.reopen()
    failures[0]!(new Error('history failed'))
    await settle()
    expect(tails()).toEqual([undefined, 3, undefined])
    reads[1]!({
      ...streaming,
      events: [...streaming.events, ...missed],
      page: { olderCursor: null, snapshotSeq: 6 },
    })
    await settle()
    expect(text()).toBe('one two three ')
    session.dispose()
  })

  it('moves a prompt sent during a turn to the queue', async () => {
    const fake = fakeConnection(async (method) => {
      if (method === 'thread.history') {
        return {
          events: [
            {
              seq: 1,
              event: {
                type: 'turn.started',
                turn: { id: 'turn-1', threadId: 't', status: 'running', createdAt: 1 },
              },
            },
          ],
          running: true,
        }
      }
      if (method === 'thread.queue') return { items: [], canSteer: true }
      if (method === 'thread.sendTurn') {
        return {
          queued: true,
          queuedTurn: { id: 'q1', text: 'next', attachments: [], createdAt: 2 },
        }
      }
      throw new Error(method)
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    await session.send('next', [], { model: 'm', effort: 'high' })
    expect(session.state.get().view.items).toEqual([])
    expect(
      fake.requests.find((request) => request.method === 'thread.sendTurn')?.params,
    ).toMatchObject({
      text: 'next',
      model: 'm',
      effort: 'high',
      clientSubmissionId: expect.stringMatching(/^local:/),
    })
    fake.push('thread.queue', {
      threadId: 't',
      items: [{ id: 'q1', text: 'next', attachments: [], createdAt: 2 }],
      canSteer: true,
    })
    expect(session.state.get().queue).toHaveLength(1)
    session.dispose()
  })

  it('shows queue changes at once and puts them right when the computer refuses', async () => {
    const running = {
      events: [
        {
          seq: 1,
          event: {
            type: 'turn.started',
            turn: { id: 'turn-1', threadId: 't', status: 'running', createdAt: 1 },
          },
        },
      ],
      running: true,
    }
    const listed = [
      { id: 'a', text: 'first', attachments: [], createdAt: 1 },
      { id: 'b', text: 'second', attachments: [], createdAt: 2 },
    ]
    const sent = deferred<unknown>()
    const fake = fakeConnection(async (method) => {
      if (method === 'thread.history') return running
      if (method === 'thread.queue') return { items: listed, canSteer: true }
      if (method === 'thread.sendTurn') return sent.promise
      if (method === 'thread.moveQueuedTurn') throw new Error('No longer queued')
      if (method === 'thread.deleteQueuedTurn') return {}
      throw new Error(method)
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    await settle()
    const ids = () => session.state.get().queue.map((entry) => entry.id)

    // A prompt sent during the turn is in the queue before the computer answers.
    const sending = session.send('third', [], {})
    expect(session.state.get().queue.at(-1)).toMatchObject({ text: 'third' })
    const local = ids().at(-1)!
    expect(session.state.get().unconfirmed.has(local)).toBe(true)
    // A list the computer sends meanwhile keeps the prompt still on its way.
    fake.push('thread.queue', { threadId: 't', items: listed, canSteer: true })
    expect(ids()).toEqual(['a', 'b', local])
    sent.resolve({
      queued: true,
      queuedTurn: { id: 'c', text: 'third', attachments: [], createdAt: 3 },
    })
    await sending
    expect(session.state.get().unconfirmed.size).toBe(0)

    // A refused move comes back as the computer's order; removing is instant.
    await expect(session.reorderQueued('a', 1)).rejects.toThrow('No longer queued')
    await settle()
    expect(ids()).toEqual(['a', 'b'])
    void session.deleteQueued('a')
    expect(ids()).toEqual(['b'])
    session.dispose()
  })

  it('drags a prompt several places in single steps and takes one back to edit', async () => {
    const listed = ['a', 'b', 'c', 'd'].map((id, index) => ({
      id,
      text: `prompt ${id}`,
      attachments: id === 'b' ? ['/tmp/b.png'] : [],
      createdAt: index,
    }))
    const fake = fakeConnection(async (method) => {
      if (method === 'thread.history') return { events: [], running: false }
      if (method === 'thread.queue') return { items: listed, canSteer: false }
      if (method === 'thread.moveQueuedTurn' || method === 'thread.deleteQueuedTurn') return {}
      throw new Error(method)
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    await settle()
    const ids = () => session.state.get().queue.map((entry) => entry.id)

    const moving = session.reorderQueued('d', 1)
    expect(ids()).toEqual(['a', 'd', 'b', 'c'])
    await moving
    const moves = fake.requests.filter((request) => request.method === 'thread.moveQueuedTurn')
    expect(moves.map((request) => request.params['direction'])).toEqual(['up', 'up'])

    await expect(session.takeQueued('b')).resolves.toEqual({
      text: 'prompt b',
      attachments: ['/tmp/b.png'],
    })
    expect(ids()).toEqual(['a', 'd', 'c'])
    session.dispose()
  })

  it('takes back a refused prompt', async () => {
    const fake = fakeConnection(async (method) => {
      if (method === 'thread.history') return { events: [], running: false }
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method === 'thread.sendTurn') throw new Error('refused')
      throw new Error(method)
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    await expect(session.send('hello', [], {})).rejects.toThrow('refused')
    expect(session.state.get().view.items).toEqual([])
    session.dispose()
  })
  it('asks only for what is new when the computer has more of the chat', async () => {
    const fake = fakeConnection(async (method, params) => {
      if (method !== 'thread.history') return { items: [], canSteer: false }
      const after = (params as { afterSeq?: number }).afterSeq
      return {
        events:
          after === undefined
            ? [{ seq: 4, event: reply('a', 'one') }]
            : [{ seq: 5, event: reply('b', 'two') }],
        running: false,
      }
    })
    const session = new ThreadSession('t', fake.connection)
    // Said while the first read is under way: that read may have asked before the change.
    fake.push('providerHistory.changed', { threadIds: ['t'] })
    await settle()
    const reads = fake.requests.filter(({ method }) => method === 'thread.history')
    expect(reads.map(({ params }) => params)).toEqual([
      expect.objectContaining({ page: expect.anything() }),
      { threadId: 't', afterSeq: 4 },
    ])
    expect(session.state.get().view.items.map((item) => item.text)).toEqual(['one', 'two'])
    session.dispose()
  })
  describe('a long step that history sends a part of', () => {
    const script = (lines: number) => 'echo line\n'.repeat(lines)
    const command = (text: string, cut?: number): DomainEvent => ({
      type: 'item.completed',
      item: {
        id: 'script',
        turnId: 'turn-1',
        type: 'command',
        status: 'completed',
        command: text,
        createdAt: 1,
        ...(cut === undefined ? {} : { shortened: { command: cut } }),
      },
    })
    const wholeItem = (text: string) => (command(text) as { item: Item }).item
    const part = 'echo line\n… 4,000 more characters …\necho line'

    function open(answer: () => Promise<unknown>) {
      const chat = { whole: script(500), reset: false }
      const fake = fakeConnection(async (method, params) => {
        if (method === 'thread.item') return answer()
        if (method !== 'thread.history') return { items: [], canSteer: false }
        return params['afterSeq'] !== undefined && chat.reset
          ? { events: [], running: false, reset: true }
          : { events: [{ seq: 4, event: command(part, chat.whole.length) }], running: false }
      })
      const session = new ThreadSession('t', fake.connection)
      return {
        chat,
        fake,
        session,
        shown: () => session.state.get().view.items.map((item) => item.command),
        asked: () => fake.requests.filter(({ method }) => method === 'thread.item'),
      }
    }

    it('is read whole when it is opened, once', async () => {
      const { session, shown, asked } = open(async () => ({ item: wholeItem(script(500)) }))
      await session.load()
      expect(shown()).toEqual([part])
      await Promise.all([session.readWhole('script'), session.readWhole('script')])
      expect(shown()).toEqual([script(500)])
      await session.readWhole('script')
      await session.readWhole('gone')
      expect(asked().map(({ params }) => params)).toEqual([{ threadId: 't', itemId: 'script' }])
      session.dispose()
    })

    it('stays whole when the chat is read again, and is read again once it has more', async () => {
      const answers = [script(500), script(700)]
      const { chat, fake, session, shown, asked } = open(async () => ({
        item: wholeItem(answers.shift()!),
      }))
      await session.load()
      await session.readWhole('script')
      chat.reset = true
      const views: Array<string | undefined> = []
      session.state.subscribe(() => views.push(...shown()))
      fake.push('providerHistory.changed', { threadIds: ['t'] })
      await settle()
      expect(new Set(views)).toEqual(new Set([script(500)]))
      expect(asked()).toHaveLength(1)

      chat.whole = script(700)
      fake.push('providerHistory.changed', { threadIds: ['t'] })
      await settle()
      expect(shown()).toEqual([script(700)])
      expect(asked()).toHaveLength(2)
      session.dispose()
    })

    it('keeps its part when the computer does not answer, and asks again', async () => {
      const answers = [
        () => Promise.reject(new Error('dropped')),
        () => Promise.resolve({ item: wholeItem(script(500)) }),
      ]
      const { session, shown } = open(() => answers.shift()!())
      await session.load()
      await expect(session.readWhole('script')).rejects.toThrow('dropped')
      expect(shown()).toEqual([part])
      await session.readWhole('script')
      expect(shown()).toEqual([script(500)])
      session.dispose()
    })
  })
  it('reads a chat nobody looks at when it is opened again, not at every change', async () => {
    const fake = fakeConnection(async (method, params) => {
      if (method !== 'thread.history') return { items: [], canSteer: false }
      const after = params['afterSeq'] as number | undefined
      return { events: [{ seq: (after ?? 3) + 1, event: reply('a', 'one') }], running: false }
    })
    const sessions = new ThreadSessions(fake.connection)
    const reads = () => fake.requests.filter(({ method }) => method === 'thread.history')
    sessions.acquire('t')
    await settle()
    sessions.release('t')
    for (let change = 0; change < 3; change += 1) {
      fake.push('providerHistory.changed', { threadIds: ['t'] })
      await settle()
    }
    expect(reads()).toHaveLength(1)
    sessions.acquire('t')
    await settle()
    expect(reads()).toHaveLength(2)
    expect(reads()[1]?.params).toEqual({ threadId: 't', afterSeq: 4 })
    // Live rows that came on top hide what was missed below them: the chat is read whole.
    sessions.release('t')
    fake.push('providerHistory.changed', { threadIds: ['t'] })
    fake.push('thread.event', { threadId: 't', seq: 9, event: reply('b', 'two') })
    sessions.acquire('t')
    await settle()
    expect(reads()).toHaveLength(3)
    expect(reads()[2]?.params).toMatchObject({ page: {} })
    sessions.clear()
  })
  it('catches up a chat nobody looks at after the link reopens, whole if it has to', async () => {
    const fake = fakeConnection(async (method, params) => {
      if (method !== 'thread.history') return { items: [], canSteer: false }
      const after = params['afterSeq'] as number | undefined
      return {
        events: after === undefined ? [{ seq: 9, event: reply('a', 'one') }] : [],
        running: false,
      }
    })
    const sessions = new ThreadSessions(fake.connection)
    const reads = () =>
      fake.requests.filter(({ method }) => method === 'thread.history').map(({ params }) => params)
    sessions.acquire('t')
    await settle()
    sessions.release('t')
    fake.push('providerHistory.changed', { threadIds: ['t'] })
    fake.push('thread.event', { threadId: 't', seq: 11, event: reply('b', 'two') })
    fake.reopen()
    await settle()
    expect(reads()).toHaveLength(2)
    expect(reads()[1]).toMatchObject({ page: {}, peek: true })
    // Read whole then, so opening it asks for no more than its end, and counts it as read.
    sessions.acquire('t')
    await settle()
    expect(reads()).toHaveLength(3)
    expect(reads()[2]).toEqual({ threadId: 't', afterSeq: 9 })
    sessions.clear()
  })
  it("shows a turn running in the provider's CLI as running there, until it ends", async () => {
    let elsewhere = true
    const fake = fakeConnection(async (method) => {
      if (method !== 'thread.history') return { items: [], canSteer: false }
      return {
        events: [
          {
            seq: 1,
            event: {
              type: 'turn.started',
              turn: { id: 'turn-1', threadId: 't', status: 'running', createdAt: 1 },
            },
          },
          { seq: 2, event: reply('a', 'working on it') },
        ],
        running: false,
        ...(elsewhere ? { runningElsewhere: true } : {}),
      }
    })
    const session = new ThreadSession('t', fake.connection)
    await settle()
    expect(session.state.get().elsewhere).toBe(true)
    expect(session.state.get().view.running).toBe(true)
    elsewhere = false
    fake.push('providerHistory.changed', { threadIds: ['t'] })
    await settle()
    expect(session.state.get().elsewhere).toBe(false)
    expect(session.state.get().view.running).toBe(false)
    session.dispose()
  })

  it('keeps a prompt still on its way through a catch-up', async () => {
    const sent = deferred<unknown>()
    const fake = fakeConnection(async (method) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method === 'thread.sendTurn') return sent.promise
      return { events: [], running: false }
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    const sending = session.send('on its way', [], {})
    fake.reopen()
    await settle()
    expect(session.state.get().view.items.map((item) => item.text)).toEqual(['on its way'])
    sent.resolve({ queued: false, turnId: 'turn-1' })
    await sending
    session.dispose()
  })

  it('shows the next turn at once while it tells the computer that the last one was read', async () => {
    const { session, live, tails, text } = await catchingUp()
    live({
      seq: 4,
      event: { type: 'turn.completed', turnId: 'turn-0', status: 'completed' },
    })
    live(delta(5, 'two '))
    // Nothing answers yet, as behind a picture on a slow link.
    await vi.waitFor(() => expect(text()).toBe('one two '))
    expect(tails()).toEqual([undefined, Number.MAX_SAFE_INTEGER])
    session.dispose()
  })

  it('says when an older page could not be read, so the list can ask again', async () => {
    let refuse = true
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      const page = params['page'] as { before?: string } | undefined
      if (page?.before === undefined) {
        return {
          events: [{ seq: 5, event: reply('new', 'new') }],
          running: false,
          page: { olderCursor: 'older', snapshotSeq: 5 },
        }
      }
      if (refuse) throw new IndeterminateError('dropped')
      return {
        events: [{ seq: 1, event: reply('old', 'old') }],
        running: false,
        page: { olderCursor: null, snapshotSeq: 5 },
      }
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    await expect(session.loadOlder()).rejects.toThrow('dropped')
    expect(session.state.get()).toMatchObject({ loadingOlder: false, olderCursor: 'older' })
    refuse = false
    await session.loadOlder()
    expect(session.state.get().view.items.map((item) => item.id)).toEqual(['old', 'new'])
    session.dispose()
  })

  it('drops an older page of a transcript that was replaced meanwhile', async () => {
    const older = deferred<unknown>()
    let cursor = 'first'
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      const page = params['page'] as { before?: string } | undefined
      if (page?.before !== undefined) return older.promise
      return {
        events: [{ seq: 5, event: reply(`after ${cursor}`, 'new') }],
        running: false,
        page: { olderCursor: cursor, snapshotSeq: 5 },
      }
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    const loading = session.loadOlder()
    cursor = 'second'
    await session.load()
    older.resolve({
      events: [{ seq: 1, event: reply('before first', 'old') }],
      running: false,
      page: { olderCursor: null, snapshotSeq: 5 },
    })
    await loading
    expect(session.state.get().view.items.map((item) => item.id)).toEqual(['after second'])
    expect(session.state.get()).toMatchObject({ loadingOlder: false, olderCursor: 'second' })
    session.dispose()
  })

  it('gives an agent two minutes to start, as the desktop does', async () => {
    const fake = fakeConnection(async (method) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method === 'thread.sendTurn') return { queued: false, turnId: 'turn-1' }
      return { events: [], running: false }
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    await session.send('hello', [], {})
    expect(fake.connection.request).toHaveBeenCalledWith(
      'thread.sendTurn',
      expect.objectContaining({ text: 'hello' }),
      120_000,
    )
    session.dispose()
  })

  it('never loses a catch-up asked for just as another one ends', async () => {
    const fake = fakeConnection(async (method) =>
      method === 'thread.queue' ? { items: [], canSteer: false } : { events: [], running: false },
    )
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    const reads = () => fake.requests.filter((entry) => entry.method === 'thread.history').length
    for (let steps = 0; steps < 12; steps += 1) {
      const before = reads()
      void session.resync()
      for (let step = 0; step < steps; step += 1) await Promise.resolve()
      void session.resync()
      await settle()
      expect(reads() - before, `after ${steps} steps`).toBeGreaterThan(steps === 0 ? 0 : 1)
    }
    session.dispose()
  })
})

describe('a prompt whose answer was lost', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  type Computer = {
    queue: QueuedTurn[]
    /** Absent on a computer that does not name them. */
    starting?: string[] | undefined
    events: HistoryEntry[]
    running: boolean
    /** Set once so much was written that it sends its newest page: what else that says. */
    page?: { opening?: HistoryEntry[] }
    /** What the older page holds; it is the last one. */
    older?: HistoryEntry[]
  }

  /** The user's prompt as the computer keeps it once its turn began. */
  const recorded = (id: string, seq = 1): HistoryEntry => ({
    seq,
    event: {
      type: 'item.completed',
      item: {
        id,
        turnId: 'turn-1',
        type: 'message',
        role: 'user',
        status: 'completed',
        text: 'the prompt',
        createdAt: 1,
      },
    },
  })
  const listed = (id: string): QueuedTurn => ({
    id,
    text: 'the prompt',
    attachments: ['/tmp/a.png'],
    createdAt: 1,
  })

  /** An open chat on a link that loses every answer about a prompt. */
  async function lossy(having: Partial<Computer> = {}) {
    const computer: Computer = { queue: [], events: [], running: false, ...having }
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.sendTurn' || method === 'thread.deleteQueuedTurn') {
        throw new IndeterminateError('dropped')
      }
      if (fake.link.phase !== 'open') throw new Error('not reachable')
      const { queue: items, starting, events, running, page, older } = computer
      if (method === 'thread.queue') {
        return { items, canSteer: false, ...(starting ? { starting } : {}) }
      }
      if (method === 'thread.item') {
        const has = ({ event }: HistoryEntry) =>
          event.type === 'item.completed' && event.item.id === params['itemId']
        if (older?.some(has)) return { item: {} }
        throw new ServerError('This step is no longer in the chat.', undefined)
      }
      if (page && params['afterSeq'] !== undefined) {
        // Too much was written for a phone that does not have the newest page yet.
        return { events: [], running, ...(Number(params['afterSeq']) < 9 ? { reset: true } : {}) }
      }
      if ((params['page'] as { before?: string } | undefined)?.before) {
        return { events: older ?? [], running, page: { olderCursor: null, snapshotSeq: 9 } }
      }
      if (page) return { events, running, page: { olderCursor: 'older', snapshotSeq: 9, ...page } }
      const after = Number(params['afterSeq'] ?? 0)
      return { events: events.filter(({ seq }) => seq > after), running }
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    await vi.advanceTimersByTimeAsync(0)
    const outcome = vi.fn<(outcome: unknown) => void>()
    const follow = (work: Promise<unknown>) => {
      work.then(outcome, (error: Error) => outcome(error.message))
      return vi.advanceTimersByTimeAsync(0)
    }
    return {
      fake,
      session,
      computer,
      outcome,
      send: () => follow(session.send('the prompt', [], {})),
      take: (id: string) => follow(session.takeQueued(id)),
      sentId: () =>
        String(
          fake.requests.find(({ method }) => method === 'thread.sendTurn')?.params[
            'clientSubmissionId'
          ],
        ),
      texts: () => session.state.get().view.items.map((item) => item.text),
      queued: () => session.state.get().queue.map((entry) => entry.id),
    }
  }

  it('goes back when the computer has it nowhere', async () => {
    const chat = await lossy({ starting: [] })
    await chat.send()
    expect(chat.outcome).toHaveBeenCalledWith('dropped')
    expect(chat.texts()).toEqual([])
    chat.session.dispose()
  })

  it('stays when the catch-up finds its turn', async () => {
    const chat = await lossy()
    chat.fake.link.phase = 'connecting'
    await chat.send()
    chat.computer.events = [recorded(chat.sentId())]
    chat.fake.reopen()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(chat.outcome).toHaveBeenCalledWith(undefined)
    expect(chat.texts()).toEqual(['the prompt'])
    chat.session.dispose()
  })

  it.each([
    ['answers the turn that the newest page begins in', undefined, ['the prompt', 'much later']],
    ['is on an older page', undefined, ['much later']],
    ['is on no page', 'dropped', ['much later']],
  ])('is looked for behind a page that ends at a size: it %s', async (where, outcome, texts) => {
    const chat = await lossy({ starting: [] })
    chat.fake.link.phase = 'connecting'
    await chat.send()
    const id = chat.sentId()
    chat.computer.events = [{ seq: 9, event: reply('late', 'much later') }]
    chat.computer.page = where.startsWith('answers') ? { opening: [recorded(id)] } : {}
    chat.computer.older = where === 'is on an older page' ? [recorded(id)] : []
    chat.fake.reopen()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(chat.outcome).toHaveBeenCalledWith(outcome)
    expect(chat.texts()).toEqual(texts)
    chat.session.dispose()
  })

  it('is found when its older page is shown before the computer was asked again', async () => {
    const chat = await lossy({ starting: [] })
    chat.fake.link.phase = 'connecting'
    await chat.send()
    chat.computer.events = [{ seq: 9, event: reply('late', 'much later') }]
    chat.computer.page = {}
    chat.computer.older = [recorded(chat.sentId()), { seq: 2, event: reply('a', 'its answer') }]
    chat.fake.reopen()
    await vi.advanceTimersByTimeAsync(0)
    expect(chat.outcome).not.toHaveBeenCalled()
    await chat.session.loadOlder()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(chat.outcome).toHaveBeenCalledWith(undefined)
    expect(chat.texts()).toEqual(['the prompt', 'its answer', 'much later'])
    chat.session.dispose()
  })

  it('shows in the queue when the computer queued it', async () => {
    const chat = await lossy()
    chat.fake.link.phase = 'connecting'
    await chat.send()
    chat.computer.queue = [listed(chat.sentId())]
    chat.fake.reopen()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(chat.outcome).toHaveBeenCalledWith(undefined)
    expect(chat.texts()).toEqual([])
    expect(chat.queued()).toEqual([chat.sentId()])
    chat.session.dispose()
  })

  it.each([
    ['names it as starting', true],
    ['only says that a turn is starting', false],
  ])('waits while the computer %s', async (_, named) => {
    const chat = await lossy({ running: true })
    if (named) chat.computer.starting = []
    chat.fake.link.phase = 'connecting'
    await chat.send()
    if (named) chat.computer.starting = [chat.sentId()]
    chat.fake.reopen()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(chat.outcome).not.toHaveBeenCalled()

    // The agent has it now: no need to ask again.
    chat.fake.push('thread.event', { threadId: 't', ...recorded(chat.sentId()) })
    await vi.advanceTimersByTimeAsync(0)
    expect(chat.outcome).toHaveBeenCalledWith(undefined)
    expect(chat.texts()).toEqual(['the prompt'])
    expect(chat.queued()).toEqual([])
    chat.session.dispose()
  })

  it('goes back when its agent could not be started', async () => {
    const chat = await lossy({ starting: [] })
    chat.fake.link.phase = 'connecting'
    await chat.send()
    chat.computer.starting = [chat.sentId()]
    chat.fake.reopen()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(chat.outcome).not.toHaveBeenCalled()
    expect(chat.texts()).toEqual(['the prompt'])
    chat.computer.starting = []
    await vi.advanceTimersByTimeAsync(2_000)
    expect(chat.outcome).toHaveBeenCalledWith('dropped')
    expect(chat.texts()).toEqual([])
    chat.session.dispose()
  })

  it('stays as long as nothing answers', async () => {
    const chat = await lossy()
    chat.fake.link.phase = 'connecting'
    await chat.send()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(chat.outcome).not.toHaveBeenCalled()
    expect(chat.texts()).toEqual(['the prompt'])
    chat.fake.reopen()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(chat.outcome).toHaveBeenCalledWith('dropped')
    expect(chat.texts()).toEqual([])
    chat.session.dispose()
  })

  it('is given up with the computer it was for', async () => {
    const chat = await lossy()
    chat.fake.link.phase = 'connecting'
    await chat.send()
    chat.session.dispose()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(chat.outcome).toHaveBeenCalledWith('dropped')
    const asked = chat.fake.requests.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(chat.fake.requests).toHaveLength(asked)
  })

  it('keeps its chat in memory until it is settled', async () => {
    const chat = await lossy()
    chat.fake.link.phase = 'connecting'
    const sessions = new ThreadSessions(chat.fake.connection)
    const session = sessions.acquire('t')
    const sending = session.send('the prompt', [], {}).catch((error: Error) => error.message)
    sessions.release('t')
    await vi.advanceTimersByTimeAsync(1)
    const others = ['a', 'b', 'c', 'd', 'e']
    for (const id of others) sessions.acquire(id)
    for (const id of others) sessions.release(id)
    expect(sessions.peek('t')).toBe(session)
    chat.fake.reopen()
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(sending).resolves.toBe('dropped')
    sessions.acquire('f')
    sessions.release('f')
    expect(sessions.peek('t')).toBeUndefined()
    sessions.clear()
    chat.session.dispose()
  })

  it('comes back to edit when it left the queue without starting', async () => {
    const chat = await lossy({ queue: [listed('local:a')] })
    chat.computer.queue = []
    await chat.take('local:a')
    expect(chat.outcome).toHaveBeenCalledWith({ text: 'the prompt', attachments: ['/tmp/a.png'] })
    chat.session.dispose()
  })

  it.each([
    ['runs', { events: [recorded('local:a')] }],
    ['starts', { starting: ['local:a'] }],
  ])('does not come back to edit when its turn %s', async (_, having) => {
    const chat = await lossy({ queue: [listed('local:a')] })
    Object.assign(chat.computer, { queue: [], ...having })
    await chat.take('local:a')
    expect(chat.outcome).toHaveBeenCalledWith('That prompt had already started.')
    chat.session.dispose()
  })

  it.each([
    ['is still queued', [listed('local:a')], 'dropped'],
    ['is gone', [], { text: 'the prompt', attachments: ['/tmp/a.png'] }],
  ])('comes back to edit only once the computer says that it %s', async (_, queue, outcome) => {
    const chat = await lossy({ queue: [listed('local:a')] })
    chat.fake.link.phase = 'connecting'
    await chat.take('local:a')
    await vi.advanceTimersByTimeAsync(600_000)
    expect(chat.outcome).not.toHaveBeenCalled()
    chat.computer.queue = queue
    chat.fake.reopen()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(chat.outcome).toHaveBeenCalledWith(outcome)
    expect(chat.queued()).toEqual(queue.map(({ id }) => id))
    chat.session.dispose()
  })
})
