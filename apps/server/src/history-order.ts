import type { DomainEvent } from '@harness/contracts'
import { orderedTurnId } from './provider-history-order.js'
import type { DatabaseSync, StatementSync } from './sqlite.js'

/**
 * Where each turn's rows stand in a chat's log. Turns a provider saved are shown by when
 * they ran, not by when they were imported, so a page of an imported chat could only be cut
 * after reading, parsing and sorting every row: 310 MB for one chat. One row here opens a
 * run of log rows that belong to one turn; the runs, sorted, give the shown order without
 * reading any event. A chat's index is complete once `history_keys` holds its mark.
 */
export const HISTORY_RUNS_TABLE = `CREATE TABLE IF NOT EXISTS history_runs (
  thread_id TEXT NOT NULL,
  first_seq INTEGER NOT NULL,
  turn      TEXT NOT NULL,
  kind      INTEGER NOT NULL,
  at        INTEGER NOT NULL,
  PRIMARY KEY (thread_id, first_seq)
) WITHOUT ROWID;`

/** A `history_keys` row with this key marks a thread whose history index covers every row. */
export const HISTORY_INDEX_COMPLETE_KEY = ''
/** And one with this key a thread whose runs do. */
export const HISTORY_ORDER_COMPLETE_KEY = 'runs'

/** What opened a run: the chat's own start, a turn's start or end, or anything between. */
const CHAT = 0
const START = 1
const MIDDLE = 2
const END = 3
type RunKind = typeof CHAT | typeof START | typeof MIDDLE | typeof END

/**
 * Removes the runs that begin with one of these events, given as a JSON array of sequences,
 * before the events go. Only of starts and ends: a run of other rows may go on after its first.
 */
export const DELETE_RUNS_OF_EVENTS = `DELETE FROM history_runs
  WHERE kind IN (${START}, ${END}) AND (thread_id, first_seq) IN
    (SELECT thread_id, seq FROM events WHERE seq IN (SELECT value FROM json_each(?)))`

type HistoryRun = { first_seq: number; turn: string; kind: RunKind; at: number }

type LogRow = { seq: number; at: number; type: string; turn: string | null }

/** Log rows `from` to before `to`, all of one turn. A chat's ranges are in shown order. */
export type HistoryRange = {
  from: number
  to: number
  /** Undefined for rows of no turn. */
  turn: string | undefined
}

/** A chat without imported turns is shown as it was written. */
export const WHOLE_LOG: readonly HistoryRange[] = [
  { from: 0, to: Number.MAX_SAFE_INTEGER, turn: undefined },
]

/** The turn rows now belong to, and whether a run for it is open. */
type Current = { turn: string; open: boolean }

export class HistoryOrder {
  #current = new Map<string, Current>()
  #insert: StatementSync
  #last: StatementSync
  #runs: StatementSync
  #ends: StatementSync
  #rowAfter: StatementSync
  #moveStart: StatementSync
  #newestStart: StatementSync
  #deleteThrough: StatementSync
  #deleteAfter: StatementSync
  #delete: StatementSync

