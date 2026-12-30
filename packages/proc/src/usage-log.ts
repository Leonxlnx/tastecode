import { createHash } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'

const READ_CHUNK_BYTES = 1024 * 1024
const NEWLINE = 0x0a
// Small, contiguous records stay on the original decode path.
const FILTER_INLINE_BYTES = 64 * 1024
type LineMarker = { bytes: Buffer; maxBytes?: number }
/** How many bytes at the start of a log, and just before a checkpoint, must be unchanged to resume. */
const FINGERPRINT_BYTES = 4096

/**
 * Where a parse of an append-only log stopped: just past its last complete
 * line. The hashes cover the log's first bytes and the bytes just before that
 * point, so a log that was rewritten, truncated or rotated since is read again
 * from its start instead of from the offset.
 */
export type UsageLogPosition = { offset: number; head: string; tail: string }

/** A parse that can continue where it stopped. `state` is the adapter parser's own. */
export type UsageCheckpoint = { position: UsageLogPosition; state: unknown }

export type UsageLogRead<Entry> = {
  entries: Entry[]
  /** True when `entries` hold only what the lines after the given checkpoint add. */
  appended: boolean
  /** Absent when the next read has to start over, for example after an unterminated last line. */
  checkpoint?: UsageCheckpoint
}

/**
 * An adapter's parser for one JSONL log. `line` sees candidates in file order;
 * `finish` turns what the lines left in the state into usage entries.
 */
export type UsageLogParser<Entry, State> = {
  create(filePath: string): State
  /** Restores a state `finish` saved; undefined when it is not one this parser can use. */
  restore(saved: unknown, filePath: string): State | undefined
  line(state: State, line: string): void
  /** A terminated line without any applicable ASCII marker cannot affect this parser. */
  markers?: readonly LineMarker[]
  /**
   * The entries the parsed lines add, and the state to save for the next read.
   * `saved` is absent while later lines could still withdraw entries returned
   * now; the next read then starts over. After a restore, returning undefined
   * means the new lines cannot be added to what was counted before, and the
   * whole log is read again.
   */
  finish(state: State): { entries: Entry[]; saved?: unknown } | undefined
}

/**
 * Parses a JSONL log line by line in one streaming pass. With a checkpoint
 * from an earlier read it parses only the lines appended since, as long as
 * the log still starts and continues the way it did then.
 */
export async function readUsageLog<Entry, State>(
  filePath: string,
  parser: UsageLogParser<Entry, State>,
  checkpoint?: UsageCheckpoint,
): Promise<UsageLogRead<Entry>> {
  const handle = await open(filePath, 'r')
  try {
    if (isUsageCheckpoint(checkpoint)) {
      const resumed = await resume(handle, filePath, parser, checkpoint)
      if (resumed) return resumed
    }
    const parsed = await parse(handle, parser, parser.create(filePath), 0)
    if (!parsed) throw new Error('A usage log parser rejected a read from the start of the log.')
    return { ...parsed, appended: false }
  } finally {
    await handle.close()
  }
}

/** A longer line of a stream is left out: it cannot be read a second time, and counts are short. */
const STREAM_LINE_BYTES = 16 * 1024 * 1024

