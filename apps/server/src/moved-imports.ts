import type { DomainEvent } from '@harness/contracts'
import { STEP_MS } from './clean-up-steps.js'
import type { CleanUpStep } from './clean-ups.js'
import { parseDomainEvent, searchableEntry, userSubmissionItemId } from './event-rows.js'
import { HISTORY_INDEX_COMPLETE_KEY, HISTORY_ORDER_COMPLETE_KEY } from './history-order.js'
import { HISTORY_STATE_EVENT_TYPES } from './history-tail.js'
import { isStorageFailure, type DatabaseSync, type StatementSync } from './sqlite.js'

/** The key `importedEvents` gives the row a read of a saved session begins with. */
const READ_START_KEY = 'thread'
/** The key of a hidden imported row that is known to be replaced, whatever became of the newer. */
export const REPLACED_IMPORT_KEY = 'replaced'
/**
 * Chats that had moved when a build with this search first opened the database and were not
 * searched for hidden turns yet: a JSON list of ids, empty once all are done.
 */
export const UNSEARCHED_MOVES_SETTING = 'unsearched_moves_v1'
/**
 * Chats that ran on another provider session before. Two chats can share a session, and only
 * one is recorded as having left it, so a chat that was that session itself counts too.
 */
export const MOVED_CHATS = `SELECT id FROM threads WHERE id IN (
  SELECT thread_id FROM left_provider_sessions
  UNION SELECT session_id FROM left_provider_sessions
  UNION SELECT 'external:' || provider || ':' || session_id FROM left_provider_sessions)`
/** What is read of a row the chat owns, to tell whether an import wrote it. */
const HEAD = 300
/** Rows whose contents are read before the database is locked for them. */
const READ_AHEAD_ROWS = 200

/** A row that came from a saved session. */
export type ImportedRow = {
  seq: number
  key: string
  at: number
  /** Whether the chat shows it; also one that became the chat's own when it moved. */
  active: boolean
  /** The whole row, of one a read begins with. */
  start?: string | undefined
}

/** What an imported step says of itself. */
export type ImportedItem = {
  turn: string | null
  /** Only of a message. */
  role: string | null
  text: string | null
}
type ReadItem = (seq: number) => ImportedItem | undefined

/** The rows one read of a session stored, the newest first, with the one it begins with. */
type Read = { start: ImportedRow; rows: ImportedRow[] }
type Session = { provider: string; createdAt: unknown }
type Returned = { seq: number; provider: string }

/** A turn in the reads of one session, which are counted from the newest back. */
type ReadTurn = {
  /** Its oldest row, and when it began. */
  seq: number
  at: number
  prompt?: string | undefined
  newest: number
  oldest: number
  /** The read that has it under this name also has it under a newer one. */
  renamed?: true
  rank: number
  said: Set<string>
}

/**
 * Sorts out what is hidden in a chat that a build up to 0.5.1 moved. The first read of its new
 * session took every row of the session it had left out of the chat, and marked them exactly like
 * rows a later read of the same session had replaced.
 *
 * The rows themselves tell the two apart. The row a read begins with is stored again when it
 * changed, and always when the read takes something out. It names the provider, and the time the
 * session began tells two sessions of one provider apart. So what the last read of a session held
 * was shown until the next session was read:
 *
 * - `hidden`: the newest row of its entry, taken out by the first read of another session.
 * - `replaced`: the same provider brought a newer row for the entry.
 *
 * Everything else is left alone: a read of the same session may have taken it out for good, or
 * the next session was a copy that holds the same turns under names of its own.
 *
 * Builds after 0.5.1 made the shown rows the chat's own when it moved, and left older ones
 * behind. The rows of such a chat count here as well, or its older ones would look hidden.
 */
export class HiddenImports {
  readonly hidden: Returned[] = []
  readonly replaced: number[] = []
  /** Every read, the newest first. */
  #reads: Read[] = []
  /** Rows since the last beginning, going back; the beginning before them says whose they are. */
  #rows: ImportedRow[] = []
  #readItem: ReadItem
  #items = new Map<number, ImportedItem | undefined>()

  constructor(readItem: ReadItem) {
    this.#readItem = readItem
  }

