import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinkStatus } from './connection'

const native = vi.hoisted(() => ({
  listeners: new Map<string, (event: never) => void>(),
  attempts: [] as number[],
  /** Frames the open link took; nothing answers them unless a test does. */
  frames: [] as Array<{ id: string; method: string }>,
  emit(name: string, event: unknown): void {
    native.listeners.get(name)?.(event as never)
  },
}))

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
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
    send: (frame: string) => {
      native.frames.push(JSON.parse(frame) as { id: string; method: string })
      return true
    },
    close: () => undefined,
    writePairing: () => undefined,
  },
}))

const { Connection, IndeterminateError } = await import('./connection')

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

/** The computer answers the newest attempt. */
function open(): void {
  native.emit('onLinkState', {
    attempt: native.attempts.length,
    state: 'open',
    host: '192.168.1.2',
    deviceId: 'd',
    serverName: 'Mac',
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  native.attempts = []
  native.frames = []
  answered = 0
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

describe('a link that is replaced', () => {
  it('fails what was sent over it at once when it died without a word', async () => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    await vi.advanceTimersByTimeAsync(35_000)
    const history = connection.request('thread.history', { threadId: 't' })
    const failed = expect(history).rejects.toBeInstanceOf(IndeterminateError)
    // The next health check goes unanswered, and a new link takes the dead one's place.
    await vi.advanceTimersByTimeAsync(14_000)
    expect(native.attempts).toHaveLength(2)
    await failed
    expect(connection.status.get().phase).toBe('connecting')
    connection.stop()
  })

  it('never hands one computer what was meant for another', async () => {
    const connection = new Connection()
    connection.start(pairing)
    const history = connection.request('thread.history', { threadId: 't' })
    const failed = expect(history).rejects.toThrow('Disconnected from the computer.')
    connection.start({ ...pairing, key: 'other' })
    await failed
    open()
    expect(native.frames).toEqual([])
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

  it('learns the addresses the computer has now and keeps the one that worked', () => {
    const connection = new Connection()
    const saved: Array<Record<string, unknown>> = []
    connection.onPairingChange((next) => saved.push(next))
    connection.start(pairing)
    const answer = { state: 'open', host: '192.168.1.2', deviceId: 'd', serverName: 'Mac' }
    const answers = (hosts?: string[]) =>
      native.emit('onLinkState', { attempt: native.attempts.length, ...answer, hosts })
    answers(['192.168.1.2', '100.64.0.7'])
    expect(saved.at(-1)?.['hosts']).toEqual(['192.168.1.2', '100.64.0.7'])
    answers(['100.64.0.7'])
    expect(saved.at(-1)?.['hosts']).toEqual(['192.168.1.2', '100.64.0.7'])
    // An older computer sends none, and an empty list says nothing.
    answers()
    answers([])
    expect(connection.pairing?.hosts).toEqual(['192.168.1.2', '100.64.0.7'])
    connection.stop()
  })

  it('stays on a link that is busy sending a picture', async () => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    const picture = connection.request(
      'attachments.saveImage',
      { mimeType: 'image/jpeg', data: '' },
      120_000,
    )
    const failed = expect(picture).rejects.toBeInstanceOf(IndeterminateError)
    await vi.advanceTimersByTimeAsync(110_000)
    expect(native.attempts).toHaveLength(1)
    // Past the picture's own time the link is checked like any quiet one.
    await vi.advanceTimersByTimeAsync(60_000)
    await failed
    expect(native.attempts.length).toBeGreaterThan(1)
    connection.stop()
  })
})
