import { createHash } from 'node:crypto'
import { open, readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type {
  DomainEvent,
  ProviderHistoryRead,
  ProviderHistorySession,
  ProviderHistorySource,
} from '@harness/contracts'
import { codexHistoryParser, type TurnPlace } from './history-transcript.js'
import { object, timestamp } from './history-values.js'
import {
  allowedFile,
  jsonLines,
  rolloutBase,
  stateFiles,
  type RolloutEnd,
} from './rollout-files.js'
import { readTranscriptRecords } from './rollout-records.js'
import { liveCodexSessions, type CodexLiveCache } from './live-sessions.js'
import { readCodexSubagentTranscript } from './subagent-transcript.js'
import {
  previewTitle,
  readStateIndex,
  type IndexedSession,
  type StateIndex,
  rolloutKey,
} from './state-index.js'

type SavedFile = { file: string; archived: boolean; size: number; mtimeMs: number }
type SessionName = { title: string; updatedAt: number }
type SessionNames = Map<string, SessionName>
type Signature = { signature: string; racy: boolean }
const SESSION_NAMES_FILE = 'session_index.jsonl'
// Codex commits to its state index whenever a session changes. While the index
// is unchanged, indexed rollouts reuse their last file stats for this long.
const INDEXED_STAT_REUSE_MS = 60_000
// A rewrite that keeps a file's size within one timestamp tick keeps its mtime
// too, so a signature taken this close to a write is checked again next time.
const RACY_SIGNATURE_MS = 1_000

/** How long a read works before other work gets a turn. */
const SLICE_MS = 10
/** Forks of forks and edits of edits, as far as a read follows them. */
const MAX_LINEAGE = 32
/**
 * Which reading of a rollout a revision stands for. A new value makes the server read every
 * saved chat once more when it is opened, so what an older reader got wrong is replaced: 2
 * parts older chats into their turns, leaves out prompts the user took back, and shows what a
 * fork or an edited chat goes on from; 3 follows edited rollouts named `<thread>_<rollout>`
 * and composes turn diffs across renames, empty files, and missing final newlines.
 */
const READER = 3
/**
 * How many characters of a session one read holds. Codex was seen to work in one session for
 * weeks: its rollout had 12 GB, of which 730 MB were steps the chat shows, and held at once
 * they took more memory than the server's process has.
 */
const HELD_CHARACTERS = 64_000_000
/** Sessions of up to this size are read whole each time, which also finds every late change. */
const LONG_SESSION_BYTES = 64 * 1024 * 1024
/** Records of this size are measured without the pictures and files that were taken out. */
const LARGE_RECORD_BYTES = 64 * 1024
/** As much of a turn's first record as tells it from every other one: its time is in there. */
const SEAM_BYTES = 200

export type CodexHistoryOptions = {
  codexHome?: string
  /** For tests: how much one read holds, and from which size on a session is read on. */
  heldCharacters?: number
  longSessionBytes?: number
}

/** Reads Codex's local store without starting app-server or changing its files. */
export function createCodexHistorySource(options: CodexHistoryOptions = {}): ProviderHistorySource {
  const home = path.resolve(
    options.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'),
  )
  const { heldCharacters = HELD_CHARACTERS, longSessionBytes = LONG_SESSION_BYTES } = options
  const known = new Map<string, ProviderHistorySession>()
  /** Every rollout of a session that Codex continued in a new file, oldest first. */
  const parts = new Map<string, SessionPart[]>()
  const headers = new Map<string, { revision: string; session: ProviderHistorySession | null }>()
  // The server lists again on every background refresh. Unchanged stores and rollouts
  // reuse their previous results instead of re-reading the index and rehashing sessions.
  let index: (Signature & { state: StateIndex | undefined }) | undefined
  let sidecar: (Signature & { names: SessionNames }) | undefined
  const results = new Map<string, { inputs: readonly unknown[]; session: ProviderHistorySession }>()
  let stats: { at: number; files: Map<string, SavedFile> } | undefined
  let listing: Promise<ProviderHistorySession[]> | undefined
  /** Every rollout the last listing found. */
  let rollouts: SavedFile[] = []
  const liveCache: CodexLiveCache = new Map()

  async function list(): Promise<ProviderHistorySession[]> {
    const databases = await stateFiles(home)
    // A commit rewrites the database or its write-ahead log.
    const indexFiles = await filesSignature(
      home,
      databases.flatMap((file) => [file, `${file}-wal`]),
    )
    // Rollouts whose index entries changed; their stats are taken again.
    let changedFiles = new Set<string>()
    if (index?.signature !== indexFiles.signature || index.racy) {
      // A racy index is read again, but unchanged rows keep their sessions.
      const read = await readStateIndex(home, databases, index?.state)
      changedFiles = read.changedFiles
      index = { ...indexFiles, state: read.index }
    }
    // By `rolloutKey`: Codex can record a rollout in another case than the one it is listed in.
    const byKey = index.state?.byKey ?? new Map<string, IndexedSession>()
    const byId = index.state?.byId
    const changedKeys = new Set([...changedFiles].map((file) => rolloutKey(file)))
    const namesFile = await filesSignature(home, [SESSION_NAMES_FILE])
    if (sidecar?.signature !== namesFile.signature || sidecar.racy)
      sidecar = { ...namesFile, names: await sessionNames(home) }
    const names = sidecar.names
    const now = Date.now()
    const reusable =
      databases.length > 0 && stats && now - stats.at < INDEXED_STAT_REUSE_MS
        ? stats.files
        : undefined
    const files = await savedFiles(home, (file) => {
      if (!reusable) return undefined
      const key = rolloutKey(file)
      return byKey.has(key) && !changedKeys.has(key) ? reusable.get(file) : undefined
    })
    rollouts = files
    if (!reusable) stats = { at: now, files: new Map() }
    for (const saved of files) stats!.files.set(saved.file, saved)
    const found = new Map<string, SessionPart[]>()
    // Bound open files; a profile can contain thousands of transcripts.
    for (let offset = 0; offset < files.length; offset += 32) {
      await Promise.all(
        files.slice(offset, offset + 32).map(async (saved) => {
          const revision = `${saved.size}:${saved.mtimeMs}`
          let indexed = byKey.get(rolloutKey(saved.file))
          // Opening every rollout at startup read the first chunk of thousands of
          // transcripts. The index already carries everything the header would add.
          let header: ProviderHistorySession | null | undefined
          if (indexed?.internal === undefined) {
            const cached = headers.get(saved.file)
            header = cached?.revision === revision ? cached.session : await readHeader(saved)
            headers.set(saved.file, { revision, session: header })
          }
          // A Codex home copied or restored to another folder keeps the rollout paths of
          // its old place; its rows still name each thread, so the title is found by id.
          if (!indexed && header) indexed = byId?.get(header.id) ?? undefined
          const session = indexed?.session ?? header
          if (!session) return
          const named = names.get(session.id)
          const inputs = [revision, saved.archived, indexed, header, named] as const
          const reused = results.get(saved.file)
          const result = reused?.inputs.every((input, at) => input === inputs[at])
            ? reused.session
            : describeSession(session, saved, revision, indexed, header, named)
          if (result !== reused?.session) results.set(saved.file, { inputs, session: result })
          const part = { saved, session: result }
          const others = found.get(result.id)
          if (others) others.push(part)
          else found.set(result.id, [part])
        }),
      )
    }
    const sessions = new Map<string, ProviderHistorySession>()
    for (const [id, files] of found) {
      if (files.length === 1) {
        sessions.set(id, files[0]!.session)
        parts.delete(id)
        continue
      }
      const ordered = sessionParts(files)
      const before = parts.get(id)
      const same =
        before?.length === ordered.length &&
        ordered.every((part, at) => part.session === before[at]!.session)
      sessions.set(id, same ? known.get(id)! : joinedSession(ordered))
      parts.set(id, ordered)
    }
    for (const id of parts.keys()) if (!found.has(id)) parts.delete(id)
    known.clear()
    for (const [id, session] of sessions) known.set(id, session)
    const existingFiles = new Set(files.map((file) => file.file))
    for (const file of headers.keys()) if (!existingFiles.has(file)) headers.delete(file)
    for (const file of results.keys()) if (!existingFiles.has(file)) results.delete(file)
    return [...sessions.values()].sort(
      (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
    )
  }

  function findRollout(rolloutId: string): string | undefined {
    const dashed = `-${rolloutId}.jsonl`
    const underscored = `_${rolloutId}.jsonl`
    let best: SavedFile | undefined
    for (const saved of rollouts) {
      const name = path.basename(saved.file)
      if (!name.endsWith(dashed) && !name.endsWith(underscored)) continue
      if (
        !best ||
        saved.mtimeMs > best.mtimeMs ||
        (saved.mtimeMs === best.mtimeMs && saved.file < best.file)
      )
        best = saved
    }
    return best?.file
  }

  /**
   * The rollouts that hold a session's conversation, oldest first, from its own files. One
   * that goes on from another counts that one up to where it left it, and none of the turns
   * written there since; else the session's file before it comes first. What a rollout that is
   * gone held is left out.
   */
  async function conversation(own: string[]): Promise<RolloutPart[]> {
    const result: RolloutPart[] = []
    const seen = new Set<string>()
    let next: RolloutPart | undefined = { file: own.at(-1)! }
    while (next && !seen.has(next.file) && seen.size < MAX_LINEAGE) {
      const part: RolloutPart = next
      seen.add(part.file)
      next = undefined
      let before = own[own.indexOf(part.file) - 1]
      let end: RolloutEnd | undefined
      if (await allowedFile(home, part.file)) {
        result.unshift(part)
        const base = await rolloutBase(part.file)
        if (base) {
          before = findRollout(base.rolloutId)
          end = base.end
        }
      }
      if (before !== undefined) next = { file: before, ...(end ? { end } : {}) }
    }
    return result
  }

  /** Reads a session's newest turns, as many as `limit` characters hold, on from `since` if it can. */
  async function readTurns(
    session: ProviderHistorySession,
    localTurnIds: ReadonlySet<string> | undefined,
    limit: number,
    since?: string,
  ): Promise<ProviderHistoryRead> {
    if (!known.has(session.id)) await source.list()
    // Locators from callers never grant access to arbitrary local files.
    const saved = known.get(session.id)
    if (saved?.internal || !saved?.locator) return { events: [] }
    const own = parts.get(session.id)?.map((part) => part.saved.file) ?? [saved.locator]
    const files = await conversation(own)
    const newest = files.at(-1)
    if (!newest) return { events: [] }
    const readFile = async (part: RolloutPart, held: number, from?: TurnPlace) => {
      const { file, end } = part
      // Turns without an id are numbered per file; other files number their own.
      const prefix = file === own[0] ? saved.id : `${saved.id}:${path.basename(file, '.jsonl')}`
      const parser = codexHistoryParser(saved, prefix, { limit: held, from })
      await readTranscriptRecords(
        file,
        localTurnIds,
        (index, record, length, bytes) =>
          parser.add(index, record, {
            bytes,
            weight: length < LARGE_RECORD_BYTES ? length : charactersOf(record),
          }),
        { end, ...(from ? { from } : {}) },
      )
      const events: DomainEvent[] = []
      // A long session takes seconds, and the server answers everyone else meanwhile.
      let until = performance.now() + SLICE_MS
      for (const turn of parser.events()) {
        for (const event of turn) events.push(event)
        if (performance.now() < until) continue
        await nextTurn()
        until = performance.now() + SLICE_MS
      }
      return { events, place: parser.place(), ...parser.held() }
    }

    const sizes = await Promise.all(
      files.map(({ file }) =>
        stat(file).then(
          (info) => info.size,
          () => 0,
        ),
      ),
    )
    const long =
      Number.isFinite(limit) && sizes.reduce((total, size) => total + size, 0) >= longSessionBytes
    const before = files
      .slice(0, -1)
      .map(({ file, end }, at): [string, number] => [
        path.basename(file),
        end?.bytes ?? end?.ordinal ?? sizes[at]!,
      ])
    const markAt = async (place: TurnPlace | undefined): Promise<{ mark?: string }> => {
      const seam = long && place && (await seamAt(newest.file, place.bytes))
      if (!seam) return {}
      const mark: Mark = { reader: READER, file: path.basename(newest.file), before, seam, place }
      return { mark: JSON.stringify(mark) }
    }

    const mark = long ? readMark(since) : undefined
    if (
      mark &&
      mark.file === path.basename(newest.file) &&
      JSON.stringify(mark.before) === JSON.stringify(before) &&
      mark.seam === (await seamAt(newest.file, mark.place.bytes))
    ) {
      const read = await readFile(newest, limit, mark.place)
      if (!read.reachesBack)
        return {
          events: read.events,
          later: true,
          ...(read.cut.length ? { cut: read.cut } : {}),
          ...(await markAt(read.place)),
        }
    }

    // The newest file first: what one read holds goes to the newest turns.
    const histories: DomainEvent[][] = []
    const cut: string[] = []
    let later = false
    let left = limit
    let place: TurnPlace | undefined
    for (const part of files.toReversed()) {
      if (later || left <= 0) {
        later = true
        break
      }
      const read = await readFile(part, left)
      histories.unshift(read.events)
      cut.push(...read.cut)
      if (part === newest) place = read.place
      left -= read.weight
      later = read.later
    }
    return {
      events: joinHistories(histories),
      ...(later ? { later } : {}),
      ...(cut.length ? { cut } : {}),
      ...(await markAt(place)),
    }
  }

  const source: ProviderHistorySource = {
    list() {
      listing ??= list().finally(() => {
        listing = undefined
      })
      return listing
    },
    async read(session, options) {
      return (await readTurns(session, options?.localTurnIds, Infinity)).events
    },
    readOn(session, options) {
      return readTurns(session, options?.localTurnIds, heldCharacters, options?.since)
    },
    // Each sub-agent runs in a Codex thread of its own, whose id its snapshot carries;
    // the parent's session is not needed to find its rollout.
    live() {
      return liveCodexSessions(home, known.values(), liveCache)
    },
    readSubagentTranscript(_session, item) {
      const id = item.subagent?.transcriptId ?? item.subagent?.id
      return id ? readCodexSubagentTranscript(home, id) : Promise.resolve([])
    },
    dispose() {
      known.clear()
      parts.clear()
      liveCache.clear()
      headers.clear()
      results.clear()
      index = undefined
      sidecar = undefined
      stats = undefined
      rollouts = []
    },
  }
  return source
}

/** Where a read of a long session ended, for the next one to go on from. */
type Mark = {
  reader: number
  /** The rollout it is in, and those the session went through before, as far as they count. */
  file: string
  before: Array<[string, number]>
  seam: string
  place: TurnPlace
}

function readMark(since: string | undefined): Mark | undefined {
  if (since === undefined) return undefined
  try {
    const mark = JSON.parse(since) as Mark
    // Another reader took other things from the same records.
    return mark.reader === READER && Number.isInteger(mark.place.bytes) ? mark : undefined
  } catch {
    return undefined
  }
}

/** Tells whether a rollout still has the same record at a place. Absent when no whole one is. */
async function seamAt(file: string, bytes: number): Promise<string | undefined> {
  const handle = await open(file, 'r').catch(() => undefined)
  if (!handle) return undefined
  try {
    const buffer = Buffer.alloc(SEAM_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, SEAM_BYTES, bytes)
    const newline = buffer.subarray(0, bytesRead).indexOf(0x0a)
    // Still being written: the next read would find it longer.
    if (newline === -1 && bytesRead < SEAM_BYTES) return undefined
    const start = buffer.subarray(0, newline === -1 ? bytesRead : newline)
    return createHash('sha256').update(start).digest('hex')
  } catch {
    return undefined
  } finally {
    await handle.close()
  }
}

/** About how much a decoded record holds. */
function charactersOf(value: unknown): number {
  if (typeof value === 'string') return value.length
  if (value === null || typeof value !== 'object') return 8
  let total = 16
  for (const nested of Object.values(value)) total += charactersOf(nested)
  return total
}

type SessionPart = { saved: SavedFile; session: ProviderHistorySession }
/** A rollout, or what it held when another one went on from it. */
type RolloutPart = { file: string; end?: RolloutEnd }

const ROLLOUT_STAMP = /^rollout-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})/

