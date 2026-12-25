import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireDataLease } from './data-lease.js'
import { FleetLedger } from './fleet-ledger.js'

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  startServer: vi.fn(),
  signedOut: vi.fn(),
}))
vi.mock('./server.js', () => ({ startServer: mocks.startServer }))
vi.mock('./signed-out-start.js', () => ({ enterSignedOutStart: mocks.signedOut }))
const { runDeviceDaemon } = await import('./device-daemon.js')

const HOST = ['host', '--accept-work']
const LEVELS = ['debug', 'error', 'info', 'log', 'warn'] as const
const consoleMethods = LEVELS.map((level) => console[level])
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
let root: string
let signals: Map<string, () => void>
let printed: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'harness-device-daemon-'))
  vi.stubEnv('HARNESS_DATA_DIR', root)
  signals = new Map()
  printed = ''
  vi.spyOn(process, 'on').mockImplementation(((name: string, listener: () => void) => {
    signals.set(name, listener)
    return process
  }) as typeof process.on)
  vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'on').mockReturnValue(stream)
    vi.spyOn(stream, 'write').mockImplementation((text) => {
      printed += String(text)
      return true
    })
  }
  mocks.close.mockReset().mockResolvedValue(undefined)
  mocks.signedOut.mockReset()
  mocks.startServer.mockReset().mockImplementation(() => ({
    close: mocks.close,
    devicesReady: Promise.resolve(true),
  }))
})

