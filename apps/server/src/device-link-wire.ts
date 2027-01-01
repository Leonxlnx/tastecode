import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { WebSocket, type RawData } from 'ws'
import { z } from 'zod'
import { NoiseInitiator, type CipherState, type NoiseKeyPair } from './phone-noise.js'

/**
 * The wire between two paired computers. It uses the phone link's Noise IK
 * handshake, but nothing else of it: another prologue, another path, other
 * keys. A phone cannot complete this handshake and a computer cannot complete
 * the phone's.
 *
 * One connection carries one question and its answer, then closes:
 *
 *   controller -> host   handshake message 1 (empty)
 *   controller <- host   handshake message 2 (empty)
 *   controller -> host   one encrypted message: pair or request
 *   controller <- host   one encrypted answer
 *
 * Message 1 can be replayed, so the host acts on nothing before the encrypted
 * message, which proves the sender holds this session's fresh keys.
 */

/** Names the version and who may ask whom. Both sides must agree or the handshake fails. */
export const DEVICE_LINK_PROLOGUE = Buffer.from('syntax-device-link/1 controller>host')
export const DEVICE_LINK_PATH = '/device-link/1'
/** One WebSocket frame holds one Noise record, so an unproven sender can cost at most this. */
export const MAX_DEVICE_FRAME_BYTES = 65_535
/** The largest question or answer, as JSON. */
export const MAX_DEVICE_MESSAGE_BYTES = 8 * 1024 * 1024
const CHUNK_BYTES = 64_000

/** How long one address may take before the next is tried beside it. */
const NEXT_ADDRESS_MS = 250
/** How long the addresses may take before the host is also looked for by its name. */
const BY_NAME_MS = 1_000
/** To connect and prove both keys. */
export const HANDSHAKE_TIMEOUT_MS = 5_000
/** Between two records of a message that is under way. */
export const PROGRESS_TIMEOUT_MS = 10_000
/** How long the host may work on an answer. Above the 15 s a caller may take. */
export const CALL_TIMEOUT_MS = 20_000
/** Outlasts the host's own limit, so an answer given just in time still arrives. */
const ANSWER_TIMEOUT_MS = CALL_TIMEOUT_MS + 5_000

const INVITE_PREFIX = 'syntax-device-1.'
const EMPTY = Buffer.alloc(0)
const utf8 = new TextDecoder('utf-8', { fatal: true })

export type DeviceLinkErrorCode =
  /** The input cannot be used as given. */
  | 'invalid'
  /** The request never left this device; sending it again is safe. */
  | 'unreachable'
  /** The request was sent but no answer came back; it may or may not have run. */
  | 'lost'
  /** The other device does not accept this one, or the peer is not known here. */
  | 'not_paired'
  /** The invite was used, cancelled, replaced or has expired. */
  | 'invite_invalid'
  /** The other device ran the request and reported a failure. */
  | 'failed'
  /** This link was closed, or the peer was removed while a request was open. */
  | 'closed'

/** Its message never holds a key or invite, so it can be shown and sent to a paired device. */
export class DeviceLinkError extends Error {
  override name = 'DeviceLinkError'
  readonly code: DeviceLinkErrorCode

