import type { DomainEvent } from '@harness/contracts'
import type { DatabaseSync, StatementSync } from './sqlite.js'

/** Where the clean-up of rows an earlier build kept has got to; `done` once it is through. */
const CLEANUP_SETTING = 'superseded-events-cleanup'
/** The longest one clean-up transaction works before it lets other requests in. */
const SLICE_MS = 8
/** Turn patches one clean-up transaction looks at, most of which are the only one of their turn. */
const SLICE_ROWS = 200
/** Sub-agents whose newest row is remembered; one that drops out keeps a row more. */
const TRACKED_SNAPSHOTS = 512

type Snapshot = { seq: number; completed: boolean }
/** How far one pass over the turn patches got. */
type DiffPass = { cursor: number; removed: number; done: boolean }
/** How many rows were removed. */
export type SupersededCounts = { turnDiffs: number; subagentUpdates: number }
type DiffRow = { event_seq: number | bigint; thread_id: string; turn_id: string }

/**
 * Rows a later row of the same chat repeats whole: a turn's patch, which an agent sends again
 * in full after every edit, and a sub-agent's row, sent again at every step. Readers use the
 * newest only, and with every version kept a long turn grows the database with the square of
 * its edits.
 *
 * Three rows stay although a newer one exists: one a checkpoint lies behind, since going back
 * there makes it the newest again; one that came from a provider's own history, which that
 * history keeps track of; and a sub-agent's first, which holds its place in the chat.
 */
export class SupersededEvents {
  #db: DatabaseSync
  #snapshots = new Map<string, Snapshot>()
  #previousDiff: StatementSync
  #nextDiff: StatementSync
  #diffsAfter: StatementSync
  #firstSeq: StatementSync
  #drop: StatementSync
  #dropSnapshot: StatementSync
  #dropRestoreUndo: StatementSync
  #readSetting: StatementSync
  #writeSetting: StatementSync

