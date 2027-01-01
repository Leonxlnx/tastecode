import { agentMethods } from './agent-settings.js'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect, createServer, Server, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { methods, PhonePairingPayloadSchema, type PhoneAccessStatus } from '@harness/contracts'
import { createDeviceLink, DEFAULT_DEVICE_PORT } from './device-link.js'
import {
  DEFAULT_PHONE_PORT,
  isReachableAddress,
  PHONE_ACCESS_UNAVAILABLE,
  PHONE_METHODS,
  PhoneAccess,
  phoneAccessAvailable,
  phoneAddresses,
  type PhoneLinkSocket,
} from './phone-access.js'
import {
  generateNoiseKeyPair,
  NoiseInitiator,
  type NoiseKeyPair,
  type NoiseSession,
} from './phone-noise.js'
import { PushBus, type PushSocket } from './push-bus.js'
import { ADDRESS_CHECK_MS, type NetworkInterfaces } from './reachable.js'
import { TerminalViews } from './terminal-views.js'
import { TerminalOutputBuffer } from './terminal.js'

const lanInterfaces = () => ({
  en0: [
    {
      address: '192.168.1.20',
      netmask: '255.255.255.0',
      family: 'IPv4' as const,
      mac: '00:00:00:00:00:00',
      internal: false,
      cidr: '192.168.1.20/24',
    },
  ],
})

type Harness = {
  access: PhoneAccess
  links: PhoneLinkSocket[]
  changes: PhoneAccessStatus[]
  state: StoredValue
  keyWrites: string[]
}

type StoredValue = { value: string | undefined }

const opened: PhoneAccess[] = []

function harness(
  options: {
    beforeSave?: () => void
    available?: boolean
    stored?: string
    key?: string
    port?: number
    onLink?: (link: PhoneLinkSocket) => void
    networkInterfaces?: NetworkInterfaces
  } = {},
): Harness {
  const links: PhoneLinkSocket[] = []
  const changes: PhoneAccessStatus[] = []
  const state: StoredValue = { value: options.stored }
  const keyWrites: string[] = []
  let key = options.key
  const access = new PhoneAccess({
    available: options.available ?? true,
    store: {
      phoneAccessState: () => state.value,
      setPhoneAccessState: (value) => {
        options.beforeSave?.()
        state.value = value
      },
    },
    keys: {
      read: () => key,
      write: (value) => {
        key = value
        keyWrites.push(value)
      },
    },
    port: options.port ?? 0,
    host: '127.0.0.1',
    serverName: 'Studio Mac',
    networkInterfaces: options.networkInterfaces ?? lanInterfaces,
    onConnection: (link) => {
      links.push(link)
      options.onLink?.(link)
    },
    onChanged: (status) => changes.push(status),
  })
  opened.push(access)
  return { access, links, changes, state, keyWrites }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(opened.splice(0).map((access) => access.close()))
})

function payloadOf(uri: string) {
  const encoded = new URL(uri).searchParams.get('p') ?? ''
  return PhonePairingPayloadSchema.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString()))
}

type Linked = {
  answer: Record<string, unknown>
  socket: WebSocket
  session: NoiseSession
  closed: Promise<number>
}