/** Parses a log that comes as a stream, from its beginning to its end. */
export async function readUsageStream<Entry, State>(
  chunks: AsyncIterable<Buffer>,
  filePath: string,
  parser: UsageLogParser<Entry, State>,
): Promise<Entry[]> {
  const state = parser.create(filePath)
  const wanted = (bytes: Buffer) =>
    !parser.markers?.length ||
    bytes.length < FILTER_INLINE_BYTES ||
    parser.markers.some(
      ({ bytes: token, maxBytes }) =>
        (maxBytes === undefined || bytes.length <= maxBytes) && bytes.includes(token),
    )
  /** The pieces of a line that goes over several chunks. */
  let pieces: Buffer[] = []
  let length = 0
  const add = (piece: Buffer) => {
    length += piece.length
    if (length > STREAM_LINE_BYTES) pieces = []
    else pieces.push(piece)
  }
  const line = (): Buffer | undefined => {
    const bytes = pieces.length === 1 ? pieces[0] : Buffer.concat(pieces)
    const whole = length <= STREAM_LINE_BYTES
    pieces = []
    length = 0
    return whole ? bytes : undefined
  }
  for await (const chunk of chunks) {
    let from = 0
    for (let end = chunk.indexOf(NEWLINE); end !== -1; end = chunk.indexOf(NEWLINE, from)) {
      add(chunk.subarray(from, end))
      from = end + 1
      const bytes = line()
      if (bytes && wanted(bytes)) parser.line(state, decodeLine(bytes))
    }
    if (from < chunk.length) add(chunk.subarray(from))
  }
  const tail = length > 0 ? line() : undefined
  if (tail && wanted(tail)) {
    const text = decodeLine(tail)
    if (isCompleteJson(text)) parser.line(state, text)
  }
  const finished = parser.finish(state)
  if (!finished) throw new Error('A usage log parser rejected a read from the start of the log.')
  return finished.entries
}

export function isUsageCheckpoint(value: unknown): value is UsageCheckpoint {
  if (typeof value !== 'object' || value === null || !('state' in value)) return false
  const position = (value as { position?: Partial<UsageLogPosition> }).position
  return (
    typeof position === 'object' &&
    position !== null &&
    Number.isSafeInteger(position.offset) &&
    (position.offset ?? 0) > 0 &&
    typeof position.head === 'string' &&
    typeof position.tail === 'string'
  )
}

async function resume<Entry, State>(
  handle: FileHandle,
  filePath: string,
  parser: UsageLogParser<Entry, State>,
  checkpoint: UsageCheckpoint,
): Promise<UsageLogRead<Entry> | undefined> {
  const { offset } = checkpoint.position
  const { size } = await handle.stat()
  if (size < offset) return undefined
  const current = await positionAt(handle, offset)
  if (current.head !== checkpoint.position.head || current.tail !== checkpoint.position.tail) {
    return undefined
  }
  const state = parser.restore(checkpoint.state, filePath)
  if (state === undefined) return undefined
  if (size === offset) return { entries: [], appended: true, checkpoint }
  const parsed = await parse(handle, parser, state, offset)
  return parsed && { ...parsed, appended: true }
}

async function parse<Entry, State>(
  handle: FileHandle,
  parser: UsageLogParser<Entry, State>,
  state: State,
  start: number,
): Promise<Omit<UsageLogRead<Entry>, 'appended'> | undefined> {
  const { end, tail } = await forEachLine(
    handle,
    start,
    (line) => parser.line(state, line),
    parser.markers,
  )
  // A last line without its newline is usually still being written. Parsed
  // only once it is complete JSON; the checkpoint then cannot sit after it.
  const completeTail = tail !== undefined && isCompleteJson(tail)
  if (completeTail) parser.line(state, tail)
  const finished = parser.finish(state)
  if (!finished) return undefined
  if (completeTail || finished.saved === undefined || end === 0) {
    return { entries: finished.entries }
  }
  return {
    entries: finished.entries,
    checkpoint: { position: await positionAt(handle, end), state: finished.saved },
  }
}

/**
 * Hands candidate newline-terminated lines from byte `start` to `onLine`, without
 * its line break (`\n` or `\r\n`). Returns the byte offset just past the last
 * line break and the text after it, if the file does not end with one.
 */
