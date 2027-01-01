import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import {
  askHost,
  binaryFrame,
  byName,
  CALL_TIMEOUT_MS,
  Deadline,
  decodeInvite,
  decodeMessage,
  DEVICE_LINK_PATH,
  DEVICE_LINK_PROLOGUE,
  DeviceHostSchema,
  DeviceLinkError,
  DeviceMessageSchema,
  encodeInvite,
  encodeMessage,
  HANDSHAKE_TIMEOUT_MS,
  isDeviceAddress,
  MAX_DEVICE_FRAME_BYTES,
  MAX_OTHER_ADDRESSES,
  MessageReader,
  oneByOne,
  PROGRESS_TIMEOUT_MS,
  sendMessage,
  type DeviceAnswer,
  type DeviceHost,
  type DeviceMessage,
  type NameLookup,
} from './device-link-wire.js'
import {
  generateNoiseKeyPair,
  noisePublicKey,
  NoiseResponder,
  type NoiseKeyPair,
  type NoiseSession,
} from './phone-noise.js'
import { ADDRESS_CHECK_MS, isTailnet, localName, reachableAddresses } from './reachable.js'

export { DeviceLinkError, type DeviceLinkErrorCode } from './device-link-wire.js'

export const DEFAULT_DEVICE_ADDRESS = '127.0.0.1'
export const DEFAULT_DEVICE_PORT = 4319
export const DEVICE_INVITE_TTL_MS = 10 * 60 * 1_000
/** Every open connection counts, whoever it is from and whether or not it has proven a key. */
const MAX_CONNECTIONS = 64

const PeerBase = {
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  pairedAt: z.number().int().nonnegative(),
}
const StoredPeerSchema = z.discriminatedUnion('direction', [
  /** May send requests to this device. */
  z.object({
    ...PeerBase,
    direction: z.literal('incoming'),
    publicKey: DeviceHostSchema.shape.publicKey,
  }),
  /** Accepts requests from this device. */
  z.object({ ...PeerBase, ...DeviceHostSchema.shape, direction: z.literal('outgoing') }),
])
type StoredPeer = z.infer<typeof StoredPeerSchema>
type OutgoingPeer = Extract<StoredPeer, { direction: 'outgoing' }>

const StoredStateSchema = z.object({
  /** What the user chose; `resume` acts on it. Whether it listens now is the server's to say. */
  enabled: z.boolean(),
  address: z.string().refine(isDeviceAddress),
  port: z.number().int().min(0).max(65_535),
  /** Every private address this device has, whichever come and go. `address` is then the first
      of them, which is all a version from before this listens on. */
  auto: z.boolean().optional(),
  peers: z.array(StoredPeerSchema),
})
type StoredState = z.infer<typeof StoredStateSchema>

const PairedSchema = z.object({ name: z.string() })

export type DeviceLinkStatus = {
  /** Whether this device accepts connections right now. */
  enabled: boolean
  address: string
  port: number
  /** Present while it listens on every private address; `addresses` are the ones it has now. */
  auto?: true
  addresses: string[]
  peers: Array<{
    id: string
    name: string
    direction: StoredPeer['direction']
    /** Also set again when a known device uses a new code; it keeps its id then. */
    linkedAt: number
  }>
}

export type DeviceLinkOptions = {
  /** Settings and paired devices. Holds public keys, never a secret. */
  read: () => string | undefined
  write: (value: string) => void
  /** This device's private key. Belongs in the system keychain, apart from the phone link's. */
  keys: { get: () => string | undefined; set: (value: string) => void }
  /** What paired devices see this one called. */
  label: string
  /**
   * Answers a paired device. Its reason only reaches that device when it throws
   * a `DeviceLinkError`; any other error is reported as a plain failure, since
   * its message may name local paths.
   */
  onRequest: (peerId: string, request: unknown) => Promise<unknown>
  /** `status()` changed. */
  onChange: () => void
  /** Where others can reach this device now, best first. */
  addresses?: () => string[]
  /** What this device answers to on its local network, if it has such a name. */
  localName?: () => string | undefined
  /** The addresses another device's local name stands for now. */
  lookup?: NameLookup
}

