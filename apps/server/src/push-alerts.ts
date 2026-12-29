import {
  createCipheriv,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto'
import type { PhonePush, ResultOf } from '@harness/contracts'

type Inbox = ResultOf<'projects.list'>['projects']
type Kind = 'approval' | 'input' | 'failed' | 'finished' | 'withdraw'
type Phone = { id: string; push?: (PhonePush & { relay: string }) | undefined }
type Chat = { id: string; title: string; state: string }
type Target = { phone: PhonePush; foreground: boolean }
type Message = {
  sequence?: number
  chat: string
  title: string
  kind: Kind
  event: string
  issued: number
}

export function relayAddress(value: string | undefined) {
  if (!value) return
  try {
    const u = new URL(value)
    if (u.username || u.password || u.search || u.hash || u.pathname !== '/') return
    if (
      u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(u.hostname))
    )
      return u.origin
  } catch {
    /* Fail closed on bad configuration. */
  }
}

export function sealAlert(phone: PhonePush, message: Message) {
  const { privateKey, publicKey } = generateKeyPairSync('x25519')
  const recipient = createPublicKey({
    format: 'jwk',
    key: { kty: 'OKP', crv: 'X25519', x: phone.publicKey },
  })
  const secret = diffieHellman({ privateKey, publicKey: recipient })
  const salt = randomBytes(16)
  // The pairing secret also authenticates the sender. Anyone with just the public key
  // could otherwise manufacture a prompt. It never travels through the relay.
  const binding = Buffer.from(phone.binding, 'base64url')
  const context = Buffer.concat([Buffer.from('syntax-alert/1'), binding])
  const key = Buffer.from(hkdfSync('sha256', secret, salt, context, 32))
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const data = Buffer.from(JSON.stringify(message))
  if (data.length > 2048) throw Error('Oversized alert')
  const padded = Buffer.alloc(data.length <= 512 ? 512 : 2048)
  data.copy(padded)
  const bytes = Buffer.concat([
    Buffer.of(1),
    Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'),
    salt,
    nonce,
    cipher.update(padded),
    cipher.final(),
    cipher.getAuthTag(),
  ])
  return {
    grant: phone.grant,
    ciphertext: bytes.toString('base64'),
    collapse: createHmac('sha256', binding).update(message.chat).digest('base64url'),
    kind: message.kind === 'withdraw' ? 'withdraw' : 'alert',
  }
}

function changes(old: string | undefined, state: string): Kind | undefined {
  if (state === 'input' || state === 'approval' || (old && state === 'failed')) return state
  if (state === 'idle' && (old === 'working' || old === 'starting' || old === 'queued'))
    return 'finished'
}

// One budget across all chats and phones. Only the head of the queue
// schedules a wake-up when the relay asks us to slow down.
class RelayQueue {
  private running = 0
  private waiting = new Set<(ready: boolean) => void>()
  private until = 0
  private wake: ReturnType<typeof setTimeout> | undefined

  enter(signal: AbortSignal, expires: number) {
    const remaining = expires - Date.now()
    if (signal.aborted || remaining <= 0 || this.waiting.size >= 128) return false
    if (!this.waiting.size && this.until + 1000 < Date.now()) this.until = 0
    return new Promise<boolean>((resolve) => {
      const cancel = () => finish(false)
      const timer = setTimeout(cancel, remaining)
      timer.unref()
      const finish = (ready: boolean) => {
        this.waiting.delete(finish)
        signal.removeEventListener('abort', cancel)
        clearTimeout(timer)
        if (!this.waiting.size) {
          clearTimeout(this.wake)
          this.wake = undefined
        }
        resolve(ready)
      }
      signal.addEventListener('abort', cancel, { once: true })
      this.waiting.add(finish)
      this.pump()
    })
  }
  leave(response?: Response) {
    this.running--
    if (response?.status === 429) {
      const header = response.headers.get('retry-after')
      const now = Date.now()
      const until =
        header && /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header ?? '')
      this.until = Math.max(
        this.until,
        Number.isFinite(until) ? Math.max(now + 500, until) : now + 3000,
      )
    }
    this.pump()
  }
  private pump() {
    if (!this.waiting.size || this.wake || this.running >= 4) return
    const delay = this.until - Date.now()
    if (delay > 0) {
      this.wake = setTimeout(
        () => {
          this.wake = undefined
          this.pump()
        },
        Math.min(delay, 25000),
      )
      this.wake.unref()
      return
    }
    // Drain a throttled backlog one at a time, including fresh retries.
    if (this.until) this.until = Date.now() + 500
    this.running++
    this.waiting.values().next().value!(true)
    this.pump()
  }
}

