import { describe, expect, it, vi } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import type { Connection } from '../link/connection'
import { IndeterminateError } from '../link/errors'
import { ThreadSession, ThreadSessions } from './thread-session'

type Handler = (method: string, params: Record<string, unknown>) => Promise<unknown>

function fakeConnection(handler: Handler) {
  const channels = new Map<string, Set<(data: unknown) => void>>()
  const openListeners = new Set<() => void>()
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
    onGap: () => () => undefined,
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

  it('moves straight to a position and honors a later computer push even when paused', async () => {
    const items = ['a', 'b', 'c'].map((id) => ({ id, text: id, attachments: [], createdAt: 1 }))
    const fake = fakeConnection(async (method) => {
      if (method === 'thread.history') return { events: [], running: false }
      if (method === 'thread.queue')
        return { items, held: true, canSteer: false, queueUpdates: true }
      if (method === 'thread.moveQueuedTurn') return {}
      throw new Error(method)
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    await settle()
    expect(session.state.get().held).toBe(true)
    await session.reorderQueued('c', 0)
    const moves = fake.requests.filter((request) => request.method === 'thread.moveQueuedTurn')
    expect(moves).toHaveLength(1)
    expect(moves[0]?.params).toMatchObject({ queuedTurnId: 'c', update: { index: 0 } })
    fake.push('thread.queue', { threadId: 't', items, canSteer: true, held: false })
    expect(session.state.get().queue.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(session.state.get().held).toBe(false)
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
    await expect(session.send('hello again', [], {})).rejects.toThrow('confirm delivery')
    expect(session.state.get().view.items.map((item) => item.text)).toEqual(['hello again'])
    session.dispose()
  })
  it.each([true, false])('checks a lost reply before retry, received=%s', async (received) => {
    const ids: string[] = []
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.history') return { events: [], running: false }
      if (method === 'thread.queue')
        return { items: [], canSteer: false, ...(params.checkSubmission ? { received } : {}) }
      if (method === 'thread.sendTurn') {
        ids.push(String(params.clientSubmissionId))
        if (ids.length === 1) throw new IndeterminateError('lost')
        return { queued: false }
      }
      throw Error(method)
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    const first = session.send('hello', [], {})
    if (received) await first
    else {
      await expect(first).rejects.toThrow('Tap Send')
      expect(ids).toHaveLength(1)
      await session.send('hello', [], {})
    }
    expect(ids).toHaveLength(received ? 1 : 2)
    expect(new Set(ids).size).toBe(1)
    expect(fake.requests.some(({ params }) => params.checkSubmission === ids[0])).toBe(true)
    session.dispose()
  })

  it('waits for the receipt across reconnect and reads the winning answers', async () => {
    const check = deferred<{ received: boolean; items: never[] }>()
    const fake = fakeConnection(async (method, params) => {
      if (method === 'thread.history') return { events: [], running: false }
      if (method === 'thread.queue')
        return params.checkSubmission ? check.promise : { items: [], canSteer: false }
      if (method === 'thread.sendTurn') throw new IndeterminateError('lost')
      if (method.startsWith('thread.respondTo')) return { alreadyAnswered: true }
      throw Error(method)
    })
    const session = new ThreadSession('t', fake.connection)
    await session.load()
    const sent = session.send('hello', [], {})
    await settle()
    fake.reopen()
    check.resolve({ received: true, items: [] })
    await sent
    expect(fake.requests.filter((r) => r.method === 'thread.sendTurn')).toHaveLength(1)
    const count = () => fake.requests.filter((r) => r.method === 'thread.history').length
    const before = count()
    await session.respondToApproval('a', 'deny')
    await session.respondToUserInput('q', {})
    expect(count()).toBe(before + 2)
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
})

it('does not send a delayed prompt after switching computers disposes the chat', async () => {
  const fake = fakeConnection(async (method) => {
    if (method === 'thread.history') return { events: [], running: false }
    if (method === 'thread.queue') return { items: [], canSteer: false }
    return { queued: false }
  })
  const sessions = new ThreadSessions(fake.connection)
  const old = sessions.acquire('same-id')
  await old.load()
  sessions.clear()
  await expect(old.send('private', [], {})).rejects.toThrow()
  expect(fake.requests.some(({ method }) => method === 'thread.sendTurn')).toBe(false)
})
