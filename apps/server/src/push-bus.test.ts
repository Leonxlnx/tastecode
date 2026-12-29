import { describe, expect, it, vi } from 'vitest'
import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import { z } from 'zod'
import { MAX_PUSH_BUFFER_BYTES, PushBus, STALLED_MS, type PushSocket } from './push-bus.js'

/**
 * The push path had no tests at all, and its failure mode is the worst kind:
 * a client that stops receiving without either side noticing.
 */

type FakeSocket = PushSocket & {
  sent: string[]
  terminated: number
  failNextSend: boolean
}

function socket(): FakeSocket {
  const fake: FakeSocket = {
    OPEN: 1,
    readyState: 1,
    sent: [],
    terminated: 0,
    failNextSend: false,
    send(payload: string, callback?: (error?: Error) => void) {
      if (fake.failNextSend) {
        fake.failNextSend = false
        callback?.(new Error('write failed'))
        return
      }
      fake.sent.push(payload)
      callback?.()
    },
    terminate() {
      fake.terminated += 1
    },
  }
  return fake
}

const SequencedFrameSchema = z.object({ sequence: z.number() })
const sequences = (client: FakeSocket): number[] =>
  client.sent.map((frame) => SequencedFrameSchema.parse(JSON.parse(frame)).sequence)

