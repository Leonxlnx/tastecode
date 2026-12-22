import { describe, expect, it, vi } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import type { Connection } from '../link/connection'
import { IndeterminateError } from '../link/errors'
import { ThreadSession } from './thread-session'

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

  it('takes back a refused prompt but keeps one that may have arrived', async () => {
    let failure: Error = new Error('refused')
    const fake = fakeConnection(async (method) => {
      if (method === 'thread.history') return { events: [], running: false }
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method === 'thread.sendTurn') throw failure
      throw new Error(method)
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    await expect(session.send('hello', [], {})).rejects.toThrow('refused')
    expect(session.state.get().view.items).toEqual([])
    failure = new IndeterminateError('dropped')
    await expect(session.send('hello again', [], {})).rejects.toThrow('dropped')
    expect(session.state.get().view.items.map((item) => item.text)).toEqual(['hello again'])
    session.dispose()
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

  it('lets the next catch-up decide about a prompt whose answer was lost', async () => {
    let tail: unknown[] = []
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method === 'thread.sendTurn') throw new IndeterminateError('dropped')
      return { events: params['afterSeq'] === undefined ? [] : tail, running: false }
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    const texts = () => session.state.get().view.items.map((item) => item.text)

    await expect(session.send('arrived', [], {})).rejects.toThrow('dropped')
    const id = session.state.get().view.items[0]!.id
    const item = { ...reply(id, 'arrived'), item: { id, turnId: 'turn-1', type: 'message' } }
    tail = [{ seq: 1, event: { ...item, item: { ...item.item, role: 'user', text: 'arrived' } } }]
    fake.reopen()
    await settle()
    expect(texts()).toEqual(['arrived'])

    tail = []
    await expect(session.send('never arrives', [], {})).rejects.toThrow('dropped')
    expect(texts()).toEqual(['arrived', 'never arrives'])
    fake.reopen()
    await settle()
    expect(texts()).toEqual(['arrived'])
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

  it('gives a queued prompt back when only the answer to taking it was lost', async () => {
    let queue = [
      { id: 'local:a', text: 'first', attachments: ['/tmp/a.png'], createdAt: 1 },
      { id: 'local:b', text: 'second', attachments: [], createdAt: 2 },
    ]
    let started: unknown[] = []
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: queue, canSteer: false }
      if (method === 'thread.deleteQueuedTurn') {
        queue = queue.filter((entry) => entry.id !== params['queuedTurnId'])
        throw new IndeterminateError('dropped')
      }
      return { events: params['afterSeq'] === undefined ? [] : started, running: false }
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    await settle()
    await expect(session.takeQueued('local:a')).resolves.toEqual({
      text: 'first',
      attachments: ['/tmp/a.png'],
    })
    // Gone from the queue because its turn began: taking it back would send it twice.
    started = [{ seq: 1, event: reply('local:b', 'second') }]
    await expect(session.takeQueued('local:b')).rejects.toThrow('already started')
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
