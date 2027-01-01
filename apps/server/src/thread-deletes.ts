import { Pace, STEP_MS } from './clean-up-steps.js'
import type { DatabaseSync, StatementSync } from './sqlite.js'

/**
 * Chats whose rows are still being deleted. The chat's own row goes first, so
 * nothing reads the rest; a start resumes what a quit or crash left. Created in
 * the store's optional startup step: a database that cannot grow still opens,
 * and deletes then run as one transaction.
 */
export const THREAD_DELETIONS_TABLE = `CREATE TABLE IF NOT EXISTS thread_deletions (
  thread_id TEXT PRIMARY KEY,
  marked_at INTEGER NOT NULL
) WITHOUT ROWID`

/** Rows there is one or a few of per chat; they go with the chat's own row. */
export const THREAD_ROW_TABLES = [
  'thread_replay_snapshots',
  'thread_runtime_state',
  'thread_approvals',
  'thread_settings',
  'thread_questions',
  'recovery_errors',
  'queued_turns',
  'queue_wakeups',
  'restore_undos',
  'withdrawn_prompts',
  'design_runs',
  'seen_changes',
] as const

/** Rows that outlive the chat they name: they only forget it. What a person kept is not its own. */
export const THREAD_OUTLIVING_TABLES = ['memories'] as const

/**
 * What the batches remove, in this order. Rows that name the chat go before its
 * events: deleting an event then has nothing left to cascade into, and no
 * lifecycle row is updated just before it is deleted.
 */
export const THREAD_DELETE_STEP_TABLES = [
  'recovery_lifecycles',
  'user_submission_items',
  'usage_events',
  'inbox_events',
  'turn_diff_events',
  'queued_turn_events',
  'events',
  'checkpoints',
  'diff_decisions',
  'history_keys',
  'history_state_events',
  'history_runs',
  'removed_prompts',
  'restore_undo_events',
] as const

/**
 * What one transaction may remove at most, in cost units (each step's `cost` per
 * row). It ends earlier once it has worked for `STEP_MS`: a thousand events took
 * 20 ms or many seconds, depending on their size.
 */
export const THREAD_DELETE_TURN_BUDGET = 4_000
/** Search rows one turn reads at most while looking for rows no event of the chat names. */
const SEARCH_WINDOW = 20_000
const SEARCH_WINDOW_LEAST = 500
const SEARCH_WINDOW_COST = 400
const SEARCH_ROW_COST = 3

type Step = { cost: number; run: (threadId: string, limit: number) => number }

