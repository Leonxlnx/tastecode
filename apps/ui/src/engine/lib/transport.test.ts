// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import * as bridge from './server-bridge.js'
import {
  HEALTH_CHECK_TIMEOUT_MS,
  HEALTHY_TRAFFIC_MS,
  IndeterminateRequestError,
  parseIncomingFrame,
  parseResponseFrame,
  PROVEN_SILENCE_MS,
  REFUSED_SERVER_RETRY_MS,
  Transport,
  TRANSPORT_LIMITS,
  type MissingServer,
} from './transport.js'
import {
  parseChannelData,
  parseMethodResult,
  parseProjectsListResult,
} from './transport-validation.js'
import { parseProvidersListResult } from './transport-startup-validation.js'
import { RUN_GROUP_MAX_RUNS } from '@harness/contracts'
import { PRODUCT_NAME } from '@harness/contracts/product'

const RequestFrameSchema = z.object({ id: z.string() })

/**
 * The client half of the wire protocol had zero coverage — and its edges are
 * exactly where sessions used to hang at "starting" forever. These pin the
 * reconnect and failure behavior fixed in the overnight batch.
 */

class FakeSocket {
  static instances: FakeSocket[] = []
  static OPEN = 1
  static CONNECTING = 0
  readonly OPEN = 1
  readyState = 0
  bufferedAmount = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event?: { code?: number | undefined; reason?: string | undefined }) => void) | null =
    null
  /** The subprotocol the server selected. */
  protocol = ''

  constructor(
    public url: string,
    public protocols?: string | string[],
  ) {
    FakeSocket.instances.push(this)
  }

  send(payload: string): void {
    this.sent.push(payload)
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3
    this.onclose?.(code === undefined && reason === undefined ? undefined : { code, reason })
  }

  open(): void {
    this.readyState = 1
    this.onopen?.()
  }
}

