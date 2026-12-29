import { isIP } from 'node:net'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

export function peer(socket: string, forwarded: string | undefined, trusted: ReadonlySet<string>) {
  let address = socket
  for (const part of (forwarded ?? '').split(',').reverse()) {
    if (!trusted.has(address)) break
    const next = part.trim()
    if (!isIP(next)) return socket
    address = next
  }
  return address
}

type Device = { token: string; environment: 'sandbox' | 'production' }
export type Delivery = Device & { collapse?: string; alert: boolean; payload: object }
export type Request = { method: string; path: string; address: string; body: Buffer }
type Services = {
  keys: Buffer[]
  now: number
  allow: (bucket: string, limit: number) => boolean
  send: (delivery: Delivery) => Promise<number>
}

function device(value: unknown): value is Device {
  const d = value as Device
  return (
    !!d &&
    typeof d.token === 'string' &&
    /^(?:[a-f0-9]{2}){16,128}$/.test(d.token) &&
    (d.environment === 'sandbox' || d.environment === 'production')
  )
}
function seal(d: Device, key: Buffer, now: number) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('syntax-grant/2'))
  return Buffer.concat([
    Buffer.of(2),
    nonce,
    cipher.update(JSON.stringify({ ...d, issued: now })),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64url')
}
function open(grant: string, { keys, now }: Services): Device | undefined {
  const bytes = Buffer.from(grant, 'base64url')
  // Never accept the preview grants that could have reached a SQLite backup.
  if (bytes[0] !== 2 || bytes.toString('base64url') !== grant) return
  for (const key of keys) {
    try {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(1, 13))
      cipher.setAAD(Buffer.from('syntax-grant/2'))
      cipher.setAuthTag(bytes.subarray(-16))
      const d = JSON.parse(
        Buffer.concat([cipher.update(bytes.subarray(13, -16)), cipher.final()]).toString(),
      )
      if (
        Number.isSafeInteger(d.issued) &&
        d.issued <= now + 60000 &&
        now - d.issued < 14 * 86400000 &&
        device(d)
      )
        return { token: d.token, environment: d.environment }
    } catch {
      /* Try the previous key during rotation. */
    }
  }
}
export const maxBytes = 4096
export async function handle(
  { method, path, address, body }: Request,
  s: Services,
): Promise<number> {
  if (method === 'GET' && path === '/healthz') return 200
  if (method !== 'POST' || (path !== '/v1/register' && path !== '/v1/push')) return 404
  if (body.length > maxBytes) return 413

  let b
  try {
    b = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    return 400
  }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 400
  const lane = path === '/v1/register' ? 'register' : b.kind === 'withdraw' ? 'withdraw' : 'alert'
  if (!s.allow(lane + ':ip:' + address, 120) || !s.allow(lane + ':total', 3000)) return 429
  let delivery: Delivery
  if (path === '/v1/register') {
    const attempt = b.attempt
    if (
      !device(b) ||
      Object.keys(b).length !== 3 ||
      typeof attempt !== 'string' ||
      !/^[a-f0-9]{32}$/.test(attempt)
    )
      return 400
    if (!s.allow('register:' + b.token, 3)) return 429
    delivery = {
      ...b,
      alert: false,
      payload: {
        aps: { 'content-available': 1 },
        attempt,
        grant: seal(b, s.keys[0]!, s.now),
        tokenHash: createHash('sha256').update(b.token).digest('hex'),
      },
    }
  } else {
    const { grant, ciphertext, collapse, kind } = b
    if (
      Object.keys(b).length !== 4 ||
      typeof grant !== 'string' ||
      !/^[-_A-Za-z0-9]{80,768}$/.test(grant) ||
      typeof collapse !== 'string' ||
      !/^[-_A-Za-z0-9]{43}$/.test(collapse) ||
      typeof ciphertext !== 'string' ||
      (kind !== 'alert' && kind !== 'withdraw')
    )
      return 400
    const bytes = Buffer.from(ciphertext, 'base64')
    if (
      bytes[0] !== 1 ||
      ![589, 2125].includes(bytes.length) ||
      bytes.toString('base64') !== ciphertext
    )
      return 400
    const d = open(grant, s)
    if (!d) return 410
    if (!s.allow(lane + ':grant:' + grant, 60) || !s.allow(lane + ':device:' + d.token, 90))
      return 429
    const alert = kind === 'alert'
    const aps = alert
      ? {
          alert: { title: 'Syntax', body: 'Open Syntax to check your chats.' },
          'mutable-content': 1,
        }
      : { 'content-available': 1 }
    delivery = { ...d, alert, collapse, payload: { aps, ciphertext } }
  }
  try {
    const status = await s.send(delivery)
    return status === 200 ? 202 : status === 410 ? 410 : status === 429 ? 429 : 502
  } catch {
    return 503
  }
}

// Bound memory even under a flood of distinct addresses. No raw identifiers in counters.
export function limiter() {
  let minute = -1
  const lanes = new Map<string, Map<string, number>>()
  return (bucket: string, limit: number) => {
    const now = Math.floor(Date.now() / 60000)
    if (now !== minute) {
      minute = now
      lanes.clear()
    }
    const lane = bucket.split(':', 1)[0]!
    const counts = lanes.get(lane) ?? new Map<string, number>()
    lanes.set(lane, counts)
    const key = createHash('sha256').update(bucket).digest('base64')
    const n = counts.get(key) ?? 0
    if (n >= limit || (!n && counts.size >= 20000)) return false
    counts.set(key, n + 1)
    return true
  }
}