  constructor(code: DeviceLinkErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

const reachable = new BlockList()
reachable.addSubnet('127.0.0.0', 8, 'ipv4')
reachable.addSubnet('10.0.0.0', 8, 'ipv4')
reachable.addSubnet('172.16.0.0', 12, 'ipv4')
reachable.addSubnet('192.168.0.0', 16, 'ipv4')
// Tailnet addresses; Tailscale's IPv6 range is inside fc00::/7.
reachable.addSubnet('100.64.0.0', 10, 'ipv4')
reachable.addAddress('::1', 'ipv6')
reachable.addSubnet('fc00::', 7, 'ipv6')

/** Loopback, LAN or tailnet, as a plain IP. Names, wildcards and public addresses are not. */
export function isDeviceAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 0 || address.includes('%')) return false
  return reachable.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

/** A computer has one or two networks and a tailnet; the rest are its virtual machines'. */
export const MAX_OTHER_ADDRESSES = 7

const PublicKeySchema = z.string().regex(/^[\w-]{43}$/)
/** The name a computer answers to on its own network, so never one to ask the internet for. */
const LocalNameSchema = z.string().regex(/^[A-Za-z0-9-]{1,63}\.local$/)

export const DeviceHostSchema = z.object({
  address: z.string().refine(isDeviceAddress),
  port: z.number().int().min(1).max(65_535),
  publicKey: PublicKeySchema,
  /** Its other addresses, tried after that one. A version without them uses the first alone. */
  also: z.array(z.string().refine(isDeviceAddress)).max(MAX_OTHER_ADDRESSES).optional(),
  /** Finds it again when it has another address since. A version without it ignores this. */
  local: LocalNameSchema.optional(),
})
/** Where a host listens, and the only key it may answer with. */
export type DeviceHost = z.infer<typeof DeviceHostSchema>

const InviteSchema = DeviceHostSchema.extend({ secret: PublicKeySchema })
export type DeviceInvite = z.infer<typeof InviteSchema>

export function encodeInvite(invite: DeviceInvite): string {
  return INVITE_PREFIX + Buffer.from(JSON.stringify(invite)).toString('base64url')
}

export function decodeInvite(code: string): DeviceInvite {
  // A code copied from a chat or terminal can come with line breaks in it.
  const compact = code.slice(0, 4_096).replace(/\s+/g, '')
  try {
    if (!compact.startsWith(INVITE_PREFIX)) throw new Error('prefix')
    const json = Buffer.from(compact.slice(INVITE_PREFIX.length), 'base64url')
    return InviteSchema.parse(JSON.parse(utf8.decode(json)))
  } catch {
    throw new DeviceLinkError('invalid', 'This is not a valid device invite')
  }
}

export const DeviceMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('pair'),
    secret: z.string().max(64),
    name: z.string().max(400),
  }),
  z.object({ type: z.literal('request'), payload: z.unknown().optional() }),
])
export type DeviceMessage = z.infer<typeof DeviceMessageSchema>

const DeviceAnswerSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    value: z.unknown().optional(),
    /** Where the host is reached now, when that is its own to choose. */
    at: z
      .array(z.string().refine(isDeviceAddress))
      .min(1)
      .max(MAX_OTHER_ADDRESSES + 1)
      .optional(),
    local: LocalNameSchema.optional(),
  }),
  z.object({
    ok: z.literal(false),
    code: z.enum(['not_paired', 'invite_invalid', 'failed']),
    message: z.string().max(2_000),
  }),
])
export type DeviceAnswer = z.infer<typeof DeviceAnswerSchema>

export function encodeMessage(message: DeviceMessage | DeviceAnswer): Buffer {
  let body: Buffer
  try {
    body = Buffer.from(JSON.stringify(message))
  } catch {
    throw new DeviceLinkError('invalid', 'This cannot be sent to another device')
  }
  if (body.length > MAX_DEVICE_MESSAGE_BYTES) {
    throw new DeviceLinkError('invalid', 'This is too large to send to another device')
  }
  return body
}

export function decodeMessage(body: Buffer): unknown {
  return JSON.parse(utf8.decode(body))
}

/**
 * Sends one message as encrypted records. Each starts with a byte that says
 * whether it is the last, so a cut-off message never reads as a complete one.
 */
export function sendMessage(
  socket: WebSocket,
  cipher: CipherState,
  body: Buffer,
  onProgress: () => void,
): void {
  for (let offset = 0; offset < body.length; offset += CHUNK_BYTES) {
    const last = offset + CHUNK_BYTES >= body.length
    const record = Buffer.concat([
      Buffer.from([last ? 1 : 0]),
      body.subarray(offset, offset + CHUNK_BYTES),
    ])
    socket.send(cipher.encrypt(record), { binary: true }, (error) => {
      if (!error) onProgress()
    })
  }
}

