import { Pace, STEP_MS } from './clean-up-steps.js'
import { DELETE_RUNS_OF_EVENTS } from './history-order.js'
import { HISTORY_STATE_EVENT_TYPES } from './history-tail.js'
import { MovedImports, REMOVABLE_IMPORTS } from './moved-imports.js'
import type { DatabaseSync, StatementSync } from './sqlite.js'
import { SupersededEvents } from './superseded-events.js'
import { ThreadDeletes } from './thread-deletes.js'

/** Rows a clean-up looks ahead. */
const READ_AHEAD_ROWS = 200
/** What is read ahead at most: more could leave memory again before it is used. */
const READ_AHEAD_BYTES = 16 * 1024 * 1024
/** Rows of the retired queue log one statement removes at most. */
const QUEUED_TURN_LOG_BATCH = 10_000

/**
 * The rows of deleted chats; entries of imported chats that a later read replaced; turn patches
 * a newer one repeats; and a log of queue changes that nothing ever read. `hiddenImports`
 * removes nothing: it gives chats back what the move to another provider hid, and only then
 * can the replaced entries be told from that.
 */
export type CleanUpName =
  'deletedChats' | 'hiddenImports' | 'replacedImports' | 'supersededEvents' | 'queuedTurnLog'
/** How much a step removed, in rows or chats, and whether there is more to do. */
export type CleanUpStep = {
  removed: number
  more: boolean
  /** Chats whose search for hidden turns ended, and whether some came back or it failed. */
  searched?: Array<{ threadId: string; returned?: boolean; failure?: string }>
}

const HIDDEN_IMPORT = 'SELECT 1 FROM provider_history_events WHERE active = 0'

/** Remove imported events, given as a JSON array of sequences, with everything built from them. */
export const DELETE_IMPORTED_EVENTS = [
  'DELETE FROM session_search WHERE rowid IN (SELECT value FROM json_each(?))',
  // With the types the whole key is known. By chat and sequence alone, each removed row read
  // every state row of its chat.
  `DELETE FROM history_state_events WHERE (thread_id, type, seq) IN
     (SELECT thread_id, type.value, seq
      FROM events, json_each('${JSON.stringify([...HISTORY_STATE_EVENT_TYPES])}') type
      WHERE seq IN (SELECT value FROM json_each(?)))`,
  DELETE_RUNS_OF_EVENTS,
  'DELETE FROM events WHERE seq IN (SELECT value FROM json_each(?))',
] as const

/**
 * The clean-ups that remove what is no longer needed: gigabytes, on some computers. Each step is
 * one transaction of about `STEP_MS`. They run in a thread with a database connection of its own
 * (`clean-up-thread.ts`): even a short step waits for the disk, on a busy computer for seconds,
 * and on the server's own thread every request waited with it.
 */
export class CleanUps {
  #db: DatabaseSync
  #deletes: ThreadDeletes
  #superseded: SupersededEvents
  #movedImports: MovedImports | undefined
  #replaced: StatementSync
  #deleteImported: StatementSync[]
  #deleteQueueLog: StatementSync
  #length: StatementSync
  #readsAhead: boolean
  #replacedPace = new Pace(READ_AHEAD_ROWS)
  #queueLogPace = new Pace(QUEUED_TURN_LOG_BATCH)
  /** The last replaced entry removed, so that one that will not go is not tried for ever. */
  #replacedThrough = 0
  /** The events read last. */
  #read = new Set<number>()