/**
 * A session's rollouts in the order Codex wrote them. Codex can continue a long session
 * in a new rollout under the same id; each file then holds only its own turns. The same
 * file name twice is one rollout and its archived or restored copy: the newer one counts.
 */
function sessionParts(files: SessionPart[]): SessionPart[] {
  const byName = new Map<string, SessionPart>()
  for (const part of files) {
    const name = path.basename(part.saved.file)
    const other = byName.get(name)
    if (
      !other ||
      part.saved.mtimeMs > other.saved.mtimeMs ||
      (part.saved.mtimeMs === other.saved.mtimeMs && part.saved.file < other.saved.file)
    )
      byName.set(name, part)
  }
  const stamp = (part: SessionPart) => ROLLOUT_STAMP.exec(path.basename(part.saved.file))?.[1]
  return [...byName.values()].sort((a, b) => {
    const [left, right] = [stamp(a), stamp(b)]
    if (left !== undefined && right !== undefined && left !== right) return left < right ? -1 : 1
    return a.saved.mtimeMs - b.saved.mtimeMs || (a.saved.file < b.saved.file ? -1 : 1)
  })
}

/** One chat for all rollouts of a session; the newest file says where it is and what it is called. */
function joinedSession(ordered: SessionPart[]): ProviderHistorySession {
  const newest = ordered.at(-1)!.session
  if (ordered.length === 1) return newest
  return {
    ...newest,
    createdAt: Math.min(...ordered.map(({ session }) => session.createdAt)),
    updatedAt: Math.max(...ordered.map(({ session }) => session.updatedAt)),
    revision: createHash('sha256')
      .update(JSON.stringify(ordered.map(({ session }) => session.revision)))
      .digest('hex'),
  }
}

