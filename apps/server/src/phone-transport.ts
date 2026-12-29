import { publicPhoneFrame } from './phone-policy.js'
import { createHash, randomUUID } from 'node:crypto'
import { deflateRaw } from 'node:zlib'
import type { PushSocket } from './push-bus.js'
import { MAX_PHONE_FRAME_BYTES } from './phone-noise.js'

// A fixed JSON dictionary, identical in LinkClient. No adaptive dictionary: a
// guessed value can never get a shorter encoding by matching a private value.
// Only complete property names have codes. JSON cannot contain bare C0 bytes.
const keys = [
  'id',
  'type',
  'threadId',
  'turnId',
  'itemId',
  'createdAt',
  'updatedAt',
  'status',
  'provider',
  'title',
  'running',
  'event',
  'seq',
  'item',
  'text',
  'role',
  'name',
  'attachments',
  'path',
  'model',
  'pinned',
  'unread',
  'agent',
  'accountId',
  'data',
  'channel',
  'sequence',
  'result',
  'events',
  'projectId',
  'connectionId',
]
const codes = new Map(keys.map((key, i) => [JSON.stringify(key) + ':', String.fromCharCode(i + 1)]))
const properties = new RegExp('"(' + keys.join('|') + ')":', 'g')

export const PART = 4096

type Done = (error?: Error) => void

export function encodePart(raw: Buffer, last: boolean): Buffer {
  // latin1 is a reversible byte mapping, including across a split UTF-8 scalar.
  const text = raw.toString('latin1')
  const packed = raw.some((byte) => byte < 32)
    ? text
    : text.replace(properties, (key) => codes.get(key)!)
  const result = Buffer.allocUnsafe(packed.length + 2)
  result[0] = 255
  result[1] = Number(last) | (packed.length < raw.length ? 2 : 0)
  result.write(packed, 2, 'latin1')
  return result
}

// A fresh stream per approved success or push. Never infer the method from
// response contents, compress an error or use a dictionary from another frame.
const compressReplies = new Set([
  'projects.list',
  'projects.browse',
  'search.sessions',
  'thread.history',
  'thread.item',
  'thread.queue',
  'thread.diff',
  'thread.turnDiff',
  'thread.subagents',
  'thread.subagentTranscript',
  'workspace.diff',
  'workspace.branches',
  'pullRequests.files',
  'models.list',
  'attachments.read',
])
const compressPushes = new Set([
  'thread.event',
  'thread.queue',
  'subagent.event',
  'sideChat.event',
  'projects.changed',
])

type Bulk = {
  raw: Buffer
  done: Done
  push: boolean
  offset: number
  compress: boolean
  dictionary: boolean
  packed?: Buffer
}

export function compressFrame(raw: Buffer, complete: (data?: Buffer) => void): void {
  deflateRaw(raw, { level: 3 }, (error, compressed) => {
    if (error) return complete()
    const size = Math.ceil((compressed.length + 8) / 256) * 256
    if (size >= raw.length) return complete()
    // Both lengths and all padding are inside the authenticated ciphertext.
    const packed = Buffer.alloc(size)
    packed.writeUInt32BE(raw.length)
    packed.writeUInt32BE(compressed.length, 4)
    compressed.copy(packed, 8)
    complete(packed)
  })
}

/** One bulk stream, with a receiver-advertised window. TCP write completion
 * alone can put megabytes in front of the next approval on a slow radio. */
export class PhoneWriter {
  #queue: Bulk[] = []
  #compressing = false
  #outstanding = 0
  #bytes = 0
  #pushes = 0
  constructor(
    private readonly write: (data: Buffer, done: Done) => void,
    private readonly window = 4,
    private readonly deflate = false,
  ) {}

  send(frame: string, done: Done = () => {}, method?: string) {
    const raw = Buffer.from(frame)
    const push = frame.startsWith('{"channel":')
    if (
      raw.length > MAX_PHONE_FRAME_BYTES ||
      this.#bytes + raw.length > MAX_PHONE_FRAME_BYTES + 1024 * 1024 ||
      this.#queue.length >= 2048
    ) {
      done(new Error('Phone needs to resync'))
      return
    }
    // Preserve push order even if the previous push was a large tool result.
    if (raw.length < 1024 && (!push || !this.#pushes)) {
      this.write(raw, done)
      return
    }
    this.#bytes += raw.length
    if (push) this.#pushes++
    const dictionary =
      raw.length >= 1024 &&
      (push
        ? compressPushes.has(frame.slice(12, frame.indexOf('"', 12)))
        : !!method && compressReplies.has(method))
    this.#queue.push({
      raw,
      done,
      push,
      offset: 0,
      compress: this.deflate && dictionary,
      dictionary,
    })
    this.#pump()
  }

  // The final leave receipt may still go out. Nothing already queued can
  // follow it, even if compression finishes or another receipt arrives.
  discard() {
    this.#bytes = 0
    this.#pushes = 0
    for (const entry of this.#queue.splice(0)) entry.done()
  }

  // Only an unsent tail can be withdrawn. A reset marker clears its
  // authenticated prefix before the next reply can reuse the assembly buffer.
  cancel(id: string) {
    const prefix = Buffer.from('{"id":' + JSON.stringify(id) + ',')
    const index = this.#queue.findIndex(
      (e) => !e.push && e.raw.subarray(0, prefix.length).equals(prefix),
    )
    if (index < 0) return
    const [entry] = this.#queue.splice(index, 1)
    if (!entry) return
    this.#bytes -= entry.raw.length
    if (entry.offset) this.write(Buffer.from([254]), () => {})
    entry.done()
    this.#pump()
  }

  ack() {
    if (!this.#outstanding) throw Error('Unexpected receipt')
    this.#outstanding--
    this.#pump()
  }

  #pump() {
    if (this.#compressing) return
    while (this.#queue.length && this.#outstanding < this.window) {
      const entry = this.#queue[0]!
      if (entry.compress) {
        this.#compressing = true
        entry.compress = false
        compressFrame(entry.raw, (packed) => {
          if (packed) entry.packed = packed
          this.#compressing = false
          this.#pump()
        })
        return
      }
      const payload = entry.packed ?? entry.raw
      const start = entry.offset
      entry.offset = Math.min(start + PART, payload.length)
      const last = entry.offset === payload.length
      if (last) {
        this.#queue.shift()
        this.#bytes -= entry.raw.length
        if (entry.push) this.#pushes--
      }
      this.#outstanding++
      const part = payload.subarray(start, entry.offset)
      const wire = entry.packed
        ? Buffer.concat([Buffer.from([255, 4 | Number(last)]), part])
        : entry.dictionary
          ? encodePart(part, last)
          : Buffer.concat([Buffer.from([255, Number(last)]), part])
      this.write(wire, last ? entry.done : () => {})
    }
  }
}

