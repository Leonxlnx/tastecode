import { describe, expect, it, vi } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import type { Connection } from '../link/connection'
import { ThreadSession } from './thread-session'

const linkState = vi.hoisted(() => {
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const sent: string[] = []
  let attempt = 0
  return {
    sent,
    reset() {
      listeners.clear()
      sent.length = 0
      attempt = 0
    },
    addListener(event: string, listener: (payload: unknown) => void) {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
      return { remove: () => set.delete(listener) }
    },
    emit(event: string, payload: unknown) {
      for (const listener of listeners.get(event) ?? []) listener(payload)
    },
    connect() {
      attempt += 1
      return attempt
    },
    get attempt() {
      return attempt
    },
  }
})

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
}))

vi.mock('expo-device', () => ({
  deviceName: 'Test iPhone',
  modelName: 'iPhone',
}))

vi.mock('../../modules/tastecode-link', () => ({
  TasteLink: {
    addListener: (event: string, listener: (payload: unknown) => void) =>
      linkState.addListener(event, listener),
    connect: () => linkState.connect(),
    send: (frame: string) => {
      linkState.sent.push(frame)
      return true
    },
    close: () => undefined,
    writePairing: () => undefined,
    readPreference: () => null,
    writePreference: () => undefined,
  },
}))

type Handler = (method: string, params: Record<string, unknown>) => Promise<unknown>

function fakeConnection(handler: Handler) {
  const channels = new Map<string, Set<(data: unknown) => void>>()
  const openListeners = new Set<() => void>()
  const gapListeners = new Set<() => void>()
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
  }
  return {
    connection: connection as unknown as Connection,
    requests,
    push: (channel: string, data: unknown) => {
      for (const listener of channels.get(channel) ?? []) listener(data)
    },
    reopen: () => {
      for (const listener of openListeners) listener()
    },
    gap: () => {
      for (const listener of gapListeners) listener()
    },
  }
}

const turnStarted = (id = 'turn-1'): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 't', status: 'running', createdAt: 1 },
})

const turnCompleted = (turnId = 'turn-1', completedAt = 20): DomainEvent => ({
  type: 'turn.completed',
  turnId,
  status: 'completed',
  completedAt,
})

const itemStarted = (id: string, text = '', turnId = 'turn-1'): DomainEvent => ({
  type: 'item.started',
  item: { id, turnId, type: 'message', role: 'assistant', status: 'started', text, createdAt: 1 },
})

const delta = (itemId: string, textDelta: string, turnId = 'turn-1'): DomainEvent => ({
  type: 'item.delta',
  itemId,
  turnId,
  textDelta,
})