export type DeviceLink = {
  /** Listens again if it was left on. Rejects if it cannot, and may be called again. */
  resume(): Promise<void>
  status(): DeviceLinkStatus
  /** On one address, or on every private one this device has (`auto`). */
  listen(address: string, port: number): Promise<void>
  /** Stops accepting connections. Paired devices are kept, and `request` still works. */
  disable(): Promise<void>
  /** A code that lets one device send requests here. Replaces the previous one. With `again` it
      is the previous one while that is good, with the addresses this device has by now. */
  invite(again?: boolean): string
  cancelInvite(): void
  /** Uses another device's code, so that this one may send requests to it. */
  pair(code: string): Promise<void>
  /** Ends the pairing and anything open with that device. */
  forget(peerId: string): Promise<void>
  request(peerId: string, payload: unknown): Promise<unknown>
  close(): Promise<void>
}

type Listener = { server: Server; address: string; port: number }
type Connection = { socket: WebSocket; server: Server; publicKey?: string }

const NOT_PAIRED: DeviceAnswer = {
  ok: false,
  code: 'not_paired',
  message: 'The other device no longer accepts requests from this one. Pair them again',
}
const INVITE_INVALID: DeviceAnswer = {
  ok: false,
  code: 'invite_invalid',
  message: 'This invite was already used or has expired. Create a new one on the other device',
}

/**
 * The link between a user's own computers. Off until `listen`, then it answers
 * only on the one private address it was given or, on `auto`, on each private
 * address this device has: its local network and its tailnet, never a public one.
 *
 * Trust goes one way: the device that uses an invite may send requests to the
 * device that made it, never the reverse. A request reaches `onRequest` and
 * nothing else; no other server method can be called through this link.
 */
