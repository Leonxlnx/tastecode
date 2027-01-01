import { PHONE_CHANNELS, publicPhoneFrame } from './phone-policy.js'
export { PHONE_CHANNELS, PHONE_METHODS } from './phone-policy.js'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { isIPv4, isIPv6 } from 'node:net'
import os, { type NetworkInterfaceInfo } from 'node:os'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { z } from 'zod'
import {
  methods,
  PHONE_LINK_PATH,
  PHONE_LINK_VERSION,
  PHONE_PAIRING_SCHEME,
  type PhoneAccessStatus,
  type PhoneAddress,
  type PhoneDevice,
  type PhonePairing,
  type PhonePairingPayload,
  PRODUCT_NAME,
} from '@harness/contracts'
import {
  generateNoiseKeyPair,
  MAX_PHONE_WIRE_BYTES,
  noisePublicKey,
  NoiseResponder,
  type CipherState,
  type NoiseKeyPair,
} from './phone-noise.js'
import { removalProof, type AlertVault, type Subscription } from './push-alerts-phone.js'
import { PhoneReplay, PhoneWriter, unpackReads } from './phone-transport.js'
import type { PushSocket } from './push-bus.js'
import {
  ADDRESS_CHECK_MS,
  inRange,
  isPrivateLan,
  isTailnet,
  localName,
  reachableAddresses,
  type NetworkInterfaces,
} from './reachable.js'

export const DEFAULT_PHONE_PORT = 4317
/**
 * Every build offers phone access, off until the person turns it on in Settings › Phone.
 * This variable set to exactly `0` takes it out of a build.
 */
export const PHONE_ACCESS_ENV = 'HARNESS_PHONE_ACCESS'
export const PHONE_ACCESS_UNAVAILABLE = 'Phone access is not part of this build.'

export function phoneAccessAvailable(env: NodeJS.ProcessEnv): boolean {
  return env[PHONE_ACCESS_ENV] !== '0'
}

/**
 * The stored state's version. Version 2 is written by builds that offer phone access to
 * everyone. An "on" stored without it came from a build that offered it to developers only, so
 * an update never opens the listener for somebody who did not turn it on here. Their phones
 * stay paired.
 */
const STATE_VERSION = 2

const PAIRING_TTL_MS = 10 * 60 * 1_000
const HANDSHAKE_TIMEOUT_MS = 30_000
const MAX_HANDSHAKE_BYTES = 4_096
/** All a sender may cost before it has proven a key; its two messages are far smaller. */
const MAX_UNPROVEN_BYTES = 65_536
const MAX_PENDING_HANDSHAKES = 32
const FAILED_HANDSHAKES_PER_MINUTE = 30
const PING_INTERVAL_MS = 20_000
/** As many addresses as a phone keeps for one computer. */
const MAX_HOSTS = 16
/**
 * How far after its own the ports are that it may take instead, while no phone looks for this
 * computer at one: 4318, 4323 and 4324. Those between are for linked computers (device-link.ts),
 * which would no longer get in.
 */
const SPARE_PORTS = [1, 6, 7]
const utf8 = new TextDecoder('utf-8', { fatal: true })

const StoredDeviceSchema = z.object({
  alertExpiry: z.number().optional(),
  removalHash: z.string().optional(),
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  publicKey: z.string().min(1),
  pairedAt: z.number().int().nonnegative(),
  lastSeenAt: z.number().int().nonnegative().optional(),
})
type StoredDevice = z.infer<typeof StoredDeviceSchema>

const StoredStateSchema = z.object({
  version: z.number().int().optional(),
  eraseAlerts: z.array(z.string()).optional(),
  enabled: z.boolean(),
  /** Where the paired phones look for this computer. Absent: at the usual one. */
  port: z.number().int().min(1).max(65_535).optional(),
  devices: z.array(StoredDeviceSchema),
})
type StoredState = z.infer<typeof StoredStateSchema>

const HelloSchema = z.object({
  transport: z.string().optional(),
  deflate: z.boolean().optional(),
  batch: z.boolean().optional(),
  resume: z
    .object({ token: z.string().max(64), sequence: z.number().int().safe().nonnegative() })
    .optional(),
  v: z.literal(PHONE_LINK_VERSION),
  name: z.string().trim().min(1).max(200),
  /** The one-time pairing secret only travels under fresh transport keys. */
  pair: z.string().max(64).optional(),
})

type Answer =
  | { v: number; ok: true; deviceId: string; serverName: string }
  | {
      v: number
      ok: false
      error: 'not_paired' | 'pairing_expired' | 'disabled' | 'bad_hello' | 'update_required'
    }

export type PhoneStateStore = {
  phoneAccessState(): string | undefined
  setPhoneAccessState(value: string): void
}

export type PhoneKeyStore = {
  read(): string | undefined
  write(value: string): void
}

// Replay and live delivery must apply the same field restrictions.
function acceptsPhonePush(channel: string, data?: unknown): boolean {
  if (!PHONE_CHANNELS.has(channel)) return false
  if (channel === 'mcp.changed' && data !== undefined) {
    return (
      !!data &&
      typeof data === 'object' &&
      Object.entries(data).every(
        ([key, value]) =>
          ['provider', 'projectPath', 'accountId'].includes(key) && typeof value === 'string',
      )
    )
  }
  return true
}

