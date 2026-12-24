import type { DomainEvent } from '@harness/contracts'
import { STEP_MS } from './clean-up-steps.js'
import type { CleanUpStep } from './clean-ups.js'
import { parseDomainEvent, searchableEntry, userSubmissionItemId } from './event-rows.js'
import { HISTORY_INDEX_COMPLETE_KEY, HISTORY_ORDER_COMPLETE_KEY } from './history-order.js'
import { HISTORY_STATE_EVENT_TYPES } from './history-tail.js'
import { isStorageFailure, type DatabaseSync, type StatementSync } from './sqlite.js'

/** The key `importedEvents` gives the row a read of a saved session begins with. */
const READ_START_KEY = 'thread'
/** The key of an imported row that is known to be replaced, in a chat that moved. */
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
/**
 * Hidden imported rows a clean-up may delete. In a chat that moved, a turn the move hid looks
 * like a row a later read replaced, so there only the ones known to be replaced go.
 */
export const REMOVABLE_IMPORTS = `active = 0 AND
  (event_key = '${REPLACED_IMPORT_KEY}' OR thread_id NOT IN (${MOVED_CHATS}))`
/** What is read of a row the chat owns, to tell whether an import wrote it. */
const HEAD = 300
/** Rows whose contents are read before the database is locked for them. */
const READ_AHEAD_ROWS = 200

/** A row that came from a saved session. */
export type ImportedRow = {
  seq: number
  key: string
  /** Whether the chat shows it; also one that became the chat's own when it moved. */
  active: boolean
  /** The provider that was read. Only the row a read begins with names it. */
  provider?: string | undefined
}

/**
 * Sorts out what is hidden in a chat that a build up to 0.5.1 moved to another provider. The
 * first read of its new session took every row of the session it had left out of the chat, and
 * marked them exactly like rows a later read of the same session had replaced.
 *
 * The rows themselves tell the two apart. A read that takes entries away always stored its
 * beginning again, with the provider it read. So a row that was still shown when the next
 * provider's session was read has no such beginning after it but that provider's:
 *
 * - `hidden`: the newest row of its entry, taken out by the first read of another provider.
 * - `replaced`: the same session brought a newer row for the entry.
 *
 * Everything else is left alone: a read of the same session may have taken it out for good, or
 * the chat moved between two accounts of one provider, whose session can hold a copy of it.
 *
 * Builds after 0.5.1 made the shown rows the chat's own when it moved, and left older ones
 * behind. The rows of such a chat count here as well, or its older ones would look hidden.
 */
export class HiddenImports {
  readonly hidden: Array<{ seq: number; provider: string }> = []
  readonly replaced: number[] = []
  /** Rows since the last beginning, going back; the beginning before them says whose they are. */
  #read: ImportedRow[] = []
  #newerProvider: string | undefined
  /** Entries of the provider being looked at that a newer row holds. */
  #newer = new Set<string>()
  /** Every entry the chat shows; it can show one only once. */
  #shown = new Set<string>()
  /** Turns whose beginning is to come back last, see `ended`. */
  #starts: Array<{ seq: number; provider: string }> = []

  /** Takes a chat's imported rows one by one, the newest first. */
  add(row: ImportedRow): void {
    if (row.key !== READ_START_KEY) {
      this.#read.push(row)
      return
    }
    const known = row.provider !== undefined && this.#newerProvider !== undefined
    const left = known && row.provider !== this.#newerProvider
    if (!known || left) this.#newer = new Set()
    for (const { key, active } of this.#read) if (active) this.#shown.add(key)
    for (const { seq, key, active } of this.#read) {
      if (this.#newer.has(key)) {
        if (!active) this.replaced.push(seq)
        continue
      }
      this.#newer.add(key)
      if (!left || active || this.#isShown(key)) continue
      const found = key.startsWith('start:') ? this.#starts : this.hidden
      found.push({ seq, provider: row.provider! })
    }
    this.#read = []
    this.#newerProvider = row.provider
  }

  /**
   * After the last row. The beginnings of turns go to the end of `hidden`: a turn that has its
   * beginning again has all of itself again, also when a quit cuts the return short.
   */
  ended(): void {
    this.hidden.push(...this.#starts.splice(0))
  }

  #isShown(key: string): boolean {
    if (this.#shown.has(key)) return true
    // The chat's own tokens do not say whose they are, but they came with their turn.
    const turn = /^usage:(.*):\d+$/s.exec(key)?.[1]
    return turn !== undefined && this.#shown.has(`start:import:${turn}`)
  }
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
  marked: number
  returned: number
}

type PageRow = {
  seq: number | bigint
  key: string | null
  active: number | bigint | null
  own: number | bigint | null
  provider: string | null
}
type OwnRow = { at: number | bigint; type: string; id: string | null; provider: string | null }

/**
 * Gives chats back the turns that moving to another provider hid, once: in builds up to 0.5.1
 * the first read of the new session took everything out that was imported before the move.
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
      `SELECT e.seq, p.event_key AS key, p.active,
         CASE WHEN p.event_key IS NULL THEN
           instr(substr(e.payload, 1, ${HEAD}), '"import:') > 0
             OR substr(e.payload, 1, 24) = '{"type":"thread.started"' END AS own,
         CASE WHEN p.event_key = '${READ_START_KEY}' THEN
           json_extract(CASE WHEN json_valid(e.payload) THEN e.payload END, '$.thread.provider')
           END AS provider
       FROM events e
       LEFT JOIN provider_history_events p ON p.thread_id = e.thread_id AND p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq < ? AND p.event_key IS NOT '${REPLACED_IMPORT_KEY}'
       ORDER BY e.seq DESC`,
    )
    this.#ownRow = db.prepare(
      `SELECT at, json_extract(payload, '$.type') AS type,
         json_extract(payload, '$.thread.provider') AS provider,
         COALESCE(json_extract(payload, '$.turn.id'), json_extract(payload, '$.item.id'),
           json_extract(payload, '$.turnId')) AS id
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
        else if (this.#write(search)) {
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
      found: new HiddenImports(),
      // Most chats that moved have nothing hidden, or were deleted since.
      read: oldest === undefined,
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
              active: Number(row.active) === 1,
              provider: row.provider ?? undefined,
            }
      if (imported) {
        search.found.add(imported)
        // Nothing older can be hidden.
        if (imported.key === READ_START_KEY && seq < search.oldest) break
      }
      if (performance.now() >= until) return
    }
    search.found.ended()
    search.read = true
  }

  /** What a row the chat owns was imported as, by the names `importedEvents` gives. */
  #ownImport(seq: number, createdAt: number): ImportedRow | undefined {
    const row = this.#ownRow.get(seq) as OwnRow | undefined
    if (!row) return undefined
    if (row.type === 'thread.started')
      // A read stores its beginning under the time of the chat, a running agent under its own.
      return Number(row.at) === createdAt
        ? { seq, key: READ_START_KEY, active: true, provider: row.provider ?? undefined }
        : undefined
    if (!row.id?.startsWith('import:')) return undefined
    const kind =
      row.type === 'turn.started' ? 'start' : row.type.startsWith('item.') ? 'item' : row.type
    return { seq, key: `${kind}:${row.id}`, active: true }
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
  #return({ threadId, ephemeral }: Search, { seq, provider }: { seq: number; provider: string }) {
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
