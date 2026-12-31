import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, type Stats } from 'node:fs'
import { open, readdir, readFile, realpath, stat, type FileHandle } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type {
  ApprovalMode,
  DomainEvent,
  Item,
  ProviderHistorySession,
  ProviderHistorySource,
} from '@harness/contracts'
import {
  contentBlocks,
  historyItems,
  isInterruptMarker,
  isPrompt,
  object,
  promptText,
  withoutT3Context,
  slashCommandOutput,
  slashCommandPrompt,
  string,
  type SavedRecord,
} from './history-items.js'
import { splitAttachedFilePaths } from '@harness/proc/attached-files'
import { asPlanFile, isModelOnlyCall, toUsage } from './events.js'
import { withoutInlineData } from './inline-data.js'
import { claudeProjectFolder, liveClaudeSessions } from './live-sessions.js'
import { approvalFor } from './permission-mode.js'

export type ClaudeHistoryOptions = {
  /** Claude Code's config directory, containing projects/. Never reads credentials. */
  configDir?: string
  /** The clock that decides which transcripts are recent; tests pass their own. */
  now?: () => number
  /** Where a transcript is read off the event loop, and the module that reads it; tests pass their own. */
  readWorker?: { fromBytes: number; url: URL }
}

// A listing stats only new transcripts and those changed within a day; the rest, which a busy
// machine counts in tens of thousands and which almost never change, every ten minutes.
const RECENT_TRANSCRIPT_MS = 24 * 60 * 60_000
const FULL_LISTING_MS = 10 * 60_000

const SESSION_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i
const LINE_FEED = 0x0a
// Inside a JSON string a quote is escaped, so these bytes are only ever the key.
const PERMISSION_MODE_KEY = Buffer.from('"permissionMode"', 'latin1')
// Rows that set a title or working directory from anywhere in a transcript. A quoted
// token matches a key or an exact value, never text inside a string: there the quotes
// are escaped. UTF-8 never encodes another character with these bytes. Each token is a
// head plus the tail searched for: both title keys end in `Title"`, which one pass finds
// several times faster than either whole key (a transcript is full of `"`, the byte every
// token starts with), and the bytes before a hit say which key it ends.
const TOKEN_SEARCHES = [
  { tail: 'Title"', heads: ['"custom', '"ai'] },
  { tail: '"relocated"', heads: [''] },
].map(({ tail, heads }) => ({
  tail: Buffer.from(tail, 'latin1'),
  heads: heads.map((head) => Buffer.from(head, 'latin1')),
}))
const TOKEN_OVERLAP =
  Math.max(
    ...TOKEN_SEARCHES.flatMap(({ tail, heads }) => heads.map((head) => head.length + tail.length)),
  ) - 1
// Transcripts are read in positioned chunks: whole files reached hundreds of megabytes
// and a cold listing read 3 GB, blocking the event loop for seconds. Every chunk is an
// await, so no synchronous multi-megabyte stretch remains.
const LINE_CHUNK_BYTES = 64 * 1024
const SCAN_CHUNK_BYTES = 1024 * 1024
const STAT_BATCH = 32
// Reading a transcript resolves compaction and branches over all of its rows, synchronously
// (and once took 13-21 s for a 234 MB one in the app, during which every other request waited). From this size it runs in a worker thread: starting one costs about
// 0.35 s, which a read on the event loop of a transcript this large costs as well.
const WORKER_READ_BYTES = 16 * 1024 * 1024
// A transcript that grew is read on from where it stopped only while these still match.
const HEAD_BYTES = 4096
const SEAM_BYTES = 256

function timestamp(value: unknown): number | undefined {
  const at = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(at) ? at : undefined
}

const CARRIAGE_RETURN = 0x0d

/**
 * Splits bytes into lines as readline does: at LF, at CRLF and at a lone CR. It holds only
 * the line not ended yet, and whether the last byte was a CR whose LF may come next.
 */
export class LineSplitter {
  #pieces: Buffer[] = []
  #pending = 0
  #afterReturn = false

  /** The bytes of the line not ended yet. */
  get pending(): number {
    return this.#pending
  }

  /** The lines `chunk` ends, each as its bytes without the line end. */
  *push(chunk: Buffer): Generator<Buffer> {
    let cursor = 0
    // The LF of a CRLF whose CR ended the last chunk.
    if (this.#afterReturn && chunk[0] === LINE_FEED) cursor = 1
    this.#afterReturn = false
    let feed = chunk.indexOf(LINE_FEED, cursor)
    let ret = chunk.indexOf(CARRIAGE_RETURN, cursor)
    while (feed !== -1 || ret !== -1) {
      const end = ret === -1 || (feed !== -1 && feed < ret) ? feed : ret
      const piece = chunk.subarray(cursor, end)
      yield this.#pieces.length ? Buffer.concat([...this.#pieces, piece]) : piece
      this.#pieces = []
      this.#pending = 0
      cursor = end + 1
      if (end === ret) {
        if (cursor === chunk.length) this.#afterReturn = true
        else if (chunk[cursor] === LINE_FEED) cursor++
      }
      if (feed !== -1 && feed < cursor) feed = chunk.indexOf(LINE_FEED, cursor)
      if (ret !== -1 && ret < cursor) ret = chunk.indexOf(CARRIAGE_RETURN, cursor)
    }
    if (cursor < chunk.length) {
      this.#pieces.push(chunk.subarray(cursor))
      this.#pending += chunk.length - cursor
    }
  }

  /** The last line, when the bytes did not end with a line end. */
  *end(): Generator<Buffer> {
    if (this.#pieces.length) yield Buffer.concat(this.#pieces)
    this.#pieces = []
    this.#pending = 0
  }
}

/**
 * Every line of a transcript, split as readline splits them but on bytes: readline decoded
 * the whole file into strings and ran a regular expression over them, which took longer
 * than parsing the rows. LF and CR never occur inside a UTF-8 sequence, so decoding each
 * line on its own gives the same text.
 */
async function eachLine(file: string, take: (bytes: Buffer) => void): Promise<void> {
  const stream = createReadStream(file, { highWaterMark: SCAN_CHUNK_BYTES })
  const lines = new LineSplitter()
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>)
      for (const line of lines.push(chunk)) take(line)
    for (const line of lines.end()) take(line)
  } finally {
    stream.destroy()
  }
}

/** Every row of a transcript. */
async function records(file: string): Promise<SavedRecord[]> {
  const rows: SavedRecord[] = []
  await eachLine(file, (bytes) => {
    const row = parseRecord(bytes.toString('utf8'))
    if (row) rows.push(row)
  })
  return rows
}

function visible(row: SavedRecord): boolean {
  return (
    !row.isSidechain &&
    !row.teamName &&
    !row.isMeta &&
    object(row.origin).kind !== 'task-notification'
  )
}

function visibleMessage(row: SavedRecord | undefined): row is SavedRecord {
  return row !== undefined && visible(row) && (row.type === 'user' || row.type === 'assistant')
}

function claudeProjectsRoot(options: ClaudeHistoryOptions = {}): string {
  return path.resolve(
    options.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), '.claude'),
    'projects',
  )
}

async function isClaudeSessionFile(projects: string, locator: string): Promise<boolean> {
  const relative = path.relative(projects, locator)
  if (
    path.isAbsolute(relative) ||
    relative.startsWith(`..${path.sep}`) ||
    relative === '..' ||
    relative.split(path.sep).length !== 2 ||
    !SESSION_FILE.test(path.basename(locator))
  )
    return false
  const [actualRoot, actualFile] = await Promise.all([realpath(projects), realpath(locator)])
  const actualRelative = path.relative(actualRoot, actualFile)
  return (
    !path.isAbsolute(actualRelative) &&
    actualRelative !== '..' &&
    !actualRelative.startsWith(`..${path.sep}`)
  )
}

/**
 * A session's rows, first to last, each handed to `visit` and none kept. `wanted` sees a
 * row's bytes first, and only the rows it takes are decoded and parsed. False when the
 * session has no transcript, or it could not be read to its end.
 */