async function forEachLine(
  handle: FileHandle,
  start: number,
  onLine: (line: string) => void,
  markers?: readonly LineMarker[],
): Promise<{ end: number; tail: string | undefined }> {
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES)
  /** Pieces of a line that spans chunks; copied, because `chunk` is reused. */
  let carry: Buffer[] = []
  const filter = markers?.length ? new MarkerScan(markers) : undefined
  let position = start
  let end = start
  for (;;) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position)
    if (bytesRead === 0) break
    const view = chunk.subarray(0, bytesRead)
    let from = 0
    let newline = view.indexOf(NEWLINE)
    while (newline !== -1) {
      let bytes = view.subarray(from, newline)
      if (filter && end < position) {
        filter.observe(bytes)
        if (filter.accepts(position + newline - end))
          onLine(await readLineAt(handle, end, position + newline))
        filter.reset()
      } else if (carry.length > 0) {
        carry.push(bytes)
        bytes = Buffer.concat(carry)
        carry = []
        onLine(decodeLine(bytes))
      } else if (
        !markers?.length ||
        bytes.length < FILTER_INLINE_BYTES ||
        markers.some(
          ({ bytes: token, maxBytes }) =>
            (maxBytes === undefined || bytes.length <= maxBytes) && bytes.includes(token),
        )
      ) {
        onLine(decodeLine(bytes))
      }
      from = newline + 1
      end = position + from
      newline = view.indexOf(NEWLINE, from)
    }
    if (from < bytesRead) {
      if (filter) filter.observe(view.subarray(from))
      else carry.push(Buffer.from(view.subarray(from)))
    }
    position += bytesRead
  }
  const tail =
    filter && end < position
      ? await readLineAt(handle, end, position)
      : carry.length
        ? decodeLine(Buffer.concat(carry))
        : undefined
  return { end, tail }
}

/** A possible match, or the unterminated tail whose JSON validity controls the checkpoint. */
async function readLineAt(handle: FileHandle, start: number, end: number): Promise<string> {
  const bytes = Buffer.allocUnsafe(end - start)
  let filled = 0
  while (filled < bytes.length) {
    const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, start + filled)
    if (!bytesRead) break
    filled += bytesRead
  }
  return decodeLine(bytes.subarray(0, filled))
}

/** A spanning row retains at most one marker's worth of previous bytes. */
class MarkerScan {
  readonly #found = new Set<number>()
  readonly #overlap: number
  #tail = Buffer.alloc(0)

  constructor(private readonly markers: readonly LineMarker[]) {
    this.#overlap = Math.max(0, ...markers.map(({ bytes }) => bytes.length - 1))
  }

  observe(bytes: Buffer): void {
    const seam = this.#tail.length
      ? Buffer.concat([this.#tail, bytes.subarray(0, this.#overlap)])
      : undefined
    this.markers.forEach(({ bytes: token }, index) => {
      if (!this.#found.has(index) && (bytes.includes(token) || seam?.includes(token)))
        this.#found.add(index)
    })
    const last = bytes.length < this.#overlap && seam ? seam : bytes
    this.#tail = Buffer.from(last.subarray(Math.max(0, last.length - this.#overlap)))
  }

  accepts(length: number): boolean {
    return this.markers.some(
      ({ maxBytes }, index) =>
        this.#found.has(index) && (maxBytes === undefined || length <= maxBytes),
    )
  }

  reset(): void {
    this.#found.clear()
    this.#tail = Buffer.alloc(0)
  }
}

async function positionAt(handle: FileHandle, offset: number): Promise<UsageLogPosition> {
  const tailStart = Math.max(offset - FINGERPRINT_BYTES, 0)
  return {
    offset,
    head: await hashBytes(handle, 0, Math.min(offset, FINGERPRINT_BYTES)),
    tail: await hashBytes(handle, tailStart, offset - tailStart),
  }
}

async function hashBytes(handle: FileHandle, start: number, length: number): Promise<string> {
  const bytes = Buffer.alloc(length)
  const { bytesRead } = await handle.read(bytes, 0, length, start)
  return createHash('sha1').update(bytes.subarray(0, bytesRead)).digest('base64')
}

function decodeLine(bytes: Buffer): string {
  const text = bytes.toString('utf8')
  return text.endsWith('\r') ? text.slice(0, -1) : text
}

function isCompleteJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}