/** The turns of every rollout in order. A turn two files hold is the later file's. */
function joinHistories(histories: DomainEvent[][]): DomainEvent[] {
  if (histories.length < 2) return histories[0] ?? []
  const start: DomainEvent[] = []
  const turns = new Map<string, DomainEvent[]>()
  for (const events of histories) {
    let turn: DomainEvent[] | undefined
    for (const event of events) {
      if (event.type === 'thread.started') {
        if (start.length === 0) start.push(event)
      } else if (event.type === 'turn.started') {
        turn = [event]
        turns.set(event.turn.id, turn)
      } else turn?.push(event)
    }
  }
  return [...start, ...[...turns.values()].flat()]
}

function describeSession(
  session: ProviderHistorySession,
  saved: SavedFile,
  revision: string,
  indexed: IndexedSession | undefined,
  header: ProviderHistorySession | null | undefined,
  named: SessionName | undefined,
): ProviderHistorySession {
  // `name` is the native user-facing title; `title`/`preview` can contain the full prompt.
  // A newer sidecar record can precede the matching SQLite rename transaction.
  const title =
    named && (!indexed?.name || named.updatedAt > session.updatedAt)
      ? named.title
      : (indexed?.name ?? session.title)
  return {
    ...session,
    ...((indexed?.internal ?? header?.internal) ? { internal: true } : {}),
    title,
    updatedAt: Math.max(session.updatedAt, named?.updatedAt ?? 0, saved.mtimeMs),
    revision: createHash('sha256')
      .update(
        JSON.stringify([
          READER,
          revision,
          session.updatedAt,
          named?.updatedAt ?? 0,
          title,
          session.workspacePath,
          saved.archived,
        ]),
      )
      .digest('hex'),
    archived: saved.archived,
    locator: saved.file,
  }
}