afterEach(() => {
  LEVELS.forEach((level, index) => (console[level] = consoleMethods[index]!))
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const laptop = { id: 'laptop', name: 'Private laptop', direction: 'incoming' }

function setUp({
  enabled = true,
  peers = [laptop],
  shares = [{ peerId: 'laptop', autoApprove: true }],
}: {
  enabled?: boolean
  peers?: object[]
  shares?: object[]
} = {}) {
  writeFileSync(path.join(root, 'tastecode.db'), '')
  const ledger = new FleetLedger(path.join(root, 'fleet.sqlite'))
  ledger.write('links', JSON.stringify({ enabled, address: '127.0.0.1', port: 4319, peers }))
  ledger.write('shares', JSON.stringify(shares))
  ledger.db.close()
}

describe('harness devices host', () => {
  it('starts nothing without an explicit opt-in', async () => {
    setUp()
    await expect(runDeviceDaemon(['host'])).rejects.toThrow('--accept-work')
    await expect(runDeviceDaemon(['host', '--accept-work', '--port'])).rejects.toThrow('--port')
    await expect(runDeviceDaemon(['pair'])).rejects.toThrow('Unknown devices command')
    await runDeviceDaemon([])
    await runDeviceDaemon([...HOST, '--help'])
    expect(printed).toContain('harness devices host --accept-work')
    expect(mocks.startServer).not.toHaveBeenCalled()
  })

  it('starts one loopback device worker with a new private token', async () => {
    setUp()
    await runDeviceDaemon(HOST)
    await runDeviceDaemon(HOST)
    const [first, second] = mocks.startServer.mock.calls.map(([options]) => options)
    expect(first).toEqual({
      port: 0,
      host: '127.0.0.1',
      rendererOrigin: 'file://',
      deviceWorker: true,
      instanceToken: expect.stringMatching(/^[\w-]{43}$/),
    })
    expect(second.instanceToken).not.toBe(first.instanceToken)
    expect(printed).toContain('is hosting for your linked devices')
    expect(printed).not.toContain(first.instanceToken)
    expect(JSON.stringify(process.env)).not.toContain(first.instanceToken)
  })

  it('keeps tokens, other listeners and the server log out of the process', async () => {
    setUp()
    const names = [
      'ELECTRON_RUN_AS_NODE',
      'HARNESS_ACCESS_TOKEN',
      'HARNESS_FLEET_WINDOW_TOKEN',
      'HARNESS_HOST',
      'HARNESS_INSTANCE_TOKEN',
      'HARNESS_PHONE_ACCESS',
      'HARNESS_PORT',
      'HARNESS_RENDERER_ORIGIN',
      'TASTECODE_FEEDBACK_KEY',
    ]
    for (const name of names) vi.stubEnv(name, '1')
    vi.stubEnv('HARNESS_EDITION', 'release')
    let left: string[] = []
    mocks.startServer.mockImplementation(() => {
      left = [...names, 'HARNESS_EDITION'].filter((name) => name in process.env)
      console.log('[agent] /Users/someone/private')
      console.error('[server] /Users/someone/private')
      return { close: mocks.close, devicesReady: Promise.resolve(true) }
    })
    await runDeviceDaemon(HOST)
    expect(left).toEqual([])
    expect(process.env['HARNESS_DATA_DIR']).toBe(root)
    expect(mocks.signedOut).toHaveBeenCalledWith(root, process.env, expect.any(Function))
    expect(printed).not.toContain('private')
  })

  it('leaves the data lease to the server, and refuses a folder in use', async () => {
    setUp()
    const database = path.join(root, 'tastecode.db')
    mocks.startServer.mockImplementation(() => {
      acquireDataLease(database)()
      return { close: mocks.close, devicesReady: Promise.resolve(true) }
    })
    await runDeviceDaemon(HOST)
    expect(mocks.startServer).toHaveBeenCalledOnce()

    const release = acquireDataLease(database)
    try {
      await expect(runDeviceDaemon(HOST)).rejects.toThrow(/^Close /)
    } finally {
      release()
    }
    expect(mocks.startServer).toHaveBeenCalledOnce()
  })

  it('creates nothing in a folder that was never set up', async () => {
    await expect(runDeviceDaemon(HOST)).rejects.toThrow('has no devices yet')
    expect(readdirSync(root)).toEqual([])
    vi.stubEnv('HARNESS_DATA_DIR', path.join(root, 'missing'))
    await expect(runDeviceDaemon(HOST)).rejects.toThrow('has no devices yet')
    expect(existsSync(path.join(root, 'missing'))).toBe(false)
  })

  it.each([
    ['hosting is off', { enabled: false }, 'Hosting is off'],
    ['no device may ask', { peers: [{ ...laptop, direction: 'outgoing' }] }, 'No device is linked'],
    ['nothing is shared', { shares: [] }, 'Nothing shared'],
    [
      'every action waits for an OK',
      { shares: [{ peerId: 'laptop', autoApprove: false }] },
      'Nothing shared',
    ],
    ['another device has the action', { shares: [{ peerId: 'x', autoApprove: true }] }, 'Nothing'],
    ['the settings are damaged', { peers: [{}] }, 'could not be read'],
  ])('refuses when %s', async (_case, setup, message) => {
    setUp(setup)
    await expect(runDeviceDaemon(HOST)).rejects.toThrow(message)
    expect(mocks.startServer).not.toHaveBeenCalled()
    acquireDataLease(path.join(root, 'tastecode.db'))()
  })

  it('counts the actions that need an OK without naming them', async () => {
    setUp({
      shares: [
        { peerId: 'laptop', autoApprove: true, name: 'Secret project' },
        { peerId: 'laptop', autoApprove: false, name: 'Secret project' },
      ],
    })
    await runDeviceDaemon(HOST)
    expect(printed).toContain('1 shared action needs your OK')
    expect(printed).not.toMatch(/Secret|laptop/)
  })

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'])('closes the server once on %s', async (signal) => {
    setUp()
    let finish!: () => void
    mocks.close.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
    await runDeviceDaemon(HOST)
    signals.get(signal)!()
    signals.get('SIGINT')!()
    signals.get('SIGTERM')!()
    await settle()
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(process.exit).not.toHaveBeenCalled()
    finish()
    await settle()
    expect(vi.mocked(process.exit).mock.calls).toEqual([[0]])
  })

  it('stops cleanly while the listener is still coming back', async () => {
    setUp()
    let answer!: (ready: boolean) => void
    mocks.startServer.mockReturnValue({
      close: mocks.close,
      devicesReady: new Promise<boolean>((resolve) => (answer = resolve)),
    })
    const running = runDeviceDaemon(HOST)
    await vi.waitFor(() => expect(signals.has('SIGTERM')).toBe(true))
    signals.get('SIGTERM')!()
    await settle()
    answer(false)
    await running
    expect(vi.mocked(process.exit).mock.calls).toEqual([[0]])
    expect(printed).toBe('')
  })

  it.each([
    ['did not come back', () => Promise.resolve(false)],
    ['failed', () => Promise.reject(new Error('/Users/someone/private'))],
    ['was never reported', () => undefined],
  ])('does not claim to host when the listener %s', async (_case, devicesReady) => {
    setUp()
    mocks.startServer.mockReturnValue({ close: mocks.close, devicesReady: devicesReady() })
    await runDeviceDaemon(HOST)
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(vi.mocked(process.exit).mock.calls).toEqual([[1]])
    expect(printed).toContain('could not start hosting')
    expect(printed).not.toMatch(/is hosting|private/)
  })

  it('reports a failed start and a failed close without their details', async () => {
    setUp()
    const failure = Object.assign(new Error('EACCES: /Users/someone/private'), { code: 'EACCES' })
    mocks.startServer.mockImplementationOnce(() => {
      throw failure
    })
    await expect(runDeviceDaemon(HOST)).rejects.toThrow(/^Hosting could not start \(EACCES\)\.$/)

    mocks.close.mockRejectedValue(failure)
    await runDeviceDaemon(HOST)
    signals.get('SIGTERM')!()
    await settle()
    expect(vi.mocked(process.exit).mock.calls).toEqual([[1]])
    expect(printed).toContain('did not end cleanly')
    expect(printed).not.toContain('private')
  })
})

describe('harness command line', () => {
  const run = vi.fn()
  const headless = vi.fn()
  const { argv } = process
  afterEach(() => {
    process.argv = argv
    vi.doUnmock('./device-daemon.js')
    vi.doUnmock('./headless-cli.js')
  })

  it.each([
    [['devices', ...HOST], [[HOST]], []],
    [['serve'], [], [[['serve']]]],
    [[], [], [[[]]]],
  ])('sends %j to its command', async (args, daemonCalls, headlessCalls) => {
    vi.resetModules()
    run.mockReset().mockResolvedValue(undefined)
    headless.mockReset().mockResolvedValue(undefined)
    vi.doMock('./device-daemon.js', () => ({ runDeviceDaemon: run }))
    vi.doMock('./headless-cli.js', () => ({ runHeadlessCli: headless }))
    process.argv = ['node', 'cli.js', ...args]
    await import('./cli.js')
    await vi.waitFor(() => expect(run.mock.calls.length + headless.mock.calls.length).toBe(1))
    expect(run.mock.calls).toEqual(daemonCalls)
    expect(headless.mock.calls).toEqual(headlessCalls)
  })
})