export async function scanClaudeSessionRecords(
  sessionId: string,
  options: ClaudeHistoryOptions,
  wanted: (line: Buffer) => boolean,
  visit: (row: SavedRecord) => void,
): Promise<boolean> {
  const file = await findClaudeSessionFile(sessionId, options)
  if (!file) return false
  try {
    await eachLine(file, (bytes) => {
      if (!wanted(bytes)) return
      const row = parseRecord(bytes.toString('utf8'))
      if (row) visit(row)
    })
    return true
  } catch {
    return false
  }
}

/** A session's transcript, the newest when several project folders hold one. */
export async function findClaudeSessionFile(
  sessionId: string,
  options: ClaudeHistoryOptions = {},
): Promise<string | undefined> {
  if (!SESSION_FILE.test(`${sessionId}.jsonl`)) return undefined
  const projects = claudeProjectsRoot(options)
  try {
    const directories = await readdir(projects, { withFileTypes: true })
    let newest: { file: string; mtimeMs: number } | undefined
    for (const directory of directories) {
      if (!directory.isDirectory()) continue
      const file = path.join(projects, directory.name, `${sessionId}.jsonl`)
      let info
      try {
        info = await stat(file)
      } catch {
        continue
      }
      if (!info.isFile()) continue
      if (!(await isClaudeSessionFile(projects, file).catch(() => false))) continue
      if (
        !newest ||
        info.mtimeMs > newest.mtimeMs ||
        (info.mtimeMs === newest.mtimeMs && file < newest.file)
      )
        newest = { file, mtimeMs: info.mtimeMs }
    }
    return newest?.file
  } catch {
    return undefined
  }
}

function parseRecord(line: string): SavedRecord | undefined {
  try {
    const row = object(JSON.parse(line))
    return typeof row.type === 'string' ? row : undefined
  } catch {
    // Concurrent writes can leave the final record incomplete.
    return undefined
  }
}

type Line = { start: number; end: number; bytes: Buffer }

async function readAt(handle: FileHandle, start: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  const { bytesRead } = await handle.read(buffer, 0, length, start)
  return buffer.subarray(0, bytesRead)
}

function lineFeedBefore(chunk: Buffer, end: number): number {
  return end > 0 ? chunk.lastIndexOf(LINE_FEED, end - 1) : -1
}

/** Lines in [from, to), first to last. `from` starts a line and `to` follows a line feed. */
async function* linesForward(handle: FileHandle, from: number, to: number): AsyncGenerator<Line> {
  let pieces: Buffer[] = []
  let start = from
  for (let position = from; position < to;) {
    const chunk = await readAt(handle, position, Math.min(LINE_CHUNK_BYTES, to - position))
    if (!chunk.length) return
    let cursor = 0
    for (let newline = chunk.indexOf(LINE_FEED); newline !== -1;) {
      pieces.push(chunk.subarray(cursor, newline))
      yield { start, end: position + newline, bytes: Buffer.concat(pieces) }
      pieces = []
      cursor = newline + 1
      start = position + cursor
      newline = chunk.indexOf(LINE_FEED, cursor)
    }
    if (cursor < chunk.length) pieces.push(chunk.subarray(cursor))
    position += chunk.length
  }
}

/** Lines in [from, to), last to first. `from` starts a line and `to` follows a line feed. */
async function* linesBackward(handle: FileHandle, from: number, to: number): AsyncGenerator<Line> {
  let pieces: Buffer[] = []
  let end = to - 1
  for (let position = end; position > from;) {
    const start = Math.max(from, position - LINE_CHUNK_BYTES)
    const chunk = await readAt(handle, start, position - start)
    if (chunk.length < position - start) return
    let cursor = chunk.length
    for (let newline = lineFeedBefore(chunk, cursor); newline !== -1;) {
      pieces.unshift(chunk.subarray(newline + 1, cursor))
      yield { start: start + newline + 1, end, bytes: Buffer.concat(pieces) }
      pieces = []
      end = start + newline
      cursor = newline
      newline = lineFeedBefore(chunk, cursor)
    }
    if (cursor) pieces.unshift(chunk.subarray(0, cursor))
    position = start
  }
  if (end > from) yield { start: from, end, bytes: Buffer.concat(pieces) }
}

/** The offset after the last line feed in [from, size), or `from` when there is none. */
async function completeEnd(handle: FileHandle, from: number, size: number): Promise<number> {
  for (let position = size; position > from;) {
    const start = Math.max(from, position - LINE_CHUNK_BYTES)
    const newline = (await readAt(handle, start, position - start)).lastIndexOf(LINE_FEED)
    if (newline !== -1) return start + newline + 1
    position = start
  }
  return from
}

function parseLine(bytes: Buffer): SavedRecord | undefined {
  return parseRecord(bytes.toString('utf8'))
}

/**
 * Add the rows in [from, to) that hold a metadata token to `rows`, by line start; a line
 * already there is not parsed again, and rows a digest ignores are kept as `undefined`.
 * Chunks overlap by a token's length, so a token split across two reads still counts. A
 * line inside one chunk is parsed from it; only longer lines take a read of their own.
 */
async function addTokenRows(
  handle: FileHandle,
  from: number,
  to: number,
  rows: Map<number, SavedRecord | undefined>,
): Promise<void> {
  const add = async (start: number, end: number, bytes?: Buffer) => {
    if (rows.has(start)) return
    const row = parseLine(bytes ?? (await readAt(handle, start, end - start)))
    rows.set(start, row && visible(row) ? row : undefined)
  }
  // Two buffers, so the next chunk is read while this one is searched. Each chunk lands
  // after room for the bytes carried over from the one before.
  const buffers = [0, 1].map(() => Buffer.allocUnsafe(TOKEN_OVERLAP + SCAN_CHUNK_BYTES))
  const read = (index: number, position: number) =>
    handle.read(
      buffers[index % 2]!,
      TOKEN_OVERLAP,
      Math.min(SCAN_CHUNK_BYTES, to - position),
      position,
    )
  let next = from < to ? read(0, from) : undefined
  let window: Buffer | undefined
  // Where the line that holds the byte after the last line feed seen so far starts.
  let lineStart = from
  // Where the last matching line ends, and where one whose line feed is not read yet starts.
  let lineEnd = from
  let pending: number | undefined
  try {
    for (let index = 0, position = from; next; index++) {
      const { bytesRead } = await next
      next = undefined
      if (!bytesRead) break
      const buffer = buffers[index % 2]!
      const kept = window ? Math.min(TOKEN_OVERLAP, window.length) : 0
      window?.copy(buffer, TOKEN_OVERLAP - kept, window.length - kept)
      if (position + bytesRead < to) next = read(index + 1, position + bytesRead)
      const base = position - kept
      window = buffer.subarray(TOKEN_OVERLAP - kept, TOKEN_OVERLAP + bytesRead)
      const pendingEnd = pending === undefined ? -1 : window.indexOf(LINE_FEED, kept)
      if (pending !== undefined && pendingEnd !== -1) {
        lineEnd = base + pendingEnd
        await add(pending, lineEnd)
        pending = undefined
      }
      const hits: number[] = []
      for (const { tail, heads } of TOKEN_SEARCHES)
        for (let end = window.indexOf(tail); end !== -1; end = window.indexOf(tail, end + 1)) {
          // A token wholly inside the bytes carried over was counted in the chunk before.
          if (end + tail.length <= kept) continue
          for (const head of heads)
            if (
              end >= head.length &&
              window.compare(head, 0, head.length, end - head.length, end) === 0
            )
              hits.push(end - head.length)
        }
      for (const hit of hits.sort((left, right) => left - right)) {
        // Each line is searched once, so a line with many tokens costs no more than one.
        if (pending !== undefined || base + hit < lineEnd) continue
        const before = window.lastIndexOf(LINE_FEED, hit)
        const start = before === -1 ? lineStart : base + before + 1
        const after = window.indexOf(LINE_FEED, hit)
        if (after === -1) {
          pending = start
          continue
        }
        lineEnd = base + after
        await add(start, lineEnd, start >= base ? window.subarray(start - base, after) : undefined)
      }
      const last = window.lastIndexOf(LINE_FEED)
      if (last !== -1) lineStart = base + last + 1
      position += bytesRead
    }
  } finally {
    // A failed read must not leave the read ahead running into a closed file.
    await next?.catch(() => undefined)
  }
}

