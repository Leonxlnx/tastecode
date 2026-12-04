import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'

const READ_CHUNK_BYTES = 1024 * 1024
const NEWLINE = 0x0a
/** How many bytes at the start of a log, and just before a checkpoint, must be unchanged to resume. */
const FINGERPRINT_BYTES = 4096

/**
 * Where a parse of an append-only log stopped: just past its last complete
 * line. The hashes cover the log's first bytes and the bytes just before that
 * point, so a log that was rewritten, truncated or rotated since is read again
 * from its start instead of from the offset.
 */
export type UsageLogPosition = { offset: number; head: string; tail: string }

/** The bytes published by an account move. File identity survives the atomic rename. */
export type UsageLogCopy = { path: string; identity: string; position: UsageLogPosition }
/** An existing destination can already own part of the rollout coming back to it. */
export type ReplacedUsageLog<Entry> = UsageLogCopy & {
  read: (checkpoint?: UsageCheckpoint) => Promise<UsageLogRead<Entry>>
}
export type ReportUsageCopy<Entry> = (
  copy: UsageLogCopy,
  previous?: ReplacedUsageLog<Entry>,
) => void | Promise<void>

/** Key a path the same way as archive discovery on each platform. */
export function usageCopyPath(file: string): string {
  return process.platform === 'linux' ? file : file.toLowerCase()
}

export function usageFileIdentity(file: Stats): string {
  return `${file.dev}:${file.ino}:${file.birthtimeMs}`
}

/** Fingerprint the completed private copy before its provider can append to it. */
export async function usageLogCopy(partial: string, path = partial): Promise<UsageLogCopy> {
  const handle = await open(partial, 'r')
  try {
    const file = await handle.stat()
    return {
      path,
      identity: usageFileIdentity(file),
      position: await positionAt(handle, file.size),
    }
  } finally {
    await handle.close()
  }
}

const COPY_STATE = 'copied-usage-prefix-v1'

export function copiedUsageCheckpoint(
  copy: UsageLogCopy,
  latest?: UsageCheckpoint,
): UsageCheckpoint {
  return latest
    ? { ...latest, copyBoundary: copy.position }
    : { position: copy.position, state: COPY_STATE }
}

export function sameUsagePosition(left: UsageLogPosition, right: UsageLogPosition): boolean {
  return left.offset === right.offset && left.head === right.head && left.tail === right.tail
}

/** A parse that can continue where it stopped. `state` is the adapter parser's own. */
export type UsageCheckpoint = {
  position: UsageLogPosition
  state: unknown
  copyBoundary?: UsageLogPosition
}

export type UsageLogRead<Entry> = {
  entries: Entry[]
  /** True when `entries` hold only what the lines after the given checkpoint add. */
  appended: boolean
  /** The copied prefix had local usage even when it contributes no entries here. */
  copiedUsage?: boolean
  /** Absent when the next read has to start over, for example after an unterminated last line. */
  checkpoint?: UsageCheckpoint
}

/**
 * An adapter's parser for one JSONL log. `line` sees every line in file order;
 * `finish` turns what the lines left in the state into usage entries.
 */
export type UsageLogParser<Entry, State> = {
  create(filePath: string): State
  /** Restores a state `finish` saved; undefined when it is not one this parser can use. */
  restore(saved: unknown, filePath: string): State | undefined
  line(state: State, line: string): void
  /** Keep parser context at the copy boundary, charging the prefix to its original account. */
  skipCopied?(state: State): boolean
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

export function isUsageCheckpoint(value: unknown): value is UsageCheckpoint {
  if (typeof value !== 'object' || value === null || !('state' in value)) return false
  const { position, copyBoundary } = value as Partial<UsageCheckpoint>
  return isUsagePosition(position) && (copyBoundary === undefined || isUsagePosition(copyBoundary))
}

function isUsagePosition(position: Partial<UsageLogPosition> | undefined): boolean {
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
  if (!sameUsagePosition(current, checkpoint.position)) return undefined
  // Growth can put the copied boundary outside the tail of the latest checkpoint.
  const boundary = checkpoint.copyBoundary
  if (boundary && !sameUsagePosition(boundary, await positionAt(handle, boundary.offset)))
    return undefined
  if (checkpoint.state === COPY_STATE && parser.skipCopied) {
    // Replay the exact bytes that were copied. Claude rewrites session IDs, so
    // a source checkpoint can have the wrong offsets, hashes and message IDs.
    const state = parser.create(filePath)
    const { end, tail } = await forEachLine(handle, 0, (line) => parser.line(state, line), offset)
    const completeTail = tail !== undefined && isCompleteJson(tail)
    if (completeTail) parser.line(state, tail)
    const copiedUsage = parser.skipCopied(state)
    const parsed = await parse(handle, parser, state, completeTail ? offset : end)
    if (completeTail && parsed?.checkpoint?.position.offset === offset) delete parsed.checkpoint
    return parsed && { ...parsed, appended: true, copiedUsage }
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
  const { end, tail } = await forEachLine(handle, start, (line) => parser.line(state, line))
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
 * Hands every newline-terminated line from byte `start` to `onLine`, without
 * its line break (`\n` or `\r\n`). Returns the byte offset just past the last
 * line break and the text after it, if the file does not end with one.
 */
async function forEachLine(
  handle: FileHandle,
  start: number,
  onLine: (line: string) => void,
  limit = Infinity,
): Promise<{ end: number; tail: string | undefined }> {
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES)
  /** Pieces of a line that spans chunks; copied, because `chunk` is reused. */
  let carry: Buffer[] = []
  let position = start
  let end = start
  while (position < limit) {
    const { bytesRead } = await handle.read(
      chunk,
      0,
      Math.min(chunk.length, limit - position),
      position,
    )
    if (bytesRead === 0) break
    const view = chunk.subarray(0, bytesRead)
    let from = 0
    let newline = view.indexOf(NEWLINE)
    while (newline !== -1) {
      let bytes = view.subarray(from, newline)
      if (carry.length > 0) {
        carry.push(bytes)
        bytes = Buffer.concat(carry)
        carry = []
      }
      onLine(decodeLine(bytes))
      from = newline + 1
      end = position + from
      newline = view.indexOf(NEWLINE, from)
    }
    if (from < bytesRead) carry.push(Buffer.from(view.subarray(from)))
    position += bytesRead
  }
  return { end, tail: carry.length > 0 ? decodeLine(Buffer.concat(carry)) : undefined }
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
