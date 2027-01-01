import type { PhonePairingPayload } from '@harness/contracts'
import { TasteLink } from '../../modules/tastecode-link'
import type { Store } from '../store'
import type { Connection } from './connection'

/** The computer this phone is paired with, as kept in the Keychain. */
export type Pairing = {
  name: string
  /** The name this phone shows instead, when the person chose one. */
  label?: string
  /** The computer's static key, base64url. Every link is pinned to it. */
  key: string
  port: number
  hosts: string[]
  /** The address that answered last, tried first next time. */
  lastHost?: string
  /** Present until the first link uses it; one pairing secret pairs one phone. */
  secret?: string
  deviceId?: string
  pairedAt?: number
}

const KEY_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/

/** Match the addresses the desktop can advertise. A host is never a URL or an authority. */
function isPhoneHost(host: unknown): host is string {
  if (typeof host !== 'string' || host.length > 253) return false
  if (/^[a-z0-9-]{1,63}\.local$/i.test(host)) return true
  const octets = host.split('.')
  if (
    octets.length !== 4 ||
    octets.some((part) => !/^(?:0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)
  ) {
    return false
  }
  const first = Number(octets[0])
  const second = Number(octets[1])
  return (
    first === 10 ||
    first === 127 ||
    (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 169 && second === 254) ||
    (first === 100 && second >= 64 && second <= 127)
  )
}

function validAddress(value: Partial<Pairing>): value is Pairing {
  return (
    typeof value.name === 'string' &&
    value.name.trim().length > 0 &&
    value.name.length <= 120 &&
    typeof value.key === 'string' &&
    KEY_PATTERN.test(value.key) &&
    value.key !== 'A'.repeat(43) &&
    typeof value.port === 'number' &&
    Number.isInteger(value.port) &&
    value.port > 0 &&
    value.port <= 65535 &&
    Array.isArray(value.hosts) &&
    value.hosts.length > 0 &&
    value.hosts.length <= 16 &&
    value.hosts.every(isPhoneHost)
  )
}

export class PairingLinkError extends Error {
  override name = 'PairingLinkError'
}

/**
 * Reads a `tastecode://pair?p=…` link (from the QR code, a pasted link or the
 * system camera). A pasted link may arrive inside a message sent to oneself, so
 * it is found anywhere in the text. Fails with a sentence the pairing screen can show.
 */
export function parsePairingLink(text: string, now = Date.now()): Pairing {
  const match = /tastecode:\/\/pair\?(?:[^\s&]*&)*p=([A-Za-z0-9_-]+)/.exec(text)
  if (!match?.[1] || match[1].length > 4096)
    throw new PairingLinkError('That is not a Syntax pairing code.')
  let payload: Partial<PhonePairingPayload>
  try {
    payload = JSON.parse(decodeBase64Url(match[1])) as Partial<PhonePairingPayload>
  } catch {
    throw new PairingLinkError('This pairing code is unreadable.')
  }
  if (!Number.isSafeInteger(payload?.v) || !payload?.v || payload.v < 1) {
    throw new PairingLinkError('That is not a Syntax pairing code.')
  }
  if (payload.v !== 1) {
    throw new PairingLinkError('Update the app to read this newer pairing code.')
  }
  const { secret, expiresAt } = payload
  if (
    !validAddress(payload) ||
    typeof secret !== 'string' ||
    !KEY_PATTERN.test(secret) ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt)
  ) {
    throw new PairingLinkError('This pairing code is incomplete.')
  }
  if (expiresAt <= now) {
    throw new PairingLinkError('This code has expired. Show a new code in Settings › Phone.')
  }
  const { name, key, port, hosts } = payload
  return { name, key, port, hosts, secret }
}

