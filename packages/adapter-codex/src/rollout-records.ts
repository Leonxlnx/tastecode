import { createReadStream, type ReadStream } from 'node:fs'
import { isPacked, UnpackedRollout, UnreadableRollout } from './compressed-rollout.js'
import { innerRoot, type TurnPlace } from './history-transcript.js'
import { object } from './history-values.js'
import type { RolloutEnd } from './rollout-files.js'
import { recordTrimmer } from './trimmed-record.js'

type JsonObject = Record<string, unknown>
/** Takes a record, its position among all and in the file, and its line. `false` ends the scan. */
type Visit = (
  index: number,
  record: JsonObject,
  length: number,
  bytes: number,
  line: Buffer,
) => boolean | void
type Trim = ReturnType<typeof recordTrimmer>

const LINE_FEED = 0x0a
const PREFIX_BYTES = 256
// V8 cannot hold a longer string, so such a line could never be parsed.
const MAX_LINE_BYTES = 512 * 1024 * 1024
// Codex writes scalar fields such as the timestamp and ordinal, then the record
// type, then the payload with its own type first. Anything else is parsed.
const SCALAR_FIELD = String.raw`"[a-z_]+":(?:-?\d+(?:\.\d+)?|"[^"\\]*"|true|false|null),`
const RECORD_PREFIX = new RegExp(
  String.raw`^\{(?:${SCALAR_FIELD})*"type":"([a-z_]+)"(?:,(?:${SCALAR_FIELD})*"payload":\{"type":"([a-z_]+)")?`,
)
/** The record and event types `parseCodexHistory` reads. */
const TRANSCRIPT_RECORDS = new Set(['turn_context', 'event_msg', 'response_item'])
const TRANSCRIPT_EVENTS = new Set([
  'task_started',
  'task_complete',
  'turn_aborted',
  'task_failed',
  'thread_rolled_back',
  'item_completed',
  'user_message',
  'agent_message',
  'agent_reasoning',
])
const TURN_ENDS = new Set(['task_complete', 'turn_aborted', 'task_failed'])

/**
 * Hands over the rollout records the transcript parser reads, in order, each with its
 * position among all records and in the file. A long task's rollout holds hundreds of
 * megabytes of compaction snapshots and tool images, and each open or send
 * after a turn parsed all of it again. Records the parser ignores, and
 * response items of turns already in the local log, are skipped by their
 * prefix without being decoded. Nothing from `end` on is read, and nothing before `from`.
 * `trim` takes the place of the one that counts the changed files of the whole scan together.
 * An aborted `signal` ends the scan like the end of the file.
 * `packed` is a packed rollout that stands at `from`, or at its beginning. When `visit` ends the
 * scan it is left standing at that record.
 */
export async function readTranscriptRecords(
  file: string,
  localTurnIds: ReadonlySet<string> | undefined,
  visit: Visit,
  {
    end,
    from,
    trim,
    signal,
    packed,
  }: {
    end?: RolloutEnd | undefined
    from?: TurnPlace
    trim?: Trim
    signal?: AbortSignal | undefined
    packed?: UnpackedRollout | undefined
  } = {},
): Promise<void> {
  if (end?.bytes === 0) return
  try {
    await scanTranscriptRecords(
      file,
      localTurnIds,
      from?.index ?? 0,
      (index, record, length, bytes, line) => {
        const { ordinal } = record
        if (end?.ordinal === undefined || typeof ordinal !== 'number' || ordinal < end.ordinal)
          return visit(index, record, length, bytes, line)
      },
      {
        start: from?.bytes ?? 0,
        from,
        trim,
        signal,
        packed,
        ...(end?.bytes === undefined ? {} : { end: end.bytes - 1 }),
      },
    )
  } catch (error) {
    if (error instanceof UnreadableRollout) throw error
    /* Missing and concurrently removed history files are normal. */
  }
}

type ScanRange = {
  start: number
  end?: number
  observe?: (chunk: Buffer) => void
  from?: TurnPlace | undefined
  trim?: Trim | undefined
  signal?: AbortSignal | undefined
  packed?: UnpackedRollout | undefined
}

/** Read a snapshot ending at an inclusive byte offset, starting at a complete record boundary. */
export async function scanTranscriptRecords(
  file: string,
  localTurnIds: ReadonlySet<string> | undefined,
  index: number,
  visit: Visit,
  range?: ScanRange,
): Promise<number> {
  const turns = currentTurn(localTurnIds, range?.from)
  const trim = range?.trim ?? recordTrimmer()
  const wanted = (prefix: string): boolean => {
    const match = RECORD_PREFIX.exec(prefix)
    if (!match) return true
    const [, type = '', payloadType] = match
    if (!TRANSCRIPT_RECORDS.has(type)) return false
    if (type === 'event_msg' && payloadType && !TRANSCRIPT_EVENTS.has(payloadType)) return false
    return !(type === 'response_item' && turns.isLocal())
  }
  const keep = (prefix: string): boolean => {
    if (wanted(prefix)) return true
    index += 1
    return false
  }
  for await (const { line, bytes } of rolloutLines(file, keep, range)) {
    const record = parseRecord(line)
    if (!record) continue
    trim(record, line.length)
    if (visit(index++, record, line.length, bytes, line) === false) break
    turns.observe(record)
  }
  return index
}

