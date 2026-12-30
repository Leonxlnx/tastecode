import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  whenListening: vi.fn<(callback: () => void) => void>(),
  doing: () => ({ work: ['reading usage'], asked: 'usage.report', chats: 2 }),
  nodeModeAtStart: undefined as unknown,
  token: undefined as unknown,
  afterCrash: undefined as unknown,
  tokenAtStart: undefined as unknown,
  answerFirst: vi.fn(),
}))
vi.mock('@harness/proc/priority', () => ({
  answerFirst: mocks.answerFirst,
}))
vi.mock('./server.js', () => ({
  DEFAULT_PORT: 4311,
  startServer: (options: { accessToken?: string; afterCrash?: boolean }) => {
    mocks.afterCrash = options.afterCrash
    mocks.nodeModeAtStart = process.env['ELECTRON_RUN_AS_NODE']
    mocks.token = options.accessToken
    mocks.tokenAtStart = process.env['HARNESS_ACCESS_TOKEN']
    return { close: mocks.close, whenListening: mocks.whenListening, doing: mocks.doing }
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
  vi.useRealTimers()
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

describe('server main, once it listens', () => {
  it('goes on after an error nobody handled and tells the desktop, but not while it starts', async () => {
    const posted = vi.fn()
    Object.assign(parentPort, { postMessage: posted })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await import('./main.js')
    expect(handlers.has('uncaughtException')).toBe(false)
    mocks.whenListening.mock.lastCall![0]()
    expect(posted).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'harness:pulse',
        work: 'reading usage',
        asked: 'usage.report',
        chats: 2,
      }),
    )
    handlers.get('uncaughtException')!(new Error('write EPIPE'))
    expect(process.exit).not.toHaveBeenCalled()
    expect(posted).toHaveBeenLastCalledWith({
      type: 'harness:survivedError',
      text: expect.stringContaining('write EPIPE'),
    })
  })

  it('saves and ends for a fresh start when such errors keep coming', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await import('./main.js')
    mocks.whenListening.mock.lastCall![0]()
    for (let n = 0; n < 20; n += 1) handlers.get('uncaughtException')!(new Error(`failure ${n}`))
    await settle()
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(process.exit).toHaveBeenCalledExactlyOnceWith(1)
  })
})

describe('server main startup', () => {
  it('runs ahead of the programs that keep the processor full', async () => {
    mocks.answerFirst.mockClear()
    await import('./main.js')
    expect(mocks.answerFirst).toHaveBeenCalledOnce()
  })

  it('drops the Node-mode switch of a legacy desktop launch before starting', async () => {
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')
    mocks.nodeModeAtStart = 'not started'
    await import('./main.js')
    expect(mocks.nodeModeAtStart).toBeUndefined()
    expect(process.env['ELECTRON_RUN_AS_NODE']).toBeUndefined()
  })

  it('keeps the access token out of what agents and terminals inherit', async () => {
    vi.stubEnv('HARNESS_ACCESS_TOKEN', 'socket-token')
    mocks.tokenAtStart = 'not started'
    await import('./main.js')
    expect(mocks.token).toBe('socket-token')
    expect(mocks.tokenAtStart).toBeUndefined()
  })

  it('goes on after a crash only when the desktop says there was one, and passes that to nobody', async () => {
    await import('./main.js')
    expect(mocks.afterCrash).toBe(false)
    vi.resetModules()
    vi.stubEnv('HARNESS_AFTER_CRASH', '1')
    await import('./main.js')
    expect(mocks.afterCrash).toBe(true)
    expect(process.env['HARNESS_AFTER_CRASH']).toBeUndefined()
  })
})
