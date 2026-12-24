import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinkStatus } from './connection'

const native = vi.hoisted(() => ({
  listeners: new Map<string, (event: never) => void>(),
  attempts: [] as number[],
  send: vi.fn((_frame: string) => true),
  writePairing: vi.fn((_json: string) => undefined),
  emit(name: string, event: unknown): void {
    native.listeners.get(name)?.(event as never)
  },
}))

vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (name: string, listener: (event: never) => void) => {
      native.listeners.set(name, listener)
      return { remove: () => native.listeners.delete(name) }
    },
  },
}))
vi.mock('expo-device', () => ({ deviceName: 'Test Phone', modelName: 'iPhone' }))
vi.mock('../../modules/tastecode-link', () => ({
  TasteLink: {
    addListener: (name: string, listener: (event: never) => void) => {
      native.listeners.set(name, listener)
      return { remove: () => native.listeners.delete(name) }
    },
    connect: () => {
      native.attempts.push(Date.now())
      return native.attempts.length
    },
    send: native.send,
    close: () => undefined,
    writePairing: native.writePairing,
  },
}))

const { Connection } = await import('./connection')

const pairing = { name: 'Mac', key: 'k', port: 4317, hosts: ['192.168.1.2'] }

/** The computer is up but nothing listens on the port: every attempt is refused at once. */
function refuse(): void {
  native.emit('onLinkState', {
    attempt: native.attempts.length,
    state: 'failed',
    error: 'The computer is not accepting phone links.',
    code: 'refused',
  })
}

function watch(connection: InstanceType<typeof Connection>): LinkStatus['phase'][] {
  const phases: LinkStatus['phase'][] = []
  connection.status.subscribe(() => phases.push(connection.status.get().phase))
  return phases
}

let answered = 0

/** Refuses every attempt so far, and every one that starts within the given time. */
async function refuseFor(ms: number, step = 50): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    while (answered < native.attempts.length) {
      answered += 1
      refuse()
    }
    await vi.advanceTimersByTimeAsync(step)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  native.attempts = []
  native.send.mockClear()
  native.writePairing.mockClear()
  answered = 0
})

function open(attempt = native.attempts.length): void {
  native.emit('onLinkState', {
    attempt,
    state: 'open',
    host: '192.168.1.2',
    deviceId: 'd',
    serverName: 'Mac',
  })
}

function answer(id: string, attempt = native.attempts.length): void {
  native.emit('onLinkFrames', { attempt, frames: [JSON.stringify({ id, result: {} })] })
}

