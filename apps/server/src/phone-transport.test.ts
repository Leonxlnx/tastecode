import { inflateRawSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import {
  PhoneReplay,
  PhoneWriter,
  PART,
  encodePart,
  phoneSnapshot,
  unpackReads,
} from './phone-transport.js'
import { PushBus, type PushSocket } from './push-bus.js'

describe('negotiated phone transport', () => {
  it('only packs fixed keys, never matches values across a private boundary', () => {
    const pack = (text: string) =>
      encodePart(Buffer.from(JSON.stringify({ text, title: 'forecast' })), true)
    expect(pack('forecast').length).toBe(pack('abcdefgh').length)
    expect(pack('forecast')[1]).toBe(3)
    expect(encodePart(Buffer.from('{"id":1}\n'), false)[1]).toBe(0)
  })

  it('holds back bulk data for a receipt but lets a decision and text pass', () => {
    const wire: Buffer[] = []
    const writer = new PhoneWriter((bytes, done) => {
      wire.push(bytes)
      done()
    })
    const done = vi.fn()
    writer.send(JSON.stringify({ id: '1', result: '🌊'.repeat(PART * 2) }), done)
    expect(wire).toHaveLength(4)
    writer.send('{"id":"2","result":true}')
    writer.send('{"channel":"thread.event","sequence":1,"data":{}}')
    expect(wire[4]?.toString()).toContain('"id":"2"')
    expect(wire[5]?.toString()).toContain('thread.event')
    expect(done).not.toHaveBeenCalled()
    writer.ack()
    expect(wire).toHaveLength(7)
    writer.cancel('1')
    expect(wire.at(-1)).toEqual(Buffer.from([254]))
    expect(done).toHaveBeenCalledOnce()
    for (let i = 0; i < 4; i++) writer.ack()
    expect(() => writer.ack()).toThrow('Unexpected receipt')
  })

  it('replays once across overlapping routes and while offline, excluding terminal watches', () => {
    const bus = new PushBus<PushSocket>()
    const replay = new PhoneReplay(
      new Set(['thread.event', 'terminal.output', 'projects.changed']),
      () => {},
    )
    function route(sequence: number) {
      const frames: string[] = []
      const socket = {
        OPEN: 1,
        readyState: 1,
        replay,
        terminate: vi.fn(),
        accepts: () => false,
        send: (frame: string) => {
          frames.push(frame)
        },
      }
      bus.add(socket)
      replay.attach(socket, replay.since(replay.token, sequence))
      return {
        frames,
        close: () => {
          bus.remove(socket)
          replay.remove(socket)
        },
      }
    }
    const a = route(0)
    bus.broadcastRecordedEvent('thread.event', 'a', '{}', 1)
    const b = route(0)
    bus.broadcast('projects.changed', {})
    expect(a.frames).toEqual(b.frames)
    expect(a.frames.map((f) => JSON.parse(f).sequence)).toEqual([1, 2])
    a.close()
    b.close()
    bus.broadcastRecordedEvent('thread.event', 'a', '{}', 2)
    const c = route(2)
    expect(c.frames).toHaveLength(1)
    expect(JSON.parse(c.frames[0]!).sequence).toBe(3)
    expect(replay.accepts('terminal.output')).toBe(false)
    expect(replay.since('another phone', 1)).toBeUndefined()
    expect(replay.since(replay.token, 4)).toBeUndefined()
    c.close()
    for (let i = 0; i < 513; i++) bus.broadcast('projects.changed', {})
    expect(replay.since(replay.token, 3)).toBeUndefined()
    expect(replay.since(replay.token, 4)).toHaveLength(512)
    replay.terminate()
  })

  it('sends a short validation only when the current snapshot still matches', () => {
    const frame = JSON.stringify({ id: 'a', result: { name: 'x'.repeat(4096) } })
    const first = phoneSnapshot('a', 'projects.list', { known: '' }, frame)
    const known = JSON.parse(first).tag
    expect(typeof known).toBe('string')
    expect(phoneSnapshot('a', 'projects.list', {}, frame)).toBe(frame)
    expect(phoneSnapshot('a', 'thread.sendTurn', { known }, frame)).toBe(frame)
    expect(
      JSON.parse(phoneSnapshot('b', 'projects.list', { known }, frame.replace('"a"', '"b"'))),
    ).toEqual({ id: 'b', unchanged: known })
    expect(
      JSON.parse(phoneSnapshot('a', 'projects.list', { known }, frame.replace('xx', 'yy'))).result
        .name,
    ).toMatch(/^yy/)
  })
})

it('uses a fresh padded DEFLATE stream per approved success and chat push', async () => {
  const writes: Buffer[] = []
  const writer = new PhoneWriter(
    (data, done) => {
      writes.push(data)
      done()
    },
    32,
    true,
  )
  const channel = JSON.stringify({ channel: 'thread.event', sequence: 1, data: '🌡️'.repeat(800) })
  const frame = JSON.stringify({ id: '1', result: 'cloudy'.repeat(2000) })
  for (const [text, method] of [
    [frame, 'thread.history'],
    [frame, 'projects.list'],
    [channel, undefined],
  ] as const) {
    await new Promise<void>((resolve) => writer.send(text, () => resolve(), method))
    const wire = writes.pop()!
    expect(wire[1]).toBe(5)
    expect((wire.length - 2) % 256).toBe(0)
    expect(wire.readUInt32BE(2)).toBe(Buffer.byteLength(text))
    expect(inflateRawSync(wire.subarray(10, 10 + wire.readUInt32BE(6))).toString()).toBe(text)
    writer.ack()
  }
  for (const method of [
    'accounts.list',
    'connections.list',
    'terminal.list',
    'auth.status',
    'mcp.list',
    'phone.status',
    'new.method',
  ]) {
    writer.send(frame, undefined, method)
    expect(writes.splice(0).every((wire) => wire[1]! < 4)).toBe(true)
  }
  writer.send(channel.replace('thread.event', 'terminal.output'))
  expect(writes[0]![1]).toBeLessThan(4)
})

it('only accepts small read batches and validates the whole group before dispatch', () => {
  const read = { id: '1', method: 'projects.list', params: {} }
  expect(unpackReads(JSON.stringify([read]))).toEqual([JSON.stringify(read)])
  expect(() =>
    unpackReads(JSON.stringify([read, { ...read, method: 'thread.sendTurn' }])),
  ).toThrow()
  expect(() => unpackReads(JSON.stringify(Array(9).fill(read)))).toThrow()
  expect(() => unpackReads('[' + ' '.repeat(9100) + ']')).toThrow()
})

it('applies live field restrictions before storing an offline replay', () => {
  const replay = new PhoneReplay(
    new Set(['mcp.changed']),
    () => {},
    (_, data) =>
      typeof data === 'object' &&
      data !== null &&
      Object.keys(data).every((key) => key === 'provider'),
  )
  const bus = new PushBus<PushSocket>()
  const link = { OPEN: 1, readyState: 1, replay, terminate: vi.fn(), send: vi.fn() }
  bus.add(link)
  bus.remove(link)
  bus.broadcast('mcp.changed', { provider: 'codex', projectPath: 'private' })
  expect(replay.since(replay.token, 0)).toEqual([])
  replay.terminate()
})

it('discards pending pushes and replies before the final leave receipt', () => {
  const wire: Buffer[] = []
  const writer = new PhoneWriter((bytes, done) => {
    wire.push(bytes)
    done()
  }, 1)
  writer.send(JSON.stringify({ id: 'bulk', result: 'a'.repeat(2 * PART) }))
  writer.send(JSON.stringify({ channel: 'thread.event', data: 'b'.repeat(2 * PART) }))
  writer.discard()
  writer.send('{"id":"leave","result":{"removed":true}}')
  writer.ack()
  expect(wire).toHaveLength(2)
  expect(wire.at(-1)?.toString()).toContain('removed')
})