export class PushAlerts {
  private queue = new RelayQueue()
  readonly relay = relayAddress(process.env['HARNESS_PUSH_RELAY_URL'])
  private previous: Map<string, Chat> | undefined
  private pending = new Map<string, ReturnType<typeof setTimeout>>()
  private sent = new Map<string, Set<string>>()
  private active = new Map<
    string,
    { controller: AbortController; valid: (targets: Map<string, Target>) => boolean }
  >()
  private closed = false
  private scheduled = false
  private sequence = 0
  private localPosts = new Map<string, Set<string>>()
  local(device: string, chat: string, kind: string) {
    const state = this.previous?.get(chat)?.state
    if (state !== (kind === 'finished' ? 'idle' : kind)) return
    const seen = this.localPosts.get(chat) ?? new Set<string>()
    seen.add(device)
    this.localPosts.set(chat, seen)
    this.active.get(device + ':' + chat)?.controller.abort()
  }
  constructor(
    private devices: () => readonly Phone[],
    private foreground: (id: string) => boolean,
    private drop: (id: string) => void,
    private read: () => Inbox,
    relay?: string,
  ) {
    if (relay) this.relay = relayAddress(relay)
  }
  private targets() {
    const targets = new Map<string, Target>()
    if (this.relay)
      for (const d of this.devices())
        if (d.push?.relay === this.relay)
          targets.set(d.id, { phone: d.push, foreground: this.foreground(d.id) })
    return targets
  }
  changed() {
    if (this.closed || !this.relay || this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      try {
        this.refresh()
      } catch {
        // A failed inbox read must not take down the desktop or replay stale transitions.
        this.reset()
      }
    })
  }
  clear(id: string) {
    this.sent.delete(id)
    for (const [key, request] of this.active)
      if (key.startsWith(id + ':')) {
        request.controller.abort()
        this.active.delete(key)
      }
  }
  close() {
    this.closed = true
    this.reset()
  }
  private reset() {
    for (const timer of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
    this.localPosts.clear()
    for (const request of this.active.values()) request.controller.abort()
    this.active.clear()
    this.sent.clear()
    this.previous = undefined
  }
  refresh() {
    if (this.closed) return
    const targets = this.targets()
    if (!targets.size) {
      this.reset()
      return
    }
    for (const id of this.sent.keys()) if (!targets.has(id)) this.clear(id)
    for (const [key, request] of this.active) {
      if (!request.valid(targets)) {
        request.controller.abort()
        this.active.delete(key)
      }
    }
    const before = this.previous
    const next = new Map<string, Chat>()
    for (const project of this.read())
      for (const s of project.sessions) {
        if (s.lifecycle?.state === 'settled' || s.lifecycle?.state === 'snoozed' || next.has(s.id))
          continue
        const state =
          s.status &&
          ['approval', 'input', 'failed', 'starting', 'working', 'queued'].includes(s.status)
            ? s.status
            : s.running
              ? 'working'
              : 'idle'
        next.set(s.id, { id: s.id, title: s.title, state })
      }
    this.previous = next
    if (!before) return
    for (const [id, chat] of before) {
      if (next.get(id)?.state === chat.state) continue
      clearTimeout(this.pending.get(id))
      this.pending.delete(id)
      this.localPosts.delete(id)
      for (const [device, target] of targets) {
        const pending = this.active.get(device + ':' + id)
        if (this.sent.get(device)?.delete(id) || pending)
          this.post(device, target.phone, chat, 'withdraw')
      }
    }
    for (const [id, chat] of next) {
      const old = before.get(id)?.state
      if (old === chat.state) continue
      const kind = changes(old, chat.state)
      if (!kind) continue
      const started = Date.now()
      this.pending.set(
        id,
        setTimeout(
          () => {
            this.pending.delete(id)
            if (Date.now() - started > 15000) return
            const current = this.previous?.get(id)
            if (!current || current.state !== chat.state) return
            for (const [device, target] of this.targets()) {
              if (target.foreground || this.localPosts.get(id)?.has(device)) continue
              if (kind === 'finished' ? target.phone.finished : target.phone.needs)
                this.post(device, target.phone, current, kind)
            }
          },
          kind === 'approval' || kind === 'input' ? 3500 : 300,
        ),
      )
    }
  }
  private post(id: string, phone: PhonePush, chat: Chat, kind: Kind) {
    const key = id + ':' + chat.id
    this.active.get(key)?.controller.abort()
    const request = new AbortController()
    const valid = (targets: Map<string, Target>) => {
      const live = targets.get(id)
      return (
        live?.phone.grant === phone.grant &&
        live.phone.binding === phone.binding &&
        (kind === 'withdraw' ||
          (!live.foreground && (kind === 'finished' ? live.phone.finished : live.phone.needs)))
      )
    }
    this.active.set(key, { controller: request, valid })
    const issued = Date.now()
    const sequence = (this.sequence = Math.max(issued * 1000, this.sequence + 1))
    void (async () => {
      try {
        const body = sealAlert(phone, {
          chat: chat.id,
          title:
            kind === 'withdraw'
              ? ''
              : Array.from(chat.title.trim().slice(0, 200)).slice(0, 100).join('') || 'New chat',
          kind,
          event: randomUUID(),
          issued,
          sequence,
        })
        for (const delay of [0, 500, 1500, 3500]) {
          if (request.signal.aborted) return
          if (delay)
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, delay * (0.75 + Math.random() * 0.5))
              request.signal.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer)
                  resolve()
                },
                { once: true },
              )
            })
          if (!(await this.queue.enter(request.signal, issued + 25000))) return
          let response: Response | undefined
          try {
            if (
              request.signal.aborted ||
              Date.now() - issued >= 25000 ||
              !valid(this.targets()) ||
              (kind !== 'withdraw' && this.previous?.get(chat.id)?.state !== chat.state)
            )
              return
            response = await fetch(this.relay + '/v1/push', {
              method: 'POST',
              redirect: 'error',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
              signal: AbortSignal.any([request.signal, AbortSignal.timeout(6000)]),
            })
          } catch {
            continue
          } finally {
            this.queue.leave(response)
          }
          void response.body?.cancel().catch(() => {})
          if (request.signal.aborted) return
          if (response.ok) {
            if (kind !== 'withdraw') {
              const accepted = this.sent.get(id) ?? new Set<string>()
              accepted.add(chat.id)
              this.sent.set(id, accepted)
            }
            return
          }
          if (response.status === 410 && this.targets().get(id)?.phone.grant === phone.grant)
            this.drop(id)
          if (response.status !== 429 && response.status < 500) return
        }
      } catch {
        /* Delivery is best effort. Never log the body or a network error. */
      } finally {
        if (this.active.get(key)?.controller === request) this.active.delete(key)
      }
    })()
  }
}
