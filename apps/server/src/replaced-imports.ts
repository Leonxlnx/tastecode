import { STEP_MS } from './clean-up-steps.js'
import { MOVED_CHATS, REPLACED_IMPORT_KEY } from './moved-imports.js'
import type { DatabaseSync, StatementSync } from './sqlite.js'

/**
 * The newest imported row there was when all hidden rows had been looked through. What stayed
 * hidden can only be removed once its chat has a newer row, or a move marked it as replaced.
 */
export const LOOKED_THROUGH_IMPORTS_SETTING = 'looked_through_imports_v1'
/** Rows read at a time, with a look at the clock after them. */
const PAGE_ROWS = 500

/** A hidden row, and the newest one of its entry; none where the row itself says it was replaced. */
type ReplacedRow = { seq: number; newest: number | null }

/** A chat looked through from its newest row back, with the newest row of each entry. */
type Look = {
  threadId: string
  moved: boolean
  before: number
  newest: Map<string, number>
  ended: boolean
}

/** Rows of one chat to remove. Without any, `more` says whether the look has to go on. */
export type ReplacedRows = { seqs: number[]; more: boolean }

type LinkRow = { event_seq: number | bigint; event_key: string; active: number | bigint }

/**
 * Finds the hidden imported rows that nobody can miss: a newer row holds their entry, or they are
 * marked as replaced (`REPLACED_IMPORT_KEY`). What is hidden without either stays stored: a move
 * hid it (moved-imports.ts), or a read of less than the whole session. Older builds read one of
 * the two files of a long Codex session at a time, and a file can be cut short. In a chat that
 * moved, two sessions can use one name for different entries, so there only the mark counts.
 */
export class ReplacedImports {
  #nextHidden: StatementSync
  #moved: StatementSync
  #page: StatementSync
  #still: StatementSync
  #grown: StatementSync
  #newest: StatementSync
  #note: StatementSync
  /** Up to where an earlier search looked, and up to where this one does. */
  #lookedThrough: number
  #last: number | undefined
  /** Every hidden row up to here belongs to a chat in `#seen`. */
  #through = 0
  #seen = new Set<string>()
  /** Chats without a row since the last search: only one marked as replaced can go there. */
  #same = new Set<string>()
  #look: Look | undefined
  /** What it found and nobody took yet. */
  #found: ReplacedRow[] = []

  constructor(db: DatabaseSync) {
    this.#nextHidden = db.prepare(
      `SELECT event_seq, event_key, thread_id FROM provider_history_events
       WHERE active = 0 AND event_seq > ? ORDER BY event_seq LIMIT ${PAGE_ROWS}`,
    )
    this.#grown = db.prepare(
      'SELECT 1 FROM provider_history_events WHERE thread_id = ? AND event_seq > ? LIMIT 1',
    )
    this.#newest = db.prepare('SELECT MAX(event_seq) AS seq FROM provider_history_events')
    this.#note = db.prepare(
      `INSERT INTO app_settings (key, value) VALUES ('${LOOKED_THROUGH_IMPORTS_SETTING}', ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    const noted = db
      .prepare('SELECT value FROM app_settings WHERE key = ?')
      .get(LOOKED_THROUGH_IMPORTS_SETTING) as { value: string } | undefined
    this.#lookedThrough = Number(noted?.value ?? 0)
    this.#moved = db.prepare(`${MOVED_CHATS} AND id = ?`)
    this.#page = db.prepare(
      `SELECT event_seq, event_key, active FROM provider_history_events
       WHERE thread_id = ? AND event_seq < ? ORDER BY event_seq DESC LIMIT ${PAGE_ROWS}`,
    )
    this.#still = db.prepare(
      `SELECT 1 FROM provider_history_events AS old
       WHERE thread_id = ?1 AND event_seq = ?2 AND active = 0
         AND (event_key = '${REPLACED_IMPORT_KEY}' OR EXISTS (
           SELECT 1 FROM provider_history_events AS newest
           WHERE newest.thread_id = ?1 AND newest.event_seq = ?3
             AND newest.event_key = old.event_key))`,
    )
  }

  /** Looks for about `STEP_MS`, or until there are `limit` rows. */
  next(limit: number): ReplacedRows {
    const until = performance.now() + STEP_MS
    this.#last ??= Number((this.#newest.get() as { seq: number | bigint | null }).seq ?? 0)
    while (this.#found.length < limit) {
      if (this.#look && !this.#look.ended) this.#lookOn(this.#look)
      else if (this.#found.length > 0) break
      else if (!this.#findChat()) {
        if (this.#last > this.#lookedThrough) this.#note.run(String(this.#last))
        return { seqs: [], more: false }
      }
      if (performance.now() >= until) break
    }
    return { seqs: this.#found.slice(0, limit).map(({ seq }) => seq), more: true }
  }

  /**
   * Takes the first `count` of them: those that may still go, in the transaction that removes
   * them. The server writes between two steps. A restore can take the newest row of an entry away,
   * and then the newest one left has to stay; the chat is looked through again.
   */
  take(count: number): number[] {
    if (!this.#look) return []
    const { threadId } = this.#look
    const rows = this.#found.splice(0, count)
    const taken = rows.filter(({ seq, newest }) => this.#still.get(threadId, seq, newest))
    if (taken.length < rows.length) {
      this.#found = []
      this.#begin(threadId)
    }
    return taken.map(({ seq }) => seq)
  }

  #begin(threadId: string): void {
    this.#look = {
      threadId,
      moved: this.#moved.get(threadId) !== undefined,
      before: Number.MAX_SAFE_INTEGER,
      newest: new Map(),
      ended: false,
    }
  }

  /** Begins with the next chat that hides a row which may go; false without one. */
  #findChat(): boolean {
    const rows = this.#nextHidden.all(this.#through) as Array<{
      event_seq: number | bigint
      event_key: string
      thread_id: string
    }>
    for (const row of rows) {
      this.#through = Number(row.event_seq)
      if (this.#seen.has(row.thread_id)) continue
      if (row.event_key !== REPLACED_IMPORT_KEY) {
        if (this.#same.has(row.thread_id)) continue
        if (!this.#grown.get(row.thread_id, this.#lookedThrough)) {
          this.#same.add(row.thread_id)
          continue
        }
      }
      this.#seen.add(row.thread_id)
      this.#begin(row.thread_id)
      return true
    }
    return rows.length > 0
  }

  #lookOn(look: Look): void {
    const rows = this.#page.all(look.threadId, look.before) as LinkRow[]
    for (const row of rows) {
      const seq = Number(row.event_seq)
      look.before = seq
      const hidden = Number(row.active) === 0
      if (row.event_key === REPLACED_IMPORT_KEY) {
        if (hidden) this.#found.push({ seq, newest: null })
        continue
      }
      if (look.moved) continue
      const newest = look.newest.get(row.event_key)
      if (newest === undefined) look.newest.set(row.event_key, seq)
      else if (hidden) this.#found.push({ seq, newest })
    }
    look.ended = rows.length < PAGE_ROWS
  }
}