const reply = (id: string, text: string, status: Item['status'] = 'completed'): DomainEvent => ({
  type: 'item.completed',
  item: { id, turnId: 'turn-1', type: 'message', role: 'assistant', status, text, createdAt: 1 },
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('S100: ThreadSession resync buffers live events and preserves missed history', () => {
  it('applies missed events before live pushes that arrive during reconnect resync', async () => {
    const resyncReply = deferred<unknown>()
    let resyncCount = 0
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method !== 'thread.history') throw new Error(method)
      if (params['afterSeq'] === undefined) {
        return {
          events: [
            { seq: 1, event: turnStarted() },
            { seq: 2, event: itemStarted('m1', 'Hello') },
            { seq: 3, event: delta('m1', ' ') },
          ],
          running: true,
          page: { olderCursor: null, snapshotSeq: 3 },
        }
      }
      resyncCount += 1
      return resyncCount === 1 ? resyncReply.promise : { events: [], running: true }
    })

    const session = new ThreadSession('t', fake.connection)
    await session.load()
    expect(session.state.get().view.items[0]?.text).toBe('Hello ')

    // Link reopens; server pushes live seq 6 before answering thread.history(afterSeq: 3).
    fake.reopen()
    fake.push('thread.event', { threadId: 't', seq: 6, event: delta('m1', 'END.') })

    // Reply contains missed seq 4-5 (and overlaps on seq 6 to verify dedup too).
    resyncReply.resolve({
      events: [
        { seq: 4, event: delta('m1', 'from ') },
        { seq: 5, event: delta('m1', 'the ') },
        { seq: 6, event: delta('m1', 'END.') },
      ],
      running: true,
    })
    await settle()

    expect(session.state.get().view.items[0]?.text).toBe('Hello from the END.')

    // A subsequent resync asks after seq 6 (no permanent hole).
    fake.reopen()
    await settle()
    const historyParams = fake.requests
      .filter((r) => r.method === 'thread.history')
      .map((r) => r.params)
    expect(historyParams[1]).toEqual({ threadId: 't', afterSeq: 3 })
    expect(historyParams[2]).toEqual({ threadId: 't', afterSeq: 6 })
    session.dispose()
  })

  it('buffers the synchronous post-gap event delivered right after onGap', async () => {
    const resyncReply = deferred<unknown>()
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method !== 'thread.history') throw new Error(method)
      if (params['afterSeq'] === undefined) {
        return {
          events: [
            { seq: 1, event: turnStarted() },
            { seq: 2, event: itemStarted('m1', 'A') },
          ],
          running: true,
          page: { olderCursor: null, snapshotSeq: 2 },
        }
      }
      return resyncReply.promise
    })

    const session = new ThreadSession('t', fake.connection)
    await session.load()

    // Mimic Connection.#onPush: onGap fires synchronously, immediately followed by the post-gap push.
    fake.gap()
    fake.push('thread.event', { threadId: 't', seq: 5, event: delta('m1', 'D') })

    resyncReply.resolve({
      events: [
        { seq: 3, event: delta('m1', 'B') },
        { seq: 4, event: delta('m1', 'C') },
      ],
      running: true,
    })
    await settle()

    expect(session.state.get().view.items[0]?.text).toBe('ABCD')
    session.dispose()
  })

  it('keeps a batched turn.completed authoritative over the snapshot running flag', async () => {
    const resyncReply = deferred<unknown>()
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method !== 'thread.history') throw new Error(method)
      if (params['afterSeq'] === undefined) {
        return {
          events: [
            { seq: 1, event: turnStarted('turn-1') },
            { seq: 2, event: itemStarted('m1', 'Working') },
          ],
          running: true,
          page: { olderCursor: null, snapshotSeq: 2 },
        }
      }
      return resyncReply.promise
    })

    const session = new ThreadSession('t', fake.connection)
    await session.load()
    expect(session.state.get().view.running).toBe(true)

    fake.reopen()
    // Same native frame batch: history reply resolves (microtask) and turn.completed pushes synchronously.
    resyncReply.resolve({ events: [], running: true })
    fake.push('thread.event', {
      threadId: 't',
      seq: 3,
      event: turnCompleted('turn-1', 50),
    })
    await settle()

    expect(session.state.get().view.running).toBe(false)
    expect(session.state.get().view.activeTurnId).toBeUndefined()
    expect(session.state.get().view.turnEnded['turn-1']).toBe(50)
    session.dispose()
  })

  it('serializes overlapping resyncs so a second gap cannot advance the cursor past missed events', async () => {
    const first = deferred<unknown>()
    const second = deferred<unknown>()
    let resyncCalls = 0
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method !== 'thread.history') throw new Error(method)
      if (params['afterSeq'] === undefined) {
        return {
          events: [
            { seq: 1, event: turnStarted() },
            { seq: 2, event: itemStarted('m1', '1') },
          ],
          running: true,
          page: { olderCursor: null, snapshotSeq: 2 },
        }
      }
      resyncCalls += 1
      return resyncCalls === 1 ? first.promise : second.promise
    })

    const session = new ThreadSession('t', fake.connection)
    await session.load()

    // First resync starts.
    fake.reopen()
    expect(resyncCalls).toBe(1)
    fake.push('thread.event', { threadId: 't', seq: 4, event: delta('m1', '3') })

    // Second gap arrives while first resync is still in flight, followed by seq 6.
    fake.gap()
    fake.push('thread.event', { threadId: 't', seq: 6, event: delta('m1', '5') })
    // Must not have started a concurrent second thread.history yet.
    expect(resyncCalls).toBe(1)

    // First resync answers with only seq 3.
    first.resolve({
      events: [{ seq: 3, event: delta('m1', '2') }],
      running: true,
    })
    await settle()

    // Follow-up resync must now be in flight asking after seq 3 (NOT seq 6!).
    expect(resyncCalls).toBe(2)
    const historyParams = fake.requests
      .filter((r) => r.method === 'thread.history')
      .map((r) => r.params)
    expect(historyParams[2]).toEqual({ threadId: 't', afterSeq: 3 })

    second.resolve({
      events: [
        { seq: 4, event: delta('m1', '3') },
        { seq: 5, event: delta('m1', '4') },
        { seq: 6, event: delta('m1', '5') },
      ],
      running: true,
    })
    await settle()

    expect(session.state.get().view.items[0]?.text).toBe('12345')
    session.dispose()
  })

  it('keeps the last complete cursor when resync fails without live events', async () => {
    let attempt = 0
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method !== 'thread.history') throw new Error(method)
      if (params['afterSeq'] === undefined) {
        return {
          events: [{ seq: 4, event: reply('a', 'first') }],
          running: false,
          page: { olderCursor: null, snapshotSeq: 4 },
        }
      }
      attempt += 1
      if (attempt === 1) throw new Error('dropped')
      return {
        events: [{ seq: 5, event: reply('b', 'missed') }],
        running: false,
      }
    })

    const session = new ThreadSession('t', fake.connection)
    await session.load()

    fake.reopen()
    await settle()
    expect(session.state.get().view.items.map((i) => i.id)).toEqual(['a'])

    fake.reopen()
    await settle()
    const afterSeqs = fake.requests
      .filter((r) => r.method === 'thread.history' && r.params['afterSeq'] !== undefined)
      .map((r) => r.params['afterSeq'])
    expect(afterSeqs).toEqual([4, 4])
    expect(session.state.get().view.items.map((i) => i.id)).toEqual(['a', 'b'])
    session.dispose()
  })

  it('flushes buffered live events on resync failure without advancing cursor, then repairs on next resync', async () => {
    const failedResync = deferred<unknown>()
    let pageReads = 0
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method !== 'thread.history') throw new Error(method)
      if (params['afterSeq'] === undefined) {
        pageReads += 1
        if (pageReads === 1) {
          return {
            events: [{ seq: 4, event: reply('a', 'first') }],
            running: false,
            page: { olderCursor: null, snapshotSeq: 4 },
          }
        }
        return {
          events: [
            { seq: 4, event: reply('a', 'first') },
            { seq: 5, event: reply('b', 'missed') },
            { seq: 6, event: reply('c', 'live') },
            { seq: 7, event: reply('d', 'after') },
          ],
          running: false,
          page: { olderCursor: null, snapshotSeq: 7 },
        }
      }
      return failedResync.promise
    })

    const session = new ThreadSession('t', fake.connection)
    await session.load()

    fake.reopen()
    fake.push('thread.event', { threadId: 't', seq: 6, event: reply('c', 'live') })
    failedResync.reject(new Error('temporary error'))
    await settle()

    // Buffered event and subsequent live events still render (buffer was released).
    expect(session.state.get().view.items.map((i) => i.id)).toEqual(['a', 'c'])
    fake.push('thread.event', { threadId: 't', seq: 7, event: reply('d', 'after') })
    expect(session.state.get().view.items.map((i) => i.id)).toEqual(['a', 'c', 'd'])

    // Next resync reloads cleanly because live events landed on top of an unresolved gap.
    fake.reopen()
    await settle()
    expect(pageReads).toBe(2)
    expect(session.state.get().view.items.map((i) => i.id)).toEqual(['a', 'b', 'c', 'd'])
    session.dispose()
  })

  it('handles a server reset during resync with a full load and replays post-load live events', async () => {
    const resyncReply = deferred<unknown>()
    const reloadReply = deferred<unknown>()
    let pageReads = 0
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.queue') return { items: [], canSteer: false }
      if (method !== 'thread.history') throw new Error(method)
      if (params['afterSeq'] === undefined) {
        pageReads += 1
        if (pageReads === 1) {
          return {
            events: [{ seq: 4, event: reply('old', 'before reset') }],
            running: false,
            page: { olderCursor: null, snapshotSeq: 4 },
          }
        }
        return reloadReply.promise
      }
      return resyncReply.promise
    })

    const session = new ThreadSession('t', fake.connection)
    await session.load()

    fake.reopen()
    // Event arriving while resync is pending before reset is discovered.
    fake.push('thread.event', { threadId: 't', seq: 1, event: reply('stale', 'pre-reset') })
    resyncReply.resolve({ events: [], running: false, reset: true })
    await settle()

    // Full load is now in flight; a live event arriving during reload is buffered and replayed.
    expect(pageReads).toBe(2)
    fake.push('thread.event', { threadId: 't', seq: 2, event: reply('live2', 'after reload') })
    reloadReply.resolve({
      events: [{ seq: 1, event: reply('fresh1', 'reloaded') }],
      running: true,
      page: { olderCursor: null, snapshotSeq: 1 },
    })
    await settle()

    expect(session.state.get().view.items.map((i) => i.id)).toEqual(['fresh1', 'live2'])
    expect(session.state.get().view.running).toBe(true)
    session.dispose()
  })

  it('recovers missed events and completion state over real Connection frame batching and push gaps', async () => {
    linkState.reset()
    const { Connection: RealConnection } = await import('../link/connection')
    const connection = new RealConnection()
    connection.start({
      key: 'k'.repeat(64),
      hosts: ['127.0.0.1'],
      port: 4311,
      name: 'Mac',
    })
    const attempt = linkState.attempt
    linkState.emit('onLinkState', {
      attempt,
      state: 'open',
      host: '127.0.0.1',
      deviceId: 'dev-1',
      serverName: 'Mac',
    })

    const session = new ThreadSession('t', connection)
    const sentFrames = () =>
      linkState.sent.map(
        (raw) => JSON.parse(raw) as { id: string; method: string; params: Record<string, unknown> },
      )
    const initialHistory = sentFrames().find((frame) => frame.method === 'thread.history')!
    const initialQueue = sentFrames().find((frame) => frame.method === 'thread.queue')!
    linkState.emit('onLinkFrames', {
      attempt,
      frames: [
        JSON.stringify({
          id: initialHistory.id,
          result: {
            events: [
              { seq: 1, event: turnStarted('turn-1') },
              { seq: 2, event: itemStarted('m1', 'Hello') },
            ],
            running: true,
            page: { olderCursor: null, snapshotSeq: 2 },
          },
        }),
        JSON.stringify({ id: initialQueue.id, result: { items: [], canSteer: false } }),
      ],
    })
    await session.load()

    // Receive sequence 1 normally, then jump to sequence 4 (gap!) carrying post-gap seq 5.
    linkState.emit('onLinkFrames', {
      attempt,
      frames: [
        JSON.stringify({
          channel: 'thread.event',
          sequence: 1,
          data: { threadId: 't', seq: 3, event: delta('m1', ' ') },
        }),
        JSON.stringify({
          channel: 'thread.event',
          sequence: 4,
          data: { threadId: 't', seq: 5, event: delta('m1', 'world') },
        }),
      ],
    })

    const gapHistory = sentFrames()
      .filter((frame) => frame.method === 'thread.history')
      .at(-1)!
    expect(gapHistory.params).toEqual({ threadId: 't', afterSeq: 3 })

    // Deliver the resync reply (with missed seq 4 and running: true) AND turn.completed in one batch.
    linkState.emit('onLinkFrames', {
      attempt,
      frames: [
        JSON.stringify({
          id: gapHistory.id,
          result: {
            events: [{ seq: 4, event: delta('m1', 'there ') }],
            running: true,
          },
        }),
        JSON.stringify({
          channel: 'thread.event',
          sequence: 5,
          data: { threadId: 't', seq: 6, event: turnCompleted('turn-1', 99) },
        }),
      ],
    })
    await settle()

    expect(session.state.get().view.items[0]?.text).toBe('Hello there world')
    expect(session.state.get().view.running).toBe(false)
    expect(session.state.get().view.turnEnded['turn-1']).toBe(99)

    session.dispose()
    connection.stop()
  })
})