/**
 * A transcript's digest over its complete lines. Claude only appends to a transcript, so
 * a longer copy continues from here instead of being read again from its first byte.
 */
type Progress = {
  digest: Digest
  /** The offset after the last line feed read. */
  complete: number
  /** Where the head ended; unset while every complete line still belongs to it. */
  headEnd?: number
  /** Fingerprints of the first bytes and of the bytes before `complete`. */
  head: string
  seam: string
}

async function fingerprint(handle: FileHandle, start: number, end: number): Promise<string> {
  return createHash('sha256')
    .update(await readAt(handle, start, end - start))
    .digest('base64')
}

/** Whether the bytes `progress` was read from are still in place, by their fingerprints. */
async function unchanged(
  handle: FileHandle,
  progress: Pick<Progress, 'complete' | 'head' | 'seam'>,
): Promise<boolean> {
  const { complete } = progress
  return (
    (await fingerprint(handle, 0, Math.min(HEAD_BYTES, complete))) === progress.head &&
    (await fingerprint(handle, Math.max(0, complete - SEAM_BYTES), complete)) === progress.seam
  )
}

/**
 * Fold a transcript's listing metadata from the rows that can change it: every row
 * through the first message with a working directory and the first prompt, the last
 * visible message, and every row that can set a title or relocate the session. A final
 * line without its line feed may still be in the middle of a write; it counts as it is
 * but is read again next time. A transcript that only grew since `previous` is read from
 * where `previous` stopped; one that shrank or changed before that point, from the start.
 */
async function readTranscript(
  file: string,
  size: number,
  previous: Progress | undefined,
): Promise<{ digest: Digest; progress: Progress }> {
  const handle = await open(file, 'r')
  try {
    const resume =
      previous && size >= previous.complete && (await unchanged(handle, previous))
        ? previous
        : undefined
    const from = resume?.complete ?? 0
    const digest: Digest = { ...(resume?.digest ?? { message: false }) }
    const complete = await completeEnd(handle, from, size)
    let headEnd = resume?.headEnd
    if (headEnd === undefined) {
      for await (const line of linesForward(handle, from, complete)) {
        const row = parseLine(line.bytes)
        if (row) observe(digest, row)
        if (digest.cwd !== undefined && digest.prompt !== undefined) {
          headEnd = line.end + 1
          break
        }
      }
    }
    if (headEnd !== undefined) {
      const start = Math.max(headEnd, from)
      // Rows a digest ignores are remembered as parsed but not kept: the walk back can
      // pass megabytes of subagent rows after the last visible message. Past that
      // message it parses only rows that name a permission mode, until it reaches the
      // last one that sets an access level, usually on the last prompt.
      const later = new Map<number, SavedRecord | undefined>()
      let message = false
      let access = false
      for await (const line of linesBackward(handle, start, complete)) {
        if (message && !line.bytes.includes(PERMISSION_MODE_KEY)) continue
        const parsed = parseLine(line.bytes)
        const row = parsed && visible(parsed) ? parsed : undefined
        later.set(line.start, row)
        message ||= visibleMessage(row)
        access ||= approvalFor(row?.permissionMode) !== undefined
        if (message && access) break
      }
      await addTokenRows(handle, start, complete, later)
      for (const [, row] of [...later].sort(([left], [right]) => left - right))
        if (row) observe(digest, row)
    }
    const progress: Progress = {
      digest: { ...digest },
      complete,
      ...(headEnd === undefined ? {} : { headEnd }),
      head: await fingerprint(handle, 0, Math.min(HEAD_BYTES, complete)),
      seam: await fingerprint(handle, Math.max(0, complete - SEAM_BYTES), complete),
    }
    if (complete < size) {
      const row = parseLine(await readAt(handle, complete, size - complete))
      if (row) observe(digest, row)
    }
    return { digest, progress }
  } finally {
    await handle.close()
  }
}

function sdkRecord(row: SavedRecord): SavedRecord & { type: string } {
  const compactMetadata = object(row.compactMetadata)
  const preservedMessages = object(compactMetadata.preservedMessages)
  const preservedSegment = object(compactMetadata.preservedSegment)
  return {
    ...row,
    type: String(row.type),
    // Keep a malformed optional compaction field from hiding a valid conversation.
    compactMetadata: {
      ...(Array.isArray(preservedMessages.uuids) &&
      preservedMessages.uuids.every((id) => typeof id === 'string') &&
      typeof preservedMessages.anchorUuid === 'string'
        ? { preservedMessages }
        : {}),
      ...(typeof preservedSegment.headUuid === 'string' &&
      typeof preservedSegment.tailUuid === 'string' &&
      typeof preservedSegment.anchorUuid === 'string'
        ? { preservedSegment }
        : {}),
    },
  }
}

function isCompactBoundary(row: SavedRecord): boolean {
  return row.type === 'system' && row.subtype === 'compact_boundary'
}

// The row types the SDK builds its message graph from; it reads the others for delivery state.
const GRAPH_TYPES = new Set(['user', 'assistant', 'progress', 'system', 'attachment'])
// How often a cut that a shared identifier invalidates is moved back to before it.
const CUT_ATTEMPTS = 8
// A row id or parent link the cut handles: no line feed or any other control character.
function plainId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false
  }
  return true
}

/** Whether the SDK reads a row into its message graph: a graph type with a string id. */
function inGraph(row: SavedRecord): boolean {
  return typeof row.uuid === 'string' && typeof row.type === 'string' && GRAPH_TYPES.has(row.type)
}

/**
 * Every string through which the SDK's read (getSessionMessages over a session store, Agent
 * SDK 0.3.296) relates one row to another, except `parentUuid`: ids of rows, API messages,
 * tool calls, queued-command deliveries and compaction-kept rows. It compares rows by these
 * and by file order only. Taking any other string as well only makes `rowsFrom` cut less.
 */
function references(row: SavedRecord): string[] {
  const found: string[] = []
  const add = (value: unknown) => {
    if (typeof value === 'string') found.push(value)
  }
  add(row.uuid)
  add(row.sourceToolAssistantUUID)
  add(row.deliveryId)
  add(row.commandUuid)
  const attachment = object(row.attachment)
  add(attachment.delivery_id)
  add(attachment.source_uuid)
  const message = object(row.message)
  add(message.id)
  if (Array.isArray(message.content))
    for (const block of message.content) {
      add(object(block).id)
      add(object(block).tool_use_id)
    }
  const compaction = object(row.compactMetadata)
  const kept = object(compaction.preservedMessages)
  const segment = object(compaction.preservedSegment)
  add(kept.anchorUuid)
  if (Array.isArray(kept.uuids)) kept.uuids.forEach(add)
  add(segment.anchorUuid)
  add(segment.headUuid)
  add(segment.tailUuid)
  return found
}

/**
 * Where the SDK can start reading main-chain rows [0, end) and still return what it returns
 * for all of them: one pass over the rows that each compaction's read shares, so a
 * transcript compacted k times hands the SDK its rows about once instead of about k/2 times.
 *
 * A read over rows [cut, end) returns the same messages as one over [0, end) when no row
 * before `cut` can take part in it. The SDK relates rows only through the strings
 * `references` lists and parent links, so that holds when (1) no such string of a row from
 * `cut` on occurs before `cut`, (2) every parent link from `cut` on into the rows before it
 * is one the SDK replaces, because a compaction from `cut` on keeps that row and relinks it,
 * and (3) a user or assistant row from `cut` on is a leaf there, so the SDK's search for the
 * newest leaf ends among those rows and never reaches an earlier one. Then every walk, leaf,
 * sibling, queued command and delivery count the SDK derives for rows from `cut` on is the
 * same, and nothing it returns comes from before `cut`. A cut is tried right before the last
 * compaction and the rows it keeps, moved back before any row that breaks (1) or (2) a few
 * times, and otherwise the read gets every row.
 */