beforeEach(() => {
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.useFakeTimers()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const userFrames = (socket: FakeSocket): string[] =>
  socket.sent.filter((frame) => !frame.includes('client.capabilities'))

/** What the server says first on every connection. */
const welcome = (socket: FakeSocket) => {
  socket.open()
  socket.onmessage?.({
    data: JSON.stringify({ channel: 'server.welcome', sequence: 1, data: {} }),
  })
}

/** Answers the first request of a method that the socket was given. */
const answer = (socket: FakeSocket, method: string, result: object) => {
  const { id } = RequestFrameSchema.parse(
    socket.sent.map((frame) => JSON.parse(frame)).find((frame) => frame.method === method),
  )
  socket.onmessage?.({ data: JSON.stringify({ id, result }) })
}

const completedThreadEvent = (turnId: string) => ({
  threadId: 'thread-1',
  event: {
    type: 'turn.completed' as const,
    turnId,
    status: 'completed' as const,
    error: null,
  },
})

describe('a window whose desktop started its server', () => {
  it("uses no server that does not answer with this window's protocol", async () => {
    const transport = new Transport('ws://127.0.0.1:4311', { ownServerToken: 'window-a' })
    const reasons: Array<MissingServer | undefined> = []
    transport.onMissingServer?.((reason) => reasons.push(reason))
    transport.connect()
    const pushes: unknown[] = []
    transport.on('projects.changed', (data) => pushes.push(data))
    const listing = transport.request('projects.list', {})
    const other = FakeSocket.instances.at(-1)!
    expect(other.protocols).toEqual(['tastecode', 'tastecode.window-a'])
    // Another TasteCode's server, which does not check windows, picks the first one.
    other.protocol = 'tastecode'
    other.open()
    // What that server sends must reach nothing: a push, and an answer to the first request id.
    other.onmessage?.({
      data: JSON.stringify({ channel: 'projects.changed', sequence: 1, data: { other: 'app' } }),
    })
    other.onmessage?.({
      data: JSON.stringify({ id: '1', result: { projects: [{ path: 'C:\\other-app' }] } }),
    })
    expect(other.sent).toEqual([])
    await vi.dynamicImportSettled()
    expect(pushes).toEqual([])
    expect(reasons).toEqual(['other-app'])
    expect(transport.state).toBe('connecting')

    // It looks for its own server again, slowly, and sends its request there.
    vi.advanceTimersByTime(REFUSED_SERVER_RETRY_MS - 1)
    expect(FakeSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    const own = FakeSocket.instances.at(-1)!
    expect(own).not.toBe(other)
    own.protocol = 'tastecode.window-a'
    own.open()
    expect(reasons).toEqual(['other-app', undefined])
    const [frame] = userFrames(own).map((sent) => RequestFrameSchema.parse(JSON.parse(sent)))
    own.onmessage?.({ data: JSON.stringify({ id: frame!.id, result: { projects: [] } }) })
    await expect(listing).resolves.toEqual({ projects: [] })
    expect(pushes).toEqual([])
    transport.close()
  })

  it('says its own server has gone, not another app, once that app has quit', () => {
    const transport = new Transport('ws://127.0.0.1:4311', { ownServerToken: 'window-a' })
    const reasons: Array<MissingServer | undefined> = []
    transport.onMissingServer?.((reason) => reasons.push(reason))
    transport.connect()
    const other = FakeSocket.instances.at(-1)!
    other.protocol = 'tastecode'
    other.open()
    expect(reasons).toEqual(['other-app'])

    // The other app has quit, and this window's server gave up while it held the port.
    vi.advanceTimersByTime(REFUSED_SERVER_RETRY_MS)
    FakeSocket.instances.at(-1)!.close()
    expect(reasons).toEqual(['other-app', 'gone'])
    // It keeps looking at the slow pace, not in the 100 ms cold-start loop.
    const tries = FakeSocket.instances.length
    vi.advanceTimersByTime(REFUSED_SERVER_RETRY_MS - 1)
    expect(FakeSocket.instances).toHaveLength(tries)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(tries + 1)

    const own = FakeSocket.instances.at(-1)!
    own.protocol = 'tastecode.window-a'
    own.open()
    expect(reasons).toEqual(['other-app', 'gone', undefined])
    transport.close()
  })
})

describe('Transport', () => {
  it('correlates concurrent requests that share a Side chat claim', async () => {
    const transport = new Transport('ws://test.invalid')
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()
    const start = () =>
      transport.request('sideChat.start', { parentThreadId: 'parent' }, 'side-view:first')
    const first = start()
    const second = start()
    const ids = userFrames(socket).map((frame) => RequestFrameSchema.parse(JSON.parse(frame)).id)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toMatch(/^side-view:first\/\d+$/)
    expect(ids[1]).not.toBe(ids[0])
    for (const id of ids.reverse())
      socket.onmessage?.({ data: JSON.stringify({ id, result: { threadId: 'child' } }) })
    await expect(Promise.all([first, second])).resolves.toEqual([
      { threadId: 'child' },
      { threadId: 'child' },
    ])
    transport.close()
  })

  it('reports idle only after all startup responses finish validation', async () => {
    const milestone = vi.spyOn(bridge, 'reportStartupMilestone')
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    const first = transport.request('projects.list', {})
    const second = transport.request('projects.list', {})
    const frames = userFrames(socket).map((frame) => RequestFrameSchema.parse(JSON.parse(frame)))
    expect(milestone).toHaveBeenCalledWith('requests-busy')
    socket.onmessage?.({ data: JSON.stringify({ id: frames[0]!.id, result: { projects: [] } }) })
    await first
    expect(milestone).not.toHaveBeenCalledWith('requests-idle')
    socket.onmessage?.({ data: JSON.stringify({ id: frames[1]!.id, result: { projects: [] } }) })
    await second
    expect(milestone).not.toHaveBeenCalledWith('requests-idle')
    const handshake = RequestFrameSchema.parse(JSON.parse(socket.sent[0]!))
    socket.onmessage?.({ data: JSON.stringify({ id: handshake.id, result: {} }) })
    await vi.waitFor(() => expect(milestone).toHaveBeenLastCalledWith('requests-idle'))
    const followup = transport.request('projects.list', {}).catch(() => undefined)
    expect(milestone).toHaveBeenLastCalledWith('requests-busy')
    transport.close()
    await followup
    expect(milestone).toHaveBeenLastCalledWith('requests-busy')
  })

  it('bounds disconnected requests and expires them without sending on reconnect', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const pending = Array.from({ length: TRANSPORT_LIMITS.requests }, () =>
      transport.request('projects.list', {}).catch((error: unknown) => error),
    )
    await expect(transport.request('projects.list', {})).rejects.toThrow('Too many requests')
    await vi.advanceTimersByTimeAsync(TRANSPORT_LIMITS.requestTimeoutMs)
    for (const error of await Promise.all(pending))
      expect(error).toMatchObject({ message: expect.stringContaining('before it could be sent') })
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    expect(userFrames(socket)).toHaveLength(0)
    transport.close()
  })

  const start = { provider: 'codex', workspacePath: '/repo' } as const
  const group = { projectPath: '/repo', prompt: 'Go' }
  const run = { groupId: 'group', threadId: 'thread' }
  const checkouts: Array<[string, number, (transport: Transport) => Promise<unknown>]> = [
    ['a private chat', 1, (to) => to.request('thread.start', { ...start, isolate: true })],
    ['a chat on a branch', 1, (to) => to.request('thread.start', { ...start, baseRef: 'next' })],
    [
      'a switch of branches',
      1,
      (to) => to.request('workspace.switchBranch', { path: '/repo', branch: 'next' }),
    ],
    [
      'a pull request checked out',
      1,
      (to) =>
        to.request('pullRequests.checkout', { path: '/repo', repository: 'owner/app', number: 7 }),
    ],
    ['a removal', 1, (to) => to.request('thread.discardWorktree', { threadId: 'thread' })],
    ['a removed run', 1, (to) => to.request('runGroups.removeCheckout', run)],
    [
      'a commit, with its hooks',
      1,
      (to) =>
        to.request('workspace.commit', {
          projectPath: '/repo',
          message: 'x',
          includeUntracked: true,
        }),
    ],
    [
      'three runs, made one after another',
      3,
      (to) => {
        const runs = Array.from({ length: 3 }, () => ({ provider: 'codex' }) as const)
        return to.request('runGroups.start', { ...group, runs })
      },
    ],
    [
      'a Keep, which removes every run',
      RUN_GROUP_MAX_RUNS,
      (to) => to.request('runGroups.keep', run),
    ],
  ]
  it.each(checkouts)(
    'waits for git to write or delete whole checkouts: %s',
    async (_name, count, request) => {
      const transport = new Transport('ws://127.0.0.1:4311')
      transport.connect()
      const socket = FakeSocket.instances.at(-1)!
      socket.open()
      // The server is there and answers everything else: only the checkouts take their time.
      const handshake = RequestFrameSchema.parse(JSON.parse(socket.sent[0]!))
      socket.onmessage?.({ data: JSON.stringify({ id: handshake.id, result: {} }) })
      const givenUp = vi.fn()
      void request(transport).catch(givenUp)

      // The server gives git ten minutes for each.
      await vi.advanceTimersByTimeAsync(count * 10 * 60_000)
      expect(givenUp).not.toHaveBeenCalled()
      // A chat's agent has its own time to start besides.
      await vi.advanceTimersByTimeAsync(count * TRANSPORT_LIMITS.checkoutTimeoutMs + 20 * 60_000)
      expect(givenUp).toHaveBeenCalledTimes(1)
      transport.close()
    },
  )

  it('waits longer for a push than the server lets one go on', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    const handshake = RequestFrameSchema.parse(JSON.parse(socket.sent[0]!))
    socket.onmessage?.({ data: JSON.stringify({ id: handshake.id, result: {} }) })
    const givenUp = vi.fn()
    void transport.request('workspace.push', { projectPath: '/repo' }).catch(givenUp)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(givenUp).not.toHaveBeenCalled()
    transport.close()
  })

  it('waits as long as the server for hooks, pushes, runs and devices', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    const givenUp = vi.fn()
    const git = { projectPath: '/repo' }
    for (const request of [
      transport.request('workspace.commit', { ...git, message: 'Go', includeUntracked: true }),
      transport.request('workspace.push', git),
      transport.request('runGroups.keep', { groupId: 'group', threadId: 'run' }),
      transport.request('runGroups.removeCheckout', { groupId: 'group', threadId: 'run' }),
      transport.request('simulator.configure', { enabled: true }),
      transport.request('simulator.open', { threadId: 'thread', deviceId: 'device' }),
    ])
      void request.catch(givenUp)
    const alive = setInterval(() => socket.onmessage?.({ data: '{}' }), 4_000)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(givenUp).not.toHaveBeenCalled()
    clearInterval(alive)
    transport.close()
  })

  it('keeps a live socket and its other requests when one request gets no answer', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    const lost = vi.fn()
    transport.onLostAnswer(lost)
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    const handshake = RequestFrameSchema.parse(JSON.parse(socket.sent[0]!))
    socket.onmessage?.({ data: JSON.stringify({ id: handshake.id, result: {} }) })
    const unanswered = transport
      .request('thread.rename', { threadId: 'thread', title: 'Saved?' })
      .catch((error: unknown) => error)
    const other = vi.fn()
    void transport.request('workspace.push', { projectPath: '/repo' }).catch(other)
    // An agent streams meanwhile.
    const alive = setInterval(() => socket.onmessage?.({ data: '{}' }), 4_000)

    await vi.advanceTimersByTimeAsync(TRANSPORT_LIMITS.requestTimeoutMs + 1_000)
    expect(await unanswered).toBeInstanceOf(IndeterminateRequestError)
    expect(FakeSocket.instances).toHaveLength(1)
    expect(socket.readyState).toBe(1)
    expect(other).not.toHaveBeenCalled()
    // What the request may have done is read again, as after a reconnect.
    expect(lost).toHaveBeenCalledTimes(1)
    clearInterval(alive)
    transport.close()
  })

  it('replaces a socket that has gone silent when a request on it expires', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    const lost = vi.fn()
    transport.onLostAnswer(lost)
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    void transport
      .request('thread.rename', { threadId: 'thread', title: 'Saved?' })
      .catch(() => undefined)
    await vi.advanceTimersByTimeAsync(TRANSPORT_LIMITS.requestTimeoutMs + HEALTH_CHECK_TIMEOUT_MS)
    welcome(FakeSocket.instances[1]!)
    await vi.advanceTimersByTimeAsync(PROVEN_SILENCE_MS + 1)
    expect(socket.readyState).toBe(3)
    expect(FakeSocket.instances.length).toBeGreaterThan(2)
    expect(lost).not.toHaveBeenCalled()
    transport.close()
  })

  it.each([
    ['external:codex:a1', false],
    ['a1', true],
  ])('waits for the first list of another app before it gives up on %s', async (threadId, lost) => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    const handshake = RequestFrameSchema.parse(JSON.parse(socket.sent[0]!))
    socket.onmessage?.({ data: JSON.stringify({ id: handshake.id, result: {} }) })
    const givenUp = vi.fn()
    void transport.request('thread.history', { threadId }).catch(givenUp)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(givenUp).toHaveBeenCalledTimes(lost ? 1 : 0)
    transport.close()
  })

  it('marks a sent mutation as uncertain after its deadline and never repeats it', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    const result = transport
      .request('thread.rename', { threadId: 'thread', title: 'Saved?' })
      .catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(TRANSPORT_LIMITS.requestTimeoutMs)
    expect(await result).toBeInstanceOf(IndeterminateRequestError)
    socket.close()
    await vi.advanceTimersByTimeAsync(1)
    const replacement = FakeSocket.instances.at(-1)!
    expect(replacement).not.toBe(socket)
    replacement.open()
    expect(userFrames(replacement)).toHaveLength(0)
    transport.close()
  })

  it('refuses a stalled socket before adding more buffered data', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    socket.bufferedAmount = TRANSPORT_LIMITS.bufferedBytes
    await expect(
      transport.request('thread.rename', { threadId: 'thread', title: 'name' }),
    ).rejects.toThrow('connection is busy')
    expect(userFrames(socket)).toHaveLength(0)
    socket.bufferedAmount = 0
    const pending = transport.request('projects.list', {}).catch(() => undefined)
    expect(userFrames(socket)).toHaveLength(1)
    transport.close()
    await pending
  })

  it('bounds the retained bytes for requests waiting offline', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    const data = 'x'.repeat(34_952_536)
    const first = transport
      .request('attachments.saveImage', { mimeType: 'image/png', data })
      .catch(() => undefined)
    await expect(
      transport.request('attachments.saveImage', { mimeType: 'image/png', data }),
    ).rejects.toThrow('Too much data')
    transport.close()
    await first
  })

  it('keeps its socket when pushes come faster than they can be checked, and has them read again', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    const output = vi.fn()
    const gap = vi.fn()
    transport.on('terminal.output', output)
    transport.onSequenceGap(gap)
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    for (let sequence = 1; sequence <= TRANSPORT_LIMITS.validationFrames + 1; sequence += 1) {
      socket.onmessage?.({
        data: JSON.stringify({
          channel: 'terminal.output',
          sequence,
          data: { terminalId: 'terminal', data: 'text' },
        }),
      })
    }
    expect(gap).not.toHaveBeenCalled()
    await vi.dynamicImportSettled()
    expect(gap).toHaveBeenCalledTimes(1)
    expect(output).not.toHaveBeenCalled()
    expect(transport.state).toBe('open')
    expect(FakeSocket.instances).toHaveLength(1)
    transport.close()
  })

  it('bounds bytes retained while the push validator loads', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    const output = vi.fn()
    const gap = vi.fn()
    transport.on('terminal.output', output)
    transport.onSequenceGap(gap)
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    socket.onmessage?.({
      data: JSON.stringify({
        channel: 'terminal.output',
        sequence: 1,
        data: { terminalId: 'terminal', data: 'x'.repeat(TRANSPORT_LIMITS.validationBytes / 2) },
      }),
    })
    await vi.dynamicImportSettled()
    expect(output).not.toHaveBeenCalled()
    expect(gap).toHaveBeenCalledTimes(1)
    expect(transport.state).toBe('open')
    transport.close()
  })

  it('bounds reply data awaiting validation and releases it when closed', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    const calls = [0, 1].map(() =>
      transport.request('thread.history', { threadId: 'thread' }).catch((error: unknown) => error),
    )
    const data = 'x'.repeat(34_952_536)
    for (const frame of userFrames(socket)) {
      const { id } = RequestFrameSchema.parse(JSON.parse(frame))
      socket.onmessage?.({
        data: JSON.stringify({ id, result: { events: [], running: false, ignored: data } }),
      })
    }
    // Only the reply over budget fails; the connection and the reply already
    // admitted stay until the transport closes.
    const [, rejected] = calls
    expect(await rejected).toBeInstanceOf(IndeterminateRequestError)
    expect(String(await rejected)).toContain('Too much server data')
    expect(transport.state).toBe('open')
    expect(FakeSocket.instances).toHaveLength(1)
    transport.close()
    for (const result of await Promise.all(calls)) {
      expect(result).toBeInstanceOf(IndeterminateRequestError)
    }
  })

  it('admits one reply larger than the whole budget when nothing else waits', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    const call = transport.request('thread.history', { threadId: 'thread' })
    const { id } = RequestFrameSchema.parse(JSON.parse(userFrames(socket)[0]!))
    const text = 'x'.repeat(TRANSPORT_LIMITS.responseValidationBytes / 2 + 1)
    socket.onmessage?.({
      data: JSON.stringify({
        id,
        result: {
          events: [
            { seq: 1, event: { type: 'item.delta', turnId: 't', itemId: 'i', textDelta: text } },
          ],
          running: false,
        },
      }),
    })
    expect(transport.state).toBe('open')
    const result = await call
    expect(result.events).toHaveLength(1)
    expect(FakeSocket.instances).toHaveLength(1)
    transport.close()
  })

  it('keeps answering other requests when one reply is refused for size', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    const held = transport.request('thread.history', { threadId: 'held' })
    const large = transport
      .request('thread.history', { threadId: 'large' })
      .catch((error: unknown) => error)
    const models = transport.request('models.list', { provider: 'claude-code' })
    const [heldId, largeId, modelsId] = userFrames(socket).map(
      (frame) => RequestFrameSchema.parse(JSON.parse(frame)).id,
    )
    const half = 'x'.repeat(TRANSPORT_LIMITS.responseValidationBytes / 4)
    socket.onmessage?.({
      data: JSON.stringify({ id: heldId, result: { events: [], running: false, ignored: half } }),
    })
    socket.onmessage?.({
      data: JSON.stringify({ id: largeId, result: { events: [], running: false, ignored: half } }),
    })
    expect(await large).toBeInstanceOf(IndeterminateRequestError)
    // A restart here used to fail every in-flight call with "Connection to
    // the server was lost." and let recovery ask for the same reply again.
    expect(transport.state).toBe('open')
    expect(FakeSocket.instances).toHaveLength(1)
    socket.onmessage?.({ data: JSON.stringify({ id: modelsId, result: { models: [] } }) })
    await expect(held).resolves.toMatchObject({ events: [] })
    await expect(models).resolves.toMatchObject({ models: [] })
    transport.close()
  })

  it('rejects a schema-invalid reply with a protocol error and keeps serving', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    const reply = (result: unknown) => {
      const { id } = RequestFrameSchema.parse(JSON.parse(userFrames(socket).at(-1)!))
      socket.onmessage?.({ data: JSON.stringify({ id, result }) })
    }

    // The first reply arrives before the validators have loaded, the second
    // after; neither may leave its owner loading forever.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const invalid = transport.request('thread.history', { threadId: 'thread' })
      reply({ events: 'not-a-list', running: false })
      await expect(invalid).rejects.toThrow('The server sent an invalid reply to thread.history.')
    }

    const valid = transport.request('thread.history', { threadId: 'thread' })
    reply({ events: [], running: false })
    await expect(valid).resolves.toEqual({ events: [], running: false })
    expect(transport.state).toBe('open')
    transport.close()
  })

  it('keeps invalid mutation replies uncertain before and after validators load', async () => {
    const parse = vi.spyOn(await import('./transport-validation.js'), 'parseMethodResult')
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances.at(-1)!
    socket.open()

    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        parse.mockClear()
        const invalid = transport.request('thread.sendTurn', {
          threadId: 'thread',
          text: 'Do this once.',
        })
        const { id } = RequestFrameSchema.parse(JSON.parse(userFrames(socket).at(-1)!))
        socket.onmessage?.({ data: JSON.stringify({ id, result: null }) })

        // The first reply waits for the lazy validator; the second parses immediately.
        expect(parse).toHaveBeenCalledTimes(attempt)
        await expect(invalid).rejects.toBeInstanceOf(IndeterminateRequestError)
        await expect(invalid).rejects.toThrow(
          `The server sent an invalid reply to thread.sendTurn. Restart ${PRODUCT_NAME} if this keeps happening.`,
        )
        expect(parse).toHaveBeenCalledOnce()
      }
      expect(transport.state).toBe('open')
      expect(userFrames(socket)).toHaveLength(2)
    } finally {
      transport.close()
    }
  })

  it('rejects malformed push envelopes before dispatch', () => {
    expect(parseIncomingFrame('{')).toBeUndefined()
    expect(
      parseIncomingFrame(JSON.stringify({ channel: 'thread.event', data: {} })),
    ).toBeUndefined()
    expect(
      parseIncomingFrame(JSON.stringify({ channel: 'thread.event', sequence: '1', data: {} })),
    ).toBeUndefined()
  })

  it('validates streamed thread deltas without keeping unknown wire fields', () => {
    expect(
      parseChannelData('thread.event', {
        threadId: 'thread-1',
        seq: 4,
        ignored: true,
        event: {
          type: 'item.delta',
          turnId: 'turn-1',
          itemId: 'item-1',
          textDelta: 'next',
          ignored: true,
        },
      }),
    ).toEqual({
      threadId: 'thread-1',
      seq: 4,
      event: {
        type: 'item.delta',
        turnId: 'turn-1',
        itemId: 'item-1',
        textDelta: 'next',
      },
    })
    expect(() =>
      parseChannelData('thread.event', {
        threadId: 'thread-1',
        event: { type: 'item.delta', turnId: 'turn-1', itemId: 'item-1' },
      }),
    ).toThrow()
  })

  it('reads successful response envelopes without keeping unknown wire fields', () => {
    expect(parseResponseFrame({ id: '1', result: { ok: true }, ignored: true })).toEqual({
      id: '1',
      result: { ok: true },
    })
    expect(parseResponseFrame({ id: 1, result: {} })).toBeUndefined()
    expect(parseResponseFrame({ id: '1' })).toBeUndefined()
  })

  it('reads canonical and legacy error envelopes without loading Zod', () => {
    expect(parseResponseFrame({ id: '1', error: {} })).toEqual({ id: '1', error: {} })
    expect(
      parseResponseFrame({
        id: '2',
        error: { code: 'internal', message: '', detail: '', ignored: true },
      }),
    ).toEqual({ id: '2', error: { message: '', detail: '' } })
    expect(parseResponseFrame({ id: '3', error: { message: '' } })).toBeUndefined()
    expect(parseResponseFrame({ id: '4', error: { detail: 1 } })).toBeUndefined()
  })

  it('validates terminal output without keeping unknown wire fields', () => {
    expect(
      parseChannelData('terminal.output', {
        terminalId: 'terminal-1',
        data: 'output',
        ignored: true,
      }),
    ).toEqual({ terminalId: 'terminal-1', data: 'output' })
    expect(() => parseChannelData('terminal.output', { terminalId: '', data: 'output' })).toThrow()
  })

  it('validates a project list in place and rejects invalid nested rows', () => {
    const result = {
      projects: [
        {
          path: '/project',
          name: 'Project',
          pinned: false,
          createdAt: 1,
          sessions: [
            {
              id: 'thread-1',
              title: 'Thread',
              provider: 'codex',
              createdAt: 2,
              running: false,
              pinned: true,
              status: 'ready',
              unread: true,
              lifecycle: { state: 'active', keepActive: false, wokeAt: 3 },
            },
          ],
        },
      ],
    }

    expect(parseProjectsListResult(result)).toBe(result)
    expect(parseMethodResult('projects.list', result)).toBe(result)
    expect(
      parseProjectsListResult({
        ...result,
        projects: [
          {
            ...result.projects[0],
            sessions: [{ ...result.projects[0]!.sessions[0], provider: 'unknown' }],
          },
        ],
      }),
    ).toBeUndefined()
    expect(() =>
      parseMethodResult('projects.list', {
        ...result,
        projects: [
          {
            ...result.projects[0],
            sessions: [
              {
                ...result.projects[0]!.sessions[0],
                lifecycle: { state: 'snoozed', snoozedAt: 3, wakeAt: -1 },
              },
            ],
          },
        ],
      }),
    ).toThrow()
  })

  it('validates the startup provider list without loading the full contract graph', () => {
    const result = {
      providers: [
        {
          id: 'codex' as const,
          displayName: 'Codex',
          installed: true,
          version: '1.2.3',
          auth: 'authenticated' as const,
          capabilities: {
            steer: true,
            fork: true,
            interrupt: true,
            reasoningItems: true,
            approvals: true,
            userInput: true,
            autoReview: true,
            images: true,
          },
          setup: {
            installUrl: 'https://example.com/install',
            installCommand: 'npm install codex',
            login: 'provider' as const,
          },
        },
      ],
    }

    expect(parseProvidersListResult(result)).toBe(result)
    expect(parseMethodResult('providers.list', result)).toBe(result)
    for (const loginOpensBrowser of [true, false, undefined]) {
      const candidate = {
        providers: [
          {
            ...result.providers[0],
            setup: { ...result.providers[0]!.setup, loginOpensBrowser },
          },
        ],
      }
      expect(parseProvidersListResult(candidate)).toBe(candidate)
    }
    for (const loginOpensBrowser of ['false', null]) {
      expect(
        parseProvidersListResult({
          providers: [
            {
              ...result.providers[0],
              setup: { ...result.providers[0]!.setup, loginOpensBrowser },
            },
          ],
        }),
      ).toBeUndefined()
    }
    expect(
      parseProvidersListResult({
        providers: [{ ...result.providers[0], capabilities: { steer: true } }],
      }),
    ).toBeUndefined()
    expect(
      parseProvidersListResult({
        providers: [
          { ...result.providers[0], setup: { installUrl: 'not a url', login: 'provider' } },
        ],
      }),
    ).toBeUndefined()
  })

  it('keeps cold-start retries connecting and caps their delay', () => {
    const transport = new Transport('ws://test')
    transport.connect()
    FakeSocket.instances[0]!.close()

    expect(transport.state).toBe('connecting')
    vi.advanceTimersByTime(0)
    FakeSocket.instances[1]!.close()
    vi.advanceTimersByTime(99)
    expect(FakeSocket.instances).toHaveLength(2)

    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(3)
    expect(transport.state).toBe('connecting')
  })

  it('rejects in-flight requests when the socket drops instead of hanging', async () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()

    const pending = transport.request('system.info', {})
    expect(userFrames(socket)).toHaveLength(1)

    socket.close()
    await expect(pending).rejects.toBeInstanceOf(IndeterminateRequestError)
  })

  it('flushes requests queued while disconnected exactly once after reconnect', async () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const first = FakeSocket.instances[0]!

    // Still CONNECTING: the frame must queue, not vanish. The later drop
    // rejects it (transmitted frames die with their socket) — expected here.
    transport.request('system.info', {}).catch(() => undefined)
    expect(userFrames(first)).toHaveLength(0)

    first.open()
    expect(userFrames(first)).toHaveLength(1)

    // A drop and reconnect must not resend the already-transmitted frame.
    first.close()
    vi.advanceTimersByTime(0)
    const second = FakeSocket.instances[1]!
    second.open()
    expect(userFrames(second)).toHaveLength(0)
  })

  it('answers a request queued during reconnect without replaying it on another socket', async () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const first = FakeSocket.instances[0]!
    first.open()
    first.close()

    const queued = transport.request('system.info', {})
    expect(userFrames(first)).toHaveLength(0)
    vi.advanceTimersByTime(0)
    const second = FakeSocket.instances[1]!
    second.open()
    expect(userFrames(second)).toHaveLength(1)

    const frame = RequestFrameSchema.parse(JSON.parse(userFrames(second)[0]!))
    second.onmessage?.({
      data: JSON.stringify({
        id: frame.id,
        result: { serverVersion: 'test', protocolVersion: 1, platform: 'darwin' },
      }),
    })
    await expect(queued).resolves.toMatchObject({ serverVersion: 'test' })

    second.close()
    vi.advanceTimersByTime(0)
    const third = FakeSocket.instances[2]!
    third.open()
    expect(userFrames(third)).toHaveLength(0)
  })

  it('flushes queued mutations before open-state resync requests', () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const first = FakeSocket.instances[0]!
    first.open()
    first.close()

    transport
      .request('thread.rename', { threadId: 'thread-1', title: 'Queued rename' })
      .catch(() => undefined)
    transport.onState((state) => {
      if (state === 'open') transport.request('projects.list', {}).catch(() => undefined)
    })
    vi.advanceTimersByTime(0)
    const second = FakeSocket.instances[1]!
    second.open()

    expect(userFrames(second).map((frame) => JSON.parse(frame).method)).toEqual([
      'thread.rename',
      'projects.list',
    ])
  })

  it('replaces a half-dead open socket once the server answers another one and not this', async () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const first = FakeSocket.instances[0]!
    first.open()

    const checking = transport.ensureHealthy(500)
    expect(JSON.parse(userFrames(first)[0]!)).toMatchObject({ method: 'system.info' })

    await vi.advanceTimersByTimeAsync(500)
    const beside = FakeSocket.instances[1]!
    expect(transport.state).toBe('open')
    welcome(beside)
    await vi.advanceTimersByTimeAsync(PROVEN_SILENCE_MS - 1)
    expect(transport.state).toBe('open')
    await vi.advanceTimersByTimeAsync(1)
    await checking
    expect(transport.state).toBe('reconnecting')
    expect(beside.readyState).toBe(3)
    expect(userFrames(beside)).toHaveLength(0)
    await vi.runOnlyPendingTimersAsync()
    FakeSocket.instances[2]!.open()
    expect(transport.state).toBe('open')
    transport.close()
  })

  it('replaces a silent socket at once when nothing takes a call at its address', async () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const first = FakeSocket.instances[0]!
    first.open()

    const checking = transport.ensureHealthy()
    await vi.advanceTimersByTimeAsync(HEALTH_CHECK_TIMEOUT_MS)
    expect(transport.state).toBe('open')
    FakeSocket.instances[1]!.close()
    await checking
    expect(transport.state).toBe('reconnecting')
    transport.close()
  })

  it('keeps the socket of a server that is silent for a minute and then answers', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    const states: string[] = []
    transport.onState((state) => states.push(state))
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()
    const sent = transport.request('thread.sendTurn', { threadId: 'thread', text: 'Go' })
    const listed = transport.request('models.list', { provider: 'codex' })
    // The window is looked at again and again meanwhile.
    for (let look = 0; look < 6; look += 1) {
      void transport.ensureHealthy()
      await vi.advanceTimersByTimeAsync(10_000)
    }
    // It has a turn again, and reads what came last first.
    const beside = FakeSocket.instances[1]!
    expect(beside.readyState).toBe(0)
    welcome(beside)
    await vi.advanceTimersByTimeAsync(1_000)
    answer(socket, 'thread.sendTurn', { queued: false, turnId: 'turn' })
    answer(socket, 'models.list', { models: [] })
    await expect(sent).resolves.toEqual({ queued: false, turnId: 'turn' })
    await expect(listed).resolves.toEqual({ models: [] })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(beside.readyState).toBe(3)
    expect(FakeSocket.instances).toHaveLength(2)
    expect(states).toEqual(['connecting', 'open'])
    transport.close()
  })

  it('reads the answer that waits in the socket before it gives up on it', async () => {
    const real = performance.now.bind(performance)
    let slept = 0
    vi.spyOn(performance, 'now').mockImplementation(() => real() + slept)
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()
    const renamed = transport.request('thread.rename', { threadId: 'thread', title: 'Name' })
    await vi.advanceTimersByTimeAsync(TRANSPORT_LIMITS.requestTimeoutMs - 1_000)
    // The computer sleeps, and every timer runs out as it wakes.
    slept = 60 * 60_000
    await vi.advanceTimersByTimeAsync(1_000)
    answer(socket, 'thread.rename', {})
    await expect(renamed).resolves.toEqual({})
    transport.close()
  })

  it('sends a prompt again whose answer went with the line, under the same name', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const first = FakeSocket.instances[0]!
    first.open()
    const sent = transport.request('thread.sendTurn', { threadId: 'thread', text: 'Go' })
    const stopped = transport.request('thread.interrupt', { threadId: 'thread' })
    const read = transport.request('projects.list', {}).catch((error: unknown) => error)
    first.close()
    // One the server may not do twice, or that only reads, is not repeated.
    expect(await read).toBeInstanceOf(IndeterminateRequestError)
    // Longer than any answer is waited for: there was nobody to answer.
    const later = transport.request('thread.sendTurn', { threadId: 'thread', text: 'Then' })
    const tooLate = expect(stopped).rejects.toThrow('expired before it could be sent')
    for (let minutes = 0; minutes < 60; minutes += 1) {
      await vi.advanceTimersByTimeAsync(60_000)
      FakeSocket.instances.at(-1)!.close()
    }
    await vi.advanceTimersByTimeAsync(1_000)
    const second = FakeSocket.instances.at(-1)!
    second.open()
    const frames = userFrames(second).map((frame) => JSON.parse(frame))
    // The Stop was for what ran then: an hour later it would end something else.
    expect(frames.map(({ method, params }) => [method, params.text])).toEqual([
      ['thread.sendTurn', 'Go'],
      ['thread.sendTurn', 'Then'],
    ])
    await tooLate
    const before = userFrames(first).map((frame) => JSON.parse(frame))
    expect(frames[0]).toEqual(before[0])
    expect(frames[1].once).not.toBe(frames[0].once)
    expect(before[2]).not.toHaveProperty('once')
    for (const { id } of frames)
      second.onmessage?.({
        data: JSON.stringify({ id, result: { queued: false, turnId: `turn-${id}` } }),
      })
    await expect(sent).resolves.toEqual({ queued: false, turnId: `turn-${frames[0].id}` })
    await expect(later).resolves.toEqual({ queued: false, turnId: `turn-${frames[1].id}` })
    // Answered: a later line does not see it again.
    second.close()
    await vi.advanceTimersByTimeAsync(1_000)
    const third = FakeSocket.instances.at(-1)!
    third.open()
    expect(userFrames(third)).toEqual([])
    transport.close()
  })

  it('does not ask a socket that delivered a frame moments ago', async () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()
    socket.onmessage?.({
      data: JSON.stringify({
        channel: 'thread.event',
        sequence: 1,
        data: completedThreadEvent('a'),
      }),
    })

    await transport.ensureHealthy()
    expect(userFrames(socket)).toHaveLength(0)

    vi.advanceTimersByTime(HEALTHY_TRAFFIC_MS)
    const checking = transport.ensureHealthy()
    expect(JSON.parse(userFrames(socket)[0]!)).toMatchObject({ method: 'system.info' })
    transport.close()
    await checking
  })

  it('repeats a Stop on the next line right behind its prompt while it is still meant', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const first = FakeSocket.instances[0]!
    first.open()
    const sent = transport.request('thread.sendTurn', { threadId: 'thread', text: 'Go' })
    const stopped = transport.request('thread.interrupt', { threadId: 'thread' })
    await vi.advanceTimersByTimeAsync(60_000)
    first.close()
    await vi.advanceTimersByTimeAsync(1_000)
    const second = FakeSocket.instances.at(-1)!
    second.open()
    expect(userFrames(second)).toEqual(userFrames(first))
    answer(second, 'thread.sendTurn', { queued: false, turnId: 'turn' })
    answer(second, 'thread.interrupt', {})
    await expect(sent).resolves.toEqual({ queued: false, turnId: 'turn' })
    await expect(stopped).resolves.toEqual({})
    transport.close()
  })

  it('keeps a busy server and its requests in flight while the probe waits', async () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()
    const models = transport.request('models.list', { provider: 'codex' })

    const checking = transport.ensureHealthy()
    // The old 500 ms limit replaced the socket here and failed models.list.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(transport.state).toBe('open')
    const frame = RequestFrameSchema.parse(JSON.parse(userFrames(socket)[0]!))
    socket.onmessage?.({ data: JSON.stringify({ id: frame.id, result: { models: [] } }) })
    await expect(models).resolves.toEqual({ models: [] })

    // The probe itself stays unanswered, but the reply above proved the socket.
    await vi.advanceTimersByTimeAsync(HEALTH_CHECK_TIMEOUT_MS)
    await checking
    expect(FakeSocket.instances).toHaveLength(1)
    expect(transport.state).toBe('open')
    transport.close()
  })

  it('keeps a healthy socket when the wake-up probe answers', async () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()

    const checking = transport.ensureHealthy(500)
    const frame = RequestFrameSchema.parse(JSON.parse(userFrames(socket)[0]!))
    socket.onmessage?.({
      data: JSON.stringify({
        id: frame.id,
        result: { serverVersion: 'test', protocolVersion: 1, platform: 'darwin' },
      }),
    })
    await checking
    vi.advanceTimersByTime(500)

    expect(FakeSocket.instances).toHaveLength(1)
    expect(transport.state).toBe('open')
    transport.close()
  })

  it('backs off when a server accepts and immediately rejects the socket', () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const first = FakeSocket.instances[0]!
    first.open()
    first.close()
    vi.advanceTimersByTime(0)

    const second = FakeSocket.instances[1]!
    second.open()
    second.close()
    vi.advanceTimersByTime(99)
    expect(FakeSocket.instances).toHaveLength(2)

    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(3)
  })

  it('does not resurrect a reconnect after the transport is closed', () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()
    socket.close()

    transport.close()
    vi.runAllTimers()

    expect(FakeSocket.instances).toHaveLength(1)
    expect(transport.state).toBe('closed')
  })

  it('never surfaces the literal string "undefined" for a message-less error frame', async () => {
    const transport = new Transport('ws://test')
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()

    const pending = transport.request('system.info', {})
    const frame = RequestFrameSchema.parse(JSON.parse(userFrames(socket)[0]!))
    socket.onmessage?.({ data: JSON.stringify({ id: frame.id, error: {} }) })

    await expect(pending).rejects.toThrow('The server reported an error.')
  })

  it('applies a push sequence only once', async () => {
    const transport = new Transport('ws://test')
    const listener = vi.fn()
    transport.on('thread.event', listener)
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()

    const frame = JSON.stringify({
      channel: 'thread.event',
      sequence: 1,
      data: { ...completedThreadEvent('turn-1'), seq: 1 },
    })
    socket.onmessage?.({ data: frame })
    socket.onmessage?.({ data: frame })

    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1))
  })

  it('reports a forward sequence gap so the owner can resync', () => {
    const transport = new Transport('ws://test')
    const gap = vi.fn()
    transport.onSequenceGap(gap)
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()

    socket.onmessage?.({
      data: JSON.stringify({ channel: 'server.welcome', sequence: 1, data: {} }),
    })
    socket.onmessage?.({
      data: JSON.stringify({ channel: 'thread.event', sequence: 3, data: {} }),
    })

    expect(gap).toHaveBeenCalledOnce()
    expect(gap).toHaveBeenCalledWith(2, 3)
  })

  it('keeps delivering pushes and buffered replies when a listener throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const transport = new Transport('ws://test')
    const throwing = vi.fn(() => {
      throw new Error('listener failed')
    })
    const listener = vi.fn()
    transport.on('thread.event', throwing)
    transport.on('thread.event', listener)
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()
    const checkpoints = transport.request('thread.checkpoints', { threadId: 'thread-1' })
    const frame = RequestFrameSchema.parse(JSON.parse(userFrames(socket)[0]!))

    socket.onmessage?.({
      data: JSON.stringify({
        channel: 'thread.event',
        sequence: 1,
        data: completedThreadEvent('first'),
      }),
    })
    socket.onmessage?.({ data: JSON.stringify({ id: frame.id, result: { checkpoints: [] } }) })

    await expect(checkpoints).resolves.toEqual({ checkpoints: [] })
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: expect.objectContaining({ turnId: 'first' }) }),
    )

    socket.onmessage?.({
      data: JSON.stringify({
        channel: 'thread.event',
        sequence: 2,
        data: completedThreadEvent('second'),
      }),
    })
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: expect.objectContaining({ turnId: 'second' }) }),
    )
    expect(throwing).toHaveBeenCalledTimes(2)
    expect(error).toHaveBeenCalledTimes(2)
  })

  it('reports a sequence gap to every owner when one of them throws', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const transport = new Transport('ws://test')
    const gap = vi.fn()
    transport.onSequenceGap(() => {
      throw new Error('resync failed')
    })
    transport.onSequenceGap(gap)
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()

    socket.onmessage?.({
      data: JSON.stringify({ channel: 'server.welcome', sequence: 1, data: {} }),
    })
    socket.onmessage?.({
      data: JSON.stringify({ channel: 'thread.event', sequence: 3, data: {} }),
    })

    expect(gap).toHaveBeenCalledWith(2, 3)
    expect(error).toHaveBeenCalledOnce()
  })

  it('keeps connecting and notifying other owners when a state listener throws', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const transport = new Transport('ws://test')
    const states: string[] = []
    transport.onState(() => {
      throw new Error('state listener failed')
    })
    transport.onState((state) => states.push(state))

    transport.connect()
    const first = FakeSocket.instances[0]!
    first.open()
    // The open handshake runs after the state announcement.
    expect(first.sent.some((frame) => frame.includes('client.capabilities'))).toBe(true)

    // Reconnect scheduling announces 'reconnecting' before it sets its timer.
    first.close()
    vi.advanceTimersByTime(0)
    const second = FakeSocket.instances[1]
    expect(second).toBeDefined()
    second!.open()

    expect(states).toEqual(['connecting', 'open', 'reconnecting', 'open'])
    expect(transport.state).toBe('open')
    expect(error).toHaveBeenCalledTimes(4)
    expect(error).toHaveBeenCalledWith(
      '[transport] connection state listener failed',
      expect.any(Error),
    )
    transport.close()
  })

  it('ignores pushes from a socket replaced by a failed health check', async () => {
    const transport = new Transport('ws://test')
    const listener = vi.fn()
    transport.on('thread.event', listener)
    transport.connect()
    const first = FakeSocket.instances[0]!
    first.open()
    first.onmessage?.({
      data: JSON.stringify({
        channel: 'thread.event',
        sequence: 1,
        data: completedThreadEvent('first'),
      }),
    })

    vi.advanceTimersByTime(HEALTHY_TRAFFIC_MS)
    const checking = transport.ensureHealthy(1)
    await vi.advanceTimersByTimeAsync(1)
    // Nothing takes the call beside it.
    FakeSocket.instances[1]!.close()
    await checking
    await vi.runOnlyPendingTimersAsync()
    const second = FakeSocket.instances[2]!
    second.open()

    first.onmessage?.({
      data: JSON.stringify({
        channel: 'thread.event',
        sequence: 2,
        data: completedThreadEvent('stale'),
      }),
    })
    second.onmessage?.({
      data: JSON.stringify({
        channel: 'thread.event',
        sequence: 1,
        data: completedThreadEvent('second'),
      }),
    })

    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(2))
    expect(listener).not.toHaveBeenCalledWith(completedThreadEvent('stale'))
  })

  it('starts push sequence tracking fresh on each connection', () => {
    const transport = new Transport('ws://test')
    const gap = vi.fn()
    transport.onSequenceGap(gap)
    transport.connect()
    const first = FakeSocket.instances[0]!
    first.open()
    first.onmessage?.({
      data: JSON.stringify({ channel: 'server.welcome', sequence: 1, data: {} }),
    })
    first.onmessage?.({
      data: JSON.stringify({ channel: 'thread.event', sequence: 2, data: {} }),
    })
    first.close()
    vi.advanceTimersByTime(0)

    const second = FakeSocket.instances[1]!
    second.open()
    second.onmessage?.({
      data: JSON.stringify({ channel: 'server.welcome', sequence: 1, data: {} }),
    })

    expect(gap).not.toHaveBeenCalled()
  })

  it('surfaces a clear error when the server closes a socket for a disallowed origin', async () => {
    const transport = new Transport('ws://127.0.0.1:4311')
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()
    const pending = transport.request('projects.list', {})
    socket.close(1008, 'Origin not allowed')
    await expect(pending).rejects.toThrow('127.0.0.1:5183')
    transport.close()
  })

  it('announces an answer before it settles, after the pushes sent ahead of it', async () => {
    const order: string[] = []
    const transport = new Transport('ws://test')
    transport.on('thread.event', () => order.push('push'))
    const off = transport.beforeAnswer(() => order.push('before answer'))
    transport.connect()
    const socket = FakeSocket.instances[0]!
    socket.open()
    const send = (frame: unknown) => socket.onmessage?.({ data: JSON.stringify(frame) })
    const idOf = (index: number) =>
      RequestFrameSchema.parse(JSON.parse(userFrames(socket)[index]!)).id

    // Warm the validator, so the push below is dispatched in its own task as in a running app.
    const warm = transport.request('thread.queue', { threadId: 'thread-1' })
    send({ id: idOf(0), result: { items: [], canSteer: false } })
    await warm
    order.length = 0

    const answered = transport
      .request('thread.queue', { threadId: 'thread-1' })
      .then(() => order.push('answer'))
    send({ channel: 'thread.event', sequence: 1, data: { ...completedThreadEvent('a'), seq: 1 } })
    send({ id: idOf(1), result: { items: [], canSteer: false } })
    await answered
    expect(order).toEqual(['push', 'before answer', 'answer'])

    order.length = 0
    const refused = transport
      .request('thread.queue', { threadId: 'thread-1' })
      .catch(() => order.push('error'))
    send({ id: idOf(2), error: { code: 'failed', message: 'No.' } })
    await refused
    expect(order).toEqual(['before answer', 'error'])

    off()
    order.length = 0
    const quiet = transport.request('thread.queue', { threadId: 'thread-1' })
    send({ id: idOf(3), result: { items: [], canSteer: false } })
    await quiet
    expect(order).toEqual([])
    transport.close()
  })

  it('announces a request that times out like an answer', async () => {
    const order: string[] = []
    const transport = new Transport('ws://test')
    transport.beforeAnswer(() => order.push('before answer'))
    transport.connect()
    FakeSocket.instances[0]!.open()
    const silent = transport
      .request('thread.queue', { threadId: 'thread-1' })
      .catch(() => order.push('timeout'))
    await vi.advanceTimersByTimeAsync(TRANSPORT_LIMITS.requestTimeoutMs)
    await silent
    // The handshake request times out as well; what counts is the order around this one.
    expect(order.slice(0, order.indexOf('timeout'))).toContain('before answer')
    transport.close()
  })
})