type Job = {
  ids: string[]
  /** The chat whose rows `step` deletes; `ids.length` once only the search pass is left. */
  index: number
  /** The next step for that chat; -1 once the search pass is done too. */
  step: number
  /** How many rows that step takes at once. */
  pace: Pace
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
  #mark: StatementSync | undefined
  #unmark: StatementSync | undefined
  #marked: StatementSync | undefined
  #marks: StatementSync | undefined
  #searchEnd: StatementSync | undefined
  #searchLeftovers: StatementSync | undefined
  #nextEvents: StatementSync
  #deleteSearchRows: StatementSync
  #deleteThreadSearchRows: StatementSync

  /** False when the table could not be created: deletes then run as one transaction. */
  readonly available: boolean

  constructor(db: DatabaseSync) {
    this.#db = db
    this.available = tableExists(db, 'thread_deletions')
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
    this.#steps = THREAD_DELETE_STEP_TABLES.map((table) => {
      if (table === 'events') {
        return {
          // Its search row, eight foreign-key probes and what cascades.
          cost: 4,
          run: (threadId, limit) => {
            eventSearchRows.run(threadId, limit, threadId)
            return Number(events.run(threadId, limit).changes)
          },
        }
      }
      if (table === 'history_keys') return byKey(table, 'key')
      if (table === 'history_state_events') return byKey(table, 'type, seq')
      if (table === 'history_runs') return byKey(table, 'first_seq')
      if (table === 'restore_undo_events') {
        // They name the restore, whose row went with the chat's own: whatever names none is left
        // of a deleted chat, also of one that a build without this step deleted.
        const orphans = db.prepare(
          `DELETE FROM restore_undo_events WHERE seq IN
             (SELECT seq FROM restore_undo_events
              WHERE token NOT IN (SELECT token FROM restore_undos) LIMIT ?)`,
        )
        return { cost: 4, run: (_threadId, limit) => Number(orphans.run(limit).changes) }
      }
      return byRowid(table, table === 'recovery_lifecycles' ? 2 : 1)
    })
    this.#nextEvents = db.prepare(`SELECT seq FROM events WHERE thread_id = ? ORDER BY seq LIMIT ?`)
    // The search table is a full-text table: a scan of it reads every row's
    // text and cannot start at a rowid. Its content table holds the same rows
    // under the same ids, with the chat id first, and reads in ranges. Only
    // read here; deletes go through the search table, which keeps its index.
    if (tableExists(db, 'session_search_content')) {
      this.#searchEnd = db.prepare(`SELECT MAX(id) AS id FROM session_search_content`)
      this.#searchLeftovers = db.prepare(
        `SELECT id FROM session_search_content
         WHERE id > ? AND id <= ? AND c0 IN (SELECT value FROM json_each(?))
         ORDER BY id LIMIT ?`,
      )
    }
    // The chat id is confirmed through the search table's own column: the
    // content table's first column is the chat id only as long as the search
    // table declares it first.
    this.#deleteSearchRows = db.prepare(
      `DELETE FROM session_search
       WHERE rowid IN (SELECT value FROM json_each(?))
         AND thread_id IN (SELECT value FROM json_each(?))`,
    )
    this.#deleteThreadSearchRows = db.prepare(
      `DELETE FROM session_search WHERE thread_id IN (SELECT value FROM json_each(?))`,
    )
    if (!this.available) return
    this.#mark = db.prepare(
      `INSERT INTO thread_deletions (thread_id, marked_at) VALUES (?, ?)
       ON CONFLICT (thread_id) DO NOTHING`,
    )
    this.#unmark = db.prepare(
      `DELETE FROM thread_deletions WHERE thread_id IN (SELECT value FROM json_each(?))`,
    )
    this.#marked = db.prepare(`SELECT 1 FROM thread_deletions WHERE thread_id = ?`)
    // A chat row under a marked id was written by a build that did not know the
    // mark, such as an older one that imported the chat again: what is there is
    // a live chat, and the mark must not delete it.
    const live = `SELECT id FROM threads`
    try {
      db.exec(`DELETE FROM thread_deletions WHERE thread_id IN (${live})`)
    } catch {
      // Read past such marks below; the next start tries again.
    }
    this.#marks = db.prepare(
      `SELECT thread_id FROM thread_deletions WHERE thread_id NOT IN (${live})`,
    )
    this.followMarks()
  }

  /**
   * Goes by the marks on disk, which the server and its clean-up thread share: one deletes the
   * rows of a chat the other marked, and a new chat that took a deleted chat's id has no mark.
   */
  followMarks(): void {
    if (!this.#marks) return
    const marked = this.#marks.all().map((row) => String((row as { thread_id: unknown }).thread_id))
    if (marked.length === this.#pending.size && marked.every((id) => this.#pending.has(id))) return
    this.#pending = new Set(marked)
    this.#jobs = marked.length > 0 ? [newJob(marked)] : []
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
    if (!this.#mark) throw new Error('chat deletes are not marked in this database')
    for (const id of ids) this.#mark.run(id, at)
  }

  /** After that transaction committed. A chat already being deleted keeps its place. */
  enqueue(ids: readonly string[]): void {
    const fresh = ids.filter((id) => !this.#pending.has(id))
    if (fresh.length === 0) return
    for (const id of fresh) this.#pending.add(id)
    this.#jobs.push(newJob(fresh))
  }

  /** The events the next turns delete, so they can be read before. None while other rows go. */
  nextEvents(limit: number): number[] {
    const job = this.#jobs[0]
    const threadId = job?.ids[job.index]
    if (!job || threadId === undefined || THREAD_DELETE_STEP_TABLES[job.step] !== 'events')
      return []
    return this.#nextEvents
      .all(threadId, limit)
      .map((row) => Number((row as { seq: number | bigint }).seq))
  }

  /** One transaction of some `STEP_MS`, at most `budget` cost units. Whether work is left. */
  runTurn(budget = THREAD_DELETE_TURN_BUDGET): boolean {
    const finished: string[] = []
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      // Inside the transaction, so that no new chat takes one of the ids before its end.
      this.followMarks()
      const until = performance.now() + STEP_MS
      let left = budget
      while (left > 0 && this.#jobs.length > 0) {
        const job = this.#jobs[0]!
        left -= this.#advance(job, left)
        if (job.index === job.ids.length && job.search === undefined && job.step < 0) {
          this.#unmark?.run(JSON.stringify(job.ids))
          finished.push(...job.ids)
          this.#jobs.shift()
        }
        if (performance.now() >= until) break
      }
      this.#db.exec('COMMIT')
    } catch (error) {
      // Every step deletes by chat id: start over from the marks, whatever the
      // database kept of this turn.
      this.#jobs = this.#pending.size > 0 ? [newJob([...this.#pending])] : []
      quietly(this.#db, 'ROLLBACK')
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
    // The mark on disk decides: a caller's transaction that rolled back an
    // earlier call brought the mark and the rows back, not the memory of it.
    if (!this.#pending.has(threadId) && this.#marked?.get(threadId) === undefined) return
    const ids = JSON.stringify([threadId])
    this.#db.exec('SAVEPOINT thread_delete_now')
    try {
      for (const step of this.#steps) step.run(threadId, -1)
      this.#deleteThreadSearchRows.run(ids)
      this.#unmark?.run(ids)
      this.#db.exec('RELEASE thread_delete_now')
    } catch (error) {
      quietly(this.#db, 'ROLLBACK TO thread_delete_now')
      quietly(this.#db, 'RELEASE thread_delete_now')
      throw error
    }
    this.#pending.delete(threadId)
    this.#jobs = this.#pending.size > 0 ? [newJob([...this.#pending])] : []
  }

  /** Runs `job` on within `budget`; returns the cost it used. */
  #advance(job: Job, budget: number): number {
    if (job.index < job.ids.length) {
      const step = this.#steps[job.step]!
      const limit = Math.max(1, Math.min(job.pace.rows, Math.floor(budget / step.cost)))
      const began = performance.now()
      const removed = step.run(job.ids[job.index]!, limit)
      job.pace.took(performance.now() - began)
      if (removed < limit) {
        job.pace = new Pace(THREAD_DELETE_TURN_BUDGET)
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
      job.pace = new Pace(SEARCH_WINDOW, SEARCH_WINDOW_LEAST)
    }
    const search = job.search
    const limit = Math.max(1, Math.floor((budget - SEARCH_WINDOW_COST) / SEARCH_ROW_COST))
    const until = search.after + job.pace.rows
    const began = performance.now()
    const found = (
      this.#searchLeftovers.all(search.after, until, ids, limit) as Array<{
        id: number | bigint
      }>
    ).map((row) => Number(row.id))
    if (found.length > 0) this.#deleteSearchRows.run(JSON.stringify(found), ids)
    job.pace.took(performance.now() - began)
    search.after = found.length === limit ? found.at(-1)! : until
    if (search.after >= search.end) {
      delete job.search
      job.step = -1
    }
    return SEARCH_WINDOW_COST + found.length * SEARCH_ROW_COST
  }
}

function newJob(ids: string[]): Job {
  return { ids, index: 0, step: 0, pace: new Pace(THREAD_DELETE_TURN_BUDGET) }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?`).get(name) !==
    undefined
  )
}

/**
 * SQLite rolls a transaction back itself on some failures (a full disk at
 * COMMIT, an I/O error); rolling back again then fails, and that error would
 * hide the one that matters.
 */
function quietly(db: DatabaseSync, sql: string): void {
  try {
    db.exec(sql)
  } catch {
    // Nothing left to roll back.
  }
}