/**
 * Follows `parseCodexHistory`'s current turn: response items join it, so they
 * belong to a local turn exactly when this reports one that has not ended.
 * `from` names the turns before the first record, whose late items change nothing here either.
 */
function currentTurn(localTurnIds: ReadonlySet<string> | undefined, from?: TurnPlace) {
  let current: string | undefined
  const seen = new Set([...(from?.known.map(({ id }) => id) ?? []), ...(from?.withdrawn ?? [])])
  const ended = new Set(from?.known.flatMap(({ id, end }) => (end ? [id] : [])))
  /** Turns that run inside another, by that root turn, as the parser joins them. */
  const roots = new Map<string, string>(from?.inner)
  return {
    isLocal: () =>
      current !== undefined && localTurnIds?.has(current) === true && !ended.has(current),
    observe(record: JsonObject): void {
      const payload = object(record.payload)
      const event = record.type === 'event_msg' ? String(payload.type) : undefined
      const start = record.type === 'turn_context' || event === 'task_started'
      const end = event !== undefined && TURN_ENDS.has(event)
      const root = start ? innerRoot(payload) : undefined
      if (root) roots.set(String(payload.turn_id), root)
      const own = typeof payload.turn_id === 'string' ? payload.turn_id : undefined
      if (end && own && roots.has(own)) return
      const turnId = own === undefined ? undefined : (roots.get(own) ?? own)
      if (start || end || event === 'item_completed') {
        // A late item or end of an earlier turn does not make that turn current again.
        if (turnId && (start || !seen.has(turnId))) current = turnId
        if (turnId) seen.add(turnId)
        const ending = end ? (turnId ?? current) : undefined
        if (ending) ended.add(ending)
      } else if (event === 'thread_rolled_back') {
        current = undefined
      } else if (
        current !== undefined &&
        ended.has(current) &&
        (event === 'user_message' ||
          (record.type === 'response_item' &&
            payload.type === 'message' &&
            payload.role === 'user'))
      ) {
        current = undefined
      }
    },
  }
}

/**
 * Lines of a JSONL file whose first bytes `keep` accepts, and where they begin. A rejected line, or
 * one too long to ever decode, is never assembled; single rollout lines reach
 * hundreds of megabytes.
 */
async function* rolloutLines(
  file: string,
  keep: (prefix: string) => boolean,
  range?: ScanRange,
): AsyncGenerator<{ line: Buffer; bytes: number }> {
  /** Where the chunk begins in the file, and the line that is being put together. */
  let position = range?.start ?? 0
  let bytes = position
  let parts: Buffer[] = []
  let length = 0
  let kept: boolean | undefined
  const decide = () => {
    kept = keep(Buffer.concat(parts, Math.min(length, PREFIX_BYTES)).toString('latin1'))
  }
  const packed = range?.packed ?? (isPacked(file) ? new UnpackedRollout(file) : undefined)
  const input = packed
    ? packedBytes(packed, range)
    : createReadStream(file, {
        highWaterMark: 1024 * 1024,
        end: range?.end,
        ...(range?.start && { start: range.start }),
      })
  /** The line that was handed over last and what follows it in its piece. */
  let given: Buffer[] | undefined
  try {
    for await (const chunk of input) {
      if (range?.signal?.aborted) return
      if (!Buffer.isBuffer(chunk)) continue
      range?.observe?.(chunk)
      let start = 0
      while (start < chunk.length) {
        const newline = chunk.indexOf(LINE_FEED, start)
        const end = newline === -1 ? chunk.length : newline
        if (kept !== false) {
          parts.push(chunk.subarray(start, end))
          length += end - start
          if (kept === undefined && (length >= PREFIX_BYTES || newline !== -1)) decide()
          if (length > MAX_LINE_BYTES) kept = false
          if (kept === false) {
            parts = []
            length = 0
          }
        }
        if (newline === -1) break
        if (kept) {
          given = [...parts, chunk.subarray(newline)]
          yield { line: parts.length === 1 ? parts[0]! : Buffer.concat(parts, length), bytes }
          given = undefined
        }
        parts = []
        length = 0
        kept = undefined
        start = newline + 1
        bytes = position + start
      }
      position += chunk.length
    }
    if (length > 0 && kept === undefined) decide()
    if (length > 0 && kept) yield { line: Buffer.concat(parts, length), bytes }
  } finally {
    if (!packed) (input as ReadStream).destroy()
    else if (!range?.packed) await packed.close()
    else if (given) packed.putBack(given)
  }
}

/** The bytes of a packed rollout from `start` to `end`, like a stream of a plain one. */
async function* packedBytes(
  packed: UnpackedRollout,
  { start = 0, end = Infinity, signal }: Partial<ScanRange> = {},
): AsyncGenerator<Buffer> {
  if (!(await packed.goTo(start, signal))) return
  while (packed.position <= end) {
    const piece = await packed.next()
    if (!piece) return
    const within = piece.length - Math.max(0, packed.position - 1 - end)
    if (within < piece.length) packed.putBack([piece.subarray(within)])
    yield piece.subarray(0, within)
  }
}

function parseRecord(line: Buffer): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(line.toString('utf8'))
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as JsonObject)
      : undefined
  } catch {
    /* Partial trailing writes, malformed rows and oversized rows cannot hide the rest. */
    return undefined
  }
}
