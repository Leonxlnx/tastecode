import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import path from 'node:path'
import { pipeline, Readable } from 'node:stream'
import * as zlib from 'node:zlib'

/**
 * Codex packs a rollout nobody wrote to for a week into `<rollout>.jsonl.zst` and deletes the
 * plain one. It keeps the time of the last change, names the plain file in its state index all
 * the same, and unpacks the file beside itself when the thread goes on
 * (openai/codex, codex-rs/rollout/src/compression.rs).
 */
const PACKED = '.zst'
const PLAIN_ROLLOUT = '.jsonl'

export const isPacked = (file: string): boolean => file.endsWith(PLAIN_ROLLOUT + PACKED)

export const isRollout = (file: string): boolean => file.endsWith(PLAIN_ROLLOUT) || isPacked(file)

/** The name a rollout has when it is not packed; both forms are one rollout. */
export const plainPath = (file: string): string =>
  isPacked(file) ? file.slice(0, -PACKED.length) : file

export const packedPath = (file: string): string => plainPath(file) + PACKED

/** Leaves out every packed file whose plain one lies beside it: Codex goes by the plain one. */
export function withoutTwins<Entry>(entries: Entry[], fileOf: (entry: Entry) => string): Entry[] {
  const files = new Set(entries.map(fileOf))
  return entries.filter((entry) => {
    const file = fileOf(entry)
    return !isPacked(file) || !files.has(plainPath(file))
  })
}

/** Where a rollout is now: Codex packs and unpacks one between a listing and a read. */
export async function presentRollout(file: string): Promise<string> {
  const plain = plainPath(file)
  for (const form of [plain, plain + PACKED]) {
    const found = await stat(form).then(
      (info) => info.isFile(),
      () => false,
    )
    if (found) return form
  }
  return file
}

/** A packed rollout that ends too early, or whose bytes are not what Codex wrote. */
export class UnreadableRollout extends Error {
  /** The server keeps what it has of the chat, and says this where it has nothing. */
  readonly code = 'UNREADABLE_PROVIDER_HISTORY'
}

const damaged = (file: string) =>
  new UnreadableRollout(
    `Codex's saved file of this chat is damaged and cannot be read: ${path.basename(file)}`,
  )

const told = new Set<string>()
/** Says once that a rollout cannot be read, where what was read of it is used all the same. */
export function noteUnreadable(error: unknown): void {
  if (!(error instanceof UnreadableRollout) || told.has(error.message)) return
  told.add(error.message)
  console.warn(`[codex] ${error.message}`)
}

const FRAME = 0xfd2fb528
const SKIPPABLE = 0x184d2a50
const LARGEST_HEADER = 18
const INPUT_BYTES = 1024 * 1024

type FrameHeader = { length: number; checksum: boolean; contents?: number }

/** What a frame says about itself after its first four bytes, and how long that is. */
function frameHeader(bytes: Buffer): FrameHeader | undefined {
  const descriptor = bytes[0]
  if (descriptor === undefined) return undefined
  const single = (descriptor & 0x20) !== 0
  const contentsFlag = descriptor >> 6
  const before = 1 + (single ? 0 : 1) + [0, 1, 2, 4][descriptor & 3]!
  const contentsBytes = contentsFlag === 0 ? (single ? 1 : 0) : 1 << contentsFlag
  const length = before + contentsBytes
  if (bytes.length < length) return undefined
  const contents =
    contentsBytes === 0
      ? undefined
      : contentsBytes === 8
        ? Number(bytes.readBigUInt64LE(before))
        : bytes.readUIntLE(before, contentsBytes) + (contentsBytes === 2 ? 256 : 0)
  return {
    length,
    checksum: (descriptor & 4) !== 0,
    ...(contents === undefined ? {} : { contents }),
  }
}

/**
 * How many bytes a packed rollout holds, as its beginning says: Codex writes the size there, so
 * nothing is unpacked for it. Undefined when it does not say. A file of several frames says only
 * how long its first is, so it never counts as equal to its plain form; that costs one more read.
 */
export async function unpackedSize(file: string): Promise<number | undefined> {
  const handle = await open(file, 'r')
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(LARGEST_HEADER), 0)
    const header = buffer.subarray(0, bytesRead)
    if (header.length < 5 || header.readUInt32LE(0) !== FRAME) return undefined
    return frameHeader(header.subarray(4))?.contents
  } finally {
    await handle.close()
  }
}

/**
 * Follows the frames of a packed file by their headers. Node's unpacker drops what comes after
 * a frame in the same piece of input, and takes a file that was cut off for a whole one.
 */
class Frames {
  /** The bytes of a header that is not whole yet, and how many it has at least. */
  #held: Buffer = Buffer.alloc(0)
  #needs = 4
  #part: 'start' | 'header' | 'block' | 'skipped' = 'start'
  /** How many bytes of contents are left, and whether the frame ends behind them. */
  #contents = 0
  #last = false
  #checksum = false
  #count = 0

  constructor(private readonly file: string) {}

  /** Whether the file may end here. */
  get complete(): boolean {
    return this.#count > 0 && this.#part === 'start' && this.#held.length === 0
  }

