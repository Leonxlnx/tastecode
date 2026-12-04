import type { DatabaseSync, StatementSync } from './sqlite.js'

const SCHEMA = `
-- Chats whose rows are still being deleted. The chat's own row goes first, so
-- nothing reads the rest; a start resumes what a quit or crash left.
CREATE TABLE IF NOT EXISTS thread_deletions (
  thread_id TEXT PRIMARY KEY,
  marked_at INTEGER NOT NULL
) WITHOUT ROWID;
`

/**
 * What one transaction may remove, in cost units (each step's `cost` per
 * row). One turn of 1,000 events took 20-75 ms on a 500 MB library; deleting
 * a 100,000-event chat in one transaction held the event loop for 3-10 s.
 */
export const THREAD_DELETE_TURN_BUDGET = 4_000
/** Search rows one turn reads while looking for rows no event of the chat names. */
const SEARCH_WINDOW = 20_000
const SEARCH_WINDOW_COST = 400
const SEARCH_ROW_COST = 3

type Step = { cost: number; run: (threadId: string, limit: number) => number }

type Job = {
  ids: string[]
  /** The chat whose rows `step` deletes; `ids.length` once only the search pass is left. */
  index: number
  /** The next step for that chat; -1 once the search pass is done too. */
  step: number
  /** The search pass over the whole set, once every chat's own rows are gone. */
  search?: { after: number; end: number }
}

/**
 * Removes what deleted chats leave behind, in bounded transactions.
 *
 * A chat's row and every small per-chat row go at once (`Store.beginThreadDelete`);
 * its event log and the rows built from it stay under a mark in
 * `thread_deletions` and go here. Every step deletes rows by chat id, so a step
 * that ran before a crash finds nothing when it runs again.
 */
export class ThreadDeletes {
  #db: DatabaseSync
  #pending = new Set<string>()
  #jobs: Job[] = []
  #steps: Step[]
  #mark: StatementSync
  #unmark: StatementSync
  #searchEnd: StatementSync | undefined
  #searchLeftovers: StatementSync | undefined
  #deleteSearchRows: StatementSync
  #deleteThreadSearchRows: StatementSync

