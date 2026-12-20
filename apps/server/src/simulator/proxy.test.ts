import { EventEmitter, once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Writable } from 'node:stream'
import { SIMULATOR_HUB_ROUTE_PREFIX } from '@harness/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { createSimulatorHubProxy } from './proxy.js'
import type { SimulatorService } from './service.js'

afterEach(() => vi.unstubAllGlobals())

const frame = Buffer.from('--frame\r\nContent-Length: 1\r\n\r\nx\r\n')

function openStream(type: string, finish: boolean) {
  const cancel = vi.fn()
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(frame)
      if (finish) controller.close()
    },
    cancel,
  })
  let signal!: AbortSignal
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    signal = init.signal!
    return Promise.resolve(new Response(upstream, { headers: { 'content-type': type } }))
  })
  const req = Object.assign(new EventEmitter(), {
    complete: true,
    url: SIMULATOR_HUB_ROUTE_PREFIX + '/api/devices?ticket=test',
    headers: {},
  })
  const bytes: Buffer[] = []
  const res = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        bytes.push(Buffer.from(chunk))
        this.emit('frame')
        done()
      },
    }),
    { setHeader: vi.fn(), writeHead: vi.fn(), headersSent: true },
  )
  const proxy = createSimulatorHubProxy({
    allowedOrigin: () => true,
    simulator: {
      verifyHubTicket: () => true,
      currentHost: () => ({ origin: 'http://example.invalid' }),
    } as unknown as SimulatorService,
  })
  const firstFrame = once(res, 'frame')
  const handled = proxy.handleHttp(req as IncomingMessage, res as unknown as ServerResponse)
  return { req, res, cancel, bytes, firstFrame, handled, signal }
}

it.each(['application/octet-stream', 'multipart/x-mixed-replace'])(
  'releases each disconnected %s source',
  async (type) => {
    let cancelled = 0
    let aborted = 0
    for (let i = 0; i < 50; i++) {
      const stream = openStream(type, false)
      await stream.firstFrame
      const closed = once(stream.res, 'close')
      stream.res.destroy()
      await closed
      await stream.handled
      cancelled += stream.cancel.mock.calls.length
      aborted += Number(stream.signal.aborted)
      expect(stream.req.listenerCount('close')).toBe(0)
    }
    expect({ cancelled, aborted }).toEqual({ cancelled: 50, aborted: 50 })
  },
)

it.each(['application/octet-stream', 'multipart/x-mixed-replace'])(
  'finishes a complete %s response with the original bytes',
  async (type) => {
    const stream = openStream(type, true)
    const finished = once(stream.res, 'finish')
    stream.req.emit('close')
    await finished
    expect(await stream.handled).toBe(true)
    expect(Buffer.concat(stream.bytes)).toEqual(frame)
    expect(stream.cancel).not.toHaveBeenCalled()
    expect(stream.signal.aborted).toBe(false)
  },
)