/** Rebuilds one message from its records. Throws on anything the sender above never produces. */
export class MessageReader {
  #cipher: CipherState
  #chunks: Buffer[] = []
  #length = 0

  constructor(cipher: CipherState) {
    this.#cipher = cipher
  }

  /** The whole message once its last record arrives. */
  push(frame: Buffer): Buffer | undefined {
    const record = this.#cipher.decrypt(frame)
    const last = record[0] === 1
    const chunk = record.subarray(1)
    // Only the last record may be short, so a message has a bounded number of them.
    if (!last && (record[0] !== 0 || chunk.length !== CHUNK_BYTES)) {
      throw new DeviceLinkError('invalid', 'Malformed device message')
    }
    this.#length += chunk.length
    if (this.#length > MAX_DEVICE_MESSAGE_BYTES) {
      throw new DeviceLinkError('invalid', 'Device message too large')
    }
    this.#chunks.push(chunk)
    return last ? Buffer.concat(this.#chunks) : undefined
  }
}

export function binaryFrame(data: RawData, isBinary: boolean): Buffer {
  if (!isBinary || !Buffer.isBuffer(data)) {
    throw new DeviceLinkError('invalid', 'Malformed device message')
  }
  return data
}

/** One timer that is moved forward as a connection makes progress. */
export class Deadline {
  #expire: () => void
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(expire: () => void) {
    this.#expire = expire
  }