  constructor(db: DatabaseSync) {
    this.#insert = db.prepare(
      `INSERT OR REPLACE INTO history_runs (thread_id, first_seq, turn, kind, at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    this.#last = db.prepare(
      `SELECT turn, kind FROM history_runs WHERE thread_id = ? ORDER BY first_seq DESC LIMIT 1`,
    )
    this.#runs = db.prepare(
      `SELECT first_seq, turn, kind, at FROM history_runs WHERE thread_id = ? ORDER BY first_seq`,
    )
    this.#ends = db.prepare(
      `SELECT h.seq, e.at, json_extract(e.payload, '$.turnId') AS turn
       FROM history_state_events h
       JOIN events e ON e.seq = h.seq
       LEFT JOIN provider_history_events p ON p.event_seq = h.seq
       WHERE h.thread_id = ? AND h.type = 'turn.completed'
         AND (p.active IS NULL OR p.active = 1) AND json_valid(e.payload)
       ORDER BY h.seq`,
    )
    this.#rowAfter = db.prepare(
      `SELECT e.seq, e.at, json_extract(e.payload, '$.type') AS type, coalesce(json_extract(e.payload, '$.turn.id'),
         json_extract(e.payload, '$.item.turnId'), json_extract(e.payload, '$.turnId')) AS turn
       FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq >= ? AND (p.active IS NULL OR p.active = 1)
         AND json_valid(e.payload)
       ORDER BY e.seq LIMIT 1`,
    )
    this.#moveStart = db.prepare(
      `UPDATE history_runs SET at = ? WHERE thread_id = ? AND first_seq = ? AND kind = ?`,
    )
    this.#newestStart = db.prepare(
      `SELECT MAX(at) AS at FROM history_runs WHERE thread_id = ? AND kind = ?`,
    )
    this.#deleteThrough = db.prepare(
      `DELETE FROM history_runs WHERE thread_id = ? AND first_seq <= ?`,
    )
    this.#deleteAfter = db.prepare(`DELETE FROM history_runs WHERE thread_id = ? AND first_seq > ?`)
    this.#delete = db.prepare(`DELETE FROM history_runs WHERE thread_id = ?`)
  }

  /** Whether a streamed piece belongs to the open run, so that it writes nothing here. */
  continues(threadId: string, turnId: string): boolean {
    const current = this.#current.get(threadId)
    return current !== undefined && current.open && current.turn === turnId
  }

  /** Notes a row as it is written. `at` is the time the row is stored under. */
  record(threadId: string, seq: number, at: number, event: DomainEvent): void {
    let current = this.#current.get(threadId)
    if (!current) {
      const last = this.#last.get(threadId) as Pick<HistoryRun, 'turn' | 'kind'> | undefined
      current = { turn: last?.turn ?? '', open: last?.kind === MIDDLE }
      this.#current.set(threadId, current)
    }
    const run = nextRun(current, seq, at, event)
    if (run) this.#insert.run(threadId, run.first_seq, run.turn, run.kind, run.at)
  }

  /** Forgets what `record` remembers, after a rollback or when rows were removed. */
  forget(threadId?: string): void {
    if (threadId === undefined) this.#current.clear()
    else this.#current.delete(threadId)
  }

  removeAfter(threadId: string, seq: number): void {
    this.#deleteAfter.run(threadId, seq)
    this.forget(threadId)
  }

  /** The rows after `seq` of a provider's turns that began in a span of time, as parts of the log. */
  savedTurns(
    threadId: string,
    seq: number,
    span: { after: number; before: number },
  ): HistoryRange[] {
    const runs = this.#runs.all(threadId) as HistoryRun[]
    const began = new Map<string, number>()
    for (const { turn, kind, at } of runs) if (kind === START) began.set(turn, Number(at))
    return runs.flatMap((run, index) => {
      const from = Math.max(Number(run.first_seq), seq + 1)
      const to = Number(runs[index + 1]?.first_seq ?? Number.MAX_SAFE_INTEGER)
      const at = began.get(run.turn)
      if (to <= from || run.kind === CHAT || !isImported(run.turn) || at === undefined) return []
      return at > span.after && at < span.before ? [{ from, to, turn: run.turn }] : []
    })
  }

  /** Every row after `seq` went but these, oldest first. */
  removeAfterBut(threadId: string, seq: number, stay: readonly number[]): void {
    const runs = (this.#runs.all(threadId) as HistoryRun[]).filter((run) => run.first_seq > seq)
    this.#deleteAfter.run(threadId, seq)
    let next = 0
    for (const [index, run] of runs.entries()) {
      while (stay[next]! < run.first_seq) next += 1
      const first = stay[next]
      if (first === undefined) break
      // A run whose first row went begins with the first that stayed.
      if (first < (runs[index + 1]?.first_seq ?? Infinity))
        this.#insert.run(threadId, first, run.turn, run.kind, run.at)
    }
    this.forget(threadId)
  }

  remove(threadId: string): void {
    this.#delete.run(threadId)
    this.forget(threadId)
  }

  /** A turn's start says another time than it did. */
  moveStart(threadId: string, seq: number, at: number): void {
    this.#moveStart.run(at, threadId, seq, START)
  }

  /** When the newest turn began; 0 without any. */
  newestStart(threadId: string): number {
    const { at } = this.#newestStart.get(threadId, START) as { at: number | null }
    return Number(at ?? 0)
  }

  /** Replaces the runs of the rows up to `through`; later rows noted their own. */
  replaceThrough(threadId: string, through: number, runs: readonly HistoryRun[]): void {
    this.#deleteThrough.run(threadId, through)
    for (const run of runs) this.#insert.run(threadId, run.first_seq, run.turn, run.kind, run.at)
    this.forget(threadId)
  }

  /** The chat's rows in the order they are shown; only for a complete index. */
  ranges(threadId: string): readonly HistoryRange[] {
    const runs = (this.#runs.all(threadId) as HistoryRun[]).map((run) => ({
      first_seq: Number(run.first_seq),
      turn: run.turn,
      kind: run.kind,
      at: Number(run.at),
    }))
    if (!runs.some((run) => run.kind === START && isImported(run.turn))) return WHOLE_LOG
    const leading: HistoryRange[] = []
    const turns = new Map<string, TurnRanges>()
    for (let index = 0; index < runs.length; index += 1) {
      const run = runs[index]!
      const to = runs[index + 1]?.first_seq ?? Number.MAX_SAFE_INTEGER
      if (run.kind === CHAT || run.turn === '') {
        leading.push({ from: run.first_seq, to, turn: undefined })
        continue
      }
      let turn = turns.get(run.turn)
      if (!turn) turns.set(run.turn, (turn = { turn: run.turn, at: run.at, ranges: [] }))
      else if (run.kind === START) turn.at = run.at
      turn.ranges.push({ from: run.first_seq, to, kind: run.kind })
    }
    return shownOrder(leading, [...turns.values()])
  }

  /**
   * The order as the ends of the turns alone tell it, for a chat whose index is not complete
   * yet. An import writes a turn's rows one after the other and its end last, so the rows
   * up to an end are that turn's. A reader checks this against every row it reads. Undefined
   * where the ends do not tell it: turns that overlap, or a chat that has none.
   */
  likelyRanges(threadId: string): readonly HistoryRange[] | undefined {
    const after = (seq: number) => this.#rowAfter.get(threadId, seq) as LogRow | undefined
    const ends = this.#ends.all(threadId) as Array<{ seq: number; at: number; turn: string }>
    if (!ends.some(({ turn }) => isImported(turn))) return undefined
    const turns: TurnRanges[] = []
    let next = after(0)
    // The chat's own start stays first, wherever the turn after it is shown.
    let from = next?.type === 'thread.started' ? Number(next.seq) + 1 : 0
    const leading: HistoryRange[] = from > 0 ? [{ from: 0, to: from, turn: undefined }] : []
    for (const end of ends) {
      const seq = Number(end.seq)
      const ranges: TurnRanges['ranges'] = [
        { from, to: seq, kind: MIDDLE },
        { from: seq, to: seq + 1, kind: END },
      ]
      turns.push({ turn: end.turn, at: Number(end.at), ranges })
      from = seq + 1
      // A step can be saved after the end of its turn, and a row of no turn is the last one's.
      for (next = after(from); next && (!next.turn || next.turn === end.turn); next = after(from)) {
        ranges.push({ from, to: Number(next.seq) + 1, kind: MIDDLE })
        from = Number(next.seq) + 1
        if (ranges.length > 8) return undefined
      }
    }
    if (next?.turn) {
      const ranges: TurnRanges['ranges'] = [{ from, to: Number.MAX_SAFE_INTEGER, kind: MIDDLE }]
      turns.push({ turn: next.turn, at: Number(next.at), ranges })
    }
    if (new Set(turns.map(({ turn }) => turn)).size < turns.length) return undefined
    return shownOrder(leading, turns)
  }
}

type TurnRanges = {
  turn: string
  at: number
  ranges: Array<{ from: number; to: number; kind: RunKind }>
}

const isImported = (turn: string) => turn.startsWith('import:')

/** Turns by when they began, each with its rows as they were written. */
function shownOrder(leading: HistoryRange[], turns: TurnRanges[]): HistoryRange[] {
  const ranges = leading.slice()
  for (const { turn, ranges: own } of turns.sort((a, b) => a.at - b.at)) {
    // Older imports could write a turn's end before a start or a step that changed. A turn
    // run here stays as it was written: its diff comes after its end.
    if (isImported(turn)) own.sort((a, b) => a.kind - b.kind)
    for (const { from, to } of own) {
      const last = ranges.at(-1)
      if (last && last.to === from && last.turn === turn) last.to = to
      else ranges.push({ from, to, turn })
    }
  }
  return ranges
}

/** Collects the runs of rows an earlier build wrote, oldest first. */
export function historyRunCollector() {
  const runs: HistoryRun[] = []
  const current: Current = { turn: '', open: false }
  return {
    runs,
    add(seq: number, at: number, event: DomainEvent): void {
      const run = nextRun(current, seq, at, event)
      if (run) runs.push(run)
    },
  }
}

/** The run a row opens, if it opens one; the rules of `orderProviderHistory`. */
function nextRun(
  current: Current,
  seq: number,
  at: number,
  event: DomainEvent,
): HistoryRun | undefined {
  if (event.type === 'thread.started') {
    current.open = false
    return { first_seq: seq, turn: current.turn, kind: CHAT, at }
  }
  const turn = orderedTurnId(event)
  // A start and an end are runs of their own: shown first and last, they leave the rest behind.
  if (event.type === 'turn.started' && turn) {
    current.turn = turn
    current.open = false
    return { first_seq: seq, turn, kind: START, at: event.turn.createdAt }
  }
  if (event.type === 'turn.completed' && turn) {
    current.turn = turn
    current.open = false
    return { first_seq: seq, turn, kind: END, at }
  }
  if (current.open && (!turn || turn === current.turn)) return undefined
  if (turn) current.turn = turn
  current.open = true
  return { first_seq: seq, turn: current.turn, kind: MIDDLE, at }
}