function cutter(main: SavedRecord[]): (end: number) => number {
  const boundaries: number[] = []
  for (const [index, row] of main.entries()) {
    // The SDK reads only rows with a string id into its graph, and builds keys of the form
    // `parent + LF + id`: an id with a control character, or a parent of another shape, could
    // make two keys equal across a cut, or throw. Such a transcript is read whole.
    if (inGraph(row) && !(plainId(row.uuid) && (row.parentUuid == null || plainId(row.parentUuid))))
      return () => 0
    // A compaction without a string id is not in the SDK's graph, so it starts no segment.
    if (isCompactBoundary(row) && inGraph(row)) boundaries.push(index)
  }
  if (!boundaries.length) return () => 0
  // The first row each identifier or parent link occurs in, and where each row id is.
  const first = new Map<string, number>()
  const at = new Map<string, number>()
  main.forEach((row, index) => {
    for (const id of references(row)) if (!first.has(id)) first.set(id, index)
    if (typeof row.parentUuid === 'string' && !first.has(row.parentUuid))
      first.set(row.parentUuid, index)
    if (typeof row.uuid === 'string' && !at.has(row.uuid)) at.set(row.uuid, index)
  })
  const before = (id: string, cut: number) => (first.get(id) ?? cut) < cut
  /** The first row before `cut` a row from it on depends on, or -1 when none does. */
  const blocker = (cut: number, end: number): number => {
    const graph = new Map<string, SavedRecord>()
    for (let index = cut; index < end; index++) {
      const row = main[index]!
      if (inGraph(row)) graph.set(row.uuid as string, row)
    }
    const relinked = new Set<string>()
    const targets = new Set<string>()
    for (let index = cut; index < end; index++) {
      const row = main[index]!
      // The SDK relinks for the compactions in its graph: the last row of each id.
      if (!isCompactBoundary(row) || !inGraph(row) || graph.get(row.uuid as string) !== row)
        continue
      for (const id of references(row)) targets.add(id)
      // As the SDK relinks: kept messages when all are present, else the kept segment's head.
      const { preservedMessages, preservedSegment } = object(sdkRecord(row).compactMetadata)
      const kept = object(preservedMessages)
      if (preservedMessages) {
        const ids = kept.uuids as string[]
        if (ids.length && ids.every((id) => graph.has(id))) for (const id of ids) relinked.add(id)
      } else if (preservedSegment) {
        const head = object(preservedSegment).headUuid as string
        if (graph.has(head)) relinked.add(head)
      }
    }
    let earliest = -1
    const note = (id: string) => {
      const index = first.get(id)!
      if (earliest === -1 || index < earliest) earliest = index
    }
    const parents = new Set<string>()
    for (let index = cut; index < end; index++) {
      const row = main[index]!
      for (const id of references(row)) if (before(id, cut)) note(id)
      const parent = row.parentUuid
      if (typeof parent !== 'string') continue
      parents.add(parent)
      if (before(parent, cut) && !(typeof row.uuid === 'string' && relinked.has(row.uuid)))
        note(parent)
    }
    if (earliest !== -1) return earliest
    for (let index = end - 1; index >= cut; index--) {
      const row = main[index]!
      if (
        (row.type === 'user' || row.type === 'assistant') &&
        typeof row.uuid === 'string' &&
        graph.get(row.uuid) === row &&
        !parents.has(row.uuid) &&
        !targets.has(row.uuid)
      )
        return -1
    }
    return 0
  }
  return (end) => {
    // The last compaction before `end`, by binary search over their ascending positions.
    let low = 0
    let high = boundaries.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (boundaries[middle]! < end) low = middle + 1
      else high = middle
    }
    if (low === 0) return 0
    const last = boundaries[low - 1]!
    let cut = last
    for (const id of references(main[last]!)) {
      const index = at.get(id)
      if (index !== undefined && index < cut) cut = index
    }
    for (let attempt = 0; attempt < CUT_ATTEMPTS && cut > 0; attempt++) {
      const earlier = blocker(cut, end)
      if (earlier === -1) return cut
      cut = earlier
    }
    return 0
  }
}

/** A cut that falls back to every row instead of failing a read the full one would answer. */
function safely(make: () => (end: number) => number): (end: number) => number {
  let cut: (end: number) => number
  try {
    cut = make()
  } catch {
    return () => 0
  }
  return (end) => {
    try {
      return cut(end)
    } catch {
      return 0
    }
  }
}

// The Agent SDK versions whose session read `references` and `cutter` were checked against.
// Any other version reads every row before each compaction, as the read did before the cut.
export const AUDITED_AGENT_SDK_VERSIONS: readonly string[] = ['0.3.296']
let auditedSdk: boolean | undefined

/** The installed Agent SDK's version, from its package manifest, or undefined. */
export function installedAgentSdkVersion(): string | undefined {
  try {
    const entry = createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk')
    const manifest = object(
      JSON.parse(readFileSync(path.join(path.dirname(entry), 'package.json'), 'utf8')),
    )
    return manifest.name === '@anthropic-ai/claude-agent-sdk' ? string(manifest.version) : undefined
  } catch {
    return undefined
  }
}

function auditedAgentSdk(): boolean {
  auditedSdk ??= AUDITED_AGENT_SDK_VERSIONS.includes(installedAgentSdkVersion() ?? '')
  return auditedSdk
}