async function link(
  port: number,
  serverKey: string,
  phone: NoiseKeyPair,
  hello: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<Linked> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/link`, { headers })
  const closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)))
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
  })
  const initiator = new NoiseInitiator({
    staticKey: phone,
    remoteStaticKey: Buffer.from(serverKey, 'base64url'),
  })
  socket.send(initiator.writeMessage1(Buffer.alloc(0)))
  const [reply] = await once(socket, 'message')
  const { payload, session } = initiator.readMessage2(reply)
  expect(payload.length).toBe(0)
  socket.send(session.send.encrypt(Buffer.from(JSON.stringify(hello))))
  const [record] = await once(socket, 'message')
  return { answer: JSON.parse(session.receive.decrypt(record).toString()), socket, session, closed }
}

function nextFrame(linked: Linked): Promise<string> {
  return new Promise((resolve) =>
    linked.socket.once('message', (data) =>
      resolve(linked.session.receive.decrypt(Buffer.from(data as Buffer)).toString()),
    ),
  )
}

describe('phone access', () => {
  it('sends a terminal only to its watching link across a flood, reconnect and revocation', async () => {
    const bus = new PushBus<PushSocket>()
    const views = new TerminalViews(
      () => {},
      () => {},
      new Set(),
    )
    const { access, links } = harness({
      onLink(socket) {
        bus.add(socket)
        socket.onClose(() => {
          views.disconnect(socket)
          bus.remove(socket)
        })
      },
    })
    const window = { OPEN: 1, readyState: 1, send: vi.fn(), terminate: vi.fn() }
    bus.add(window)
    const pair = async (name: string) => {
      const { pairing, status } = await access.startPairing()
      const payload = payloadOf(pairing.uri)
      const key = generateNoiseKeyPair()
      const client = await link(status.port, payload.key, key, { v: 1, name, pair: payload.secret })
      return { client, key, port: status.port, server: payload.key, socket: links.at(-1)! }
    }
    const a = await pair('First')
    const b = await pair('Second')
    const id = views.open(
      window,
      { folder: 'repo', owner: 'chat', columns: 120, rows: 30 },
      () => 'pty',
    )
    const output = (data: string, outputOffset: number) =>
      bus.broadcast('terminal.output', { terminalId: id, data, outputOffset })
    let tail = ''
    const buffer = new TerminalOutputBuffer((data) => {
      const offset = tail.length
      tail += data
      output(data, offset)
    })
    function status() {
      buffer.flush()
      return { status: 'running' as const, output: tail, outputOffset: 0, exitCode: null }
    }
    const never = vi.spyOn(b.socket, 'send')
    const first = vi.spyOn(a.socket, 'send')
    for (let i = 0; i < 70; i++) buffer.push('x'.repeat(1000))
    const snapshot = views.watch(a.socket, id, status)
    expect(snapshot.output.length).toBe(70000)
    expect(first).not.toHaveBeenCalled()
    const frame = nextFrame(a.client)
    buffer.push('next')
    buffer.flush()
    expect(JSON.parse(await frame)).toMatchObject({
      sequence: 1,
      channel: 'terminal.output',
      data: { data: 'next', outputOffset: 70000 },
    })
    views.unwatch(a.socket, id)
    buffer.push('away')
    buffer.flush()
    expect(first).toHaveBeenCalledTimes(1)
    views.watch(a.socket, id, status)
    a.client.socket.close()
    await a.client.closed
    const again = await link(a.port, a.server, a.key, { v: 1, name: 'First' })
    const socket = links.at(-1)!
    const sent = vi.spyOn(socket, 'send')
    buffer.push('missed')
    buffer.flush()
    expect(sent).not.toHaveBeenCalled()
    expect(views.watch(socket, id, status).output.slice(70004)).toBe('awaymissed')
    access.removeDevice(socket.deviceId)
    await again.closed
    expect(socket.terminalWatches.size).toBe(0)
    bus.broadcast('terminal.exit', { terminalId: id, exitCode: 0 })
    expect(never).not.toHaveBeenCalled()
    expect(sent).not.toHaveBeenCalled()
    expect(window.send).toHaveBeenCalledTimes(6)
    expect(window.send.mock.lastCall?.[0]).toBe(
      '{"channel":"terminal.exit","sequence":6,"data":{"terminalId":"pty","exitCode":0}}',
    )
    const numbered = nextFrame(b.client)
    bus.broadcast('projects.changed', {})
    expect(JSON.parse(await numbered).sequence).toBe(1)
    buffer.dispose()
    b.client.socket.close()
    await b.client.closed
  })

  it('stays off until the user turns it on', async () => {
    const { access } = harness()
    await access.resume()
    expect(access.status()).toMatchObject({ enabled: false, listening: false, addresses: [] })
  })

  it('does not silently replace an unavailable identity that phones already trust', async () => {
    const { access, keyWrites } = harness({
      stored: JSON.stringify({
        version: 2,
        enabled: true,
        devices: [
          {
            id: 'paired',
            name: 'Phone',
            pairedAt: 1,
            publicKey: generateNoiseKeyPair().publicKey.toString('base64url'),
          },
        ],
      }),
    })
    await access.resume()
    expect(access.status()).toMatchObject({
      listening: false,
      error: expect.stringMatching(/keychain/i),
    })
    expect(keyWrites).toHaveLength(0)
  })

  it('a fresh code used by an already paired key is consumed too', async () => {
    const { access, links } = harness()
    const phone = generateNoiseKeyPair()
    for (let pass = 0; pass < 2; pass++) {
      const { pairing, status } = await access.startPairing()
      const payload = payloadOf(pairing.uri)
      const linked = await link(status.port, payload.key, phone, {
        v: 1,
        name: 'Phone ' + pass,
        pair: payload.secret,
      })
      expect(linked.answer['ok']).toBe(true)
      expect(access.status().pairingExpiresAt).toBeUndefined()
      expect(access.status().devices).toHaveLength(1)
      expect(access.status().devices[0]?.name).toBe('Phone ' + pass)
      const current = links.at(-1)!
      expect(access.ownsLink(current)).toBe(true)
      expect(access.status().devices[0]?.path).toBe('lan')
      linked.socket.close()
      await linked.closed
      await vi.waitFor(() => expect(access.ownsLink(current)).toBe(false))
    }
  })

  describe('when its port is taken', () => {
    const taken: Server[] = []
    afterEach(() => {
      for (const server of taken.splice(0)) server.close()
    })
    /** Another program on the port this computer would use. */
    async function other(port = 0) {
      const server = createServer().listen(port, '127.0.0.1')
      taken.push(server)
      await once(server, 'listening')
      return { server, port: (server.address() as AddressInfo).port }
    }

    it('takes the next one for the first phone, and stays there for it', async () => {
      const { server, port } = await other()
      const first = harness({ port })
      const { status, pairing } = await first.access.startPairing()
      const moved = status.port
      expect(moved).toBeGreaterThan(port)
      const code = payloadOf(pairing.uri)
      expect(code.port).toBe(moved)
      const phone = generateNoiseKeyPair()
      const paired = await link(moved, code.key, phone, { v: 1, name: 'One', pair: code.secret })
      expect(paired.answer['ok']).toBe(true)
      await first.access.close()
      server.close()

      // The usual one is free by now, but the phone would look for this computer in vain there.
      const again = harness({ port, stored: first.state.value!, key: first.keyWrites[0]! })
      await again.access.resume()
      expect(again.access.status()).toMatchObject({ listening: true, port: moved })
      // Without a phone nobody does.
      again.access.removeDevice(again.access.status().devices[0]!.id)
      await again.access.setEnabled(false)
      expect(await again.access.setEnabled(true)).toMatchObject({ listening: true, port })
    })

    it('tries none of those that linked computers use', async () => {
      const tried: number[] = []
      // Every port is taken, and none is really opened.
      vi.spyOn(Server.prototype, 'listen').mockImplementation(function (
        this: Server,
        port?: unknown,
      ) {
        tried.push(Number(port))
        const taken = Object.assign(new Error('taken'), { code: 'EADDRINUSE' })
        queueMicrotask(() => this.emit('error', taken))
        return this
      })
      await harness({ port: DEFAULT_PHONE_PORT }).access.setEnabled(true)
      const forPhones = tried.splice(0)
      const devices = createDeviceLink({
        read: () => undefined,
        write: () => undefined,
        keys: { get: () => undefined, set: () => undefined },
        label: 'Studio Mac',
        onRequest: async () => undefined,
        onChange: () => undefined,
        addresses: () => ['127.0.0.1'],
      })
      await expect(devices.listen('auto', DEFAULT_DEVICE_PORT)).rejects.toThrow(/in use/)
      await devices.close()
      expect(forPhones[0]).toBe(DEFAULT_PHONE_PORT)
      expect(forPhones.length).toBeGreaterThan(1)
      expect(tried.length).toBeGreaterThan(1)
      expect(forPhones.filter((port) => tried.includes(port))).toEqual([])
    })

    it('waits for the one its phones know, and comes back by itself', async () => {
      const { server, port } = await other()
      const phone = { id: 'd1', name: 'iPhone', publicKey: 'A'.repeat(43), pairedAt: 1 }
      const { access, changes } = harness({
        port,
        key: generateNoiseKeyPair().privateKey.toString('base64url'),
        stored: JSON.stringify({ version: 2, enabled: true, devices: [phone] }),
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        await access.resume()
        expect(access.status()).toMatchObject({
          enabled: true,
          listening: false,
          error: `Port ${port} is already in use, so phones cannot connect`,
        })
        vi.advanceTimersByTime(ADDRESS_CHECK_MS)
        await access.setEnabled(true)
        expect(access.status().listening).toBe(false)
        server.close()
        await once(server, 'close')
        const told = changes.length
        vi.advanceTimersByTime(ADDRESS_CHECK_MS)
        await vi.waitFor(() => expect(changes.length).toBeGreaterThan(told))
        expect(changes.at(-1)).toMatchObject({ enabled: true, listening: true, port })
        expect(changes.at(-1)?.error).toBeUndefined()
      } finally {
        vi.useRealTimers()
      }
    })

    it('stops trying once it is turned off or closed', async () => {
      const { port } = await other()
      const phone = { id: 'd1', name: 'iPhone', publicKey: 'A'.repeat(43), pairedAt: 1 }
      const { access } = harness({
        port,
        key: generateNoiseKeyPair().privateKey.toString('base64url'),
        stored: JSON.stringify({ version: 2, enabled: true, devices: [phone] }),
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        await access.resume()
        expect(vi.getTimerCount()).toBe(1)
        await access.setEnabled(false)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('turned on by the code button alone', () => {
    const off = { enabled: false, listening: false }
    const on = { enabled: true, listening: true }
    /** The same computer after the app was closed. */
    const restarted = async ({ access, state }: Harness) => {
      await access.close()
      const again = harness({ stored: state.value ?? '' })
      await again.access.resume()
      return again.access.status()
    }

    it('goes off again when the code is cancelled or runs out', async () => {
      const cancelled = harness()
      await cancelled.access.startPairing()
      expect(await cancelled.access.cancelPairing()).toMatchObject(off)
      expect(cancelled.changes.at(-1)).toMatchObject(off)
      expect(await restarted(cancelled)).toMatchObject(off)

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const { access } = harness()
        await access.startPairing()
        vi.advanceTimersByTime(10 * 60_000)
        await vi.waitFor(() => expect(access.status()).toMatchObject(off))
        expect(access.status().pairingExpiresAt).toBeUndefined()
      } finally {
        vi.useRealTimers()
      }
    })

    it('is off at the next start when the app closes with the code still open', async () => {
      const open = harness()
      await open.access.startPairing()
      expect(open.access.status()).toMatchObject(on)
      expect(await restarted(open)).toMatchObject(off)
    })

    it('goes off when no code could be made', async () => {
      const { access } = harness({ networkInterfaces: () => ({}) })
      await expect(access.startPairing()).rejects.toThrow(/not on a network/)
      expect(access.status()).toMatchObject(off)
    })

    it('stays on once a phone used the code, or the person turned it on', async () => {
      const used = harness()
      const { pairing, status } = await used.access.startPairing()
      const { key, secret } = payloadOf(pairing.uri)
      const phone = generateNoiseKeyPair()
      await link(status.port, key, phone, { v: 1, name: 'Phone', pair: secret })
      // Another code, unused this time: the phone keeps its way in.
      await used.access.startPairing()
      expect(await used.access.cancelPairing()).toMatchObject(on)
      expect(JSON.parse(used.state.value ?? '')).toMatchObject({ enabled: true })

      const chosen = harness()
      await chosen.access.startPairing()
      await chosen.access.setEnabled(true)
      expect(await chosen.access.cancelPairing()).toMatchObject(on)
      expect(await restarted(chosen)).toMatchObject(on)
    })
  })

  it('requires fresh key confirmation before registering a phone or spending a code', async () => {
    const { access, links } = harness()
    await access.setEnabled(true)
    const { pairing, status } = await access.startPairing()
    const payload = payloadOf(pairing.uri)
    const phone = generateNoiseKeyPair()
    const client = new NoiseInitiator({
      staticKey: phone,
      remoteStaticKey: Buffer.from(payload.key, 'base64url'),
    })
    const first = client.writeMessage1(Buffer.alloc(0))
    const url = `ws://127.0.0.1:${status.port}/link`
    const socket = new WebSocket(url)
    await once(socket, 'open')
    socket.send(first)
    const [reply] = await once(socket, 'message')
    const { session } = client.readMessage2(reply)
    const proof = session.send.encrypt(
      Buffer.from(JSON.stringify({ v: 1, name: 'Phone', pair: payload.secret })),
    )
    expect(links).toHaveLength(0)
    expect(access.status().devices).toEqual([])

    const other = new WebSocket(url)
    await once(other, 'open')
    other.send(first)
    const [fresh] = await once(other, 'message')
    expect(fresh.equals(reply)).toBe(false)
    other.send(proof)
    await once(other, 'close')
    expect(access.status().pairingExpiresAt).toBe(pairing.expiresAt)
    expect(links).toHaveLength(0)

    // Cancellation between the key exchange and admission must take effect.
    access.cancelPairing()
    socket.send(proof)
    const [denial] = await once(socket, 'message')
    expect(JSON.parse(session.receive.decrypt(denial).toString())).toMatchObject({
      error: 'pairing_expired',
    })
    const [code, reason] = await once(socket, 'close')
    expect(code).toBe(1008)
    expect(reason.length).toBe(0)
    expect(access.status().devices).toEqual([])
  })

  it('does not perform registration from early data or expose the rejection in a close frame', async () => {
    const { access, links } = harness()
    const { pairing, status } = await access.startPairing()
    const payload = payloadOf(pairing.uri)
    const client = new NoiseInitiator({
      staticKey: generateNoiseKeyPair(),
      remoteStaticKey: Buffer.from(payload.key, 'base64url'),
    })
    const socket = new WebSocket(`ws://127.0.0.1:${status.port}/link`)
    await once(socket, 'open')
    socket.send(
      client.writeMessage1(
        Buffer.from(JSON.stringify({ v: 1, name: 'Phone', pair: payload.secret })),
      ),
    )
    const [reply] = await once(socket, 'message')
    expect(JSON.parse(client.readMessage2(reply).payload.toString())).toMatchObject({
      error: 'update_required',
    })
    const [, reason] = await once(socket, 'close')
    expect(reason.length).toBe(0)
    expect(links).toHaveLength(0)
    expect(access.status().pairingExpiresAt).toBe(pairing.expiresAt)
  })

  it('pairs a phone with a one-time code and then carries encrypted frames both ways', async () => {
    const { access, links, state } = harness()
    const { pairing, status } = await access.startPairing()
    expect(status).toMatchObject({ enabled: true, listening: true, serverName: 'Studio Mac' })
    expect(status.pairingExpiresAt).toBe(pairing.expiresAt)
    const payload = payloadOf(pairing.uri)
    expect(payload.hosts).toContain('192.168.1.20')

    const phone = generateNoiseKeyPair()
    const linked = await link(status.port, payload.key, phone, {
      v: 1,
      name: '  Karol’s   iPhone ',
      pair: payload.secret,
    })
    expect(linked.answer).toMatchObject({ ok: true, serverName: 'Studio Mac' })
    expect(links).toHaveLength(1)
    const [server] = links
    expect(access.status().devices).toEqual([
      expect.objectContaining({ name: 'Karol’s iPhone', connected: true }),
    ])
    expect(access.status().pairingExpiresAt).toBeUndefined()
    // The device record holds a public key only.
    expect(state.value).toContain(phone.publicKey.toString('base64url'))
    expect(state.value).not.toContain(phone.privateKey.toString('base64url'))

    const received = new Promise<string>((resolve) => server!.onMessage(resolve))
    linked.socket.send(linked.session.send.encrypt(Buffer.from('{"id":"1","method":"x"}')))
    expect(await received).toBe('{"id":"1","method":"x"}')

    const frame = nextFrame(linked)
    server!.send('{"channel":"phone.changed","sequence":1,"data":{}}')
    server!.send('{"channel":"thread.event","sequence":2,"data":{}}')
    // The phone never hears its own pairing state.
    expect(await frame).toBe('{"channel":"thread.event","sequence":2,"data":{}}')

    // Nor does a hidden push use up a number: a gap would make the phone resync everything.
    const bus = new PushBus<PhoneLinkSocket>()
    bus.add(server!)
    const numbered = nextFrame(linked)
    bus.broadcast('phone.changed', access.status())
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: '/repo' })
    expect(await numbered).toBe(
      '{"channel":"skills.changed","sequence":1,"data":{"provider":"codex","projectPath":"/repo"}}',
    )
    // Simulator pushes are desktop-only as well.
    const afterSimulator = nextFrame(linked)
    bus.broadcast('simulator.opened', {
      threadId: 'thread',
      deviceId: 'device',
      platform: 'ios',
      name: 'iPhone',
      openedBy: 'user',
    })
    bus.broadcast('skills.changed', { provider: 'codex', projectPath: '/repo' })
    expect(await afterSimulator).toBe(
      '{"channel":"skills.changed","sequence":2,"data":{"provider":"codex","projectPath":"/repo"}}',
    )
    linked.socket.close()
  })

  it.runIf(process.platform === 'darwin')(
    'pairs and reconnects the native client across a rekey',
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'phone-link-'))
      const mobile = path.resolve(import.meta.dirname, '../../mobile')
      const binary = path.join(dir, 'phone-test')
      const swift = ['LinkClient', 'LinkStore', 'NoiseIK'].map((name) =>
        path.join(mobile, 'modules', 'tastecode-link', 'ios', `${name}.swift`),
      )
      try {
        await promisify(execFile)(
          'xcrun',
          [
            'swiftc',
            '-swift-version',
            '5',
            ...swift,
            path.join(mobile, 'tests', 'PhoneLink.swift'),
            '-o',
            binary,
          ],
          { timeout: 60_000 },
        )
        let received = 0
        const { access, links } = harness({
          onLink: (link) =>
            link.onMessage((text) => {
              received++
              link.send(text)
            }),
        })
        const { pairing, status } = await access.startPairing()
        const payload = payloadOf(pairing.uri)
        const run = promisify(execFile)(binary, [], { timeout: 20_000 })
        run.child.stdin!.end(
          JSON.stringify({
            port: status.port,
            key: Buffer.from(payload.key, 'base64url').toString('base64'),
            secret: payload.secret,
          }),
        )
        await run
        expect(received).toBe(4101)
        expect(links).toHaveLength(2)
        expect(access.status().devices).toHaveLength(1)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    85_000,
  )

  it('lets a paired phone back in without a code and refuses everyone else', async () => {
    const { access } = harness()
    const { pairing, status } = await access.startPairing()
    const payload = payloadOf(pairing.uri)
    const phone = generateNoiseKeyPair()
    const first = await link(status.port, payload.key, phone, {
      v: 1,
      name: 'iPhone',
      pair: payload.secret,
    })
    expect(first.answer).toMatchObject({ ok: true })
    first.socket.close()

    const again = await link(status.port, payload.key, phone, { v: 1, name: 'iPhone' })
    expect(again.answer).toMatchObject({ ok: true, deviceId: first.answer['deviceId'] })
    again.socket.close()

    const stranger = await link(status.port, payload.key, generateNoiseKeyPair(), {
      v: 1,
      name: 'Other',
    })
    expect(stranger.answer).toEqual({ v: 1, ok: false, error: 'not_paired' })
    expect(await stranger.closed).toBe(1008)

    // The code was spent by the first phone.
    const late = await link(status.port, payload.key, generateNoiseKeyPair(), {
      v: 1,
      name: 'Late',
      pair: payload.secret,
    })
    expect(late.answer).toEqual({ v: 1, ok: false, error: 'pairing_expired' })
  })

  it('refuses connections a browser page could open', async () => {
    const { access } = harness()
    const { pairing, status } = await access.startPairing()
    const payload = payloadOf(pairing.uri)
    await expect(
      link(
        status.port,
        payload.key,
        generateNoiseKeyPair(),
        { v: 1, name: 'Page', pair: payload.secret },
        { Origin: 'https://example.com' },
      ),
    ).rejects.toThrow(/403/)
  })

  it('refuses a request target that does not parse instead of throwing', async () => {
    const { access } = harness()
    const { status } = await access.startPairing()
    const socket = connect(status.port, '127.0.0.1')
    const answer = new Promise<string>((resolve, reject) => {
      let received = ''
      socket.on('data', (chunk: Buffer) => (received += chunk.toString()))
      socket.once('close', () => resolve(received))
      socket.once('error', reject)
    })
    socket.write(
      [
        'GET // HTTP/1.1',
        'Host: 127.0.0.1',
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        '',
        '',
      ].join('\r\n'),
    )
    expect(await answer).toMatch(/^HTTP\/1\.1 403 /)
  })

  it('keeps no large message of a sender that has proven no key', async () => {
    const { access } = harness()
    await access.setEnabled(true)
    const socket = connect(access.status().port, '127.0.0.1')
    const closed = new Promise<void>((resolve) => socket.on('close', () => resolve()))
    socket.on('error', () => undefined)
    await once(socket, 'connect')
    const key = randomBytes(16).toString('base64')
    socket.write(
      `GET /link HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n\r\n`,
    )
    await once(socket, 'data')
    // A frame announced with 60 MB, and only the start of it: nothing ever says it is whole.
    const header = Buffer.alloc(14)
    header[0] = 0x82
    header[1] = 0x80 | 127
    header.writeBigUInt64BE(60_000_000n, 2)
    socket.write(header)
    socket.write(Buffer.alloc(256 * 1_024))
    await closed
  }, 5_000)

  it('takes a long message of a paired phone whole', async () => {
    const { access, links } = harness()
    const { pairing, status } = await access.startPairing()
    const { key, secret } = payloadOf(pairing.uri)
    const linked = await link(status.port, key, generateNoiseKeyPair(), {
      v: 1,
      name: 'Phone',
      pair: secret,
    })
    const heard = new Promise<string>((resolve) => links[0]!.onMessage(resolve))
    const picture = 'p'.repeat(2_000_000)
    linked.socket.send(linked.session.send.encrypt(Buffer.from(picture)))
    expect((await heard).length).toBe(picture.length)
  })

  it('closes a removed phone and does not let it back in', async () => {
    const { access, links } = harness()
    const { pairing, status } = await access.startPairing()
    const payload = payloadOf(pairing.uri)
    const phone = generateNoiseKeyPair()
    const linked = await link(status.port, payload.key, phone, {
      v: 1,
      name: 'iPhone',
      pair: payload.secret,
    })
    const deviceId = String(linked.answer['deviceId'])
    access.removeDevice(deviceId)
    await linked.closed
    expect(links[0]?.readyState).toBe(3)
    expect(access.status().devices).toEqual([])
    const again = await link(status.port, payload.key, phone, { v: 1, name: 'iPhone' })
    expect(again.answer).toMatchObject({ ok: false, error: 'not_paired' })
  })

  it('closes every link when turned off and keeps the phone paired', async () => {
    const { access } = harness()
    const { pairing, status } = await access.startPairing()
    const payload = payloadOf(pairing.uri)
    const linked = await link(status.port, payload.key, generateNoiseKeyPair(), {
      v: 1,
      name: 'iPhone',
      pair: payload.secret,
    })
    const off = await access.setEnabled(false)
    await linked.closed
    expect(off).toMatchObject({ enabled: false, listening: false })
    expect(off.devices).toEqual([expect.objectContaining({ name: 'iPhone', connected: false })])
  })

  it('drops a link whose frame fails authentication', async () => {
    const { access, links } = harness()
    const { pairing, status } = await access.startPairing()
    const payload = payloadOf(pairing.uri)
    const linked = await link(status.port, payload.key, generateNoiseKeyPair(), {
      v: 1,
      name: 'iPhone',
      pair: payload.secret,
    })
    const forged = linked.session.send.encrypt(Buffer.from('{}'))
    forged[forged.length - 1]! ^= 1
    linked.socket.send(forged)
    await linked.closed
    expect(links[0]?.readyState).toBe(3)
  })
})