  set(ms: number): void {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(this.#expire, ms)
  }

  clear(): void {
    clearTimeout(this.#timer)
  }
}

/** The addresses behind a local name; rejects or is empty when nobody answers to it. */
export type NameLookup = (name: string) => Promise<string[]>

/** Asks the computer's own network, as for a printer; what is not on one is no answer. */
export const byName: NameLookup = async (name) =>
  (await lookup(name, { family: 4, all: true })).map(({ address }) => address)

/** An answer is kept this many times as long as it took, so a slow one is rarely asked for. */
const KEPT_TIMES = 20
const MAX_KEPT_MS = 60_000

/**
 * Asks for one name after another, and for none again right after a slow answer. Nobody answers
 * for a computer that is off, which takes seconds and cannot be stopped, and Node asks for two
 * names at a time in the whole server: more of these would hold up every other request in it.
 */
export function oneByOne(ask: NameLookup): NameLookup {
  const asked = new Map<string, { answer: Promise<string[]>; until: number }>()
  let last: Promise<unknown> = Promise.resolve()
  return (name) => {
    const before = asked.get(name)
    if (before && performance.now() < before.until) return before.answer
    const answer = last.then(async () => {
      const began = performance.now()
      const addresses = await ask(name).catch(() => [])
      const now = performance.now()
      entry.until = now + Math.min((now - began) * KEPT_TIMES, MAX_KEPT_MS)
      return addresses
    })
    const entry = { answer, until: Infinity }
    asked.set(name, entry)
    last = answer
    return answer
  }
}

/**
 * Asks a host one thing over a connection of its own. Its addresses are tried in
 * order, the next beside a slow one, and the first to answer is used. When none
 * does, its name is asked for the address it has by now. Nothing is
 * sent before the host proves it holds the key it was paired with, and only ever
 * over that one connection, so nothing runs twice. Aborting rejects with the
 * signal's reason.
 */
export function askHost(options: {
  host: DeviceHost
  identity: NoiseKeyPair
  message: DeviceMessage
  signal: AbortSignal
  lookup: NameLookup
}): Promise<DeviceAnswer> {
  const { host, identity, signal } = options
  const body = encodeMessage(options.message)
  return new Promise((resolve, reject) => {
    const known = new Set([host.address, ...(host.also ?? [])])
    const waiting = [...known]
    const trying = new Map<WebSocket, Deadline>()
    /** Not asked for yet. */
    let name = host.local
    let looking: ReturnType<typeof setTimeout> | undefined
    let next: ReturnType<typeof setTimeout> | undefined
    /** One has proven to be the host; no other is tried. */
    let chosen = false
    let settled = false

    const drop = (socket: WebSocket) => {
      trying.get(socket)?.clear()
      trying.delete(socket)
      socket.terminate()
    }
    const finish = (settle: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(next)
      clearTimeout(looking)
      signal.removeEventListener('abort', abort)
      for (const socket of trying.keys()) drop(socket)
      settle()
    }
    const abort = () => finish(() => reject(signal.reason))

    const tryNext = () => {
      clearTimeout(next)
      const address = waiting.shift()
      if (address === undefined) {
        if (name !== undefined) return findByName(name)
        if (trying.size > 0 || looking !== undefined) return
        finish(() =>
          reject(
            new DeviceLinkError(
              'unreachable',
              'The other device could not be reached. Check that it is on, that device access is on there and no firewall blocks it, and that both run the same version. If it joined another network since, link it again with a new code',
            ),
          ),
        )
        return
      }
      if (waiting.length > 0) next = setTimeout(tryNext, NEXT_ADDRESS_MS)
      else if (name !== undefined) next = setTimeout(tryNext, BY_NAME_MS)
      connect(address)
    }

    const findByName = (local: string) => {
      name = undefined
      const found = (addresses: string[]) => {
        if (looking === undefined) return
        clearTimeout(looking)
        looking = undefined
        if (settled || chosen) return
        const others = addresses.filter((one) => isDeviceAddress(one) && !known.has(one))
        waiting.push(...others.slice(0, MAX_OTHER_ADDRESSES + 1))
        tryNext()
      }
      looking = setTimeout(() => found([]), HANDSHAKE_TIMEOUT_MS)
      options.lookup(local).then(found, () => found([]))
    }

    const connect = (address: string) => {
      const name = address.includes(':') ? `[${address}]` : address
      const socket = new WebSocket(`ws://${name}:${host.port}${DEVICE_LINK_PATH}`, {
        maxPayload: MAX_DEVICE_FRAME_BYTES,
        perMessageDeflate: false,
      })
      const initiator = new NoiseInitiator({
        staticKey: identity,
        remoteStaticKey: Buffer.from(host.publicKey, 'base64url'),
        prologue: DEVICE_LINK_PROLOGUE,
      })
      let reader: MessageReader | undefined

      const fail = () => {
        if (settled || !trying.has(socket)) return
        drop(socket)
        if (!reader) return tryNext()
        finish(() =>
          reject(
            new DeviceLinkError(
              'lost',
              'The connection to the other device was lost before it answered',
            ),
          ),
        )
      }
      const deadline = new Deadline(fail)
      trying.set(socket, deadline)

      deadline.set(HANDSHAKE_TIMEOUT_MS)
      socket.on('error', fail)
      socket.on('close', fail)
      socket.on('open', () => {
        if (trying.has(socket)) socket.send(initiator.writeMessage1(EMPTY), { binary: true })
      })
      socket.on('message', (data, isBinary) => {
        if (settled || !trying.has(socket)) return
        try {
          const frame = binaryFrame(data, isBinary)
          if (!reader) {
            const { payload, session } = initiator.readMessage2(frame)
            if (payload.length > 0) throw new DeviceLinkError('invalid', 'Malformed handshake')
            // This is the one: the others are let go before anything is sent.
            clearTimeout(next)
            chosen = true
            waiting.length = 0
            for (const other of trying.keys()) if (other !== socket) drop(other)
            reader = new MessageReader(session.receive)
            const progress = () => {
              if (!settled) deadline.set(ANSWER_TIMEOUT_MS)
            }
            progress()
            sendMessage(socket, session.send, body, progress)
            return
          }
          const answer = reader.push(frame)
          if (!answer) {
            deadline.set(ANSWER_TIMEOUT_MS)
            return
          }
          const parsed = DeviceAnswerSchema.parse(decodeMessage(answer))
          finish(() => resolve(parsed))
        } catch {
          fail()
        }
      })
    }

    signal.addEventListener('abort', abort)
    if (signal.aborted) abort()
    else tryNext()
  })
}
