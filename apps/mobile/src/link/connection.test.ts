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
  AppState: {
    currentState: 'active',
    addEventListener: (_: string, listener: (state: never) => void) => {
      native.listeners.set('appState', listener)
      return { remove: () => native.listeners.delete('appState') }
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
    send: (frame: string) => {
      native.frames.push(JSON.parse(frame) as { id: string; method: string })
      return true
    },
    close: () => undefined,
    writePairing: () => undefined,
  },
}))

const { Connection, IndeterminateError, PICTURE_TIMEOUT_MS } = await import('./connection')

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
})

describe('a link that is sending pictures', () => {
  const picture = { mimeType: 'image/jpeg', data: '' } as const
  const send = (connection: InstanceType<typeof Connection>) =>
    connection.request('attachments.saveImage', picture, PICTURE_TIMEOUT_MS)

  /** The computer answers whatever waits for it. */
  function answer(): void {
    const frames = native.frames.splice(0).map(({ id }) => JSON.stringify({ id, result: {} }))
    native.emit('onLinkFrames', { attempt: native.attempts.length, frames })
  }

  /** The person looks at another app, or only at the Control Center, and comes back. */
  function glanceAway(): void {
    native.emit('appState', 'inactive')
    native.emit('appState', 'active')
  }

  it('is left alone for the time a picture may take, however quiet it was before', async () => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    await vi.advanceTimersByTimeAsync(19_000)
    const failed = expect(send(connection)).rejects.toBeInstanceOf(IndeterminateError)
    await vi.advanceTimersByTimeAsync(119_000)
    expect(native.attempts).toHaveLength(1)
    // Past the picture's own time the link is checked like any quiet one.
    await vi.advanceTimersByTimeAsync(10_000)
    await failed
    expect(native.attempts).toHaveLength(2)
    connection.stop()
  })

  it('is replaced after one picture when it is dead, however many follow', async () => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    const outcomes: string[] = []
    const all = (async () => {
      for (let count = 0; count < 4; count += 1) {
        await send(connection).catch((error: Error) => outcomes.push(error.message))
      }
    })()
    await vi.advanceTimersByTimeAsync(PICTURE_TIMEOUT_MS + 9_000)
    expect(native.attempts).toHaveLength(2)
    // The second went down with the dead link; the others wait for the new one.
    expect(outcomes).toEqual([
      expect.stringContaining('did not answer'),
      expect.stringContaining('dropped'),
    ])
    native.frames = []
    open()
    answer()
    await vi.advanceTimersByTimeAsync(0)
    answer()
    await all
    expect(outcomes).toHaveLength(2)
    connection.stop()
  })

  it('stays when the person comes back to the app meanwhile', async () => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    const sending = send(connection)
    await vi.advanceTimersByTimeAsync(30_000)
    glanceAway()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(native.attempts).toHaveLength(1)
    answer()
    await sending

    // Without a picture on its way it is checked at once, and a dead one is replaced.
    glanceAway()
    await vi.advanceTimersByTimeAsync(9_000)
    expect(native.attempts).toHaveLength(2)
    connection.stop()
  })
})
