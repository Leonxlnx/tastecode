import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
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
import {
  codexHistoryParser,
  recordWeight,
  type Opening,
  type TurnPlace,
} from './history-transcript.js'
import {
  isPacked,
  isRollout,
  noteUnreadable,
  packedPath,
  plainPath,
  presentRollout,
  UnpackedRollout,
  unpackedSize,
  type UnreadableRollout,
  withoutTwins,
} from './compressed-rollout.js'
import { object, sessionOrigin, timestamp, type SavedSession } from './history-values.js'
import {
  allowedFile,
  jsonLines,
  rolloutBase,
  stateFiles,
  type RolloutEnd,
} from './rollout-files.js'
import { readTranscriptRecords } from './rollout-records.js'
import { recordTrimmer } from './trimmed-record.js'
import { liveCodexSessions, type CodexLiveCache } from './live-sessions.js'
import { readCodexSubagentTranscript } from './subagent-transcript.js'
import {
  previewTitle,
  readStateIndex,
  type IndexedSession,
  type StateIndex,
  rolloutKey,
} from './state-index.js'

/** `size`: of the plain rollout, also where Codex packed it. Below zero when that is not known. */
type SavedFile = { file: string; archived: boolean; size: number; mtimeMs: number }
type ReadOptions = [
  session: ProviderHistorySession,
  localTurnIds: ReadonlySet<string> | undefined,
  limited: boolean,
  since?: string,
  signal?: AbortSignal,
]
type InUse = { packed?: UnpackedRollout }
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
 * weeks: its rollout had many gigabytes, and the steps the chat shows, held all at once, took
 * more memory than the server's process has. The next read goes on where one ends.
 * Four times as many made the server's peak 350 MB higher for that session.
 * The turn that goes over it is read to its end: left out, it would be read from disk twice.
 */