  constructor(db: DatabaseSync) {
    this.#db = db
    this.#previousDiff = db.prepare(
      `SELECT event_seq FROM turn_diff_events
       WHERE thread_id = ? AND turn_id = ? AND event_seq < ? ORDER BY event_seq DESC LIMIT 1`,
    )
    this.#nextDiff = db.prepare(
      `SELECT event_seq FROM turn_diff_events
       WHERE thread_id = ? AND turn_id = ? AND event_seq > ? ORDER BY event_seq LIMIT 1`,
    )
    this.#diffsAfter = db.prepare(
      `SELECT event_seq, thread_id, turn_id FROM turn_diff_events
       WHERE event_seq > ? ORDER BY event_seq LIMIT ?`,
    )
    this.#firstSeq = db.prepare(
      'SELECT first_seq FROM history_keys WHERE thread_id = ? AND key = ?',
    )
    // The rows that point at an event go with it, by their foreign keys.
    const drop = `DELETE FROM events WHERE seq = ? AND thread_id = ?
       AND NOT EXISTS (SELECT 1 FROM provider_history_events p WHERE p.event_seq = events.seq)
       AND NOT EXISTS (SELECT 1 FROM checkpoints c
         WHERE c.thread_id = events.thread_id AND c.seq >= events.seq AND c.seq < ?)`
    this.#drop = db.prepare(drop)
    // A transaction that failed gives its row numbers out again, so the remembered row says
    // whose it is.
    this.#dropSnapshot = db.prepare(`${drop} AND json_extract(payload, '$.item.id') = ?`)
    // Earlier releases kept what a restore removed after the chat had gone on. One at a time:
    // it can be a whole long chat.
    this.#dropRestoreUndo = db.prepare(
      `DELETE FROM restore_undos WHERE rowid = (
         SELECT undo.rowid FROM restore_undos undo WHERE EXISTS (
           SELECT 1 FROM events e
           WHERE e.thread_id = undo.thread_id AND e.seq > undo.checkpoint_seq) LIMIT 1)`,
    )
    this.#readSetting = db.prepare('SELECT value FROM app_settings WHERE key = ?')
    this.#writeSetting = db.prepare(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
  }

  /** Drops what the row just added repeats, inside the transaction that adds it. */
  added(seq: number, threadId: string, event: DomainEvent): void {
    if (event.type === 'diff.updated') {
      const previous = this.#previousDiff.get(threadId, event.turnId, seq) as
        { event_seq: number | bigint } | undefined
      if (previous) this.#drop.run(previous.event_seq, threadId, seq)
      return
    }
    if (event.type !== 'item.started' && event.type !== 'item.completed') return
    // A row without text takes the text of the one before it.
    if (!event.item.subagent || !event.item.text) return
    const key = `${threadId}\n${event.item.id}`
    const previous = this.#snapshots.get(key)
    const completed = event.type === 'item.completed'
    // A start that comes after the end changes nothing.
    if (previous?.completed && !completed) return
    this.#snapshots.delete(key)
    this.#snapshots.set(key, { seq, completed })
    if (this.#snapshots.size > TRACKED_SNAPSHOTS)
      this.#snapshots.delete(this.#snapshots.keys().next().value!)
    if (!previous) return
    const first = this.#firstSeq.get(threadId, `i:${event.item.id}`) as
      { first_seq: number | bigint } | undefined
    if (!first || Number(first.first_seq) >= previous.seq) return
    this.#dropSnapshot.run(previous.seq, threadId, seq, event.item.id)
  }

  cleanUpNeeded(): boolean {
    return this.#cleanUpSaved() !== 'done'
  }

  #cleanUpSaved(): string | undefined {
    return (this.#readSetting.get(CLEANUP_SETTING) as { value: string } | undefined)?.value
  }

  /** The turn patches the next slices drop, so they can be read before: each may be megabytes. */
  upcoming(): number[] {
    const saved = this.#cleanUpSaved()
    if (saved === 'done') return []
    const rows = this.#diffsAfter.all(Number(saved) || 0, SLICE_ROWS) as DiffRow[]
    return rows.flatMap((row) =>
      this.#nextDiff.get(row.thread_id, row.turn_id, row.event_seq) ? [Number(row.event_seq)] : [],
    )
  }

  /**
   * Removes a slice of what an earlier build kept, in one short transaction. Returns whether
   * there is more to do. The place it got to in the turn patches is saved with it.
   */
  cleanUpSlice(): boolean {
    const saved = this.#cleanUpSaved()
    if (saved === 'done') return false
    if (Number(this.#dropRestoreUndo.run().changes) > 0) return true
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const slice = this.#dropDiffsAfter(Number(saved) || 0, SLICE_MS)
      this.#writeSetting.run(CLEANUP_SETTING, slice.done ? 'done' : String(slice.cursor))
      this.#db.exec('COMMIT')
      return !slice.done
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /** Explicit maintenance, with nothing else using the database: everything, at once. */
  removeAll(): SupersededCounts {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      let turnDiffs = 0
      for (let cursor = 0; ;) {
        const slice = this.#dropDiffsAfter(cursor, Infinity)
        turnDiffs += slice.removed
        cursor = slice.cursor
        if (slice.done) break
      }
      while (Number(this.#dropRestoreUndo.run().changes) > 0);
      this.#writeSetting.run(CLEANUP_SETTING, 'done')
      const subagentUpdates = this.#dropOldSnapshots()
      this.#db.exec('COMMIT')
      return { turnDiffs, subagentUpdates }
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  #dropDiffsAfter(cursor: number, forMs: number): DiffPass {
    const until = performance.now() + forMs
    const rows = this.#diffsAfter.all(cursor, SLICE_ROWS) as DiffRow[]
    let removed = 0
    for (const row of rows) {
      const next = this.#nextDiff.get(row.thread_id, row.turn_id, row.event_seq) as
        { event_seq: number | bigint } | undefined
      if (next)
        removed += Number(this.#drop.run(row.event_seq, row.thread_id, next.event_seq).changes)
      cursor = Number(row.event_seq)
      if (performance.now() >= until) return { cursor, removed, done: false }
    }
    return { cursor, removed, done: rows.length < SLICE_ROWS }
  }

  /** The same rule as `added`, over the whole log: it names no sub-agent row, so all are read. */
  #dropOldSnapshots(): number {
    this.#db.exec(`
      CREATE TEMP TABLE subagent_rows AS
      SELECT seq, thread_id, json_extract(payload, '$.item.id') AS item_id,
             json_extract(payload, '$.type') = 'item.completed' AS completed,
             COALESCE(json_extract(payload, '$.item.text'), '') <> '' AS has_text
      FROM (
        SELECT seq, thread_id, CASE WHEN json_valid(payload) THEN payload END AS payload
        FROM events WHERE instr(payload, '"subagent":') > 0
      )
      WHERE json_type(payload, '$.item.subagent') = 'object'
        AND json_extract(payload, '$.type') IN ('item.started', 'item.completed');
      CREATE INDEX temp.subagent_rows_item ON subagent_rows (thread_id, item_id, seq);
    `)
    const superseded = this.#db
      .prepare(
        `SELECT seq, thread_id, next FROM (
           SELECT seq, thread_id,
             (SELECT MIN(first.seq) FROM temp.subagent_rows first
              WHERE first.thread_id = row.thread_id AND first.item_id = row.item_id) AS first,
             (SELECT MIN(later.seq) FROM temp.subagent_rows later
              WHERE later.thread_id = row.thread_id AND later.item_id = row.item_id
                AND later.seq > row.seq AND later.has_text
                AND (later.completed OR NOT row.completed)) AS next
           FROM temp.subagent_rows row
         ) WHERE seq > first AND next IS NOT NULL`,
      )
      .all() as Array<{ seq: number | bigint; thread_id: string; next: number | bigint }>
    let removed = 0
    for (const row of superseded)
      removed += Number(this.#drop.run(row.seq, row.thread_id, row.next).changes)
    this.#db.exec('DROP TABLE temp.subagent_rows')
    return removed
  }
}
