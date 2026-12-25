import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import {
  askHost,
  binaryFrame,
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
  MessageReader,
  PROGRESS_TIMEOUT_MS,
  sendMessage,
  type DeviceAnswer,
  type DeviceHost,
  type DeviceMessage,
} from './device-link-wire.js'
import {
  generateNoiseKeyPair,
  noisePublicKey,
  NoiseResponder,
  type NoiseKeyPair,
  type NoiseSession,
} from './phone-noise.js'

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
  peers: z.array(StoredPeerSchema),
})
type StoredState = z.infer<typeof StoredStateSchema>

const PairedSchema = z.object({ name: z.string() })

export type DeviceLinkStatus = {
  /** Whether this device accepts connections right now. */
  enabled: boolean
  address: string
  port: number
  peers: Array<{ id: string; name: string; direction: StoredPeer['direction'] }>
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
}

export type DeviceLink = {
  /** Listens again if it was left on. Rejects if it cannot, and may be called again. */
  resume(): Promise<void>
  status(): DeviceLinkStatus
  listen(address: string, port: number): Promise<void>
  /** Stops accepting connections. Paired devices are kept, and `request` still works. */
  disable(): Promise<void>
  /** A code that lets one device send requests here. Replaces the previous one. */
  invite(): string
  cancelInvite(): void
  /** Uses another device's code, so that this one may send requests to it. */
  pair(code: string): Promise<void>
  /** Ends the pairing and anything open with that device. */
  forget(peerId: string): Promise<void>
  request(peerId: string, payload: unknown): Promise<unknown>
  close(): Promise<void>
}

type Listener = { server: Server; address: string; port: number }
type Connection = { socket: WebSocket; publicKey?: string }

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
 * only on the one private address it was given.
 *
 * Trust goes one way: the device that uses an invite may send requests to the
 * device that made it, never the reverse. A request reaches `onRequest` and
 * nothing else; no other server method can be called through this link.
 */
export function createDeviceLink(options: DeviceLinkOptions): DeviceLink {
  const label = cleanName(options.label)
  let state = readState(options.read())
  let identityKey: NoiseKeyPair | undefined
  let listener: Listener | undefined
  let openInvite: { secretHash: Buffer; expiresAt: number } | undefined
  let closed = false
  /** Listening changes run one after another. */
  let listening: Promise<unknown> = Promise.resolve()
  const connections = new Set<Connection>()
  const asking = new Set<{ peerId?: string; controller: AbortController }>()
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
      websockets.handleUpgrade(request, socket, head, serve)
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

  async function stop(target: Listener | undefined): Promise<void> {
    openInvite = undefined
    if (!target) return
    if (listener === target) listener = undefined
    const stopped = new Promise<void>((resolve) => target.server.close(() => resolve()))
    for (const connection of connections) connection.socket.terminate()
    target.server.closeAllConnections()
    await stopped
  }

  /** Takes over from the previous listener only once the new one is up and saved. */
  async function start(address: string, port: number): Promise<void> {
    const next = await bind(address, port)
    try {
      commit({ ...state, enabled: true, address, port: next.port })
    } catch (error) {
      await stop(next)
      throw error
    }
    const previous = listener
    listener = next
    await stop(previous)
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
      !timingSafeEqual(openInvite.secretHash, digest(secret))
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
    return { ok: true, value: { name: label } }
  }

  async function answer(publicKey: string, message: DeviceMessage): Promise<DeviceAnswer> {
    try {
      if (message.type === 'pair') return admit(publicKey, message.secret, message.name)
      // Looked up now, not when the connection opened: it may have been revoked since.
      const peer = incomingPeer(publicKey)
      if (!peer) return NOT_PAIRED
      return { ok: true, value: await options.onRequest(peer.id, message.payload) }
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
  function serve(socket: WebSocket): void {
    const connection: Connection = { socket }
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
      })
      if (!result.ok) throw new DeviceLinkError(result.code, result.message)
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
        if (state.enabled && !listener) await start(state.address, state.port)
      }),

    status: () => ({
      enabled: listener !== undefined,
      address: listener?.address ?? state.address,
      port: listener?.port ?? state.port,
      peers: state.peers.map(({ id, name, direction }) => ({ id, name, direction })),
    }),

    listen: (address, port) =>
      exclusive(async () => {
        requireOpen()
        if (!isDeviceAddress(address)) {
          throw new DeviceLinkError(
            'invalid',
            'Choose a loopback, local network or tailnet IP address of this device',
          )
        }
        if (!Number.isInteger(port) || port < 0 || port > 65_535) {
          throw new DeviceLinkError('invalid', 'Choose a port between 0 and 65535')
        }
        if (listener?.address === address && listener.port === port) return
        await start(address, port)
      }),

    disable: () =>
      exclusive(async () => {
        // Stop first: a failed save must not leave the listener open.
        await stop(listener)
        try {
          if (state.enabled) {
            state = { ...state, enabled: false }
            commit(state)
          }
        } finally {
          options.onChange()
        }
      }),

    invite() {
      requireOpen()
      if (!listener) {
        throw new DeviceLinkError('invalid', 'Turn on device access before inviting a device')
      }
      const secret = randomBytes(32).toString('base64url')
      openInvite = { secretHash: digest(secret), expiresAt: Date.now() + DEVICE_INVITE_TTL_MS }
      return encodeInvite({
        address: listener.address,
        port: listener.port,
        publicKey: identity().publicKey.toString('base64url'),
        secret,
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
      return exclusive(() => stop(listener))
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