describe('phone access in a build without it', () => {
  // Access on and one paired phone, as a build that offers it keeps them.
  const leftOn = JSON.stringify({
    version: 2,
    enabled: true,
    devices: [{ id: 'd1', name: 'iPhone', publicKey: 'A'.repeat(43), pairedAt: 1 }],
  })

  it('is part of every build unless HARNESS_PHONE_ACCESS is exactly 0', () => {
    expect(phoneAccessAvailable({})).toBe(true)
    expect(phoneAccessAvailable({ HARNESS_PHONE_ACCESS: '1' })).toBe(true)
    expect(phoneAccessAvailable({ HARNESS_PHONE_ACCESS: '' })).toBe(true)
    expect(phoneAccessAvailable({ HARNESS_PHONE_ACCESS: '0' })).toBe(false)
  })

  it('opens nothing by itself after an update, and keeps the phones paired', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen')
    // What a build that offered phone access to developers only left behind.
    const { version: _, ...old } = JSON.parse(leftOn)
    const { access } = harness({ stored: JSON.stringify(old) })
    await access.resume()
    expect(listen).not.toHaveBeenCalled()
    expect(access.status()).toMatchObject({ enabled: false, devices: [{ id: 'd1' }] })

    // Turned on here, it stays on over a restart.
    const fresh = harness()
    await fresh.access.setEnabled(true)
    await fresh.access.close()
    const again = harness({ stored: fresh.state.value ?? '' })
    await again.access.resume()
    expect(again.access.status()).toMatchObject({ enabled: true, listening: true })
  })

  it('never opens the listener, even when an earlier build left access on', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen')
    const { access, state, keyWrites } = harness({ available: false, stored: leftOn })

    await expect(access.resume()).rejects.toThrow(PHONE_ACCESS_UNAVAILABLE)
    await expect(access.setEnabled(true)).rejects.toThrow(PHONE_ACCESS_UNAVAILABLE)
    await expect(access.startPairing()).rejects.toThrow(PHONE_ACCESS_UNAVAILABLE)

    expect(listen).not.toHaveBeenCalled()
    // No phone link key is read or made, so nothing touches the keychain either.
    expect(keyWrites).toEqual([])
    // The refusals change nothing a later dev build would read.
    expect(state.value).toBe(leftOn)
    expect(access.status()).toEqual({
      available: false,
      enabled: false,
      listening: false,
      port: 0,
      serverName: 'Studio Mac',
      addresses: [],
      devices: [{ id: 'd1', name: 'iPhone', pairedAt: 1, connected: false }],
    })
  })

  it('still turns access off, cancels a code and forgets a phone', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen')
    const { access, state, changes } = harness({ available: false, stored: leftOn })

    expect(await access.cancelPairing()).toMatchObject({ available: false, listening: false })
    expect(access.removeDevice('d1').devices).toEqual([])
    const off = await access.setEnabled(false)
    expect(off).toMatchObject({ available: false, enabled: false, listening: false })
    expect(JSON.parse(state.value ?? '')).toEqual({ version: 2, enabled: false, devices: [] })
    expect(changes.every((status) => status.available === false && !status.listening)).toBe(true)
    expect(listen).not.toHaveBeenCalled()
  })

  it('says it is available when it is, and only then listens', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen')
    const { access } = harness()
    expect(access.status()).toMatchObject({ available: true, listening: false })
    const { status } = await access.startPairing()
    expect(status).toMatchObject({ available: true, enabled: true, listening: true })
    expect(listen).toHaveBeenCalledTimes(1)
  })
})