/** The active pin stays at the top level so older single-computer records need no rewrite. */
export function readComputers(): Pairing[] | undefined {
  try {
    const stored = TasteLink.readPairing?.()
    if (stored == null) return []
    const { others, ...active } = JSON.parse(stored)
    if (others !== undefined && !Array.isArray(others)) return
    const computers = new Map<string, Pairing>()
    for (const item of [active, ...(Array.isArray(others) ? others : [])]) {
      if (!item || !validAddress(item) || item.secret !== undefined) return
      if (computers.has(item.key)) continue
      const { name, key, port, hosts, label, deviceId, pairedAt, lastHost } = item
      computers.set(key, { name, key, port, hosts, label, deviceId, pairedAt, lastHost })
    }
    return [...computers.values()]
  } catch {
    return undefined
  }
}

export function savedComputers(): Pairing[] {
  return readComputers() ?? []
}

export function loadPairing(): Pairing | undefined {
  return savedComputers()[0]
}

export function removePairing(key: string): Pairing | undefined {
  const saved = savedComputers()
  if (!saved.some((item) => item.key === key)) {
    throw new PairingLinkError('Unlock this device and try forgetting the computer again.')
  }
  const [active, ...others] = saved.filter((item) => item.key !== key)
  if (active) TasteLink.writePairing(JSON.stringify({ ...active, others }))
  else TasteLink.forgetPairing()
  return active
}

/** Cancel only an unfinished attempt. Never delete a pin or rotate the device key. */
export function cancelPairing(
  pairing: Store<Pairing | undefined>,
  connection: Pick<Connection, 'start' | 'stop'>,
): void {
  if (!pairing.get()?.secret) return
  const saved = loadPairing()
  connection.stop()
  pairing.set(saved)
  if (saved) connection.start(saved)
}

export function savePairing(pairing: Pairing): void {
  if (pairing.secret !== undefined) return
  const saved = readComputers()
  if (!saved) throw new PairingLinkError('Could not read the saved computers. Try again.')
  const others = saved.filter((item) => item.key !== pairing.key)
  TasteLink.writePairing(JSON.stringify({ ...pairing, others }))
}

/** An address on the person's Tailscale network; every other one is on the local network. */
export function isTailnetHost(host: string): boolean {
  const [first, second] = host.split('.').map(Number)
  return first === 100 && second !== undefined && second >= 64 && second <= 127
}

/**
 * What to keep of a computer's addresses: the one in use, all it names now, and its last
 * Tailscale one. That one hardly ever changes, and a computer whose Tailscale is off for a
 * moment would otherwise be out of reach from everywhere but home.
 */
export function knownHosts(inUse: string, named: readonly string[], before: readonly string[]) {
  const all = [...new Set([inUse, ...named])].slice(0, 16)
  const last = before.find(isTailnetHost)
  return all.some(isTailnetHost) || !last ? all : [...all.slice(0, 15), last]
}

/**
 * The addresses in the order to try them. On Wi-Fi the local network leads and Tailscale
 * follows; on mobile data only Tailscale can lead. Within each the address that worked last
 * comes first. `lead` is the one that worked on this very network, ahead of them all.
 */
export function orderedHosts(
  pairing: Pairing,
  { away = false, lead }: { away?: boolean; lead?: string | undefined } = {},
): string[] {
  const { lastHost, hosts } = pairing
  const rank = (host: string) =>
    host === lead ? 0 : (isTailnetHost(host) === away ? 2 : 4) + (host === lastHost ? 0 : 1)
  return [...hosts].sort((a, b) => rank(a) - rank(b))
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** Base64url to a UTF-8 string, without relying on `atob` or `TextDecoder`. */
export function decodeBase64Url(value: string): string {
  const bytes: number[] = []
  let buffer = 0
  let bits = 0
  for (const character of value) {
    const index = ALPHABET.indexOf(character)
    if (index < 0) throw new Error('Invalid base64url')
    buffer = (buffer << 6) | index
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >> bits) & 0xff)
    }
  }
  return decodeURIComponent(bytes.map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join(''))
}
