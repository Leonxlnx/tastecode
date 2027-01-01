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

  it('checks the link for a write that hears nothing, and for no other', async () => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    const heard = connection.request('thread.pin', { threadId: 'chat', pinned: true })
    answer(JSON.parse(native.send.mock.calls[0]![0]).id)
    await heard
    await vi.advanceTimersByTimeAsync(6_000)
    expect(native.send).toHaveBeenCalledTimes(1)

    const silent = connection.request('thread.pin', { threadId: 'chat', pinned: false })
    const uncertain = expect(silent).rejects.toThrow(/may still have done it/)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(JSON.parse(native.send.mock.calls.at(-1)![0]).method).toBe('system.info')
    await vi.advanceTimersByTimeAsync(4_500)
    await uncertain
    expect(native.attempts).toHaveLength(2)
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

  it.each([
    'thread.respondToApproval',
    'thread.respondToUserInput',
    'thread.restore',
    'future.write',
  ])('drops %s when native send fails', async (method) => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    native.send.mockReturnValueOnce(false)
    const result = connection.request(method as 'system.info', {})
    refuse()
    connection.reconnectNow()
    open()
    connection.stop()
    await expect(result).rejects.toThrow('Nothing was sent')
    expect(native.send).toHaveBeenCalledTimes(1)
  })

  it('never replays a write when the native bridge throws', async () => {
    const connection = new Connection()
    connection.start(pairing)
    open()
    native.send.mockImplementationOnce(() => {
      throw Error('closed')
    })
    await expect(connection.request('thread.pin', { threadId: 't', pinned: true })).rejects.toThrow(
      'Check your computer',
    )
    refuse()
    connection.reconnectNow()
    open()
    expect(native.send).toHaveBeenCalledTimes(1)
    connection.stop()
  })

  it('never sends a queued read to another computer', async () => {
    const connection = new Connection()
    connection.start(pairing)
    const queued = connection.request('thread.queue', { threadId: 'old' })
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

describe('negotiated link', () => {
  const ready = {
    state: 'open',
    host: '192.168.1.2',
    deviceId: 'd',
    serverName: 'Mac',
    rtt: 800,
    token: 'epoch',
    sequence: 0,
  }
  it('keeps a partial frame alive, learns addresses, and cancels abandoned reads', async () => {
    const c = new Connection()
    c.start(pairing)
    native.emit('onLinkState', { ...ready, attempt: 1, hosts: ['100.64.1.2'] })
    expect(c.pairing?.hosts).toEqual(['192.168.1.2', '100.64.1.2'])
    expect(c.lowData).toBe(true)
    native.emit('change', 'background')
    native.emit('change', 'active')
    await vi.advanceTimersByTimeAsync(8000)
    native.emit('onLinkFrames', { attempt: 1, frames: [] })
    await vi.advanceTimersByTimeAsync(5000)
    expect(native.attempts).toHaveLength(1)
    const controller = new AbortController()
    const result = c.request('projects.list', {}, 60000, controller.signal)
    controller.abort()
    await expect(result).rejects.toThrow('Read cancelled')
    c.stop()
  })

  it('keeps the original route until an account change is confirmed', async () => {
    const { TasteLink } = await import('../../modules/tastecode-link')
    const retire = vi.fn()
    Object.assign(TasteLink, { prepareRoute: () => 2, useRoute: () => true, retireRoute: retire })
    const c = new Connection()
    vi.doMock('../state/app', () => ({ connection: c }))
    try {
      const { write } = await import('../bridge/accounts')
      c.start(pairing)
      native.emit('onLinkState', { ...ready, attempt: 1 })
      const result = write('auth.signOut', { provider: 'codex' })
      native.emit('onPathChange', { satisfied: true, wifi: true, expensive: false })
      native.emit('onPathChange', { satisfied: true, wifi: false, expensive: true })
      native.emit('onLinkState', { ...ready, attempt: 2, resumed: true })
      expect(retire).not.toHaveBeenCalled()
      answer('1', 1)
      await expect(result).resolves.toEqual({})
      expect(retire).toHaveBeenCalledWith(1)
      expect(native.send).toHaveBeenCalledOnce()
    } finally {
      vi.doUnmock('../state/app')
      c.stop()
      for (const key of ['prepareRoute', 'useRoute', 'retireRoute'])
        Reflect.deleteProperty(TasteLink, key)
    }
  })

  it('comes back from Tailscale to the local network, and learns an address under way', async () => {
    const { TasteLink } = await import('../../modules/tastecode-link')
    const hostsOf = (call: unknown[]) => (call[0] as { hosts: string[] }).hosts
    let route = 1
    const prepare = vi.fn((_options: unknown) => ++route)
    const retire = vi.fn()
    Object.assign(TasteLink, { prepareRoute: prepare, useRoute: () => true, retireRoute: retire })
    const c = new Connection()
    const local = { ...pairing, hosts: ['mac.local', '192.168.1.2'] }
    const wifi = { satisfied: true, wifi: true, expensive: false }
    try {
      c.start(local)
      native.emit('onPathChange', wifi)
      native.emit('onLinkState', { ...ready, attempt: 1, hosts: local.hosts })
      // Tailscale was switched on at the computer while the link was open.
      await vi.advanceTimersByTimeAsync(20_000)
      const probe = JSON.parse(native.send.mock.calls.at(-1)![0])
      expect(probe.method).toBe('system.info')
      native.emit('onLinkFrames', {
        attempt: 1,
        frames: [
          JSON.stringify({ id: probe.id, result: { hosts: [...local.hosts, '100.64.1.2'] } }),
        ],
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(c.pairing?.hosts).toContain('100.64.1.2')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(prepare).not.toHaveBeenCalled()

      // The local way is gone: the link runs over Tailscale.
      c.reconnectNow()
      native.emit('onLinkState', {
        ...ready,
        attempt: native.attempts.length,
        host: '100.64.1.2',
        hosts: c.pairing!.hosts,
      })
      expect(c.status.get()).toMatchObject({ phase: 'open', path: 'Tailscale' })
      const overTailscale = native.attempts.length
      route = overTailscale
      native.send.mockImplementation((frame) => {
        queueMicrotask(() => answer(JSON.parse(frame).id, overTailscale))
        return true
      })
      // It tries the local addresses alone, now and again, while the link goes on.
      await vi.advanceTimersByTimeAsync(1_500)
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(hostsOf(prepare.mock.calls[0]!)).toEqual(['192.168.1.2', 'mac.local'])
      native.emit('onLinkState', { attempt: route, state: 'failed', error: 'No', code: 'timeout' })
      expect(c.status.get()).toMatchObject({ phase: 'open', path: 'Tailscale' })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(prepare).toHaveBeenCalledTimes(2)
      native.emit('onLinkState', { ...ready, attempt: route, hosts: c.pairing!.hosts })
      expect(c.status.get()).toMatchObject({ phase: 'open', path: 'Wi-Fi', host: '192.168.1.2' })
      expect(retire).toHaveBeenCalledWith(overTailscale)
      // Back on the local network there is nothing better to look for.
      native.send.mockImplementation((frame) => {
        queueMicrotask(() => answer(JSON.parse(frame).id, route))
        return true
      })
      await vi.advanceTimersByTimeAsync(120_000)
      expect(prepare).toHaveBeenCalledTimes(2)
    } finally {
      native.send.mockImplementation(() => true)
      c.stop()
      for (const key of ['prepareRoute', 'useRoute', 'retireRoute'])
        Reflect.deleteProperty(TasteLink, key)
    }
  })

  it('drains a write on the old route and filters replayed pushes without going offline', async () => {
    const { TasteLink } = await import('../../modules/tastecode-link')
    const retire = vi.fn()
    const prepare = vi.fn(() => 2)
    Object.assign(TasteLink, { prepareRoute: prepare, useRoute: () => true, retireRoute: retire })
    const c = new Connection()
    try {
      c.start(pairing)
      native.emit('onLinkState', { ...ready, attempt: 1 })
      const phases = watch(c)
      const push = vi.fn()
      c.on('projects.changed', push)
      const frame = (sequence: number) =>
        JSON.stringify({ channel: 'projects.changed', sequence, data: {} })
      native.emit('onLinkFrames', { attempt: 1, frames: [frame(1)] })
      const pending = c.request('thread.pin', { threadId: 't', pinned: true })
      native.emit('onPathChange', { satisfied: true, wifi: true, expensive: false })
      native.emit('onPathChange', { satisfied: true, wifi: false, expensive: true })
      expect(prepare).toHaveBeenCalledWith(
        expect.objectContaining({ hello: expect.stringContaining('"sequence":1') }),
      )
      native.emit('onLinkFrames', { attempt: 1, frames: [frame(2)] })
      native.emit('onLinkState', { ...ready, attempt: 2, resumed: true, sequence: 1 })
      native.emit('onLinkFrames', { attempt: 2, frames: [frame(2), frame(3)] })
      expect(push).toHaveBeenCalledTimes(3)
      expect(retire).not.toHaveBeenCalled()
      answer('1', 1)
      await expect(pending).resolves.toEqual({})
      expect(retire).toHaveBeenCalledWith(1)
      expect(native.send).toHaveBeenCalledOnce()
      expect(phases).toEqual(['open'])
    } finally {
      c.stop()
      for (const key of ['prepareRoute', 'useRoute', 'retireRoute'])
        Reflect.deleteProperty(TasteLink, key)
    }
  })
})

it('resumes a warm chat without history and falls back to its event cursor on a new epoch', async () => {
  const { ThreadSession } = await import('../state/thread-session')
  const c = new Connection()
  const welcome = (attempt: number, token: string, resumed: boolean) => {
    native.emit('onLinkState', {
      state: 'open',
      attempt,
      token,
      resumed,
      sequence: 0,
      rtt: 320,
      host: '192.168.1.2',
      deviceId: 'd',
      serverName: 'Mac',
    })
  }
  c.start(pairing)
  welcome(1, 'a', false)
  const session = new ThreadSession('chat', c)
  const history = () =>
    native.send.mock.calls
      .map(([raw]) => JSON.parse(raw))
      .filter((x) => x.method === 'thread.history')
  expect(history()[0].params.page.turnLimit).toBe(2)
  native.emit('onLinkFrames', {
    attempt: 1,
    frames: [
      JSON.stringify({
        id: history()[0].id,
        result: { events: [], running: false, page: { snapshotSeq: 72, olderCursor: null } },
      }),
    ],
  })
  await session.load()
  c.reconnectNow()
  welcome(2, 'a', true)
  expect(history()).toHaveLength(1)
  c.reconnectNow()
  welcome(3, 'b', false)
  expect(history()[1].params).toEqual({ threadId: 'chat', afterSeq: 72 })
  session.dispose()
  c.stop()
})

it('opens the project list first and shares duplicate reads before releasing secondary data', async () => {
  const c = new Connection()
  c.start(pairing)
  native.emit('onLinkState', {
    state: 'open',
    attempt: 1,
    host: '192.168.1.2',
    deviceId: 'd',
    serverName: 'Lab',
    token: 'a',
    batch: true,
    deflate: true,
    rtt: 350,
  })
  const projects = c.request('projects.list', {})
  const again = c.request('projects.list', {})
  expect(again).toBe(projects)
  const provider = c.request('providers.list', {})
  const hidden = c.request('models.hidden', {})
  await vi.advanceTimersByTimeAsync(0)
  expect(native.send).toHaveBeenCalledOnce()
  expect(JSON.parse(native.send.mock.calls[0]![0]).method).toBe('projects.list')
  native.emit('onLinkFrames', {
    attempt: 1,
    frames: [JSON.stringify({ channel: 'server.welcome', data: {} })],
  })
  answer('1')
  await projects
  expect(c.request('projects.list', {})).toBe(projects)
  await vi.advanceTimersByTimeAsync(351)
  expect(
    JSON.parse(native.send.mock.calls[1]![0]).map((x: { method: string }) => x.method),
  ).toEqual(['providers.list', 'models.hidden'])
  answer('2')
  answer('3')
  await Promise.all([provider, hidden])
  c.stop()
})

it('keeps oversized messages and attachment lists off the wire', async () => {
  const connection = new Connection()
  connection.start(pairing)
  open()
  try {
    await expect(
      connection.request('thread.sendTurn', { threadId: 't', text: '🌊'.repeat(1024 * 1024) }),
    ).rejects.toThrow('smaller')
    await expect(
      connection.request('thread.sendTurn', {
        threadId: 't',
        text: 'hi',
        attachments: Array(33).fill('image'),
      }),
    ).rejects.toThrow('32')
    expect(connection.modelConnections).toBeUndefined()
    expect(native.send).not.toHaveBeenCalled()
  } finally {
    connection.stop()
  }
})