export function createDeviceLink(options: DeviceLinkOptions): DeviceLink {
  const label = cleanName(options.label)
  let state = readState(options.read())
  let identityKey: NoiseKeyPair | undefined
  /** Best address first. More than one only on `auto`, and all on one port. */
  let listeners: Listener[] = []
  /** Set while it listens on `auto`, even with no network to listen on. */
  let watch: ReturnType<typeof setInterval> | undefined
  let openInvite: { secret: string; expiresAt: number } | undefined
  let closed = false
  /** Listening changes run one after another. */
  let listening: Promise<unknown> = Promise.resolve()
  const connections = new Set<Connection>()
  const asking = new Set<{ peerId?: string; controller: AbortController }>()
  const lookup = oneByOne(options.lookup ?? byName)
  const ownAddresses = () =>
    (options.addresses?.() ?? reachableAddresses().map(({ host }) => host)).slice(
      0,
      MAX_OTHER_ADDRESSES + 1,
    )
  const heldAddresses = () => listeners.map(({ address }) => address)
  /** Only where it listens wherever it can be reached; else a new address has nothing on it. */
  const ownName = (): { local?: string } => {
    const local = watch && (options.localName ?? localName)()
    return local ? { local } : {}
  }
  function commit(next: StoredState): void {
    options.write(JSON.stringify(next))
    state = next
  }

  function requireOpen(): void {
    if (closed) throw new DeviceLinkError('closed', 'The device link is closed')
  }

  function identity(): NoiseKeyPair {
    if (identityKey) return identityKey
    const stored = options.keys.get()
    const privateKey = stored === undefined ? undefined : Buffer.from(stored, 'base64url')
    if (privateKey?.length === 32 && privateKey.toString('base64url') === stored) {
      identityKey = { privateKey, publicKey: noisePublicKey(privateKey) }
      return identityKey
    }
    // A new key would silently break every pairing that trusts the old one.
    if (state.peers.length > 0) {
      throw new DeviceLinkError(
        'invalid',
        'The key of this device could not be read. Remove the paired devices to create a new one',
      )
    }
    const generated = generateNoiseKeyPair()
    options.keys.set(generated.privateKey.toString('base64url'))
    identityKey = generated
    return generated
  }

  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = listening.then(work)
    listening = run.catch(() => undefined)
    return run
  }

  async function bind(address: string, port: number): Promise<Listener> {
    // A key that cannot be read should fail here, not in every later handshake.
    identity()
    const server = createServer(
      {
        headersTimeout: HANDSHAKE_TIMEOUT_MS,
        requestTimeout: HANDSHAKE_TIMEOUT_MS,
        connectionsCheckingInterval: HANDSHAKE_TIMEOUT_MS,
      },
      (_request, response) => {
        response.writeHead(404, { connection: 'close' }).end()
      },
    )
    const websockets = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_DEVICE_FRAME_BYTES,
      perMessageDeflate: false,
    })

    server.maxConnections = MAX_CONNECTIONS
    server.on('upgrade', (request, socket, head) => {
      if (!accepts(request)) {
        refuse(socket)
        return
      }
      websockets.handleUpgrade(request, socket, head, (client) => serve(client, server))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) =>
        reject(listenError(error, address, port)),
      )
      server.listen(port, address, resolve)
    })
    server.on('error', () => undefined)
    const bound = server.address()
    return {
      server,
      address,
      port: bound !== null && typeof bound === 'object' ? bound.port : port,
    }
  }

  async function stop(targets: Listener[]): Promise<void> {
    listeners = listeners.filter((one) => !targets.includes(one))
    await Promise.all(
      targets.map(async ({ server }) => {
        const stopped = new Promise<void>((resolve) => server.close(() => resolve()))
        for (const connection of connections) {
          if (connection.server === server) connection.socket.terminate()
        }
        server.closeAllConnections()
        await stopped
      }),
    )
  }

  /** Listens on exactly these addresses. What already does stays as it is, with its connections. */
  async function hold(addresses: string[], port: number): Promise<unknown> {
    const held = listeners.filter((one) => one.port === port && addresses.includes(one.address))
    const made: Listener[] = []
    let failure: unknown
    for (const address of addresses) {
      if (held.some((one) => one.address === address)) continue
      try {
        // Port 0 is any free one; the others take the same.
        made.push(await bind(address, made[0]?.port ?? port))
      } catch (error) {
        failure ??= error
      }
    }
    const gone = listeners.filter((one) => !held.includes(one))
    // Nothing of what was asked for: what was there stays.
    if (addresses.length > 0 && held.length + made.length === 0) throw failure
    listeners = [
      ...addresses.flatMap((address) =>
        [...held, ...made].filter((one) => one.address === address),
      ),
      ...gone,
    ]
    await stop(gone)
    return failure
  }

  function save(port: number, auto: boolean): void {
    const { auto: _, ...kept } = state
    commit({
      ...kept,
      enabled: true,
      address: listeners[0]?.address ?? state.address,
      port: listeners[0]?.port ?? port,
      ...(auto ? { auto } : {}),
    })
  }

  /** Takes over from the previous listener only once the new one is up and saved. */
  async function start(address: string, port: number): Promise<void> {
    const next = await bind(address, port)
    const previous = listeners
    try {
      listeners = [next]
      save(next.port, false)
    } catch (error) {
      listeners = previous
      await stop([next])
      throw error
    }
    clearInterval(watch)
    watch = undefined
    openInvite = undefined
    await stop(previous)
    options.onChange()
  }

  /** Listens wherever this device can be reached, and goes along as its networks change. */
  async function startAuto(port: number, resuming = false): Promise<void> {
    // A key that cannot be read should fail here, also with no network yet.
    identity()
    // Somebody who already has this device's port would look for it in vain on another.
    const ports =
      state.peers.some(({ direction }) => direction === 'incoming') || port === 0
        ? [port]
        : [port, port + 1, port + 2, port + 3].filter((one) => one <= 65_535)
    let failure: unknown
    for (const [index, candidate] of ports.entries()) {
      try {
        await hold(ownAddresses(), candidate)
        break
      } catch (error) {
        if (index < ports.length - 1) continue
        if (!resuming) throw error
        failure = error
      }
    }
    if (!failure) save(port, true)
    openInvite = undefined
    clearInterval(watch)
    let checking = false
    watch = setInterval(() => {
      if (checking) return
      checking = true
      void exclusive(follow).finally(() => (checking = false))
    }, ADDRESS_CHECK_MS)
    watch.unref()
    options.onChange()
    // Left on, so it goes on trying, as while the app it was updated from is still closing.
    if (failure) throw failure
  }

  /** An address that came is listened on; one that went is let go. */
  async function follow(): Promise<void> {
    if (!watch) return
    const before = heldAddresses().join()
    const now = ownAddresses()
    if (now.join() === before) return
    try {
      await hold(now, state.port)
    } catch {
      // None can be listened on yet, as while Windows still sets one up. The next check asks again.
    }
    if (heldAddresses().join() === before) return
    try {
      save(state.port, true)
    } catch {
      // The choice itself is saved; only its first address is older there.
    }
    options.onChange()
  }

  function dropConnections(publicKey: string): void {
    for (const connection of connections) {
      if (connection.publicKey === publicKey) connection.socket.terminate()
    }
  }

  function incomingPeer(publicKey: string | undefined): StoredPeer | undefined {
    return state.peers.find((peer) => peer.direction === 'incoming' && peer.publicKey === publicKey)
  }

  /** Replaces the pairing with the same device, so a device is listed once per direction. */
  function savePeer(peer: StoredPeer): void {
    const known = state.peers.find(
      (other) => other.direction === peer.direction && other.publicKey === peer.publicKey,
    )
    const peers = known
      ? state.peers.map((other) => (other === known ? { ...peer, id: known.id } : other))
      : [...state.peers, peer]
    commit({ ...state, peers })
  }

  function admit(publicKey: string, secret: string, name: string): DeviceAnswer {
    if (
      !openInvite ||
      openInvite.expiresAt <= Date.now() ||
      !timingSafeEqual(digest(openInvite.secret), digest(secret))
    ) {
      return INVITE_INVALID
    }
    savePeer({
      id: randomUUID(),
      name: cleanName(name),
      pairedAt: Date.now(),
      direction: 'incoming',
      publicKey,
    })
    openInvite = undefined
    options.onChange()
    return { ok: true, value: { name: label }, ...here() }
  }

  /** Told with every answer, so the other device finds this one again after either moved. */
  function here(): { at?: string[]; local?: string } {
    return watch && listeners.length > 0 ? { at: heldAddresses(), ...ownName() } : {}
  }

  /** Keeps where a host is reached. Its tailnet address stays known while that is switched off. */
  function learn(peerId: string, at: string[], local = ''): void {
    const peer = state.peers.find((one) => one.id === peerId)
    if (peer?.direction !== 'outgoing') return
    const known = [peer.address, ...(peer.also ?? [])]
    const before = at.some(isTailnet) ? [] : known.filter(isTailnet)
    const [address, ...also] = [...at, ...before]
    const same = [address, ...also].join() === known.join() && local === (peer.local ?? '')
    if (!address || same) return
    const { local: _, ...kept } = peer
    const next = {
      ...kept,
      address,
      also: also.slice(0, MAX_OTHER_ADDRESSES),
      ...(local ? { local } : {}),
    }
    try {
      commit({ ...state, peers: state.peers.map((one) => (one === peer ? next : one)) })
    } catch {
      // The addresses it has still work, or the next answer tells them again.
    }
  }

  async function answer(publicKey: string, message: DeviceMessage): Promise<DeviceAnswer> {
    try {
      if (message.type === 'pair') return admit(publicKey, message.secret, message.name)
      // Looked up now, not when the connection opened: it may have been revoked since.
      const peer = incomingPeer(publicKey)
      if (!peer) return NOT_PAIRED
      const value = await options.onRequest(peer.id, message.payload)
      return { ok: true, value, ...here() }
    } catch (error) {
      return {
        ok: false,
        code: 'failed',
        message:
          error instanceof DeviceLinkError
            ? error.message.slice(0, 2_000)
            : 'The other device could not complete this request',
      }
    }
  }

  /** The host's side of one connection. */
  function serve(socket: WebSocket, server: Server): void {
    const connection: Connection = { socket, server }
    const deadline = new Deadline(() => socket.terminate())
    const responder = new NoiseResponder({
      staticKey: identity(),
      prologue: DEVICE_LINK_PROLOGUE,
    })
    let session: NoiseSession | undefined
    let reader: MessageReader | undefined
    let answered = false

    async function reply(cipher: NoiseSession['send'], pending: Promise<DeviceAnswer>) {
      const result = await pending
      let body: Buffer
      try {
        body = encodeMessage(result)
      } catch {
        body = encodeMessage({
          ok: false,
          code: 'failed',
          message: 'The other device has an answer that is too large to send',
        })
      }
      // Revoked, timed out or gone while the answer was being worked on.
      if (socket.readyState !== socket.OPEN) return
      const progress = () => {
        if (socket.readyState !== socket.CLOSED) deadline.set(PROGRESS_TIMEOUT_MS)
      }
      progress()
      sendMessage(socket, cipher, body, progress)
      socket.close(1000)
    }

    connections.add(connection)
    deadline.set(HANDSHAKE_TIMEOUT_MS)
    socket.on('error', () => socket.terminate())
    socket.on('close', () => {
      deadline.clear()
      connections.delete(connection)
    })
    socket.on('message', (data, isBinary) => {
      // One message per connection. Anything after it is dropped until it closes.
      if (answered) return
      try {
        const frame = binaryFrame(data, isBinary)
        if (!session || !reader) {
          const { remoteStaticKey, payload } = responder.readMessage1(frame)
          if (payload.length > 0) throw new DeviceLinkError('invalid', 'Malformed handshake')
          connection.publicKey = remoteStaticKey.toString('base64url')
          const welcome = responder.writeMessage2(Buffer.alloc(0))
          session = welcome.session
          reader = new MessageReader(session.receive)
          socket.send(welcome.message, { binary: true })
          return
        }
        const publicKey = connection.publicKey ?? ''
        const body = reader.push(frame)
        if (!body && incomingPeer(publicKey)) {
          deadline.set(PROGRESS_TIMEOUT_MS)
          return
        }
        answered = true
        deadline.set(CALL_TIMEOUT_MS)
        // Only a paired device may send more than one record; pairing fits in one.
        const pending = body
          ? answer(publicKey, DeviceMessageSchema.parse(decodeMessage(body)))
          : Promise.resolve(NOT_PAIRED)
        reply(session.send, pending).catch(() => socket.terminate())
      } catch {
        socket.terminate()
      }
    })
  }

  /** Sends one message to a host and returns the value of its answer. */
  async function ask(host: DeviceHost, message: DeviceMessage, peerId?: string): Promise<unknown> {
    const open = { ...(peerId === undefined ? {} : { peerId }), controller: new AbortController() }
    asking.add(open)
    try {
      const result = await askHost({
        host,
        identity: identity(),
        message,
        signal: open.controller.signal,
        lookup,
      })
      if (!result.ok) throw new DeviceLinkError(result.code, result.message)
      if (peerId !== undefined && result.at) learn(peerId, result.at, result.local)
      return result.value
    } finally {
      asking.delete(open)
    }
  }

  function outgoingPeer(peerId: string): OutgoingPeer {
    const peer = state.peers.find((candidate) => candidate.id === peerId)
    if (!peer) throw new DeviceLinkError('not_paired', 'This device is not paired')
    if (peer.direction !== 'outgoing') {
      throw new DeviceLinkError(
        'not_paired',
        `${peer.name} can send requests here, but has not allowed requests from this device`,
      )
    }
    return peer
  }

  return {
    resume: () =>
      exclusive(async () => {
        requireOpen()
        if (!state.enabled || watch || listeners.length > 0) return
        if (state.auto) await startAuto(state.port, true)
        else await start(state.address, state.port)
      }),

    status: () => ({
      enabled: watch !== undefined || listeners.length > 0,
      address: listeners[0]?.address ?? state.address,
      port: listeners[0]?.port ?? state.port,
      ...(watch ? { auto: true as const } : {}),
      addresses: heldAddresses(),
      peers: state.peers.map(({ id, name, direction, pairedAt }) => ({
        id,
        name,
        direction,
        linkedAt: pairedAt,
      })),
    }),

    listen: (address, port) =>
      exclusive(async () => {
        requireOpen()
        if (address !== 'auto' && !isDeviceAddress(address)) {
          throw new DeviceLinkError(
            'invalid',
            'Choose a loopback, local network or tailnet IP address of this device',
          )
        }
        if (!Number.isInteger(port) || port < 0 || port > 65_535) {
          throw new DeviceLinkError('invalid', 'Choose a port between 0 and 65535')
        }
        if (address === 'auto') {
          if (!watch || port !== state.port) await startAuto(port)
          return
        }
        if (!watch && listeners[0]?.address === address && listeners[0].port === port) return
        // The same one is among those it has: let go of it first, or it would be in its own way.
        await stop(listeners.filter((one) => one.address === address && one.port === port))
        await start(address, port)
      }),

    disable: () =>
      exclusive(async () => {
        // Stop first: a failed save must not leave the listener open.
        clearInterval(watch)
        watch = undefined
        openInvite = undefined
        await stop(listeners)
        try {
          if (state.enabled) {
            state = { ...state, enabled: false }
            commit(state)
          }
        } finally {
          options.onChange()
        }
      }),

    invite(again = false) {
      requireOpen()
      const [address, ...also] = heldAddresses()
      if (address === undefined) {
        throw new DeviceLinkError(
          'invalid',
          watch
            ? 'This computer is not on a network. Connect it to your Wi-Fi and try again'
            : 'Turn on device access before inviting a device',
        )
      }
      if (!again || !openInvite || openInvite.expiresAt <= Date.now()) {
        const secret = randomBytes(32).toString('base64url')
        openInvite = { secret, expiresAt: Date.now() + DEVICE_INVITE_TTL_MS }
      }
      return encodeInvite({
        address,
        port: listeners[0]?.port ?? state.port,
        publicKey: identity().publicKey.toString('base64url'),
        ...(also.length > 0 ? { also } : {}),
        ...ownName(),
        secret: openInvite.secret,
      })
    },

    cancelInvite() {
      openInvite = undefined
    },

    async pair(code) {
      requireOpen()
      const { secret, ...host } = decodeInvite(code)
      if (host.publicKey === identity().publicKey.toString('base64url')) {
        throw new DeviceLinkError('invalid', 'This invite is from this device')
      }
      const paired = PairedSchema.parse(await ask(host, { type: 'pair', secret, name: label }))
      requireOpen()
      savePeer({
        ...host,
        id: randomUUID(),
        name: cleanName(paired.name),
        pairedAt: Date.now(),
        direction: 'outgoing',
      })
      options.onChange()
    },

    async forget(peerId) {
      const peer = state.peers.find((candidate) => candidate.id === peerId)
      if (!peer) return
      // Trust ends before the save, so a failed one cannot keep the device connected.
      state = { ...state, peers: state.peers.filter((other) => other !== peer) }
      if (peer.direction === 'incoming') dropConnections(peer.publicKey)
      for (const open of asking) {
        if (open.peerId === peerId) {
          open.controller.abort(new DeviceLinkError('closed', 'The device was removed'))
        }
      }
      try {
        commit(state)
      } finally {
        options.onChange()
      }
    },

    async request(peerId, payload) {
      requireOpen()
      return ask(outgoingPeer(peerId), { type: 'request', payload }, peerId)
    },

    close() {
      closed = true
      for (const { controller } of asking) {
        controller.abort(new DeviceLinkError('closed', 'The device link is closed'))
      }
      clearInterval(watch)
      watch = undefined
      openInvite = undefined
      return exclusive(() => stop(listeners))
    },
  }
}