/** The SDK owns native branch selection and parallel tool-result sibling recovery. */
async function conversation(
  rows: SavedRecord[],
  session: ProviderHistorySession,
  cuts = auditedAgentSdk(),
): Promise<SavedRecord[]> {
  const byId = new Map(
    rows.flatMap((row, index) =>
      typeof row.uuid === 'string' ? [[row.uuid, { row, index }] as const] : [],
    ),
  )
  const bySourceId = new Map<string, SavedRecord>()
  for (const row of rows) {
    if (row.type !== 'attachment') continue
    const attachment = object(row.attachment)
    if (attachment.type !== 'queued_command') continue
    const sourceUuid = string(attachment.source_uuid)
    if (sourceUuid) bySourceId.set(sourceUuid, row)
  }
  // The rows the SDK reads, and how many of them come before each row.
  const main: SavedRecord[] = []
  const mainBefore = new Int32Array(rows.length + 1)
  rows.forEach((row, index) => {
    if (!row.isSidechain && !row.teamName) main.push(row)
    mainBefore[index + 1] = main.length
  })
  const cut = cuts ? safely(() => cutter(main)) : () => 0
  const seen = new Set<string>()
  const result: SavedRecord[] = []
  /** What the SDK returns for rows [0, count), read from where nothing before matters. */
  const collect = async (count: number): Promise<void> => {
    const stop = mainBefore[count]!
    const from = cut(stop)
    const messages = await getSessionMessages(session.id, {
      dir: session.workspacePath,
      includeSystemMessages: true,
      sessionStore: {
        load: async () => main.slice(from, stop).map(sdkRecord),
        append: async () => {
          throw new Error('Claude history is read-only')
        },
      },
    })
    for (const message of messages) {
      if (seen.has(message.uuid)) continue
      seen.add(message.uuid)
      const entry = byId.get(message.uuid)
      if (
        entry &&
        (entry.row.type === 'user' || entry.row.type === 'assistant' || entry.row.type === 'system')
      ) {
        const row = entry.row
        if (row.type === 'system' && row.subtype === 'compact_boundary') {
          // A compacted model context is shorter than the conversation the user saw.
          // Recover the earlier visible chain, without replaying discarded branches.
          const parent = byId.get(string(row.logicalParentUuid) ?? '')
          const end = parent?.index ?? entry.index - 1
          if (end >= 0 && end < entry.index) await collect(end + 1)
        }
        if (visible(row) && !row.isCompactSummary) result.push(row)
        continue
      }
      // The Agent SDK turns delivered mid-turn `attachment` (`queued_command`) rows into user
      // messages under either `attachment.source_uuid` or the attachment row's own `uuid`.
      const sdkRow = object(message)
      if (sdkRow.type !== 'user' && sdkRow.type !== 'assistant') continue
      const raw = entry?.row ?? bySourceId.get(message.uuid)
      const attachment = object(raw?.attachment)
      const isMeta = Boolean(raw?.isMeta || attachment.isMeta || sdkRow.is_meta || sdkRow.isMeta)
      const isTaskNotification = [raw?.origin, attachment.origin, sdkRow.origin].some(
        (value) => object(value).kind === 'task-notification',
      )
      const origin = isTaskNotification
        ? { kind: 'task-notification' }
        : (sdkRow.origin ?? raw?.origin ?? attachment.origin)
      const row: SavedRecord = {
        type: sdkRow.type,
        uuid: message.uuid,
        message: sdkRow.message,
        ...(raw?.timestamp !== undefined
          ? { timestamp: raw.timestamp }
          : sdkRow.timestamp !== undefined
            ? { timestamp: sdkRow.timestamp }
            : {}),
        ...(raw?.isSidechain ? { isSidechain: raw.isSidechain } : {}),
        ...(raw?.teamName ? { teamName: raw.teamName } : {}),
        ...(isMeta ? { isMeta: true } : {}),
        ...(origin !== undefined ? { origin } : {}),
        ...(sdkRow.isCompactSummary ? { isCompactSummary: true } : {}),
        ...(sdkRow.isQueuedCommand || attachment.type === 'queued_command'
          ? { isQueuedCommand: true }
          : {}),
      }
      if (visible(row) && !row.isCompactSummary) result.push(row)
    }
  }
  // Loaded by the first read, in the thread that reads: listing saved chats needs none of its
  // megabyte, which held the server while a start loaded it.
  const { getSessionMessages } = await import('@anthropic-ai/claude-agent-sdk')
  await collect(rows.length)
  return result
}

/**
 * What a listing needs from a transcript, folded from its rows in file order: the
 * first visible message, the first one with a working directory, the first prompt,
 * the last visible message, and the last relocation and titles. A fold keeps a few
 * strings instead of the rows, which can hold megabytes of tool output or images.
 */
type Digest = {
  message: boolean
  firstAt?: unknown
  lastAt?: unknown
  cwd?: string
  /** The first prompt, already shaped as a title. */
  prompt?: string
  relocatedCwd?: unknown
  customTitle?: string
  aiTitle?: string
  approval?: ApprovalMode
}

function titleText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 200)
}

function observe(digest: Digest, row: SavedRecord): void {
  if (!visible(row)) return
  if (row.type === 'user' || row.type === 'assistant') {
    if (!digest.message) digest.firstAt = row.timestamp
    digest.message = true
    digest.lastAt = row.timestamp
    if (digest.cwd === undefined && typeof row.cwd === 'string') digest.cwd = row.cwd
    if (digest.prompt === undefined && isPrompt(row))
      digest.prompt = titleText(
        slashCommandPrompt(row) ??
          promptText(
            // The paths of attached files are not part of what the user wrote.
            contentBlocks(row).map(
              (block) =>
                withoutT3Context(splitAttachedFilePaths(string(block.text) ?? '').text).text,
            ),
            ' ',
          ),
      )
  }
  if (row.type === 'relocated') digest.relocatedCwd = row.relocatedCwd
  if (typeof row.customTitle === 'string') digest.customTitle = row.customTitle
  if (typeof row.aiTitle === 'string') digest.aiTitle = row.aiTitle
  // Each prompt saves the mode it was sent in, and a CLI saves a change of mode as a
  // row of its own. Plan mode is not an access level, so the one before it stays.
  const approval = approvalFor(row.permissionMode)
  if (approval) digest.approval = approval
}

function metadata(
  digest: Digest,
  id: string,
  locator: string,
  revision: string,
  mtime: number,
  index: SavedRecord,
): ProviderHistorySession | undefined {
  if (!digest.message) return undefined
  const workspacePath = string(digest.relocatedCwd) ?? digest.cwd ?? string(index.projectPath)
  if (!workspacePath) return undefined
  // The index's summary is a name Claude wrote, like an ai-title; its first prompt is not.
  const name = digest.customTitle ?? digest.aiTitle ?? string(index.summary)
  const label = name ?? string(index.firstPrompt)
  return {
    id,
    locator,
    revision,
    workspacePath,
    title:
      (label === undefined ? (digest.prompt ?? '') : titleText(label)) ||
      'Claude Code conversation',
    ...(name && titleText(name) ? { named: true } : {}),
    createdAt: timestamp(digest.firstAt) ?? timestamp(index.created) ?? mtime,
    // Not the file's own time: Claude Code writes in it as a session closes, and a copy or a
    // backup touches it, with nothing said in the chat.
    updatedAt: timestamp(digest.lastAt) ?? mtime,
    ...(digest.approval ? { approval: digest.approval } : {}),
  }
}

/** A short digest of the sessions index fields `metadata` reads. */
function fingerprintIndex(index: SavedRecord): string {
  return createHash('sha256')
    .update(JSON.stringify([index.projectPath, index.summary, index.firstPrompt, index.created]))
    .digest('base64url')
    .slice(0, 16)
}

function eventsFor(rows: SavedRecord[], session: ProviderHistorySession): DomainEvent[] {
  const events: DomainEvent[] = []
  const projection = historyProjection(session, (event) => events.push(event))
  projection.append(rows)
  projection.finish()
  // Discovery saw a conversation. A lone thread marker can mean the file was truncated since.
  return events.length === 1 ? [] : events
}

/** How long after its last row a turn that ended on the agent's words counts as over. */
const SETTLED_MS = 30 * 60_000

function historyProjection(session: ProviderHistorySession, emit: (event: DomainEvent) => void) {
  emit({
    type: 'thread.started',
    thread: {
      id: session.id,
      provider: 'claude-code',
      workspacePath: session.workspacePath,
      title: session.title,
      createdAt: session.createdAt,
    },
  })
  // The account folder's plans, next to its projects (<config>/projects/<project>/<id>.jsonl).
  const plansFolder = session.locator
    ? path.resolve(path.dirname(session.locator), '..', '..', 'plans')
    : ''
  const tools = new Map<string, Item>()
  const usageByMessage = new Map<string, ReturnType<typeof toUsage>>()
  let turnId: string | undefined
  let lastAt = session.createdAt
  let completed = false
  let failed = false
  // The turn's last row is words of the agent, and nothing says why it stopped there: Claude
  // Code did not always save that. It is over once another prompt follows or time went by;
  // until then the agent may only be about to call a tool.
  let answered = false
  const finish = (followed = false) => {
    if (!turnId) return
    completed ||= answered && (followed || Date.now() - lastAt > SETTLED_MS)
    for (const usage of usageByMessage.values()) if (usage) emit({ type: 'usage.updated', usage })
    usageByMessage.clear()
    emit({
      type: 'turn.completed',
      turnId,
      status: failed ? 'failed' : completed ? 'completed' : 'interrupted',
      completedAt: lastAt,
    })
    turnId = undefined
  }
  function append(rows: SavedRecord[]) {
    for (const row of rows) {
      if (row.type !== 'user' && row.type !== 'assistant') continue
      const at = timestamp(row.timestamp) ?? lastAt
      if (isInterruptMarker(row)) {
        // A Stop ends the turn it interrupted instead of starting one of its own; a
        // tool result saved beside it still belongs to that turn.
        if (!turnId) continue
        completed = false
      }
      if (isPrompt(row)) {
        // A queued command picked up mid-turn steers the running turn instead of ending it.
        if (row.isQueuedCommand) completed = false
        else finish(true)
      }
      if (!turnId) {
        turnId = `${session.id}:${String(row.uuid)}`
        completed = false
        failed = false
        emit({
          type: 'turn.started',
          turn: { id: turnId, threadId: session.id, status: 'running', createdAt: at },
        })
      }
      lastAt = at
      answered = false
      // A command Claude Code ran by itself is over with its output.
      if (slashCommandOutput(row) !== undefined) completed = true
      const message = object(row.message)
      if (row.type === 'assistant') {
        const usage = object(message.usage)
        const counts: Record<string, number> = {}
        for (const key of [
          'input_tokens',
          'output_tokens',
          'cache_read_input_tokens',
          'cache_creation_input_tokens',
        ]) {
          if (typeof usage[key] === 'number') counts[key] = usage[key]
        }
        if (Object.keys(counts).length)
          usageByMessage.set(string(message.id) ?? String(row.uuid), toUsage(counts))
        completed =
          message.stop_reason === 'end_turn' ||
          message.stop_reason === 'stop_sequence' ||
          message.stop_reason === 'max_tokens'
        answered = !message.stop_reason && contentBlocks(row).at(-1)?.type === 'text'
        failed ||= row.isApiErrorMessage === true
      }
      for (const item of historyItems(row, turnId, at, tools)) {
        // As a live turn shows it (adapter.ts #emitItem).
        if (isModelOnlyCall(item)) continue
        emit({
          type: item.status === 'started' ? 'item.started' : 'item.completed',
          item: asPlanFile(item, plansFolder),
        })
      }
    }
  }
  return { append, finish }
}