/**
 * One paired phone's link, as the core server sees a client: frames in and
 * out are the plain protocol JSON, encrypted and authenticated on the wire.
 */
export class PhoneLinkSocket implements PushSocket {
  readonly OPEN = 1
  foreground = false
  readonly deviceId: string
  #socket: WebSocket
  #send: CipherState
  #receive: CipherState
  #messageListeners = new Set<(text: string) => void>()
  #closeListeners = new Set<() => void>()
  #closed = false

  #writer: PhoneWriter | undefined

  constructor(
    socket: WebSocket,
    deviceId: string,
    send: CipherState,
    receive: CipherState,
    readonly replay?: PhoneReplay,
    rtt = 800,
    deflate = false,
    private readonly batch = false,
  ) {
    if (replay)
      this.#writer = new PhoneWriter(
        (data, done) => this.#write(data, done),
        rtt < 150 ? 32 : 4,
        deflate,
      )
    this.#socket = socket
    this.deviceId = deviceId
    this.#send = send
    this.#receive = receive
    socket.on('message', (data, isBinary) => this.#onMessage(data, isBinary))
    socket.on('close', () => this.#onClose())
    socket.on('error', () => this.terminate())
  }

  get readyState(): number {
    return this.#closed ? 3 : this.#socket.readyState
  }

  get bufferedAmount(): number {
    return this.#socket.bufferedAmount
  }

  readonly terminalWatches = new Set<string>()

  accepts(channel: string, data?: unknown): boolean {
    if (!acceptsPhonePush(channel, data)) return false
    if (channel.startsWith('terminal.')) {
      const id = (data as { terminalId?: unknown } | undefined)?.terminalId
      return typeof id === 'string' && this.terminalWatches.has(id)
    }
    return true
  }

  sendReply(method: string, frame: string, done: (error?: Error) => void): void {
    this.send(frame, done, method)
  }

  send(frame: string, callback?: (error?: Error) => void, method?: string): void {
    const prefix = '{"channel":"'
    if (
      frame.startsWith(prefix) &&
      !PHONE_CHANNELS.has(frame.slice(prefix.length, frame.indexOf('"', prefix.length)))
    ) {
      callback?.()
      return
    }
    if (this.#closed) {
      callback?.(new Error('Phone link closed'))
      return
    }
    frame = publicPhoneFrame(frame)
    if (this.#writer) {
      // Only broadcasts consume the durable cursor. Watches belong to this socket.
      if (/^\{"channel":"(?:terminal\.|server\.welcome)/.test(frame))
        frame = frame.replace(/,"sequence":\d+,/, ',')
      this.#writer.send(frame, callback, method)
    } else this.#write(Buffer.from(frame), callback)
  }

  #write(data: Buffer, callback?: (error?: Error) => void): void {
    try {
      if (this.#socket.bufferedAmount > 1024 * 1024) throw Error('Phone needs to resync')
      this.#socket.send(this.#send.encrypt(data), { binary: true }, (error) => {
        if (error) this.terminate()
        callback?.(error)
      })
    } catch (error) {
      this.terminate()
      callback?.(error instanceof Error ? error : new Error('Phone link write failed'))
    }
  }

  discardPending(): void {
    this.#writer?.discard()
  }

  terminate(): void {
    this.#socket.terminate()
    this.#onClose()
  }

  onMessage(listener: (text: string) => void): void {
    this.#messageListeners.add(listener)
  }

  onClose(listener: () => void): void {
    if (this.#closed) listener()
    else this.#closeListeners.add(listener)
  }

  #onMessage(data: RawData, isBinary: boolean): void {
    if (this.#closed) return
    if (!isBinary || !Buffer.isBuffer(data)) {
      this.terminate()
      return
    }
    let text: string
    try {
      const raw = this.#receive.decrypt(data)
      if (this.#writer && raw.length === 1 && raw[0] === 255) {
        this.#writer.ack()
        return
      }
      if (this.#writer && raw[0] === 254 && raw.length <= 24) {
        this.#writer.cancel(utf8.decode(raw.subarray(1)))
        return
      }
      text = utf8.decode(raw)
      if (this.batch && text.startsWith('[')) {
        const entries = unpackReads(text)
        for (const entry of entries) {
          if (this.#closed) break
          for (const listener of this.#messageListeners) listener(entry)
        }
        return
      }
    } catch {
      // A frame that fails authentication means the stream can no longer be trusted.
      this.terminate()
      return
    }
    for (const listener of this.#messageListeners) listener(text)
  }

  #onClose(): void {
    if (this.#closed) return
    this.#closed = true
    this.discardPending()
    this.replay?.remove(this)
    this.terminalWatches.clear()
    for (const listener of this.#closeListeners) listener()
    this.#closeListeners.clear()
    this.#messageListeners.clear()
  }
}

/**
 * The phone listener and the phones paired with this computer.
 *
 * Off by default. When on, it listens on every interface but answers only
 * private, tailnet and loopback addresses, refuses anything a browser could
 * send (an `Origin` header), and admits a device only after the handshake
 * and proof of current session keys in the first encrypted transport record.
 *
 * In a build without phone access (`available: false`) nothing can open the
 * listener: resuming, turning access on and pairing all refuse, and a state
 * stored as on is left as it is but never acted on.
 * Turning access off, cancelling a code and forgetting a phone still work.
 */
export class PhoneAccess {
  #dirty = false
  #retry: ReturnType<typeof setTimeout> | undefined
  #attempts = 0
  #vault: AlertVault | undefined
  #subscriptions = new Map<string, Subscription>()
  #expiry: ReturnType<typeof setTimeout> | undefined
  #available: boolean
  #store: PhoneStateStore
  #keys: PhoneKeyStore
  /** The one this computer should have, and the one it listens on. */
  #usualPort: number
  #port = 0
  #host: string
  #serverName: string | undefined
  #interfaces: NetworkInterfaces
  /** The addresses told last, and the watch for one that comes or goes. */
  #told = ''
  #addressTimer: ReturnType<typeof setInterval> | undefined
  #onConnection: (socket: PhoneLinkSocket) => void
  #removalNote: ((id: string) => string | undefined) | undefined
  #onChanged: (status: PhoneAccessStatus) => void
  #state: StoredState
  #serverKey: NoiseKeyPair | undefined
  #server: Server | undefined
  #wss: WebSocketServer | undefined
  #listening = false
  #starting: Promise<void> | undefined
  /** Set while access is on but could not listen. */
  #again: ReturnType<typeof setTimeout> | undefined
  #error: string | undefined
  /** `before` is the code this one replaced because an address changed. */
  #pairing: { secretHash: Buffer; before?: Buffer; expiresAt: number } | undefined
  #pairingTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * Access was off and is on for the open code alone. It is never saved as on, and goes off
   * with the code unless a phone uses it or the person turns access on.
   */
  #onlyForCode = false
  #replays = new Map<string, PhoneReplay>()
  #links = new Map<string, Set<PhoneLinkSocket>>()
  #routes = new WeakMap<PhoneLinkSocket, 'lan' | 'tailscale'>()
  #pendingHandshakes = 0
  #failures = new Map<string, number[]>()
  #pingTimer: ReturnType<typeof setInterval> | undefined
  /** Whether each socket answered the last ping. */
  #alive = new WeakMap<WebSocket, boolean>()

  constructor(options: {
    /** Whether this build offers phone access at all; see `phoneAccessAvailable`. */
    vault?: AlertVault
    available: boolean
    store: PhoneStateStore
    keys: PhoneKeyStore
    onConnection: (socket: PhoneLinkSocket) => void
    removalNote?: (id: string) => string | undefined
    onChanged: (status: PhoneAccessStatus) => void
    port?: number
    host?: string
    serverName?: string
    networkInterfaces?: NetworkInterfaces
  }) {
    this.#available = options.available
    this.#store = options.store
    this.#keys = options.keys
    this.#onConnection = options.onConnection
    this.#removalNote = options.removalNote
    this.#onChanged = options.onChanged
    this.#usualPort = options.port ?? DEFAULT_PHONE_PORT
    this.#host = options.host ?? '0.0.0.0'
    this.#serverName = options.serverName
    this.#interfaces = options.networkInterfaces ?? os.networkInterfaces
    this.#vault = options.vault
    const saved = this.#store.phoneAccessState()
    this.#state = readState(saved)
    this.#port = this.#ports()[0]!
    // The preview stored raw grants inline. The new schema strips them.
    if (saved && /"push"\s*:/.test(saved) && this.#state.devices.length) this.#save()
    this.#restoreAlerts()
    if (this.#dirty) this.#save()
    this.#expire()
  }

  #restoreAlerts() {
    this.#cleanup()
    for (const device of this.#state.devices) {
      if (!device.alertExpiry || !this.#vault || this.#subscriptions.has(device.id)) continue
      try {
        const value = this.#vault.read(device.id)
        if (value === undefined) continue
        const push = methods['alerts.register'].params
          .extend({ relay: z.string() })
          .parse(JSON.parse(value))
        this.#subscriptions.set(device.id, push)
      } catch {
        this.#retrySoon()
      }
    }
  }

  #retrySoon() {
    if (this.#retry || this.#attempts >= 3) return
    this.#retry = setTimeout(
      () => {
        this.#retry = undefined
        this.#restoreAlerts()
        if (this.#dirty) {
          try {
            this.#save()
          } catch {
            return
          }
        }
        if (!this.#retry) this.#attempts = 0
        this.#changed()
      },
      1000 * 2 ** this.#attempts++,
    ).unref()
  }

  #cleanup() {
    if (!this.#state.eraseAlerts?.length || !this.#vault) return
    const pending = this.#state.eraseAlerts.filter((id) => {
      try {
        this.#vault!.remove(id)
        return false
      } catch {
        this.#retrySoon()
        return true
      }
    })
    if (pending.length !== this.#state.eraseAlerts.length) this.#dirty = true
    this.#state.eraseAlerts = pending.length ? pending : undefined
  }

  #revokeAlert(id: string) {
    this.#subscriptions.delete(id)
    this.#state.eraseAlerts = [...new Set([...(this.#state.eraseAlerts ?? []), id])]
    this.#cleanup()
  }

  /** Asked for when first shown or sent: the system took 1.7 s to answer on a busy start. */
  #name(): string {
    return (this.#serverName ??= computerName())
  }

  deviceName(id: string): string | undefined {
    return this.#state.devices.find((device) => device.id === id)?.name
  }

  status(): PhoneAccessStatus {
    if (!this.#available) {
      return {
        available: false,
        enabled: false,
        listening: false,
        port: this.#port,
        serverName: this.#name(),
        addresses: [],
        devices: this.#state.devices.map((device) => this.#publicDevice(device)),
      }
    }
    return {
      available: true,
      enabled: this.#state.enabled,
      listening: this.#listening,
      port: this.#port,
      serverName: this.#name(),
      addresses: this.#listening ? this.#addresses() : [],
      devices: this.#state.devices.map((device) => this.#publicDevice(device)),
      ...(this.#pairing ? { pairingExpiresAt: this.#pairing.expiresAt } : {}),
      ...(this.#state.enabled && this.#error ? { error: this.#error } : {}),
    }
  }

  /** Starts the listener when the user left phone access on. */
  async resume(): Promise<void> {
    if (this.#state.enabled) await this.#start()
  }

  async setEnabled(enabled: boolean): Promise<PhoneAccessStatus> {
    if (enabled) this.#requireAvailable()
    if (!enabled) {
      this.#onlyForCode = false
      this.#state.enabled = false
      await this.#stop()
      this.#changed()
      this.#save()
      return this.status()
    }
    if (this.#dirty) this.#save()
    if (!this.#state.enabled || this.#onlyForCode) {
      this.#onlyForCode = false
      this.#state = { ...this.#state, enabled }
      this.#save()
    }
    await this.#start()
    this.#changed()
    return this.status()
  }

  async startPairing(): Promise<{ status: PhoneAccessStatus; pairing: PhonePairing }> {
    this.#requireAvailable()
    if (this.#dirty) this.#save()
    if (!this.#state.enabled) {
      this.#onlyForCode = true
      this.#state = { ...this.#state, enabled: true }
    }
    let hosts: string[]
    try {
      await this.#start()
      if (!this.#listening) throw new Error(this.#error ?? 'Phone access could not start')
      hosts = this.hosts()
      if (hosts.length === 0) {
        throw new Error(
          'This computer is not on a network. Connect it to your Wi-Fi and try again.',
        )
      }
    } catch (error) {
      // A code still on screen keeps what it has.
      if (!this.#pairing) await this.#endPairing()
      throw error
    }
    const secret = randomBytes(32).toString('base64url')
    const expiresAt = Date.now() + PAIRING_TTL_MS
    // An address that came or went makes the open code anew. A phone may have read the one on
    // screen a moment ago, so that one stays good until either is used or the code ends.
    const before = this.#pairing?.secretHash
    this.#pairing = { secretHash: digest(secret), ...(before ? { before } : {}), expiresAt }
    clearTimeout(this.#pairingTimer)
    this.#pairingTimer = setTimeout(() => void this.#endPairing(), PAIRING_TTL_MS)
    this.#pairingTimer.unref()
    const payload: PhonePairingPayload = {
      v: PHONE_LINK_VERSION,
      name: this.#name(),
      key: this.#key().publicKey.toString('base64url'),
      port: this.#port,
      hosts,
      secret,
      expiresAt,
    }
    this.#changed()
    return { status: this.status(), pairing: { uri: pairingUri(payload), expiresAt } }
  }

  async cancelPairing(): Promise<PhoneAccessStatus> {
    await this.#endPairing()
    return this.status()
  }

  /** The code ends unused, and with it what was turned on for it alone. */
  async #endPairing(): Promise<void> {
    if (!this.#onlyForCode) {
      this.#closePairing()
      return
    }
    this.#onlyForCode = false
    this.#state = { ...this.#state, enabled: false }
    await this.#stop()
    this.#changed()
  }

  #expire() {
    clearTimeout(this.#expiry)
    let next = Infinity
    for (const device of this.#state.devices) {
      if (!device.alertExpiry) continue
      if (device.alertExpiry <= Date.now()) {
        try {
          this.#deletePush(device.id)
        } catch {
          /* #save scheduled a retry. */
        }
      } else next = Math.min(next, device.alertExpiry)
    }
    if (Number.isFinite(next))
      this.#expiry = setTimeout(
        () => this.#expire(),
        Math.min(86400000, Math.max(1, next - Date.now())),
      ).unref()
  }

  pushDevices() {
    if (!this.#available || !this.#listening || !this.#state.enabled) return []
    return this.#state.devices.map(({ id, alertExpiry }) => ({
      id,
      push: alertExpiry && alertExpiry > Date.now() ? this.#subscriptions.get(id) : undefined,
    }))
  }

  foreground(id: string): boolean {
    return [...(this.#links.get(id) ?? [])].some((link) => link.foreground && link.readyState === 1)
  }

  #deletePush(id: string) {
    this.#revokeAlert(id)
    this.#updateDevice(id, { alertExpiry: undefined, removalHash: undefined })
  }

  // A forgotten pairing may be gone. A new authenticated link can only cancel
  // its old subscription with a matching one-way receipt, never select an id.
  cancelPush(id: string, proof?: string) {
    const target = proof
      ? this.#state.devices.find((d) => d.removalHash === digest(proof).toString('hex'))?.id
      : id
    if (target) this.setPush(target)
    return target
  }

  setPush(id: string, push?: Subscription) {
    const device = this.#state.devices.find((d) => d.id === id)
    if (!device) return
    if (!push) {
      if (device.alertExpiry) this.#deletePush(id)
    } else {
      this.#cleanup()
      if (!this.#vault || this.#state.eraseAlerts?.includes(id))
        throw Error('Alert storage unavailable')
      if (JSON.stringify(push) !== JSON.stringify(this.#subscriptions.get(id))) {
        try {
          this.#vault.write(id, JSON.stringify(push))
        } catch {
          throw Error('Cannot save alerts')
        }
        this.#subscriptions.set(id, push)
      }
      this.#updateDevice(id, {
        alertExpiry: Date.now() + 14 * 86400000,
        removalHash: digest(removalProof(push.binding)).toString('hex'),
      })
    }
    this.#expire()
  }

  ownsLink(link: PhoneLinkSocket): boolean {
    return link.readyState === link.OPEN && !!this.#links.get(link.deviceId)?.has(link)
  }

  removeDevice(deviceId: string, leaving?: PhoneLinkSocket): PhoneAccessStatus {
    const devices = this.#state.devices.filter((device) => device.id !== deviceId)
    if (devices.length !== this.#state.devices.length) {
      const hadAlerts = this.#state.devices.some((d) => d.id === deviceId && d.alertExpiry)
      this.#state = { ...this.#state, devices }
      for (const link of this.#links.get(deviceId) ?? []) {
        if (link !== leaving) link.terminate()
      }
      this.#links.delete(deviceId)
      if (leaving) {
        this.#replays.get(deviceId)?.remove(leaving)
        leaving.discardPending()
      }
      this.#replays.get(deviceId)?.terminate()
      if (hadAlerts) this.#revokeAlert(deviceId)
      this.#changed()
      this.#save()
    }
    return this.status()
  }

  async close(): Promise<void> {
    clearTimeout(this.#expiry)
    clearTimeout(this.#retry)
    clearTimeout(this.#pairingTimer)
    await this.#stop()
    if (this.#dirty) this.#save()
  }

  #publicDevice(device: StoredDevice): PhoneDevice {
    const active = [...(this.#links.get(device.id) ?? [])].findLast(
      (link) => link.readyState === link.OPEN,
    )
    const path = active && this.#routes.get(active)
    const removalNote = this.#removalNote?.(device.id)
    return {
      ...(removalNote ? { removalNote } : {}),
      id: device.id,
      name: device.name,
      pairedAt: device.pairedAt,
      ...(device.lastSeenAt !== undefined ? { lastSeenAt: device.lastSeenAt } : {}),
      connected: !!active,
      ...(path ? { path } : {}),
    }
  }

  #requireAvailable(): void {
    if (!this.#available) throw new Error(PHONE_ACCESS_UNAVAILABLE)
  }

  #key(): NoiseKeyPair {
    if (this.#serverKey) return this.#serverKey
    const stored = this.#keys.read()
    const privateKey = stored ? Buffer.from(stored, 'base64url') : undefined
    if (privateKey?.length === 32 && privateKey.toString('base64url') === stored) {
      this.#serverKey = { privateKey, publicKey: noisePublicKey(privateKey) }
    } else {
      if (stored !== undefined || this.#state.devices.length) {
        throw new Error('Cannot replace the saved phone link key')
      }
      const generated = generateNoiseKeyPair()
      this.#keys.write(generated.privateKey.toString('base64url'))
      this.#serverKey = generated
    }
    return this.#serverKey
  }

  #save(): void {
    this.#state = { ...this.#state, version: STATE_VERSION }
    const enabled = this.#state.enabled && !this.#onlyForCode
    try {
      this.#store.setPhoneAccessState(JSON.stringify({ ...this.#state, enabled }))
      this.#dirty = false
    } catch {
      this.#dirty = true
      this.#retrySoon()
      throw new Error('Could not save phone access. Changes may be lost on restart.')
    }
  }

  #changed(): void {
    const status = this.status()
    this.#told = hostList(status.addresses)
    this.#onChanged(status)
  }

  /** Where a phone can reach this computer now. */
  #addresses(): PhoneAddress[] {
    return phoneAddresses(this.#interfaces())
  }

  /** The addresses a phone keeps, as in the pairing code. */
  hosts(): string[] {
    return this.#addresses()
      .map((address) => address.host)
      .slice(0, MAX_HOSTS)
  }

  #closePairing(): void {
    clearTimeout(this.#pairingTimer)
    this.#pairingTimer = undefined
    if (!this.#pairing) return
    this.#pairing = undefined
    this.#changed()
  }

  async #start(): Promise<void> {
    // The one way to the listener, so no caller can open it in a build without phone access.
    this.#requireAvailable()
    if (this.#listening) return
    if (this.#starting) return this.#starting
    this.#starting = this.#listen().finally(() => {
      this.#starting = undefined
    })
    return this.#starting
  }

  /**
   * The ports to try. A paired phone looks at the one its code named, so with phones it is that
   * one or none. Without, it may be another: the next code names it.
   */
  #ports(): number[] {
    const usual = this.#usualPort
    if (usual === 0) return [this.#port]
    const ports = [0, ...SPARE_PORTS]
      .map((further) => usual + further)
      .filter((port) => port <= 65_535)
    const { port: known = usual, devices } = this.#state
    // Any other was saved while HARNESS_PHONE_PORT named another.
    if (devices.length > 0) return [ports.includes(known) ? known : usual]
    return ports
  }

  async #listen(): Promise<void> {
    // Read or create the key before accepting anyone, so a keychain failure is
    // reported here rather than as a handshake that never completes.
    try {
      this.#key()
    } catch {
      this.#error = 'The phone link key could not be read from the system keychain'
      return
    }
    let failed: string | undefined
    for (const port of this.#ports()) {
      const why = await this.#bind(port)
      if (why === undefined) return
      failed ??= why
    }
    this.#error = failed
    // Left on, so it goes on trying, as while the app it was updated from is still closing.
    clearTimeout(this.#again)
    this.#again = setTimeout(() => {
      void this.#start().then(() => {
        if (this.#listening) this.#changed()
      })
    }, ADDRESS_CHECK_MS)
    this.#again.unref()
  }

  /** Listens on this port, or says why not. */
  async #bind(port: number): Promise<string | undefined> {
    const server = createServer((_request, response) => {
      response.writeHead(404).end()
    })
    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_PHONE_WIRE_BYTES,
      perMessageDeflate: false,
    })
    server.on('upgrade', (request, socket, head) => {
      if (!this.#acceptsUpgrade(request, socket)) return
      wss.handleUpgrade(request, socket, head, (ws) => this.#handshake(ws, request))
    })
    const started = await new Promise<string | undefined>((resolve) => {
      server.once('error', (error: NodeJS.ErrnoException) =>
        resolve(
          error.code === 'EADDRINUSE'
            ? `Port ${port} is already in use, so phones cannot connect`
            : `Phone access could not start: ${error.message}`,
        ),
      )
      server.listen(port, this.#host, () => resolve(undefined))
    })
    if (started !== undefined) {
      server.close()
      return started
    }
    server.on('error', () => undefined)
    const address = server.address()
    this.#port = address !== null && typeof address === 'object' ? address.port : port
    this.#server = server
    this.#wss = wss
    this.#listening = true
    this.#error = undefined
    this.#pingTimer = setInterval(() => this.#ping(), PING_INTERVAL_MS)
    this.#pingTimer.unref()
    // Tailscale switched on, another Wi-Fi: the page and its code follow while it is open.
    this.#told = hostList(this.#addresses())
    this.#addressTimer = setInterval(() => {
      if (hostList(this.#addresses()) !== this.#told) this.#changed()
    }, ADDRESS_CHECK_MS)
    this.#addressTimer.unref()
    return undefined
  }

  async #stop(): Promise<void> {
    if (this.#starting) await this.#starting.catch(() => undefined)
    clearTimeout(this.#again)
    clearInterval(this.#pingTimer)
    clearInterval(this.#addressTimer)
    this.#closePairing()
    const server = this.#server
    const wss = this.#wss
    this.#server = undefined
    this.#wss = undefined
    this.#listening = false
    for (const socket of wss?.clients ?? []) socket.terminate()
    for (const links of this.#links.values()) for (const link of links) link.terminate()
    this.#links.clear()
    for (const replay of this.#replays.values()) replay.terminate()
    if (server) {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      // A connection that never finished its request would hold close() until it times out.
      server.closeAllConnections()
      await closed
    }
  }

  #ping(): void {
    for (const socket of this.#wss?.clients ?? []) {
      if (this.#alive.get(socket) === false) {
        socket.terminate()
        continue
      }
      this.#alive.set(socket, false)
      socket.ping()
    }
  }

  #acceptsUpgrade(request: IncomingMessage, socket: Duplex): boolean {
    const refuse = (status: number) => {
      // The upgraded socket no longer has the HTTP server's error listener.
      socket.on('error', () => socket.destroy())
      socket.end(`HTTP/1.1 ${status} ${status === 429 ? 'Too Many Requests' : 'Forbidden'}\r\n\r\n`)
      return false
    }
    const remote = request.socket.remoteAddress ?? ''
    // A browser always sends Origin; the phone app never does. No page may
    // reach this listener, whatever it guesses about the protocol.
    if (request.url !== PHONE_LINK_PATH || request.headers.origin !== undefined) return refuse(403)
    if (!isReachableAddress(remote)) return refuse(403)
    if (this.#pendingHandshakes >= MAX_PENDING_HANDSHAKES || this.#throttled(remote)) {
      return refuse(429)
    }
    return true
  }

  #throttled(remote: string): boolean {
    const now = Date.now()
    const recent = (this.#failures.get(remote) ?? []).filter((at) => now - at < 60_000)
    if (recent.length) this.#failures.set(remote, recent)
    else this.#failures.delete(remote)
    return recent.length >= FAILED_HANDSHAKES_PER_MINUTE
  }

  #fail(remote: string): void {
    const failures = this.#failures.get(remote) ?? []
    failures.push(Date.now())
    this.#failures.set(remote, failures)
  }

  #handshake(ws: WebSocket, request: IncomingMessage): void {
    const remote = request.socket.remoteAddress ?? ''
    this.#pendingHandshakes += 1
    this.#alive.set(ws, true)
    ws.on('pong', () => this.#alive.set(ws, true))
    ws.on('message', () => this.#alive.set(ws, true))
    let settled = false
    const settle = () => {
      if (settled) return false
      settled = true
      this.#pendingHandshakes -= 1
      clearTimeout(timer)
      return true
    }
    const reject = () => {
      if (!settle()) return
      this.#fail(remote)
      ws.terminate()
    }
    const refuse = () => {
      if (!settle()) return
      this.#fail(remote)
      // The WebSocket close reason is outside Noise. Only the encrypted answer says why.
      ws.close(1008)
    }
    const timer = setTimeout(reject, HANDSHAKE_TIMEOUT_MS)
    // `ws` keeps a message until it is whole, up to the size a paired phone may send. Counted
    // as it comes in, also while a refused connection is closing, nobody else can fill memory.
    let received = 0
    const count = (chunk: Buffer) => {
      received += chunk.length
      if (received <= MAX_UNPROVEN_BYTES) return
      reject()
      ws.terminate()
    }
    request.socket.on('data', count)
    ws.on('error', reject)
    ws.on('close', () => settle())
    ws.once('message', (data, isBinary) => {
      if (settled) return
      if (!isBinary || !Buffer.isBuffer(data) || data.length > MAX_HANDSHAKE_BYTES) {
        reject()
        return
      }
      try {
        const responder = new NoiseResponder({ staticKey: this.#key() })
        const { remoteStaticKey, payload } = responder.readMessage1(data)
        // The first IK message can be replayed. Never act on a pairing secret
        // in it, or even announce a connection before a fresh record arrives.
        if (payload.length !== 0) {
          const error: Answer = { v: PHONE_LINK_VERSION, ok: false, error: 'update_required' }
          ws.send(responder.writeMessage2(Buffer.from(JSON.stringify(error))).message)
          refuse()
          return
        }
        const { message, session } = responder.writeMessage2(Buffer.alloc(0))
        const sentAt = Date.now()
        ws.send(message, { binary: true })
        ws.once('message', (record, binary) => {
          if (settled) return
          if (!binary || !Buffer.isBuffer(record) || record.length > MAX_HANDSHAKE_BYTES) {
            reject()
            return
          }
          let answer: Answer
          let replay: PhoneReplay | undefined
          let missed: string[] | undefined
          let deflate = false
          let batch = false
          try {
            const payload = session.receive.decrypt(record)
            answer = this.#admit(remoteStaticKey, payload)
            const options: Record<string, unknown> = {}
            if (answer.ok) {
              const hello = HelloSchema.parse(JSON.parse(utf8.decode(payload)))
              const id = answer.deviceId
              options.hosts = this.hosts()
              if (hello.transport === 'parts1') {
                replay =
                  this.#replays.get(id) ??
                  new PhoneReplay(PHONE_CHANNELS, () => this.#replays.delete(id), acceptsPhonePush)
                this.#replays.set(id, replay)
                missed = replay.since(hello.resume?.token, hello.resume?.sequence ?? 0)
                deflate = hello.deflate === true
                batch = hello.batch === true
                Object.assign(options, {
                  transport: 'parts1',
                  deflate,
                  batch,
                  token: replay.token,
                  resumed: !!missed,
                  sequence: missed ? hello.resume?.sequence : replay.sequence,
                })
              }
            }
            const response = Buffer.from(JSON.stringify({ ...answer, ...options }))
            ws.send(session.send.encrypt(response), { binary: true })
          } catch {
            reject()
            return
          }
          if (!answer.ok) {
            refuse()
            return
          }
          settle()
          ws.off('error', reject)
          request.socket.off('data', count)
          // A long upload may hide a pong. Count partial TCP reads only after admission.
          const progress = () => this.#alive.set(ws, true)
          request.socket.on('data', progress)
          ws.once('close', () => request.socket.off('data', progress))
          const link = new PhoneLinkSocket(
            ws,
            answer.deviceId,
            session.send,
            session.receive,
            replay,
            Date.now() - sentAt,
            deflate,
            batch,
          )
          replay?.attach(link, missed)
          this.#routes.set(link, isTailnet(remote.replace(/^::ffff:/, '')) ? 'tailscale' : 'lan')
          this.#track(link)
          this.#onConnection(link)
        })
      } catch {
        reject()
      }
    })
  }

  #admit(remoteKey: Buffer, payload: Buffer): Answer {
    const v = PHONE_LINK_VERSION
    if (this.#dirty || !this.#state.enabled) return { v, ok: false, error: 'disabled' }
    let hello: z.infer<typeof HelloSchema>
    try {
      hello = HelloSchema.parse(JSON.parse(utf8.decode(payload)))
    } catch {
      return { v, ok: false, error: 'bad_hello' }
    }
    const publicKey = remoteKey.toString('base64url')
    const name = cleanDeviceName(hello.name)
    const now = Date.now()
    const known = this.#state.devices.find((device) => device.publicKey === publicKey)
    const pairing = this.#pairing
    const validCode =
      hello.pair !== undefined &&
      pairing &&
      pairing.expiresAt > now &&
      (sameSecret(pairing.secretHash, hello.pair) ||
        (pairing.before !== undefined && sameSecret(pairing.before, hello.pair)))
    if (known) {
      if (validCode) this.#onlyForCode = false
      this.#updateDevice(known.id, { name, lastSeenAt: now })
      if (validCode) this.#closePairing()
      return { v, ok: true, deviceId: known.id, serverName: this.#name() }
    }
    if (hello.pair === undefined) return { v, ok: false, error: 'not_paired' }
    if (!validCode) return { v, ok: false, error: 'pairing_expired' }
    const device: StoredDevice = {
      id: randomUUID(),
      name,
      publicKey,
      pairedAt: now,
      lastSeenAt: now,
    }
    // A failed save must not leave an unregistered key trusted in memory.
    const next = {
      ...this.#state,
      version: STATE_VERSION,
      port: this.#port,
      devices: [...this.#state.devices, device],
    }
    this.#store.setPhoneAccessState(JSON.stringify(next))
    this.#state = next
    // One code pairs one phone.
    this.#onlyForCode = false
    this.#pairing = undefined
    clearTimeout(this.#pairingTimer)
    return { v, ok: true, deviceId: device.id, serverName: this.#name() }
  }

  #updateDevice(id: string, patch: Partial<StoredDevice>): void {
    this.#state = {
      ...this.#state,
      devices: this.#state.devices.map((device) =>
        device.id === id ? { ...device, ...patch } : device,
      ),
    }
    this.#save()
  }

  #track(link: PhoneLinkSocket): void {
    const links = this.#links.get(link.deviceId) ?? new Set()
    links.add(link)
    this.#links.set(link.deviceId, links)
    this.#changed()
    link.onClose(() => {
      const current = this.#links.get(link.deviceId)
      current?.delete(link)
      if (current?.size === 0) this.#links.delete(link.deviceId)
      if (
        this.#listening &&
        this.#state.enabled &&
        this.#state.devices.some((device) => device.id === link.deviceId)
      ) {
        try {
          this.#updateDevice(link.deviceId, { lastSeenAt: Date.now() })
        } catch {
          /* #save scheduled a retry. */
        }
      }
      this.#changed()
    })
  }
}

function readState(value: string | undefined): StoredState {
  if (value === undefined) return { enabled: false, devices: [] }
  try {
    const state = StoredStateSchema.parse(JSON.parse(value))
    return state.version === STATE_VERSION ? state : { ...state, enabled: false }
  } catch {
    return { enabled: false, devices: [] }
  }
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function sameSecret(expectedHash: Buffer, offered: string): boolean {
  return timingSafeEqual(expectedHash, digest(offered))
}

function cleanDeviceName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, 80) || 'Phone'
}

export function pairingUri(payload: PhonePairingPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${PHONE_PAIRING_SCHEME}://pair?p=${encoded}`
}

/** "Karols-MacBook-Pro.local" reads as "Karols MacBook Pro". */
export function computerName(hostname = os.hostname()): string {
  const name = hostname
    .replace(/\.local$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim()
  return name.slice(0, 120) || `${PRODUCT_NAME} computer`
}

/** Who may even attempt a handshake: this machine, the LAN, link-local, a tailnet. */
export function isReachableAddress(remote: string): boolean {
  const address = remote.startsWith('::ffff:') ? remote.slice('::ffff:'.length) : remote
  if (isIPv4(address)) {
    return (
      inRange(address, '127.0.0.0', 8) ||
      inRange(address, '169.254.0.0', 16) ||
      isPrivateLan(address) ||
      isTailnet(address)
    )
  }
  if (!isIPv6(address)) return false
  const lower = address.toLowerCase()
  return (
    lower === '::1' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')
  )
}

/** Where a phone can reach this computer: its local name, then LAN, then tailnet addresses. */
export function phoneAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
  hostname = os.hostname(),
): PhoneAddress[] {
  const found = reachableAddresses(interfaces)
  const name = localName(hostname)
  const named: PhoneAddress[] =
    name !== undefined && found.some(({ kind }) => kind === 'lan')
      ? [{ host: name, kind: 'hostname' }]
      : []
  return [...named, ...found]
}

function hostList(addresses: readonly PhoneAddress[]): string {
  return addresses.map(({ host }) => host).join(' ')
}