function readState(value: string | undefined): StoredState {
  try {
    if (value !== undefined) return StoredStateSchema.parse(JSON.parse(value))
  } catch {
    // Unreadable settings trust nobody and stay off.
  }
  return { enabled: false, address: DEFAULT_DEVICE_ADDRESS, port: DEFAULT_DEVICE_PORT, peers: [] }
}

function digest(secret: string): Buffer {
  return createHash('sha256').update(secret).digest()
}

/** Control and direction characters could make one device's name read as another's. */
function cleanName(name: string): string {
  return (
    name
      .replace(/[\p{C}\s]+/gu, ' ')
      .trim()
      .slice(0, 80)
      .trim() || 'Computer'
  )
}

function accepts(request: IncomingMessage): boolean {
  // A browser always sends Origin and a device never does, so no page can get here.
  return (
    request.url === DEVICE_LINK_PATH &&
    request.headers.origin === undefined &&
    isDeviceAddress(request.socket.remoteAddress ?? '')
  )
}

function refuse(socket: Duplex): void {
  // Node hands an upgraded socket over without an error listener.
  socket.on('error', () => socket.destroy())
  socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n', () => socket.destroy())
}

function listenError(error: NodeJS.ErrnoException, address: string, port: number): DeviceLinkError {
  if (error.code === 'EADDRINUSE') {
    return new DeviceLinkError('invalid', `Port ${port} is already in use on ${address}`)
  }
  if (error.code === 'EADDRNOTAVAIL') {
    return new DeviceLinkError('invalid', `This device does not have the address ${address} now`)
  }
  return new DeviceLinkError(
    'invalid',
    `Device access could not start on ${address}:${port} (${error.code ?? 'unknown error'})`,
  )
}