/** A transcript's events, read whole: compaction and branches are resolved over every row. */
export async function transcriptEvents(
  locator: string,
  session: ProviderHistorySession,
  options: { cuts?: boolean } = {},
): Promise<DomainEvent[]> {
  return eventsFor(await conversation(await records(locator), session, options.cuts), session)
}

// One worker read at a time, across every source: each holds a heap the size of its whole
// transcript (1.2 GB for a 234 MB one), and several large chats opened together held one each.
// The queue holds no result, only when the worker before has exited.
let workerSlots: Promise<void> = Promise.resolve()

/**
 * All threads of a process share one heap of 4 GB, and a worker that fills it ends the whole
 * process, every working chat with it. One that reaches this limit ends alone, and only its
 * chat cannot be read. Twice what the largest transcripts seen (260 MB) need.
 */
const WORKER_HEAP_MB = 2_048

/**
 * The same read in a worker thread, queued behind the one running. `open` throws when its
 * source closed meanwhile; `running` holds the worker until it has exited, so a dispose can
 * stop it and wait for it.
 */
function readInWorker(
  url: URL,
  locator: string,
  session: ProviderHistorySession,
  running: Set<Worker>,
  open: () => void,
): Promise<DomainEvent[]> {
  let release!: () => void
  const slot = new Promise<void>((resolve) => (release = resolve))
  const turn = workerSlots
  workerSlots = turn.then(() => slot)
  return turn.then(() => {
    try {
      open()
    } catch (error) {
      release()
      throw error
    }
    return startWorker(url, locator, session, running, release)
  })
}

function startWorker(
  url: URL,
  locator: string,
  session: ProviderHistorySession,
  running: Set<Worker>,
  release: () => void,
): Promise<DomainEvent[]> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(url, {
        workerData: { locator, session },
        name: 'harness-claude-history',
        resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
      })
    } catch (error) {
      release()
      reject(error)
      return
    }
    running.add(worker)
    let settled = false
    const settle = (outcome: () => void) => {
      if (settled) return
      settled = true
      outcome()
    }
    worker.on('message', (message: { events?: DomainEvent[]; error?: string }) => {
      settle(() =>
        message.events ? resolve(message.events) : reject(new Error(message.error ?? 'failed')),
      )
      void worker.terminate()
    })
    worker.on('error', (error) => settle(() => reject(error)))
    // The next read starts, and a dispose returns, only once this worker is gone.
    worker.once('exit', () => {
      running.delete(worker)
      settle(() => reject(new Error('Claude history read was stopped')))
      release()
    })
  })
}

/** A sidechain's last read. Claude only appends, so a longer file reads on from `complete`. */
type SidechainProjection = {
  ids: Set<string>
  tip: string | null
  append: (rows: SavedRecord[]) => void
  items: Map<string, Item>
}

type SidechainRead = {
  projection?: SidechainProjection
  ino: number
  dev: number
  birthtimeMs: number
  sessionId: string
  createdAt: number
  size: number
  mtimeMs: number
  /** Rows from the complete lines, as main-chain rows without inline file data. */
  rows: SavedRecord[]
  /** The offset after the last line feed read, and fingerprints as `Progress` keeps them. */
  complete: number
  head: string
  seam: string
  items: Item[]
}

/** What a source remembers between reads of its native sub-agents. */
type SubagentCache = {
  /** The last read of each sidechain file, by real path, least recently used first. */
  files: Map<string, SidechainRead>
  reading: Map<string, Promise<SidechainRead>>
  /**
   * Agent ids looked up for snapshots that lack one, by parent file and spawning call. A
   * miss holds while the parent keeps its size and time, so polling does not rescan it.
   */
  agents: Map<string, { agentId: string | undefined; size: number; mtimeMs: number }>
}

// Rows without their screenshots stay small, but a session can start hundreds of agents.
const SIDECHAIN_FILES = 8
/** How far below the session's folder an agent's file is looked for, and in how many folders of a
    level: the last ones, as each run of a workflow has its own. */
const SIDECHAIN_DEPTH = 3
const SIDECHAIN_FOLDERS = 100
const SIDECHAIN_AGENT_IDS = 256
const AGENT_ID = /^[a-zA-Z0-9_-]+$/
const META_FILE = /^agent-([a-zA-Z0-9_-]+)\.meta\.json$/
const AGENT_ID_KEY = Buffer.from('"agentId"', 'latin1')

function remember<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
  map.delete(key)
  map.set(key, value)
  for (const oldest of map.keys()) {
    if (map.size <= limit) break
    map.delete(oldest)
  }
}

/** One of an agent's rows as a main-chain row, without inline file data. */
function sidechainRow(row: SavedRecord | undefined, agentId: string): SavedRecord | undefined {
  if (!row || (row.agentId !== undefined && row.agentId !== agentId)) return undefined
  const message = object(row.message)
  const result = object(row.toolUseResult)
  return {
    ...row,
    isSidechain: false,
    // History items read only these; the rest repeats the content, screenshots included.
    toolUseResult: Object.fromEntries(
      ['exitCode', 'code', 'durationMs'].flatMap((key): Array<[string, unknown]> =>
        typeof result[key] === 'number' ? [[key, result[key]]] : [],
      ),
    ),
    ...(Array.isArray(message.content)
      ? { message: { ...message, content: message.content.map(withoutInlineData) } }
      : {}),
  }
}

/**
 * The agent a spawning call started, for a snapshot saved before it kept the id: from the
 * sidechain metadata newer Claude Code versions write, else from the call's saved result.
 */