  /** Cuts a piece of the file where a frame ends. */
  *cut(chunk: Buffer): Generator<Buffer> {
    let from = 0
    let at = 0
    while (at < chunk.length) {
      if (this.#contents > 0) {
        const taken = Math.min(this.#contents, chunk.length - at)
        this.#contents -= taken
        at += taken
      } else {
        const taken = Math.min(this.#needs - this.#held.length, chunk.length - at)
        this.#held = Buffer.concat([this.#held, chunk.subarray(at, at + taken)])
        at += taken
        if (this.#held.length === this.#needs) this.#read(this.#held)
      }
      if (this.#contents > 0 || !this.#last) continue
      this.#last = false
      this.#part = 'start'
      this.#needs = 4
      this.#count += 1
      yield chunk.subarray(from, at)
      from = at
    }
    if (from < chunk.length) yield chunk.subarray(from)
  }

  #read(header: Buffer): void {
    if (this.#part === 'header') {
      const found = frameHeader(header)
      // Its first byte says how long the header is.
      if (!found) {
        this.#needs = header.length + 1
        return
      }
      this.#checksum = found.checksum
      this.#expect('block', 3)
    } else if (this.#part === 'block') {
      const block = header.readUIntLE(0, 3)
      const kind = (block >> 1) & 3
      if (kind === 3) throw damaged(this.file)
      this.#last = (block & 1) === 1
      this.#contents = kind === 1 ? 1 : block >> 3
      if (this.#last && this.#checksum) this.#contents += 4
      this.#expect('block', 3)
    } else if (this.#part === 'skipped') {
      this.#contents = header.readUInt32LE(0)
      this.#last = true
      this.#expect('start', 4)
    } else {
      const start = header.readUInt32LE(0)
      if (start === FRAME) this.#expect('header', 1)
      else if ((start & 0xfffffff0) >>> 0 === SKIPPABLE) this.#expect('skipped', 4)
      else throw damaged(this.file)
    }
  }

  #expect(part: 'start' | 'header' | 'block' | 'skipped', bytes: number): void {
    this.#part = part
    this.#needs = bytes
    this.#held = Buffer.alloc(0)
  }
}

/** Whether this Node can unpack at all: 22.15 and later can. */
const canUnpack = () => typeof zlib.createZstdDecompress === 'function'

/**
 * The bytes of a packed rollout from its beginning, piece by piece: neither the whole of it nor
 * a copy on the disk. `piece`: how much is unpacked at once, small where only the first lines count.
 */
export async function* unpacked(file: string, piece = 1024 * 1024): AsyncGenerator<Buffer> {
  if (!canUnpack())
    throw new UnreadableRollout(
      'Codex packed the saved file of this chat, and this version of Node cannot unpack it.',
    )
  const input = createReadStream(file, { highWaterMark: Math.min(INPUT_BYTES, piece) })
  const output = zlib.createZstdDecompress({ chunkSize: piece })
  const frames = new Frames(file)
  let failure: unknown
  const done = pipeline(
    input,
    async function* (chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) yield* frames.cut(chunk)
    },
    output,
    (error) => {
      failure = error
    },
  )
  try {
    for await (const chunk of done) yield chunk as Buffer
    // A file that was cut off gives all it has before it is called damaged.
    if (!frames.complete) throw damaged(file)
  } catch (error) {
    const cause = failure ?? error
    const { code } = cause as NodeJS.ErrnoException
    throw typeof code === 'string' && /^(?:ZSTD|Z)_/.test(code) ? damaged(file) : cause
  } finally {
    input.destroy()
    output.destroy()
  }
}

/** The bytes of a rollout in either form, for a reader that takes a stream. */
export function rolloutStream(file: string): Readable {
  return isPacked(file)
    ? Readable.from(unpacked(file, 64 * 1024), { objectMode: false })
    : createReadStream(file)
}

/**
 * A packed rollout that is being unpacked, standing at one place of its plain bytes. There is no
 * way to a place in such a file but through all that comes before it, so a read that ends
 * halfway keeps this for the next one to go on with.
 */
export class UnpackedRollout {
  /** The place in the plain rollout where the next piece begins. */
  position = 0
  readonly #pieces: AsyncGenerator<Buffer>
  #ahead: Buffer[] = []

  constructor(readonly file: string) {
    this.#pieces = unpacked(file)
  }

  /** Undefined at the end of the rollout. */
  async next(): Promise<Buffer | undefined> {
    const piece = this.#ahead.shift() ?? (await this.#pieces.next()).value
    if (piece) this.position += piece.length
    return piece || undefined
  }

  /** Goes back to where these pieces, the last ones that were taken, begin. */
  putBack(pieces: Buffer[]): void {
    this.#ahead.unshift(...pieces.filter((piece) => piece.length > 0))
    this.position -= pieces.reduce((total, piece) => total + piece.length, 0)
  }

  /** False when the rollout ends before that place, or this stands behind it already. */
  async goTo(position: number, signal?: AbortSignal): Promise<boolean> {
    if (position < this.position) return false
    while (this.position < position) {
      signal?.throwIfAborted()
      const piece = await this.next()
      if (!piece) return false
      if (this.position > position)
        this.putBack([piece.subarray(piece.length - (this.position - position))])
    }
    return true
  }

  /** The next bytes, which stay the next ones. */
  async peek(bytes: number): Promise<Buffer> {
    const pieces: Buffer[] = []
    for (let length = 0; length < bytes; length += pieces.at(-1)!.length) {
      const piece = await this.next()
      if (!piece) break
      pieces.push(piece)
    }
    this.putBack(pieces)
    return Buffer.concat(pieces).subarray(0, bytes)
  }

  async close(): Promise<void> {
    this.#ahead = []
    await this.#pieces.return(undefined)
  }
}