describe('phone addresses', () => {
  it('offers the local name, then LAN, then tailnet addresses', () => {
    const interfaces = {
      ...lanInterfaces(),
      utun4: [
        {
          address: '100.101.102.103',
          netmask: '255.255.255.255',
          family: 'IPv4' as const,
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: '100.101.102.103/32',
        },
      ],
      en5: [
        {
          address: '203.0.113.9',
          netmask: '255.255.255.0',
          family: 'IPv4' as const,
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: '203.0.113.9/24',
        },
      ],
    }
    expect(phoneAddresses(interfaces, 'Studio-Mac.local')).toEqual([
      { host: 'Studio-Mac.local', kind: 'hostname' },
      { host: '192.168.1.20', kind: 'lan' },
      { host: '100.101.102.103', kind: 'tailscale' },
    ])
  })

  it('tells Tailscale from a mobile modem, and tries what may be inside the computer last', () => {
    const at = (address: string, netmask: string) => [
      { address, netmask, family: 'IPv4' as const, mac: '', internal: false, cidr: null },
    ]
    expect(
      phoneAddresses(
        {
          'vEthernet (Lab)': at('172.20.16.1', '255.255.240.0'),
          Cellular: at('100.72.10.4', '255.255.255.248'),
          Tailscale: at('100.101.102.103', '255.255.255.255'),
          'Wi-Fi': at('192.168.1.20', '255.255.255.0'),
        },
        'studio',
      ),
    ).toEqual([
      { host: 'studio.local', kind: 'hostname' },
      { host: '192.168.1.20', kind: 'lan' },
      { host: '100.101.102.103', kind: 'tailscale' },
      { host: '172.20.16.1', kind: 'lan' },
    ])
  })

  it('takes no network that only exists inside the computer for one', async () => {
    const at = (address: string) => [{ ...lanInterfaces().en0[0]!, address }]
    const inside = {
      'vEthernet (WSL (Hyper-V firewall))': at('172.28.64.1'),
      'vEthernet (Default Switch)': at('172.17.0.1'),
      'VMware Network Adapter VMnet8': at('192.168.80.1'),
      docker0: at('172.18.0.1'),
      'br-1f2e3d4c5b6a': at('172.19.0.1'),
    }
    expect(phoneAddresses(inside, 'studio')).toEqual([])
    expect(phoneAddresses({ ...inside, 'br-lan': at('192.168.1.1') }, 'studio')).toEqual([
      { host: 'studio.local', kind: 'hostname' },
      { host: '192.168.1.1', kind: 'lan' },
    ])
    const { access } = harness({ networkInterfaces: () => inside })
    await expect(access.startPairing()).rejects.toThrow(/not on a network/)
  })

  it('tells when an address comes or goes, and a code already on screen stays good', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      let tailscale = false
      const { access, changes } = harness({
        networkInterfaces: () => ({
          ...lanInterfaces(),
          ...(tailscale
            ? {
                utun4: [
                  {
                    ...lanInterfaces().en0[0]!,
                    address: '100.101.102.103',
                    netmask: '255.255.255.255',
                  },
                ],
              }
            : {}),
        }),
      })
      const first = await access.startPairing()
      expect(payloadOf(first.pairing.uri).hosts).not.toContain('100.101.102.103')
      const before = changes.length
      vi.advanceTimersByTime(ADDRESS_CHECK_MS * 3)
      expect(changes).toHaveLength(before)

      tailscale = true
      vi.advanceTimersByTime(ADDRESS_CHECK_MS)
      expect(changes).toHaveLength(before + 1)
      expect(changes.at(-1)?.addresses).toContainEqual({
        host: '100.101.102.103',
        kind: 'tailscale',
      })
      const second = await access.startPairing()
      expect(payloadOf(second.pairing.uri).hosts).toContain('100.101.102.103')

      // The phone read the first code just before it was replaced. One of them pairs one phone.
      const old = payloadOf(first.pairing.uri)
      const late = await link(first.status.port, old.key, generateNoiseKeyPair(), {
        v: 1,
        name: 'Late',
        pair: old.secret,
      })
      expect(late.answer).toMatchObject({
        ok: true,
        hosts: expect.arrayContaining(['100.101.102.103']),
      })
      const other = await link(first.status.port, old.key, generateNoiseKeyPair(), {
        v: 1,
        name: 'Other',
        pair: payloadOf(second.pairing.uri).secret,
      })
      expect(other.answer).toMatchObject({ ok: false, error: 'pairing_expired' })

      tailscale = false
      vi.advanceTimersByTime(ADDRESS_CHECK_MS)
      expect(changes.at(-1)?.addresses.some(({ kind }) => kind === 'tailscale')).toBe(false)
      await access.setEnabled(false)
      const off = changes.length
      tailscale = true
      vi.advanceTimersByTime(ADDRESS_CHECK_MS * 2)
      expect(changes).toHaveLength(off)
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers only private, tailnet and loopback peers', () => {
    expect(isReachableAddress('192.168.0.4')).toBe(true)
    expect(isReachableAddress('::ffff:10.1.2.3')).toBe(true)
    expect(isReachableAddress('172.20.0.1')).toBe(true)
    expect(isReachableAddress('100.64.1.1')).toBe(true)
    expect(isReachableAddress('127.0.0.1')).toBe(true)
    expect(isReachableAddress('fe80::1')).toBe(true)
    expect(isReachableAddress('172.32.0.1')).toBe(false)
    expect(isReachableAddress('8.8.8.8')).toBe(false)
    expect(isReachableAddress('2001:db8::1')).toBe(false)
  })
})