  /**
   * `readsAhead` is for the clean-up thread, where only the thread waits for what is read. On the
   * server's own thread every request would wait for up to 200 rows, which no clock ends.
   */
  constructor(db: DatabaseSync, options: { deletes?: ThreadDeletes; readsAhead?: boolean } = {}) {
    this.#db = db
    this.#deletes = options.deletes ?? new ThreadDeletes(db)
    this.#readsAhead = options.readsAhead ?? false
    this.#superseded = new SupersededEvents(db)
    this.#replaced = db.prepare(
      `SELECT event_seq FROM provider_history_events
       WHERE ${REMOVABLE_IMPORTS} AND event_seq > ? ORDER BY event_seq LIMIT ?`,
    )
    this.#deleteImported = DELETE_IMPORTED_EVENTS.map((statement) => db.prepare(statement))
    this.#deleteQueueLog = db.prepare(
      `DELETE FROM queued_turn_events WHERE seq IN
         (SELECT seq FROM queued_turn_events ORDER BY seq LIMIT ?)`,
    )
    // The length of a text is its characters, counted: every page of the row is read for it.
    this.#length = db.prepare('SELECT length(payload) AS length FROM events WHERE seq = ?')
  }

  /** Whether there may be something to do, at the cost of a look-up. `chat`: see `step`. */
  needed(name: CleanUpName, chat?: string): boolean {
    if (name === 'deletedChats') return this.#deletes.hasWork()
    if (name === 'hiddenImports') return this.#moved().needed(chat)
    if (name === 'supersededEvents') return this.#superseded.cleanUpNeeded()
    // Rows that stay, because nothing tells what they are, are for the thread to pass over.
    const any = name === 'replacedImports' ? HIDDEN_IMPORT : 'SELECT 1 FROM queued_turn_events'
    return this.#db.prepare(`${any} LIMIT 1`).get() !== undefined
  }

  /** `chat`: the only one whose hidden turns to look for. */
  step(name: CleanUpName, chat?: string): CleanUpStep {
    if (name === 'deletedChats') return this.#removeDeleted()
    if (name === 'hiddenImports') return this.#moved().step(chat)
    if (name === 'replacedImports') return this.#removeReplaced()
    if (name === 'queuedTurnLog') return this.#removeQueueLog()
    if (this.#readsAhead) this.#readAhead(this.#superseded.upcoming())
    return { removed: 0, more: this.#superseded.cleanUpSlice() }
  }

  #moved(): MovedImports {
    this.#movedImports ??= new MovedImports(this.#db, (seqs) =>
      this.#readsAhead ? this.#readAhead(seqs) : seqs.length,
    )
    return this.#movedImports
  }

  #removeDeleted(): CleanUpStep {
    if (this.#readsAhead) this.#readAhead(this.#deletes.nextEvents(READ_AHEAD_ROWS))
    const before = this.#deletes.pending.size
    const more = this.#deletes.runTurn()
    return { removed: Math.max(0, before - this.#deletes.pending.size), more }
  }

  /**
   * Builds before 0.6.4 kept every imported entry that a later read replaced, marked inactive.
   * One Codex chat that was read twenty times held 2.4 GB of them. Turns that a move hid are
   * marked the same way, see `MovedImports`: what may be one of them stays.
   */
  #removeReplaced(): CleanUpStep {
    const next = this.#nextReplaced(READ_AHEAD_ROWS)
    const ready = this.#readsAhead ? this.#readAhead(next) : next.length
    if (ready === 0) return { removed: 0, more: false }
    let removed = 0
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const began = performance.now()
      for (let at = began; removed < ready && at - began < STEP_MS;) {
        const seqs = this.#nextReplaced(Math.min(this.#replacedPace.rows, ready - removed))
        if (seqs.length === 0) break
        for (const statement of this.#deleteImported) statement.run(JSON.stringify(seqs))
        this.#replacedThrough = seqs.at(-1)!
        removed += seqs.length
        this.#replacedPace.took(performance.now() - at)
        at = performance.now()
      }
      this.#db.exec('COMMIT')
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
    return { removed, more: true }
  }

  #nextReplaced(limit: number): number[] {
    return this.#replaced
      .all(this.#replacedThrough, limit)
      .map((row) => Number((row as { event_seq: number | bigint }).event_seq))
  }

  /** Older builds appended every queue change to a log, which nothing ever read. */
  #removeQueueLog(): CleanUpStep {
    const limit = this.#queueLogPace.rows
    const began = performance.now()
    const removed = Number(this.#deleteQueueLog.run(limit).changes)
    this.#queueLogPace.took(performance.now() - began)
    return { removed, more: removed === limit }
  }

  /**
   * Reads the first of these events and says how many: SQLite reads every page of a row it
   * deletes, one after the other, which took 2.6 s for a row of 3.7 MB with 8 ms of work in it.
   * Read before, that time is not spent with the database locked for the server's own writes.
   * Asked again with what is left of them, it knows them.
   */
  #readAhead(seqs: readonly number[]): number {
    if (seqs.length === 0) return 0
    if (!this.#read.has(seqs[0]!)) {
      this.#read.clear()
      let bytes = 0
      for (const seq of seqs) {
        const row = this.#length.get(seq) as { length: number | bigint | null } | undefined
        this.#read.add(seq)
        bytes += Number(row?.length ?? 0)
        if (bytes >= READ_AHEAD_BYTES) break
      }
    }
    const unread = seqs.findIndex((seq) => !this.#read.has(seq))
    return unread < 0 ? seqs.length : unread
  }
}