describe('PushBus', () => {
  it('delivers large chat history alongside live updates over a real loopback connection', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    const address = server.address()
    if (typeof address === 'string' || !address) throw new Error('Missing server address')
    const connected = once(server, 'connection')
    const client = new WebSocket(`ws://127.0.0.1:${address.port}`)
    try {
      await once(client, 'open')
      const [peer] = await connected
      const bus = new PushBus()
      bus.add(peer)
      const received = new Promise<string[]>((resolve, reject) => {
        const frames: string[] = []
        client.on('message', (data) => {
          frames.push(data.toString())
          if (frames.length === 3) resolve(frames)
        })
        client.once('close', () => reject(new Error('Disconnected while reopening chat')))
        client.once('error', reject)
      })
      const history = JSON.stringify({ id: 'history', result: 'x'.repeat(10 * 1024 * 1024) })
      bus.reply(peer, history)
      bus.broadcast('usage.changed', { provider: 'codex' })
      bus.reply(peer, '{"id":"queue","result":{}}')
      const frames = await received
      expect(frames[0]).toBe(history)
      expect(JSON.parse(frames[1]!)).toMatchObject({ channel: 'usage.changed', sequence: 1 })
      expect(JSON.parse(frames[2]!)).toEqual({ id: 'queue', result: {} })
      expect(client.readyState).toBe(WebSocket.OPEN)
    } finally {
      client.terminate()
      for (const peer of server.clients) peer.terminate()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('keeps the connection while history is draining and preserves subsequent frame order', () => {
    const bus = new PushBus<FakeSocket>()
    const client = socket()
    const complete: Array<(error?: Error) => void> = []
    client.send = (payload: string, callback?: (error?: Error) => void) => {
      client.sent.push(payload)
      client.bufferedAmount = (client.bufferedAmount ?? 0) + Buffer.byteLength(payload)
      complete.push(callback!)
    }
    bus.add(client)
    const history = 'x'.repeat(MAX_PUSH_BUFFER_BYTES + 1)
    bus.reply(client, history)
    bus.broadcast('usage.changed', { provider: 'codex' })
    bus.reply(client, '{"id":2,"result":{}}')
    bus.broadcast('usage.changed', { provider: 'codex' })
    expect(client.terminated).toBe(0)
    expect(client.sent[0]).toBe(history)
    for (let index = 0; index < 4; index++) {
      client.bufferedAmount = 0
      complete[index]!()
    }
    expect(client.sent.slice(1).map((frame) => JSON.parse(frame))).toEqual([
      { channel: 'usage.changed', sequence: 1, data: { provider: 'codex' } },
      { id: 2, result: {} },
      { channel: 'usage.changed', sequence: 2, data: { provider: 'codex' } },
    ])
    expect(client.terminated).toBe(0)
  })

  it('bounds live output queued behind a stalled history reply', () => {
    const bus = new PushBus<FakeSocket>()
    const stalled = socket()
    const healthy = socket()
    stalled.send = (payload) => void stalled.sent.push(payload)
    bus.add(stalled)
    bus.add(healthy)
    bus.reply(stalled, 'x'.repeat(MAX_PUSH_BUFFER_BYTES + 1))
    for (let index = 0; index < 2; index++)
      bus.broadcastRecordedEvent(
        'thread.event',
        'task',
        'x'.repeat(MAX_PUSH_BUFFER_BYTES / 2),
        index,
      )
    expect(stalled.sent).toHaveLength(2)
    expect(stalled.terminated).toBe(0)
    expect(healthy.sent).toHaveLength(2)
  })

  it('allows a large history reply on a healthy socket without moving the push sequence', () => {
    const bus = new PushBus<FakeSocket>()
    const client = socket()
    bus.add(client)
    const reply = JSON.stringify({
      id: 1,
      result: { history: 'x'.repeat(MAX_PUSH_BUFFER_BYTES + 1) },
    })
    bus.reply(client, reply)
    expect(client.terminated).toBe(0)
    expect(client.sent).toEqual([reply])
    client.sent.length = 0
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: '/repo' })
    expect(sequences(client)).toEqual([1])
  })
  it('keeps a window that reads slowly, and shows it once what it missed', () => {
    const bus = new PushBus<FakeSocket>()
    const slow = socket()
    const taken: Array<() => void> = []
    slow.send = (payload, callback) => {
      slow.sent.push(payload)
      taken.push(() => callback?.())
    }
    bus.add(slow)
    const text = 'x'.repeat(MAX_PUSH_BUFFER_BYTES / 2 - 200)
    for (let seq = 1; seq <= 6; seq += 1)
      bus.broadcastRecordedEvent('thread.event', 'task', JSON.stringify(text), seq)
    // Two fit; an answer to what it asked still goes out.
    expect(sequences(slow)).toEqual([1, 2])
    bus.reply(slow, '{"id":"turn","sequence":0}')
    taken.shift()!()
    expect(slow.sent).toHaveLength(3)
    taken.shift()!()
    expect(slow.sent).toHaveLength(4)
    expect(JSON.parse(slow.sent[3]!)).toEqual({
      channel: 'projects.changed',
      sequence: 7,
      data: {},
    })
    bus.broadcast('usage.changed', { provider: 'codex' })
    expect(sequences(slow).slice(3)).toEqual([7, 8])
    expect(slow.terminated).toBe(0)
  })

  it('leaves out one push over the whole budget and says so at once', async () => {
    const bus = new PushBus<FakeSocket>()
    const client = socket()
    bus.add(client)
    bus.broadcast('usage.changed', { provider: 'codex' })
    bus.broadcastRecordedEvent('thread.event', 'task', 'x'.repeat(MAX_PUSH_BUFFER_BYTES + 1), 1)
    await Promise.resolve()
    expect(sequences(client)).toEqual([1, 3])
    expect(client.terminated).toBe(0)
  })

  it('ends a connection that takes nothing for minutes, on every send path', () => {
    vi.useFakeTimers()
    for (const kind of ['targeted', 'broadcast', 'recorded'] as const) {
      const bus = new PushBus<FakeSocket>()
      const slow = socket()
      slow.send = (payload) => void slow.sent.push(payload)
      const healthy = socket()
      const fill = () =>
        bus.broadcastRecordedEvent('thread.event', 'task', 'x'.repeat(MAX_PUSH_BUFFER_BYTES / 2), 1)
      bus.add(slow)
      for (let index = 0; index < 3; index += 1) fill()
      expect(slow.terminated).toBe(0)
      vi.advanceTimersByTime(STALLED_MS + 1)
      if (kind === 'targeted')
        bus.send(slow, 'skills.changed', { provider: 'codex', projectPath: '/repo' })
      else if (kind === 'broadcast')
        bus.broadcast('skills.changed', { provider: 'codex', projectPath: '/repo' })
      else bus.broadcastRecordedEvent('thread.event', 'task', '{}', 1)
      expect(slow.terminated).toBe(1)
      expect(slow.sent).toHaveLength(1)
      bus.add(healthy)
      bus.broadcast('skills.changed', { provider: 'codex', projectPath: '/repo' })
      expect(healthy.sent).toHaveLength(1)
      expect(slow.terminated).toBe(1)
    }
    vi.useRealTimers()
  })
  it('numbers every connection from one, independently', () => {
    const bus = new PushBus()
    const first = socket()
    const second = socket()
    bus.add(first)
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })
    bus.add(second)
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })
    bus.remove(second)
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })

    // A gap in these is how a client knows it missed something.
    expect(sequences(first)).toEqual([1, 2, 3])
    expect(sequences(second)).toEqual([1])
  })

  it('does not number a push for a connection that never receives its channel', () => {
    const bus = new PushBus()
    const desktop = socket()
    const phone = socket()
    phone.accepts = (channel) => channel !== 'preview.captureCancelled'
    const requestId = '00000000-0000-4000-8000-000000000000'
    bus.add(phone)
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })
    bus.broadcast('preview.captureCancelled', { requestId })
    bus.send(phone, 'preview.captureCancelled', { requestId })
    bus.add(desktop)
    bus.broadcast('preview.captureCancelled', { requestId })
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })

    // A gap would make the phone resync everything for a push it may not see.
    expect(sequences(phone)).toEqual([1, 2])
    expect(sequences(desktop)).toEqual([1, 2])
    expect(phone.sent.some((frame) => frame.includes('preview.'))).toBe(false)
  })

  it('does not restart a live connection sequence when it is added twice', () => {
    const bus = new PushBus()
    const client = socket()
    bus.add(client)
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })
    bus.add(client)
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })

    expect(sequences(client)).toEqual([1, 2])
  })

  it('keeps clients that advance together on the same frame sequence', () => {
    const bus = new PushBus()
    const first = socket()
    const second = socket()
    bus.add(first)
    bus.add(second)

    bus.broadcastRecordedEvent(
      'thread.event',
      'thread-1',
      JSON.stringify({ type: 'turn.completed', turnId: 'turn-1' }),
      7,
    )

    expect(first.sent).toEqual(second.sent)
    expect(sequences(first)).toEqual([1])
    expect(sequences(second)).toEqual([1])
  })

  it('keeps a late joiner on its own recorded-event sequence', () => {
    const bus = new PushBus()
    const first = socket()
    const second = socket()
    bus.add(first)

    bus.broadcastRecordedEvent(
      'thread.event',
      'thread-1',
      JSON.stringify({ type: 'turn.completed', turnId: 'turn-1' }),
      7,
    )

    bus.add(second)
    bus.broadcastRecordedEvent(
      'thread.event',
      'thread-1',
      JSON.stringify({ type: 'turn.completed', turnId: 'turn-2' }),
      8,
    )

    expect(sequences(first)).toEqual([1, 2])
    expect(sequences(second)).toEqual([1])
    expect(JSON.parse(first.sent[1] ?? '')).toEqual({
      channel: 'thread.event',
      sequence: 2,
      data: {
        threadId: 'thread-1',
        event: { type: 'turn.completed', turnId: 'turn-2' },
        seq: 8,
      },
    })
    expect(JSON.parse(second.sent[0] ?? '')).toEqual({
      channel: 'thread.event',
      sequence: 1,
      data: {
        threadId: 'thread-1',
        event: { type: 'turn.completed', turnId: 'turn-2' },
        seq: 8,
      },
    })
  })

  it('broadcasts provider-neutral usage changes without provider-specific payloads', () => {
    const bus = new PushBus()
    const client = socket()
    bus.add(client)

    bus.broadcast('usage.changed', { provider: 'codex' })

    expect(JSON.parse(client.sent[0] ?? '')).toEqual({
      channel: 'usage.changed',
      sequence: 1,
      data: { provider: 'codex' },
    })
  })

  it('reuses stored event JSON without changing the push frame', () => {
    const bus = new PushBus()
    const client = socket()
    const event = {
      type: 'item.delta' as const,
      turnId: 'turn-1',
      itemId: 'item-1',
      textDelta: 'quote " and newline\n',
    }
    bus.add(client)

    bus.broadcastRecordedEvent('thread.event', 'thread-1', JSON.stringify(event), 42)

    expect(JSON.parse(client.sent[0] ?? '')).toEqual({
      channel: 'thread.event',
      sequence: 1,
      data: { threadId: 'thread-1', event, seq: 42 },
    })
  })

  it('refreshes the recorded thread framing when streams alternate', () => {
    const bus = new PushBus()
    const client = socket()
    const event = JSON.stringify({ type: 'turn.completed', turnId: 'turn-1' })
    bus.add(client)

    bus.broadcastRecordedEvent('thread.event', 'thread-1', event, 1)
    bus.broadcastRecordedEvent('sideChat.event', 'side"thread', event, 2)
    bus.broadcastRecordedEvent('thread.event', 'thread-1', event, 3)

    expect(client.sent.map((frame) => JSON.parse(frame).data.threadId)).toEqual([
      'thread-1',
      'side"thread',
      'thread-1',
    ])
  })

  it('closes a connection whose write failed instead of silently muting it', () => {
    // Dropping it from the map while leaving the socket open was the bug: the
    // client's onclose never fired, its gap detector only fires on a frame it
    // does receive, and the thread simply stopped updating forever.
    const bus = new PushBus()
    const client = socket()
    bus.add(client)
    client.failNextSend = true
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })

    expect(client.terminated).toBe(1)
  })

  it('never resurrects a removed connection with a restarted counter', () => {
    const bus = new PushBus()
    const client = socket()
    bus.add(client)
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })
    bus.remove(client)

    // A targeted send after removal used to re-register at sequence 1, so the
    // numbers went backwards mid-connection.
    bus.send(client, 'skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })
    expect(sequences(client)).toEqual([1])
  })

  it('skips a socket that is not open rather than throwing at the caller', () => {
    const bus = new PushBus()
    const client = socket()
    bus.add(client)
    client.readyState = 3
    expect(() =>
      bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' }),
    ).not.toThrow()
    expect(client.sent).toHaveLength(0)
  })

  it('keeps broadcasting to healthy clients when one fails', () => {
    // One client resetting its connection must not starve the others of the
    // rest of a broadcast.
    const bus = new PushBus()
    const broken = socket()
    const healthy = socket()
    bus.add(broken)
    bus.add(healthy)
    broken.send = vi.fn(() => {
      throw new Error('socket is gone')
    })

    bus.broadcast('skills.changed', { provider: 'codex', projectPath: 'C:\\repo' })
    expect(sequences(healthy)).toEqual([1])
    expect(broken.terminated).toBe(1)
  })
})