const HELD_CHARACTERS = 16_000_000
/** One turn may hold this many times as much, and lets its oldest work go above that. */
const TURN_ALONE = 16
/** Sessions of up to this size are read whole each time, which also finds every late change. */
const LONG_SESSION_BYTES = 64 * 1024 * 1024
/** As much of a turn's first record as tells it from every other one: its time is in there. */
const SEAM_BYTES = 200
/** How long a packed rollout stays open for the next read to go on in it. */
const STANDING_MS = 60_000
const MAX_STANDING = 2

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
  const headers = new Map<string, { revision: string; session: SavedSession | null }>()
  // The server lists again on every background refresh. Unchanged stores and rollouts
  // reuse their previous results instead of re-reading the index and rehashing sessions.
  let index: (Signature & { state: StateIndex | undefined }) | undefined
  let sidecar: (Signature & { names: SessionNames }) | undefined
  const results = new Map<string, { inputs: readonly unknown[]; session: SavedSession }>()
  let stats: { at: number; files: Map<string, SavedFile> } | undefined
  let listing: Promise<ProviderHistorySession[]> | undefined
  /** Every rollout the last listing found. */
  let rollouts: SavedFile[] = []
  const liveCache: CodexLiveCache = new Map()
  const sizes = new Map<string, { stamp: string; size: number }>()
  const standing = standingRollouts()
  const unreadable = new Map<string, { stamp: string | undefined; error: UnreadableRollout }>()

  /** A rollout's size, which for a packed one is read from its beginning once. */
  async function plainSize(file: string, info: Stats): Promise<number> {
    if (!isPacked(file)) return info.size
    const stamp = stampOf(info)
    const known = sizes.get(file)
    if (known?.stamp === stamp) return known.size
    const size = (await unpackedSize(file)) ?? -info.size
    sizes.set(file, { stamp, size })
    return size
  }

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
    const files = await savedFiles(home, plainSize, (file) => {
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
          let header: SavedSession | null | undefined
          if (indexed?.origin === undefined) {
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
    for (const file of sizes.keys()) if (!existingFiles.has(file)) sizes.delete(file)
    return [...sessions.values()].sort(
      (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
    )
  }

  function findRollout(rolloutId: string): string | undefined {
    const dashed = `-${rolloutId}.jsonl`
    const underscored = `_${rolloutId}.jsonl`
    let best: SavedFile | undefined
    for (const saved of rollouts) {
      const name = rolloutName(saved.file)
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
    while (next && !seen.has(plainPath(next.file)) && seen.size < MAX_LINEAGE) {
      const part: RolloutPart = next
      seen.add(plainPath(part.file))
      next = undefined
      let before = own[own.indexOf(part.file) - 1]
      let end: RolloutEnd | undefined
      part.file = await presentRollout(part.file)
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

  /**
   * Reads a session whole. `limited`: reads a long one from `since` on, or from its beginning,
   * as many whole turns as `heldCharacters` hold.
   */
  async function readTurns(
    ...[session, localTurnIds, limited, since, signal]: ReadOptions
  ): Promise<ProviderHistoryRead> {
    const inUse: InUse = {}
    try {
      return await readRollouts(inUse, session, localTurnIds, limited, since, signal)
    } finally {
      await inUse.packed?.close()
    }
  }

  /** `inUse`: the packed rollout it is in, which is closed when the read ends, however it does. */
  async function readRollouts(
    inUse: InUse,
    ...[session, localTurnIds, limited, since, signal]: ReadOptions
  ): Promise<ProviderHistoryRead> {
    if (!known.has(session.id)) await source.list()
    // Locators from callers never grant access to arbitrary local files.
    const saved = known.get(session.id)
    if (saved?.internal || !saved?.locator) return { events: [] }
    const own = parts.get(session.id)?.map((part) => part.saved.file) ?? [saved.locator]
    const files = await conversation(own)
    const stamps = new Map<string, string>()
    const lengths = await Promise.all(
      files.map(({ file }) =>
        stat(file)
          .then((info) => {
            stamps.set(file, stampOf(info))
            return plainSize(file, info)
          })
          .catch(() => 0),
      ),
    )
    const long =
      limited &&
      (lengths.some((length) => length < 0) ||
        lengths.reduce((total, length) => total + length, 0) >= longSessionBytes)
    /** The rollouts up to one, as far as each of them counts for the next. */
    const chain = (count: number) =>
      files
        .slice(0, count)
        .map(({ file, end }, at): [string, number] => [
          rolloutName(file),
          end?.bytes ?? end?.ordinal ?? lengths[at]!,
        ])
    const mark = long ? readMark(since) : undefined
    const marked = mark ? files.findIndex(({ file }) => rolloutName(file) === mark.file) : -1
    /** Seams of the turns that began in packed rollouts, by rollout and place. */
    const seams = new Map<string, Map<number, string | undefined>>()
    const seamOf = async (file: string, bytes: number) =>
      isPacked(file) ? seams.get(file)?.get(bytes) : seamAt(file, bytes)
    const goesOn = async (file: string, place: TurnPlace, seam: string) => {
      if (!isPacked(file)) return seam === (await seamAt(file, place.bytes))
      inUse.packed = standing.take(file, stamps.get(file), place.bytes) ?? new UnpackedRollout(file)
      if (
        (await inUse.packed.goTo(place.bytes, signal)) &&
        seam === seamIn(await inUse.packed.peek(SEAM_BYTES))
      )
        return true
      await inUse.packed.close()
      delete inUse.packed
      return false
    }
    const from =
      mark &&
      marked !== -1 &&
      JSON.stringify(mark.before) === JSON.stringify(chain(marked)) &&
      reaches(files[marked]!.end, mark) &&
      (await goesOn(files[marked]!.file, mark.place, mark.seam))
        ? mark.place
        : undefined

    const reads: Array<{ part: RolloutPart; parser: ReturnType<typeof codexHistoryParser> }> = []
    let weight = 0
    /** Where this read has to end, for what it holds. */
    let stop: Opening | undefined
    for (const part of files.slice(from ? marked : 0)) {
      const { file, end } = part
      // Turns without an id are numbered per file; other files number their own.
      const prefix =
        plainPath(file) === plainPath(own[0]!)
          ? saved.id
          : `${saved.id}:${path.basename(plainPath(file), '.jsonl')}`
      const place = reads.length === 0 ? from : undefined
      const parser = codexHistoryParser(saved, prefix, {
        ...(long ? { most: heldCharacters * TURN_ALONE } : {}),
        from: place,
      })
      const first = reads.length === 0
      reads.push({ part, parser })
      let trim = recordTrimmer()
      let opened = 0
      let newest: Opening | undefined
      if (isPacked(file)) {
        if (!place) inUse.packed = new UnpackedRollout(file)
        seams.set(file, new Map())
      }
      const stamp = stamps.get(file)
      const known = unreadable.get(file)
      // Read again it would say the same, after as long a time.
      if (known && known.stamp === stamp) throw known.error
      await readTranscriptRecords(
        file,
        localTurnIds,
        (index, record, length, bytes, line) => {
          parser.add(index, record, {
            bytes,
            weight: recordWeight(record, length),
          })
          const opening = parser.openings().at(-1)
          if (!long || !opening || opening === newest) return
          newest = opening
          seams.get(file)?.set(bytes, line.length < SEAM_BYTES ? seamIn(line, true) : seamIn(line))
          opened += 1
          // Counted by turn: what one keeps does not depend on where the read began.
          trim = recordTrimmer()
          const only = first && opened === 1
          if (only || weight + parser.weight() <= heldCharacters) return
          stop = opening
          return false
        },
        {
          ...(end ? { end } : {}),
          ...(place ? { from: place } : {}),
          signal,
          packed: inUse.packed,
          ...(long ? { trim: (record, bytes) => trim(record, bytes) } : {}),
        },
      ).catch((error: UnreadableRollout) => {
        unreadable.set(file, { stamp, error })
        noteUnreadable(error)
        throw error
      })
      signal?.throwIfAborted()
      if (inUse.packed) {
        const { packed } = inUse
        delete inUse.packed
        if (stop?.bytes === packed.position) standing.keep(packed, stamp)
        else await packed.close()
      }
      weight += parser.weight()
      if (stop) break
    }

    if (stop) {
      const { part, parser } = reads.at(-1)!
      const seam = await seamOf(part.file, stop.bytes)
      parser.leaveOut(stop)
      // Its first record is still being written: this read ends before it.
      if (!seam) stop = undefined
    }
    const histories: DomainEvent[][] = []
    // A long session takes seconds, and the server answers everyone else meanwhile.
    let until = performance.now() + SLICE_MS
    for (const { parser } of reads) {
      const events: DomainEvent[] = []
      histories.push(events)
      for (const turn of parser.events()) {
        for (const event of turn) events.push(event)
        if (performance.now() < until) continue
        await nextTurn()
        signal?.throwIfAborted()
        until = performance.now() + SLICE_MS
      }
    }
    const events = joinHistories(histories)
    if (!long) return { events }

    const missing = reads.map(({ parser }) => parser.missing())
    if (missing.some(({ reachesBack }) => reachesBack))
      return readTurns(session, localTurnIds, true, undefined, signal)
    /** The rollout and the place in it at which the next read begins, the newest one first. */
    const places = stop
      ? [{ read: reads.length - 1, opening: stop }]
      : reads.flatMap(({ parser }, read) => parser.openings().map((opening) => ({ read, opening })))
    // A rollout that cannot be read now says nothing about the chat.
    if (from && places.length === 0) return { events: [] }
    let next: string | undefined
    for (const { read, opening } of places.toReversed()) {
      const { part, parser } = reads[read]!
      const seam = await seamOf(part.file, opening.bytes)
      if (!seam) continue
      next = JSON.stringify({
        reader: READER,
        file: rolloutName(part.file),
        before: chain(files.indexOf(part)),
        ...(part.end ? { end: part.end } : {}),
        seam,
        place: parser.placeOf(opening, !stop),
      } satisfies Mark)
      break
    }

    // A turn that two rollouts hold is the later one's.
    const given = histories.map((one) => new Set(startedIn(one)))
    const cut = missing.flatMap((one, at) =>
      one.cut.filter((id) => given[at]!.has(id) && !given.slice(at + 1).some((x) => x.has(id))),
    )
    const earlier = new Set(missing.flatMap((one) => one.known))
    const again = cut.filter((id) => earlier.has(id))
    const all = new Set(given.flatMap((one) => [...one]))
    const gone = missing.flatMap((one) => one.gone).filter((id) => !all.has(id))
    const goneItems = missing.flatMap((one) => one.goneItems)
    return {
      events,
      ...(from ? { later: true } : {}),
      ...(cut.length ? { cut } : {}),
      ...(again.length ? { known: again } : {}),
      ...(gone.length ? { gone } : {}),
      ...(goneItems.length ? { goneItems } : {}),
      ...(stop ? { until: stop.createdAt } : {}),
      ...(next ? { mark: next } : {}),
    }
  }

  let disposed = new AbortController()
  const source: ProviderHistorySource = {
    list() {
      listing ??= list().finally(() => {
        listing = undefined
      })
      return listing
    },
    async read(session, options) {
      return (await readTurns(session, options?.localTurnIds, false)).events
    },
    readOn(session, options) {
      const { localTurnIds, since } = options ?? {}
      const signal = options?.signal
        ? AbortSignal.any([options.signal, disposed.signal])
        : disposed.signal
      return readTurns(session, localTurnIds, true, since, signal)
    },
    // Each sub-agent runs in a Codex thread of its own, whose id its snapshot carries;
    // the parent's session is not needed to find its rollout.
    live() {
      return liveCodexSessions(home, known.values(), liveCache)
    },
    async readSubagentTranscript(_session, item, leftOut) {
      const id = item.subagent?.transcriptId ?? item.subagent?.id
      if (!id) return []
      const read = await readCodexSubagentTranscript(home, id, options.heldCharacters)
      if (read.leftOut) leftOut?.(read.leftOut)
      return read.items
    },
    dispose() {
      // A scan of gigabytes would hold up whoever waits for the end of this read.
      disposed.abort()
      disposed = new AbortController()
      known.clear()
      parts.clear()
      liveCache.clear()
      headers.clear()
      results.clear()
      sizes.clear()
      standing.clear()
      unreadable.clear()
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
  /** Where another rollout went on from this one, if one did by then. */
  end?: RolloutEnd
  seam: string
  place: TurnPlace
}

function readMark(since: string | undefined): Mark | undefined {
  if (since === undefined) return undefined
  try {
    const mark = JSON.parse(since) as Mark
    // Another reader took other things from the same records.
    return mark.reader === READER &&
      Number.isInteger(mark.place.bytes) &&
      Array.isArray(mark.place.known)
      ? mark
      : undefined
  } catch {
    return undefined
  }
}

/** Whether a rollout still counts up to a mark in it, now that it ends at `end`. */
function reaches(end: RolloutEnd | undefined, mark: Mark): boolean {
  if (!end) return true
  if (end.bytes !== undefined) return mark.place.bytes < end.bytes
  return end.ordinal === undefined || end.ordinal === mark.end?.ordinal
}

function startedIn(events: DomainEvent[]): string[] {
  return events.flatMap((event) => (event.type === 'turn.started' ? [event.turn.id] : []))
}

/** Tells whether a rollout still has the same record at a place. Absent when no whole one is. */
async function seamAt(file: string, bytes: number): Promise<string | undefined> {
  const handle = await open(file, 'r').catch(() => undefined)
  if (!handle) return undefined
  try {
    const buffer = Buffer.alloc(SEAM_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, SEAM_BYTES, bytes)
    return seamIn(buffer.subarray(0, bytesRead))
  } catch {
    return undefined
  } finally {
    await handle.close()
  }
}

/** The same from the bytes at that place. `whole`: they are one record without its line feed. */
function seamIn(bytes: Buffer, whole = false): string | undefined {
  const newline = bytes.indexOf(0x0a)
  // Still being written: the next read would find it longer.
  if (newline === -1 && bytes.length < SEAM_BYTES && !whole) return undefined
  const start = bytes.subarray(0, newline === -1 ? SEAM_BYTES : newline)
  return createHash('sha256').update(start).digest('hex')
}

/**
 * Packed rollouts a read stopped in, open where it did, so that reading a long one part by part
 * unpacks it once. One for each of a few chats, for a minute.
 */
function standingRollouts() {
  type Standing = { packed: UnpackedRollout; stamp: string | undefined; timer: NodeJS.Timeout }
  const kept = new Map<string, Standing>()
  const remove = (file: string): Standing | undefined => {
    const found = kept.get(file)
    clearTimeout(found?.timer)
    kept.delete(file)
    return found
  }
  const close = (file: string) => void remove(file)?.packed.close()
  return {
    /** Not one of a file that was replaced since, or that stands behind `position`. */
    take(file: string, stamp: string | undefined, position: number): UnpackedRollout | undefined {
      const found = remove(file)
      if (found?.stamp === stamp && found && found.packed.position <= position) return found.packed
      void found?.packed.close()
      return undefined
    },
    keep(packed: UnpackedRollout, stamp: string | undefined): void {
      close(packed.file)
      if (kept.size >= MAX_STANDING) close(kept.keys().next().value!)
      const timer = setTimeout(() => close(packed.file), STANDING_MS)
      timer.unref()
      kept.set(packed.file, { packed, stamp, timer })
    },
    clear: () => [...kept.keys()].forEach(close),
  }
}

/** Both forms of a rollout under one name. */
const rolloutName = (file: string): string => path.basename(plainPath(file))
const stampOf = (info: Stats): string => `${info.size}:${info.mtimeMs}`

type SessionPart = { saved: SavedFile; session: SavedSession }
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
    const name = rolloutName(part.saved.file)
    const other = byName.get(name)
    if (
      !other ||
      part.saved.mtimeMs > other.saved.mtimeMs ||
      (part.saved.mtimeMs === other.saved.mtimeMs && part.saved.file < other.saved.file)
    )
      byName.set(name, part)
  }
  const stamp = (part: SessionPart) => ROLLOUT_STAMP.exec(rolloutName(part.saved.file))?.[1]
  return [...byName.values()].sort((a, b) => {
    const [left, right] = [stamp(a), stamp(b)]
    if (left !== undefined && right !== undefined && left !== right) return left < right ? -1 : 1
    return a.saved.mtimeMs - b.saved.mtimeMs || (a.saved.file < b.saved.file ? -1 : 1)
  })
}

/** One chat for all rollouts of a session; the newest file says where it is and what it is called. */
function joinedSession(ordered: SessionPart[]): SavedSession {
  const newest = ordered.at(-1)!.session
  if (ordered.length === 1) return newest
  const { startedByProgram: _, ...rest } = newest
  return {
    ...rest,
    // One that a person began, or went on with, is that person's.
    ...(ordered.every(({ session }) => session.startedByProgram) ? { startedByProgram: true } : {}),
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
  header: SavedSession | null | undefined,
  named: SessionName | undefined,
): SavedSession {
  // `name` is the native user-facing title; `title`/`preview` can contain the full prompt.
  // A newer sidecar record can precede the matching SQLite rename transaction.
  const title =
    named && (!indexed?.name || named.updatedAt > session.updatedAt)
      ? named.title
      : (indexed?.name ?? session.title)
  // A row found by the session's id can be about another rollout of it than this one.
  const origin = header ?? indexed?.origin
  return {
    ...session,
    ...(origin?.internal ? { internal: true } : {}),
    ...(origin?.startedByProgram ? { startedByProgram: true } : {}),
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
  plainSize: (file: string, info: Stats) => Promise<number>,
  known: (file: string) => SavedFile | undefined,
): Promise<SavedFile[]> {
  const result: SavedFile[] = []
  const packed: Array<{ file: string; archived: boolean; info: Stats }> = []
  async function walk(directory: string, archived: boolean): Promise<void> {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of withoutTwins(entries, ({ name }) => name)) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) await walk(file, archived)
      else if (entry.isFile() && isRollout(entry.name)) {
        const reused = known(file)
        if (reused?.archived === archived) {
          result.push(reused)
          continue
        }
        await take(file, archived)
      }
    }
  }
  /** One that is gone by now was archived or removed, or Codex has just packed or unpacked it. */
  async function take(file: string, archived: boolean, swapped = false): Promise<void> {
    const info = await stat(file).catch(() => undefined)
    if (info && isPacked(file)) packed.push({ file, archived, info })
    else if (info) result.push({ file, archived, size: info.size, mtimeMs: info.mtimeMs })
    else if (!swapped)
      await take(isPacked(file) ? plainPath(file) : packedPath(file), archived, true)
  }
  await Promise.all(
    ['sessions', 'archived_sessions'].map((name) =>
      walk(path.join(home, name), name === 'archived_sessions'),
    ),
  )
  // Each is opened for its size, and most old ones are packed.
  for (let offset = 0; offset < packed.length; offset += 32) {
    await Promise.all(
      packed.slice(offset, offset + 32).map(async ({ file, archived, info }) => {
        const size = await plainSize(file, info).catch(() => undefined)
        if (size !== undefined) result.push({ file, archived, size, mtimeMs: info.mtimeMs })
      }),
    )
  }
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

async function readHeader(saved: SavedFile): Promise<SavedSession | null> {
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
      ...sessionOrigin(payload.source),
    }
  }
  return null
}