  /** Takes a chat's imported rows one by one, the newest first. */
  add(row: ImportedRow): void {
    if (row.key !== READ_START_KEY) {
      this.#rows.push(row)
      return
    }
    this.#reads.push({ start: row, rows: this.#rows })
    this.#rows = []
  }

  /**
   * After the last row, in steps. The beginnings of turns go to the end of `hidden`: a turn that
   * has its beginning again has all of itself again, also when a quit cuts the return short.
   */
  *sort(): Generator<void, void> {
    const shown = new Set<string>()
    for (const { rows } of this.#reads)
      for (const { key, active } of rows) if (active) shown.add(key)
    const back = new Set<string>()
    const starts: Returned[] = []
    /** Entries that a newer row of the same provider holds. */
    let names = new Set<string>()
    /** What the later sessions brought that ran on the same provider without another between. */
    let later: ImportedRow[][] = []
    let newer: { session: Session | undefined } | undefined
    for (let first = 0; first < this.#reads.length;) {
      const { start } = this.#reads[first]!
      const session = sessionOf(start)
      const end = yield* this.#endOfSession(first)
      if (session?.provider !== newer?.session?.provider) {
        names = new Set()
        later = []
      }
      const reads = this.#reads.slice(first, end).map((read) => ({
        start: read.start,
        rows: read.rows.filter(({ seq, key, active }) => {
          if (names.has(key)) {
            if (!active) this.replaced.push(seq)
            return false
          }
          names.add(key)
          return true
        }),
      }))
      const rows = reads.flatMap((read) => read.rows)
      // Nothing is newer than a hidden beginning only where a restore took the newer one away,
      // and what that read had hidden stayed so.
      const left = newer === undefined ? !start.active : newer.session !== undefined
      if (session && left && rows.some(({ active }) => !active)) {
        const held = yield* this.#lastHeld(reads)
        let copied = false
        for (const copy of later) copied ||= yield* this.#copied(held, copy)
        if (!copied)
          for (const { seq, key, active } of held) {
            if (active || back.has(key) || isShown(shown, key)) continue
            back.add(key)
            const found = key.startsWith('start:') ? starts : this.hidden
            found.push({ seq, provider: session.provider })
          }
      }
      later.push(rows)
      newer = { session }
      first = end
    }
    this.hidden.push(...starts)
  }

  /**
   * The first read, going back, that is not of the same session: those of a session that began at
   * another time and has none of its turns. One carried to another account can keep their names.
   */
  *#endOfSession(first: number): Generator<void, number> {
    const keys = new Set<string>()
    const turns = new Set<string | undefined>()
    for (let from = first; ;) {
      const session = sessionOf(this.#reads[from]!.start)
      let end = from + 1
      while (session && sameSession(session, this.#reads[end]?.start)) end += 1
      const older = this.#reads[end]
      if (!session || !older || sessionOf(older.start)?.provider !== session.provider) return end
      for (const { rows } of this.#reads.slice(from, end))
        for (const row of rows) {
          if (keys.has(row.key)) continue
          keys.add(row.key)
          turns.add(turnName(row, yield* this.#item(row)))
        }
      turns.delete(undefined)
      const next = sessionOf(older.start)!
      let shared = false
      for (let read = end; !shared && sameSession(next, this.#reads[read]?.start); read += 1)
        shared = this.#reads[read]!.rows.some((row) => turns.has(turnName(row)))
      if (!shared) return end
      from = end
    }
  }

  /**
   * What the last read of a session still held, of the newest rows of its entries.
   *
   * A read that stored the beginning unchanged took something out, and nothing tells what. But a
   * turn with rows on both sides was in it, and with it every turn before: a provider only takes
   * back the end of a conversation. Where the beginning changed, as with a new title, nothing says
   * that anything was taken out.
   */
  *#lastHeld(reads: readonly Read[]): Generator<void, ImportedRow[]> {
    if (reads.length === 1) return reads[0]!.rows
    const turns = new Map<string, ReadTurn>()
    const turnOf = new Map<number, ReadTurn>()
    for (const [index, { rows }] of reads.entries())
      for (const row of rows) {
        const { seq, at } = row
        const item = yield* this.#item(row)
        const name = turnName(row, item)
        if (name === undefined) continue
        let turn = turns.get(name)
        if (!turn) {
          turn = { seq, at, newest: index, oldest: index, rank: 0, said: new Set() }
          turns.set(name, turn)
        }
        turnOf.set(seq, turn)
        // The rows come from the newest to the oldest, and a turn begins with its start.
        turn.seq = seq
        turn.at = at
        turn.oldest = index
        if (item?.role === 'user' && item.text !== null) turn.prompt = item.text
      }

    // Codex names a turn that just began after its place, and by its own id in a later read.
    const named = new Map<string, ReadTurn>()
    for (const turn of [...turns.values()].sort((a, b) => a.newest - b.newest)) {
      if (turn.prompt === undefined) continue
      const words = `${turn.at}:${turn.prompt}`
      const now = named.get(words)
      if (!now) named.set(words, turn)
      else if (turn.newest > now.oldest) {
        turn.renamed = true
        now.oldest = turn.oldest
      }
    }
    const inOrder = [...turns.values()].sort((a, b) => a.at - b.at || a.seq - b.seq)
    for (const [rank, turn] of inOrder.entries()) turn.rank = rank

    const held: ImportedRow[] = []
    let last = Infinity
    for (const [index, { start, rows }] of reads.entries()) {
      if (index > 0 && reads[index - 1]!.start.start === start.start) {
        let both = -1
        for (const turn of inOrder)
          if (turn.newest < index && turn.oldest >= index) both = Math.max(both, turn.rank)
        last = Math.min(last, both)
      }
      const said: Array<() => void> = []
      for (const row of rows) {
        const turn = turnOf.get(row.seq)
        if (!turn) {
          if (last === Infinity) held.push(row)
          continue
        }
        if (turn.renamed || turn.rank > last) continue
        const item = this.#items.get(row.seq)
        const words = item?.text == null ? undefined : `${item.role}:${item.text}`
        // In a turn that went on, a message can come again under another name.
        if (words !== undefined && turn.said.has(words)) continue
        if (words !== undefined) said.push(() => turn.said.add(words))
        held.push(row)
      }
      for (const add of said) add()
      yield
    }
    return held
  }

  /**
   * Whether a later session of the same provider is a copy of what the chat showed: it brings
   * every prompt along, in their order, each with one of its own (see `keepEarlierImports`).
   * A short prompt is often asked again, but not answered in the same words.
   */
  *#copied(
    earlier: readonly ImportedRow[],
    later: readonly ImportedRow[],
  ): Generator<void, boolean> {
    const { prompts, answers } = yield* this.#messages(earlier)
    if (prompts.length === 0) return false
    const copy = yield* this.#messages(later)
    let next = 0
    for (const prompt of prompts) {
      while (next < copy.prompts.length && copy.prompts[next] !== prompt) next += 1
      if (next === copy.prompts.length) return false
      next += 1
    }
    return answers.size === 0 || [...answers].some((answer) => copy.answers.has(answer))
  }

  *#messages(
    rows: readonly ImportedRow[],
  ): Generator<void, { prompts: string[]; answers: Set<string> }> {
    const prompts: Array<{ at: number; seq: number; text: string }> = []
    const answers = new Set<string>()
    for (const row of rows) {
      const item = yield* this.#item(row)
      if (item?.text == null) continue
      if (item.role === 'user') prompts.push({ at: row.at, seq: row.seq, text: item.text })
      else answers.add(item.text)
    }
    prompts.sort((a, b) => a.at - b.at || a.seq - b.seq)
    return { prompts: prompts.map(({ text }) => text), answers }
  }

  *#item({ seq, key }: ImportedRow): Generator<void, ImportedItem | undefined> {
    if (!key.startsWith('item:')) return undefined
    if (!this.#items.has(seq)) {
      this.#items.set(seq, this.#readItem(seq))
      yield
    }
    return this.#items.get(seq)
  }
}

/** The session a read began with; nothing for a row that cannot be read. */
function sessionOf({ start }: ImportedRow): Session | undefined {
  try {
    const { thread } = JSON.parse(start ?? '') as { thread?: Partial<Session> }
    return typeof thread?.provider === 'string'
      ? { provider: thread.provider, createdAt: thread.createdAt }
      : undefined
  } catch {
    return undefined
  }
}

function sameSession(session: Session, start: ImportedRow | undefined): boolean {
  const other = start && sessionOf(start)
  return session.provider === other?.provider && session.createdAt === other.createdAt
}

/** The turn a row belongs to. The key of an `item` does not tell. */
function turnName({ key }: ImportedRow, item?: ImportedItem): string | undefined {
  const usage = usageTurn(key)
  if (usage !== undefined) return `import:${usage}`
  return item?.turn ?? /^(?:start|[a-z]+\.[a-z]+):(import:.*)$/s.exec(key)?.[1]
}

/** The turn a `usage` key names, without what an import puts before it. */
function usageTurn(key: string): string | undefined {
  return /^usage:(.*):\d+$/s.exec(key)?.[1]
}

function isShown(shown: ReadonlySet<string>, key: string): boolean {
  if (shown.has(key)) return true
  // The chat's own tokens do not say whose they are, but they came with their turn.
  const turn = usageTurn(key)
  return turn !== undefined && shown.has(`start:import:${turn}`)
}

/** The search of one chat, and once every row was read, how far its writes got. */
type Search = {
  threadId: string
  createdAt: number
  ephemeral: boolean
  /** The oldest row that may be hidden. */
  oldest: number
  /** Rows from here on were looked at. */
  before: number
  found: HiddenImports
  read: boolean
  /** Sorts what was read; gone once that is done. */
  sorting: Generator<void, void> | undefined
  marked: number
  returned: number
}

type PageRow = {
  seq: number | bigint
  key: string | null
  active: number | bigint | null
  own: number | bigint | null
  at: number | bigint
  start: string | null
}
type OwnRow = { at: number | bigint; type: string; id: string | null; start: string | null }

/**
 * Gives chats back the turns that moving to another session hid, once: in builds up to 0.5.1 the
 * first read of the new session took everything out that was imported before the move.
 *
 * Nothing but the database holds how far it got. A quit leaves the rest to the next start, and
 * two of these may work side by side, one for the start and one for a chat somebody opens: every
 * transaction first looks whether the chat is still to be searched.
 */
export class MovedImports {
  #db: DatabaseSync
  #readAhead: (seqs: readonly number[]) => number
  #search: Search | undefined
  /** Chats whose search failed; the next start tries them again. */
  #failed = new Set<string>()
  #readSetting: StatementSync
  #writeSetting: StatementSync
  #thread: StatementSync
  #oldestHidden: StatementSync
  #rowsDown: StatementSync
  #ownRow: StatementSync
  #item: StatementSync
  #mark: StatementSync
  #retire: StatementSync
  #unlink: StatementSync
  #link: StatementSync
  #event: StatementSync
  #insertEvent: StatementSync
  #insertState: StatementSync
  #deleteSearch: StatementSync
  #insertSearch: StatementSync
  #insertUsage: StatementSync
  #insertSubmission: StatementSync
  #insertDiff: StatementSync
  #deleteReplay: StatementSync
  #deleteIndexMarks: StatementSync
  #noteRewrite: StatementSync
  #lastStart: StatementSync
  #restored: StatementSync

  /** `readAhead` reads the first of some events, and says of how many, before a transaction. */
  constructor(db: DatabaseSync, readAhead: (seqs: readonly number[]) => number) {
    this.#db = db
    this.#readAhead = readAhead
    this.#readSetting = db.prepare('SELECT value FROM app_settings WHERE key = ?')
    this.#writeSetting = db.prepare('UPDATE app_settings SET value = ? WHERE key = ?')
    this.#thread = db.prepare('SELECT created_at, ephemeral FROM threads WHERE id = ?')
    this.#oldestHidden = db.prepare(
      `SELECT event_seq FROM provider_history_events
       WHERE thread_id = ? AND active = 0
         AND event_key NOT IN ('${READ_START_KEY}', '${REPLACED_IMPORT_KEY}')
       ORDER BY event_seq LIMIT 1`,
    )
    this.#rowsDown = db.prepare(
      `SELECT e.seq, e.at, p.event_key AS key, p.active,
         CASE WHEN p.event_key IS NULL THEN
           instr(substr(e.payload, 1, ${HEAD}), '"import:') > 0
             OR substr(e.payload, 1, 24) = '{"type":"thread.started"' END AS own,
         CASE WHEN p.event_key = '${READ_START_KEY}' THEN e.payload END AS start
       FROM events e
       LEFT JOIN provider_history_events p ON p.thread_id = e.thread_id AND p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq < ? AND p.event_key IS NOT '${REPLACED_IMPORT_KEY}'
       ORDER BY e.seq DESC`,
    )
    this.#ownRow = db.prepare(
      `SELECT at, json_extract(payload, '$.type') AS type,
         CASE WHEN json_extract(payload, '$.type') = 'thread.started' THEN payload END AS start,
         COALESCE(json_extract(payload, '$.turn.id'), json_extract(payload, '$.item.id'),
           json_extract(payload, '$.turnId')) AS id
       FROM events WHERE seq = ? AND json_valid(payload)`,
    )
    const ofMessage = (field: string) =>
      `CASE WHEN json_extract(payload, '$.item.type') = 'message'
         THEN json_extract(payload, '$.item.${field}') END AS ${field}`
    this.#item = db.prepare(
      `SELECT json_extract(payload, '$.item.turnId') AS turn, ${ofMessage('role')},
         ${ofMessage('text')}
       FROM events WHERE seq = ? AND json_valid(payload)`,
    )
    const mark = `UPDATE provider_history_events SET active = 0, event_key = '${REPLACED_IMPORT_KEY}'
       WHERE thread_id = ? AND event_seq = ?`
    this.#mark = db.prepare(`${mark} AND active = 0`)
    this.#retire = db.prepare(mark)
    this.#unlink = db.prepare(
      `DELETE FROM provider_history_events
       WHERE thread_id = ? AND event_seq = ? AND active = 0`,
    )
    this.#link = db.prepare(
      `INSERT INTO provider_history_events (thread_id, event_key, event_seq)
       VALUES (?, '${READ_START_KEY}', ?)`,
    )
    this.#event = db.prepare('SELECT at, payload FROM events WHERE seq = ? AND thread_id = ?')
    this.#insertEvent = db.prepare('INSERT INTO events (thread_id, at, payload) VALUES (?, ?, ?)')
    this.#insertState = db.prepare(
      'INSERT OR IGNORE INTO history_state_events (thread_id, type, seq) VALUES (?, ?, ?)',
    )
    this.#deleteSearch = db.prepare('DELETE FROM session_search WHERE rowid = ?')
    this.#insertSearch = db.prepare(
      `INSERT INTO session_search (rowid, thread_id, event_seq, turn_id, created_at, text)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    this.#insertUsage = db.prepare(
      `INSERT OR REPLACE INTO usage_events (event_seq, thread_id, at, payload, provider)
       VALUES (?, ?, ?, ?, ?)`,
    )
    this.#insertSubmission = db.prepare(
      'INSERT OR REPLACE INTO user_submission_items (thread_id, item_id, event_seq) VALUES (?, ?, ?)',
    )
    this.#insertDiff = db.prepare(
      'INSERT OR REPLACE INTO turn_diff_events (event_seq, thread_id, turn_id) VALUES (?, ?, ?)',
    )
    this.#deleteReplay = db.prepare('DELETE FROM thread_replay_snapshots WHERE thread_id = ?')
    this.#deleteIndexMarks = db.prepare(
      `DELETE FROM history_keys WHERE thread_id = ?
         AND key IN ('${HISTORY_INDEX_COMPLETE_KEY}', '${HISTORY_ORDER_COMPLETE_KEY}')`,
    )
    this.#noteRewrite = db.prepare(
      `UPDATE threads SET history_rewrite_after = 0,
         history_rewrite_through = (SELECT MAX(seq) FROM events WHERE thread_id = threads.id)
       WHERE id = ?`,
    )
    this.#lastStart = db.prepare(
      `SELECT e.seq, e.at, e.payload FROM provider_history_events p
       JOIN events e ON e.seq = p.event_seq
       WHERE p.thread_id = ? AND p.event_key = '${READ_START_KEY}'
       ORDER BY p.active DESC, p.event_seq DESC LIMIT 1`,
    )
    this.#restored = db.prepare('SELECT 1 FROM restore_undos WHERE thread_id = ?')
  }

  /** Whether there is a chat to search, or whether this one is. */
  needed(only?: string): boolean {
    const unsearched = this.#unsearched()
    return only === undefined ? unsearched.length > 0 : unsearched.includes(only)
  }

  /** Works for about `STEP_MS`, on `only` this chat or on one chat after the other. */
  step(only?: string): CleanUpStep {
    const searched: NonNullable<CleanUpStep['searched']> = []
    const until = performance.now() + STEP_MS
    do {
      const threadId = this.#search?.threadId ?? this.#next(only)
      if (threadId === undefined) return { removed: 0, more: false, searched }
      try {
        const search = (this.#search ??= this.#begin(threadId))
        if (!search.read) this.#readRows(search, until)
        else if (search.sorting) {
          do {
            if (search.sorting.next().done) search.sorting = undefined
          } while (search.sorting && performance.now() < until)
        } else if (this.#write(search)) {
          this.#search = undefined
          searched.push({ threadId, returned: search.returned > 0 })
        }
      } catch (error) {
        this.#search = undefined
        // A full or busy disk fails the next chat as well.
        if (isStorageFailure(error)) throw error
        this.#failed.add(threadId)
        const failure = error instanceof Error ? error.message : String(error)
        return { removed: 0, more: true, searched: [...searched, { threadId, failure }] }
      }
    } while (performance.now() < until)
    return { removed: 0, more: true, searched }
  }

  #unsearched(): string[] {
    const row = this.#readSetting.get(UNSEARCHED_MOVES_SETTING) as { value: string } | undefined
    return row ? (JSON.parse(row.value) as string[]) : []
  }

  #next(only: string | undefined): string | undefined {
    return this.#unsearched().find(
      (id) => !this.#failed.has(id) && (only === undefined || id === only),
    )
  }

  #begin(threadId: string): Search {
    const thread = this.#thread.get(threadId) as
      { created_at: number | bigint; ephemeral: number | bigint } | undefined
    const oldest = thread && (this.#oldestHidden.get(threadId) as { event_seq: number } | undefined)
    return {
      threadId,
      createdAt: Number(thread?.created_at ?? 0),
      ephemeral: Number(thread?.ephemeral ?? 0) === 1,
      oldest: Number(oldest?.event_seq ?? 0),
      before: Number.MAX_SAFE_INTEGER,
      found: new HiddenImports((seq) => this.#item.get(seq) as ImportedItem | undefined),
      // Most chats that moved have nothing hidden, or were deleted since.
      read: oldest === undefined,
      sorting: undefined,
      marked: 0,
      returned: 0,
    }
  }

  #readRows(search: Search, until: number): void {
    for (const row of this.#rowsDown.iterate(search.threadId, search.before) as Iterable<PageRow>) {
      const seq = Number(row.seq)
      search.before = seq
      const imported =
        row.key === null
          ? Number(row.own) === 1
            ? this.#ownImport(seq, search.createdAt)
            : undefined
          : {
              seq,
              key: row.key,
              at: Number(row.at),
              active: Number(row.active) === 1,
              start: row.start ?? undefined,
            }
      if (imported) {
        search.found.add(imported)
        // Nothing older can be hidden.
        if (imported.key === READ_START_KEY && seq < search.oldest) break
      }
      if (performance.now() >= until) return
    }
    search.sorting = search.found.sort()
    search.read = true
  }

  /** What a row the chat owns was imported as, by the names `importedEvents` gives. */
  #ownImport(seq: number, createdAt: number): ImportedRow | undefined {
    const row = this.#ownRow.get(seq) as OwnRow | undefined
    if (!row) return undefined
    const at = Number(row.at)
    if (row.type === 'thread.started')
      // A read stores its beginning under the time of the chat, a running agent under its own.
      return at === createdAt
        ? { seq, key: READ_START_KEY, at, active: true, start: row.start ?? undefined }
        : undefined
    if (!row.id?.startsWith('import:')) return undefined
    const kind =
      row.type === 'turn.started' ? 'start' : row.type.startsWith('item.') ? 'item' : row.type
    return { seq, key: `${kind}:${row.id}`, at, active: true }
  }

  /** One transaction of about `STEP_MS`. Whether it was the last one of the chat. */
  #write(search: Search): boolean {
    const { threadId, found } = search
    const marking = search.marked < found.replaced.length
    const ahead = marking
      ? []
      : found.hidden.slice(search.returned, search.returned + READ_AHEAD_ROWS)
    const ready = this.#readAhead(ahead.map(({ seq }) => seq))
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      // Another connection may have searched the chat since, and the server changed it then.
      const listed = this.#unsearched().includes(threadId)
      let { marked, returned } = search
      if (listed) {
        const until = performance.now() + STEP_MS
        // First, so that a search cut short cannot take an older version of an entry for the
        // newest once that one is the chat's own.
        while (marked < found.replaced.length) {
          this.#mark.run(threadId, found.replaced[marked++]!)
          if (performance.now() >= until) break
        }
        if (marked === found.replaced.length && ready > 0) {
          for (const row of ahead.slice(0, ready)) {
            this.#return(search, row)
            returned += 1
            if (performance.now() >= until) break
          }
          this.#deleteReplay.run(threadId)
          // The chat is indexed anew, with the returned turns where they belong.
          this.#deleteIndexMarks.run(threadId)
        }
      }
      const ended = marked === found.replaced.length && returned === found.hidden.length
      if (listed && ended) {
        if (returned > 0) this.#announce(threadId)
        this.#writeSetting.run(
          JSON.stringify(this.#unsearched().filter((id) => id !== threadId)),
          UNSEARCHED_MOVES_SETTING,
        )
      }
      this.#db.exec('COMMIT')
      search.marked = marked
      search.returned = returned
      return ended || !listed
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /** Makes a hidden row the chat's own, as a move does now, and finds it again in every index. */
  #return({ threadId, ephemeral }: Search, { seq, provider }: Returned) {
    if (Number(this.#unlink.run(threadId, seq).changes) === 0) return
    const row = this.#event.get(seq, threadId) as
      { at: number | bigint; payload: string } | undefined
    const event = row && parseDomainEvent(row.payload, `returned history for thread ${threadId}`)
    if (event) this.#index(threadId, seq, Number(row.at), row.payload, event, provider, ephemeral)
  }

  #index(
    threadId: string,
    seq: number,
    at: number,
    payload: string,
    event: DomainEvent,
    provider: string,
    ephemeral: boolean,
  ): void {
    if (HISTORY_STATE_EVENT_TYPES.has(event.type)) this.#insertState.run(threadId, event.type, seq)
    const entry = ephemeral ? undefined : searchableEntry(event)
    if (entry) {
      this.#deleteSearch.run(seq)
      this.#insertSearch.run(seq, threadId, seq, entry.turnId, entry.createdAt ?? at, entry.text)
    }
    if (event.type === 'usage.updated') this.#insertUsage.run(seq, threadId, at, payload, provider)
    const submission = userSubmissionItemId(event)
    if (submission) this.#insertSubmission.run(threadId, submission, seq)
    if (event.type === 'diff.updated') this.#insertDiff.run(seq, threadId, event.turnId)
  }

  /**
   * Has every window that shows the chat read it again. Its place in the log tells a window that
   * it has the chat as it is now, so the log goes on after the rewrite: with the beginning of
   * the last read once more, which also tells the windows of a build without that note.
   *
   * Not after a restore: it can be undone only while nothing follows it. A window may then read
   * the chat again more often than needed, until the chat goes on.
   */
  #announce(threadId: string): void {
    this.#noteRewrite.run(threadId)
    if (this.#restored.get(threadId)) return
    const start = this.#lastStart.get(threadId) as
      { seq: number | bigint; at: number | bigint; payload: string } | undefined
    if (!start) return
    this.#retire.run(threadId, start.seq)
    this.#link.run(
      threadId,
      this.#insertEvent.run(threadId, start.at, start.payload).lastInsertRowid,
    )
  }
}