async function agentIdFor(
  parent: string,
  sessionId: string,
  toolUseId: string,
): Promise<string | undefined> {
  const folder = path.join(path.dirname(parent), sessionId, 'subagents')
  const metas = (await readdir(folder).catch(() => [] as string[])).filter((name) =>
    META_FILE.test(name),
  )
  for (let index = 0; index < metas.length; index += STAT_BATCH) {
    const found = await Promise.all(
      metas.slice(index, index + STAT_BATCH).map(async (name) => {
        try {
          const meta = object(JSON.parse(await readFile(path.join(folder, name), 'utf8')))
          return meta.toolUseId === toolUseId ? META_FILE.exec(name)?.[1] : undefined
        } catch {
          return undefined
        }
      }),
    )
    const agentId = found.find((id) => id !== undefined)
    if (agentId) return agentId
  }
  // The parent can be hundreds of megabytes: read it a line at a time, parse only lines
  // naming this call and an agent id, and stop at the first match.
  const needle = Buffer.from(toolUseId, 'utf8')
  const handle = await open(parent, 'r')
  try {
    for await (const line of linesForward(handle, 0, (await handle.stat()).size)) {
      if (!line.bytes.includes(needle) || !line.bytes.includes(AGENT_ID_KEY)) continue
      const row = parseLine(line.bytes)
      const agentId = string(object(row?.toolUseResult).agentId)
      if (
        row &&
        agentId &&
        !row.isSidechain &&
        contentBlocks(row).some(
          (block) => block.type === 'tool_result' && block.tool_use_id === toolUseId,
        )
      )
        return agentId
    }
  } finally {
    await handle.close()
  }
  return undefined
}

async function cachedAgentId(
  cache: SubagentCache,
  parent: string,
  sessionId: string,
  toolUseId: string,
): Promise<string | undefined> {
  const key = `${parent}\0${toolUseId}`
  const known = cache.agents.get(key)
  if (known?.agentId) return known.agentId
  const { size, mtimeMs } = await stat(parent)
  if (known?.size === size && known.mtimeMs === mtimeMs) return undefined
  const agentId = await agentIdFor(parent, sessionId, toolUseId)
  remember(cache.agents, key, { agentId, size, mtimeMs }, SIDECHAIN_AGENT_IDS)
  return agentId
}

/** With only user/assistant nodes and one distinct id per parent-linked row, the audited
 * SDK has exactly one leaf and no off-chain tool siblings, queued deliveries or cuts. */
function linearRows(rows: SavedRecord[], projection: SidechainProjection): boolean {
  let tip = projection.tip
  const added = new Set<string>()
  for (const row of rows) {
    if (
      !visibleMessage(row) ||
      row.isCompactSummary ||
      typeof row.uuid !== 'string' ||
      !row.uuid ||
      row.parentUuid !== tip ||
      projection.ids.has(row.uuid) ||
      added.has(row.uuid)
    )
      return false
    added.add(row.uuid)
    tip = row.uuid
  }
  for (const id of added) projection.ids.add(id)
  projection.tip = tip
  return true
}

function sidechainProjection(session: ProviderHistorySession): SidechainProjection {
  const items = new Map<string, Item>()
  const { append } = historyProjection(session, (event) => {
    if (event.type === 'item.started' || event.type === 'item.completed')
      items.set(event.item.id, event.item)
  })
  return { append, items, ids: new Set(), tip: null }
}

/**
 * A sidechain's items, read again only when the file changed and then only from where the
 * last read stopped. A final line without its line feed may still be mid-write: it shows
 * now and is read again next time.
 */
async function readSidechain(
  file: string,
  agentId: string,
  session: ProviderHistorySession,
  previous: SidechainRead | undefined,
): Promise<SidechainRead> {
  const handle = await open(file, 'r')
  try {
    const { size, mtimeMs, ino, dev, birthtimeMs } = await handle.stat()
    const same =
      previous?.ino === ino &&
      previous.dev === dev &&
      previous.birthtimeMs === birthtimeMs &&
      previous.sessionId === session.id &&
      previous.createdAt === session.createdAt
        ? previous
        : undefined
    if (same?.size === size && same.mtimeMs === mtimeMs) return same
    const resume = same && size > same.size && (await unchanged(handle, same)) ? same : undefined
    const from = resume?.complete ?? 0
    const complete = await completeEnd(handle, from, size)
    const added: SavedRecord[] = []
    for await (const line of linesForward(handle, from, complete)) {
      const row = sidechainRow(parseLine(line.bytes), agentId)
      if (row) added.push(row)
    }
    const partial =
      complete < size
        ? sidechainRow(parseLine(await readAt(handle, complete, size - complete)), agentId)
        : undefined
    const head = await fingerprint(handle, 0, Math.min(HEAD_BYTES, complete))
    const seam = await fingerprint(handle, Math.max(0, complete - SEAM_BYTES), complete)
    const rows = resume?.rows ?? []
    for (const row of added) rows.push(row)
    let projection = resume?.projection
    let items: Item[]
    if (complete === size && projection && linearRows(added, projection)) {
      projection.append(added)
      items = [...projection.items.values()]
    } else {
      const chain = await conversation(partial ? [...rows, partial] : rows, session)
      projection = sidechainProjection(session)
      projection.append(chain)
      items = [...projection.items.values()]
      if (
        complete !== size ||
        !auditedAgentSdk() ||
        !rows.length ||
        chain.length !== rows.length ||
        !chain.every((row, i) => row === rows[i]) ||
        !linearRows(rows, projection)
      )
        projection = undefined
    }
    return {
      size,
      mtimeMs,
      ino,
      dev,
      birthtimeMs,
      sessionId: session.id,
      createdAt: session.createdAt,
      rows,
      complete,
      head,
      seam,
      items,
      ...(projection ? { projection } : {}),
    }
  } finally {
    await handle.close()
  }
}

/**
 * Where an agent's conversation is, from the session's folder. One the chat's agent started lies in
 * `subagents` itself; one a workflow started a few folders further down, in its run's.
 */
async function sidechainPath(folder: string, agentId: string): Promise<string | undefined> {
  const name = `agent-${agentId}.jsonl`
  let level = ['subagents']
  for (let depth = 0; depth < SIDECHAIN_DEPTH && level.length; depth += 1) {
    const below: string[] = []
    for (const at of level) {
      const entries = await readdir(path.join(folder, at), { withFileTypes: true }).catch(() => [])
      if (entries.some((entry) => entry.name === name)) return path.join(at, name)
      for (const entry of entries) if (entry.isDirectory()) below.push(path.join(at, entry.name))
    }
    level = below.slice(-SIDECHAIN_FOLDERS)
  }
  return undefined
}

/** Native agents live beside the parent: <session>/subagents/agent-<agentId>.jsonl. */
async function subagentTranscript(
  session: ProviderHistorySession,
  item: Item,
  options: ClaudeHistoryOptions,
  cache: SubagentCache,
): Promise<Item[]> {
  const subagent = item.subagent
  if (!subagent) return []
  const sessionId = session.id.startsWith('claude-') ? session.id.slice(7) : session.id
  const parent = session.locator ?? (await findClaudeSessionFile(sessionId, options))
  if (!parent) return []
  try {
    if (
      path.basename(parent) !== `${sessionId}.jsonl` ||
      !(await isClaudeSessionFile(claudeProjectsRoot(options), parent))
    )
      return []
    const agentId =
      subagent.transcriptId ?? (await cachedAgentId(cache, parent, sessionId, subagent.id))
    if (!agentId || !AGENT_ID.test(agentId)) return []
    const project = await realpath(path.dirname(parent))
    const found = await sidechainPath(path.join(project, sessionId), agentId)
    if (!found) return []
    const relative = path.join(sessionId, found)
    const file = await realpath(path.join(project, relative))
    // A saved reference must never turn into a path outside this session, including
    // through a symlink or junction in the sidechain directory.
    if (path.relative(project, file) !== relative) return []
    let reading = cache.reading.get(file)
    if (!reading) {
      reading = readSidechain(file, agentId, session, cache.files.get(file))
        .then((read) => {
          remember(cache.files, file, read, SIDECHAIN_FILES)
          return read
        })
        .catch((error: unknown) => {
          cache.files.delete(file)
          throw error
        })
        .finally(() => cache.reading.delete(file))
      cache.reading.set(file, reading)
    }
    return (await reading).items
  } catch {
    // A new sidechain may not have been written yet, or may have been removed.
    return []
  }
}