async function filesSignature(home: string, files: string[]): Promise<Signature> {
  const now = Date.now()
  let racy = false
  const parts = await Promise.all(
    files.map((file) =>
      stat(path.join(home, file)).then(
        (info) => {
          racy ||= Math.abs(now - info.mtimeMs) < RACY_SIGNATURE_MS
          return `${file}:${info.size}:${info.mtimeMs}`
        },
        () => `${file}:-`,
      ),
    ),
  )
  return { signature: parts.join('|'), racy }
}

async function savedFiles(
  home: string,
  known: (file: string) => SavedFile | undefined,
): Promise<SavedFile[]> {
  const result: SavedFile[] = []
  async function walk(directory: string, archived: boolean): Promise<void> {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) await walk(file, archived)
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const reused = known(file)
        if (reused?.archived === archived) {
          result.push(reused)
          continue
        }
        try {
          const info = await stat(file)
          result.push({ file, archived, size: info.size, mtimeMs: info.mtimeMs })
        } catch {
          /* A provider can archive or remove a file during discovery. */
        }
      }
    }
  }
  await Promise.all(
    ['sessions', 'archived_sessions'].map((name) =>
      walk(path.join(home, name), name === 'archived_sessions'),
    ),
  )
  return result
}

async function sessionNames(home: string): Promise<SessionNames> {
  const result: SessionNames = new Map()
  for await (const record of jsonLines(path.join(home, SESSION_NAMES_FILE))) {
    if (
      typeof record.id === 'string' &&
      typeof record.thread_name === 'string' &&
      record.thread_name.trim()
    ) {
      const value = {
        title: record.thread_name,
        updatedAt: timestamp(record.updated_at, 0),
      }
      if (value.updatedAt >= (result.get(record.id)?.updatedAt ?? 0)) result.set(record.id, value)
    }
  }
  return result
}

async function readHeader(saved: SavedFile): Promise<ProviderHistorySession | null> {
  // Native rollouts start with metadata. Stop before loading the actual transcript.
  let scanned = 0
  for await (const record of jsonLines(saved.file)) {
    if (++scanned > 16) break
    const payload = object(record.payload)
    if (
      record.type !== 'session_meta' ||
      typeof payload.id !== 'string' ||
      typeof payload.cwd !== 'string'
    )
      continue
    return {
      id: payload.id,
      workspacePath: payload.cwd,
      title: previewTitle(payload.title),
      createdAt: timestamp(payload.timestamp ?? record.timestamp, saved.mtimeMs),
      updatedAt: saved.mtimeMs,
      revision: `${saved.size}:${saved.mtimeMs}`,
      locator: saved.file,
      archived: saved.archived,
      ...('subagent' in object(payload.source) ? { internal: true } : {}),
    }
  }
  return null
}