  constructor(db: DatabaseSync) {
    this.#db = db
    db.exec(SCHEMA)
    const byRowid = (table: string, cost = 1): Step => {
      const statement = db.prepare(
        `DELETE FROM ${table} WHERE rowid IN
           (SELECT rowid FROM ${table} WHERE thread_id = ? LIMIT ?)`,
      )
      return { cost, run: (threadId, limit) => Number(statement.run(threadId, limit).changes) }
    }
    const byKey = (table: string, key: string): Step => {
      const statement = db.prepare(
        `DELETE FROM ${table} WHERE thread_id = ? AND (${key}) IN
           (SELECT ${key} FROM ${table} WHERE thread_id = ? LIMIT ?)`,
      )
      return {
        cost: 1,
        run: (threadId, limit) => Number(statement.run(threadId, threadId, limit).changes),
      }
    }
    // Search rows carry their event's seq as rowid. Removing them with their
    // events reads only those rows; a scan of the search table reads them all.
    const eventSearchRows = db.prepare(
      `DELETE FROM session_search
       WHERE rowid IN (SELECT seq FROM events WHERE thread_id = ? ORDER BY seq LIMIT ?)
         AND thread_id = ?`,
    )
    const events = db.prepare(
      `DELETE FROM events
       WHERE seq IN (SELECT seq FROM events WHERE thread_id = ? ORDER BY seq LIMIT ?)`,
    )
    this.#steps = [
      // Rows that name the chat go before its events: deleting an event then
      // has nothing left to cascade into, and no lifecycle row is updated just
      // before it is deleted.
      byRowid('recovery_lifecycles', 2),
      byRowid('user_submission_items'),
      byRowid('usage_events'),
      byRowid('inbox_events'),
      byRowid('turn_diff_events'),
      byRowid('queued_turn_events'),
      {
        // Its search row, eight foreign-key probes and what cascades.
        cost: 4,
        run: (threadId, limit) => {
          eventSearchRows.run(threadId, limit, threadId)
          return Number(events.run(threadId, limit).changes)
        },
      },
      byRowid('checkpoints'),
      byRowid('diff_decisions'),
      byKey('history_keys', 'key'),
      byKey('history_state_events', 'type, seq'),
    ]
    this.#mark = db.prepare(
      `INSERT INTO thread_deletions (thread_id, marked_at) VALUES (?, ?)
       ON CONFLICT (thread_id) DO NOTHING`,
    )
    this.#unmark = db.prepare(
      `DELETE FROM thread_deletions WHERE thread_id IN (SELECT value FROM json_each(?))`,
    )
    // The search table is a full-text table: a scan of it reads every row's
    // text and cannot start at a rowid. Its content table holds the same rows
    // under the same ids, with the chat id first, and reads in ranges. Only
    // read here; deletes go through the search table, which keeps its index.
    const searchContent =
      db
        .prepare(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?`)
        .get('session_search_content') !== undefined
    if (searchContent) {
      this.#searchEnd = db.prepare(`SELECT MAX(id) AS id FROM session_search_content`)
      this.#searchLeftovers = db.prepare(
        `SELECT id FROM session_search_content
         WHERE id > ? AND id <= ? AND c0 IN (SELECT value FROM json_each(?))
         ORDER BY id LIMIT ?`,
      )
    }
    this.#deleteSearchRows = db.prepare(
      `DELETE FROM session_search WHERE rowid IN (SELECT value FROM json_each(?))`,
    )
    this.#deleteThreadSearchRows = db.prepare(
      `DELETE FROM session_search WHERE thread_id IN (SELECT value FROM json_each(?))`,
    )
    for (const row of db.prepare(`SELECT thread_id FROM thread_deletions`).all()) {
      this.#pending.add(String((row as { thread_id: unknown }).thread_id))
    }
    if (this.#pending.size > 0) this.#jobs.push(newJob([...this.#pending]))
  }

  /** Chats whose rows are still being deleted. Empty nearly always. */
  get pending(): ReadonlySet<string> {
    return this.#pending
  }

  hasWork(): boolean {
    return this.#jobs.length > 0
  }

  /** Inside the transaction that deletes the chats' own rows. */
  mark(ids: readonly string[], at: number): void {
    for (const id of ids) this.#mark.run(id, at)
  }

  /** After that transaction committed. A chat already being deleted keeps its place. */
  enqueue(ids: readonly string[]): void {
    const fresh = ids.filter((id) => !this.#pending.has(id))
    if (fresh.length === 0) return
    for (const id of fresh) this.#pending.add(id)
    this.#jobs.push(newJob(fresh))
  }

  /** One transaction of at most `budget` cost units. Whether work is left. */
  runTurn(budget = THREAD_DELETE_TURN_BUDGET): boolean {
    if (this.#jobs.length === 0) return false
    const finished: string[] = []
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      let left = budget
      while (left > 0 && this.#jobs.length > 0) {
        const job = this.#jobs[0]!
        left -= this.#advance(job, left)
        if (job.index === job.ids.length && job.search === undefined && job.step < 0) {
          this.#unmark.run(JSON.stringify(job.ids))
          finished.push(...job.ids)
          this.#jobs.shift()
        }
      }
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      // Every step deletes by chat id: start over from the marks.
      this.#jobs = this.#pending.size > 0 ? [newJob([...this.#pending])] : []
      throw error
    }
    for (const id of finished) this.#pending.delete(id)
    return this.#jobs.length > 0
  }

  /**
   * Deletes what one chat left, at once: a new chat is taking its id, and the
   * batches must not reach that chat's rows.
   */
  finishNow(threadId: string): void {
    if (!this.#pending.has(threadId)) return
    const ids = JSON.stringify([threadId])
    this.#db.exec('SAVEPOINT thread_delete_now')
    try {
      for (const step of this.#steps) step.run(threadId, -1)
      this.#deleteThreadSearchRows.run(ids)
      this.#unmark.run(ids)
      this.#db.exec('RELEASE thread_delete_now')
    } catch (error) {
      this.#db.exec('ROLLBACK TO thread_delete_now')
      this.#db.exec('RELEASE thread_delete_now')
      throw error
    }
    this.#pending.delete(threadId)
    this.#jobs = this.#pending.size > 0 ? [newJob([...this.#pending])] : []
  }

  /** Runs `job` on within `budget`; returns the cost it used. */
  #advance(job: Job, budget: number): number {
    if (job.index < job.ids.length) {
      const step = this.#steps[job.step]!
      const limit = Math.max(1, Math.floor(budget / step.cost))
      const removed = step.run(job.ids[job.index]!, limit)
      if (removed < limit) {
        job.step += 1
        if (job.step === this.#steps.length) {
          job.step = 0
          job.index += 1
        }
      }
      // A statement that removed nothing still costs something, so a turn
      // runs a bounded number of them.
      return Math.max(1, removed) * step.cost
    }
    if (job.step < 0) return 0
    const ids = JSON.stringify(job.ids)
    if (!this.#searchLeftovers || !this.#searchEnd) {
      this.#deleteThreadSearchRows.run(ids)
      job.step = -1
      return budget
    }
    if (!job.search) {
      const end = (this.#searchEnd.get() as { id: number | bigint | null } | undefined)?.id
      job.search = { after: 0, end: end == null ? 0 : Number(end) }
    }
    const search = job.search
    const limit = Math.max(1, Math.floor((budget - SEARCH_WINDOW_COST) / SEARCH_ROW_COST))
    const until = search.after + SEARCH_WINDOW
    const found = (
      this.#searchLeftovers.all(search.after, until, ids, limit) as Array<{
        id: number | bigint
      }>
    ).map((row) => Number(row.id))
    if (found.length > 0) this.#deleteSearchRows.run(JSON.stringify(found))
    search.after = found.length === limit ? found.at(-1)! : until
    if (search.after >= search.end) {
      delete job.search
      job.step = -1
    }
    return SEARCH_WINDOW_COST + found.length * SEARCH_ROW_COST
  }
}

function newJob(ids: string[]): Job {
  return { ids, index: 0, step: 0 }
}
