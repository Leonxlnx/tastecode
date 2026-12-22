import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  nodeModeAtStart: undefined as unknown,
  options: undefined as { port?: number; rendererOrigin?: string } | undefined,
}))
vi.mock('./server.js', () => ({
  startServer: (options: { port?: number; rendererOrigin?: string }) => {
    mocks.options = options
    mocks.nodeModeAtStart = process.env['ELECTRON_RUN_AS_NODE']
    return { close: mocks.close }
  },
}))

const handlers = new Map<string, (...args: unknown[]) => void>()
const parentPort = new EventEmitter()
let originalParentPort: PropertyDescriptor | undefined

beforeEach(() => {
  vi.resetModules()
  mocks.close.mockReset().mockResolvedValue(undefined)
  handlers.clear()
  parentPort.removeAllListeners()
  originalParentPort = Object.getOwnPropertyDescriptor(process, 'parentPort')
  Object.defineProperty(process, 'parentPort', { configurable: true, value: parentPort })
  vi.spyOn(process, 'on').mockImplementation(((
    name: string,
    listener: (...args: unknown[]) => void,
  ) => {
    handlers.set(name, listener)
    return process
  }) as typeof process.on)
  vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (originalParentPort) Object.defineProperty(process, 'parentPort', originalParentPort)
  else Reflect.deleteProperty(process, 'parentPort')
})

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const message = { type: 'harness:shutdown' }

describe('server main shutdown', () => {
  it.each(['SIGINT', 'SIGTERM', 'node', 'utility', 'disconnect'])(
    'waits for recorded-delta flush and store close before exiting through %s',
    async (source) => {
      const events: string[] = []
      let finish!: () => void
      const closed = new Promise<void>((resolve) => {
        finish = resolve
      })
      mocks.close.mockImplementation(async () => {
        events.push('flush deltas')
        await closed
        events.push('close store')
      })
      vi.mocked(process.exit).mockImplementation(() => {
        events.push('exit')
        return undefined as never
      })
      await import('./main.js')
      if (source === 'utility') parentPort.emit('message', { data: message })
      else if (source === 'node') handlers.get('message')!(message)
      else handlers.get(source)!()
      await settle()
      expect(events).toEqual(['flush deltas'])
      expect(process.exit).not.toHaveBeenCalled()
      finish()
      await settle()
      expect(events).toEqual(['flush deltas', 'close store', 'exit'])
      expect(process.exit).toHaveBeenCalledWith(0)
    },
  )

  it('coalesces duplicate signals and both IPC channels into one shutdown', async () => {
    let finish!: () => void
    mocks.close.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    await import('./main.js')
    handlers.get('message')!(message)
    parentPort.emit('message', { data: message })
    handlers.get('SIGTERM')!()
    handlers.get('SIGINT')!()
    await settle()
    expect(mocks.close).toHaveBeenCalledOnce()
    finish()
    await settle()
    handlers.get('message')!(message)
    expect(process.exit).toHaveBeenCalledOnce()
    expect(mocks.close).toHaveBeenCalledOnce()
  })

  it('rejects malformed, extra-field and inherited-type shutdown requests', async () => {
    await import('./main.js')
    for (const invalid of [
      null,
      'harness:shutdown',
      [],
      {},
      { type: 'other' },
      { type: 'harness:shutdown', extra: true },
      Object.create(message),
    ]) {
      handlers.get('message')!(invalid)
      parentPort.emit('message', { data: invalid })
    }
    await settle()
    expect(mocks.close).not.toHaveBeenCalled()
    expect(process.exit).not.toHaveBeenCalled()
  })

  it('reports a close failure and exits nonzero without an unhandled rejection', async () => {
    const error = new Error('Store close failed')
    mocks.close.mockRejectedValue(error)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await import('./main.js')
    handlers.get('SIGTERM')!()
    await settle()
    expect(log).toHaveBeenCalledWith('[server] shutdown failed', error)
    expect(process.exit).toHaveBeenCalledWith(1)
  })
})

describe('server main startup', () => {
  it('drops the Node-mode switch of a legacy desktop launch before starting', async () => {
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')
    mocks.nodeModeAtStart = 'not started'
    await import('./main.js')
    expect(mocks.nodeModeAtStart).toBeUndefined()
    expect(process.env['ELECTRON_RUN_AS_NODE']).toBeUndefined()
  })

  it('leaves its own addresses to no agent or terminal it starts', async () => {
    // `pnpm dev --isolated` in a terminal of the app took the app's port from here.
    const addresses = {
      HARNESS_PORT: '4555',
      HARNESS_RENDERER_ORIGIN: 'http://127.0.0.1:5555',
      HARNESS_UI_PORT: '5555',
      VITE_HARNESS_SERVER_URL: 'ws://127.0.0.1:4555',
    }
    for (const [name, value] of Object.entries(addresses)) vi.stubEnv(name, value)
    await import('./main.js')
    expect(mocks.options).toMatchObject({
      port: 4555,
      rendererOrigin: 'http://127.0.0.1:5555',
    })
    for (const name of Object.keys(addresses)) expect(process.env[name]).toBeUndefined()
  })

  it('uses the default port, and the default origin, when none is named', async () => {
    vi.stubEnv('HARNESS_PORT', undefined)
    vi.stubEnv('HARNESS_RENDERER_ORIGIN', undefined)
    await import('./main.js')
    expect(mocks.options?.port).toBe(4311)
    expect(mocks.options).not.toHaveProperty('rendererOrigin')
  })
})