/** A device owns one broadcast subscription even when two routes race.
 * Terminal output and welcome are socket-specific and never enter replay. */
export class PhoneReplay implements PushSocket {
  readonly token = randomUUID()
  readonly OPEN = 1
  readyState = 1
  #frames: string[] = []
  #bytes = 0
  #sequence = 0
  #links = new Set<PushSocket>()
  #timer: ReturnType<typeof setTimeout> | undefined
  detach: () => void = () => {}
  constructor(
    private readonly allowed: ReadonlySet<string>,
    private readonly expire: () => void,
    private readonly filter?: (channel: string, data?: unknown) => boolean,
  ) {}
  accepts(channel: string, data?: unknown) {
    return (
      this.allowed.has(channel) &&
      this.filter?.(channel, data) !== false &&
      !channel.startsWith('terminal.') &&
      channel !== 'server.welcome'
    )
  }
  since(token: string | undefined, seq: number): string[] | undefined {
    if (token !== this.token || seq > this.#sequence || seq < this.#sequence - this.#frames.length)
      return
    return this.#frames.slice(this.#frames.length - (this.#sequence - seq))
  }
  get sequence() {
    return this.#sequence
  }
  attach(link: PushSocket, frames: string[] = []) {
    clearTimeout(this.#timer)
    this.#links.add(link)
    for (const frame of frames) this.#deliver(link, frame)
  }
  remove(link: PushSocket) {
    if (!this.#links.delete(link) || this.#links.size) return
    this.#timer = setTimeout(() => this.terminate(), 120_000)
    this.#timer.unref()
  }
  #deliver(link: PushSocket, frame: string) {
    if (link.readyState === link.OPEN)
      link.send(frame, (error) => {
        if (error) link.terminate()
      })
  }
  send(frame: string, done?: Done) {
    frame = publicPhoneFrame(frame)
    this.#sequence++
    this.#frames.push(frame)
    this.#bytes += Buffer.byteLength(frame)
    while (this.#frames.length > 512 || this.#bytes > 256 * 1024)
      this.#bytes -= Buffer.byteLength(this.#frames.shift()!)
    for (const link of this.#links) this.#deliver(link, frame)
    done?.()
  }
  terminate() {
    if (this.readyState !== 1) return
    this.readyState = 3
    clearTimeout(this.#timer)
    this.detach()
    this.expire()
    this.#frames = []
    for (const link of this.#links) link.terminate()
    this.#links.clear()
  }
}

// Validate the current, already phone-filtered result. The request id changes
// on every call, so only hash the serialized value after the envelope prefix.
export function phoneSnapshot(id: string, method: string, request: unknown, frame: string): string {
  const known = (request as { known?: unknown }).known
  if (
    typeof known !== 'string' ||
    frame.length < 512 ||
    frame.length > 2_000_000 ||
    ![
      'projects.list',
      'models.list',
      'providers.list',
      'providers.roster',
      'accounts.list',
      'models.hidden',
      'composer.defaults',
      'thread.settings',
      'sidebar.settings',
      'projects.browse',
      'commands.list',
      'workspace.branches',
      'pullRequests.list',
      'schedules.list',
      'thread.queue',
      'accounts.pool',
    ].includes(method)
  )
    return frame
  const prefix = '{"id":' + JSON.stringify(id) + ',"result":'
  if (!frame.startsWith(prefix)) return frame
  const tag = createHash('sha256').update(frame.slice(prefix.length)).digest('base64url')
  return known === tag
    ? JSON.stringify({ id, unchanged: tag })
    : frame.slice(0, -1) + ',"tag":"' + tag + '"}'
}

// Validate the batch envelope before dispatch. Each entry then goes through
// the same authorization, method schema and response path as a single RPC.
const batchReads = new Set([
  'providers.list',
  'providers.roster',
  'accounts.list',
  'models.hidden',
  'composer.defaults',
  'sidebar.settings',
  'alerts.status',
  'preferences.get',
  'models.list',
  'accounts.pool',
  'projects.list',
  'thread.settings',
  'thread.queue',
  'thread.history',
  'workspace.diff',
])
export function unpackReads(text: string): string[] {
  if (text.length > 9000) throw Error('Oversized phone batch')
  const entries: unknown = JSON.parse(text)
  if (!Array.isArray(entries) || !entries.length || entries.length > 8)
    throw Error('Invalid phone batch')
  return entries.map((entry) => {
    if (!entry || typeof entry.id !== 'string' || !batchReads.has(entry.method))
      throw Error('Not a batch read')
    return JSON.stringify(entry)
  })
}
