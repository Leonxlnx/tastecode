import type { PhonePairingPayload } from '@harness/contracts'
import { TasteLink } from '../../modules/tastecode-link'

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
    throw new PairingLinkError('That is not a TasteCode pairing code.')
  let payload: Partial<PhonePairingPayload>
  try {
    payload = JSON.parse(decodeBase64Url(match[1])) as Partial<PhonePairingPayload>
  } catch {
    throw new PairingLinkError(
      'The pairing code could not be read. Show a new one on the computer.',
    )
  }
  if (payload?.v !== 1) {
    throw new PairingLinkError('This pairing code is from a newer TasteCode. Update the app.')
  }
  const { secret, expiresAt } = payload
  if (
    !validAddress(payload) ||
    typeof secret !== 'string' ||
    !KEY_PATTERN.test(secret) ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt)
  ) {
    throw new PairingLinkError('The pairing code is incomplete. Show a new one on the computer.')
  }
  if (expiresAt <= now) {
    throw new PairingLinkError('This pairing code has expired. Show a new one on the computer.')
  }
  const { name, key, port, hosts } = payload
  return { name, key, port, hosts, secret }
}

export function loadPairing(): Pairing | undefined {
  const stored = TasteLink.readPairing()
  if (!stored) return undefined
  try {
    const pairing = JSON.parse(stored) as Pairing
    // Discard an unfinished pairing saved by earlier builds. Its code may have expired.
    return validAddress(pairing) && pairing.secret === undefined ? pairing : undefined
  } catch {
    return undefined
  }
}

export function savePairing(pairing: Pairing): void {
  if (pairing.secret !== undefined) return
  TasteLink.writePairing(JSON.stringify(pairing))
}

/** The last address that worked first, then the rest in the computer's order. */
export function orderedHosts(pairing: Pairing): string[] {
  const { lastHost, hosts } = pairing
  return lastHost && hosts.includes(lastHost)
    ? [lastHost, ...hosts.filter((host) => host !== lastHost)]
    : hosts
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