describe('what a phone may ask', () => {
  it('leaves unapproved programs and device controls to the computer', () => {
    // A new method is for the computer until someone lists it for phones; these stay there.
    const kept = [
      /^(?:auth|connections|fleet|harnesses|phone|computerUse|simulator|preview|browser|chatImport|voice|client|app)\./,
      /^providers\.(?!list$|roster$)/,
      /^accounts\.(?!list$|setActive$)/,
      /^mcp\.(?!list$|reconnect$|add$|update$|remove$|removeInherited$|reload$|startOAuth$|cancelOAuth$|signOut$)/,
      /^usage\.(?!summary$|history$|resetHistory$)/,
      /^skills\.(?!list$|setEnabled$|installFromFolder$)/,
      /^schedules\.webhook$/,
    ]
    const exceptions = new Set<string>([
      ...agentMethods,
      'auth.status',
      'connections.list',
      'connections.models',
      'phone.leave',
    ])
    for (const method of PHONE_METHODS) {
      expect(Object.keys(methods)).toContain(method)
      if (!exceptions.has(method))
        expect(
          kept.filter((rule) => rule.test(method)),
          method,
        ).toEqual([])
    }
  })
})

it.each(['remove', 'disable'])(
  'closes links before a failed %s save and retries',
  async (action) => {
    let fail = false
    const { access, links, state } = harness({
      beforeSave: () => {
        if (fail) {
          expect(links.every((link) => link.readyState === 3)).toBe(true)
          throw Error('disk full')
        }
      },
    })
    const { status, pairing } = await access.startPairing()
    const payload = payloadOf(pairing.uri)
    const phone = generateNoiseKeyPair()
    const first = await link(status.port, payload.key, phone, {
      v: 1,
      name: 'phone',
      pair: payload.secret,
    })
    const second = await link(status.port, payload.key, phone, { v: 1, name: 'phone' })
    fail = true
    if (action === 'remove') {
      expect(() => access.removeDevice(String(first.answer.deviceId))).toThrow('Could not save')
      const denied = await link(status.port, payload.key, phone, { v: 1, name: 'phone' })
      expect(denied.answer.ok).toBe(false)
    } else {
      await expect(access.setEnabled(false)).rejects.toThrow('Could not save')
      expect(access.status().listening).toBe(false)
    }
    await Promise.all([first.closed, second.closed])
    fail = false
    await vi.waitFor(
      () =>
        expect(JSON.parse(state.value!)).toMatchObject(
          action === 'remove' ? { devices: [] } : { enabled: false },
        ),
      { timeout: 3000 },
    )
  },
)