export function createClaudeHistorySource(
  options: ClaudeHistoryOptions = {},
): ProviderHistorySource {
  const projects = claudeProjectsRoot(options)
  // `key` is the revision the server stores a listing under; `progress` is unset for a
  // listing the server kept from an earlier run.
  const cache = new Map<
    string,
    {
      key: string
      session: ProviderHistorySession | undefined
      progress: Progress | undefined
      mtimeMs: number
    }
  >()
  // Each project's sessions index, parsed again only when its size or time changed: every
  // listing, every 15 s while the app is used, read and parsed all of them.
  const indexes = new Map<string, { key: string; entries: SavedRecord[] }>()
  const now = options.now ?? Date.now
  let lastFullListing = -Infinity
  const validLocator = (locator: string) => isClaudeSessionFile(projects, locator)
  const subagents: SubagentCache = { files: new Map(), reading: new Map(), agents: new Map() }
  const worker = options.readWorker ?? {
    fromBytes: WORKER_READ_BYTES,
    url: new URL('./history-worker.js', import.meta.url),
  }
  const workers = new Set<Worker>()
  // Set by dispose: a read still validating its transcript then starts no worker.
  let disposed = false
  const open = () => {
    if (disposed) throw new Error('Claude history was closed')
  }
  return {
    resolveSessionId: (threadId) => (threadId.startsWith('claude-') ? threadId.slice(7) : threadId),
    readSubagentTranscript: (session, item) =>
      subagentTranscript(session, item, options, subagents),
    async list(options) {
      const directories = await readdir(projects, { withFileTypes: true }).catch(() => [])
      const sessions = new Map<string, ProviderHistorySession>()
      const present = new Set<string>()
      const folders = new Set<string>()
      const listedAt = now()
      const full = listedAt - lastFullListing >= FULL_LISTING_MS
      if (full) lastFullListing = listedAt
      for (const directory of directories) {
        if (!directory.isDirectory()) continue
        const project = path.join(projects, directory.name)
        folders.add(project)
        const files = await readdir(project, { withFileTypes: true }).catch(() => [])
        let entries: SavedRecord[] = []
        const indexFile = path.join(project, 'sessions-index.json')
        try {
          const info = await stat(indexFile)
          const key = `${info.size}:${info.mtimeMs}`
          const known = indexes.get(project)
          // A rewrite that kept both is caught by the full listing every ten minutes.
          if (!full && known?.key === key) entries = known.entries
          else {
            const index = object(JSON.parse(await readFile(indexFile, 'utf8')))
            if (Array.isArray(index.entries)) entries = index.entries.map(object)
            indexes.set(project, { key, entries })
          }
        } catch {
          indexes.delete(project)
          /* The index is optional and can be stale. Scan transcript files as well. */
        }
        const byId = new Map(entries.map((entry) => [string(entry.sessionId), entry]))
        const transcripts = files.flatMap((file) =>
          file.isFile() && SESSION_FILE.test(file.name) ? [path.join(project, file.name)] : [],
        )
        // A transcript that was listed before and has not changed for a day keeps its listing
        // until the next full listing; new and recent ones are checked every time.
        const due = transcripts.filter((locator) => {
          const known = cache.get(locator)
          return full || !known || listedAt - known.mtimeMs < RECENT_TRANSCRIPT_MS
        })
        // Stat a folder's transcripts together; one at a time, every refresh waited on
        // each file in turn before it could skip the unchanged ones.
        const infos = new Map<string, Stats | undefined>()
        for (let index = 0; index < due.length; index += STAT_BATCH) {
          const batch = due.slice(index, index + STAT_BATCH)
          const stats = await Promise.all(
            batch.map((locator) => stat(locator).catch(() => undefined)),
          )
          batch.forEach((locator, at) => infos.set(locator, stats[at]))
        }
        for (const locator of transcripts) {
          present.add(locator)
          const known = cache.get(locator)
          if (!infos.has(locator) && known) {
            // Asking for every transcript also tells the server which ones still exist.
            if (options?.cached?.(locator, known.key) === undefined)
              options?.remember?.(locator, known.key, known.session ?? null)
            const session = known.session
            if (session && session.updatedAt >= (sessions.get(session.id)?.updatedAt ?? 0))
              sessions.set(session.id, session)
            continue
          }
          const info = infos.get(locator)
          // A transcript removed since the folder was read is simply not listed.
          if (!info) continue
          try {
            // Reimport saved transcripts that previously exposed machine notifications
            // or Stop markers, were listed without their access level, showed a slash
            // command as raw command tags beside the prompt it echoes, or showed the JSON of a
            // document, what an editor said about its open file, the tags of a "!" command, or
            // a finished turn as stopped, gave thinking saved without its words a placeholder
            // to read, left a failed command's exit code in its output, or dropped mid-turn
            // queued commands saved as attachments.
            const revision = `8:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
            const id = path.basename(locator).slice(0, -6)
            const index = byId.get(id)
            // A sessions index entry can name a session without its transcript changing.
            // The listing has a version of its own (`d1`: dated by its last message), which lists
            // a session again without its chat being read again.
            const listing = `${revision}:d1`
            const key = index ? `${listing}:${fingerprintIndex(index)}` : listing
            // Asking for every transcript also tells the server which ones still exist.
            const stored = options?.cached?.(locator, key)
            let cached = cache.get(locator)
            if (cached?.key === key) {
              cached.mtimeMs = info.mtimeMs
              if (stored === undefined) options?.remember?.(locator, key, cached.session ?? null)
            } else if (
              stored === null ||
              (stored?.id === id && stored.locator === locator && stored.revision === revision)
            ) {
              // Listed by an earlier run; a transcript that grows later is read whole once.
              cached = {
                key,
                session: stored ?? undefined,
                progress: cached?.progress,
                mtimeMs: info.mtimeMs,
              }
              cache.set(locator, cached)
            } else {
              const { digest, progress } = await readTranscript(
                locator,
                info.size,
                cached?.progress,
              )
              cached = {
                key,
                session: metadata(digest, id, locator, revision, info.mtimeMs, index ?? {}),
                progress,
                mtimeMs: info.mtimeMs,
              }
              cache.set(locator, cached)
              options?.remember?.(locator, key, cached.session ?? null)
            }
            const session = cached.session
            if (session && session.updatedAt >= (sessions.get(session.id)?.updatedAt ?? 0))
              sessions.set(session.id, session)
          } catch {
            /* One locked, removed or malformed transcript must not hide the others. */
          }
        }
      }
      for (const file of cache.keys()) if (!present.has(file)) cache.delete(file)
      for (const project of indexes.keys()) if (!folders.has(project)) indexes.delete(project)
      return [...sessions.values()].sort(
        (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
      )
    },
    live() {
      return liveClaudeSessions(path.dirname(projects), (id, cwd) => {
        if (!SESSION_FILE.test(`${id}.jsonl`)) return []
        const files = cwd ? [path.join(projects, claudeProjectFolder(cwd), `${id}.jsonl`)] : []
        // A session resumed from another folder keeps its transcript where it began.
        for (const [locator, known] of cache)
          if (known.session?.id === id && !files.includes(locator)) files.push(locator)
        return files
      })
    },
    async read(session) {
      const locator = session.locator
      if (!locator || path.basename(locator) !== `${session.id}.jsonl`) return []
      if (!(await validLocator(locator).catch(() => false))) return []
      open()
      const { size } = await stat(locator)
      open()
      const events =
        size < worker.fromBytes
          ? await transcriptEvents(locator, session)
          : await readInWorker(worker.url, locator, session, workers, open)
      // Both readers omit a lone synthetic marker. The validated file was read,
      // but has no complete turn yet; a missing locator above is unavailable.
      if (!events.length)
        throw Object.assign(new Error('Saved provider chat is incomplete'), {
          code: 'INCOMPLETE_PROVIDER_HISTORY',
        })
      return events
    },
    async dispose() {
      disposed = true
      const stopping = [...workers].map((running) => running.terminate())
      cache.clear()
      indexes.clear()
      subagents.files.clear()
      subagents.agents.clear()
      await Promise.allSettled(stopping)
    },
  }
}