describe('changing networks and sessions', () => {
  it('probes once on a path change and keeps a healthy connection', async () => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    native.emit('onPathChange', { satisfied: true, wifi: true, expensive: false })
    native.emit('onPathChange', { satisfied: true, wifi: false, expensive: true })
    native.emit('onPathChange', { satisfied: true, wifi: true, expensive: false })
    expect(native.send).toHaveBeenCalledTimes(1)
    const probe = JSON.parse(native.send.mock.calls[0]![0])
    expect(probe.method).toBe('system.info')
    answer(probe.id)
    await vi.advanceTimersByTimeAsync(5000)
    expect(native.attempts).toHaveLength(1)
    expect(connection.status.get().phase).toBe('open')
    connection.stop()
  })

  it('recovers a stale socket after wake without resending a request that may have run', async () => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    const sent = connection.request('thread.pin', { threadId: 'chat', pinned: true })
    const uncertain = expect(sent).rejects.toThrow(/may still have done it/)
    native.emit('change', 'background')
    native.emit('change', 'active')
    await vi.advanceTimersByTimeAsync(4000)
    await uncertain
    expect(native.attempts).toHaveLength(2)
    const queued = connection.request('system.info', {})
    open(1)
    expect(connection.status.get().phase).toBe('connecting')
    open(2)
    expect(native.send.mock.calls.map(([frame]) => JSON.parse(frame).method)).toEqual([
      'thread.pin',
      'system.info',
      'system.info',
    ])
    const id = JSON.parse(native.send.mock.calls.at(-1)![0]).id
    native.emit('onLinkFrames', { attempt: 1, frames: [JSON.stringify({ id, result: 'stale' })] })
    answer(id)
    await expect(queued).resolves.toEqual({})
    connection.stop()
  })

  it('pauses reconnection in the background and resumes once on return', async () => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    native.emit('change', 'background')
    native.emit('onLinkState', { attempt: 1, state: 'closed', code: 'network', error: 'Offline' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(native.attempts).toHaveLength(1)
    native.emit('change', 'active')
    expect(native.attempts).toHaveLength(2)
    connection.stop()
  })

  it('never sends a queued action to another computer', async () => {
    const connection = new Connection()
    connection.start(pairing)
    const queued = connection.request('thread.pin', { threadId: 'old', pinned: true })
    connection.start({ ...pairing, key: 'other' })
    await expect(queued).rejects.toThrow(/Disconnected/)
    open()
    expect(native.send).not.toHaveBeenCalled()
    connection.stop()
  })

  it('rejects queued and new requests after revocation, including after a network change', async () => {
    const connection = new Connection()
    connection.start(pairing)
    const queued = connection.request('system.info', {})
    native.emit('onLinkState', {
      attempt: 1,
      state: 'failed',
      error: 'Revoked',
      code: 'not_paired',
    })
    await expect(queued).rejects.toThrow('Revoked')
    await expect(connection.request('system.info', {})).rejects.toThrow('Revoked')
    native.emit('onPathChange', { satisfied: true, wifi: true, expensive: false })
    native.emit('onPathChange', { satisfied: true, wifi: false, expensive: true })
    open(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(connection.status.get()).toMatchObject({ phase: 'refused', code: 'not_paired' })
    expect(native.attempts).toHaveLength(1)
    expect(native.send).not.toHaveBeenCalled()
    connection.stop()
  })

  it('only persists the confirmed computer and never its one-time code', () => {
    const connection = new Connection()
    connection.start({ ...pairing, secret: 'one-use' })
    expect(native.writePairing).not.toHaveBeenCalled()
    open()
    expect(native.writePairing).toHaveBeenCalledTimes(1)
    const saved = JSON.parse(native.writePairing.mock.calls[0]![0])
    expect(saved).toMatchObject({ deviceId: 'd', key: pairing.key, lastHost: pairing.hosts[0] })
    expect(saved).not.toHaveProperty('secret')
    connection.stop()
  })

  it('stops cleanly if the device cannot store the confirmed key', () => {
    const connection = new Connection()
    native.writePairing.mockImplementationOnce(() => {
      throw new Error('test failure')
    })
    connection.start({ ...pairing, secret: 'one-use' })
    open()
    expect(connection.status.get()).toMatchObject({ phase: 'refused', code: 'keychain' })
    expect(native.send).not.toHaveBeenCalled()
    connection.stop()
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the link while the computer refuses it', () => {
  it('keeps the failure on screen while it tries again in the background', async () => {
    const connection = new Connection()
    connection.start(pairing)
    const phases = watch(connection)
    await refuseFor(30_000)
    expect(native.attempts.length).toBeGreaterThan(3)
    expect(phases.filter((phase) => phase !== 'waiting')).toEqual([])
    expect(connection.status.get().phase).toBe('waiting')
    connection.stop()
  })

  it('backs off even when the phone reports the same network again and again', async () => {
    const connection = new Connection()
    connection.start(pairing)
    const network = { satisfied: true, wifi: true, expensive: false }
    native.emit('onPathChange', network)
    const reports = setInterval(() => native.emit('onPathChange', network), 1_000)
    await refuseFor(20_000)
    clearInterval(reports)
    // One second, then two, four, eight: not one attempt a second.
    expect(native.attempts.length).toBeLessThanOrEqual(6)
    connection.stop()
  })

  it('tries again at once on a new network', async () => {
    const connection = new Connection()
    connection.start(pairing)
    native.emit('onPathChange', { satisfied: true, wifi: true, expensive: false })
    await refuseFor(20_000)
    const before = native.attempts.length
    native.emit('onPathChange', { satisfied: true, wifi: false, expensive: true })
    expect(native.attempts.length).toBe(before + 1)
    connection.stop()
  })

  it('shows Try Again working for a moment, even when the refusal is instant', async () => {
    const connection = new Connection()
    connection.start(pairing)
    await refuseFor(2_000)
    connection.reconnectNow()
    expect(connection.status.get().phase).toBe('connecting')
    refuse()
    await vi.advanceTimersByTimeAsync(300)
    expect(connection.status.get().phase).toBe('connecting')
    await vi.advanceTimersByTimeAsync(400)
    expect(connection.status.get()).toMatchObject({
      phase: 'waiting',
      error: 'The computer is not accepting phone links.',
    })
    connection.stop()
  })
})

describe('a name chosen for the computer', () => {
  it('stays when the computer reports its own name, and goes with an empty one', () => {
    const connection = new Connection()
    const saved: Array<Record<string, unknown>> = []
    connection.onPairingChange((next) => saved.push(next))
    connection.start(pairing)
    connection.relabel('Desk')
    native.emit('onLinkState', {
      attempt: native.attempts.length,
      state: 'open',
      host: '192.168.1.2',
      deviceId: 'd',
      serverName: 'Mac Studio',
    })
    expect(saved.at(-1)).toMatchObject({ label: 'Desk', name: 'Mac Studio' })
    connection.relabel(undefined)
    expect(saved.at(-1)).not.toHaveProperty('label')
    connection.stop()
  })
})
